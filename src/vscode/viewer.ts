/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 30-Oct-2026
 *
 * The read-only file viewers (WBMP, WBXML, WMLSC): one page shell — a
 * header with the file name, facts about the file and actions, and one
 * stylesheet, so the custom editors read as one tool and follow the VS Code
 * theme — under a Content Security Policy (scripts only by nonce, no inline
 * handlers); and one provider that draws the file and draws it again
 * whenever it changes on disk (a rebuilt .wmlc, a recompiled .wmlsc, a
 * converted .wbmp show at once).
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { escapeHtml } from '../core/util/text';

export interface ViewerPage {
    fileName: string;
    /** Short plain-text facts, shown as chips after the name. */
    facts: string[];
    /** Trusted HTML for the header's right-hand side. */
    actions?: string;
    /** Trusted HTML for the page below the header. */
    body: string;
    /** Rules for this viewer only. */
    css?: string;
    /** Script for this viewer only: it runs only with a nonce (the webview must enable scripts). */
    script?: string;
    /** The webview's CSP source and a fresh nonce; without them the page has no script and no images but data: ones. */
    csp?: { source: string; nonce: string };
}

const VIEWER_CSS = `
  body {
    margin: 0;
    background: var(--vscode-editor-background, #1e1e1e);
    color: var(--vscode-editor-foreground, #ccc);
    font-family: var(--vscode-font-family, sans-serif);
    font-size: 13px;
  }
  .viewer-header {
    position: sticky;
    top: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 16px;
    padding: 8px 16px;
    background: var(--vscode-sideBar-background, #252526);
    border-bottom: 1px solid var(--vscode-panel-border, #2b2b2b);
  }
  .viewer-facts { flex: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  .viewer-name { font-weight: 600; margin-right: 4px; }
  .viewer-fact {
    padding: 1px 8px;
    border-radius: 10px;
    background: var(--vscode-badge-background, #4d4d4d);
    color: var(--vscode-badge-foreground, #fff);
    font-size: 12px;
  }
  .viewer-actions { display: flex; align-items: center; gap: 4px; }
  button {
    background: var(--vscode-button-secondaryBackground, #3a3d41);
    color: var(--vscode-button-secondaryForeground, #fff);
    border: none;
    border-radius: 4px;
    padding: 4px 12px;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
  }
  button:hover { background: var(--vscode-button-secondaryHoverBackground, #45494e); }
  button.primary { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff); }
  button.primary:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
  .viewer-code {
    margin: 0;
    padding: 12px 16px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: var(--vscode-editor-font-size, 14px);
    line-height: 1.5;
    white-space: pre;
    tab-size: 2;
  }
  .viewer-problems { margin: 0; padding: 8px 16px; border-bottom: 1px solid var(--vscode-panel-border, #2b2b2b); }
  .viewer-problems li { list-style: none; font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; }
  .viewer-problems .error { color: var(--vscode-errorForeground, #f48771); }
  .viewer-problems .warning { color: var(--vscode-editorWarning-foreground, #cca700); }
  .viewer-problems .info { color: var(--vscode-editorInfo-foreground, #3794ff); }
`;

export function viewerHtml(page: ViewerPage): string {
    const facts = page.facts.map((f) => `<span class="viewer-fact">${escapeHtml(f)}</span>`).join('');
    const c = page.csp;
    const policy = c
        ? `default-src 'none'; img-src ${c.source} data:; style-src 'nonce-${c.nonce}'; script-src 'nonce-${c.nonce}';`
        : `default-src 'none'; img-src data:; style-src 'unsafe-inline';`;
    const nonce = c ? ` nonce="${c.nonce}"` : '';
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<style${nonce}>${VIEWER_CSS}${page.css || ''}</style>
</head>
<body>
  <div class="viewer-header">
    <div class="viewer-facts"><span class="viewer-name">${escapeHtml(page.fileName)}</span>${facts}</div>
    ${page.actions ? `<div class="viewer-actions">${page.actions}</div>` : ''}
  </div>
  ${page.body}
  ${page.script && c ? `<script${nonce}>${page.script}</script>` : ''}
</body>
</html>`;
}

/** A page for a file that cannot be read. */
export function unreadable(fileName: string, e: unknown): string {
    return viewerHtml({ fileName, facts: ['cannot be read'], body: `<pre class="viewer-code">${escapeHtml(e instanceof Error ? e.message : String(e))}</pre>` });
}

/** What a viewer draws: the page for the file's bytes. */
export type Render = (bytes: Uint8Array, fileName: string, csp: { source: string; nonce: string }) => string;

/**
 * A read-only custom editor that draws its file, and draws it again when
 * the file changes on disk. `onMessage` answers what the page posts (the
 * WBMP viewer's Resize).
 */
export class FileViewer implements vscode.CustomReadonlyEditorProvider {
    constructor(
        private readonly render: Render,
        private readonly scripts = false,
        private readonly onMessage?: (msg: { type?: string; [k: string]: unknown }, uri: vscode.Uri, panel: vscode.WebviewPanel) => void,
    ) {}

    openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
        return { uri, dispose: () => { /* nothing held */ } };
    }

    async resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): Promise<void> {
        panel.webview.options = { enableScripts: this.scripts, localResourceRoots: [] };
        const uri = document.uri;
        const name = path.basename(uri.fsPath);
        const draw = async (): Promise<void> => {
            try {
                const bytes = await vscode.workspace.fs.readFile(uri);
                panel.webview.html = this.render(bytes, name, { source: panel.webview.cspSource, nonce: randomBytes(16).toString('base64') });
            } catch (e) {
                panel.webview.html = unreadable(name, e);
            }
        };
        await draw();
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(path.dirname(uri.fsPath)), name));
        watcher.onDidChange(() => { void draw(); });
        watcher.onDidCreate(() => { void draw(); });
        const listening = this.onMessage
            ? panel.webview.onDidReceiveMessage((m) => this.onMessage!(m || {}, uri, panel))
            : undefined;
        panel.onDidDispose(() => { watcher.dispose(); if (listening) { listening.dispose(); } });
    }
}
