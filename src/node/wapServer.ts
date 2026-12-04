/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 28-Mar-2026
 *
 * WSP: 7 WSP Protocol Operations
 *
 * The WAP server: a folder served three ways, as a WAP gateway and an
 * origin server in one.
 *
 *   WSP connectionless (UDP, 9200)   Get and Post: [TID][PDU] → [TID][Reply]
 *   WSP connection-mode (UDP, 9201)  over WTP class 2: Connect, Get, Post, Disconnect
 *   the same over WTLS (9202, 9203)  when it has a key (core/net/wtls/server)
 *   HTTP (TCP, 3003)                 GET, HEAD, POST, with Range
 *
 * Over WSP a deck goes compiled (.wml → WBXML, .wmls → bytecode), as a
 * gateway sends it; over HTTP as written. A deck or unit that does not
 * compile goes as its text, so the browser shows its errors; the server's
 * log shows them too. A folder is its index.wml, else a listing deck.
 * Only files inside the folder are served: the request's path is decoded
 * once (a bad escape is a 400), its query dropped, and the file must lie
 * inside the root by path.
 */

import * as dgram from 'dgram';
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { encodeDeck } from '../core/wbxml/encode';
import { compileUnit } from '../core/wmls/compile';
import { decodeDeck } from '../core/util/charset';
import { formatReport } from '../core/util/diag';
import { escapeXmlAttr, escapeXmlText } from '../core/util/text';
import { parseUrl } from '../core/util/url';
import { decodeRequest, encodeConnectReply, encodeReply, parseByteRange, WspHeaders } from '../core/net/wsp';
import { parseWtp, wtpResult, WTP_INVOKE } from '../core/net/wtp';
import { WtlsServer, WtlsServerConfig, WtlsSessions } from '../core/net/wtls/server';
import { contentTypeOf, isInside } from './files';

export interface WapServerOptions {
    root: string;
    bindAddress: string;
    wspPort: number;
    wspCoPort: number;
    httpPort: number;
    /** WSP over WTLS on two more ports: connectionless, then sessions. */
    wtls?: { port: number; coPort: number; config: WtlsServerConfig };
    log?: (line: string) => void;
}

/** Where a reply goes: the peer's address, and how to send it (sealed, over WTLS). */
type Reply = (packet: Uint8Array) => void;

/** What a request gets: a status, the headers (Content-Type first) and the body. */
export interface Served {
    status: number;
    contentType: string;
    body: Uint8Array;
    headers?: { [name: string]: string };
}

const WML13 = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE wml PUBLIC "-//WAPFORUM//DTD WML 1.3//EN" "http://www.wapforum.org/DTD/wml13.dtd">\n';

function utf8(s: string): Uint8Array { return new Uint8Array(Buffer.from(s, 'utf-8')); }

function errorDeck(status: number, message: string): string {
    return WML13 + `<wml>\n<card id="error" title="Error ${status}">\n<p>${escapeXmlText(message)}</p>\n</card>\n</wml>\n`;
}

/**
 * RFC 9110:
 *  - 14.2 Range
 *  - 15.3.7 206 Partial Content
 *  - 15.5.17 416 Range Not Satisfiable
 *
 * A whole file cut to the range asked for: 206 with those bytes and their
 * Content-Range, 416 when it starts past the end, the file when none was
 * asked for (or the range is not one this server reads).
 */
export function cutRange(r: Served, range: string | undefined): Served {
    const span = range ? parseByteRange(range) : null;
    const size = r.body.length;
    if (r.status !== 200 || !span) {
        return { status: r.status, contentType: r.contentType, body: r.body, headers: { 'content-length': String(size) } };
    }
    let first = span[0], last = span[1];
    if (first < 0) { first = Math.max(0, size - last); last = size - 1; }
    if (first >= size) {
        return { status: 416, contentType: r.contentType, body: new Uint8Array(0), headers: { 'content-range': `bytes */${size}` } };
    }
    if (last < 0 || last >= size) { last = size - 1; }
    return {
        status: 206, contentType: r.contentType, body: r.body.subarray(first, last + 1),
        headers: { 'content-range': `bytes ${first}-${last}/${size}`, 'content-length': String(last - first + 1) },
    };
}

export class WapServer {
    private cl: dgram.Socket | null = null;
    private co: dgram.Socket | null = null;
    private secure: dgram.Socket[] = [];
    /** The two secure ports' WTLS, sharing their sessions (the second port resumes the first's). */
    private wtls: WtlsServer[] = [];
    private web: http.Server | null = null;
    private sessionId = 1;
    /** The last Result per peer and TID, re-sent for a re-transmitted Invoke (WTP: 7.2). */
    private results = new Map<string, Uint8Array>();
    private readonly log: (line: string) => void;

    constructor(private readonly o: WapServerOptions) {
        this.log = o.log || ((): void => undefined);
    }

