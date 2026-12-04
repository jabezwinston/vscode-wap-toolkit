/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WTLS: 7.2 Server State Tables
 *
 * The gateway side of WTLS, for the WAP server's secure ports: what
 * wap-browser-c's extras/wtls/wtls.py does, on the same primitives as the
 * browser. RSA and RSA_anon key exchange, every RC5 suite and SHA MAC of
 * Tables 5 and 6, explicit sequence numbers, key refresh, the full and the
 * abbreviated handshake (a session id resumes on either port).
 *
 * No sockets here: `receive` takes a peer's datagram and gives its
 * application data (doing the handshakes behind it, answering through
 * `send`); `seal` protects a reply to it.
 */

import { concatBytes, toHex } from '../../util/bytes';
import { encodeRsaKey, identifierLength } from './cert';
import {
    HS_CERT_REQUEST, HS_CERTIFICATE, HS_CLIENT_HELLO, HS_CLIENT_KEYX, HS_FINISHED, HS_SERVER_DONE, HS_SERVER_HELLO,
    HS_SERVER_KEYX, KX_RSA, KX_RSA_ANON, SN_EXPLICIT,
} from './client';
import {
    AD_BAD_RECORD_MAC, AD_DECODE_ERROR, AD_DECRYPT_ERROR, AD_HANDSHAKE_FAILURE, AL_CRITICAL, AL_FATAL, AL_WARNING,
    alertPayload, bulkKnown, checksum, CipherState, CT_ALERT, CT_APP, CT_CCS, CT_HS, get16, macKnown, parseRecords,
    plainRecord, put16, RecordCipher, REC_CIPHER, suiteName,
} from './record';
import { RandomBytes, rsaDecrypt, RsaPrivateKey } from './rsa';
import { label, prf, sha1 } from './sha1';

/** Sessions to resume, by id: shared by a gateway's two secure ports. */
export interface WtlsSessions {
    [idHex: string]: { master: Uint8Array; bulk: number; mac: number };
}

export interface WtlsServerConfig {
    /** The server's RSA key, for both key exchanges. */
    key: RsaPrivateKey;
    /** Its WTLSCertificate chain, its own first; empty: RSA_anon only. */
    chain: Uint8Array[];
    random: RandomBytes;
    /** Key exchanges by preference (default RSA, then RSA_anon). */
    kxOrder?: number[];
    /** The most key refresh allowed (default 15: keys change every 2^15 records). */
    keyRefresh?: number;
    /** Allow the abbreviated handshake (default true). */
    resume?: boolean;
    /** Ask for a client certificate (the client sends an empty list). */
    certRequest?: boolean;
    /** The (bulk, MAC) pairs allowed; default any known. */
    suites?: Array<[number, number]>;
    sessions?: WtlsSessions;
    log?(line: string): void;
    /** Numbers of received datagrams to lose, from 1 (re-transmission tests). */
    drop?: number[];
}

interface PendingHandshake {
    hash: Uint8Array[];
    clientRandom: Uint8Array;
    serverRandom: Uint8Array;
    bulk: number;
    mac: number;
    keyRefresh: number;
    sid: Uint8Array;
    kx: number;
    master: Uint8Array | null;
    resumed: boolean;
    read: RecordCipher | null;
    write: RecordCipher | null;
}

/** One client address: its connection and the handshake in progress. */
class Peer {
    read: RecordCipher | null = null;
    write: RecordCipher | null = null;
    wseq = 0;
    seen: { [seq: number]: boolean } = {};
    hs: PendingHandshake | null = null;
    lastHello: Uint8Array | null = null;
    lastFlight: Uint8Array | null = null;
    finFlight: Uint8Array | null = null;
    lastRx: Uint8Array = new Uint8Array(4);
}

function hsMessage(type: number, body: ArrayLike<number>): Uint8Array {
    const m = new Uint8Array(3 + body.length);
    m[0] = type;
    put16(m, 1, body.length);
    m.set(body as Uint8Array, 3);
    return m;
}

function sameBytes(a: Uint8Array, b: Uint8Array | null): boolean {
    if (!b || a.length !== b.length) { return false; }
    for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) { return false; } }
    return true;
}

/** A ClientHello's fields (WTLS: 10.5.1.2 Client Hello), or null when it is cut short. */
interface ClientHello {
    version: number;
    random: Uint8Array;
    sid: Uint8Array;
    kxs: number[];
    suites: Array<[number, number]>;
    compressions: number[];
    snMode: number;
    keyRefresh: number;
}

