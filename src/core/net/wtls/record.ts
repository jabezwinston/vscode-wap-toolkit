/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WTLS: 9.2 Record Layer
 *
 * Records as the browser and the server both send them: always with a
 * sequence number (explicit sequence numbering is the only mode offered)
 * and a length; sealed with RC5-CBC and an HMAC-SHA-1 MAC, the keys of
 * each record derived from the master secret for its key refresh period.
 */

import { Rc5 } from './rc5';
import { hmacSha1, label, prf } from './sha1';

// WTLS: 9.2.1 Fragmentation: the record type octet
export const REC_LEN = 0x80;
export const REC_SEQ = 0x40;
export const REC_CIPHER = 0x20;
export const CT_CCS = 1;
export const CT_ALERT = 2;
export const CT_HS = 3;
export const CT_APP = 4;

// WTLS: 10.5.1.2 Client Hello: bulk ciphers (Table 5) and MACs (Table 6)
export const BULK_RC5_CBC_40 = 1;
export const BULK_RC5_CBC_56 = 2;
export const BULK_RC5_CBC = 3;
export const BULK_RC5_CBC_64 = 10;
export const MAC_SHA_40 = 1;
export const MAC_SHA_80 = 2;
export const MAC_SHA = 3;

/** Table 5: a bulk cipher's key material, exportable or not, RC5 rounds. RC5_CBC_40 is known, never offered. */
const BULK: { [id: number]: { material: number; exportable: boolean; rounds: number; name: string } } = {
    1: { material: 5, exportable: true, rounds: 12, name: 'RC5_CBC_40' },
    2: { material: 7, exportable: true, rounds: 12, name: 'RC5_CBC_56' },
    3: { material: 16, exportable: false, rounds: 16, name: 'RC5_CBC' },
    10: { material: 8, exportable: true, rounds: 12, name: 'RC5_CBC_64' },
};

/** Table 6: a MAC's size. */
const MAC: { [id: number]: { size: number; name: string } } = {
    1: { size: 5, name: 'SHA_40' },
    2: { size: 10, name: 'SHA_80' },
    3: { size: 20, name: 'SHA' },
};

export function bulkKnown(bulk: number): boolean { return BULK[bulk] !== undefined; }
export function macKnown(mac: number): boolean { return MAC[mac] !== undefined; }
export function macSize(mac: number): number { return MAC[mac] ? MAC[mac].size : 0; }

/** "RC5_CBC SHA_80", for the padlock and the logs. */
export function suiteName(bulk: number, mac: number): string {
    return (BULK[bulk] ? BULK[bulk].name : 'bulk ' + bulk) + ' ' + (MAC[mac] ? MAC[mac].name : 'MAC ' + mac);
}

export function put16(b: Uint8Array, at: number, v: number): void {
    b[at] = (v >>> 8) & 0xFF;
    b[at + 1] = v & 0xFF;
}

export function get16(b: ArrayLike<number>, at: number): number {
    return (b[at] << 8) | b[at + 1];
}

function u16(v: number): Uint8Array {
    const b = new Uint8Array(2);
    put16(b, 0, v);
    return b;
}

/** The connection state a direction's keys come from (WTLS: 9.1 Connection State). */
export interface CipherState {
    bulk: number;
    mac: number;
    /** Keys change every 2^keyRefresh records. */
    keyRefresh: number;
    master: Uint8Array;
    clientRandom: Uint8Array;
    serverRandom: Uint8Array;
}

interface RecordKeys {
    macKey: Uint8Array;
    rc5: Rc5;
    iv: Uint8Array;
}

/**
 * WTLS:
 *  - 9.2.3 Record Payload Protection
 *  - 11.2 Key Calculation
 *
 * One direction's protection: the client's writes or the server's. Keys
 * are made per key refresh period (and kept for the last one).
 */
export class RecordCipher {
    private epoch = -1;
    private keys: RecordKeys | undefined;

    constructor(readonly state: CipherState, private readonly serverWrite: boolean) { }

    /**
     * WTLS: 11.2 Key Calculation
     *
     * key_block = PRF(master, "<who> expansion", epoch + server_random +
     * client_random): the MAC secret, the key, the IV. An exportable
     * cipher's key and IV are then made from the key and the randoms.
     */
    private keysFor(seq: number): RecordKeys {
        const s = this.state;
        const epoch = s.keyRefresh < 16 ? seq - (seq % (1 << s.keyRefresh)) : 0;
        if (epoch !== this.epoch || !this.keys) {
            const b = BULK[s.bulk];
            const who = this.serverWrite;
            const block = prf(s.master, [label(who, ' expansion'), u16(epoch), s.serverRandom, s.clientRandom], 20 + b.material + 8);
            let key = block.subarray(20, 20 + b.material);
            let iv = block.subarray(20 + b.material);
            if (b.exportable) {
                key = prf(key, [label(who, ' write key'), s.clientRandom, s.serverRandom], 16);
                iv = prf([], [label(who, ' write IV'), u16(epoch), s.clientRandom, s.serverRandom], 8);
            }
            this.keys = { macKey: block.subarray(0, 20), rc5: new Rc5(key, b.rounds), iv };
            this.epoch = epoch;
        }
        return this.keys;
    }

    /** WTLS: 9.2.3.3 CBC Block Cipher: the record's IV is the connection's, the sequence number XORed in. */
    private recordIv(iv: Uint8Array, seq: number): Uint8Array {
        const out = new Uint8Array(8);
        for (let i = 0; i < 8; i++) { out[i] = iv[i] ^ (i % 2 ? seq & 0xFF : (seq >>> 8) & 0xFF); }
        return out;
    }

