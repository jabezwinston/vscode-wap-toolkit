/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The WML preview page: the markup the page runtime's preview()
 * (src/webview/preview.ts) wires, for a VS Code webview and for the
 * external-browser preview alike. Its chrome ids are the runtime's
 * (card-title, phone-screen, softkey-*, dialog-*, status-bar).
 */

import { escapeHtml, replaceAll } from '../core/util/text';

export interface PreviewPageOptions {
    title: string;
    /** URLs of the runtime's scripts, in order (polyfills first where an old engine may load it). */
    scripts: string[];
    styles: string[];
    boot: { mode: 'vscode' | 'http'; url: string; phone: boolean; profile?: string };
    /** A webview's Content-Security-Policy source; absent: no CSP meta (the server sends one). */
    cspSource?: string;
    nonce: string;
}

/** JSON that is safe inside a <script> element. */
function scriptJson(v: unknown): string {
    return replaceAll(replaceAll(JSON.stringify(v), '<', '\\u003c'), ' ', '\\u2028');
}

export function previewPageHtml(o: PreviewPageOptions): string {
    const csp = o.cspSource
        ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${o.cspSource} data: https: http:; ` +
          `style-src ${o.cspSource}; script-src 'nonce-${o.nonce}'; font-src ${o.cspSource};">`
        : '';
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
${csp}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(o.title)} — WML Preview</title>
${o.styles.map((s) => `<link rel="stylesheet" href="${escapeHtml(s)}">`).join('\n')}
</head>
<body>
<div class="preview-toolbar">
  <span class="toolbar-title" id="toolbar-title">${escapeHtml(o.title)}</span>
  <nav class="toolbar-group card-tabs" id="card-tabs"></nav>
  <button type="button" class="memory-badge" id="memory-badge" aria-expanded="false">Memory</button>
  <div class="toolbar-group" id="frame-switch">
    <button type="button" data-phone="true">Phone</button>
    <button type="button" data-phone="false">Plain</button>
  </div>
</div>
<div class="memory-drawer" id="memory-drawer"></div>
<div class="preview-stage" id="preview-stage">
  <div class="wap-phone-frame">
    <div class="phone-header" id="card-title"></div>
    <div class="phone-screen" id="phone-screen"></div>
    <div class="phone-softkeys">
      <div class="softkey-menu-overlay" id="softkey-overlay"></div>
      <div class="softkey-menu" id="softkey-menu"></div>
      <button type="button" class="softkey softkey-left" id="softkey-left"></button>
      <button type="button" class="softkey softkey-right" id="softkey-right"></button>
    </div>
  </div>
  <div class="preview-status" id="status-bar"></div>
</div>
<div class="dialog-overlay" id="dialog-overlay">
  <div class="dialog-box">
    <div class="dialog-message" id="dialog-message"></div>
    <input class="dialog-input" id="dialog-input" type="text">
    <div class="dialog-buttons">
      <button type="button" class="dialog-btn" id="dialog-cancel">Cancel</button>
      <button type="button" class="dialog-btn primary" id="dialog-ok">OK</button>
    </div>
  </div>
</div>
${o.scripts.map((s) => `<script nonce="${o.nonce}" src="${escapeHtml(s)}"></script>`).join('\n')}
<script nonce="${o.nonce}">WapRuntime.preview(${scriptJson(o.boot)});</script>
</body>
</html>`;
}