function readClientHello(b: Uint8Array): ClientHello | null {
    if (b.length < 18) { return null; }
    const sidLen = b[17];
    let i = 18 + sidLen;
    if (i + 2 > b.length) { return null; }
    const sid = b.subarray(18, i);
    let n = get16(b, i);
    const ids = b.subarray(i + 2, i + 2 + n);
    i += 2 + n;
    if (i > b.length || i + 2 > b.length) { return null; }
    n = get16(b, i);
    i += 2 + n;                                             // trusted_key_ids
    if (i >= b.length) { return null; }
    n = b[i];
    if (i + 1 + n > b.length) { return null; }
    const suites: Array<[number, number]> = [];
    for (let k = 0; k + 1 < n; k += 2) { suites.push([b[i + 1 + k], b[i + 2 + k]]); }
    i += 1 + n;
    if (i >= b.length) { return null; }
    n = b[i];
    if (i + 1 + n + 2 > b.length) { return null; }
    const compressions: number[] = [];
    for (let k = 0; k < n; k++) { compressions.push(b[i + 1 + k]); }
    i += 1 + n;
    // client_key_ids: a suite, a ParameterSpecifier, an Identifier, each
    const kxs: number[] = [];
    for (let k = 0; k < ids.length;) {
        kxs.push(ids[k++]);
        if (k >= ids.length) { return null; }
        if (ids[k] === 255) {
            if (k + 3 > ids.length) { return null; }
            k += 3 + get16(ids, k + 1);
        } else {
            k += 1;
        }
        const len = identifierLength(ids, k, ids.length);
        if (!len) { return null; }
        k += len;
    }
    return {
        version: b[0], random: b.subarray(1, 17), sid, kxs, suites, compressions, snMode: b[i], keyRefresh: b[i + 1],
    };
}

export class WtlsServer {
    readonly stats = { full: 0, resumed: 0 };
    private peers: { [peer: string]: Peer } = {};
    private readonly sessions: WtlsSessions;
    private received = 0;

    constructor(private readonly cfg: WtlsServerConfig) {
        this.sessions = cfg.sessions || {};
    }

    private log(line: string): void { if (this.cfg.log) { this.cfg.log(line); } }

    /** A reply to a peer, sealed; null when there is no connection to it. */
    seal(peer: string, data: Uint8Array): Uint8Array | null {
        const p = this.peers[peer];
        if (!p || !p.write) {
            this.log(`WTLS: no connection to ${peer}`);
            return null;
        }
        return p.write.seal(CT_APP, p.wseq++, data);
    }

    /** A peer's datagram: its application data, or null (a handshake, a duplicate, nothing to give). */
    receive(peer: string, data: Uint8Array, send: (packet: Uint8Array) => void): Uint8Array | null {
        this.received++;
        if (this.cfg.drop && this.cfg.drop.indexOf(this.received) >= 0) {
            this.log(`WTLS: losing datagram ${this.received}`);
            return null;
        }
        if (!this.peers[peer]) {
            if (Object.keys(this.peers).length > 256) { this.peers = {}; }
            this.peers[peer] = new Peer();
        }
        return this.datagram(this.peers[peer], data, peer, send);
    }

    /** WTLS: 10.2 Alert Protocol */
    private alert(p: Peer, send: (b: Uint8Array) => void, level: number, desc: number): void {
        send(plainRecord(CT_ALERT, p.wseq & 0xFFFF, alertPayload(level, desc, p.lastRx)));
    }

    private datagram(p: Peer, data: Uint8Array, peer: string, send: (b: Uint8Array) => void): Uint8Array | null {
        const recs = parseRecords(data);
        if (!recs) { return null; }
        if (p.lastFlight && sameBytes(data, p.lastHello)) {
            this.log(`WTLS: duplicate ClientHello from ${peer}, flight again`);
            send(p.lastFlight);
            return null;
        }
        let app: Uint8Array | null = null;
        for (const rec of recs) {
            if (!(rec.type & REC_CIPHER)) {
                p.lastRx = checksum(rec.raw);
                if (rec.ct === CT_HS && rec.fragment.length && rec.fragment[0] === HS_CLIENT_HELLO) {
                    this.clientHello(p, data, rec.fragment, peer, send);
                    return null;
                }
                if (rec.ct === CT_HS && p.hs) {
                    p.hs.hash.push(rec.fragment);
                    if (rec.fragment[0] === HS_CLIENT_KEYX) { this.clientKeyExchange(p, rec.fragment.subarray(3), peer); }
                } else if (rec.ct === CT_CCS && p.hs && p.hs.read) {
                    p.read = p.hs.read;
                    p.seen = {};
                } else if (rec.ct === CT_ALERT) {
                    this.log(`WTLS: alert ${toHex(rec.fragment.subarray(0, 2), '')} from ${peer}`);
                }
                continue;
            }
            if (!p.read) { continue; }
            if (p.seen[rec.seq]) {
                this.log(`WTLS: duplicate record ${rec.seq} from ${peer}`);
                if (rec.ct === CT_HS && p.finFlight) { send(p.finFlight); }
                continue;
            }
            const payload = p.read.open(rec.type, rec.seq, rec.fragment);
            if (!payload) {
                this.log(`WTLS: bad record MAC from ${peer}`);
                this.alert(p, send, AL_WARNING, AD_BAD_RECORD_MAC);
                continue;
            }
            p.seen[rec.seq] = true;
            p.lastRx = checksum(rec.raw);
            if (rec.ct === CT_HS && payload[0] === HS_FINISHED) {
                this.clientFinished(p, payload, peer, send);
            } else if (rec.ct === CT_APP) {
                if (p.hs && p.hs.resumed) {
                    this.log('WTLS: data before the client\'s Finished');
                    continue;
                }
                if (app === null) { app = payload; }
            } else if (rec.ct === CT_ALERT) {
                this.log(`WTLS: alert ${toHex(payload.subarray(0, 2), '')} from ${peer}`);
                if (payload[0] >= AL_CRITICAL) { p.read = p.write = null; }
            }
        }
        return app;
    }

