/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 23-Oct-2026
 *
 * Character encodings of decks, scripts and the text sent back.
 *
 * WML 1.3: 6.1 Reference Processing Model (WML-C-05): every character of
 * an encoding the user agent recognises maps to Unicode. A deck's encoding
 * comes from, in order: a byte-order mark, the charset of the Content-Type,
 * the XML declaration, else UTF-8 (WBXML: its charset field, WBXML 1.3: 5.6;
 * WMLScript bytecode: its constant pool's, WMLScript: 9.4.1.3.3). Text sent
 * to a server is encoded in the deck's charset or a <go accept-charset>
 * (WML 1.3: 9.5.1).
 *
 * The same decisions as wap-browser-c's src/text/charset.c: an invalid
 * UTF-8 byte reads as ISO-8859-1, and a C1 code point (0x80-0x9F), from
 * ISO-8859-1 or UTF-8, as Windows-1252, as decks labelled Latin-1 in the
 * wild need (its bugs.md #251). East Asian charsets need a host decoder (setEastAsianDecoder);
 * without one their characters read as "?".
 */

import { CODE_PAGES } from './charsetTables';
import { alnumKey, isDigits, isXmlSpace, lowerAscii } from './chars';
import { fromCodePoint } from './text';
import { utf8At } from './bytes';

type Bytes = ArrayLike<number>;

const ALIASES: { [key: string]: string } = {
    utf8: 'utf-8', unicode11utf8: 'utf-8',
    iso88591: 'iso-8859-1', latin1: 'iso-8859-1', l1: 'iso-8859-1',
    windows1252: 'iso-8859-1', cp1252: 'iso-8859-1', xcp1252: 'iso-8859-1',
    usascii: 'iso-8859-1', ascii: 'iso-8859-1', isoir100: 'iso-8859-1',
    cp819: 'iso-8859-1', ibm819: 'iso-8859-1',
    utf16: 'utf-16', utf16be: 'utf-16be', utf16le: 'utf-16le',
    iso10646ucs2: 'utf-16be', ucs2: 'utf-16be',
    utf32: 'utf-32be', utf32be: 'utf-32be', utf32le: 'utf-32le',
    iso10646ucs4: 'utf-32be', ucs4: 'utf-32be',
    shiftjis: 'shift_jis', sjis: 'shift_jis', xsjis: 'shift_jis', mskanji: 'shift_jis',
    windows31j: 'shift_jis', cp932: 'shift_jis',
    eucjp: 'euc-jp', xeucjp: 'euc-jp', iso2022jp: 'iso-2022-jp',
    gb2312: 'gb18030', gbk: 'gb18030', gb18030: 'gb18030', cp936: 'gb18030',
    euccn: 'gb18030', xgbk: 'gb18030',
    big5: 'big5', big5hkscs: 'big5', cp950: 'big5',
    euckr: 'euc-kr', ksc56011987: 'euc-kr', cp949: 'euc-kr', uhc: 'euc-kr',
    latin2: 'iso-8859-2', latin3: 'iso-8859-3', latin4: 'iso-8859-4',
    cyrillic: 'iso-8859-5', arabic: 'iso-8859-6', greek: 'iso-8859-7',
    greek8: 'iso-8859-7', hebrew: 'iso-8859-8', latin5: 'iso-8859-9',
    latin6: 'iso-8859-10', tis620: 'iso-8859-11', latin7: 'iso-8859-13',
    latin8: 'iso-8859-14', latin9: 'iso-8859-15', latin10: 'iso-8859-16',
    win1251: 'windows-1251', koi8ru: 'koi8-u', koi8r: 'koi8-r', koi8u: 'koi8-u',
};

/** IANA MIBenum → canonical name (WBXML 1.3: 5.6; WSP: 8.4.2.8). */
const MIBS: { [mib: number]: string } = {
    3: 'iso-8859-1', 4: 'iso-8859-1', 2252: 'iso-8859-1', 106: 'utf-8',
    1013: 'utf-16be', 1014: 'utf-16le', 1015: 'utf-16', 1000: 'utf-16be',
    1001: 'utf-32be', 1017: 'utf-32be', 1018: 'utf-32be', 1019: 'utf-32le',
    17: 'shift_jis', 2024: 'shift_jis', 18: 'euc-jp', 39: 'iso-2022-jp',
    2025: 'gb18030', 113: 'gb18030', 114: 'gb18030', 2026: 'big5', 2101: 'big5',
    38: 'euc-kr', 36: 'euc-kr',
    5: 'iso-8859-2', 6: 'iso-8859-3', 7: 'iso-8859-4', 8: 'iso-8859-5',
    9: 'iso-8859-6', 10: 'iso-8859-7', 11: 'iso-8859-8', 12: 'iso-8859-9',
    13: 'iso-8859-10', 2259: 'iso-8859-11', 109: 'iso-8859-13', 110: 'iso-8859-14',
    111: 'iso-8859-15', 112: 'iso-8859-16', 2250: 'windows-1250',
    2251: 'windows-1251', 2253: 'windows-1253', 2254: 'windows-1254',
    2255: 'windows-1255', 2256: 'windows-1256', 2257: 'windows-1257',
    2258: 'windows-1258', 2084: 'koi8-r', 2088: 'koi8-u',
};

/** The MIBenum each canonical name is sent with (the first registered alias's). */
const PREFERRED_MIB: { [cs: string]: number } = { 'iso-8859-1': 4, 'gb18030': 114, 'euc-kr': 38 };

const EAST_ASIAN = ['shift_jis', 'euc-jp', 'gb18030', 'big5', 'euc-kr', 'iso-2022-jp'];

/** Windows-1252 code points of the C1 bytes 0x80-0x9F (0: undefined). */
const CP1252_C1 = [
    0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021,
    0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017D, 0,
    0, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014,
    0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0, 0x017E, 0x0178,
];

// ── Names ─────────────────────────────────────────────────────────────────

/** Canonical charset of an IANA name or alias; '' if not recognised (WML 1.3: 6.1). */
export function charsetByName(name: string): string {
    const key = alnumKey(String(name || ''));
    if (!key) { return ''; }
    if (Object.prototype.hasOwnProperty.call(ALIASES, key)) { return ALIASES[key]; }
    if (key.indexOf('iso8859') === 0 && isDigits(key.substring(7)) && CODE_PAGES['iso-8859-' + key.substring(7)]) {
        return 'iso-8859-' + key.substring(7);
    }
    for (const prefix of ['windows', 'xcp', 'cp']) {
        const rest = key.substring(prefix.length);
        if (key.indexOf(prefix) === 0 && rest.length === 4 && rest.indexOf('125') === 0 && isDigits(rest) &&
            CODE_PAGES['windows-' + rest]) {
            return 'windows-' + rest;
        }
    }
    return '';
}

/** A charset's MIBenum (WSP: 8.4.2.8; WBXML 1.3: 5.6); UTF-8's 106 when unknown. */
export function charsetMib(cs: string): number {
    if (Object.prototype.hasOwnProperty.call(PREFERRED_MIB, cs)) { return PREFERRED_MIB[cs]; }
    for (const mib of Object.keys(MIBS)) {
        if (MIBS[+mib] === cs) { return +mib; }
    }
    return 106;
}

/** Canonical charset of an IANA MIBenum; '' if none (WBXML 1.3: 5.6). */
export function charsetByMib(mib: number): string {
    return Object.prototype.hasOwnProperty.call(MIBS, mib) ? MIBS[mib] : '';
}

/**
 * WML 1.3: 9.5.1 The Go Element
 *
 * The charset text in `cs` goes back to a server in: itself, but UTF-8 for
 * none, and for UTF-16 / UTF-32, which are sent as UTF-8.
 */
export function sentCharset(cs: string): string {
    return !cs || cs.indexOf('utf-16') === 0 || cs.indexOf('utf-32') === 0 ? 'utf-8' : cs;
}

/**
 * RFC 9110: 8.3.2 Charset
 *
 * The charset parameter of a Content-Type value, '' if absent or unknown.
 */
export function charsetFromContentType(ct: string): string {
    const params = String(ct || '').split(';');
    for (let i = 1; i < params.length; i++) {
        const eq = params[i].indexOf('=');
        if (eq < 0) { continue; }
        if (lowerAscii(trimSpace(params[i].substring(0, eq))) !== 'charset') { continue; }
        let v = trimSpace(params[i].substring(eq + 1));
        if (v.length >= 2 && (v.charAt(0) === '"' || v.charAt(0) === "'") && v.charAt(v.length - 1) === v.charAt(0)) {
            v = v.substring(1, v.length - 1);
        }
        return charsetByName(v);
    }
    return '';
}

function trimSpace(s: string): string {
    let a = 0;
    let b = s.length;
    while (a < b && isXmlSpace(s.charCodeAt(a))) { a++; }
    while (b > a && isXmlSpace(s.charCodeAt(b - 1))) { b--; }
    return s.substring(a, b);
}

// ── Decoding ──────────────────────────────────────────────────────────────

type EastAsianDecoder = (bytes: Uint8Array, charset: string) => string | null;
let eastAsian: EastAsianDecoder | null = null;

/**
 * Give the decoders of the East Asian charsets (Shift_JIS, EUC-JP, GB18030,
 * Big5, EUC-KR, ISO-2022-JP), which have no table here: in Node and modern
 * WebViews, TextDecoder. The decoder returns null for a charset it lacks.
 */
export function setEastAsianDecoder(decoder: EastAsianDecoder | null): void {
    eastAsian = decoder;
}

/** C1 code points read as Windows-1252 (as WHATWG reads latin1 too). */
function c1(cp: number): number {
    return cp >= 0x80 && cp < 0xA0 && CP1252_C1[cp - 0x80] ? CP1252_C1[cp - 0x80] : cp;
}

/** Bytes an East Asian charset takes for the character at b[i] (for "?" stand-ins). */
function eastAsianLength(cs: string, b: Bytes, i: number, end: number): number {
    const c0 = b[i];
    const c1b = i + 1 < end ? b[i + 1] : 0;
    switch (cs) {
    case 'shift_jis':
        if (c0 >= 0xA1 && c0 <= 0xDF) { return 1; }
        return ((c0 >= 0x81 && c0 <= 0x9F) || (c0 >= 0xE0 && c0 <= 0xFC)) &&
            c1b >= 0x40 && c1b !== 0x7F && c1b <= 0xFC ? 2 : 1;
    case 'euc-jp':
        if (c0 === 0x8F) { return i + 2 < end && c1b >= 0xA1 && b[i + 2] >= 0xA1 ? 3 : 1; }
        return (c0 === 0x8E || c0 >= 0xA1) && c1b >= 0xA1 ? 2 : 1;
    case 'gb18030':
        if (c0 < 0x81 || c0 === 0xFF) { return 1; }
        if (c1b >= 0x30 && c1b <= 0x39) {
            return i + 3 < end && b[i + 2] >= 0x81 && b[i + 3] >= 0x30 && b[i + 3] <= 0x39 ? 4 : 1;
        }
        return c1b >= 0x40 && c1b !== 0x7F && c1b !== 0xFF ? 2 : 1;
    default:                                     // big5, euc-kr (UHC)
        return c0 >= 0x81 && c0 !== 0xFF && c1b >= 0x41 && c1b !== 0xFF ? 2 : 1;
    }
}

function slice(b: Bytes, start: number, end: number): Uint8Array {
    const u = new Uint8Array(end - start);
    for (let k = start; k < end; k++) { u[k - start] = b[k]; }
    return u;
}

/**
 * Decode bytes [start, end) of text in charset `cs`: an ASCII-compatible one,
 * or UTF-16 / UTF-32. '' and 'utf-8' read UTF-8, a byte that is not part of
 * a well-formed sequence read as ISO-8859-1 (WML 1.3: 6.1, as period WAP
 * browsers read Latin-1 decks labelled as nothing).
 */
export function decodeText(b: Bytes, cs: string, start = 0, end = b.length): string {
    let i = start;
    const e = end;
    if (cs === 'utf-16be' || cs === 'utf-16le' || cs === 'utf-16' || cs === 'utf-32be' || cs === 'utf-32le') {
        const unit = cs.indexOf('32') >= 0 ? 4 : 2;
        const big = cs.indexOf('le') < 0;
        let out = '';
        for (; i + unit <= e; i += unit) {
            let v = 0;
            for (let k = 0; k < unit; k++) { v = v * 256 + b[i + (big ? k : unit - 1 - k)]; }
            if (unit === 4) { out += v > 0 && v <= 0x10FFFF && (v < 0xD800 || v > 0xDFFF) ? fromCodePoint(v) : '?'; }
            else { out += String.fromCharCode(v); }          // a surrogate pair passes through
        }
        return out;
    }
    const isEastAsian = EAST_ASIAN.indexOf(cs) >= 0;
    if (isEastAsian && eastAsian) {
        const text = eastAsian(slice(b, i, e), cs);
        if (text !== null) { return text; }
    }
    const page = CODE_PAGES[cs];
    const parts: string[] = [];
    let chunk = '';
    while (i < e) {
        const c0 = b[i];
        let cp: number;
        let n = 1;
        if (c0 < 0x80) {
            cp = c0;
        } else if (page) {
            cp = c0 < page.first ? c0 : page.map[c0 - page.first];
            if (!cp) { cp = 0x3F; }                          // a byte the page leaves undefined: '?'
        } else if (cs === 'iso-8859-1') {
            cp = c1(c0);
        } else if (isEastAsian) {
            n = eastAsianLength(cs, b, i, e);
            cp = cs === 'shift_jis' && n === 1 && c0 >= 0xA1 && c0 <= 0xDF ? 0xFF61 + (c0 - 0xA1) : 0x3F;
        } else {
            // a C1 code point reads as Windows-1252 even when well-formed
            // (double-encoded Latin-1 decks; wap-browser-c test_parser.c)
            const r = utf8At(b, i, e);
            cp = c1(r[0] < 0 ? c0 : r[0]);
            n = r[1];
        }
        chunk += fromCodePoint(cp);
        if (chunk.length > 4096) { parts.push(chunk); chunk = ''; }
        i += n;
    }
    parts.push(chunk);
    return parts.join('');
}

// ── Decks ─────────────────────────────────────────────────────────────────

/**
 * The encoding pseudo-attribute of an XML declaration at the start of the
 * bytes (an ASCII-compatible encoding), '' if none.
 */
function xmlDeclEncoding(b: Bytes): string {
    let head = '';
    for (let i = 0; i < b.length && i < 200; i++) {
        if (b[i] === 0x3E) { break; }                     // '>'
        head += String.fromCharCode(b[i]);
    }
    let k = 0;
    while (k < head.length && isXmlSpace(head.charCodeAt(k))) { k++; }
    if (head.substring(k, k + 5) !== '<?xml' || !isXmlSpace(head.charCodeAt(k + 5))) { return ''; }
    const at = head.indexOf('encoding', k + 5);
    if (at < 0) { return ''; }
    let j = at + 8;
    while (j < head.length && isXmlSpace(head.charCodeAt(j))) { j++; }
    if (head.charAt(j) !== '=') { return ''; }
    j++;
    while (j < head.length && isXmlSpace(head.charCodeAt(j))) { j++; }
    const q = head.charAt(j);
    if (q !== '"' && q !== "'") { return ''; }
    const close = head.indexOf(q, j + 1);
    return close < 0 ? '' : charsetByName(head.substring(j + 1, close));
}

/**
 * WML 1.3: 6.1 Reference Processing Model
 *
 * The charset of a deck that names none (6.1 leaves this case to the user
 * agent): valid UTF-8, or UTF-8 with a few stray bytes, is UTF-8; otherwise
 * `fallback` when it names a charset known here, else a guess — high bytes mostly in word-long runs are
 * Cyrillic (windows-1251 when lower case falls in 0xE0-0xFF, KOI8-R when in
 * 0xC0-0xDF), anything else ISO-8859-1.
 */
export function undeclaredCharset(b: Bytes, fallback = ''): string {
    let valid = 0;
    let bad = 0;
    for (let i = 0; i < b.length;) {
        if (b[i] < 0x80) { i++; continue; }
        const r = utf8At(b, i, b.length);
        if (r[0] >= 0) { valid++; } else { bad++; }
        i += r[1];
    }
    if (!bad || valid > bad) { return 'utf-8'; }
    const known = fallback ? charsetByName(fallback) : '';
    if (known) { return known; }
    let high = 0;
    let inRuns = 0;
    let run = 0;
    let top = 0;
    let mid = 0;
    for (let i = 0; i <= b.length; i++) {
        const c = i < b.length ? b[i] : 0;
        if (c >= 0x80) {
            high++;
            run++;
            if (c >= 0xE0) { top++; } else if (c >= 0xC0) { mid++; }
            continue;
        }
        if (run >= 3) { inRuns += run; }
        run = 0;
    }
    if (inRuns * 2 > high) { return top >= mid ? 'windows-1251' : 'koi8-r'; }
    return 'iso-8859-1';
}

export interface DecodedDeck {
    text: string;
    /** The charset the text was read in; text sent back defaults to it (WML 1.3: 9.5.1). */
    charset: string;
    /** Where the charset came from. */
    source: 'bom' | 'transport' | 'declaration' | 'guess';
}

/**
 * WML 1.3: 6.1 Reference Processing Model
 *
 * Decode a text deck (or WMLScript source): a byte-order mark first, then
 * `transportCharset` (the Content-Type's), then the XML declaration, else
 * the undeclared rule, with `fallback` as the charset a phone set up for one
 * language would assume. A wide deck's text goes back as UTF-8.
 */
export function decodeDeck(b: Bytes, transportCharset?: string, fallback = ''): DecodedDeck {
    const n = b.length;
    let cs = '';
    let skip = 0;
    if (n >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 0xFE && b[3] === 0xFF) { cs = 'utf-32be'; skip = 4; }
    else if (n >= 4 && b[0] === 0xFF && b[1] === 0xFE && b[2] === 0 && b[3] === 0) { cs = 'utf-32le'; skip = 4; }
    else if (n >= 2 && b[0] === 0xFE && b[1] === 0xFF) { cs = 'utf-16be'; skip = 2; }
    else if (n >= 2 && b[0] === 0xFF && b[1] === 0xFE) { cs = 'utf-16le'; skip = 2; }
    else if (n >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) { cs = 'utf-8'; skip = 3; }
    else if (n >= 4 && !b[0] && !b[1] && !b[2] && b[3] === 0x3C) { cs = 'utf-32be'; }
    else if (n >= 4 && b[0] === 0x3C && !b[1] && !b[2] && !b[3]) { cs = 'utf-32le'; }
    else if (n >= 4 && !b[0] && b[1] === 0x3C && !b[2] && b[3] === 0x3F) { cs = 'utf-16be'; }
    else if (n >= 4 && b[0] === 0x3C && !b[1] && b[2] === 0x3F && !b[3]) { cs = 'utf-16le'; }
    if (cs) {
        return { text: decodeText(b, cs, skip), charset: 'utf-8', source: 'bom' };
    }
    let source: DecodedDeck['source'] = 'transport';
    cs = transportCharset || '';
    if (!cs) { cs = xmlDeclEncoding(b); source = 'declaration'; }
    if (!cs) { cs = undeclaredCharset(b, fallback); source = 'guess'; }
    if (cs === 'utf-16') { cs = 'utf-16be'; }
    const text = decodeText(b, cs);
    const wide = cs.indexOf('utf-16') === 0 || cs.indexOf('utf-32') === 0;
    return { text, charset: wide ? 'utf-8' : cs, source };
}

// ── Encoding text sent to servers ─────────────────────────────────────────

/**
 * WML 1.3: 9.5.1 The Go Element
 *
 * The bytes of code point cp in charset cs, or null when cs lacks it:
 * UTF-8 for '', utf-8, UTF-16 and UTF-32 (sent as UTF-8); the East Asian
 * charsets, ASCII only.
 */
export function encodeChar(cp: number, cs: string): number[] | null {
    if (cp < 0x80) { return [cp]; }
    const page = CODE_PAGES[cs];
    if (page) {
        if (cp < page.first) { return [cp]; }
        const k = page.map.indexOf(cp);
        return k >= 0 ? [k + page.first] : null;
    }
    if (cs === 'iso-8859-1') {
        if (cp >= 0xA0 && cp <= 0xFF) { return [cp]; }
        const k = CP1252_C1.indexOf(cp);
        return k >= 0 ? [k + 0x80] : null;
    }
    if (EAST_ASIAN.indexOf(cs) >= 0) { return null; }
    if (cp < 0x800) { return [0xC0 | (cp >> 6), 0x80 | (cp & 0x3F)]; }
    if (cp < 0x10000) { return [0xE0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F)]; }
    return [0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3F), 0x80 | ((cp >> 6) & 0x3F), 0x80 | (cp & 0x3F)];
}

/** Code point → byte map of a single-byte charset; null for UTF-8 and the East Asian ones. */
export function charsetByteMap(cs: string): { [cp: number]: number } | null {
    const map: { [cp: number]: number } = {};
    const page = CODE_PAGES[cs];
    if (page) {
        for (let k = 0; k < page.map.length; k++) { if (page.map[k]) { map[page.map[k]] = k + page.first; } }
        for (let k = 0x80; k < page.first; k++) { map[k] = k; }
        return map;
    }
    if (cs === 'iso-8859-1') {
        for (let k = 0xA0; k <= 0xFF; k++) { map[k] = k; }
        for (let k = 0; k < 32; k++) { if (CP1252_C1[k]) { map[CP1252_C1[k]] = k + 0x80; } }
        return map;
    }
    return null;
}
