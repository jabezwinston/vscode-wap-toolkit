/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * URLs, the one implementation: splitting (RFC 3986: 3, Appendix B), relative
 * resolution (RFC 3986: 5.2), the smallest relative form a browser sends as
 * its Referer (WML 1.3: 9.5.1) and WMLScript returns from URL.getReferer
 * (WMLScript Libraries: 10.10), and percent-escaping in a deck's charset
 * (WML 1.3: 10.3.1). Never throws, and takes relative URLs as they are.
 */

import { hexValue, isSchemeChar, isAsciiAlpha, isUrlUnreserved } from './chars';
import { charsetByteMap, encodeChar } from './charset';
import { utf8DecodeStrict } from './bytes';
import { codePointAt, fromCodePoint, unitsOf } from './text';

// ── Splitting ─────────────────────────────────────────────────────────────

/**
 * A URL's components. A component that is absent is undefined, which RFC
 * 3986 tells apart from present and empty ("http://h?" has query "").
 */
export interface UrlParts {
    scheme?: string;
    authority?: string;
    path: string;
    query?: string;
    fragment?: string;
}

/** Length of the scheme (without ':') s starts with, or 0 (RFC 3986: 3.1). */
export function schemeLength(s: string): number {
    if (!s || !isAsciiAlpha(s.charCodeAt(0))) { return 0; }
    let i = 1;
    while (i < s.length && isSchemeChar(s.charCodeAt(i))) { i++; }
    return s.charAt(i) === ':' ? i : 0;
}

/** s starts with a scheme: it is absolute (or at least not relative to a base). */
export function hasScheme(s: string): boolean { return schemeLength(s) > 0; }

/** The index of the first of `chars` in s at or after `from`, or s.length. */
function indexOfAny(s: string, chars: string, from = 0): number {
    for (let i = from; i < s.length; i++) { if (chars.indexOf(s.charAt(i)) >= 0) { return i; } }
    return s.length;
}

/** RFC 3986: Appendix B — split a URL, absolute or relative, into its components. */
export function parseUrl(s: string): UrlParts {
    const parts: UrlParts = { path: '' };
    let i = 0;
    const sl = schemeLength(s);
    if (sl) { parts.scheme = s.substring(0, sl); i = sl + 1; }
    if (s.substring(i, i + 2) === '//') {
        const end = indexOfAny(s, '/?#', i + 2);
        parts.authority = s.substring(i + 2, end);
        i = end;
    }
    const pathEnd = indexOfAny(s, '?#', i);
    parts.path = s.substring(i, pathEnd);
    i = pathEnd;
    if (s.charAt(i) === '?') {
        const end = indexOfAny(s, '#', i + 1);
        parts.query = s.substring(i + 1, end);
        i = end;
    }
    if (s.charAt(i) === '#') { parts.fragment = s.substring(i + 1); }
    return parts;
}

/** RFC 3986: 5.3 Component Recomposition */
export function formatUrl(p: UrlParts): string {
    let out = '';
    if (p.scheme !== undefined) { out += p.scheme + ':'; }
    if (p.authority !== undefined) { out += '//' + p.authority; }
    out += p.path;
    if (p.query !== undefined) { out += '?' + p.query; }
    if (p.fragment !== undefined) { out += '#' + p.fragment; }
    return out;
}

/** The host and port of an authority ("user@h:80" → { host: "h", port: "80" }). */
export function splitAuthority(authority: string): { userinfo?: string; host: string; port: string } {
    const at = authority.lastIndexOf('@');
    const userinfo = at >= 0 ? authority.substring(0, at) : undefined;
    const hostport = at >= 0 ? authority.substring(at + 1) : authority;
    const colon = hostport.lastIndexOf(':');
    const bracket = hostport.lastIndexOf(']');
    if (colon > bracket) {
        const port = hostport.substring(colon + 1);
        let digits = true;
        for (let i = 0; i < port.length; i++) { const c = port.charCodeAt(i); if (c < 0x30 || c > 0x39) { digits = false; } }
        if (digits) { return { userinfo, host: hostport.substring(0, colon), port }; }
    }
    return { userinfo, host: hostport, port: '' };
}

/** The URL without its fragment, and the fragment ("" when none). */
export function splitFragment(url: string): { base: string; fragment: string; hasFragment: boolean } {
    const at = url.indexOf('#');
    return at < 0 ? { base: url, fragment: '', hasFragment: false }
        : { base: url.substring(0, at), fragment: url.substring(at + 1), hasFragment: true };
}

/** "scheme://authority" of an absolute URL with an authority, else null. */
export function originOf(url: string): string | null {
    const sl = schemeLength(url);
    if (!sl || url.substring(sl + 1, sl + 3) !== '//') { return null; }
    return url.substring(0, indexOfAny(url, '/?#', sl + 3));
}

// ── Resolving ─────────────────────────────────────────────────────────────