    get running(): boolean { return this.web !== null; }

    /** Bind all three; resolves once every one listens, else closes them and rejects with the first failure. */
    start(): Promise<void> {
        if (this.running) { return Promise.resolve(); }
        const cl = dgram.createSocket('udp4');
        const co = dgram.createSocket('udp4');
        const web = http.createServer((req, res) => { this.handleHttp(req, res); });
        const to = (sock: dgram.Socket, peer: dgram.RemoteInfo): Reply => (packet) => {
            sock.send(packet, peer.port, peer.address, (e) => { if (e) { this.log(`UDP send error: ${e.message}`); } });
        };
        cl.on('message', (msg, peer) => { this.handleCl(new Uint8Array(msg), whoOf(peer), to(cl, peer)); });
        co.on('message', (msg, peer) => { this.handleCo(new Uint8Array(msg), whoOf(peer), to(co, peer)); });
        const bind = (what: string, f: (ok: () => void, fail: (e: Error) => void) => void): Promise<void> =>
            new Promise<void>((ok, fail) => { f(ok, (e) => { fail(new Error(`${what}: ${e.message}`)); }); });
        const a = this.o.bindAddress;
        const binds = [
            bind(`WSP UDP ${a}:${this.o.wspPort}`, (ok, fail) => { cl.once('error', fail); cl.bind(this.o.wspPort, a, ok); }),
            bind(`WSP UDP ${a}:${this.o.wspCoPort}`, (ok, fail) => { co.once('error', fail); co.bind(this.o.wspCoPort, a, ok); }),
            bind(`HTTP ${a}:${this.o.httpPort}`, (ok, fail) => { web.once('error', fail); web.listen(this.o.httpPort, a, ok); }),
        ];
        const secure: dgram.Socket[] = [];
        const wtls: WtlsServer[] = [];
        const w = this.o.wtls;
        if (w) {
            const sessions: WtlsSessions = {};
            const ports = [w.port, w.coPort];
            for (let i = 0; i < 2; i++) {
                const sock = dgram.createSocket('udp4');
                const srv = new WtlsServer(Object.assign({}, w.config, { sessions, log: (l: string) => { this.log(l); } }));
                const handle = i === 0 ? this.handleCl.bind(this) : (m: Uint8Array, who: string, r: Reply): void => { this.handleCo(m, who, r, 'wtls '); };
                sock.on('message', (msg, peer) => {
                    const who = whoOf(peer);
                    const raw = to(sock, peer);
                    let app: Uint8Array | null = null;
                    try { app = srv.receive(who, new Uint8Array(msg), raw); } catch (e) { this.log(`WTLS error from ${who}: ${(e as Error).message}`); }
                    if (!app) { return; }
                    handle(app, who, (reply: Uint8Array) => {
                        const rec = srv.seal(who, reply);
                        if (rec) { raw(rec); }
                    });
                });
                secure.push(sock);
                wtls.push(srv);
                binds.push(bind(`WTLS UDP ${a}:${ports[i]}`, (ok, fail) => { sock.once('error', fail); sock.bind(ports[i], a, ok); }));
            }
        }
        return Promise.all(binds).then(() => {
            cl.on('error', (e) => { this.log(`CL UDP error: ${e.message}`); });
            co.on('error', (e) => { this.log(`CO UDP error: ${e.message}`); });
            for (const s of secure) { s.on('error', (e) => { this.log(`WTLS UDP error: ${e.message}`); }); }
            this.cl = cl; this.co = co; this.web = web;
            this.secure = secure;
            this.wtls = wtls;
            this.sessionId = 1;
            this.results.clear();
            this.log(`WAP Server started, root: ${this.o.root}`);
            this.log(`  WSP CL (GET, POST):  UDP ${a}:${this.o.wspPort}  (compiled decks and scripts)`);
            this.log(`  WSP CO (WTP):        UDP ${a}:${this.o.wspCoPort}  (compiled decks and scripts)`);
            if (w) {
                const how = w.config.chain.length ? 'certificate' : 'RSA_anon only, no certificate';
                this.log(`  WSP over WTLS:       UDP ${a}:${w.port} and :${w.coPort}  (${how})`);
            }
            this.log(`  HTTP:                http://${a}:${this.o.httpPort}/  (decks and scripts as written)`);
        }, (e: Error) => {
            for (const s of [cl, co].concat(secure)) { try { s.close(); } catch { /* not bound */ } }
            try { web.close(); } catch { /* not listening */ }
            throw e;
        });
    }

    stop(): void {
        for (const s of [this.cl, this.co].concat(this.secure)) {
            if (s) { try { s.close(); } catch { /* closed */ } }
        }
        if (this.web) { this.web.close(); }
        const was = this.running;
        this.cl = this.co = null;
        this.secure = [];
        this.wtls = [];
        this.web = null;
        if (was) { this.log('WAP Server stopped'); }
    }

