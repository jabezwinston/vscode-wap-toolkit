/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * Bytes: one reader and one writer for every binary format of the toolkit —
 * WBXML, WMLScript bytecode, WSP and WTP PDUs, WTLS records, WBMP. They hold
 * the only copy of the multi-byte integer codec those formats share, and
 * report the offset of whatever they cannot read.
 *
 * Uint8Array throughout (no Node Buffer), using only what Chromium 30 has:
 * indexing, set(), subarray() and DataView.
 */

import { fromCodePoint } from './text';

/**
 * A read past the end, or a value its format forbids, at `offset`. A plain
 * Error tagged by name: Error subclasses lose their prototype when compiled
 * to ES5, so `instanceof` would not work on the KitKat WebView.
 */
export interface ByteError extends Error {
    name: 'ByteError';
    offset: number;
}

export function byteError(message: string, offset: number): ByteError {
    const e = new Error(message) as ByteError;
    e.name = 'ByteError';
    e.offset = offset;
    return e;
}

export function isByteError(e: unknown): e is ByteError {
    return !!e && (e as { name?: unknown }).name === 'ByteError';
}

/** A copy of bytes[start, end) (Uint8Array.prototype.slice, which Chromium 30 lacks). */
export function copyBytes(bytes: Uint8Array, start = 0, end = bytes.length): Uint8Array {
    const s = Math.max(0, Math.min(start, bytes.length));
    const e = Math.max(s, Math.min(end, bytes.length));
    const out = new Uint8Array(e - s);
    out.set(bytes.subarray(s, e));
    return out;
}

/** The arrays one after another. */
export function concatBytes(parts: ArrayLike<number>[]): Uint8Array {
    let n = 0;
    for (const p of parts) { n += p.length; }
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) {
        for (let i = 0; i < p.length; i++) { out[at + i] = p[i]; }
        at += p.length;
    }
    return out;
}

/** a and b hold the same bytes. */
export function bytesEqual(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
    if (a.length !== b.length) { return false; }
    for (let i = 0; i < a.length; i++) { if (a[i] !== b[i]) { return false; } }
    return true;
}

/** Bytes from an array of numbers (each taken mod 256). */
export function toBytes(values: ArrayLike<number>): Uint8Array {
    const out = new Uint8Array(values.length);
    for (let i = 0; i < values.length; i++) { out[i] = values[i] & 0xFF; }
    return out;
}

/** "07 6a 00" — bytes as hexadecimal pairs. */
export function toHex(bytes: ArrayLike<number>, sep = ' '): string {
    const parts: string[] = [];
    for (let i = 0; i < bytes.length; i++) { parts.push((bytes[i] < 16 ? '0' : '') + bytes[i].toString(16)); }
    return parts.join(sep);
}

// ── UTF-8 ─────────────────────────────────────────────────────────────────

/** RFC 3629: 3 UTF-8 definition — the UTF-8 of s (a lone surrogate as U+FFFD). */
export function utf8Encode(s: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < s.length; i++) {
        let cp = s.charCodeAt(i);
        if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < s.length) {
            const lo = s.charCodeAt(i + 1);
            if (lo >= 0xDC00 && lo <= 0xDFFF) { cp = 0x10000 + ((cp - 0xD800) << 10) + (lo - 0xDC00); i++; }
        }
        if (cp >= 0xD800 && cp <= 0xDFFF) { cp = 0xFFFD; }
        pushUtf8(out, cp);
    }
    return toBytes(out);
}

/** Append the UTF-8 bytes of one code point. */
export function pushUtf8(out: number[], cp: number): void {
    if (cp < 0x80) { out.push(cp); }
    else if (cp < 0x800) { out.push(0xC0 | (cp >> 6), 0x80 | (cp & 0x3F)); }
    else if (cp < 0x10000) { out.push(0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F)); }
    else { out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F)); }
}

/**
 * RFC 3629: 4 Syntax of UTF-8 Byte Sequences
 *
 * The UTF-8 sequence at b[i]: [code point, length], or [-1, 1] when the
 * bytes there are not a well-formed sequence (overlong, a surrogate, past
 * U+10FFFF, or cut short).
 */
