/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WML in VS Code: diagnostics (core/wml/validate), completion and hover
 * (core/wml/assist), formatting (core/wml/layout), Compile WML and Convert
 * WBXML to WML (core/wbxml), and the WBXML viewer.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { measureDeck } from '../core/memory/deck';
import { checkDeck, deckRows, formatRows, profileTitle } from '../core/memory/report';
import { completionContext, hoverAt, suggestions, Suggestion } from '../core/wml/assist';
import { formatDeck, layoutDeck, layoutWmlElement } from '../core/wml/layout';
import { encodeDeck } from '../core/wbxml/encode';
import { decodeWbxml } from '../core/wbxml/decode';
import { decodeDeck } from '../core/util/charset';
import { formatReport } from '../core/util/diag';
import { parseXml } from '../core/xml/parse';
import { XmlElement } from '../core/xml/dom';
import { outputChannel, toVscode, watchDocuments } from './diagnostics';
import { sibling, target } from './files';
import { WBXML_VIEW_TYPE, wbxmlViewer } from './wbxmlViewer';
import { cardRows, deviceProfile, rowsMarkdown } from './memory';

const SELECTOR: vscode.DocumentSelector = [{ language: 'wml', scheme: 'file' }, { language: 'wml', scheme: 'untitled' }];

const KIND: { [k in Suggestion['kind']]: vscode.CompletionItemKind } = {
    element: vscode.CompletionItemKind.Property,
    attribute: vscode.CompletionItemKind.Field,
    value: vscode.CompletionItemKind.Value,
    variable: vscode.CompletionItemKind.Variable,
    conversion: vscode.CompletionItemKind.EnumMember,
};

export function activateWml(context: vscode.ExtensionContext): void {
    // the deck validated, and measured against the device profile (MEM warnings) on the way
    watchDocuments(context, 'wml', 'wml', (doc) => {
        const m = measureDeck(doc.getText(), { validate: {} });
        return m.diagnostics.concat(checkDeck(m, deviceProfile())).map((d) => toVscode(doc, d, 'WML'));
    });

    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(SELECTOR, {
            provideCompletionItems(doc, pos) {
                const text = doc.getText();
                const offset = doc.offsetAt(pos);
                const ctx = completionContext(text, offset);
                if (ctx.kind === 'none') { return []; }
                const range = new vscode.Range(doc.positionAt(ctx.start), pos);
                return suggestions(ctx, text).map((s, k) => {
                    const item = new vscode.CompletionItem(s.label, KIND[s.kind]);
                    item.detail = s.detail;
                    if (s.documentation) { item.documentation = new vscode.MarkdownString(s.documentation); }
                    if (s.snippet) { item.insertText = new vscode.SnippetString(s.snippet); }
                    item.range = range;
                    item.sortText = (s.preferred ? '0' : '1') + String(1000 + k);
                    if (s.preferred) { item.preselect = k === 0; }
                    return item;
                });
            },
        }, '<', ' ', '$', '(', ':', '"', '#'),

        vscode.languages.registerHoverProvider(SELECTOR, {
            provideHover(doc, pos) {
                const text = doc.getText();
                const offset = doc.offsetAt(pos);
                const h = hoverAt(text, offset);
                if (!h) { return undefined; }
                return new vscode.Hover(new vscode.MarkdownString(h.contents + memoryHover(text, offset)),
                    new vscode.Range(doc.positionAt(h.start), doc.positionAt(h.end)));
            },
        }),

        vscode.languages.registerDocumentFormattingEditProvider(SELECTOR, {
            provideDocumentFormattingEdits(doc, options) {
                const r = formatDeck(doc.getText(), layoutOptions(doc, options));
                if (r.text === undefined || r.text === doc.getText()) { return []; }
                return [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), r.text)];
            },
        }),

        vscode.languages.registerDocumentRangeFormattingEditProvider(SELECTOR, {
            provideDocumentRangeFormattingEdits(doc, range, options) {
                // the smallest element holding the range, laid out at its depth
                const text = doc.getText();
                const r = parseXml(text);
                if (r.diagnostics.some((d) => d.severity === 'error') || !r.doc.root) { return []; }
                const from = doc.offsetAt(range.start);
                const to = doc.offsetAt(range.end);
                let el: XmlElement = r.doc.root;
                let depth = 0;
                for (;;) {
                    const inner = el.children.filter((c) => c.kind === 'element' && c.start <= from && c.end >= to) as XmlElement[];
                    if (!inner.length) { break; }
                    el = inner[0];
                    depth++;
                }
                const laid = layoutWmlElement(el, depth, layoutOptions(doc, options));
                return [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(el.start), doc.positionAt(el.end)), laid)];
            },
        }),

        vscode.window.registerCustomEditorProvider(WBXML_VIEW_TYPE, wbxmlViewer(),
            { webviewOptions: { retainContextWhenHidden: false } }),

        vscode.commands.registerCommand('wml.convertToWbxml', compileWml),
        vscode.commands.registerCommand('wml.convertFromWbxml', convertFromWbxml),
    );
}