    /** The secure ports' handshakes so far: full and resumed. */
    get wtlsStats(): { full: number; resumed: number } {
        let full = 0, resumed = 0;
        for (const w of this.wtls) { full += w.stats.full; resumed += w.stats.resumed; }
        return { full, resumed };
    }

    // ── What a path serves ────────────────────────────────────────────────

    /**
     * The file a request URL names, or the status refusing it: the URL's
     * path (an absolute URL's, or the bare path), its query and fragment
     * dropped, decoded once.
     */
    resolve(url: string): { file: string; urlPath: string } | { status: number; message: string } {
        const p = parseUrl(url).path || '/';
        let decoded: string;
        try { decoded = decodeURIComponent(p); } catch { return { status: 400, message: 'Bad request: the path is not a valid escape' }; }
        if (decoded.indexOf('\0') >= 0) { return { status: 400, message: 'Bad request' }; }
        const file = path.join(this.o.root, decoded);
        if (!isInside(this.o.root, file)) { return { status: 403, message: 'Forbidden' }; }
        return { file, urlPath: decoded.charAt(0) === '/' ? decoded : '/' + decoded };
    }

    /** A request's reply: compiled for WSP, as written for HTTP. */
    serve(url: string, compiled: boolean): Served {
        const r = this.resolve(url);
        if ('status' in r) { return this.error(r.status, r.message, compiled); }
        let st: fs.Stats | null = null;
        try { st = fs.statSync(r.file); } catch { st = null; }
        if (st && st.isDirectory()) {
            const index = path.join(r.file, 'index.wml');
            if (isFile(index)) { return this.file(index, compiled); }
            return this.listing(r.file, r.urlPath, compiled);
        }
        if (st && st.isFile()) { return this.file(r.file, compiled); }
        // a compiled form asked for whose source is here: compiled from it
        const ext = path.extname(r.file).toLowerCase();
        if ((ext === '.wmlc' || ext === '.wmlsc') && isFile(r.file.substring(0, r.file.length - 1))) {
            return this.file(r.file.substring(0, r.file.length - 1), true);
        }
        return this.error(404, 'Not Found', compiled);
    }

    private file(file: string, compiled: boolean): Served {
        const ext = path.extname(file).toLowerCase();
        const raw = new Uint8Array(fs.readFileSync(file));
        if (compiled && ext === '.wml') {
            // read in the deck's own charset (WML 1.3: 6.1); the WBXML is UTF-8
            const text = decodeDeck(raw).text;
            const e = encodeDeck(text, { advice: false });
            if (e.bytes) { return { status: 200, contentType: 'application/vnd.wap.wmlc', body: e.bytes }; }
            this.log(`${path.basename(file)} does not compile; served as text:\n` + formatReport(e.diagnostics, path.basename(file), text));
        } else if (compiled && ext === '.wmls') {
            const text = decodeDeck(raw).text;
            const c = compileUnit(text);
            if (c.bytes) { return { status: 200, contentType: 'application/vnd.wap.wmlscriptc', body: c.bytes }; }
            this.log(`${path.basename(file)} does not compile; served as text:\n` + formatReport(c.diagnostics, path.basename(file), text));
        }
        return { status: 200, contentType: contentTypeOf(file), body: raw };
    }

    private error(status: number, message: string, compiled: boolean): Served {
        const deck = errorDeck(status, message);
        if (compiled) {
            const e = encodeDeck(deck, { advice: false });
            if (e.bytes) { return { status, contentType: 'application/vnd.wap.wmlc', body: e.bytes }; }
        }
        return { status, contentType: 'text/vnd.wap.wml', body: utf8(deck) };
    }

    /** A folder as a deck: its path, a link up, then a link per entry. */
    private listing(dir: string, urlPath: string, compiled: boolean): Served {
        let names: string[];
        try { names = fs.readdirSync(dir); } catch { return this.error(403, 'Forbidden', compiled); }
        names.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        const base = urlPath.charAt(urlPath.length - 1) === '/' ? urlPath : urlPath + '/';
        const enc = (s: string): string => s.split('/').map(encodeURIComponent).join('/');
        let body = `<p><b>${escapeXmlText(base)}</b></p>\n`;
        if (base !== '/') {
            const up = base.substring(0, base.length - 1);
            const parent = up.substring(0, up.lastIndexOf('/') + 1) || '/';
            body += `<p><a href="${escapeXmlAttr(enc(parent))}">..</a></p>\n`;
        }
        for (const name of names) {
            const isDir = isDirectory(path.join(dir, name));
            const label = isDir ? name + '/' : name;
            body += `<p><a href="${escapeXmlAttr(enc(base + label))}">${escapeXmlText(label)}</a></p>\n`;
        }
        const deck = WML13 + `<wml>\n<card id="dir" title="Index">\n${body}</card>\n</wml>\n`;
        if (compiled) {
            const e = encodeDeck(deck, { advice: false });
            if (e.bytes) { return { status: 200, contentType: 'application/vnd.wap.wmlc', body: e.bytes }; }
        }
        return { status: 200, contentType: 'text/vnd.wap.wml', body: utf8(deck) };
    }

