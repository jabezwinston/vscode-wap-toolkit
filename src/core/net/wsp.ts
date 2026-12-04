/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 28-Mar-2026
 *
 * WSP: 8 WSP Data Unit Structure and Encoding
 *
 * The WSP PDUs and their headers, both ways, in one place: the browser
 * builds Get, Post and Connect and reads a Reply; the WAP server reads a
 * Get or Post and builds a Reply or ConnectReply. Headers cross this
 * module as HTTP text (lower-case names, the values as HTTP writes them),
 * so the session and the server never see the binary form.
 *
 * A client that sends no Encoding-Version is answered in encoding 1.2
 * (WSP: 8.4.2.70), so the fields of later encodings (Set-Cookie, Cookie)
 * go by their names, with text values (WSP: 8.4.1.1, 8.4.1.2).
 */

import { ByteReader, ByteWriter, utf8DecodeStrict, utf8Encode } from '../util/bytes';
import { charsetByMib, charsetByName, charsetFromContentType, charsetMib } from '../util/charset';
import { isDigit, lowerAscii } from '../util/chars';

// WSP: 8.2.1 PDU Common Fields (Table 34: PDU types)
export const WSP_CONNECT = 0x01;
export const WSP_CONNECT_REPLY = 0x02;
export const WSP_REPLY = 0x04;
export const WSP_DISCONNECT = 0x05;
export const WSP_GET = 0x40;
export const WSP_POST = 0x60;

/** Connect's version: 1.0 (WSP: 8.2.2.1). */
export const WSP_VERSION = 0x10;

// WSP: 8.4.2.1 Basic rules
//
// The first octet of a value: 0-30 a Short-length, 31 the Length-quote
// before a uintvar length, 32-127 text (127 the Quote of a Text-string),
// 128-255 a Short-integer (the value in its low 7 bits).
const SHORT_LENGTH_MAX = 30;
const LENGTH_QUOTE = 31;
const TEXT_MIN = 32;
const QUOTE = 127;
const SHORT_INT = 0x80;
const DQUOTE = 0x22;

// Table 39 (header field names) and Table 38 (parameters), the ones read or written
const H_ACCEPT = 0x00, H_ACCEPT_CHARSET = 0x01, H_CACHE_CONTROL = 0x08, H_CONTENT_LENGTH = 0x0D,
    H_CONTENT_RANGE = 0x10, H_CONTENT_TYPE = 0x11, H_LOCATION = 0x1C, H_RANGE = 0x23, H_REFERER = 0x24,
    H_USER_AGENT = 0x29, H_CONTENT_RANGE_13 = 0x3E, H_SET_COOKIE = 0x41, H_COOKIE = 0x42;
const P_CHARSET = 0x01, P_DOMAIN = 0x0D, P_MAX_AGE = 0x0E, P_PATH = 0x0F, P_SECURE = 0x10,
    P_DOMAIN_14 = 0x1C, P_PATH_14 = 0x1D;
const BYTE_RANGE = 0x80, SUFFIX_BYTE_RANGE = 0x81, NO_CACHE = 0x00;

/** The field names this module reads, by code (Table 39); the rest are skipped. */
const FIELD_NAMES: { [code: number]: string } = {
    0x00: 'accept', 0x01: 'accept-charset', 0x08: 'cache-control', 0x0D: 'content-length',
    0x10: 'content-range', 0x11: 'content-type', 0x1C: 'location', 0x23: 'range', 0x24: 'referer',
    0x29: 'user-agent', 0x3B: 'accept-charset', 0x3D: 'cache-control', 0x3E: 'content-range',
    0x41: 'set-cookie', 0x42: 'cookie', 0x47: 'cache-control',
};

/**
 * WSP: 8.4.2.24 Content type field
 *
 * The well-known media types (Table 40, kept by the WAP Forum's naming
 * authority) of encodings 1.1 and 1.2: their codes are what a client that
 * sends no Encoding-Version may be sent.
 */
export const CONTENT_TYPES: string[] = [
    '*/*', 'text/*', 'text/html', 'text/plain', 'text/x-hdml', 'text/x-ttml', 'text/x-vCalendar',
    'text/x-vCard', 'text/vnd.wap.wml', 'text/vnd.wap.wmlscript', 'text/vnd.wap.wta-event', 'multipart/*',
    'multipart/mixed', 'multipart/form-data', 'multipart/byterantes', 'multipart/alternative', 'application/*',
    'application/java-vm', 'application/x-www-form-urlencoded', 'application/x-hdmlc',
    'application/vnd.wap.wmlc', 'application/vnd.wap.wmlscriptc', 'application/vnd.wap.wta-eventc',
    'application/vnd.wap.uaprof', 'application/vnd.wap.wtls-ca-certificate',
    'application/vnd.wap.wtls-user-certificate', 'application/x-x509-ca-cert', 'application/x-x509-user-cert',
    'image/*', 'image/gif', 'image/jpeg', 'image/tiff', 'image/png', 'image/vnd.wap.wbmp',
    'application/vnd.wap.multipart.*', 'application/vnd.wap.multipart.mixed',
    'application/vnd.wap.multipart.form-data', 'application/vnd.wap.multipart.byteranges',
    'application/vnd.wap.multipart.alternative', 'application/xml', 'text/xml', 'application/vnd.wap.wbxml',
    'application/x-x968-cross-cert', 'application/x-x968-ca-cert', 'application/x-x968-user-cert',
    'text/vnd.wap.si', 'application/vnd.wap.sic', 'text/vnd.wap.sl', 'application/vnd.wap.slc',
];

