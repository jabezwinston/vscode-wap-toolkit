/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * The hashing WTLS needs: SHA-1, HMAC-SHA-1 and the WTLS pseudo-random
 * function. 32-bit words in plain numbers (`| 0` keeps them in range), so
 * it runs in the oldest page runtime too.
 */

export const SHA1_LEN = 20;

const INITIAL = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
const CONSTANTS = [0x5A827999, 0x6ED9EBA1, 0x8F1BBCDC, 0xCA62C1D6];

function rotl(x: number, n: number): number {
    return (x << n) | (x >>> (32 - n));
}

/**
 * RFC 3174: 6 Computing the Message Digest
 *
 * One incremental hash. `clone()` copies it, so a running hash of the
 * handshake can be finished for a Finished message and still go on.
 */
export class Sha1 {
    private readonly h: number[];
    private readonly block: Uint8Array;
    private readonly words: number[];
    private count: number;

    constructor() {
        this.h = INITIAL.slice();
        this.block = new Uint8Array(64);
        this.words = [];
        for (let i = 0; i < 80; i++) { this.words.push(0); }
        this.count = 0;
    }

    clone(): Sha1 {
        const c = new Sha1();
        for (let i = 0; i < 5; i++) { c.h[i] = this.h[i]; }
        c.block.set(this.block);
        c.count = this.count;
        return c;
    }

    update(data: ArrayLike<number>, start = 0, end = data.length): Sha1 {
        let used = this.count % 64;
        for (let i = start; i < end; i++) {
            this.block[used++] = data[i];
            if (used === 64) {
                this.compress();
                used = 0;
            }
        }
        this.count += end - start;
        return this;
    }

    /** RFC 3174: 4 Message Padding; the hash is finished and must not be updated after. */
    digest(): Uint8Array {
        const bits = this.count * 8;
        const tail = new Uint8Array(8);
        const high = Math.floor(bits / 0x100000000);
        const low = bits % 0x100000000;
        for (let i = 0; i < 4; i++) {
            tail[i] = (high >>> (24 - 8 * i)) & 0xFF;
            tail[4 + i] = (low >>> (24 - 8 * i)) & 0xFF;
        }
        const used = this.count % 64;
        const pad = new Uint8Array(used < 56 ? 56 - used : 120 - used);
        pad[0] = 0x80;
        this.update(pad);
        this.update(tail);
        const out = new Uint8Array(SHA1_LEN);
        for (let i = 0; i < SHA1_LEN; i++) { out[i] = (this.h[i >> 2] >>> (24 - 8 * (i & 3))) & 0xFF; }
        return out;
    }

    /** RFC 3174: 6.1 Method 1 */
    private compress(): void {
        const w = this.words;
        const b = this.block;
        for (let i = 0; i < 16; i++) {
            w[i] = (b[4 * i] << 24) | (b[4 * i + 1] << 16) | (b[4 * i + 2] << 8) | b[4 * i + 3];
        }
        for (let i = 16; i < 80; i++) { w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1); }
        let a = this.h[0], bb = this.h[1], c = this.h[2], d = this.h[3], e = this.h[4];
        for (let i = 0; i < 80; i++) {
            let f: number;
            if (i < 20) { f = (bb & c) | (~bb & d); } else if (i >= 40 && i < 60) { f = (bb & c) | (bb & d) | (c & d); } else { f = bb ^ c ^ d; }
            const t = (rotl(a, 5) + f + e + w[i] + CONSTANTS[(i / 20) | 0]) | 0;
            e = d;
            d = c;
            c = rotl(bb, 30);
            bb = a;
            a = t;
        }
        this.h[0] = (this.h[0] + a) | 0;
        this.h[1] = (this.h[1] + bb) | 0;
        this.h[2] = (this.h[2] + c) | 0;
        this.h[3] = (this.h[3] + d) | 0;
        this.h[4] = (this.h[4] + e) | 0;
    }
}

export function sha1(data: ArrayLike<number>): Uint8Array {
    return new Sha1().update(data).digest();
}

/**
 * RFC 2104: 2 Definition of HMAC
 *
 * HMAC-SHA-1 of the data parts one after the other. A key longer than the
 * 64-byte block is hashed first (WTLS's pre-master secret always is).
 */
export function hmacSha1(key: ArrayLike<number>, ...data: ArrayLike<number>[]): Uint8Array {
    const k = key.length > 64 ? sha1(key) : key;
    const ipad = new Uint8Array(64);
    const opad = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
        const byte = i < k.length ? k[i] : 0;
        ipad[i] = byte ^ 0x36;
        opad[i] = byte ^ 0x5C;
    }
    const inner = new Sha1().update(ipad);
    for (const part of data) { inner.update(part); }
    return new Sha1().update(opad).update(inner.digest()).digest();
}

/** "client" or "server", then the rest of a WTLS label, as bytes. */
export function label(server: boolean, rest: string): Uint8Array {
    const s = (server ? 'server' : 'client') + rest;
    return asciiOf(s);
}

export function asciiOf(s: string): Uint8Array {
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) { b[i] = s.charCodeAt(i) & 0xFF; }
    return b;
}

/**
 * WTLS: 11.3.2 Pseudo-random Function
 *
 * P_SHA-1(secret, seed): A(0) = seed, A(i) = HMAC(secret, A(i-1)), the
 * output HMAC(secret, A(i) + seed) for i = 1, 2, ... cut to `len`. The seed
 * is the label followed by the seed proper, passed as its parts.
 */
export function prf(secret: ArrayLike<number>, seedParts: ArrayLike<number>[], len: number): Uint8Array {
    let size = 0;
    for (const p of seedParts) { size += p.length; }
    const seed = new Uint8Array(size);
    let at = 0;
    for (const p of seedParts) { seed.set(p as Uint8Array, at); at += p.length; }
    const out = new Uint8Array(len);
    let chain: Uint8Array = hmacSha1(secret, seed);
    let pos = 0;
    while (pos < len) {
        const block = hmacSha1(secret, chain, seed);
        for (let i = 0; i < block.length && pos < len; i++) { out[pos++] = block[i]; }
        chain = hmacSha1(secret, chain);
    }
    return out;
}
