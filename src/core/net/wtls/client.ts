/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WTLS: 10.5 Handshake Protocol
 *
 * The browser's WTLS to a gateway's secure ports, as wap-browser-c's
 * net/wtls.c does it: RSA or RSA_anon key exchange, RC5-CBC with SHA MACs,
 * explicit sequence numbers, key refresh. A connection per port (9202
 * connectionless, 9203 sessions); the second resumes the first one's
 * session (the abbreviated handshake). A server that cannot be verified
 * (an unknown CA, another name, expired, RSA_anon) is put to the user, who
 * may accept it until the browser closes. Where the spec and Kannel read
 * an encoding differently, the spec is followed: the ClientKeyExchange
 * carries its 2-byte length (WTLS: 8.7) and records always carry theirs.
 *
 * WtlsDatagram is a DatagramPort: WSP runs over it unchanged, each
 * datagram one application data record. Requests to one port take turns
 * on its connection.
 */

import { concatBytes, toHex } from '../../util/bytes';
import { DatagramPort, DatagramSocket, DEFAULT_WSP_TIMINGS, WspTimings } from '../wspPort';
import { SecureInfo } from '../session';
import {
    certificateOwner, parseCertificate, parseKeyExchangeKey, verifyChain, WHY_ANON, WtlsCertificate,
} from './cert';
import {
    AD_HANDSHAKE_FAILURE, AD_USER_CANCELED, AL_CRITICAL, AL_FATAL, alertPayload, BULK_RC5_CBC, BULK_RC5_CBC_56, BULK_RC5_CBC_64,
    checksum, CipherState, CT_ALERT, CT_APP, CT_CCS, CT_HS, get16, MAC_SHA, MAC_SHA_80, parseRecords, plainRecord, put16,
    RecordCipher, REC_CIPHER, ReplayWindow, suiteName, WtlsRecord,
} from './record';
import { modulusBits, RandomBytes, RsaPublicKey, rsaEncrypt } from './rsa';
import { label, prf, Sha1, sha1 } from './sha1';

// WTLS: 10.5 Handshake Protocol: the messages
export const HS_HELLO_REQUEST = 0;
export const HS_CLIENT_HELLO = 1;
export const HS_SERVER_HELLO = 2;
export const HS_CERTIFICATE = 11;
export const HS_SERVER_KEYX = 12;
export const HS_CERT_REQUEST = 13;
export const HS_SERVER_DONE = 14;
export const HS_CLIENT_KEYX = 16;
export const HS_FINISHED = 20;

// WTLS: 10.5.1.2 Client Hello
export const KX_RSA_ANON = 5;
export const KX_RSA = 8;
export const SN_EXPLICIT = 2;
export const WTLS_VERSION = 1;
const KEY_REFRESH = 3;
const CERT_WTLS = 1;
const SECRET_LEN = 20;
const FINISHED_LEN = 12;
const SID_MAX = 8;
const MAX_CHAIN = 3;
/** The server's key: 1024 to 2048 bits (Table 5 warns off shorter ones). */
const RSA_MIN_BITS = 1024;
const RSA_MAX_BITS = 2048;

/** Why a secure fetch failed: the gateway did not answer, it is not one to trust, or the user said no. */
export type WtlsFailureKind = 'timeout' | 'security' | 'cancelled';

export interface WtlsFailure extends Error {
    wtls: WtlsFailureKind;
}

export function wtlsFailure(kind: WtlsFailureKind, message: string): WtlsFailure {
    const e = new Error(message) as WtlsFailure;
    e.wtls = kind;
    return e;
}

export function wtlsFailureKind(e: unknown): WtlsFailureKind | null {
    const k = e && (e as WtlsFailure).wtls;
    return k === 'timeout' || k === 'security' || k === 'cancelled' ? k : null;
}

/** A server the user is asked about. */
export interface CertificateQuestion {
    /** "Unknown certificate", "Name mismatch", "Certificate expired", "Bad certificate chain", "Server not verified". */
    why: string;
    /** Who the certificate names (its organization); null for RSA_anon. */
    who: string | null;
    /** The gateway's address. */
    host: string;
    /** The question as wap-browser-c puts it: "<why>:\n<who>\nContinue?". */
    message: string;
}