/** A media type's code in Table 40; -1 when it has none. */
export function contentTypeCode(media: string): number {
    const m = lowerAscii(media);
    for (let i = 0; i < CONTENT_TYPES.length; i++) {
        if (lowerAscii(CONTENT_TYPES[i]) === m) { return i; }
    }
    return -1;
}

// ── Status (Table 36) ─────────────────────────────────────────────────────

/**
 * WSP: 8.2.3.3 Reply
 *
 * A Reply's status → its HTTP status (Table 36): the high nibble is the
 * class for 1xx-3xx, the low nibble the detail; the 4xx run on past 0x4F
 * (416 = 0x50, 417 = 0x51) and the 5xx start at 0x60.
 */
export function statusToHttp(s: number): number {
    if (s >= 0x60) { return 500 + s - 0x60; }
    if (s >= 0x40) { return 400 + s - 0x40; }
    return (s >> 4) * 100 + (s & 0x0F);
}

/** An HTTP status → its Reply status (Table 36); one the table lacks gets its class's first code. */
export function httpToStatus(h: number): number {
    const hi = Math.floor(h / 100);
    const lo = h % 100;
    const assigned = (hi === 1 && lo <= 1) || (hi === 2 && lo <= 6) ||
        (hi === 3 && lo <= 7 && lo !== 6) || (hi === 4 && lo <= 17) || (hi === 5 && lo <= 5);
    if (!assigned) { return hi >= 1 && hi <= 4 ? hi << 4 : 0x60; }
    return hi === 5 ? 0x60 + lo : (hi << 4) + lo;
}

// ── Values ────────────────────────────────────────────────────────────────

/** Header text: ASCII as is, anything else as UTF-8. */
function textBytes(s: string): Uint8Array { return utf8Encode(s); }

function bytesText(b: Uint8Array, start: number, end: number): string {
    const u = utf8DecodeStrict(b, start, end);
    if (u !== null) { return u; }
    let s = '';
    for (let i = start; i < end; i++) { s += String.fromCharCode(b[i]); }
    return s;
}

/** A Text-string: the text, a Quote first when it starts past 127, then End-of-string. */
function writeText(w: ByteWriter, s: string): void {
    const b = textBytes(s);
    if (b.length && b[0] >= SHORT_INT) { w.u8(QUOTE); }
    w.bytes(b).u8(0);
}

/** An Integer-value: a Short-integer below 128, else a Long-integer (Short-length, then big-endian octets). */
function writeInteger(w: ByteWriter, n: number): void {
    if (n < SHORT_INT) { w.u8(SHORT_INT | n); return; }
    const octets: number[] = [];
    for (let v = n; v > 0; v = Math.floor(v / 256)) { octets.unshift(v % 256); }
    w.u8(octets.length).bytes(octets);
}

/** A value with its Value-length before it (WSP: 8.4.2.2). */
function writeWithLength(w: ByteWriter, value: Uint8Array): void {
    if (value.length <= SHORT_LENGTH_MAX) { w.u8(value.length); } else { w.u8(LENGTH_QUOTE).mbUint32(value.length); }
    w.bytes(value);
}

/** Reading the values of one header block, never past its end. */
class Values {
    pos: number;
    constructor(readonly b: Uint8Array, start: number, readonly end: number) { this.pos = start; }

    get done(): boolean { return this.pos >= this.end; }
    peek(): number { return this.pos < this.end ? this.b[this.pos] : -1; }

    /** A uintvar (WSP: 8.1.2); -1 when it is cut short. */
    uintvar(): number {
        const r = new ByteReader(this.b, this.pos, this.end);
        try { const v = r.mbUint32('a uintvar'); this.pos = r.pos; return v; } catch { this.pos = this.end; return -1; }
    }

    /**
     * WSP: 8.4.2.2 Length
     *
     * A Value-length: a Short-length, or Length-quote and a uintvar; cut to
     * what is left of the block.
     */
    length(): number {
        let n = this.b[this.pos++];
        if (n === LENGTH_QUOTE) { n = this.uintvar(); if (n < 0) { return 0; } }
        return Math.min(n, Math.max(this.end - this.pos, 0));
    }