/** On the name of <wml> or <card>: what the deck or the card costs against the device profile. */
function memoryHover(text: string, offset: number): string {
    const root = parseXml(text).doc.root;
    if (!root) { return ''; }
    let el: XmlElement | undefined;
    if (offset >= root.start && offset <= root.nameEnd) { el = root; }
    for (const c of root.children) {
        if (c.kind === 'element' && c.name === 'card' && offset >= c.start && offset <= c.nameEnd) { el = c; }
    }
    if (!el) { return ''; }
    const p = deviceProfile();
    const m = measureDeck(text);
    const rows = el === root ? deckRows(m, p).slice(0, 5) : cardRows(m, el.start, p);
    if (!rows.length) { return ''; }
    return `\n\n---\n\n**Memory** against ${p.id} (${p.label})\n\n${rowsMarkdown(rows)}`;
}

function layoutOptions(doc: vscode.TextDocument, options: vscode.FormattingOptions): { indent: string; newline: string } {
    return {
        indent: options.insertSpaces ? ' '.repeat(options.tabSize) : '\t',
        newline: doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n',
    };
}

/** The source of a deck: the open editor's text (unsaved edits too), else the file in its charset. */
async function deckText(uri: vscode.Uri): Promise<string> {
    const open = vscode.workspace.textDocuments.filter((d) => d.uri.toString() === uri.toString())[0];
    if (open) { return open.getText(); }
    return decodeDeck(await vscode.workspace.fs.readFile(uri)).text;
}

/** Compile WML: the deck to WBXML beside it; nothing written if it has errors. */
async function compileWml(uri?: vscode.Uri): Promise<void> {
    const file = target(uri);
    if (!file) { vscode.window.showWarningMessage('Open or select a .wml file to compile.'); return; }
    const out = sibling(file.fsPath, '.wmlc', ['.wml']);
    if (!out) { vscode.window.showWarningMessage(`${path.basename(file.fsPath)} is not a .wml file.`); return; }
    const source = await deckText(file);
    const r = encodeDeck(source, { advice: false });
    const ch = outputChannel('WAP Toolkit');
    const name = path.basename(file.fsPath);
    if (!r.bytes) {
        ch.clear();
        ch.appendLine(formatReport(r.diagnostics, name, source));
        ch.show(true);
        vscode.window.showErrorMessage(`${name}: not compiled, ${r.errorCount} error${r.errorCount === 1 ? '' : 's'} (see Problems and the WAP Toolkit output).`);
        return;
    }
    await vscode.workspace.fs.writeFile(vscode.Uri.file(out), r.bytes);
    // what it costs a phone: the report, and MEM warnings for what is past the device profile
    const p = deviceProfile();
    const m = measureDeck(source);
    const mem = checkDeck(m, p);
    const shown = r.diagnostics.filter((d) => d.severity !== 'info').concat(mem);
    const warnings = shown.filter((d) => d.severity === 'warning').length;
    const sizes = r.sizes ? ` (header ${r.sizes.header}, string table ${r.sizes.stringTable}, body ${r.sizes.body})` : '';
    ch.clear();
    if (shown.length) { ch.appendLine(formatReport(shown, name, source)); ch.appendLine(''); }
    ch.appendLine(`${path.basename(out)}: ${r.bytes.length} bytes${sizes}`);
    ch.appendLine(formatRows(deckRows(m, p), profileTitle(p, name)));
    if (mem.length) { ch.show(true); }
    vscode.window.showInformationMessage(`${path.basename(out)}: ${r.bytes.length} bytes${sizes}` +
        (warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : '') +
        (mem.length ? ` (${mem.length} past ${p.id}: see the WAP Toolkit output)` : ''));
}

/** Convert WBXML to WML: the decoded deck beside the file, opened. */
async function convertFromWbxml(uri?: vscode.Uri): Promise<void> {
    const file = target(uri);
    if (!file) { vscode.window.showWarningMessage('Select a .wmlc or .wbxml file to convert.'); return; }
    const out = sibling(file.fsPath, '.wml', ['.wmlc', '.wbxml']);
    if (!out) { vscode.window.showWarningMessage(`${path.basename(file.fsPath)} is not a .wmlc or .wbxml file.`); return; }
    const d = decodeWbxml(await vscode.workspace.fs.readFile(file));
    if (!d.doc.root) {
        const first = d.diagnostics.filter((x) => x.severity === 'error')[0];
        vscode.window.showErrorMessage(`${path.basename(file.fsPath)}: ${first ? first.message : 'no WML in it'}`);
        return;
    }
    const text = layoutDeck(d.doc);
    await vscode.workspace.fs.writeFile(vscode.Uri.file(out), new TextEncoder().encode(text));
    const doc = await vscode.workspace.openTextDocument(out);
    await vscode.window.showTextDocument(doc);
    if (d.diagnostics.length) {
        const ch = outputChannel('WAP Toolkit');
        ch.clear();
        ch.appendLine(formatReport(d.diagnostics, path.basename(file.fsPath)));
        if (d.errorCount) {
            vscode.window.showWarningMessage(`${path.basename(file.fsPath)}: decoded with ${d.errorCount} error${d.errorCount === 1 ? '' : 's'} (see the WAP Toolkit output).`);
        }
    }
}
