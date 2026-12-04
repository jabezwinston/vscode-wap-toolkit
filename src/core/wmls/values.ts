/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 6.2 Variables and Data Types
 *
 * The five types and the conversions between them (WMLScript: 6.8, 6.9),
 * for the VM and the libraries alike.
 *
 *   - Integers are 32 bits; a result past them is invalid (12.4.1.2).
 *   - Floats are single precision: a result is rounded to it, invalid when
 *     not finite there (12.4.1.3), 0.0 when it underflows (12.4.1.4).
 *   - A string converts to a number only by the numeric string grammar
 *     (WMLScript: 7.4): "" and "0x10" are not numbers.
 */

import { fround } from '../util/bytes';
import { TYPE_BOOLEAN, TYPE_FLOAT, TYPE_INTEGER, TYPE_INVALID, TYPE_STRING } from './opcodes';

export type Value =
    | { type: 0; value: number }
    | { type: 1; value: number }
    | { type: 2; value: string }
    | { type: 3; value: boolean }
    | { type: 4 };

export const INT_MIN = -2147483648, INT_MAX = 2147483647;

const INVALID: Value = { type: TYPE_INVALID };
const TRUE: Value = { type: TYPE_BOOLEAN, value: true };
const FALSE: Value = { type: TYPE_BOOLEAN, value: false };
const EMPTY: Value = { type: TYPE_STRING, value: '' };

export function trunc(n: number): number {
    return n < 0 ? Math.ceil(n) : Math.floor(n);
}

/** An integer: n truncated; invalid past 32 bits (WMLScript: 12.4.1.2, 12.4.3.1). */
export function mkInt(n: number): Value {
    const t = trunc(n);
    return t >= INT_MIN && t <= INT_MAX ? { type: TYPE_INTEGER, value: t | 0 } : INVALID;
}

/** A float: n in single precision, invalid when not finite there. */
export function mkFloat(n: number): Value {
    const f = fround(n);
    return f - f === 0 ? { type: TYPE_FLOAT, value: f } : INVALID;
}

export function mkString(s: string): Value { return s === '' ? EMPTY : { type: TYPE_STRING, value: s }; }
export function mkBool(b: boolean): Value { return b ? TRUE : FALSE; }
export function mkInvalid(): Value { return INVALID; }

export function isInvalid(v: Value): boolean { return v.type === TYPE_INVALID; }

/** WMLScript: 6.2.4 Variable Type */
export function typeName(v: Value): 'integer' | 'float' | 'string' | 'boolean' | 'invalid' {
    return (['integer', 'float', 'string', 'boolean', 'invalid'] as const)[v.type];
}

// ── The numeric string grammar ────────────────────────────────────────────

/** WMLScript: 6.1.2 Whitespace and Line Breaks (and the String library's white space). */
export function isWmlsSpace(c: number): boolean {
    return c === 0x20 || c === 0x09 || c === 0x0A || c === 0x0B || c === 0x0C || c === 0x0D;
}

function isDigitCode(c: number): boolean { return c >= 0x30 && c <= 0x39; }

/**
 * The longest prefix of s from `i` that is a decimal number: [sign] digits
 * [. digits] [exponent] or [sign] . digits [exponent]. Returns where it
 * ends and whether it has a fraction or exponent; end = i when there is
 * none. `strictExponent`: an "e" with no digits after it makes the whole
 * number malformed (end = -1), as parseFloat requires (WMLScript Libraries:
 * 7.5); otherwise the number ends before the "e".
 */
export function scanDecimal(s: string, i: number, signed: boolean, strictExponent: boolean): { end: number; float: boolean } {
    const start = i;
    let float = false;
    if (signed && (s.charAt(i) === '+' || s.charAt(i) === '-')) { i++; }
    const intStart = i;
    while (i < s.length && isDigitCode(s.charCodeAt(i))) { i++; }
    let digits = i > intStart;
    if (s.charAt(i) === '.') {
        let j = i + 1;
        while (j < s.length && isDigitCode(s.charCodeAt(j))) { j++; }
        if (digits || j > i + 1) { float = true; digits = digits || j > i + 1; i = j; }
    }
    if (!digits) { return { end: start, float: false }; }
    const c = s.charAt(i);
    if (c === 'e' || c === 'E') {
        let j = i + 1;
        if (s.charAt(j) === '+' || s.charAt(j) === '-') { j++; }
        const expStart = j;
        while (j < s.length && isDigitCode(s.charCodeAt(j))) { j++; }
        if (j > expStart) { float = true; i = j; }
        else if (strictExponent) { return { end: -1, float: true }; }
    }
    return { end: i, float };
}