    // ── WSP ───────────────────────────────────────────────────────────────

    /** A WSP Get or Post → its Reply PDU (the Get's Range honoured). */
    private wspReply(method: string, url: string, headers: WspHeaders, peer: string): Uint8Array {
        const range = typeof headers['range'] === 'string' ? headers['range'] as string : undefined;
        const r = cutRange(this.serve(url, true), method === 'GET' ? range : undefined);
        this.log(`${method} ${url} from ${peer}: ${r.status} (${r.body.length} bytes)`);
        const h: { [name: string]: string } = { 'content-type': r.contentType };
        const extra = r.headers || {};
        for (const k of Object.keys(extra)) { h[k] = extra[k]; }
        return encodeReply(r.status, h, r.body);
    }

    /** WSP: 7.2 Connectionless WSP: [TID][Get or Post] → [TID][Reply]. */
    private handleCl(msg: Uint8Array, who: string, reply: Reply): void {
        if (msg.length < 2) { return; }
        const req = decodeRequest(msg.subarray(1));
        if (!req || (req.method !== 'GET' && req.method !== 'POST')) {
            this.log(`CL: a PDU that is no Get or Post (0x${msg[1].toString(16)}) from ${who}`);
            return;
        }
        const pdu = this.wspReply(req.method, req.url, req.headers, who);
        const out = new Uint8Array(pdu.length + 1);
        out[0] = msg[0];
        out.set(pdu, 1);
        reply(out);
    }

    /**
     * WSP: 7.1 Connection-Mode WSP
     * WTP: 9.6 WTP Responder
     *
     * Each Invoke is a transaction: Connect gets a ConnectReply, Get and
     * Post a Reply, in a Result; Disconnect (class 0) gets nothing. A
     * re-transmitted Invoke (RID) gets the same Result again. Acks end
     * transactions and need nothing.
     */
    private handleCo(msg: Uint8Array, who: string, reply: Reply, scope = ''): void {
        const p = parseWtp(msg);
        if (!p || p.type !== WTP_INVOKE) { return; }
        const key = `${scope}${who}/${p.tid}`;
        const cached = this.results.get(key);
        if (cached && p.rid) { reply(cached); return; }
        const req = decodeRequest(p.payload);
        if (!req) { this.log(`CO: an Invoke with no WSP request from ${who}`); return; }
        let wsp: Uint8Array;
        if (req.method === 'CONNECT') {
            const id = this.sessionId++;
            this.log(`CO Connect from ${who}: session ${id}`);
            wsp = encodeConnectReply(id);
        } else if (req.method === 'DISCONNECT') {
            this.log(`CO Disconnect from ${who}`);
            return;
        } else {
            wsp = this.wspReply(req.method, req.url, req.headers, who);
        }
        const result = wtpResult(p.tid, wsp);
        if (this.results.size > 256) { this.results.clear(); }
        this.results.set(key, result);
        reply(result);
    }

    // ── HTTP ──────────────────────────────────────────────────────────────

    private handleHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
        const method = req.method || 'GET';
        if (method !== 'GET' && method !== 'HEAD' && method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'text/plain', 'Allow': 'GET, HEAD, POST' });
            res.end('Method Not Allowed');
            return;
        }
        const answer = (): void => {
            const range = method === 'POST' ? undefined : req.headers['range'];
            const r = cutRange(this.serve(req.url || '/', false), typeof range === 'string' ? range : undefined);
            const head: http.OutgoingHttpHeaders = { 'Content-Type': r.contentType };
            const extra = r.headers || {};
            for (const k of Object.keys(extra)) { head[k] = extra[k]; }
            if (r.status === 206 || r.status === 200) { head['Accept-Ranges'] = 'bytes'; }
            res.writeHead(r.status, head);
            res.end(method === 'HEAD' ? undefined : Buffer.from(r.body.buffer, r.body.byteOffset, r.body.length));
        };
        if (method === 'POST') {
            // local files: a POST is answered as a GET, once its body is read
            req.on('data', () => undefined);
            req.on('end', answer);
        } else {
            answer();
        }
    }
}

function whoOf(peer: dgram.RemoteInfo): string {
    return `${peer.address}:${peer.port}`;
}

function isFile(p: string): boolean {
    try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isDirectory(p: string): boolean {
    try { return fs.statSync(p).isDirectory(); } catch { return false; }
}
