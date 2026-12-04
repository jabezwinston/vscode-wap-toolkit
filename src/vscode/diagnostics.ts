/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * core diagnostics in VS Code: the Problems panel shows each one's code
 * (linked to its entry in docs/diagnostics.md), the spec section and help
 * in its message, and the places it relates to. One collection per
 * language, each document validated on its own debounce (one shared timer
 * dropped every document but the last edited).
 */

import * as vscode from 'vscode';
import { Diagnostic, Severity } from '../core/util/diag';

const DOCS = 'https://github.com/jabezwinston/vscode-wap-toolkit/blob/main/docs/diagnostics.md';

const SEVERITY: { [s in Severity]: vscode.DiagnosticSeverity } = {
    error: vscode.DiagnosticSeverity.Error,
    warning: vscode.DiagnosticSeverity.Warning,
    info: vscode.DiagnosticSeverity.Information,
};

/** Codes whose subject is deprecated (rendered struck through). */
const DEPRECATED = ['WML0402'];
/** Codes whose subject is unused (rendered faded). */
const UNNECESSARY = ['WML0702', 'WMLS0218', 'WMLS0219'];
/** Codes shown as hints: faded, not underlined. */
const HINT = ['WMLS0219'];

export function toVscode(doc: vscode.TextDocument, d: Diagnostic, source: string): vscode.Diagnostic {
    const range = new vscode.Range(doc.positionAt(d.start), doc.positionAt(Math.max(d.start, d.end)));
    const notes: string[] = [];
    if (d.help) { notes.push(d.help); }
    if (d.spec) { notes.push(d.spec + (d.scr ? ` (${d.scr})` : '')); }
    const severity = HINT.indexOf(d.code) >= 0 ? vscode.DiagnosticSeverity.Hint : SEVERITY[d.severity];
    const out = new vscode.Diagnostic(range, d.message + (notes.length ? '\n' + notes.join('\n') : ''), severity);
    out.source = source;
    out.code = { value: d.code, target: vscode.Uri.parse(`${DOCS}#${d.code.toLowerCase()}`) };
    if (d.related && d.related.length) {
        out.relatedInformation = d.related.map((r) => new vscode.DiagnosticRelatedInformation(
            new vscode.Location(doc.uri, new vscode.Range(doc.positionAt(r.start), doc.positionAt(r.end))), r.message));
    }
    const tags: vscode.DiagnosticTag[] = [];
    if (DEPRECATED.indexOf(d.code) >= 0) { tags.push(vscode.DiagnosticTag.Deprecated); }
    if (UNNECESSARY.indexOf(d.code) >= 0) { tags.push(vscode.DiagnosticTag.Unnecessary); }
    if (tags.length) { out.tags = tags; }
    return out;
}

/**
 * Validate every open document of `language` on open, edit (debounced per
 * document), save, and a change of the device profile; clear on close.
 */
export function watchDocuments(
    context: vscode.ExtensionContext,
    language: string,
    name: string,
    check: (doc: vscode.TextDocument) => vscode.Diagnostic[],
    delayMs = 400,
): vscode.DiagnosticCollection {
    const collection = vscode.languages.createDiagnosticCollection(name);
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const run = (doc: vscode.TextDocument): void => {
        if (doc.languageId !== language) { return; }
        timers.delete(doc.uri.toString());
        collection.set(doc.uri, check(doc));
    };
    const later = (doc: vscode.TextDocument): void => {
        if (doc.languageId !== language) { return; }
        const key = doc.uri.toString();
        const t = timers.get(key);
        if (t) { clearTimeout(t); }
        timers.set(key, setTimeout(() => run(doc), delayMs));
    };
    for (const doc of vscode.workspace.textDocuments) { run(doc); }
    context.subscriptions.push(
        collection,
        vscode.workspace.onDidOpenTextDocument(run),
        vscode.workspace.onDidChangeTextDocument((e) => later(e.document)),
        vscode.workspace.onDidSaveTextDocument(run),
        // MEM warnings are measured against the device profile: all again when it changes
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('wap.deviceProfile')) { for (const doc of vscode.workspace.textDocuments) { run(doc); } }
        }),
        vscode.workspace.onDidCloseTextDocument((doc) => {
            const key = doc.uri.toString();
            const t = timers.get(key);
            if (t) { clearTimeout(t); timers.delete(key); }
            collection.delete(doc.uri);
        }),
        { dispose: () => { timers.forEach((t) => clearTimeout(t)); timers.clear(); } },
    );
    return collection;
}

/** One output channel per name for the session (each run used to make another). */
const channels = new Map<string, vscode.OutputChannel>();

export function outputChannel(name: string): vscode.OutputChannel {
    let ch = channels.get(name);
    if (!ch) {
        ch = vscode.window.createOutputChannel(name);
        channels.set(name, ch);
    }
    return ch;
}