export interface WtlsClientOptions {
    random: RandomBytes;
    /** The trusted CAs (WTLSCertificates). */
    trusted(): Uint8Array[];
    /** Ask the user whether to go on with a server that is not verified. */
    confirm(q: CertificateQuestion): Promise<boolean>;
    /** Unix seconds, when the host knows the time (the hello's random, validity periods). */
    unixTime?(): number;
    timings?: WspTimings;
    /** Milliseconds, for the deadlines. */
    now?(): number;
}

interface Session {
    id: Uint8Array;
    master: Uint8Array;
    /** Who the full handshake's certificate named, and whether it was verified. */
    who: string;
    anonymous: boolean;
    verified: boolean;
}

/** A message: type, length, body. */
function hsMessage(type: number, body: ArrayLike<number>): Uint8Array {
    const m = new Uint8Array(3 + body.length);
    m[0] = type;
    put16(m, 1, body.length);
    m.set(body as Uint8Array, 3);
    return m;
}

/** The handshake in progress (one per connection attempt). */
class Handshake {
    hash = new Sha1();
    helloMessage: Uint8Array = new Uint8Array(0);
    clientRandom: Uint8Array = new Uint8Array(16);
    serverRandom: Uint8Array = new Uint8Array(16);
    sid: Uint8Array = new Uint8Array(0);
    phase = 1;
    kx = 0;
    certRequest = false;
    resumed = false;
    helloSeen = false;
    key: RsaPublicKey | null = null;
    keyBytes: Uint8Array = new Uint8Array(0);
    why: string | null = null;
    who = '';
    chain: WtlsCertificate[] = [];
    rxSum: Uint8Array = new Uint8Array(4);
    bulk = 0;
    mac = 0;
    keyRefresh = 0;
    master: Uint8Array = new Uint8Array(0);
    read: RecordCipher | null = null;
    write: RecordCipher | null = null;
    window = new ReplayWindow();
    /** The server's Finished of a resumption, hashed before ours. */
    serverFinished: Uint8Array = new Uint8Array(0);
    /** The checksum of our last record (10.2: the server's alerts carry it). */
    txSum: Uint8Array = new Uint8Array(4);
    /** The session resumed. */
    resumedFrom: Session | null = null;

    state(): CipherState {
        return {
            bulk: this.bulk, mac: this.mac, keyRefresh: this.keyRefresh, master: this.master,
            clientRandom: this.clientRandom, serverRandom: this.serverRandom,
        };
    }

    /** The keys, once the master secret is known. */
    keys(): void {
        this.read = new RecordCipher(this.state(), true);
        this.write = new RecordCipher(this.state(), false);
    }
}

/** 10.5.9 Finished: PRF(master, "<who> finished", SHA-1 of the handshake so far). */
function finished(hs: Handshake, server: boolean): Uint8Array {
    return prf(hs.master, [label(server, ' finished'), hs.hash.clone().digest()], FINISHED_LEN);
}

/**
 * WTLS: 9 Record Protocol Specification
 *
 * An open connection: application data sealed and opened.
 */
export class WtlsConnection {
    private openNow = true;
    private wseq: number;
    private txSum: Uint8Array;
    private finPending: boolean;
    readonly info: SecureInfo;

    constructor(private readonly sock: DatagramSocket, private readonly hs: Handshake, private readonly fin: Uint8Array | null,
        private readonly nowMs: () => number) {
        this.wseq = 1;
        this.txSum = hs.txSum;
        this.finPending = fin !== null;
        this.info = {
            protocol: 'WTLS', suite: suiteName(hs.bulk, hs.mac),
            server: hs.kx === KX_RSA_ANON ? '' : hs.who, verified: hs.why === null,
        };
        if (hs.resumedFrom) {
            this.info.server = hs.resumedFrom.anonymous ? '' : hs.resumedFrom.who;
            this.info.verified = hs.resumedFrom.verified;
        }
    }

    get isOpen(): boolean { return this.openNow; }

