/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * WSP: 7 WSP Protocol Operations
 *
 * The browser's requests through a WAP gateway, as one more HttpPort for
 * the session: a GET goes connectionless (WSP: 7.2, the gateway's port
 * 9200: a TID octet, then the Get PDU); a POST goes connection-mode over
 * WTP class 2 (WSP: 7.1, port 9201): Connect, then the Post, each a
 * transaction of its own. Redirects, cookies and the compiled fallback
 * stay the session's, the same over both transports.
 *
 * The datagram socket is the one thing injected: node's dgram in the
 * extension, Kotlin's DatagramSocket on Android, a script in the tests.
 */

import { HttpPort, HttpRequest, HttpResponse, SecureInfo } from './session';
import { decodeReply, encodeConnect, encodeGet, encodePost, WSP_CONNECT_REPLY, WSP_REPLY } from './wsp';
import { parseWtp, wtpAck, wtpInvoke, WTP_ACK, WTP_RESPONDER, WTP_RESULT } from './wtp';

/** A bound UDP socket. `receive` gives the next datagram, or null once `timeoutMs` passes with none. */
export interface DatagramSocket {
    send(packet: Uint8Array): void;
    receive(timeoutMs: number): Promise<Uint8Array | null>;
    close(): void;
    /** A WTLS connection's (core/net/wtls/client): what secures what it carries. */
    secure?: SecureInfo;
}

export interface DatagramPort {
    open(host: string, port: number): Promise<DatagramSocket>;
}

export interface WspGateway {
    host: string;
    /** Connectionless WSP (GET). */
    port: number;
    /** Connection-mode WSP over WTP (POST). */
    coPort: number;
}

/**
 * WTP:
 *  - 9.4.1 Timers
 *  - 9.4.2 Counters
 *
 * The re-transmission timer, the count of sends before giving up, and a
 * deadline for the whole exchange.
 */
export interface WspTimings {
    recvTimeoutMs: number;
    maxRetries: number;
    totalTimeoutMs: number;
}

export const DEFAULT_WSP_TIMINGS: WspTimings = { recvTimeoutMs: 5000, maxRetries: 3, totalTimeoutMs: 15000 };

export interface WspPortOptions {
    timings?: WspTimings;
    now?: () => number;
    /** The first TID (default: from the clock). */
    tidSeed?: number;
}

export class WspPort implements HttpPort {
    private readonly timings: WspTimings;
    private readonly now: () => number;
    private tid: number;

    constructor(private readonly datagram: DatagramPort, private readonly gateway: () => WspGateway, options: WspPortOptions = {}) {
        this.timings = options.timings || DEFAULT_WSP_TIMINGS;
        this.now = options.now || ((): number => new Date().getTime());
        this.tid = (options.tidSeed === undefined ? this.now() : options.tidSeed) & 0x7FFF;
    }

    request(req: HttpRequest): Promise<HttpResponse> {
        const gw = this.gateway();
        if (req.method === 'GET') { return this.get(gw, req); }
        if (req.method === 'POST') { return this.post(gw, req); }
        return Promise.reject(new Error(`WSP has no ${req.method} here`));
    }

    private nextTid(): number {
        this.tid = (this.tid + 1) & 0x7FFF;
        return this.tid;
    }

    /**
     * WSP: 7.2 Connectionless WSP
     *
     * [TID][Get]; the reply is [TID][Reply]. Re-sent on silence.
     */
    private get(gw: WspGateway, req: HttpRequest): Promise<HttpResponse> {
        const tid = this.nextTid() & 0xFF;
        const pdu = encodeGet(req.url, req.headers);
        const packet = new Uint8Array(pdu.length + 1);
        packet[0] = tid;
        packet.set(pdu, 1);
        return this.datagram.open(gw.host, gw.port).then((sock) => {
            const deadline = this.now() + this.timings.totalTimeoutMs;
            sock.send(packet);
            const done = this.await(sock, (msg) => {
                if (msg.length < 3 || msg[0] !== tid || msg[1] !== WSP_REPLY) { return null; }
                return msg.subarray(1);
            }, () => { sock.send(packet); }, deadline, 'WSP request');
            return close(sock, done).then((pdu) => toResponse(pdu, sock.secure));
        });
    }

