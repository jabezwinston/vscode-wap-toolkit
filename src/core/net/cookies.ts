/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * RFC 6265: 5 User Agent Requirements
 *
 * The browser's cookies, shared by every transport (HTTP, WSP). A cookie is
 * scoped by the Set-Cookie that made it and the URL it came from:
 *
 *   domain   none: the host alone; else the host must domain-match it, and
 *            then the names under it get the cookie too ("a.b" covers
 *            "x.a.b"), an IP address only itself
 *   path     none, or not starting "/": the directory of the request path;
 *            a path matches itself and what goes on after a "/"
 *   expiry   Max-Age wins over Expires; a cookie already expired is removed
 *   secure   sent over https only
 */

import { isDigit, lowerAscii } from '../util/chars';
import { parseUrl, splitAuthority } from '../util/url';
import { trimXmlSpace } from '../util/text';

export interface Cookie {
    name: string;
    value: string;
    /** A host name, lower case, no leading ".". */
    domain: string;
    path: string;
    hostOnly: boolean;
    secure: boolean;
    /** Milliseconds since the epoch; undefined: a session cookie. */
    expires?: number;
}

interface Scope { host: string; path: string; secure: boolean; }

function scopeOf(url: string): Scope {
    const p = parseUrl(url);
    const host = p.authority === undefined ? '' : lowerAscii(splitAuthority(p.authority).host);
    return { host, path: p.path || '/', secure: lowerAscii(p.scheme || '') === 'https' };
}

function endsWith(s: string, tail: string): boolean {
    return s.length >= tail.length && s.substring(s.length - tail.length) === tail;
}

/** RFC 6265: 5.1.3 Domain Matching: the host, or a name under the domain that is not an IP address. */
function domainMatches(host: string, domain: string): boolean {
    if (host === domain) { return true; }
    const last = host.charAt(host.length - 1);
    return endsWith(host, '.' + domain) && !isDigit(host.charCodeAt(host.length - 1)) && last !== ']';
}

/** RFC 6265: 5.1.4 Paths and Path-Match */
function pathMatches(reqPath: string, cookiePath: string): boolean {
    return reqPath === cookiePath ||
        (reqPath.indexOf(cookiePath) === 0 && (endsWith(cookiePath, '/') || reqPath.charAt(cookiePath.length) === '/'));
}

function defaultPath(reqPath: string): string {
    const last = reqPath.lastIndexOf('/');
    return last > 0 ? reqPath.substring(0, last) : '/';
}

function isMaxAge(s: string): boolean {
    let i = s.charAt(0) === '-' ? 1 : 0;
    if (i >= s.length) { return false; }
    for (; i < s.length; i++) { if (!isDigit(s.charCodeAt(i))) { return false; } }
    return true;
}

export class CookieJar {
    private list: Cookie[] = [];

    constructor(private readonly now: () => number = () => new Date().getTime()) {}

    /** RFC 6265: 5.2 The Set-Cookie Header: store one, from the response to `url`. */
    set(raw: string, url: string): void {
        const scope = scopeOf(url);
        const parts = raw.split(';');
        const nv = parts[0];
        const eq = nv.indexOf('=');
        if (eq < 0) { return; }
        const name = trimXmlSpace(nv.substring(0, eq));
        const value = trimXmlSpace(nv.substring(eq + 1));
        if (!name) { return; }
        let domain = '';
        let path = defaultPath(scope.path);
        let expires: number | undefined;
        let maxAge: number | undefined;
        let secure = false;
        for (let i = 1; i < parts.length; i++) {
            const attr = parts[i];
            const e = attr.indexOf('=');
            const key = lowerAscii(trimXmlSpace(e < 0 ? attr : attr.substring(0, e)));
            const val = e < 0 ? '' : trimXmlSpace(attr.substring(e + 1));
            if (key === 'domain' && val) {
                domain = lowerAscii(val.charAt(0) === '.' ? val.substring(1) : val);
            } else if (key === 'path') {
                path = val.charAt(0) === '/' ? val : defaultPath(scope.path);
            } else if (key === 'expires') {
                const t = Date.parse(val);
                if (!isNaN(t)) { expires = t; }
            } else if (key === 'max-age' && isMaxAge(val)) {
                const secs = parseInt(val, 10);
                maxAge = secs <= 0 ? 0 : this.now() + secs * 1000;
            } else if (key === 'secure') {
                secure = true;
            }
        }
        if (maxAge !== undefined) { expires = maxAge; }
        let hostOnly = true;
        let cdomain = scope.host;
        if (domain) {
            if (!domainMatches(scope.host, domain)) { return; }
            cdomain = domain;
            hostOnly = false;
        }
        this.list = this.list.filter((c) => !(c.name === name && c.domain === cdomain && c.path === path));
        if (expires !== undefined && expires <= this.now()) { return; }
        this.list.push({ name, value, domain: cdomain, path, hostOnly, secure, expires });
    }

    /** Store each Set-Cookie a response carried. */
    setAll(values: string[], url: string): void {
        for (const v of values) { this.set(v, url); }
    }

    /** RFC 6265: 5.4 The Cookie Header: the value to send to `url`, '' for none. */
    header(url: string): string {
        const scope = scopeOf(url);
        const now = this.now();
        this.list = this.list.filter((c) => c.expires === undefined || c.expires > now);
        return this.list.filter((c) =>
            (c.hostOnly ? scope.host === c.domain : domainMatches(scope.host, c.domain)) &&
            pathMatches(scope.path, c.path) && (!c.secure || scope.secure),
        ).map((c) => c.name + '=' + c.value).join('; ');
    }

    /** Remove every cookie; returns how many there were. */
    clear(): number {
        const n = this.list.length;
        this.list = [];
        return n;
    }

    get size(): number { return this.list.length; }

    /** A copy of the cookies, for the Page info panel and the tests. */
    all(): Cookie[] { return this.list.slice(); }
}