    /** Text to its End-of-string, past a Quote (127) or a quote octet given. */
    text(quote = QUOTE): string {
        if (this.peek() === quote || this.peek() === QUOTE) { this.pos++; }
        const start = this.pos;
        while (this.pos < this.end && this.b[this.pos] !== 0) { this.pos++; }
        const s = bytesText(this.b, start, this.pos);
        if (this.pos < this.end) { this.pos++; }
        return s;
    }

    /** An Integer-value: a Short-integer or a Long-integer; -1 when it is neither. */
    integer(): number {
        const v = this.peek();
        if (v < 0) { return -1; }
        if (v & SHORT_INT) { this.pos++; return v & 0x7F; }
        if (v < 1 || v > SHORT_LENGTH_MAX) { return -1; }
        this.pos++;
        let n = 0;
        for (let k = 0; k < v; k++) { n = n * 256 + (this.pos < this.end ? this.b[this.pos++] : 0); }
        return n;
    }

    /**
     * WSP: 8.4.1.2 Field values
     *
     * Past one value of any encoding: a Short-integer, Value-length and its
     * octets, or text to its End-of-string.
     */
    skip(): void {
        const v = this.peek();
        if (v < 0) { return; }
        if (v & SHORT_INT) { this.pos++; return; }
        if (v <= LENGTH_QUOTE) { const n = this.length(); this.pos += n; return; }
        this.text();
    }

    /** The value at pos as a block of its own: [start, end) of its content. */
    extent(): { start: number; end: number; kind: 'short' | 'length' | 'text' } {
        const v = this.peek();
        if (v & SHORT_INT) { this.pos++; return { start: this.pos - 1, end: this.pos, kind: 'short' }; }
        if (v <= LENGTH_QUOTE) {
            const n = this.length();
            const start = this.pos;
            this.pos += n;
            return { start, end: start + n, kind: 'length' };
        }
        const start = this.pos;
        this.text();
        return { start, end: this.pos, kind: 'text' };
    }
}

// ── Content-Type ──────────────────────────────────────────────────────────

/** A media type and its charset; '' for either when it is not known. */
export interface MediaType { media: string; charset: string }

/** "type; charset=x; ..." → the type and its charset. */
export function splitContentType(ct: string): MediaType {
    const semi = ct.indexOf(';');
    const media = (semi < 0 ? ct : ct.substring(0, semi)).trim();
    return { media, charset: charsetFromContentType(ct) };
}

/**
 * WSP:
 *  - 8.4.2.24 Content type field
 *  - 8.4.2.4 Parameter
 *
 * A Content-type-value: a Constrained-media (a Short-integer or
 * Extension-Media), or the general form, Value-length then a Media-type
 * (Well-known-media, an Integer-value, or Extension-Media) and its
 * Parameters. Of those only Charset (a Well-known-charset, a MIBenum; or
 * Any-charset, which names none) is kept; the rest are skipped by their
 * encoding. A Well-known-media past Table 40, or a Long-integer one, is no
 * type known here: application/octet-stream (RFC 9110: 8.3).
 */
function readContentType(v: Values): MediaType {
    const first = v.peek();
    if (first < 0) { return { media: '', charset: '' }; }
    if (first & SHORT_INT) {
        v.pos++;
        return { media: CONTENT_TYPES[first & 0x7F] || 'application/octet-stream', charset: '' };
    }
    if (first >= TEXT_MIN) { return { media: v.text(), charset: '' }; }
    const len = v.length();
    const inner = new Values(v.b, v.pos, v.pos + len);
    v.pos += len;
    let media = 'application/octet-stream';
    const m = inner.peek();
    if (m >= TEXT_MIN && m < SHORT_INT) { media = inner.text(); } else {
        const code = inner.integer();
        if (code >= 0 && code < CONTENT_TYPES.length && (m & SHORT_INT)) { media = CONTENT_TYPES[code]; }
    }
    let charset = '';
    while (!inner.done) {
        const t = inner.peek();
        if (t >= TEXT_MIN && t < SHORT_INT) { inner.text(); inner.skip(); continue; }   // Untyped-parameter
        const token = inner.integer();
        if (token < 0) { break; }
        if (token === P_CHARSET && (inner.peek() & SHORT_INT || (inner.peek() >= 1 && inner.peek() <= 4))) {
            const mib = inner.integer();
            charset = mib > 0 ? charsetByMib(mib) : '';
        } else {
            inner.skip();
        }
    }
    return { media, charset };
}