    private state(master: Uint8Array, cr: Uint8Array, sr: Uint8Array, bulk: number, mac: number, kr: number): CipherState {
        return { master, clientRandom: cr, serverRandom: sr, bulk, mac, keyRefresh: kr };
    }

    /**
     * WTLS:
     *  - 10.5.1.2 Client Hello
     *  - 10.5.1.3 Server Hello
     */
    private clientHello(p: Peer, data: Uint8Array, m: Uint8Array, peer: string, send: (b: Uint8Array) => void): void {
        const ch = readClientHello(m.subarray(3));
        if (!ch) { this.alert(p, send, AL_FATAL, AD_DECODE_ERROR); return; }
        if (ch.version < 1 || ch.compressions.indexOf(0) < 0 || ch.snMode !== SN_EXPLICIT) {
            this.alert(p, send, AL_FATAL, AD_HANDSHAKE_FAILURE);
            return;
        }
        const allowed = this.cfg.suites;
        let suite: [number, number] | null = null;
        for (const s of ch.suites) {
            if (!bulkKnown(s[0]) || !macKnown(s[1])) { continue; }
            if (allowed && !allowed.some((a) => a[0] === s[0] && a[1] === s[1])) { continue; }
            suite = s;
            break;
        }
        if (!suite) {
            this.log(`WTLS: no cipher suite in common with ${peer}`);
            this.alert(p, send, AL_FATAL, AD_HANDSHAKE_FAILURE);
            return;
        }
        const kr = Math.min(ch.keyRefresh, this.cfg.keyRefresh === undefined ? 15 : this.cfg.keyRefresh);
        const sr = this.cfg.random(16);
        const cr = ch.random;
        const resume = this.cfg.resume !== false;
        p.read = p.write = null;
        p.wseq = 0;
        const sess = ch.sid.length && resume ? this.sessions[toHex(ch.sid, '')] : undefined;
        let flight: Uint8Array;
        if (sess && ch.suites.some((s) => s[0] === sess.bulk && s[1] === sess.mac)) {
            // The abbreviated handshake (Figure 6)
            const sh = hsMessage(HS_SERVER_HELLO, concatBytes([[1], sr, [ch.sid.length], ch.sid, [0, sess.bulk, sess.mac, 0, SN_EXPLICIT, kr]]));
            const st = this.state(sess.master, cr, sr, sess.bulk, sess.mac, kr);
            p.write = new RecordCipher(st, true);
            const fin = hsMessage(HS_FINISHED, prf(sess.master, [label(true, ' finished'), sha1(concatBytes([m, sh]))], 12));
            flight = concatBytes([plainRecord(CT_HS, 0, sh), plainRecord(CT_CCS, 1, [1]), p.write.seal(CT_HS, 0, fin)]);
            p.wseq = 1;
            p.hs = {
                hash: [m, sh, fin], clientRandom: cr, serverRandom: sr, bulk: sess.bulk, mac: sess.mac, keyRefresh: kr,
                sid: ch.sid, kx: 0, master: sess.master, resumed: true, read: new RecordCipher(st, false), write: null,
            };
            this.stats.resumed++;
            this.log(`WTLS: resuming session ${toHex(ch.sid, '')} for ${peer}`);
        } else {
            let order = this.cfg.kxOrder || [KX_RSA, KX_RSA_ANON];
            if (!this.cfg.chain.length) { order = order.filter((x) => x !== KX_RSA); }
            let kx = 0;
            for (const x of order) { if (ch.kxs.indexOf(x) >= 0) { kx = x; break; } }
            if (!kx) {
                this.log(`WTLS: no key exchange in common with ${peer}`);
                this.alert(p, send, AL_FATAL, AD_HANDSHAKE_FAILURE);
                return;
            }
            const sid = resume ? this.cfg.random(8) : new Uint8Array(0);
            const msgs = [hsMessage(HS_SERVER_HELLO, concatBytes([[1], sr, [sid.length], sid,
                [ch.kxs.indexOf(kx) + 1, suite[0], suite[1], 0, SN_EXPLICIT, kr]]))];
            if (kx === KX_RSA) {
                const certs = concatBytes(this.cfg.chain.map((c) => concatBytes([[1], c])));
                const len = new Uint8Array(2);
                put16(len, 0, certs.length);
                msgs.push(hsMessage(HS_CERTIFICATE, concatBytes([len, certs])));
            } else {
                msgs.push(hsMessage(HS_SERVER_KEYX, concatBytes([[0], encodeRsaKey(this.cfg.key)])));
            }
            if (this.cfg.certRequest) { msgs.push(hsMessage(HS_CERT_REQUEST, [0, 0])); }
            msgs.push(hsMessage(HS_SERVER_DONE, []));
            flight = concatBytes(msgs.map((x, i) => plainRecord(CT_HS, i, x)));
            p.wseq = msgs.length;
            p.hs = {
                hash: [m].concat(msgs), clientRandom: cr, serverRandom: sr, bulk: suite[0], mac: suite[1], keyRefresh: kr,
                sid, kx, master: null, resumed: false, read: null, write: null,
            };
            this.stats.full++;
            this.log(`WTLS: full handshake with ${peer} (kx ${kx}, suite ${suiteName(suite[0], suite[1])})`);
        }
        p.lastHello = data;
        p.lastFlight = flight;
        p.finFlight = null;
        send(flight);
    }