export function utf8At(b: ArrayLike<number>, i: number, end: number): [number, number] {
    const c0 = b[i];
    if (c0 < 0x80) { return [c0, 1]; }
    const cont = (k: number): boolean => i + k < end && (b[i + k] & 0xC0) === 0x80;
    if (c0 >= 0xC2 && c0 <= 0xDF && cont(1)) {
        return [((c0 & 0x1F) << 6) | (b[i + 1] & 0x3F), 2];
    }
    if ((c0 & 0xF0) === 0xE0 && cont(1) && cont(2)) {
        const v = ((c0 & 0x0F) << 12) | ((b[i + 1] & 0x3F) << 6) | (b[i + 2] & 0x3F);
        if (v >= 0x800 && (v < 0xD800 || v > 0xDFFF)) { return [v, 3]; }
    }
    if (c0 >= 0xF0 && c0 <= 0xF4 && cont(1) && cont(2) && cont(3)) {
        const v = ((c0 & 0x07) << 18) | ((b[i + 1] & 0x3F) << 12) | ((b[i + 2] & 0x3F) << 6) | (b[i + 3] & 0x3F);
        if (v >= 0x10000 && v <= 0x10FFFF) { return [v, 4]; }
    }
    return [-1, 1];
}

/** Strict UTF-8 decoding of b[start, end): null if any sequence is not well-formed. */
export function utf8DecodeStrict(b: ArrayLike<number>, start = 0, end = b.length): string | null {
    let out = '';
    for (let i = start; i < end;) {
        const r = utf8At(b, i, end);
        if (r[0] < 0) { return null; }
        out += fromCodePoint(r[0]);
        i += r[1];
    }
    return out;
}

// ── Base64 (RFC 4648: 4) ──────────────────────────────────────────────────

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64Encode(b: ArrayLike<number>): string {
    let out = '';
    for (let i = 0; i < b.length; i += 3) {
        const n = (b[i] << 16) | ((i + 1 < b.length ? b[i + 1] : 0) << 8) | (i + 2 < b.length ? b[i + 2] : 0);
        out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63) +
            (i + 1 < b.length ? B64.charAt((n >> 6) & 63) : '=') + (i + 2 < b.length ? B64.charAt(n & 63) : '=');
    }
    return out;
}

/** Decode base64 (white space ignored); null when it is not base64. */
export function base64Decode(s: string): Uint8Array | null {
    const out: number[] = [];
    let acc = 0;
    let bits = 0;
    let pad = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charAt(i);
        if (c === ' ' || c === '\n' || c === '\r' || c === '\t') { continue; }
        if (c === '=') { pad++; continue; }
        const v = B64.indexOf(c);
        if (v < 0 || pad) { return null; }
        acc = (acc << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push((acc >> bits) & 0xFF);
        }
    }
    return toBytes(out);
}

// ── Single-precision floats (WMLScript: 6.2.3) ─────────────────────────────

const F32 = new Float32Array(1);

/** x rounded to the nearest single-precision float (Math.fround, which ES5 lacks). */
export function fround(x: number): number {
    F32[0] = x;
    return F32[0];
}

// ── Reading ───────────────────────────────────────────────────────────────

/** Sequential reads from bytes; each failure is a ByteError at its offset. */
export class ByteReader {
    pos: number;
    readonly end: number;

    constructor(readonly bytes: Uint8Array, start = 0, end = bytes.length) {
        this.pos = start;
        this.end = Math.min(end, bytes.length);
    }

    get remaining(): number { return this.end - this.pos; }

    atEnd(): boolean { return this.pos >= this.end; }

    private need(n: number, what: string): void {
        if (this.pos + n > this.end) {
            throw byteError(`${what} runs past the end (${this.end - this.pos} of ${n} bytes left)`, this.pos);
        }
    }

    u8(what = 'a byte'): number {
        this.need(1, what);
        return this.bytes[this.pos++];
    }

    peek(): number { return this.pos < this.end ? this.bytes[this.pos] : -1; }

    i8(what = 'a byte'): number {
        const v = this.u8(what);
        return v >= 0x80 ? v - 0x100 : v;
    }

    u16(what = 'a 16-bit integer'): number {
        this.need(2, what);
        const b = this.bytes;
        const v = (b[this.pos] << 8) | b[this.pos + 1];
        this.pos += 2;
        return v;
    }

    i16(what = 'a 16-bit integer'): number {
        const v = this.u16(what);
        return v >= 0x8000 ? v - 0x10000 : v;
    }

    u32(what = 'a 32-bit integer'): number {
        this.need(4, what);
        const b = this.bytes;
        const v = b[this.pos] * 0x1000000 + ((b[this.pos + 1] << 16) | (b[this.pos + 2] << 8) | b[this.pos + 3]);
        this.pos += 4;
        return v;
    }

    i32(what = 'a 32-bit integer'): number {
        const v = this.u32(what);
        return v >= 0x80000000 ? v - 0x100000000 : v;
    }

