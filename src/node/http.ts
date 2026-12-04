/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * RFC 9112: HTTP/1.1
 *
 * The session's HTTP port (core/net/session): one exchange, no redirect
 * followed, no cookie kept (the session does both, so every transport
 * behaves alike).
 *
 * Over fetch where the runtime has it, so a connection is kept for the
 * next request to the same server (RFC 9112: 9.3). In VS Code's extension
 * host this matters most: its proxy support wraps http.request, and each
 * request there opens a new connection whatever agent it is given (a
 * round trip more per page, measured at about twice as long to a distant
 * server); fetch keeps its connections. Otherwise, and for the ports fetch
 * refuses to dial (its "bad ports"), over Node's http and https.
 *
 * Either way the body is the bytes as sent (Accept-Encoding: identity, as
 * a WAP user agent asks), and an error is the socket's own ("connect
 * ECONNREFUSED ...").
 */

import * as http from 'http';
import * as https from 'https';
import { HttpPort, HttpRequest, HttpResponse } from '../core/net/session';

/** Over TLS, its certificate verified (fetch and node refuse one they cannot verify). */
const TLS = { protocol: 'TLS', verified: true };

function parse(req: HttpRequest): URL {
    let u: URL;
    try { u = new URL(req.url); } catch { throw new Error(`Not a URL: ${req.url}`); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { throw new Error(`Cannot fetch ${u.protocol} URLs: ${req.url}`); }
    return u;
}

function outHeaders(req: HttpRequest): { [k: string]: string } {
    const headers: { [k: string]: string } = {};
    let encoding = false;
    for (const k of Object.keys(req.headers)) {
        headers[k] = req.headers[k];
        if (k.toLowerCase() === 'accept-encoding') { encoding = true; }
    }
    if (!encoding) { headers['Accept-Encoding'] = 'identity'; }
    return headers;
}

/** fetch's refusal to dial a port (the Fetch Standard's "bad port"), which Node's http still dials. */
class BadPort extends Error { }

function viaFetch(req: HttpRequest, u: URL): Promise<HttpResponse> {
    const abort = new AbortController();
    const timer = req.timeoutMs ? setTimeout(() => abort.abort(), req.timeoutMs) : null;
    const body = req.body && req.body.length ? req.body : undefined;
    return fetch(u.href, { method: req.method, headers: outHeaders(req), body, redirect: 'manual', signal: abort.signal })
        .then((res) => res.arrayBuffer().then((buf) => {
            const headers: { [k: string]: string | string[] } = {};
            res.headers.forEach((value, name) => { headers[name] = value; });
            const cookies = res.headers.getSetCookie();
            if (cookies.length) { headers['set-cookie'] = cookies; }
            const out: HttpResponse = { status: res.status, headers, body: new Uint8Array(buf) };
            if (u.protocol === 'https:') { out.secure = TLS; }
            return out;
        }))
        .catch((e: unknown) => {
            if (abort.signal.aborted) { throw new Error(`Request timeout — ${req.url}`); }
            const cause = e instanceof Error ? (e as Error & { cause?: unknown }).cause : undefined;
            const why = cause instanceof Error ? cause.message : '';
            if (why === 'bad port') { throw new BadPort(why); }
            throw cause instanceof Error ? cause : e;
        })
        .finally(() => { if (timer) { clearTimeout(timer); } });
}

function viaNode(req: HttpRequest, u: URL): Promise<HttpResponse> {
    return new Promise<HttpResponse>((resolve, reject) => {
        const lib = u.protocol === 'https:' ? https : http;
        const outbound = lib.request({
            method: req.method, hostname: u.hostname, port: u.port, path: u.pathname + u.search, headers: outHeaders(req), timeout: req.timeoutMs,
        }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
                const body = Buffer.concat(chunks);
                const out: HttpResponse = {
                    status: res.statusCode || 0,
                    headers: res.headers as { [k: string]: string | string[] },
                    body: new Uint8Array(body.buffer, body.byteOffset, body.length),
                };
                if (lib === https) { out.secure = TLS; }
                resolve(out);
            });
            res.on('error', reject);
        });
        outbound.on('error', reject);
        outbound.on('timeout', () => { outbound.destroy(); reject(new Error(`Request timeout — ${req.url}`)); });
        if (req.body && req.body.length) { outbound.write(Buffer.from(req.body)); }
        outbound.end();
    });
}

export class NodeHttp implements HttpPort {
    /** `useFetch` false: Node's http and https only. */
    constructor(private readonly useFetch = typeof fetch === 'function') { }

    request(req: HttpRequest): Promise<HttpResponse> {
        let u: URL;
        try { u = parse(req); } catch (e) { return Promise.reject(e); }
        if (!this.useFetch) { return viaNode(req, u); }
        return viaFetch(req, u).catch((e: unknown) => {
            if (e instanceof BadPort) { return viaNode(req, u); }
            throw e;
        });
    }
}
