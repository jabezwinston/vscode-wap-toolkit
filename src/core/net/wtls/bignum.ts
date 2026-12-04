/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * Non-negative integers for RSA, without BigInt (the oldest page runtime
 * has none): 16-bit limbs, least significant first, in plain arrays. A
 * limb product is below 2^32, so every step is exact in a double, and
 * `>>> 16` / `& 0xFFFF` split it. Modular powers go through Montgomery
 * multiplication (CIOS); a private key with its primes uses the CRT.
 */

export type Limbs = number[];

function zeros(n: number): Limbs {
    const a: Limbs = [];
    for (let i = 0; i < n; i++) { a.push(0); }
    return a;
}

/** Drop the leading zero limbs (zero has none left). */
function trim(a: Limbs): Limbs {
    let n = a.length;
    while (n > 0 && a[n - 1] === 0) { n--; }
    a.length = n;
    return a;
}

/** RFC 3447: 4.2 OS2IP: big-endian bytes to an integer. */
export function fromBytes(b: ArrayLike<number>, start = 0, end = b.length): Limbs {
    const a = zeros((end - start + 1) >> 1);
    for (let i = end - 1, k = 0; i >= start; i--, k++) {
        a[k >> 1] |= b[i] << (8 * (k & 1));
    }
    return trim(a);
}

/** RFC 3447: 4.1 I2OSP: the integer as `len` big-endian bytes, or null when it does not fit. */
export function toBytes(a: Limbs, len: number): Uint8Array | null {
    if (byteLength(a) > len) { return null; }
    const out = new Uint8Array(len);
    for (let k = 0; k < 2 * a.length && k < len; k++) {
        out[len - 1 - k] = (a[k >> 1] >>> (8 * (k & 1))) & 0xFF;
    }
    return out;
}

export function bitLength(a: Limbs): number {
    if (a.length === 0) { return 0; }
    let top = a[a.length - 1];
    let bits = 16 * (a.length - 1);
    while (top) { bits++; top >>>= 1; }
    return bits;
}

export function byteLength(a: Limbs): number {
    return (bitLength(a) + 7) >> 3;
}

export function compare(a: Limbs, b: Limbs): number {
    if (a.length !== b.length) { return a.length < b.length ? -1 : 1; }
    for (let i = a.length - 1; i >= 0; i--) {
        if (a[i] !== b[i]) { return a[i] < b[i] ? -1 : 1; }
    }
    return 0;
}

export function add(a: Limbs, b: Limbs): Limbs {
    const n = Math.max(a.length, b.length);
    const r = zeros(n + 1);
    let carry = 0;
    for (let i = 0; i < n; i++) {
        const s = (a[i] || 0) + (b[i] || 0) + carry;
        r[i] = s & 0xFFFF;
        carry = s >>> 16;
    }
    r[n] = carry;
    return trim(r);
}

/** a - b, for a >= b. */
export function sub(a: Limbs, b: Limbs): Limbs {
    const r = zeros(a.length);
    let borrow = 0;
    for (let i = 0; i < a.length; i++) {
        let d = a[i] - (b[i] || 0) - borrow;
        borrow = d < 0 ? 1 : 0;
        if (d < 0) { d += 0x10000; }
        r[i] = d;
    }
    return trim(r);
}

export function mul(a: Limbs, b: Limbs): Limbs {
    if (!a.length || !b.length) { return []; }
    const r = zeros(a.length + b.length);
    for (let i = 0; i < a.length; i++) {
        let carry = 0;
        const ai = a[i];
        for (let j = 0; j < b.length; j++) {
            const s = r[i + j] + ai * b[j] + carry;
            r[i + j] = s & 0xFFFF;
            carry = s >>> 16;
        }
        r[i + b.length] = carry;
    }
    return trim(r);
}

/** a mod m (m > 0), a bit at a time: cheap beside a modular power. */
export function mod(a: Limbs, m: Limbs): Limbs {
    if (compare(a, m) < 0) { return a.slice(); }
    let r: Limbs = [];
    for (let bit = bitLength(a) - 1; bit >= 0; bit--) {
        r = add(r, r);
        if ((a[bit >> 4] >>> (bit & 15)) & 1) { r = add(r, [1]); }
        if (compare(r, m) >= 0) { r = sub(r, m); }
    }
    return r;
}