    /** One record of data; after a resumption, our CCS and Finished go in front until the server answers. */
    send(data: Uint8Array): void {
        if (!this.openNow || !this.hs.write) { throw wtlsFailure('security', 'Secure connection failed: the connection is closed'); }
        if (this.wseq >= 0xFFFF) {
            // the numbers ran out (WTLS: 9.2.3.1)
            this.close();
            throw wtlsFailure('security', 'Secure connection failed: sequence numbers ran out');
        }
        const parts: Uint8Array[] = [];
        if (this.finPending && this.fin) {
            parts.push(plainRecord(CT_CCS, 1, [1]));
            parts.push(this.hs.write.seal(CT_HS, 0, this.fin));
        }
        const rec = this.hs.write.seal(CT_APP, this.wseq++, data);
        this.txSum = checksum(rec);
        parts.push(rec);
        this.sock.send(parts.length === 1 ? rec : concatBytes(parts));
    }

    /** The next datagram's application data, or null once `timeoutMs` passes with none. */
    receive(timeoutMs: number): Promise<Uint8Array | null> {
        const deadline = this.nowMs() + timeoutMs;
        const next = (): Promise<Uint8Array | null> => {
            if (!this.openNow) { return Promise.reject(wtlsFailure('security', 'Secure connection failed: the gateway closed it')); }
            const left = deadline - this.nowMs();
            if (left <= 0) { return Promise.resolve(null); }
            return this.sock.receive(left).then((msg) => {
                if (!msg) { return null; }
                const data = this.read(msg);
                if (data) { return data; }
                return next();
            });
        };
        return next();
    }

    /** A datagram: its first application data; an alert that ends the connection closes it. */
    private read(datagram: Uint8Array): Uint8Array | null {
        const recs = parseRecords(datagram) || [];
        for (const rec of recs) {
            let data = rec.fragment;
            if (rec.type & REC_CIPHER) {
                if (this.hs.window.seen(rec.seq) || !this.hs.read) { continue; }
                const opened = this.hs.read.open(rec.type, rec.seq, rec.fragment);
                if (!opened) { continue; }
                data = opened;
                this.hs.window.accept(rec.seq);
                this.finPending = false;
            } else if (rec.ct !== CT_ALERT) {
                continue;
            }
            if (rec.ct === CT_ALERT && alertCloses(data, this.txSum)) {
                this.openNow = false;
                return null;
            }
            if (rec.ct === CT_APP && data.length) { return data; }
        }
        return null;
    }

    close(): void {
        this.openNow = false;
        this.sock.close();
    }
}

/** WTLS: 10.2 Alert Protocol: an alert counts with our last record's checksum, or zeros; critical and fatal ones end the connection. */
function alertCloses(alert: Uint8Array, txSum: Uint8Array): boolean {
    if (alert.length !== 6) { return false; }
    let ours = true, zero = true;
    for (let i = 0; i < 4; i++) {
        if (alert[2 + i] !== txSum[i]) { ours = false; }
        if (alert[2 + i] !== 0) { zero = false; }
    }
    return (ours || zero) && alert[0] >= AL_CRITICAL;
}

/** Table 5 / Table 6: what is offered: RC5_CBC_40 and SHA_40 are not. */
function offeredBulk(b: number): boolean { return b === BULK_RC5_CBC || b === BULK_RC5_CBC_64 || b === BULK_RC5_CBC_56; }
function offeredMac(m: number): boolean { return m === MAC_SHA || m === MAC_SHA_80; }

export class WtlsClient {
    /** Per gateway host: the session to resume (WTLS: 11.1.4 Session resume). */
    private sessions: { [host: string]: Session } = {};
    /** Servers the user accepted, until the browser closes: host + key hash. */
    private accepted: { [key: string]: boolean } = {};
    private readonly timings: WspTimings;
    private readonly nowMs: () => number;

    constructor(private readonly options: WtlsClientOptions) {
        this.timings = options.timings || DEFAULT_WSP_TIMINGS;
        this.nowMs = options.now || ((): number => new Date().getTime());
    }

    /** Forget sessions and accepted servers (the network settings changed). */
    reset(): void {
        this.sessions = {};
        this.accepted = {};
    }

    /** A connection to a secure port: a full handshake, or the abbreviated one when the host's session can be resumed. */
    connect(raw: DatagramPort, host: string, port: number): Promise<WtlsConnection> {
        return raw.open(host, port).then((sock) => this.handshake(sock, host).then((c) => c, (e) => {
            sock.close();
            throw e;
        }));
    }

