/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * RC5-32 (32-bit words, 8-byte blocks) in CBC mode, the bulk cipher of
 * the WTLS suites the browser and the server offer: RC5_CBC (16 rounds),
 * RC5_CBC_64 and RC5_CBC_56 (12 rounds, keys expanded to 16 bytes).
 */

const P32 = 0xB7E15163;
const Q32 = 0x9E3779B9;

function rotl(x: number, n: number): number {
    n &= 31;
    return n ? (x << n) | (x >>> (32 - n)) : x;
}

function rotr(x: number, n: number): number {
    n &= 31;
    return n ? (x >>> n) | (x << (32 - n)) : x;
}

function getLe32(b: Uint8Array, at: number): number {
    return b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24);
}

function putLe32(b: Uint8Array, at: number, w: number): void {
    b[at] = w & 0xFF;
    b[at + 1] = (w >>> 8) & 0xFF;
    b[at + 2] = (w >>> 16) & 0xFF;
    b[at + 3] = (w >>> 24) & 0xFF;
}

export class Rc5 {
    private readonly s: number[];

    /**
     * RFC 2040:
     *  - 5.3 Convert secret key from bytes to words
     *  - 5.4 Initialize the expanded key table
     *  - 5.5 Mix in the secret key
     */
    constructor(key: ArrayLike<number>, private readonly rounds: number) {
        const c = Math.max(1, Math.ceil(key.length / 4));
        const l: number[] = [];
        for (let i = 0; i < c; i++) { l.push(0); }
        for (let i = key.length - 1; i >= 0; i--) { l[i >> 2] = ((l[i >> 2] << 8) | key[i]) | 0; }
        const t = 2 * rounds + 2;
        const s: number[] = [P32 | 0];
        for (let i = 1; i < t; i++) { s.push((s[i - 1] + Q32) | 0); }
        let a = 0, b = 0, i = 0, j = 0;
        for (let k = 0; k < 3 * Math.max(t, c); k++) {
            a = s[i] = rotl((s[i] + a + b) | 0, 3);
            b = l[j] = rotl((l[j] + a + b) | 0, a + b);
            i = (i + 1) % t;
            j = (j + 1) % c;
        }
        this.s = s;
    }

    /** RFC 2040: 6 Description of RC5 Block Cipher: the block at `at`, in place. */
    private encryptBlock(buf: Uint8Array, at: number): void {
        const s = this.s;
        let a = (getLe32(buf, at) + s[0]) | 0;
        let b = (getLe32(buf, at + 4) + s[1]) | 0;
        for (let r = 1; r <= this.rounds; r++) {
            a = (rotl(a ^ b, b) + s[2 * r]) | 0;
            b = (rotl(b ^ a, a) + s[2 * r + 1]) | 0;
        }
        putLe32(buf, at, a);
        putLe32(buf, at + 4, b);
    }

    private decryptBlock(buf: Uint8Array, at: number): void {
        const s = this.s;
        let a = getLe32(buf, at);
        let b = getLe32(buf, at + 4);
        for (let r = this.rounds; r >= 1; r--) {
            b = rotr((b - s[2 * r + 1]) | 0, a) ^ a;
            a = rotr((a - s[2 * r]) | 0, b) ^ b;
        }
        putLe32(buf, at, (a - s[0]) | 0);
        putLe32(buf, at + 4, (b - s[1]) | 0);
    }

    /** RFC 2040: 7 Description of RC5-CBC and RC5-CBC-Pad: whole blocks of `buf`, in place, from `iv`. */
    encryptCbc(iv: ArrayLike<number>, buf: Uint8Array): void {
        for (let pos = 0; pos + 8 <= buf.length; pos += 8) {
            for (let i = 0; i < 8; i++) { buf[pos + i] ^= pos ? buf[pos - 8 + i] : iv[i]; }
            this.encryptBlock(buf, pos);
        }
    }

    decryptCbc(iv: ArrayLike<number>, buf: Uint8Array): void {
        const prev = new Uint8Array(8);
        const cipher = new Uint8Array(8);
        for (let i = 0; i < 8; i++) { prev[i] = iv[i]; }
        for (let pos = 0; pos + 8 <= buf.length; pos += 8) {
            for (let i = 0; i < 8; i++) { cipher[i] = buf[pos + i]; }
            this.decryptBlock(buf, pos);
            for (let i = 0; i < 8; i++) { buf[pos + i] ^= prev[i]; prev[i] = cipher[i]; }
        }
    }
}
