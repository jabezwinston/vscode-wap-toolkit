/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * WML 1.3: 9.5.1 The Go Element
 * RFC 9110: 15.4 Redirection 3xx
 *
 * The browser's session with the network: one request as the user agent
 * asks for it, sent the way a WAP browser sends it. It adds the headers
 * (Accept the WAP types, User-Agent, Cookie, Referer, Cache-Control, a
 * POST's Content-Type naming its charset), follows up to five redirects
 * (a 302 or 303 after a POST becomes a GET with no body; cookies a hop
 * sets are kept), and when a .wml or .wmls is not found asks for its
 * compiled .wmlc / .wmlsc (a toolkit extension, reported as such).
 *
 * It runs wherever the sockets are (the extension host, Android's page
 * over its Kotlin bridge, the preview server) over an HttpPort, which
 * makes one exchange and follows nothing: HTTP itself (src/node/http.ts),
 * or WSP through a gateway (wspPort.ts), the same rules over both.
 */

import { lowerAscii } from '../util/chars';
import { resolveUrl, splitFragment } from '../util/url';
import { CookieJar } from './cookies';

export interface HttpRequest {
    method: string;
    url: string;
    headers: { [name: string]: string };
    body?: Uint8Array;
    timeoutMs: number;
}

export interface HttpResponse {
    status: number;
    /** Header names in any case; a repeated header (Set-Cookie) as an array. */
    headers: { [name: string]: string | string[] };
    body: Uint8Array;
    /** It came over WTLS or TLS. */
    secure?: SecureInfo;
}

/** How a reply was secured: what the padlock shows. */
export interface SecureInfo {
    /** "WTLS" (to the gateway) or "TLS" (https:// direct). */
    protocol: string;
    /** WTLS's cipher suite, as "RC5_CBC SHA_80". */
    suite?: string;
    /** Who the server's certificate names; "" when it has none (RSA_anon). */
    server?: string;
    /** The server was verified; false when the user accepted it. */
    verified: boolean;
}

/** One HTTP exchange: no redirects followed, no cookies kept. */
export interface HttpPort {
    request(req: HttpRequest): Promise<HttpResponse>;
}

/** What the browser takes, as wap-browser-c asks: the compiled forms first (WML 1.3: 9.5.1). */
export const WAP_ACCEPT = 'application/vnd.wap.wmlc, application/vnd.wap.wmlscriptc, ' +
    'text/vnd.wap.wml, text/vnd.wap.wmlscript, image/vnd.wap.wbmp, text/plain';

export interface FetchRequest {
    /** Absolute; a fragment is not sent. */
    url: string;
    method: 'GET' | 'POST';
    /** A POST's body, form-urlencoded (ASCII). */
    body?: string;
    /** The charset the body's text is in, named in its Content-Type. */
    charset?: string;
    referer?: string;
    noCache?: boolean;
    /** Ask for the compiled form when a .wml / .wmls is not found (default true). */
    fallback?: boolean;
}

export interface FetchResult {
    status: number;
    /** The URL the body came from, after redirects and the fallback; no fragment. */
    url: string;
    contentType: string;
    /** Lower-case names; repeated ones joined with ", " (Set-Cookie excepted, kept in the jar). */
    headers: { [name: string]: string };
    body: Uint8Array;
    /** A redirect moved it: it is the new URL's, fetched by GET. */
    redirected: boolean;
    /** The compiled form answered for a source that was not found (not WAP: a toolkit extension). */
    fallback: boolean;
    /** It came over WTLS or TLS (the padlock). */
    secure?: SecureInfo;
    /** The cookies the session holds once it has come (Page info). */
    cookies?: number;
}

export interface SessionOptions {
    userAgent: string;
    maxRedirects?: number;
    timeoutMs?: number;
    now?: () => number;
}

function asciiBytes(s: string): Uint8Array {
    const b = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) { b[i] = s.charCodeAt(i) & 0xFF; }
    return b;
}

