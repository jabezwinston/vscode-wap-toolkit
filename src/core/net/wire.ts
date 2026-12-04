/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * A fetch result as it crosses postMessage between a page runtime and the
 * host that runs its session (VS Code's extension host, Android's host.js):
 * plain JSON, the body as base64, which every channel carries.
 */

import { base64Decode, base64Encode } from '../util/bytes';
import { FetchResult, SecureInfo } from './session';

export interface WireResult {
    status: number;
    url: string;
    contentType: string;
    headers: { [name: string]: string };
    body: string;
    redirected: boolean;
    fallback: boolean;
    secure?: SecureInfo;
    cookies?: number;
}

export function toWire(r: FetchResult): WireResult {
    const w: WireResult = {
        status: r.status, url: r.url, contentType: r.contentType, headers: r.headers, body: base64Encode(r.body),
        redirected: r.redirected, fallback: r.fallback,
    };
    if (r.secure) { w.secure = r.secure; }
    if (r.cookies !== undefined) { w.cookies = r.cookies; }
    return w;
}

export function fromWire(w: WireResult): FetchResult {
    const r: FetchResult = {
        status: w.status, url: w.url, contentType: w.contentType, headers: w.headers || {},
        body: base64Decode(w.body || '') || new Uint8Array(0), redirected: !!w.redirected, fallback: !!w.fallback,
    };
    if (w.secure && typeof w.secure.protocol === 'string') { r.secure = w.secure; }
    if (typeof w.cookies === 'number') { r.cookies = w.cookies; }
    return r;
}