function writeContentType(w: ByteWriter, ct: string): void {
    const t = splitContentType(ct);
    const code = contentTypeCode(t.media);
    const mib = t.charset ? charsetMib(t.charset) : 0;
    if (!mib) {
        if (code >= 0) { w.u8(SHORT_INT | code); } else { writeText(w, t.media); }
        return;
    }
    const inner = new ByteWriter(32);
    if (code >= 0) { inner.u8(SHORT_INT | code); } else { writeText(inner, t.media); }
    inner.u8(SHORT_INT | P_CHARSET);
    writeInteger(inner, mib);
    writeWithLength(w, inner.toBytes());
}

// ── Set-Cookie ────────────────────────────────────────────────────────────

/**
 * WSP:
 *  - 8.4.2.68 Set-Cookie field
 *  - 8.4.2.3 Parameter Values
 *
 * A binary Set-Cookie-value, after its Value-length: Cookie-version,
 * Cookie-name, Cookie-val, then Parameters. Returned as the text the
 * cookie jar reads ("sid=1; Domain=x.com; Path=/; Max-Age=60; Secure"), or
 * '' when it has no name. Table 38's Domain (0x0D; 1.4: 0x1C, a
 * Text-value that may be a Quoted-string), Path (0x0F; 1.4: 0x1D), Max-Age
 * and Secure become those attributes; an Untyped-parameter (a name with no
 * token, such as Expires) is kept as text; the other well-known ones are
 * skipped by their encoding.
 */
function readSetCookie(v: Values): string {
    const value = (quote: number): string => {
        const c = v.peek();
        if (c < 0) { return ''; }
        if ((c & SHORT_INT) || (c >= 1 && c <= SHORT_LENGTH_MAX)) { return String(v.integer()); }
        if (c === LENGTH_QUOTE) { v.skip(); return ''; }
        return v.text(quote);
    };
    value(QUOTE);                           // Cookie-version
    const name = value(QUOTE);
    const val = value(QUOTE);
    if (!name) { return ''; }
    let text = name + '=' + val;
    while (!v.done) {
        const c = v.peek();
        if ((c & SHORT_INT) || (c >= 1 && c <= SHORT_LENGTH_MAX)) {
            const token = v.integer();
            const pv = value(token === P_DOMAIN_14 || token === P_PATH_14 ? DQUOTE : QUOTE);
            if (token === P_DOMAIN || token === P_DOMAIN_14) { text += '; Domain=' + pv; } else if (token === P_PATH || token === P_PATH_14) { text += '; Path=' + pv; } else if (token === P_MAX_AGE) { text += '; Max-Age=' + pv; } else if (token === P_SECURE) { text += '; Secure'; }
        } else if (c >= TEXT_MIN) {
            const key = value(DQUOTE);
            const pv = value(DQUOTE);
            text += '; ' + key + (pv ? '=' + pv : '');
        } else {
            break;
        }
    }
    return text;
}

// ── Headers ───────────────────────────────────────────────────────────────

/** Headers as HTTP text: lower-case names; Set-Cookie (repeatable) as a list. */
export interface WspHeaders {
    [name: string]: string | string[];
}

function addHeader(h: WspHeaders, name: string, value: string): void {
    if (name === 'set-cookie') {
        const list = (h[name] as string[]) || [];
        list.push(value);
        h[name] = list;
        return;
    }
    const prev = h[name];
    h[name] = prev === undefined ? value : prev + ', ' + value;
}

/** WSP: 8.4.2.7 Accept field: a Short-integer, Extension-Media, or the general form (its media type). */
function readAccept(v: Values): string {
    const c = v.peek();
    if (c & SHORT_INT) { v.pos++; return CONTENT_TYPES[c & 0x7F] || ''; }
    if (c >= TEXT_MIN) { return v.text(); }
    const len = v.length();
    const inner = new Values(v.b, v.pos, v.pos + len);
    v.pos += len;
    return readContentType(inner).media;
}

/**
 * WSP: 8.4.2.8 Accept charset field
 *
 * Any-charset (128), a MIBenum (an Integer-value), or the general form:
 * Value-length, then the charset (an Integer-value or Token-text) and an
 * optional Q-value. A Short-length followed by a Short-integer or text is
 * the general form; followed by anything else, a Long-integer.
 */
function readAcceptCharset(v: Values): string {
    const c = v.peek();
    if (c === SHORT_INT) { v.pos++; return '*'; }
    if (c >= TEXT_MIN && c < SHORT_INT) { return v.text(); }
    const next = v.pos + 1 < v.end ? v.b[v.pos + 1] : -1;
    if (c === LENGTH_QUOTE || (c <= SHORT_LENGTH_MAX && next >= TEXT_MIN)) {
        const len = v.length();
        const inner = new Values(v.b, v.pos, v.pos + len);
        v.pos += len;
        const t = inner.peek();
        if (t === SHORT_INT) { return '*'; }
        if (t >= TEXT_MIN && t < SHORT_INT) { return inner.text(); }
        const mib = inner.integer();
        return mib > 0 ? charsetByMib(mib) : '';
    }
    const mib = v.integer();
    if (mib < 0) { v.skip(); return ''; }
    return mib > 0 ? charsetByMib(mib) : '';
}

