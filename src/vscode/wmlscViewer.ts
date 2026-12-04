/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 27-Mar-2026
 *
 * The WMLSC viewer: a .wmlsc file disassembled and highlighted, with what
 * the verifier finds (WMLScript: 11) listed above it. It follows the file:
 * a recompiled unit shows at once.
 */

import { disassemble } from '../core/wmls/disasm';
import { readUnit } from '../core/wmls/unit';
import { verifyUnit } from '../core/wmls/verify';
import { Diagnostic } from '../core/util/diag';
import { escapeHtml } from '../core/util/text';
import { FileViewer, viewerHtml } from './viewer';

/** The WMLSC viewer (wml.wmlscDisassembly). */
export const WMLSC_VIEW_TYPE = 'wml.wmlscDisassembly';

export function wmlscViewer(): FileViewer {
    return new FileViewer((bytes, name) => renderWmlsc(bytes, name));
}

const CSS = `
  .comment { color: var(--vscode-editorLineNumber-foreground, #6a9955); }
  .heading { color: var(--vscode-editorLineNumber-foreground, #6a9955); font-weight: bold; }
  .address { color: var(--vscode-editorLineNumber-foreground, #858585); }
  .hexbytes { color: var(--vscode-debugTokenExpression-string, #9cdcfe); }
  .mnemonic { color: var(--vscode-symbolIcon-keywordForeground, #569cd6); font-weight: bold; }
  .operand { color: var(--vscode-debugTokenExpression-number, #b5cea8); }`;

/** One listing line, highlighted by its columns (as disasm writes them). */
function highlightLine(line: string): string {
    if (line.charAt(0) === ';') {
        return `<span class="${line.substring(0, 5) === '; ===' ? 'heading' : 'comment'}">${escapeHtml(line)}</span>`;
    }
    if (line.length < 27 || line.substring(0, 2) !== '  ') { return escapeHtml(line); }
    const rest = line.substring(26);
    const sp = rest.indexOf(' ');
    const mnemonic = sp < 0 ? rest : rest.substring(0, sp);
    let operands = sp < 0 ? '' : rest.substring(sp);
    let comment = '';
    const c = operands.indexOf('  ; ');
    if (c >= 0) { comment = operands.substring(c); operands = operands.substring(0, c); }
    return `<span class="address">${escapeHtml(line.substring(0, 8))}</span><span class="hexbytes">${escapeHtml(line.substring(8, 26))}</span>` +
        `<span class="mnemonic">${escapeHtml(mnemonic)}</span><span class="operand">${escapeHtml(operands)}</span>` +
        (comment ? `<span class="comment">${escapeHtml(comment)}</span>` : '');
}

/** The viewer page for bytecode. */
export function renderWmlsc(bytes: Uint8Array, fileName: string): string {
    const r = readUnit(bytes);
    const problems: Diagnostic[] = r.diagnostics.concat(r.unit ? verifyUnit(r.unit) : []);
    const list = problems.map((p) => `<li class="${p.severity}">byte 0x${p.start.toString(16)}: ${p.severity}[${p.code}]: ${escapeHtml(p.message)}</li>`);
    const errors = problems.filter((p) => p.severity === 'error').length;
    const facts = ['WMLScript bytecode', `${bytes.length} bytes`];
    if (r.unit) {
        const u = r.unit;
        facts.push(`version ${(u.version >> 4) + 1}.${u.version & 0x0F}`,
            `${u.functions.length} function${u.functions.length === 1 ? '' : 's'}`,
            `${u.constants.length} constant${u.constants.length === 1 ? '' : 's'}`);
    }
    if (errors) { facts.push(`${errors} error${errors === 1 ? '' : 's'}`); }
    const listing = r.unit ? disassemble(r.unit).text.split('\n').map(highlightLine).join('\n') : '';
    return viewerHtml({
        fileName,
        facts,
        body: (list.length ? `<ul class="viewer-problems">${list.join('')}</ul>` : '') +
            (listing ? `<pre class="viewer-code">${listing}</pre>` : ''),
        css: CSS,
    });
}