    /**
     * WTLS: 10.5.7.1 RSA Encrypted Secret Message
     *
     * EncryptedSecret<0..2^16-1> (WTLS: 8.7). A secret that does not
     * decrypt, or is not the version then 19 bytes, is replaced by random
     * bytes and the handshake goes on: it then fails at the Finished, and
     * nothing tells the client which.
     */
    private clientKeyExchange(p: Peer, body: Uint8Array, peer: string): void {
        const hs = p.hs as PendingHandshake;
        const n = body.length >= 2 ? get16(body, 0) : 0;
        let secret = body.length >= 2 + n ? rsaDecrypt(this.cfg.key, body.subarray(2, 2 + n)) : null;
        if (!secret || secret.length !== 20 || secret[0] !== 1) {
            this.log(`WTLS: bad encrypted secret from ${peer}`);
            secret = this.cfg.random(20);
        }
        const master = prf(concatBytes([secret, encodeRsaKey(this.cfg.key)]), [ascii('master secret'), hs.clientRandom, hs.serverRandom], 20);
        hs.master = master;
        const st = this.state(master, hs.clientRandom, hs.serverRandom, hs.bulk, hs.mac, hs.keyRefresh);
        hs.read = new RecordCipher(st, false);
        hs.write = new RecordCipher(st, true);
    }

    /** WTLS: 10.5.9 Finished */
    private clientFinished(p: Peer, fin: Uint8Array, peer: string, send: (b: Uint8Array) => void): void {
        const hs = p.hs;
        if (!hs || !hs.master) { return; }
        const want = prf(hs.master, [label(false, ' finished'), sha1(concatBytes(hs.hash))], 12);
        if (!sameBytes(fin.subarray(3, 15), want)) {
            this.log(`WTLS: bad client Finished from ${peer}`);
            this.alert(p, send, AL_FATAL, AD_DECRYPT_ERROR);
            return;
        }
        hs.hash.push(fin);
        if (hs.resumed) {
            this.log(`WTLS: ${peer} resumed its connection`);
            p.hs = null;
            return;
        }
        const sf = hsMessage(HS_FINISHED, prf(hs.master, [label(true, ' finished'), sha1(concatBytes(hs.hash))], 12));
        p.write = hs.write;
        p.finFlight = concatBytes([plainRecord(CT_CCS, p.wseq, [1]), (p.write as RecordCipher).seal(CT_HS, 0, sf)]);
        p.wseq = 1;
        if (hs.sid.length) { this.sessions[toHex(hs.sid, '')] = { master: hs.master, bulk: hs.bulk, mac: hs.mac }; }
        p.hs = null;
        send(p.finFlight);
        this.log(`WTLS: connection with ${peer} open`);
    }
}

function ascii(s: string): number[] {
    const out: number[] = [];
    for (let i = 0; i < s.length; i++) { out.push(s.charCodeAt(i)); }
    return out;
}
