/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * Strings: code points without the ES2015 String methods (src/core runs on
 * Chromium 30), and escaping for HTML and XML.
 */

import { isXmlSpace } from './chars';

/** The last Unicode code point. */
export const MAX_CODE_POINT = 0x10FFFF;

/** The string of one code point (String.fromCodePoint, which ES5 lacks). */
export function fromCodePoint(cp: number): string {
    if (cp < 0x10000) { return String.fromCharCode(cp); }
    const v = cp - 0x10000;
    return String.fromCharCode(0xD800 + (v >> 10), 0xDC00 + (v & 0x3FF));
}

/** The code point at s[i], joining a surrogate pair (String.prototype.codePointAt). */
export function codePointAt(s: string, i: number): number {
    const hi = s.charCodeAt(i);
    if (hi >= 0xD800 && hi <= 0xDBFF && i + 1 < s.length) {
        const lo = s.charCodeAt(i + 1);
        if (lo >= 0xDC00 && lo <= 0xDFFF) { return 0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00); }
    }
    return hi;
}

/** UTF-16 units a code point takes. */
export function unitsOf(cp: number): number { return cp >= 0x10000 ? 2 : 1; }

/** A code point is a surrogate, which is never a character by itself. */
export function isSurrogate(cp: number): boolean { return cp >= 0xD800 && cp <= 0xDFFF; }

/** Text for HTML content or an attribute value in either quote: & < > " ' escaped. */
export function escapeHtml(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charAt(i);
        switch (c) {
        case '&': out += '&amp;'; break;
        case '<': out += '&lt;'; break;
        case '>': out += '&gt;'; break;
        case '"': out += '&quot;'; break;
        case "'": out += '&#39;'; break;
        default: out += c;
        }
    }
    return out;
}

/** Text for XML character data: & < > escaped (escaping every > also covers "]]>"). */
export function escapeXmlText(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charAt(i);
        if (c === '&') { out += '&amp;'; } else if (c === '<') { out += '&lt;'; } else if (c === '>') { out += '&gt;'; } else { out += c; }
    }
    return out;
}

/** Text for an XML attribute value in double quotes. */
export function escapeXmlAttr(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charAt(i);
        switch (c) {
        case '&': out += '&amp;'; break;
        case '<': out += '&lt;'; break;
        case '"': out += '&quot;'; break;
        case '\t': out += '&#9;'; break;
        case '\n': out += '&#10;'; break;
        case '\r': out += '&#13;'; break;
        default: out += c;
        }
    }
    return out;
}

/** s without XML white space (XML 1.0: 2.3 S) at either end. */
export function trimXmlSpace(s: string): string {
    let a = 0;
    let b = s.length;
    while (a < b && isXmlSpace(s.charCodeAt(a))) { a++; }
    while (b > a && isXmlSpace(s.charCodeAt(b - 1))) { b--; }
    return s.substring(a, b);
}

/** Every run of XML white space as one space, none at either end. */
export function collapseXmlSpace(s: string): string {
    let out = '';
    let space = false;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (isXmlSpace(c)) { space = out.length > 0; continue; }
        if (space) { out += ' '; space = false; }
        out += s.charAt(i);
    }
    return out;
}

/** s is empty or only XML white space. */
export function isBlank(s: string): boolean {
    for (let i = 0; i < s.length; i++) { if (!isXmlSpace(s.charCodeAt(i))) { return false; } }
    return true;
}

/** s split at each occurrence of sep (a plain string, never a pattern). */
export function splitOn(s: string, sep: string): string[] {
    const out: string[] = [];
    let from = 0;
    for (;;) {
        const at = s.indexOf(sep, from);
        if (at < 0) { out.push(s.substring(from)); return out; }
        out.push(s.substring(from, at));
        from = at + sep.length;
    }
}

/** s with every occurrence of `find` replaced by `by` (String.prototype.replaceAll). */
export function replaceAll(s: string, find: string, by: string): string {
    return find ? splitOn(s, find).join(by) : s;
}

/** n as `width` hexadecimal digits, upper case ("0x" not included). */
export function hex(n: number, width: number): string {
    let s = n.toString(16).toUpperCase();
    while (s.length < width) { s = '0' + s; }
    return s;
}