/**
 * WSP:
 *  - 8.4.2.42 Range field
 *  - 8.4.2.23 Content range field
 *
 * Range: Value-length, Byte-range (First-byte-pos and an optional
 * Last-byte-pos) or Suffix-byte-range (Suffix-length), uintvars. Returned as
 * HTTP writes it ("bytes=300-555", "bytes=-100").
 */
function readRange(v: Values): string {
    const len = v.length();
    const inner = new Values(v.b, v.pos, v.pos + len);
    v.pos += len;
    const kind = inner.b[inner.pos++];
    if (kind === BYTE_RANGE) {
        const first = inner.uintvar();
        if (first < 0) { return ''; }
        const last = inner.done ? -1 : inner.uintvar();
        return 'bytes=' + first + '-' + (last >= 0 ? String(last) : '');
    }
    if (kind === SUFFIX_BYTE_RANGE) { const n = inner.uintvar(); return n < 0 ? '' : 'bytes=-' + n; }
    return '';
}

/** Content-Range: First-byte-pos and Entity-length (uintvars; 1.3: '*', 128, for unknown); "first/size". */
function readContentRange(v: Values): string {
    const len = v.length();
    const inner = new Values(v.b, v.pos, v.pos + len);
    v.pos += len;
    const first = inner.uintvar();
    const size = inner.peek() === SHORT_INT ? -1 : inner.uintvar();
    if (first < 0) { return ''; }
    return 'bytes ' + first + '-*/' + (size >= 0 ? String(size) : '*');
}

/**
 * WSP:
 *  - 8.4 Header Encoding
 *  - 8.4.2.6 Header
 *
 * A header block → HTTP text. Each header is a well-known field name (a
 * Short-integer, Table 39) and its value, or an Application-header:
 * Token-text then a Text-string. A Shift-sequence changes the code page;
 * the headers of any page but the first are skipped. `contentTypeFirst`:
 * the block of a Reply or Post, which starts with the Content-Type's value.
 */
export function decodeHeaders(b: Uint8Array, start: number, end: number, contentTypeFirst: boolean): WspHeaders {
    const h: WspHeaders = {};
    const v = new Values(b, start, Math.min(end, b.length));
    if (contentTypeFirst && !v.done) {
        const ct = readContentType(v);
        if (ct.media) { h['content-type'] = ct.media + (ct.charset ? '; charset=' + ct.charset : ''); }
    }
    let page = 1;
    while (!v.done) {
        const c = v.peek();
        if (c === QUOTE) { v.pos++; page = v.done ? page : v.b[v.pos++]; continue; }     // Shift-delimiter, Page-identity
        if (c >= 1 && c < TEXT_MIN) { page = c; v.pos++; continue; }                      // Short-cut-shift-delimiter
        if (c >= TEXT_MIN && c < SHORT_INT) {
            const name = lowerAscii(v.text());
            const at = v.pos;
            const kind = v.peek();
            v.skip();
            if (kind >= TEXT_MIN && kind < SHORT_INT && v.pos > at) {
                const value = new Values(b, at, v.pos).text();
                addHeader(h, name, value);
            }
            continue;
        }
        if (c === 0) { v.pos++; continue; }
        v.pos++;
        const code = c & 0x7F;
        const name = page === 1 ? FIELD_NAMES[code] : undefined;
        if (!name) { v.skip(); continue; }
        const first = v.peek();
        if (first < 0) { break; }
        const isText = first >= TEXT_MIN && first < SHORT_INT;
        switch (code) {
        case H_ACCEPT: addHeader(h, name, readAccept(v)); break;
        case H_ACCEPT_CHARSET: case 0x3B: { const cs = readAcceptCharset(v); if (cs) { addHeader(h, name, cs); } break; }
        case H_CACHE_CONTROL: case 0x3D: case 0x47:
            if (first === (SHORT_INT | NO_CACHE)) { v.pos++; addHeader(h, name, 'no-cache'); } else if (isText) { addHeader(h, name, v.text()); } else { v.skip(); }
            break;
        case H_CONTENT_LENGTH: { const n = v.integer(); if (n >= 0) { h[name] = String(n); } else { v.skip(); } break; }
        case H_CONTENT_RANGE: case H_CONTENT_RANGE_13:
            if (first <= LENGTH_QUOTE) { const r = readContentRange(v); if (r) { h[name] = r; } } else { v.skip(); }
            break;
        case H_CONTENT_TYPE: { const ct = readContentType(v); h[name] = ct.media + (ct.charset ? '; charset=' + ct.charset : ''); break; }
        case H_RANGE: if (first <= LENGTH_QUOTE) { const r = readRange(v); if (r) { h[name] = r; } } else { v.skip(); } break;
        case H_SET_COOKIE:
            if (first <= LENGTH_QUOTE) {
                const len = v.length();
                const text = readSetCookie(new Values(b, v.pos, v.pos + len));
                v.pos += len;
                if (text) { addHeader(h, name, text); }
            } else if (isText) {
                addHeader(h, name, v.text());      // text after a well-known name: taken as the text form
            } else { v.skip(); }
            break;
        default:                                   // Location, Referer, User-Agent, Cookie: text
            if (isText) { addHeader(h, name, v.text()); } else { v.skip(); }
        }
    }
    return h;
}