    /**
     * WSP: 7.1 Connection-Mode WSP
     *
     * Connect (with the session's headers), then the Post, on one socket:
     * two WTP transactions, each Result acknowledged.
     */
    private post(gw: WspGateway, req: HttpRequest): Promise<HttpResponse> {
        const session: { [name: string]: string } = {};
        const keep = ['accept', 'accept-charset', 'user-agent'];
        for (const name of Object.keys(req.headers)) {
            if (keep.indexOf(name.toLowerCase()) >= 0) { session[name] = req.headers[name]; }
        }
        return this.datagram.open(gw.host, gw.coPort).then((sock) => {
            const deadline = this.now() + this.timings.totalTimeoutMs;
            const run = this.transaction(sock, this.nextTid(), encodeConnect(session),
                (d) => d.length >= 1 && d[0] === WSP_CONNECT_REPLY, deadline, 'WSP connect')
                .then(() => this.transaction(sock, this.nextTid(), encodePost(req.url, req.headers, req.body || new Uint8Array(0)),
                    (d) => d.length >= 1 && d[0] === WSP_REPLY, deadline, 'WSP POST'));
            return close(sock, run).then((pdu) => toResponse(pdu, sock.secure));
        });
    }

    /**
     * WTP:
     *  - 9.5 WTP Initiator
     *  - 7.2 Re-transmission until Acknowledgement
     *  - 7.9.3 Procedure
     *
     * One class 2 transaction: the Invoke, re-sent with RID set on silence;
     * a TID verification (an Ack with Tve) answered with Ack(Tok), which
     * then takes the Invoke's place on re-sends; after a hold-on Ack (no
     * Tve) the Result is only waited for. Replies are matched on the TID's
     * low 15 bits (the responder sets bit 15; some gateways echo it as
     * sent). The Result is acknowledged.
     */
    private transaction(sock: DatagramSocket, tid: number, payload: Uint8Array, accept: (d: Uint8Array) => boolean,
        deadline: number, label: string): Promise<Uint8Array> {
        let resend = wtpInvoke(tid, payload, true);
        let holdOn = false;
        sock.send(wtpInvoke(tid, payload));
        return this.await(sock, (msg) => {
            const p = parseWtp(msg);
            if (!p || (p.tid & ~WTP_RESPONDER) !== tid) { return null; }
            if (p.type === WTP_ACK) {
                if (p.tve) {
                    sock.send(wtpAck(tid, true));
                    resend = wtpAck(tid, true, true);
                } else {
                    holdOn = true;
                }
                return null;
            }
            if (p.type !== WTP_RESULT || !accept(p.payload)) { return null; }
            return p.payload;
        }, () => { if (!holdOn) { sock.send(resend); } }, deadline, label).then((d) => {
            sock.send(wtpAck(tid));
            return d;
        });
    }

    /**
     * Wait for a datagram `match` takes, skipping the others (a gateway may
     * send PDUs of other transactions on the socket). Each silence re-sends,
     * up to the count; then, or past the deadline, "<label> timeout".
     */
    private await(sock: DatagramSocket, match: (msg: Uint8Array) => Uint8Array | null, resend: () => void,
        deadline: number, label: string): Promise<Uint8Array> {
        let silences = 0;
        const next = (): Promise<Uint8Array> => {
            const left = deadline - this.now();
            if (left <= 0) { return Promise.reject(new Error(`${label} timeout`)); }
            return sock.receive(Math.min(this.timings.recvTimeoutMs, left)).then((msg) => {
                if (msg) {
                    const hit = match(msg);
                    return hit ? hit : next();
                }
                silences++;
                if (silences >= this.timings.maxRetries) { throw new Error(`${label} timeout`); }
                resend();
                return next();
            });
        };
        return next();
    }
}

function close<T>(sock: DatagramSocket, p: Promise<T>): Promise<T> {
    return p.then((v) => { sock.close(); return v; }, (e) => { sock.close(); throw e; });
}

function toResponse(pdu: Uint8Array, secure: SecureInfo | undefined): HttpResponse {
    const r = decodeReply(pdu);
    if (!r) { throw new Error('Invalid WSP Reply PDU'); }
    const res: HttpResponse = { status: r.status, headers: r.headers, body: r.body };
    if (secure) { res.secure = secure; }
    return res;
}
