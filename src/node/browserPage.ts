/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * The WAP Browser page: chrome.html (out/webview) inside a document that
 * loads the runtime and starts WapRuntime.browser() (src/webview/browser.ts).
 */

import * as fs from 'fs';
import * as path from 'path';
import { escapeHtml, replaceAll } from '../core/util/text';

export interface BrowserPageOptions {
    /** Where chrome.html is (out/webview). */
    assets: string;
    scripts: string[];
    styles: string[];
    boot: { url?: string };
    cspSource: string;
    nonce: string;
}

function scriptJson(v: unknown): string {
    return replaceAll(replaceAll(JSON.stringify(v), '<', '\\u003c'), ' ', '\\u2028');
}

/** chrome.html without its leading comment. */
export function chromeMarkup(assets: string): string {
    const html = fs.readFileSync(path.join(assets, 'chrome.html'), 'utf8');
    const end = html.indexOf('-->');
    return html.indexOf('<!--') === 0 && end >= 0 ? html.substring(end + 3) : html;
}

export function browserPageHtml(o: BrowserPageOptions): string {
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${o.cspSource} data: https: http:; style-src ${o.cspSource}; script-src 'nonce-${o.nonce}'; font-src ${o.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WAP Browser</title>
${o.styles.map((s) => `<link rel="stylesheet" href="${escapeHtml(s)}">`).join('\n')}
</head>
<body>
${chromeMarkup(o.assets)}
${o.scripts.map((s) => `<script nonce="${o.nonce}" src="${escapeHtml(s)}"></script>`).join('\n')}
<script nonce="${o.nonce}">WapRuntime.browser(${scriptJson(o.boot)});</script>
</body>
</html>`;
}