/** The media types of an Accept value ("a/b, c/d;q=0.5"), parameters dropped. */
function mediaList(value: string): string[] {
    const out: string[] = [];
    const parts = value.split(',');
    for (let i = 0; i < parts.length; i++) {
        const semi = parts[i].indexOf(';');
        const m = (semi < 0 ? parts[i] : parts[i].substring(0, semi)).trim();
        if (m) { out.push(m); }
    }
    return out;
}

/** "bytes=first-[last]" or "bytes=-n" → [first, last] (last -1: to the end) or [-1, n]; null when it is not one range. */
export function parseByteRange(value: string): [number, number] | null {
    const s = value.trim();
    if (lowerAscii(s.substring(0, 6)) !== 'bytes=') { return null; }
    const spec = s.substring(6).trim();
    const dash = spec.indexOf('-');
    if (dash < 0 || spec.indexOf(',') >= 0) { return null; }
    const a = spec.substring(0, dash).trim(), b = spec.substring(dash + 1).trim();
    const num = (t: string): number => {
        if (!t.length) { return -1; }
        for (let i = 0; i < t.length; i++) { if (!isDigit(t.charCodeAt(i))) { return -2; } }
        return Number(t);
    };
    const first = num(a), last = num(b);
    if (first === -2 || last === -2 || (first < 0 && last < 0)) { return null; }
    if (first < 0) { return [-1, last]; }
    if (last >= 0 && last < first) { return null; }
    return [first, last];
}

/**
 * WSP:
 *  - 8.4.1.1 Field name
 *  - 8.4.1.2 Field values
 *
 * HTTP headers → a header block. The fields a WAP browser or server
 * sends have their binary forms: Accept (Table 40 codes, else
 * Extension-Media), Accept-Charset (MIBenums), User-Agent, Referer,
 * Cache-Control: no-cache, Range, Content-Length, Content-Range, Location.
 * Set-Cookie and Cookie, fields of encoding 1.3, go by name with their text
 * (the peer's encoding version is not known); so does any other field.
 * Content-Type is written by the PDU builders, first; Content-Length of a
 * request is the PDU's own length, so it is not sent.
 */