    private handshake(sock: DatagramSocket, host: string): Promise<WtlsConnection> {
        const hs = new Handshake();
        // WTLS: 10.5.1.2 Client Hello: Random: the time, then random bytes
        hs.clientRandom = this.options.random(16);
        if (this.options.unixTime) {
            const t = this.options.unixTime() >>> 0;
            put16(hs.clientRandom, 0, t >>> 16);
            put16(hs.clientRandom, 2, t & 0xFFFF);
        }
        const session = this.sessions[host];
        const hello = this.clientHello(hs, session);
        hs.txSum = checksum(hello);
        return this.flight(sock, hs, hello, session).then(() => {
            if (hs.resumed) {
                // 10.5.1: ours goes with the first data, until the server answers
                hs.hash.update(hs.serverFinished);
                return new WtlsConnection(sock, hs, hsMessage(HS_FINISHED, finished(hs, false)), this.nowMs);
            }
            return this.finishFull(sock, hs, host);
        }, (e) => {
            if (wtlsFailureKind(e) === 'security' && hs.helloSeen) { this.alert(sock, hs, AD_HANDSHAKE_FAILURE); }
            throw e;
        });
    }

    /** WTLS: 10.5.1.2 Client Hello: the record. */
    private clientHello(hs: Handshake, session: Session | undefined): Uint8Array {
        const sid = session ? session.id : new Uint8Array(0);
        const tail = [
            0, 6, KX_RSA, 0, 0, KX_RSA_ANON, 0, 0,                         // client_key_ids
            0, 0,                                                           // trusted_key_ids
            12, BULK_RC5_CBC, MAC_SHA, BULK_RC5_CBC, MAC_SHA_80,            // cipher_suites
            BULK_RC5_CBC_64, MAC_SHA, BULK_RC5_CBC_64, MAC_SHA_80,
            BULK_RC5_CBC_56, MAC_SHA, BULK_RC5_CBC_56, MAC_SHA_80,
            1, 0,                                                           // compression: null
            SN_EXPLICIT, KEY_REFRESH,
        ];
        const body = concatBytes([[WTLS_VERSION], hs.clientRandom, [sid.length], sid, tail]);
        hs.helloMessage = hsMessage(HS_CLIENT_HELLO, body);
        return plainRecord(CT_HS, 0, hs.helloMessage);
    }

    /**
     * WTLS: 10.4 Handshake Reliability over Datagrams
     *
     * Our flight, again on each silence, until the server's answer is
     * whole; "timeout" when it never is.
     */
    private flight(sock: DatagramSocket, hs: Handshake, packet: Uint8Array, session?: Session): Promise<void> {
        const deadline = this.nowMs() + this.timings.totalTimeoutMs;
        let attempts = 0;
        const timeout = (): Promise<void> => Promise.reject(wtlsFailure('timeout',
            'Secure connection failed: the gateway\'s secure port did not answer'));
        const send = (): Promise<void> => {
            if (attempts >= this.timings.maxRetries) { return timeout(); }
            attempts++;
            sock.send(packet);
            return wait();
        };
        const wait = (): Promise<void> => {
            const left = deadline - this.nowMs();
            if (left <= 0) { return timeout(); }
            return sock.receive(Math.min(this.timings.recvTimeoutMs, left)).then((msg) => {
                if (!msg) { return send(); }
                if (this.readAnswer(hs, msg, session) === 0) { return undefined; }
                return wait();
            });
        };
        return send();
    }