/**
 * RFC 3986: 5.2.4 Remove Dot Segments
 *
 * remove_dot_segments on the path at the start of p (up to '?' or '#'); the
 * rest is kept as it is.
 */
export function removeDotSegments(p: string): string {
    const cut = indexOfAny(p, '?#');
    let input = p.substring(0, cut);
    const tail = p.substring(cut);
    let out = '';
    while (input) {
        if (input.indexOf('../') === 0) { input = input.substring(3); }
        else if (input.indexOf('./') === 0) { input = input.substring(2); }
        else if (input.indexOf('/./') === 0) { input = input.substring(2); }
        else if (input === '/.') { input = '/'; }
        else if (input.indexOf('/../') === 0 || input === '/..') {
            input = input === '/..' ? '/' : input.substring(3);
            out = out.substring(0, Math.max(0, out.lastIndexOf('/')));
        } else if (input === '.' || input === '..') { input = ''; }
        else {
            const end = indexOfAny(input, '/', input.charAt(0) === '/' ? 1 : 0);
            out += input.substring(0, end);
            input = input.substring(end);
        }
    }
    return out + tail;
}

/**
 * RFC 3986: 5.2.2 Transform References
 *
 * `ref` resolved against `base`, as wap-browser-c resolves (wml_url_resolve)
 * and WMLScript's URL.resolve must (WMLScript Libraries: 10.11): a ref with a
 * scheme as it is; "//h/p" with base's scheme; "/p" with its authority; "?q"
 * with its path; "#f" with all before its fragment; a relative path merged
 * with base's directory; dot segments removed. A base with an authority and
 * no path has the path "/" ("http://a" + "?q" is "http://a/?q"); one without
 * an authority has ref joined to its directory.
 */
export function resolveUrl(base: string, ref: string): string {
    if (hasScheme(ref)) { return ref; }
    const sl = schemeLength(base);
    if (!sl || base.substring(sl + 1, sl + 3) !== '//') {
        const dir = ref.charAt(0) === '/' ? 0 : base.lastIndexOf('/') + 1;
        return base.substring(0, dir) + ref;
    }
    const scheme = base.substring(0, sl + 1);
    const authEnd = indexOfAny(base, '/?#', sl + 3);
    const origin = base.substring(0, authEnd);
    const pathEnd = indexOfAny(base, '?#', authEnd);
    const fragAt = base.indexOf('#', authEnd);
    const queryEnd = fragAt < 0 ? base.length : fragAt;
    const path = base.substring(authEnd, pathEnd) || '/';
    if (ref.substring(0, 2) === '//') {
        const full = scheme + ref;
        const a = indexOfAny(full, '/?#', scheme.length + 2);
        return full.substring(0, a) + removeDotSegments(full.substring(a));
    }
    if (ref.charAt(0) === '/') { return origin + removeDotSegments(ref); }
    if (ref === '' || ref.charAt(0) === '#') { return origin + path + base.substring(pathEnd, queryEnd) + ref; }
    if (ref.charAt(0) === '?') { return origin + path + ref; }
    return origin + removeDotSegments(path.substring(0, path.lastIndexOf('/') + 1) + ref);
}

// ── Relative forms ────────────────────────────────────────────────────────

/**
 * WML 1.3: 9.5.1 The Go Element
 *
 * The smallest relative URL for `ref` seen from `base` ("the smallest
 * relative URI possible if it can be relative at all"), as wap-browser-c
 * sends a Referer (wml_url_relative) and URL.getReferer returns it
 * (WMLScript Libraries: 10.10): from another site ref itself; else the
 * shorter of its path and the path relative to base's directory ("../"
 * up). The query and fragment stay.
 */
export function smallestRelative(ref: string, base: string): string {
    const o = originOf(ref);
    if (!o || o !== originOf(base) || ref.charAt(o.length) !== '/') { return ref; }
    let k = o.length;
    let dir = o.length;
    while (k < ref.length && ref.charAt(k) === base.charAt(k) && ref.charAt(k) !== '?') {
        if (ref.charAt(k++) === '/') { dir = k - 1; }
    }
    const restFull = base.substring(dir + (base.charAt(dir) === '/' ? 1 : 0));
    const rest = restFull.substring(0, indexOfAny(restFull, '?#'));
    let ups = 0;
    for (let i = 0; i < rest.length; i++) { if (rest.charAt(i) === '/') { ups++; } }
    const tail = ref.substring(dir + 1);
    const path = ref.substring(o.length);
    // a tail whose first segment holds ':' would read as a scheme
    const colonFirst = tail.indexOf(':') >= 0 && tail.indexOf(':') < indexOfAny(tail, '/?');
    if ((!ups && (!tail || colonFirst)) || 3 * ups + tail.length >= path.length) { return path; }
    let up = '';
    for (let i = 0; i < ups; i++) { up += '../'; }
    return up + tail;
}

/**
 * WMLScript Libraries: 11.6 getCurrentCard
 *
 * `abs` relative to the unit at `base`: the name alone when it is in the
 * unit's own directory, else `abs` itself, as wap-browser-c does.
 */