    /** WTLS: 11.3.1 MAC Calculation: over the sequence number, the type octet, the length, the data. */
    private mac(macKey: Uint8Array, seq: number, type: number, data: Uint8Array): Uint8Array {
        const head = new Uint8Array(5);
        put16(head, 0, seq);
        head[2] = type;
        put16(head, 3, data.length);
        return hmacSha1(macKey, head, data).subarray(0, macSize(this.state.mac));
    }

    /** A whole sealed record of content type `ct`. */
    seal(ct: number, seq: number, payload: Uint8Array): Uint8Array {
        const type = REC_LEN | REC_SEQ | REC_CIPHER | ct;
        const k = this.keysFor(seq);
        const mac = this.mac(k.macKey, seq, type, payload);
        const len = payload.length + mac.length;
        const pad = (8 - ((len + 1) % 8)) % 8;
        const rec = new Uint8Array(5 + len + pad + 1);
        rec[0] = type;
        put16(rec, 1, seq);
        put16(rec, 3, len + pad + 1);
        rec.set(payload, 5);
        rec.set(mac, 5 + payload.length);
        for (let i = 5 + len; i < rec.length; i++) { rec[i] = pad; }
        k.rc5.encryptCbc(this.recordIv(k.iv, seq), rec.subarray(5));
        return rec;
    }

    /** A sealed record's data, or null when it does not open (length, padding, MAC). */
    open(type: number, seq: number, fragment: Uint8Array): Uint8Array | null {
        if (!fragment.length || fragment.length % 8) { return null; }
        const k = this.keysFor(seq);
        const body = new Uint8Array(fragment.length);
        body.set(fragment);
        k.rc5.decryptCbc(this.recordIv(k.iv, seq), body);
        const pad = body[body.length - 1];
        const size = macSize(this.state.mac);
        const plain = body.length - 1 - pad - size;
        if (plain < 0) { return null; }
        let diff = 0;
        for (let i = plain + size; i < body.length; i++) { diff |= body[i] ^ pad; }
        const data = body.subarray(0, plain);
        const want = this.mac(k.macKey, seq, type, data);
        for (let i = 0; i < size; i++) { diff |= body[plain + i] ^ want[i]; }
        return diff ? null : data;
    }
}

/** A record of a datagram: its whole bytes, its fragment. */
export interface WtlsRecord {
    type: number;
    ct: number;
    seq: number;
    fragment: Uint8Array;
    raw: Uint8Array;
}

/**
 * WTLS: 9.2.1 Fragmentation
 *
 * The records of a datagram, or null when one is cut short. A record
 * without a sequence number is not one of ours (explicit numbering is the
 * only mode either side negotiates).
 */
export function parseRecords(data: Uint8Array): WtlsRecord[] | null {
    const out: WtlsRecord[] = [];
    let p = 0;
    while (p < data.length) {
        const start = p;
        const type = data[p++];
        if (!(type & REC_SEQ) || p + 2 > data.length) { return null; }
        const seq = get16(data, p);
        p += 2;
        let n = data.length - p;
        if (type & REC_LEN) {
            if (p + 2 > data.length) { return null; }
            n = get16(data, p);
            p += 2;
            if (p + n > data.length) { return null; }
        }
        out.push({ type, ct: type & 0x0F, seq, fragment: data.subarray(p, p + n), raw: data.subarray(start, p + n) });
        p += n;
    }
    return out;
}

/** A record in the clear. */
export function plainRecord(ct: number, seq: number, payload: ArrayLike<number>): Uint8Array {
    const rec = new Uint8Array(5 + payload.length);
    rec[0] = REC_LEN | REC_SEQ | ct;
    put16(rec, 1, seq);
    put16(rec, 3, payload.length);
    rec.set(payload as Uint8Array, 5);
    return rec;
}

/** WTLS: 10.2 Alert Protocol: a record's checksum, its bytes XORed in 4-byte blocks (zero-padded). */
export function checksum(raw: ArrayLike<number>): Uint8Array {
    const sum = new Uint8Array(4);
    for (let i = 0; i < raw.length; i++) { sum[i % 4] ^= raw[i]; }
    return sum;
}

/**
 * WTLS: 9.2.3.1 Explicit Sequence Numbering
 *
 * The records seen: a record seen before, or more than 31 behind the
 * newest, is dropped.
 */
export class ReplayWindow {
    private top = 0;
    private window = 0;

    seen(seq: number): boolean {
        if (seq > this.top) { return false; }
        const behind = this.top - seq;
        return behind >= 32 || ((this.window >>> behind) & 1) === 1;
    }

    accept(seq: number): void {
        if (seq > this.top) {
            const ahead = seq - this.top;
            this.window = ahead < 32 ? this.window << ahead : 0;
            this.top = seq;
        }
        const behind = this.top - seq;
        if (behind < 32) { this.window |= 1 << behind; }
    }
}

// WTLS: 10.2 Alert Protocol: levels and the descriptions used here
export const AL_WARNING = 1;
export const AL_CRITICAL = 2;
export const AL_FATAL = 3;
export const AD_BAD_RECORD_MAC = 20;
export const AD_HANDSHAKE_FAILURE = 40;
export const AD_DECODE_ERROR = 50;
export const AD_DECRYPT_ERROR = 51;
export const AD_USER_CANCELED = 90;

/** An alert's payload: level, description, the checksum of the last record received. */
export function alertPayload(level: number, desc: number, lastRx: Uint8Array): Uint8Array {
    const a = new Uint8Array(6);
    a[0] = level;
    a[1] = desc;
    a.set(lastRx, 2);
    return a;
}