/**
 * WMLScript: 7.4 Numeric String Grammar
 *
 * The whole string as a number: white space, then a decimal integer or
 * float, then white space. An integer past 32 bits reads as a float.
 */
export function stringToNumber(s: string): Value {
    let i = 0;
    while (i < s.length && isWmlsSpace(s.charCodeAt(i))) { i++; }
    const r = scanDecimal(s, i, true, true);
    if (r.end <= i) { return INVALID; }
    let j = r.end;
    while (j < s.length && isWmlsSpace(s.charCodeAt(j))) { j++; }
    if (j !== s.length) { return INVALID; }
    const n = Number(s.substring(i, r.end));
    return r.float || n < INT_MIN || n > INT_MAX ? mkFloat(n) : mkInt(n);
}

// ── Conversions ───────────────────────────────────────────────────────────

/** WMLScript: 6.9 Operator Data Type Conversion Rules: an integer or a float (rule 5), or invalid. */
export function toNumberValue(v: Value): Value {
    switch (v.type) {
    case TYPE_INTEGER: case TYPE_FLOAT: return v;
    case TYPE_BOOLEAN: return mkInt(v.value ? 1 : 0);
    case TYPE_STRING: return stringToNumber(v.value);
    default: return INVALID;
    }
}

/** The number of a value that converts to one (rule 5), else null. */
export function toNumber(v: Value): number | null {
    const n = toNumberValue(v);
    return n.type === TYPE_INTEGER || n.type === TYPE_FLOAT ? n.value : null;
}

/** WMLScript: 6.8.5 Conversions to Boolean: null for invalid. */
export function toBool(v: Value): boolean | null {
    switch (v.type) {
    case TYPE_BOOLEAN: return v.value;
    case TYPE_INTEGER: case TYPE_FLOAT: return v.value !== 0;
    case TYPE_STRING: return v.value.length > 0;
    default: return null;
    }
}

/** WMLScript: 6.8.2 Conversions to String ("invalid" for invalid, as String.toString gives it). */
export function toStringValue(v: Value): string {
    switch (v.type) {
    case TYPE_INTEGER: return String(v.value);
    case TYPE_FLOAT: return formatFloat(v.value);
    case TYPE_STRING: return v.value;
    case TYPE_BOOLEAN: return v.value ? 'true' : 'false';
    default: return 'invalid';
    }
}

// ── Floats as text ────────────────────────────────────────────────────────

function stripZeros(m: string): string {
    if (m.indexOf('.') < 0) { return m; }
    let e = m.length;
    while (e > 0 && m.charAt(e - 1) === '0') { e--; }
    if (e > 0 && m.charAt(e - 1) === '.') { e--; }
    return m.substring(0, e);
}

/** C's %.*g */
export function formatG(x: number, p: number): string {
    if (x === 0) { return 1 / x < 0 ? '-0' : '0'; }
    const ex = x.toExponential(p - 1);
    const at = ex.indexOf('e');
    const e = Number(ex.substring(at + 1));
    if (e < -4 || e >= p) {
        const abs = e < 0 ? -e : e;
        return stripZeros(ex.substring(0, at)) + 'e' + (e < 0 ? '-' : '+') + (abs < 10 ? '0' : '') + abs;
    }
    return stripZeros(x.toFixed(p - 1 - e));
}

/**
 * A float as text: the shortest %g form (6 to 9 digits) that reads back as
 * the same single-precision value, as wap-browser-c writes it ("0.5",
 * "16777216", "0.33333334").
 */
export function formatFloat(f: number): string {
    for (let p = 6; ; p++) {
        const s = formatG(f, p);
        if (p >= 9 || fround(Number(s)) === f) { return s; }
    }
}

/** A value for a debugger or a log: "12 (int)", "\"x\"". */
export function describeValue(v: Value): string {
    switch (v.type) {
    case TYPE_INTEGER: return `${v.value} (int)`;
    case TYPE_FLOAT: return `${formatFloat(v.value)} (float)`;
    case TYPE_STRING: return JSON.stringify(v.value);
    case TYPE_BOOLEAN: return v.value ? 'true' : 'false';
    default: return 'invalid';
    }
}