/**
 * Arithmetic modulo one odd m in Montgomery form (R = 2^(16n), n the
 * limbs of m): mulMont(a, b) = a * b / R mod m.
 */
export class Montgomery {
    readonly n: number;
    private readonly m: Limbs;
    private readonly minv: number;
    private readonly r2: Limbs;
    private readonly t: number[];

    constructor(m: Limbs) {
        this.m = trim(m.slice());
        this.n = this.m.length;
        if (!this.n || !(this.m[0] & 1)) { throw new Error('Montgomery: the modulus must be odd'); }
        // -m^-1 mod 2^16 by Newton's iteration: each step doubles the bits
        const m0 = this.m[0];
        let x = m0;
        for (let i = 0; i < 4; i++) { x = (x * ((2 - ((m0 * x) & 0xFFFF)) & 0xFFFF)) & 0xFFFF; }
        this.minv = (0x10000 - x) & 0xFFFF;
        this.t = zeros(this.n + 2);
        // R^2 mod m, by doubling 1 2 * 16n times
        let r: Limbs = [1];
        for (let i = 0; i < 32 * this.n; i++) {
            r = add(r, r);
            if (compare(r, this.m) >= 0) { r = sub(r, this.m); }
        }
        this.r2 = this.pad(r);
    }

    /** n limbs, zero-padded. */
    private pad(a: Limbs): number[] {
        const out = zeros(this.n);
        for (let i = 0; i < a.length && i < this.n; i++) { out[i] = a[i]; }
        return out;
    }

    /** CIOS: a and b of n limbs below m; the result likewise. */
    private mulMont(a: number[], b: number[]): number[] {
        const n = this.n, m = this.m, t = this.t;
        for (let i = 0; i < n + 2; i++) { t[i] = 0; }
        for (let i = 0; i < n; i++) {
            let carry = 0;
            const bi = b[i];
            for (let j = 0; j < n; j++) {
                const s = t[j] + a[j] * bi + carry;
                t[j] = s & 0xFFFF;
                carry = s >>> 16;
            }
            let s = t[n] + carry;
            t[n] = s & 0xFFFF;
            t[n + 1] = s >>> 16;
            const q = (t[0] * this.minv) & 0xFFFF;
            carry = (t[0] + q * m[0]) >>> 16;
            for (let j = 1; j < n; j++) {
                s = t[j] + q * m[j] + carry;
                t[j - 1] = s & 0xFFFF;
                carry = s >>> 16;
            }
            s = t[n] + carry;
            t[n - 1] = s & 0xFFFF;
            t[n] = t[n + 1] + (s >>> 16);
        }
        const out = t.slice(0, n);
        if (t[n] || !this.below(out)) {
            let borrow = 0;
            for (let i = 0; i < n; i++) {
                let d = out[i] - m[i] - borrow;
                borrow = d < 0 ? 1 : 0;
                if (d < 0) { d += 0x10000; }
                out[i] = d;
            }
        }
        return out;
    }

    private below(a: number[]): boolean {
        for (let i = this.n - 1; i >= 0; i--) {
            if (a[i] !== this.m[i]) { return a[i] < this.m[i]; }
        }
        return false;
    }

    /**
     * base^exp mod m, exp as big-endian bytes, base below m. Four bits of
     * the exponent at a time; null for an exponent of zero.
     */
    pow(base: Limbs, exp: ArrayLike<number>): Limbs | null {
        const table: number[][] = [];
        const one = this.mulMont(this.r2, this.pad([1]));
        table.push(one);
        table.push(this.mulMont(this.pad(base), this.r2));
        for (let i = 2; i < 16; i++) { table.push(this.mulMont(table[i - 1], table[1])); }
        let acc = one;
        let started = false;
        for (let i = 0; i < exp.length; i++) {
            for (let shift = 4; shift >= 0; shift -= 4) {
                const nibble = (exp[i] >>> shift) & 15;
                if (started) {
                    for (let k = 0; k < 4; k++) { acc = this.mulMont(acc, acc); }
                }
                if (nibble) {
                    acc = started ? this.mulMont(acc, table[nibble]) : table[nibble];
                    started = true;
                }
            }
        }
        if (!started) { return null; }
        return trim(this.mulMont(acc, this.pad([1])));
    }
}
