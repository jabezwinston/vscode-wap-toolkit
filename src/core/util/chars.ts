/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 01-Dec-2026
 *
 * Character classes, by code point. Every scanner in src/core is built on
 * these instead of regular expressions: the classes are the grammars'
 * own productions, named for where they come from, and they read the same
 * on every engine (ES5 included).
 */

// ── ASCII ─────────────────────────────────────────────────────────────────

export const TAB = 0x09, LF = 0x0A, CR = 0x0D, SPACE = 0x20;

export function isDigit(c: number): boolean { return c >= 0x30 && c <= 0x39; }

export function isAsciiAlpha(c: number): boolean {
    return (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A);
}

export function isAsciiAlnum(c: number): boolean { return isAsciiAlpha(c) || isDigit(c); }

export function isHexDigit(c: number): boolean {
    return isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
}

/** The value of a hexadecimal digit, or -1. */
export function hexValue(c: number): number {
    if (isDigit(c)) { return c - 0x30; }
    if (c >= 0x41 && c <= 0x46) { return c - 0x41 + 10; }
    if (c >= 0x61 && c <= 0x66) { return c - 0x61 + 10; }
    return -1;
}

/** ASCII letters lower-cased; every other character as it is. */
export function lowerAscii(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        out += c >= 0x41 && c <= 0x5A ? String.fromCharCode(c + 0x20) : s.charAt(i);
    }
    return out;
}

/** ASCII letters upper-cased; every other character as it is. */
export function upperAscii(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        out += c >= 0x61 && c <= 0x7A ? String.fromCharCode(c - 0x20) : s.charAt(i);
    }
    return out;
}

/** a === b, ASCII letters compared without case. */
export function equalsIgnoreAsciiCase(a: string, b: string): boolean {
    return a.length === b.length && lowerAscii(a) === lowerAscii(b);
}

/** Only the ASCII letters and digits of s, lower-cased ("ISO_8859-1" → "iso88591"). */
export function alnumKey(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (isAsciiAlnum(c)) { out += c >= 0x41 && c <= 0x5A ? String.fromCharCode(c + 0x20) : s.charAt(i); }
    }
    return out;
}

/** s has at least one character, and every one is an ASCII digit. */
export function isDigits(s: string): boolean {
    if (!s) { return false; }
    for (let i = 0; i < s.length; i++) { if (!isDigit(s.charCodeAt(i))) { return false; } }
    return true;
}

// ── XML 1.0 (Fifth Edition) ───────────────────────────────────────────────

/** XML 1.0: 2.3 [3] S: space, tab, carriage return, line feed. */
export function isXmlSpace(c: number): boolean {
    return c === SPACE || c === TAB || c === LF || c === CR;
}

/** XML 1.0: 2.2 [2] Char: the characters a document may contain. */
export function isXmlChar(cp: number): boolean {
    return cp === TAB || cp === LF || cp === CR || (cp >= 0x20 && cp <= 0xD7FF) ||
        (cp >= 0xE000 && cp <= 0xFFFD) || (cp >= 0x10000 && cp <= 0x10FFFF);
}

/** XML 1.0: 2.3 [4] NameStartChar. */
export function isXmlNameStart(cp: number): boolean {
    return cp === 0x3A || cp === 0x5F || isAsciiAlpha(cp) ||
        (cp >= 0xC0 && cp <= 0xD6) || (cp >= 0xD8 && cp <= 0xF6) || (cp >= 0xF8 && cp <= 0x2FF) ||
        (cp >= 0x370 && cp <= 0x37D) || (cp >= 0x37F && cp <= 0x1FFF) || (cp >= 0x200C && cp <= 0x200D) ||
        (cp >= 0x2070 && cp <= 0x218F) || (cp >= 0x2C00 && cp <= 0x2FEF) || (cp >= 0x3001 && cp <= 0xD7FF) ||
        (cp >= 0xF900 && cp <= 0xFDCF) || (cp >= 0xFDF0 && cp <= 0xFFFD) || (cp >= 0x10000 && cp <= 0xEFFFF);
}

/** XML 1.0: 2.3 [4a] NameChar. */
export function isXmlNameChar(cp: number): boolean {
    return isXmlNameStart(cp) || cp === 0x2D || cp === 0x2E || isDigit(cp) || cp === 0xB7 ||
        (cp >= 0x300 && cp <= 0x36F) || (cp >= 0x203F && cp <= 0x2040);
}

/** s matches XML 1.0: 2.3 [5] Name. */
export function isXmlName(s: string): boolean {
    if (!s) { return false; }
    for (let i = 0; i < s.length; i++) {
        let cp = s.charCodeAt(i);
        if (cp >= 0xD800 && cp <= 0xDBFF && i + 1 < s.length) {
            cp = 0x10000 + ((cp - 0xD800) << 10) + (s.charCodeAt(++i) - 0xDC00);
        }
        if (!(i === 0 ? isXmlNameStart(cp) : isXmlNameChar(cp))) { return false; }
    }
    return true;
}

/** s matches XML 1.0: 2.3 [7] Nmtoken. */
export function isXmlNmtoken(s: string): boolean {
    if (!s) { return false; }
    for (let i = 0; i < s.length; i++) { if (!isXmlNameChar(s.charCodeAt(i))) { return false; } }
    return true;
}

/** XML 1.0: 2.3 [13] PubidChar. */
export function isPubidChar(c: number): boolean {
    return c === SPACE || c === CR || c === LF || isAsciiAlnum(c) || "-'()+,./:=?;!*#@$_%".indexOf(String.fromCharCode(c)) >= 0;
}

// ── URLs ──────────────────────────────────────────────────────────────────

/**
 * RFC 2396: 2.3 Unreserved Characters, the set WML and WMLScript leave
 * unescaped (WML 1.3: 10.3.1; WMLScript Libraries: 10.12): letters, digits
 * and - _ . ! ~ * ' ( )
 */
export function isUrlUnreserved(c: number): boolean {
    return isAsciiAlnum(c) || c === 0x2D || c === 0x5F || c === 0x2E || c === 0x21 || c === 0x7E ||
        c === 0x2A || c === 0x27 || c === 0x28 || c === 0x29;
}

/** RFC 3986: 3.1 Scheme: ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) after the first. */
export function isSchemeChar(c: number): boolean {
    return isAsciiAlnum(c) || c === 0x2B || c === 0x2D || c === 0x2E;
}

// ── WML variables ─────────────────────────────────────────────────────────

/** WML 1.3: 10.3.1 Variable Substitution: a name starts with a letter or "_"... */
export function isVarStart(c: number): boolean { return isAsciiAlpha(c) || c === 0x5F; }

/** ...and goes on with letters, digits and "_". */
export function isVarChar(c: number): boolean { return isAsciiAlnum(c) || c === 0x5F; }

/** s is a WML variable name (WML 1.3: 10.3.1): [A-Za-z_][A-Za-z0-9_]* */
export function isVarName(s: string): boolean {
    if (!s || !isVarStart(s.charCodeAt(0))) { return false; }
    for (let i = 1; i < s.length; i++) { if (!isVarChar(s.charCodeAt(i))) { return false; } }
    return true;
}