    /** IEEE 754 single precision, big-endian (WMLScript: 9.4.1.3.2). */
    f32(what = 'a float'): number {
        this.need(4, what);
        const v = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.pos, 4).getFloat32(0, false);
        this.pos += 4;
        return v;
    }

    /**
     * WBXML 1.3: 5.1 Multi-byte Integers (mb_u_int32), which are also WSP's
     * uintvar (WSP: 8.1.2) and the size fields of WMLScript bytecode
     * (WMLScript: 9.2): big-endian 7-bit groups, the high bit set on all but
     * the last, at most five bytes, read unsigned.
     */
    mbUint32(what = 'a multi-byte integer'): number {
        const start = this.pos;
        let v = 0;
        for (let k = 0; k < 5; k++) {
            const b = this.u8(what);
            v = v * 128 + (b & 0x7F);
            if (!(b & 0x80)) {
                if (v > 0xFFFFFFFF) { throw byteError(`${what} is larger than 32 bits`, start); }
                return v;
            }
        }
        throw byteError(`${what} is longer than five bytes`, start);
    }

    /** The next n bytes (a view, not a copy). */
    take(n: number, what = 'data'): Uint8Array {
        if (n < 0) { throw byteError(`${what} has a negative length`, this.pos); }
        this.need(n, what);
        const v = this.bytes.subarray(this.pos, this.pos + n);
        this.pos += n;
        return v;
    }

    /** Bytes up to (not including) a 0x00, which is consumed. */
    takeUntilNul(what = 'a terminated string'): Uint8Array {
        const start = this.pos;
        let i = start;
        while (i < this.end && this.bytes[i] !== 0) { i++; }
        if (i >= this.end) { throw byteError(`${what} has no terminating 0x00`, start); }
        this.pos = i + 1;
        return this.bytes.subarray(start, i);
    }

    skip(n: number, what = 'data'): void { this.need(n, what); this.pos += n; }
}

// ── Writing ───────────────────────────────────────────────────────────────

/** A growing byte buffer. */
export class ByteWriter {
    private buf: Uint8Array;
    length = 0;

    constructor(capacity = 256) { this.buf = new Uint8Array(Math.max(16, capacity)); }

    private room(n: number): void {
        if (this.length + n <= this.buf.length) { return; }
        let cap = this.buf.length * 2;
        while (cap < this.length + n) { cap *= 2; }
        const next = new Uint8Array(cap);
        next.set(this.buf.subarray(0, this.length));
        this.buf = next;
    }

    u8(v: number): this {
        this.room(1);
        this.buf[this.length++] = v & 0xFF;
        return this;
    }

    u16(v: number): this {
        this.room(2);
        this.buf[this.length++] = (v >> 8) & 0xFF;
        this.buf[this.length++] = v & 0xFF;
        return this;
    }

    u32(v: number): this {
        this.room(4);
        const n = v >>> 0;
        this.buf[this.length++] = (n >>> 24) & 0xFF;
        this.buf[this.length++] = (n >>> 16) & 0xFF;
        this.buf[this.length++] = (n >>> 8) & 0xFF;
        this.buf[this.length++] = n & 0xFF;
        return this;
    }

    /** IEEE 754 single precision, big-endian. */
    f32(v: number): this {
        this.room(4);
        new DataView(this.buf.buffer, this.buf.byteOffset + this.length, 4).setFloat32(0, v, false);
        this.length += 4;
        return this;
    }

    /** mb_u_int32 / uintvar (see ByteReader.mbUint32). */
    mbUint32(value: number): this {
        if (value < 0 || value > 0xFFFFFFFF || value !== Math.floor(value)) {
            throw byteError(`${value} is not an unsigned 32-bit integer`, this.length);
        }
        const groups: number[] = [];
        let v = value;
        do {
            groups.unshift(v % 128);
            v = Math.floor(v / 128);
        } while (v > 0);
        for (let k = 0; k < groups.length; k++) { this.u8(groups[k] | (k < groups.length - 1 ? 0x80 : 0)); }
        return this;
    }

    bytes(b: ArrayLike<number>): this {
        this.room(b.length);
        for (let i = 0; i < b.length; i++) { this.buf[this.length++] = b[i]; }
        return this;
    }

    /** Overwrite the byte at `at` (already written). */
    patch(at: number, v: number): void { this.buf[at] = v & 0xFF; }

    /** The bytes written so far (a copy). */
    toBytes(): Uint8Array { return copyBytes(this.buf, 0, this.length); }
}

/** The mb_u_int32 / uintvar encoding of value (see ByteReader.mbUint32). */
export function encodeMbUint32(value: number): Uint8Array {
    return new ByteWriter(5).mbUint32(value).toBytes();
}
