/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 29-May-2026
 *
 * WML 1.3: 11.3.1 The Access Element
 * WMLScript: 6.7.2 Access Control
 *
 * Who may enter a deck, or call a unit: the referring deck's host must end
 * in the access domain, whole labels ("www.wap.example" is in
 * "wap.example", "badwap.example" is not), and its path must start with
 * the access path, whole segments ("/app/x" is in "/app", "/application"
 * is not). The domain defaults to the destination's host, the path to "/".
 * A load the user starts (the address bar, history) is not checked.
 */

import { lowerAscii } from '../util/chars';
import { parseUrl, resolveUrl, splitAuthority } from '../util/url';

export interface AccessVerdict { allowed: boolean; reason?: string; }

function labels(host: string): string[] {
    return lowerAscii(host).split('.').filter((l) => l.length > 0);
}

function segments(path: string): string[] {
    return path.split('/').filter((s) => s.length > 0);
}

function hostOf(url: string): string {
    const a = parseUrl(url).authority;
    return a === undefined ? '' : splitAuthority(a).host;
}

/**
 * Does the access domain and path (absent: the destination's host and "/")
 * let `referrer` reach `dest`? `what` names the destination in the reason:
 * "deck" or "unit".
 */
export function accessAllows(domain: string | undefined, path: string | undefined,
                             referrer: string, dest: string, what: 'deck' | 'unit'): AccessVerdict {
    if (!referrer) { return { allowed: true }; }
    const accessDomain = lowerAscii(domain || hostOf(dest));
    let accessPath = path || '/';
    if (accessPath.charAt(0) !== '/') { accessPath = parseUrl(resolveUrl(dest, accessPath)).path || '/'; }
    const want = labels(accessDomain);
    const have = labels(hostOf(referrer));
    let ok = want.length <= have.length;
    for (let i = 0; ok && i < want.length; i++) { ok = want[i] === have[have.length - want.length + i]; }
    const wantPath = segments(accessPath);
    const havePath = segments(parseUrl(referrer).path);
    ok = ok && wantPath.length <= havePath.length;
    for (let i = 0; ok && i < wantPath.length; i++) { ok = wantPath[i] === havePath[i]; }
    if (ok) { return { allowed: true }; }
    return {
        allowed: false,
        reason: `Access denied: ${referrer} may not ${what === 'deck' ? 'link to' : 'call'} ${dest} ` +
            `(the ${what} allows domain "${accessDomain}", path "${accessPath}")`,
    };
}
