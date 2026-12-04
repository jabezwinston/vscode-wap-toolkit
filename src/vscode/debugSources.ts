/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 29-May-2026
 *
 * Scripts the debugger stops in that are not files of the workspace: a
 * unit fetched from a server, or one served only compiled (shown as its
 * disassembly). Each is a read-only wml-debug: document; its URI carries
 * the script's key (its URL), so breakpoints set in it reach the right
 * script.
 */

import * as vscode from 'vscode';
import { fileName } from '../core/wml/content';

export const DEBUG_SCHEME = 'wml-debug';

class DebugSources implements vscode.TextDocumentContentProvider {
    private readonly texts = new Map<string, string>();
    private readonly changed = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this.changed.event;

    provideTextDocumentContent(uri: vscode.Uri): string { return this.texts.get(uri.toString()) || ''; }

    /** Show `text` as the document of the script `key`; its URI. */
    register(key: string, text: string, disassembly: boolean): vscode.Uri {
        const uri = debugUri(key, disassembly);
        const k = uri.toString();
        const was = this.texts.get(k);
        this.texts.set(k, text);
        if (was !== undefined && was !== text) { this.changed.fire(uri); }
        return uri;
    }

    has(uri: vscode.Uri): boolean { return this.texts.has(uri.toString()); }

    clear(): void { this.texts.clear(); }

    dispose(): void { this.changed.dispose(); }
}

export const debugSources = new DebugSources();

function baseName(key: string): string { return fileName(key, true) || 'script'; }

/** The document of the script `key` (its name in the path, the key in the query). */
export function debugUri(key: string, disassembly: boolean): vscode.Uri {
    return vscode.Uri.from({ scheme: DEBUG_SCHEME, path: '/' + baseName(key) + (disassembly ? '.disasm' : ''), query: key });
}

/** A wml-debug: document's script key; undefined for any other URI. */
export function debugKey(uriOrPath: string): string | undefined {
    if (uriOrPath.indexOf(DEBUG_SCHEME + ':') !== 0) { return undefined; }
    return vscode.Uri.parse(uriOrPath).query;
}

/** Open a registered document beside the browser, as WMLScript or as disassembly. */
export async function showDebugSource(uri: vscode.Uri, column: vscode.ViewColumn | undefined, focus: boolean): Promise<void> {
    try {
        const doc = await vscode.workspace.openTextDocument(uri);
        const language = uri.path.substring(uri.path.length - 7) === '.disasm' ? 'wmlsc-disasm' : 'wmlscript';
        const shown = doc.languageId === language ? doc : await vscode.languages.setTextDocumentLanguage(doc, language);
        await vscode.window.showTextDocument(shown, { viewColumn: column, preserveFocus: !focus, preview: false });
    } catch { /* the stack frame still shows where it is */ }
}