/** RFC 9110: 15.4 Redirection 3xx: the redirects that name a new location. */
function isRedirect(status: number): boolean {
    return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export class Session {
    readonly cookies: CookieJar;
    private readonly maxRedirects: number;
    private readonly timeoutMs: number;

    constructor(private http: HttpPort, private readonly options: SessionOptions) {
        this.cookies = new CookieJar(options.now);
        this.maxRedirects = options.maxRedirects === undefined ? 5 : options.maxRedirects;
        this.timeoutMs = options.timeoutMs || 15000;
    }

    /** Send what follows another way (HTTP, or WSP through a gateway); the cookies stay. */
    setTransport(port: HttpPort): void { this.http = port; }

    /** Fetch, following redirects, with the .wmlc / .wmlsc fallback. */
    fetch(req: FetchRequest): Promise<FetchResult> {
        const url = splitFragment(req.url).base;
        return this.follow(url, req).then((r) => {
            const path = lowerAscii(splitFragment(url).base);
            const q = path.indexOf('?');
            const p = q < 0 ? path : path.substring(0, q);
            const compiled = p.length > 4 && (p.substring(p.length - 4) === '.wml' || p.substring(p.length - 5) === '.wmls');
            if (r.status !== 404 || req.fallback === false || !compiled || r.redirected) { return r; }
            const at = q < 0 ? url.length : url.indexOf('?');
            const alt = url.substring(0, at) + 'c' + url.substring(at);
            return this.follow(alt, { url: alt, method: 'GET' }).then((c) => {
                if (c.status >= 200 && c.status < 300) { c.fallback = true; return c; }
                return r;
            }, () => r);
        });
    }

    private follow(start: string, req: FetchRequest): Promise<FetchResult> {
        let url = start;
        let method = req.method;
        let body = req.method === 'POST' ? req.body || '' : undefined;
        let hops = 0;
        const step = (): Promise<FetchResult> => {
            const headers: { [name: string]: string } = {
                'User-Agent': this.options.userAgent,
                'Accept': WAP_ACCEPT,
                'Accept-Charset': 'utf-8, *;q=0.5',
            };
            const cookie = this.cookies.header(url);
            if (cookie) { headers['Cookie'] = cookie; }
            if (req.referer && hops === 0) { headers['Referer'] = req.referer; }
            if (req.noCache) { headers['Cache-Control'] = 'no-cache'; }
            let bytes: Uint8Array | undefined;
            if (method === 'POST') {
                bytes = asciiBytes(body || '');
                headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=' + (req.charset || 'utf-8');
                headers['Content-Length'] = String(bytes.length);
            }
            return this.http.request({ method, url, headers, body: bytes, timeoutMs: this.timeoutMs }).then((res) => {
                const flat: { [name: string]: string } = {};
                const setCookies: string[] = [];
                for (const k of Object.keys(res.headers)) {
                    const v = res.headers[k];
                    const key = lowerAscii(k);
                    if (key === 'set-cookie') {
                        if (typeof v === 'string') { setCookies.push(v); } else { for (const one of v) { setCookies.push(one); } }
                        continue;
                    }
                    flat[key] = typeof v === 'string' ? v : v.join(', ');
                }
                this.cookies.setAll(setCookies, url);
                if (isRedirect(res.status) && flat['location']) {
                    if (hops >= this.maxRedirects) { throw new Error('Too many redirects'); }
                    hops++;
                    url = splitFragment(resolveUrl(url, flat['location'])).base;
                    if (res.status !== 307 && res.status !== 308) { method = 'GET'; body = undefined; }
                    return step();
                }
                const result: FetchResult = {
                    status: res.status, url, contentType: flat['content-type'] || '', headers: flat,
                    body: res.body, redirected: hops > 0, fallback: false,
                };
                if (res.secure) { result.secure = res.secure; }
                result.cookies = this.cookies.size;
                return result;
            });
        };
        return step();
    }
}
