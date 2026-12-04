/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The preview's commands: WML: Preview (the side panel), Toggle / Stop
 * WML Server (the external-browser preview), Debug WML Preview (the
 * preview, and a debugger attached to the scripts it runs).
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { parseXml } from '../core/xml/parse';
import { descendants } from '../core/xml/dom';
import { PreviewServer } from '../node/previewServer';
import { WmlPreview } from './preview';

let server: PreviewServer | null = null;

export function stopPreviewServer(): void {
    if (server) {
        server.stop();
        server = null;
        void vscode.window.showInformationMessage('WML Preview Server stopped');
    }
}

function activeDeck(what: string): vscode.TextEditor | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'wml') {
        void vscode.window.showWarningMessage(`Open a .wml deck to ${what}`);
        return undefined;
    }
    return editor;
}

/** The .wmls units a deck names in its attributes (links, events, go hrefs), as files beside it. */
function scriptsOf(doc: vscode.TextDocument): string[] {
    const out: string[] = [];
    const root = parseXml(doc.getText()).doc.root;
    if (!root) { return out; }
    for (const el of descendants(root)) {
        for (const a of el.attrs) {
            const at = a.value.indexOf('.wmls');
            if (at < 0) { continue; }
            const ref = a.value.substring(0, at + 5);
            if (ref.indexOf('://') >= 0 || ref.indexOf('$') >= 0) { continue; }
            const file = path.resolve(path.dirname(doc.uri.fsPath), decodeURIComponentSafe(ref));
            if (out.indexOf(file) < 0 && fs.existsSync(file)) { out.push(file); }
        }
    }
    return out;
}

function decodeURIComponentSafe(s: string): string {
    try { return decodeURIComponent(s); } catch { return s; }
}

export function activatePreview(context: vscode.ExtensionContext): void {
    context.subscriptions.push(
        vscode.commands.registerCommand('wml.previewWmlSidePanel', () => {
            const editor = activeDeck('preview');
            if (editor) { WmlPreview.show(context.extensionUri, editor.document.uri); }
        }),

        vscode.commands.registerCommand('wml.toggleServer', async () => {
            if (server) { stopPreviewServer(); return; }
            const folders = vscode.workspace.workspaceFolders;
            if (!folders || !folders.length) { void vscode.window.showWarningMessage('Open a folder to serve its decks'); return; }
            const config = vscode.workspace.getConfiguration('wap');
            const port = config.get<number>('wml.preview.port', 2703);
            const s = new PreviewServer({
                root: folders[0].uri.fsPath,
                port,
                bindAddress: config.get<string>('bindAddress', '127.0.0.1') || '127.0.0.1',
                assets: vscode.Uri.joinPath(context.extensionUri, 'out', 'webview').fsPath,
                phone: () => vscode.workspace.getConfiguration('wap.wml').get<boolean>('preview.phoneFrame', true),
            });
            try {
                const base = await s.start();
                server = s;
                void vscode.window.showInformationMessage(`WML Preview Server running at ${base}`);
                const editor = vscode.window.activeTextEditor;
                let target = base;
                if (editor && editor.document.languageId === 'wml') {
                    const rel = path.relative(folders[0].uri.fsPath, editor.document.uri.fsPath);
                    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) { target = base + rel.split(path.sep).map(encodeURIComponent).join('/'); }
                }
                void vscode.env.openExternal(vscode.Uri.parse(target));
            } catch (e) {
                const err = e as NodeJS.ErrnoException;
                void vscode.window.showErrorMessage(err && err.code === 'EADDRINUSE'
                    ? `Port ${port} is already in use. Change wap.wml.preview.port in settings.`
                    : `WML Preview Server: ${err && err.message ? err.message : String(e)}`);
            }
        }),

        vscode.commands.registerCommand('wml.stopPreviewServer', () => { stopPreviewServer(); }),

        vscode.commands.registerCommand('wml.debugWmlPreview', async () => {
            const editor = activeDeck('debug its WMLScript in the preview');
            if (!editor) { return; }
            const column = editor.viewColumn || vscode.ViewColumn.One;
            WmlPreview.show(context.extensionUri, editor.document.uri, true);
            // its scripts open beside the deck, where the debugger then reveals them
            for (const file of scriptsOf(editor.document)) {
                try {
                    const doc = await vscode.workspace.openTextDocument(file);
                    await vscode.window.showTextDocument(doc, { viewColumn: column, preserveFocus: true, preview: false });
                } catch { /* not openable */ }
            }
            const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri) || (vscode.workspace.workspaceFolders || [])[0];
            await vscode.debug.startDebugging(folder, {
                type: 'wmlscript', request: 'attach', name: 'Debug WML Preview', sourceColumn: column,
            });
        }),
    );
}