    /** The server's datagram answering our flight: 0 the handshake may go on, 1 not the answer; throws when it fails. */
    private readAnswer(hs: Handshake, datagram: Uint8Array, session?: Session): number {
        if (hs.phase === 1) {
            // the hash again: the ClientHello, then this flight
            hs.hash = new Sha1().update(hs.helloMessage);
            hs.helloSeen = false;
            hs.key = null;
            hs.certRequest = false;
            hs.why = null;
            hs.chain = [];
        }
        const recs = parseRecords(datagram);
        if (!recs) { return 1; }
        for (const rec of recs) {
            hs.rxSum = checksum(rec.raw);
            let status = 1;
            if (rec.ct === CT_ALERT && !(rec.type & REC_CIPHER)) {
                if (alertCloses(rec.fragment, hs.txSum)) {
                    throw wtlsFailure('security', `Secure connection failed: the gateway refused the handshake (alert ${rec.fragment[1]})`);
                }
            } else if (rec.ct === CT_HS && (rec.type & REC_CIPHER)) {
                if (hs.phase === 2 || hs.resumed) { status = this.serverFinished(hs, rec); }
            } else if (rec.ct === CT_HS && hs.phase === 1) {
                status = this.serverMessages(hs, rec.fragment, session);
            }
            if (status <= 0) { return status; }
        }
        return 1;
    }

    /** A handshake record in the clear: its messages, hashed; 0 once Server Hello Done came. */
    private serverMessages(hs: Handshake, data: Uint8Array, session?: Session): number {
        let status = 1;
        for (let pos = 0; pos + 3 <= data.length && status > 0;) {
            const len = get16(data, pos + 1);
            if (pos + 3 + len > data.length) { throw malformed('a handshake message is cut short'); }
            hs.hash.update(data, pos, pos + 3 + len);
            status = this.serverMessage(hs, data[pos], data.subarray(pos + 3, pos + 3 + len), session);
            pos += 3 + len;
        }
        return status;
    }

    private serverMessage(hs: Handshake, type: number, body: Uint8Array, session?: Session): number {
        if (type !== HS_SERVER_HELLO && !hs.helloSeen) { throw malformed('a handshake message came before the Server Hello'); }
        switch (type) {
        case HS_SERVER_HELLO: return this.serverHello(hs, body, session);
        case HS_CERTIFICATE: return this.serverCertificates(hs, body);
        case HS_SERVER_KEYX: {
            // WTLS: 10.5.3 Server Key Exchange Message: RSA_anon's key
            const k = parseKeyExchangeKey(body);
            if (hs.kx !== KX_RSA_ANON || !k) { throw malformed('an unexpected Server Key Exchange'); }
            hs.key = k.key;
            hs.keyBytes = k.bytes;
            hs.why = WHY_ANON;
            return 1;
        }
        case HS_CERT_REQUEST:
            hs.certRequest = true;
            return 1;
        case HS_SERVER_DONE: {
            const bits = hs.key ? modulusBits(hs.key) : 0;
            if (!hs.key) { throw malformed('the gateway sent no key'); }
            if (bits < RSA_MIN_BITS || bits > RSA_MAX_BITS) {
                throw wtlsFailure('security', `Secure connection failed: the gateway's key is ${bits} bits (${RSA_MIN_BITS} to ${RSA_MAX_BITS} are accepted)`);
            }
            return 0;
        }
        case HS_HELLO_REQUEST: return 1;
        default: throw malformed(`an unknown handshake message (${type})`);
        }
    }

    /** WTLS: 10.5.1.3 Server Hello */
    private serverHello(hs: Handshake, body: Uint8Array, session?: Session): number {
        if (body.length < 18 || body[0] < WTLS_VERSION) { throw malformed('a short Server Hello'); }
        const sidLen = body[17];
        if (sidLen > SID_MAX || body.length < 18 + sidLen + 6) { throw malformed('a short Server Hello'); }
        const rest = body.subarray(18 + sidLen);
        hs.serverRandom = body.subarray(1, 17);
        hs.sid = body.subarray(18, 18 + sidLen);
        hs.bulk = rest[1];
        hs.mac = rest[2];
        hs.keyRefresh = rest[5];
        if (!offeredBulk(hs.bulk) || !offeredMac(hs.mac) || rest[3] !== 0 || rest[4] !== SN_EXPLICIT) {
            throw wtlsFailure('security', 'Secure connection failed: the gateway chose a cipher suite that was not offered');
        }
        hs.helloSeen = true;
        hs.resumed = !!session && sidLen > 0 && toHex(hs.sid, '') === toHex(session.id, '');
        if (hs.resumed && session) {
            hs.master = session.master;
            hs.resumedFrom = session;
            hs.keys();
            return 1;
        }
        if (rest[0] === 1) { hs.kx = KX_RSA; } else if (rest[0] === 2) { hs.kx = KX_RSA_ANON; } else { throw malformed('a key exchange that was not offered'); }
        return 1;
    }

