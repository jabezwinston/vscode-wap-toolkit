/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 27-Mar-2026
 *
 * The WBXML viewer: a .wmlc / .wbxml file decoded to WML, highlighted, with
 * what the decoder and the WML validator find listed above it. It follows
 * the file: a rebuilt .wmlc shows at once.
 */

import { decodeWbxml } from '../core/wbxml/decode';
import { layoutDeck } from '../core/wml/layout';
import { validateDeck } from '../core/wml/validate';
import { Diagnostic, LineIndex, sortDiagnostics } from '../core/util/diag';
import { escapeHtml } from '../core/util/text';
import { parseXml } from '../core/xml/parse';
import { XmlElement, XmlNode } from '../core/xml/dom';
import { scanVars } from '../core/wml/vars';
import { FileViewer, viewerHtml } from './viewer';

/** The WBXML viewer (wml.wbxmlViewer). */
export const WBXML_VIEW_TYPE = 'wml.wbxmlViewer';

export function wbxmlViewer(): FileViewer {
    return new FileViewer((bytes, name) => renderWbxml(bytes, name));
}

const CSS = `
  .decl { color: var(--vscode-editorLineNumber-foreground, #858585); }
  .tag { color: var(--vscode-symbolIcon-keywordForeground, #569cd6); }
  .attr { color: var(--vscode-debugTokenExpression-string, #9cdcfe); }
  .value { color: var(--vscode-debugTokenExpression-number, #ce9178); }
  .entity { color: var(--vscode-debugTokenExpression-number, #b5cea8); }
  .var { color: var(--vscode-symbolIcon-variableForeground, #dcdcaa); }
  .comment { color: var(--vscode-editorLineNumber-foreground, #6a9955); }`;

/** The viewer page for WBXML bytes. */
export function renderWbxml(bytes: Uint8Array, fileName: string): string {
    const d = decodeWbxml(bytes);
    const text = d.doc.root ? layoutDeck(d.doc) : '';
    const v = text ? validateDeck(text, { advice: false }) : null;
    const problems: string[] = [];
    for (const p of sortDiagnostics(d.diagnostics)) {
        problems.push(`<li class="${p.severity}">byte 0x${p.start.toString(16)}: ${p.severity}[${p.code}]: ${escapeHtml(p.message)}</li>`);
    }
    if (v) {
        const idx = new LineIndex(text);
        for (const p of v.diagnostics) {
            const at = idx.lineCol(p.start);
            problems.push(`<li class="${p.severity}">line ${at.line + 1}: ${p.severity}[${p.code}]: ${escapeHtml(p.message)}</li>`);
        }
    }
    const errors = d.errorCount + (v ? v.errorCount : 0);
    return viewerHtml({
        fileName,
        facts: [
            `WBXML ${(d.version >> 4) + 1}.${d.version & 0x0F}`, d.charset.toUpperCase(),
            `${bytes.length} bytes → ${text.length} characters of WML`,
            errors ? `${errors} error${errors === 1 ? '' : 's'}` : 'no errors',
        ],
        body: (problems.length ? `<ul class="viewer-problems">${problems.join('')}</ul>` : '') +
            `<pre class="viewer-code">${highlight(text)}</pre>`,
        css: CSS,
    });
}

/** WML text as highlighted HTML, by its parse (no patterns). */
export function highlight(text: string): string {
    const r = parseXml(text);
    let out = '';
    let at = 0;
    const plain = (to: number): void => { if (to > at) { out += escapeHtml(text.substring(at, to)); at = to; } };
    const span = (cls: string, from: number, to: number): void => {
        plain(from);
        out += `<span class="${cls}">${escapeHtml(text.substring(from, to))}</span>`;
        at = to;
    };
    const withVars = (from: number, to: number, cls: string): void => {
        plain(from);
        const raw = text.substring(from, to);
        let k = 0;
        for (const seg of scanVars(raw, true).segments) {
            if (seg.kind !== 'var') { continue; }
            if (seg.start > k) { out += cls ? `<span class="${cls}">${escapeHtml(raw.substring(k, seg.start))}</span>` : escapeHtml(raw.substring(k, seg.start)); }
            out += `<span class="var">${escapeHtml(raw.substring(seg.start, seg.end))}</span>`;
            k = seg.end;
        }
        if (k < raw.length) { out += cls ? `<span class="${cls}">${escapeHtml(raw.substring(k))}</span>` : escapeHtml(raw.substring(k)); }
        at = to;
    };
    const node = (n: XmlNode): void => {
        if (n.kind === 'comment') { span('comment', n.start, n.end); return; }
        if (n.kind === 'pi') { span('decl', n.start, n.end); return; }
        if (n.kind === 'text') { withVars(n.start, n.end, ''); return; }
        element(n);
    };
    const element = (el: XmlElement): void => {
        span('tag', el.start, el.nameEnd);
        for (const a of el.attrs) {
            span('attr', a.start, a.nameEnd);
            withVars(a.valueStart - 1, a.valueEnd + 1, 'value');
        }
        span('tag', at, el.startTagEnd);
        for (const c of el.children) { node(c); }
        if (el.endTagStart >= 0) { span('tag', el.endTagStart, el.end); }
    };
    if (r.doc.decl) { span('decl', r.doc.decl.start, r.doc.decl.end); }
    if (r.doc.doctype) { span('decl', r.doc.doctype.start, r.doc.doctype.end); }
    for (const n of r.doc.prolog) { node(n); }
    if (r.doc.root) { element(r.doc.root); }
    for (const n of r.doc.epilog) { node(n); }
    plain(text.length);
    return out;
}

export type { Diagnostic };