export function encodeHeaders(headers: { [name: string]: string | string[] | undefined }, request: boolean): Uint8Array {
    const w = new ByteWriter(128);
    const names = Object.keys(headers);
    const get = (n: string): string | string[] | undefined => {
        for (let i = 0; i < names.length; i++) { if (lowerAscii(names[i]) === n) { return headers[names[i]]; } }
        return undefined;
    };
    const one = (n: string): string => { const x = get(n); return x === undefined ? '' : typeof x === 'string' ? x : x.join(', '); };
    // in this order: Accept, Cache-Control, Accept-Charset, then the rest
    const accept = one('accept');
    if (accept) {
        const types = mediaList(accept);
        for (let i = 0; i < types.length; i++) {
            const code = contentTypeCode(types[i]);
            w.u8(SHORT_INT | H_ACCEPT);
            if (code >= 0) { w.u8(SHORT_INT | code); } else { writeText(w, types[i]); }
        }
    }
    if (lowerAscii(one('cache-control')).indexOf('no-cache') >= 0) { w.u8(SHORT_INT | H_CACHE_CONTROL).u8(SHORT_INT | NO_CACHE); }
    const ac = one('accept-charset');
    if (ac) {
        const list = mediaList(ac);
        for (let i = 0; i < list.length; i++) {
            if (list[i] === '*') { continue; }
            const cs = charsetByName(lowerAscii(list[i]));
            if (cs) { w.u8(SHORT_INT | H_ACCEPT_CHARSET); writeInteger(w, charsetMib(cs)); }
        }
    }
    for (let i = 0; i < names.length; i++) {
        const name = lowerAscii(names[i]);
        const raw = headers[names[i]];
        if (raw === undefined) { continue; }
        const values = typeof raw === 'string' ? [raw] : raw;
        for (let k = 0; k < values.length; k++) {
            const value = values[k];
            switch (name) {
            case 'accept': case 'accept-charset': case 'cache-control': case 'content-type': case 'host':
                break;
            case 'content-length':
                if (!request && isDigitsOnly(value)) { w.u8(SHORT_INT | H_CONTENT_LENGTH); writeInteger(w, Number(value)); }
                break;
            case 'user-agent': w.u8(SHORT_INT | H_USER_AGENT); writeText(w, value); break;
            case 'referer': w.u8(SHORT_INT | H_REFERER); writeText(w, value); break;
            case 'location': w.u8(SHORT_INT | H_LOCATION); writeText(w, value); break;
            case 'range': {
                const r = parseByteRange(value);
                if (!r) { break; }
                const inner = new ByteWriter(12);
                if (r[0] < 0) { inner.u8(SUFFIX_BYTE_RANGE).mbUint32(r[1]); } else {
                    inner.u8(BYTE_RANGE).mbUint32(r[0]);
                    if (r[1] >= 0) { inner.mbUint32(r[1]); }
                }
                w.u8(SHORT_INT | H_RANGE);
                writeWithLength(w, inner.toBytes());
                break;
            }
            case 'content-range': {
                // "bytes first-last/size" or "bytes */size": First-byte-pos (0 for none) and Entity-length
                const cr = parseContentRange(value);
                if (!cr) { break; }
                const inner = new ByteWriter(12).mbUint32(cr[0]).mbUint32(cr[1]);
                w.u8(SHORT_INT | H_CONTENT_RANGE);
                writeWithLength(w, inner.toBytes());
                break;
            }
            default:
                writeText(w, headerName(names[i]));
                writeText(w, value);
            }
        }
    }
    return w.toBytes();
}

function isDigitsOnly(s: string): boolean {
    if (!s.length) { return false; }
    for (let i = 0; i < s.length; i++) { if (!isDigit(s.charCodeAt(i))) { return false; } }
    return true;
}

/** "bytes 300-555/2000" → [300, 2000]; an unsatisfied range ("bytes *" and the size) → [0, size]. */
function parseContentRange(value: string): [number, number] | null {
    const s = value.trim();
    if (lowerAscii(s.substring(0, 6)) !== 'bytes ') { return null; }
    const slash = s.lastIndexOf('/');
    if (slash < 0) { return null; }
    const size = s.substring(slash + 1).trim();
    if (!isDigitsOnly(size)) { return null; }
    const span = s.substring(6, slash).trim();
    const dash = span.indexOf('-');
    const first = dash > 0 ? span.substring(0, dash).trim() : '';
    return [isDigitsOnly(first) ? Number(first) : 0, Number(size)];
}

/** A field name as HTTP capitalises it ("set-cookie" → "Set-Cookie"). */
function headerName(n: string): string {
    let out = '';
    let up = true;
    for (let i = 0; i < n.length; i++) {
        const ch = n.charAt(i);
        out += up ? ch.toUpperCase() : ch;
        up = ch === '-';
    }
    return out;
}

// ── PDUs ──────────────────────────────────────────────────────────────────

/** WSP: 8.2.3.1 Get: the type, the URI's length (uintvar), the URI, then the headers. */
export function encodeGet(url: string, headers: { [name: string]: string | string[] | undefined }): Uint8Array {
    const u = textBytes(url);
    return new ByteWriter(u.length + 128).u8(WSP_GET).mbUint32(u.length).bytes(u).bytes(encodeHeaders(headers, true)).toBytes();
}

/**
 * WSP: 8.2.3.2 Post
 *
 * The type, the URI's length and the headers' length (uintvars), the URI,
 * the Content-Type and the other headers, then the body. The Content-Type
 * is the request's own, with its charset as a MIBenum (WML 1.3: 9.5.1).
 */
export function encodePost(url: string, headers: { [name: string]: string | string[] | undefined }, body: Uint8Array): Uint8Array {
    const u = textBytes(url);
    let ct = 'application/x-www-form-urlencoded';
    const names = Object.keys(headers);
    for (let i = 0; i < names.length; i++) {
        const x = headers[names[i]];
        if (lowerAscii(names[i]) === 'content-type' && typeof x === 'string') { ct = x; }
    }
    const h = new ByteWriter(128);
    writeContentType(h, ct);
    h.bytes(encodeHeaders(headers, true));
    const hb = h.toBytes();
    return new ByteWriter(u.length + hb.length + body.length + 12)
        .u8(WSP_POST).mbUint32(u.length).mbUint32(hb.length).bytes(u).bytes(hb).bytes(body).toBytes();
}