    /** WTLS: 10.5.2 Server Certificate: the chain, whether it is trusted. */
    private serverCertificates(hs: Handshake, body: Uint8Array): number {
        if (hs.kx !== KX_RSA || body.length < 2 || get16(body, 0) !== body.length - 2) { throw malformed('an unexpected Certificate'); }
        const chain: WtlsCertificate[] = [];
        for (let pos = 2; pos < body.length;) {
            if (chain.length === MAX_CHAIN || body[pos] !== CERT_WTLS) { throw malformed('a certificate chain that is not WTLS or too long'); }
            const c = parseCertificate(body, pos + 1);
            if (!c) { throw malformed('a certificate that does not parse'); }
            chain.push(c.cert);
            pos += 1 + c.used;
        }
        if (!chain.length) { throw malformed('an empty certificate chain'); }
        hs.chain = chain;
        hs.key = chain[0].key;
        hs.keyBytes = chain[0].keyBytes;
        hs.who = certificateOwner(chain[0]);
        return 1;
    }

    /** The server's Finished (sealed): 0 it is right, 1 not this. */
    private serverFinished(hs: Handshake, rec: WtlsRecord): number {
        if (!hs.read) { return 1; }
        const data = hs.read.open(rec.type, rec.seq, rec.fragment);
        if (!data || data.length !== 3 + FINISHED_LEN || data[0] !== HS_FINISHED) { return 1; }
        const want = finished(hs, true);
        for (let i = 0; i < FINISHED_LEN; i++) { if (data[3 + i] !== want[i]) { return 1; } }
        hs.window.accept(rec.seq);
        if (hs.resumed) { hs.serverFinished = data; }
        return 0;
    }

    /** The rest of a full handshake: the user's word on a server not verified, our flight, the server's Finished; the session kept. */
    private finishFull(sock: DatagramSocket, hs: Handshake, host: string): Promise<WtlsConnection> {
        if (hs.kx === KX_RSA) {
            hs.why = verifyChain(hs.chain, this.options.trusted(), host, this.options.unixTime ? this.options.unixTime() : undefined);
        }
        const acceptKey = host + ' ' + toHex(sha1(hs.keyBytes), '');
        const ask = hs.why && !this.accepted[acceptKey]
            ? this.options.confirm(this.question(hs, host)).then((yes) => !!yes, () => false)
            : Promise.resolve(true);
        return ask.then((yes) => {
            if (!yes) {
                this.alert(sock, hs, AD_USER_CANCELED);
                throw wtlsFailure('cancelled', `Certificate problem: ${hs.why} (${hs.kx === KX_RSA ? hs.who || host : host}), not accepted`);
            }
            if (hs.why) { this.accepted[acceptKey] = true; }
            const packet = this.keyExchangeFlight(hs);
            hs.phase = 2;
            return this.flight(sock, hs, packet).then(() => {
                if (hs.sid.length) {
                    this.sessions[host] = { id: hs.sid, master: hs.master, who: hs.who, anonymous: hs.kx === KX_RSA_ANON, verified: hs.why === null };
                }
                return new WtlsConnection(sock, hs, null, this.nowMs);
            });
        });
    }

    private question(hs: Handshake, host: string): CertificateQuestion {
        const why = hs.why || '';
        const who = hs.kx === KX_RSA ? hs.who || host : null;
        return { why, who, host, message: who !== null ? `${why}:\n${who}\nContinue?` : `${why}\nContinue?` };
    }

