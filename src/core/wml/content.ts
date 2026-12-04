/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * WML 1.3: 13.1.2 WML Media Type
 * WMLScript: 14 CONTENT TYPES
 *
 * What a reply is, by its Content-Type, and when that says nothing useful
 * (text/plain, octet-stream, none) by its first bytes, as wap-browser-c's
 * reply_is_deck and reply_is_text decide:
 *
 *   script   a WMLScript unit, text or compiled (checked first: the WML type is a prefix of it)
 *   wbxml    a compiled deck
 *   deck     a text deck
 *   wbmp     a wireless bitmap, shown as the page
 *   html     a web page: shown as text and links, never run (not WML: marked)
 *   text     any other text: shown as written (not WML: marked)
 *   download anything else
 */

import { lowerAscii } from '../util/chars';
import { percentDecode } from '../util/url';
import { trimXmlSpace } from '../util/text';

export type ContentKind = 'script' | 'wbxml' | 'deck' | 'wbmp' | 'html' | 'text' | 'download';

/** The media type of a Content-Type, lower case, without parameters. */
export function mediaType(contentType: string): string {
    const semi = contentType.indexOf(';');
    return lowerAscii(trimXmlSpace(semi < 0 ? contentType : contentType.substring(0, semi)));
}

/** The URL up to its query or fragment. */
function beforeQuery(url: string): string {
    for (let i = 0; i < url.length; i++) {
        const c = url.charAt(i);
        if (c === '?' || c === '#') { return url.substring(0, i); }
    }
    return url;
}

function pathOf(url: string): string { return lowerAscii(beforeQuery(url)); }

function endsWith(s: string, tail: string): boolean {
    return s.length >= tail.length && s.substring(s.length - tail.length) === tail;
}

/** Is the body a compiled script (by type, else by its URL's name)? */
export function isCompiledScript(contentType: string, url: string): boolean {
    const t = mediaType(contentType);
    return t === 'application/vnd.wap.wmlscriptc' || (t.indexOf('wmlscript') < 0 && endsWith(pathOf(url), '.wmlsc'));
}

/**
 * WBXML 1.3: 5.4 Version Number
 *
 * A reply whose type says nothing is a deck when it is WBXML (a version
 * byte of 1.0 to 1.3; the caller decodes it to be sure) or text whose first
 * element, after a BOM and the prolog, is <wml>. Media never is.
 */
export function sniffDeck(type: string, body: Uint8Array): 'wbxml' | 'deck' | null {
    if (type.indexOf('image/') === 0 || type.indexOf('audio/') === 0 || type.indexOf('video/') === 0) { return null; }
    const n = body.length;
    if (n >= 4 && body[0] <= 3) { return 'wbxml'; }
    let i = n >= 3 && body[0] === 0xEF && body[1] === 0xBB && body[2] === 0xBF ? 3 : 0;
    while (i < n && i < 1024) {
        const c = body[i];
        if (c === 0x20 || (c >= 0x09 && c <= 0x0D)) { i++; continue; }
        if (c !== 0x3C || i + 1 >= n) { return null; }
        if (body[i + 1] !== 0x3F && body[i + 1] !== 0x21) {
            return n - i >= 4 && body[i + 1] === 0x77 && body[i + 2] === 0x6D && body[i + 3] === 0x6C ? 'deck' : null;
        }
        while (i < n && body[i] !== 0x3E) { i++; }
        i++;
    }
    return null;
}

/**
 * Plain text, as wap-browser-c's reply_is_text: a text type, octet-stream,
 * JSON, JavaScript or none, never HTML, and no control byte in the first
 * 512 but white space and ESC (a log's colours).
 */
export function isPlainText(type: string, body: Uint8Array): boolean {
    if (type.indexOf('html') >= 0) { return false; }
    if (type && type.indexOf('text/') !== 0 && type.indexOf('octet-stream') < 0 &&
        type.indexOf('json') < 0 && type.indexOf('javascript') < 0) { return false; }
    for (let i = 0; i < body.length && i < 512; i++) {
        const c = body[i];
        if (c < 0x20 && (c < 0x09 || c > 0x0D) && c !== 0x1B) { return false; }
    }
    return true;
}

/** What a reply is (the caller checks a sniffed 'wbxml' decodes to a deck). */
export function classify(contentType: string, url: string, body: Uint8Array): ContentKind {
    const t = mediaType(contentType);
    const p = pathOf(url);
    if (t.indexOf('vnd.wap.wmlscript') >= 0) { return 'script'; }
    if (t === 'application/vnd.wap.wmlc' || t === 'application/vnd.wap.wbxml') { return 'wbxml'; }
    if (t === 'text/vnd.wap.wml' || t === 'text/xml' || t === 'application/xml') { return 'deck'; }
    if (t === 'text/html' || t === 'application/xhtml+xml') { return 'html'; }
    if (t === 'image/vnd.wap.wbmp' || (t.indexOf('image/') !== 0 && endsWith(p, '.wbmp'))) { return 'wbmp'; }
    if (!t || t === 'application/octet-stream' || t === 'text/plain') {
        if (endsWith(p, '.wmls') || endsWith(p, '.wmlsc')) { return 'script'; }
        if (endsWith(p, '.wml')) { return 'deck'; }
        if (endsWith(p, '.wmlc')) { return 'wbxml'; }
    }
    const sniffed = sniffDeck(t, body);
    if (sniffed) { return sniffed; }
    return isPlainText(t, body) ? 'text' : 'download';
}

/**
 * ECMA-48: 5.4 Control sequences
 *
 * A text page's text as wap-browser-c shows it: a terminal control sequence
 * (ESC [ … final byte) dropped, any other control character but a tab or a
 * line end a space.
 */
export function plainText(text: string): string {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c === 0x1B && text.charAt(i + 1) === '[') {
            i += 2;
            while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x3F) { i++; }
            continue;          // i is at the final byte (0x40-0x7E), skipped by the loop
        }
        if ((c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D) || c === 0x7F) { out += ' '; continue; }
        out += text.charAt(i);
    }
    return out;
}

/** The last path segment of a URL, '' when none; `decoded`: its %XX escapes read as UTF-8 (a name to show or save as). */
export function fileName(url: string, decoded = false): string {
    const p = beforeQuery(url);
    const slash = p.lastIndexOf('/');
    const name = slash >= 0 ? p.substring(slash + 1) : p;
    return decoded ? percentDecode(name) : name;
}