/**
 * WSP:
 *  - 8.2.2.1 Connect
 *  - 8.3 Capability Encoding
 *
 * Version 1.0, no capabilities, and the session's headers: the ones every
 * request would carry (Accept, Accept-Charset, User-Agent).
 */
export function encodeConnect(headers: { [name: string]: string | string[] | undefined }): Uint8Array {
    const hb = encodeHeaders(headers, true);
    return new ByteWriter(hb.length + 8).u8(WSP_CONNECT).u8(WSP_VERSION).mbUint32(0).mbUint32(hb.length).bytes(hb).toBytes();
}

/** WSP: 8.2.2.2 ConnectReply: the session's id, no capabilities, no headers. */
export function encodeConnectReply(sessionId: number): Uint8Array {
    return new ByteWriter(8).u8(WSP_CONNECT_REPLY).mbUint32(sessionId).mbUint32(0).mbUint32(0).toBytes();
}

/**
 * WSP: 8.2.3.3 Reply
 *
 * The type, the status (Table 36), the headers' length, the Content-Type
 * and the other headers, then the body.
 */
export function encodeReply(httpStatus: number, headers: { [name: string]: string | string[] | undefined }, body: Uint8Array): Uint8Array {
    let ct = '';
    const names = Object.keys(headers);
    for (let i = 0; i < names.length; i++) {
        const x = headers[names[i]];
        if (lowerAscii(names[i]) === 'content-type' && typeof x === 'string') { ct = x; }
    }
    const h = new ByteWriter(128);
    if (ct) { writeContentType(h, ct); }
    h.bytes(encodeHeaders(headers, false));
    const hb = h.toBytes();
    return new ByteWriter(hb.length + body.length + 8)
        .u8(WSP_REPLY).u8(httpToStatus(httpStatus)).mbUint32(hb.length).bytes(hb).bytes(body).toBytes();
}

/** A Reply as HTTP: its status, headers (Set-Cookie a list) and body. */
export interface WspReply {
    status: number;
    headers: WspHeaders;
    body: Uint8Array;
}

/**
 * WSP: 8.2.3.3 Reply
 *
 * A Reply PDU read; null when it is not one. A headers length past the PDU
 * is cut at its end.
 */
export function decodeReply(pdu: Uint8Array): WspReply | null {
    if (pdu.length < 3 || pdu[0] !== WSP_REPLY) { return null; }
    const v = new Values(pdu, 2, pdu.length);
    const len = v.uintvar();
    if (len < 0) { return null; }
    const end = Math.min(v.pos + len, pdu.length);
    return { status: statusToHttp(pdu[1]), headers: decodeHeaders(pdu, v.pos, end, true), body: pdu.subarray(end) };
}

/** A request PDU as a server reads it. */
export interface WspRequest {
    method: 'GET' | 'POST' | 'CONNECT' | 'DISCONNECT';
    url: string;
    headers: WspHeaders;
    body: Uint8Array;
}

/**
 * WSP:
 *  - 8.2.3.1 Get
 *  - 8.2.3.2 Post
 *  - 8.2.2.1 Connect
 *  - 8.2.2.4 Disconnect
 *
 * A Get, Post, Connect or Disconnect read; null when it is none of them or
 * is cut short.
 */
export function decodeRequest(pdu: Uint8Array): WspRequest | null {
    if (!pdu.length) { return null; }
    const v = new Values(pdu, 1, pdu.length);
    const type = pdu[0];
    if (type === WSP_GET) {
        const ulen = v.uintvar();
        if (ulen < 0 || v.pos + ulen > pdu.length) { return null; }
        const url = bytesText(pdu, v.pos, v.pos + ulen);
        return { method: 'GET', url, headers: decodeHeaders(pdu, v.pos + ulen, pdu.length, false), body: new Uint8Array(0) };
    }
    if (type === WSP_POST) {
        const ulen = v.uintvar();
        const hlen = v.uintvar();
        if (ulen < 0 || hlen < 0 || v.pos + ulen + hlen > pdu.length) { return null; }
        const url = bytesText(pdu, v.pos, v.pos + ulen);
        const hs = v.pos + ulen;
        return { method: 'POST', url, headers: decodeHeaders(pdu, hs, hs + hlen, true), body: pdu.subarray(hs + hlen) };
    }
    if (type === WSP_CONNECT) {
        if (pdu.length < 2) { return null; }
        v.pos = 2;
        const clen = v.uintvar();
        const hlen = v.uintvar();
        if (clen < 0 || hlen < 0) { return null; }
        const hs = v.pos + clen;
        return { method: 'CONNECT', url: '', headers: decodeHeaders(pdu, hs, hs + hlen, false), body: new Uint8Array(0) };
    }
    if (type === WSP_DISCONNECT) { return { method: 'DISCONNECT', url: '', headers: {}, body: new Uint8Array(0) }; }
    return null;
}