    /**
     * WTLS:
     *  - 10.5.6 Client Certificate
     *  - 10.5.7.1 RSA Encrypted Secret Message
     *  - 11.1 Computing the Master Secret
     *
     * Our flight of a full handshake: [Certificate] ClientKeyExchange
     * ChangeCipherSpec Finished. The pre-master secret is our 20 bytes
     * (the version, 19 random) then the server's RSAPublicKey.
     */
    private keyExchangeFlight(hs: Handshake): Uint8Array {
        const key = hs.key as RsaPublicKey;
        const parts: Uint8Array[] = [];
        let seq = 1;
        if (hs.certRequest) {
            // no certificate of ours: an empty list
            const m = hsMessage(HS_CERTIFICATE, [0, 0]);
            hs.hash.update(m);
            parts.push(plainRecord(CT_HS, seq++, m));
        }
        const secret = this.options.random(SECRET_LEN);
        secret[0] = WTLS_VERSION;
        const enc = rsaEncrypt(key, secret, this.options.random);
        if (!enc) { throw wtlsFailure('security', 'Secure connection failed: the gateway\'s key cannot encrypt the secret'); }
        const len = new Uint8Array(2);
        put16(len, 0, enc.length);
        const kxm = hsMessage(HS_CLIENT_KEYX, concatBytes([len, enc]));
        hs.hash.update(kxm);
        parts.push(plainRecord(CT_HS, seq++, kxm));
        hs.master = prf(concatBytes([secret, hs.keyBytes]), [asciiLabel('master secret'), hs.clientRandom, hs.serverRandom], 20);
        hs.keys();
        parts.push(plainRecord(CT_CCS, seq, [1]));
        const fin = hsMessage(HS_FINISHED, finished(hs, false));
        hs.hash.update(fin);
        const sealed = (hs.write as RecordCipher).seal(CT_HS, 0, fin);
        parts.push(sealed);
        hs.txSum = checksum(sealed);
        return concatBytes(parts);
    }

    /** WTLS: 10.2 Alert Protocol: tell the server why the handshake ends. */
    private alert(sock: DatagramSocket, hs: Handshake, desc: number): void {
        try { sock.send(plainRecord(CT_ALERT, 0, alertPayload(AL_FATAL, desc, hs.rxSum))); } catch { /* best effort */ }
    }
}

function asciiLabel(s: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < s.length; i++) { out.push(s.charCodeAt(i)); }
    return out;
}

function malformed(what: string): WtlsFailure {
    return wtlsFailure('security', `Secure connection failed: the gateway's handshake is not WTLS (${what})`);
}

/**
 * Secure sockets for WSP: each port's connection is opened once (resuming
 * the host's session when it can) and kept; requests take turns on it. A
 * request that ends without an answer drops the connection, so the next
 * one starts afresh.
 */
export class WtlsDatagram implements DatagramPort {
    private slots: { [key: string]: { conn: WtlsConnection | null; busy: boolean; waiting: Array<() => void> } } = {};

    constructor(private readonly raw: DatagramPort, readonly client: WtlsClient) { }

    open(host: string, port: number): Promise<DatagramSocket> {
        const key = host + ':' + port;
        const slot = this.slots[key] || (this.slots[key] = { conn: null, busy: false, waiting: [] });
        const release = (): void => {
            const next = slot.waiting.shift();
            if (next) { next(); } else { slot.busy = false; }
        };
        const turn = new Promise<void>((resolve) => {
            if (!slot.busy) { slot.busy = true; resolve(); } else { slot.waiting.push(resolve); }
        });
        return turn.then(() => {
            const ready = slot.conn && slot.conn.isOpen ? Promise.resolve(slot.conn)
                : this.client.connect(this.raw, host, port).then((c) => { slot.conn = c; return c; });
            return ready.then((conn): DatagramSocket => {
                let silent = false;
                let closed = false;
                return {
                    secure: conn.info,
                    send: (packet: Uint8Array): void => { conn.send(packet); },
                    receive: (timeoutMs: number): Promise<Uint8Array | null> => conn.receive(timeoutMs).then((d) => {
                        silent = d === null;
                        return d;
                    }, (e) => {
                        silent = true;
                        throw e;
                    }),
                    close: (): void => {
                        if (closed) { return; }
                        closed = true;
                        if (silent || !conn.isOpen) {
                            conn.close();
                            if (slot.conn === conn) { slot.conn = null; }
                        }
                        release();
                    },
                };
            }, (e) => {
                release();
                throw e;
            });
        });
    }

    /** Close every connection (settings changed, the browser closes). */
    closeAll(): void {
        for (const k of Object.keys(this.slots)) {
            const c = this.slots[k].conn;
            if (c) { c.close(); }
            this.slots[k].conn = null;
        }
    }
}