export function relativeToUnit(abs: string, base: string): string {
    const dir = base.substring(0, base.lastIndexOf('/') + 1);
    if (!dir || abs.indexOf(dir) !== 0) { return abs; }
    const rest = abs.substring(dir.length);
    return rest.substring(0, indexOfAny(rest, '?#')).indexOf('/') >= 0 ? abs : rest;
}

// ── Escaping ──────────────────────────────────────────────────────────────

function pct(b: number): string { return '%' + (b < 16 ? '0' : '') + b.toString(16); }

/**
 * WML 1.3:
 *  - 10.3.1 Variable Substitution
 *  - 9.5.1 The Go Element
 *
 * Percent-encode s in charset cs ('' or 'utf-8': UTF-8): the RFC 2396
 * unreserved characters as they are, every other byte %xx in lower case (as
 * URL.escapeString writes them), a character cs lacks as "?" (%3f).
 * `form`: application/x-www-form-urlencoded, a space as "+".
 */
export function percentEncode(s: string, cs = 'utf-8', form = false): string {
    let out = '';
    for (let i = 0; i < s.length;) {
        const cp = codePointAt(s, i);
        i += unitsOf(cp);
        if (cp < 0x80 && isUrlUnreserved(cp)) { out += String.fromCharCode(cp); continue; }
        if (form && cp === 0x20) { out += '+'; continue; }
        const bytes = cp >= 0xD800 && cp <= 0xDFFF ? null : encodeChar(cp, cs || 'utf-8');
        if (!bytes) { out += '%3f'; continue; }
        for (const b of bytes) { out += pct(b); }
    }
    return out;
}

/**
 * WML 1.3: 10.3.1 Variable Substitution
 *
 * The unesc conversion: %xx sequences decoded as UTF-8; when they are not
 * well-formed UTF-8, every %xx byte is read in charset cs instead (ISO-8859-1
 * when it has no single-byte table). A '%' not followed by two hexadecimal
 * digits stays as it is.
 */
export function percentDecode(s: string, cs = 'utf-8'): string {
    type Piece = { text: string } | { bytes: number[] };
    const pieces: Piece[] = [];
    let i = 0;
    while (i < s.length) {
        if (s.charAt(i) === '%' && i + 2 < s.length && hexValue(s.charCodeAt(i + 1)) >= 0 && hexValue(s.charCodeAt(i + 2)) >= 0) {
            const bytes: number[] = [];
            while (s.charAt(i) === '%' && hexValue(s.charCodeAt(i + 1)) >= 0 && hexValue(s.charCodeAt(i + 2)) >= 0) {
                bytes.push(hexValue(s.charCodeAt(i + 1)) * 16 + hexValue(s.charCodeAt(i + 2)));
                i += 3;
            }
            pieces.push({ bytes });
        } else {
            const start = i;
            i++;
            while (i < s.length && s.charAt(i) !== '%') { i++; }
            pieces.push({ text: s.substring(start, i) });
        }
    }
    const utf8: string[] = [];
    let ok = true;
    for (const p of pieces) {
        if ('text' in p) { utf8.push(p.text); continue; }
        const t = utf8DecodeStrict(p.bytes);
        if (t === null) { ok = false; break; }
        utf8.push(t);
    }
    if (ok) { return utf8.join(''); }
    const map = charsetByteMap(cs);
    const inverse: { [b: number]: number } = {};
    if (map) { for (const cp of Object.keys(map)) { inverse[map[+cp]] = +cp; } }
    let out = '';
    for (const p of pieces) {
        if ('text' in p) { out += p.text; continue; }
        for (const b of p.bytes) {
            out += fromCodePoint(b < 0x80 || !map ? b : (inverse[b] !== undefined ? inverse[b] : 0x3F));
        }
    }
    return out;
}

/**
 * WMLScript Libraries: 10.12 escapeString
 *
 * Each character outside the unreserved set as %xx of its code (lower case);
 * null (invalid) when a character is past U+00FF.
 */
export function escapeLatin1(s: string): string | null {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c > 0xFF) { return null; }
        out += c < 0x80 && isUrlUnreserved(c) ? s.charAt(i) : pct(c);
    }
    return out;
}

/**
 * WMLScript Libraries: 10.13 unescapeString
 *
 * Each %xx as the character of that code; null (invalid) when s holds a
 * character past US-ASCII. A malformed escape stays as it is.
 */
export function unescapeAscii(s: string): string | null {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c > 0x7F) { return null; }
        if (c === 0x25 && hexValue(s.charCodeAt(i + 1)) >= 0 && hexValue(s.charCodeAt(i + 2)) >= 0) {
            out += String.fromCharCode(hexValue(s.charCodeAt(i + 1)) * 16 + hexValue(s.charCodeAt(i + 2)));
            i += 2;
        } else {
            out += s.charAt(i);
        }
    }
    return out;
}
