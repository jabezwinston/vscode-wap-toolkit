/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The external-browser preview: an HTTP server over a folder. A .wml (or
 * .wmlc) asked for by a browser gets the preview page, which runs the deck
 * with the page runtime; the runtime then asks for the same URL with
 * "X-Wap-Raw: 1" and gets the deck itself, so links, scripts and images
 * load as from a WAP server. A folder is listed. The runtime's own files
 * are under /__wap__/.
 *
 * Only files inside the folder are served: the path is decoded once
 * (a bad escape is a 400), its query dropped, and the resolved file must
 * lie inside the root by path, not by a string prefix.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { escapeHtml } from '../core/util/text';
import { contentTypeOf, isInside, readLocal } from './files';
import { previewPageHtml } from './previewPage';

export interface PreviewServerOptions {
    root: string;
    port: number;
    bindAddress: string;
    /** Where wap-runtime.js, polyfills.js and the stylesheets are (out/webview). */
    assets: string;
    phone: () => boolean;
}

const ASSETS = ['wap-runtime.js', 'polyfills.js', 'wml-elements.css', 'preview.css'];

export class PreviewServer {
    server: http.Server | null = null;

    constructor(private readonly o: PreviewServerOptions) {}

    get running(): boolean { return this.server !== null; }

    /** Start listening; resolves with the base URL, rejects with the bind error. */
    start(): Promise<string> {
        if (this.server) { return Promise.resolve(this.baseUrl()); }
        return new Promise<string>((resolve, reject) => {
            const server = http.createServer((req, res) => this.handle(req, res));
            server.once('error', (e) => { reject(e); });
            server.listen(this.o.port, this.o.bindAddress, () => {
                this.server = server;
                resolve(this.baseUrl());
            });
        });
    }

    stop(): void {
        if (this.server) { this.server.close(); }
        this.server = null;
    }

    baseUrl(): string {
        const a = this.o.bindAddress;
        const host = a === '0.0.0.0' || a === '::' ? 'localhost' : a.indexOf(':') >= 0 ? `[${a}]` : a;
        return `http://${host}:${this.o.port}/`;
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
        const raw = req.url || '/';
        const q = raw.indexOf('?');
        const pathPart = q < 0 ? raw : raw.substring(0, q);
        let decoded: string;
        try { decoded = decodeURIComponent(pathPart); } catch {
            this.send(res, 400, 'text/plain; charset=utf-8', 'Bad request: the path is not a valid escape');
            return;
        }
        if (decoded.indexOf('\0') >= 0) { this.send(res, 400, 'text/plain; charset=utf-8', 'Bad request'); return; }
        if (decoded.indexOf('/__wap__/') === 0) {
            const name = decoded.substring('/__wap__/'.length);
            if (ASSETS.indexOf(name) < 0) { this.send(res, 404, 'text/plain; charset=utf-8', 'Not found'); return; }
            const file = path.join(this.o.assets, name);
            try { this.send(res, 200, contentTypeOf(file), fs.readFileSync(file)); } catch {
                this.send(res, 404, 'text/plain; charset=utf-8', `Not built: ${name}`);
            }
            return;
        }
        const file = path.join(this.o.root, decoded);
        if (!isInside(this.o.root, file)) { this.send(res, 403, 'text/plain; charset=utf-8', 'Forbidden'); return; }
        const wantsRaw = !!req.headers['x-wap-raw'];
        const ext = path.extname(file).toLowerCase();
        const got = readLocal(file, [this.o.root]);
        if (got.directory) { this.send(res, 200, 'text/html; charset=utf-8', this.listing(file, decoded)); return; }
        if (!wantsRaw && (ext === '.wml' || ext === '.wmlc') && got.status === 200 && req.method === 'GET') {
            const nonce = randomBytes(16).toString('base64');
            const html = previewPageHtml({
                title: path.basename(file),
                scripts: ['/__wap__/polyfills.js', '/__wap__/wap-runtime.js'],
                styles: ['/__wap__/wml-elements.css', '/__wap__/preview.css'],
                boot: { mode: 'http', url: '', phone: this.o.phone() },
                nonce,
            });
            res.setHeader('Content-Security-Policy',
                `default-src 'self'; img-src 'self' data: http: https:; style-src 'self'; script-src 'self' 'nonce-${nonce}'; connect-src 'self'`);
            this.send(res, 200, 'text/html; charset=utf-8', html);
            return;
        }
        if (got.fallback) { res.setHeader('X-Wap-Fallback', '1'); }
        this.send(res, got.status, got.contentType, Buffer.from(got.body.buffer, got.body.byteOffset, got.body.length));
    }

    private send(res: http.ServerResponse, status: number, type: string, body: string | Buffer): void {
        res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(body);
    }

    private listing(dir: string, urlPath: string): string {
        const base = urlPath.charAt(urlPath.length - 1) === '/' ? urlPath : urlPath + '/';
        let entries: fs.Dirent[] = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { entries = []; }
        const dirs = entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name));
        const files = entries.filter((e) => e.isFile()).sort((a, b) => a.name.localeCompare(b.name));
        const href = (name: string): string => escapeHtml(base.split('/').map(encodeURIComponent).join('/') + encodeURIComponent(name));
        const rows: string[] = [];
        if (base !== '/') { rows.push(`<tr><td>📁</td><td><a href="${escapeHtml(parentOf(base))}">..</a></td><td></td></tr>`); }
        for (const d of dirs) { rows.push(`<tr><td>📁</td><td><a href="${href(d.name)}/">${escapeHtml(d.name)}/</a></td><td></td></tr>`); }
        for (const f of files) {
            let size = '';
            try { size = formatSize(fs.statSync(path.join(dir, f.name)).size); } catch { size = ''; }
            const ext = path.extname(f.name).toLowerCase();
            const icon = ext === '.wml' || ext === '.wmlc' ? '📄' : ext === '.wmls' || ext === '.wmlsc' ? '📜' : ext === '.wbmp' || ext === '.png' || ext === '.gif' || ext === '.jpg' ? '🖼️' : '📎';
            rows.push(`<tr><td>${icon}</td><td><a href="${href(f.name)}">${escapeHtml(f.name)}</a></td><td>${size}</td></tr>`);
        }
        return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Index of ${escapeHtml(base)}</title><style>
body { font-family: -apple-system, 'Segoe UI', Roboto, sans-serif; margin: 2em; background: #1e1e2e; color: #cdd6f4; }
h1 { font-size: 1.3em; color: #89b4fa; border-bottom: 1px solid #45475a; padding-bottom: 0.5em; }
table { border-collapse: collapse; width: 100%; max-width: 700px; } td { padding: 4px 12px; }
td:first-child { width: 1.5em; text-align: center; } td:last-child { text-align: right; color: #a6adc8; font-size: 0.9em; }
a { color: #89dceb; text-decoration: none; } a:hover { text-decoration: underline; } tr:hover { background: #313244; }
</style></head><body><h1>Index of ${escapeHtml(base)}</h1><table>${rows.join('\n')}</table></body></html>`;
    }
}

function parentOf(base: string): string {
    const trimmed = base.substring(0, base.length - 1);
    const cut = trimmed.lastIndexOf('/');
    return cut <= 0 ? '/' : trimmed.substring(0, cut + 1);
}

function formatSize(n: number): string {
    if (n < 1024) { return `${n} B`; }
    if (n < 1048576) { return `${(n / 1024).toFixed(1)} KB`; }
    return `${(n / 1048576).toFixed(1)} MB`;
}
