/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * The ways a page runtime reaches its session:
 *
 *   messageHost  over postMessage, to a host that runs the session (the
 *                VS Code extension host; the Android app's host.js).
 *                Bodies travel as base64, which every channel carries.
 *   xhrHost      over XMLHttpRequest to the server the page came from
 *                (the external-browser preview): it asks for the raw file
 *                with "X-Wap-Raw: 1", the browser keeping cookies and
 *                following redirects.
 */

import { FetchRequest, FetchResult } from '../core/net/session';
import { fromWire, toWire, WireResult } from '../core/net/wire';
import { lowerAscii } from '../core/util/chars';
import { trimXmlSpace } from '../core/util/text';
import { PageHost, RuntimeState } from './runtime';

export type Post = (msg: { type: string; [k: string]: unknown }) => void;
export type Listen = (handler: (msg: { type: string; [k: string]: unknown }) => void) => void;

/** A PageHost whose session is at the other end of postMessage. */
export function messageHost(post: Post, listen: Listen): PageHost {
    let seq = 0;
    const waiting: { [id: number]: { resolve(r: FetchResult): void; reject(e: Error): void } } = {};
    listen((msg) => {
        if (msg.type !== 'fetched') { return; }
        const id = msg.id as number;
        const w = waiting[id];
        if (!w) { return; }
        delete waiting[id];
        if (msg.error) { w.reject(new Error(String(msg.error))); } else { w.resolve(fromWire(msg.res as WireResult)); }
    });
    return {
        fetch(req: FetchRequest): Promise<FetchResult> {
            const id = ++seq;
            return new Promise<FetchResult>((resolve, reject) => {
                waiting[id] = { resolve, reject };
                post({ type: 'fetch', id, req });
            });
        },
        download(res: FetchResult): void { post({ type: 'download', res: toWire(res) }); },
        viewSource(url: string, source: string): void { post({ type: 'viewSource', url, source }); },
        onChange(state: RuntimeState): void { post({ type: 'state', state }); },
        onConsole(text: string): void { post({ type: 'console', text }); },
        onDeckLoaded(url: string, source: string): void { post({ type: 'deckLoaded', url, source }); },
    };
}

function headersOf(xhr: XMLHttpRequest): { [name: string]: string } {
    const out: { [name: string]: string } = {};
    const lines = (xhr.getAllResponseHeaders() || '').split('\n');
    for (const line of lines) {
        const c = line.indexOf(':');
        if (c <= 0) { continue; }
        const k = lowerAscii(trimXmlSpace(line.substring(0, c)));
        const v = trimXmlSpace(line.substring(c + 1));
        out[k] = out[k] ? out[k] + ', ' + v : v;
    }
    return out;
}

/** A PageHost that fetches from the server the page came from. */
export function xhrHost(extra: Partial<PageHost> = {}): PageHost {
    const host: PageHost = {
        fetch(req: FetchRequest): Promise<FetchResult> {
            return new Promise<FetchResult>((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open(req.method, req.url, true);
                xhr.responseType = 'arraybuffer';
                xhr.setRequestHeader('X-Wap-Raw', '1');
                if (req.noCache) { xhr.setRequestHeader('Cache-Control', 'no-cache'); }
                if (req.method === 'POST') {
                    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded; charset=' + (req.charset || 'utf-8'));
                }
                xhr.onload = () => {
                    const headers = headersOf(xhr);
                    const finalUrl = (xhr as XMLHttpRequest & { responseURL?: string }).responseURL || req.url;
                    resolve({
                        status: xhr.status, url: finalUrl, contentType: headers['content-type'] || '', headers,
                        body: new Uint8Array(xhr.response as ArrayBuffer || new ArrayBuffer(0)),
                        redirected: finalUrl !== req.url, fallback: headers['x-wap-fallback'] === '1',
                    });
                };
                xhr.onerror = () => { reject(new Error(`Cannot load ${req.url}`)); };
                xhr.send(req.method === 'POST' ? req.body || '' : null);
            });
        },
    };
    for (const k of Object.keys(extra)) { (host as unknown as { [k: string]: unknown })[k] = (extra as unknown as { [k: string]: unknown })[k]; }
    return host;
}
