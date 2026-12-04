/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript in the editor: diagnostics as the compiler reports them,
 * completion, hover and signature help from the library table, formatting,
 * and the Compile WMLScript, Run WMLScript and Disassemble WMLSC commands.
 * All of it on core/wmls.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { completions, hover, signatureHelp, Suggestion } from '../core/wmls/assist';
import { compileUnit, CompileResult } from '../core/wmls/compile';
import { measureUnit } from '../core/memory/unit';
import { checkUnit, formatRows, profileTitle, unitRows } from '../core/memory/report';
import { disassemble } from '../core/wmls/disasm';
import { formatWmls } from '../core/wmls/format';
import { lex } from '../core/wmls/lexer';
import { readUnit, Unit } from '../core/wmls/unit';
import { verifyUnit } from '../core/wmls/verify';
import { describeValue, mkBool, mkFloat, mkInt, mkInvalid, mkString, Value } from '../core/wmls/values';
import { RunResult, Vm } from '../core/wmls/vm';
import { PENDING } from '../core/wmls/lib';
import { Diagnostic, formatReport, Reporter } from '../core/util/diag';
import { resolveUrl, splitFragment } from '../core/util/url';
import { outputChannel, toVscode, watchDocuments } from './diagnostics';
import { sibling, target } from './files';
import { askUser, fileUrl, keyToPath, loadUnit } from './wmlsDebug';
import { WMLSC_VIEW_TYPE, wmlscViewer } from './wmlscViewer';
import { deviceProfile } from './memory';

const SELECTOR: vscode.DocumentSelector = [{ language: 'wmlscript', scheme: 'file' }, { language: 'wmlscript', scheme: 'untitled' }];

const KINDS: { [k in Suggestion['kind']]: vscode.CompletionItemKind } = {
    function: vscode.CompletionItemKind.Function,
    library: vscode.CompletionItemKind.Module,
    keyword: vscode.CompletionItemKind.Keyword,
    variable: vscode.CompletionItemKind.Variable,
    unit: vscode.CompletionItemKind.Reference,
    snippet: vscode.CompletionItemKind.Snippet,
};

export function activateWmls(context: vscode.ExtensionContext): void {
    // the unit compiled, and its bytecode measured against the device profile (MEM warnings)
    watchDocuments(context, 'wmlscript', 'wmlscript', (doc) => {
        const text = doc.getText();
        const c = compileUnit(text);
        return c.diagnostics.concat(unitMemory(c, text).warnings).map((d) => toVscode(doc, d, 'WMLScript'));
    });

    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider(SELECTOR, {
            provideCompletionItems(doc, pos) {
                return completions(doc.getText(), doc.offsetAt(pos)).map((s) => {
                    const item = new vscode.CompletionItem(s.label, KINDS[s.kind]);
                    if (s.detail) { item.detail = s.detail; }
                    if (s.doc) { item.documentation = new vscode.MarkdownString(s.doc); }
                    if (s.insert) { item.insertText = new vscode.SnippetString(s.insert); }
                    if (s.preferred) { item.sortText = '0' + s.label; }
                    return item;
                });
            },
        }, '.', '#'),
        vscode.languages.registerHoverProvider(SELECTOR, {
            provideHover(doc, pos) {
                const h = hover(doc.getText(), doc.offsetAt(pos));
                return h ? new vscode.Hover(new vscode.MarkdownString(h.markdown),
                    new vscode.Range(doc.positionAt(h.start), doc.positionAt(h.end))) : undefined;
            },
        }),
        vscode.languages.registerSignatureHelpProvider(SELECTOR, {
            provideSignatureHelp(doc, pos) {
                const s = signatureHelp(doc.getText(), doc.offsetAt(pos));
                if (!s) { return undefined; }
                const info = new vscode.SignatureInformation(s.label, s.doc ? new vscode.MarkdownString(s.doc) : undefined);
                info.parameters = s.params.map((p) => new vscode.ParameterInformation(p));
                const help = new vscode.SignatureHelp();
                help.signatures = [info];
                help.activeSignature = 0;
                help.activeParameter = Math.min(s.active, Math.max(0, s.params.length - 1));
                return help;
            },
        }, '(', ','),
        vscode.languages.registerDocumentFormattingEditProvider(SELECTOR, {
            provideDocumentFormattingEdits(doc, options) {
                const text = formatWmls(doc.getText(), { indent: indentOf(options) });
                if (text === undefined || text === doc.getText()) { return []; }
                return [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text)];
            },
        }),
        vscode.languages.registerDocumentRangeFormattingEditProvider(SELECTOR, {
            provideDocumentRangeFormattingEdits(doc, range, options) {
                const text = formatWmls(doc.getText(), { indent: indentOf(options) });
                if (text === undefined) { return []; }
                const lines = text.split('\n');
                const edits: vscode.TextEdit[] = [];
                for (let l = range.start.line; l <= range.end.line && l < doc.lineCount; l++) {
                    if (lines[l] !== undefined && lines[l] !== doc.lineAt(l).text) {
                        edits.push(vscode.TextEdit.replace(doc.lineAt(l).range, lines[l]));
                    }
                }
                return edits;
            },
        }),
        vscode.window.registerCustomEditorProvider(WMLSC_VIEW_TYPE, wmlscViewer(),
            { webviewOptions: { retainContextWhenHidden: false } }),
        vscode.commands.registerCommand('wml.compileWmls', compileWmls),
        vscode.commands.registerCommand('wml.runWmls', runWmls),
        vscode.commands.registerCommand('wml.disassembleWmlsc', disassembleWmlsc),
    );
}

function indentOf(options: vscode.FormattingOptions): string {
    return options.insertSpaces ? ' '.repeat(options.tabSize) : '\t';
}

/** A unit's source: the open editor's text (unsaved edits too), else the file as UTF-8. */
async function sourceText(uri: vscode.Uri): Promise<string> {
    const open = vscode.workspace.textDocuments.filter((d) => d.uri.toString() === uri.toString())[0];
    if (open) { return open.getText(); }
    const text = new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
    return text.charCodeAt(0) === 0xFEFF ? text.substring(1) : text;
}

/** Compile WMLScript: the unit to bytecode beside it; nothing written if it has errors. */
async function compileWmls(uri?: vscode.Uri): Promise<void> {
    const file = target(uri);
    if (!file) { vscode.window.showWarningMessage('Open or select a .wmls file to compile.'); return; }
    const out = sibling(file.fsPath, '.wmlsc', ['.wmls']);
    if (!out) { vscode.window.showWarningMessage(`${path.basename(file.fsPath)} is not a .wmls file.`); return; }
    const source = await sourceText(file);
    const r = compileUnit(source);
    const ch = outputChannel('WAP Toolkit');
    const name = path.basename(file.fsPath);
    const shown = r.diagnostics.filter((d) => d.severity !== 'info');
    if (!r.bytes) {
        ch.clear();
        ch.appendLine(formatReport(shown, name, source));
        ch.show(true);
        vscode.window.showErrorMessage(`${name}: not compiled, ${r.errorCount} error${r.errorCount === 1 ? '' : 's'} (see Problems and the WAP Toolkit output).`);
        return;
    }
    await vscode.workspace.fs.writeFile(vscode.Uri.file(out), r.bytes);
    const mem = unitMemory(r, source);
    const all = shown.concat(mem.warnings);
    const warnings = all.length;
    const s = r.sizes!;
    const sizes = `${r.bytes.length} bytes (constants ${s.constants}, pragmas ${s.pragmas}, functions ${s.functions})`;
    ch.clear();
    if (warnings) { ch.appendLine(formatReport(all, name, source)); ch.appendLine(''); }
    ch.appendLine(`${path.basename(out)}: ${sizes}`);
    ch.appendLine(mem.report);
    if (mem.warnings.length) { ch.show(true); }
    vscode.window.showInformationMessage(`${path.basename(out)}: ${sizes}` + (warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : '') +
        (mem.warnings.length ? ` (${mem.warnings.length} past ${mem.profile}: see the WAP Toolkit output)` : ''));
}

/** A compiled unit against the device profile: MEM warnings where its functions are declared, and the report. */
function unitMemory(c: CompileResult, source: string): { warnings: Diagnostic[]; report: string; profile: string } {
    const p = deviceProfile();
    if (!c.unit) { return { warnings: [], report: '', profile: p.id }; }
    const m = measureUnit(c.unit, c.bytes ? c.bytes.length : 0);
    const line = source.indexOf('\n');
    const place = (fn?: number) => (fn !== undefined && c.functionSpans && c.functionSpans[fn]
        ? c.functionSpans[fn] : { start: 0, end: line < 0 ? source.length : line });
    return { warnings: checkUnit(m, p, place), report: formatRows(unitRows(m, p), profileTitle(p, 'Bytecode')), profile: p.id };
}

/** The unit of a .wmls (compiled) or .wmlsc file, or why there is none. */
async function unitOf(file: vscode.Uri): Promise<{ unit?: Unit; problem?: string; names?: { funcNames: string[]; varNames: string[][] } }> {
    const name = path.basename(file.fsPath);
    if (file.fsPath.toLowerCase().endsWith('.wmlsc')) {
        const r = readUnit(await vscode.workspace.fs.readFile(file));
        if (!r.unit) { return { problem: `${name}: ${r.diagnostics[0] ? r.diagnostics[0].message : 'not a WMLScript unit'}` }; }
        return { unit: r.unit };
    }
    const source = await sourceText(file);
    const c = compileUnit(source);
    if (!c.unit) {
        const ch = outputChannel('WAP Toolkit');
        ch.clear();
        ch.appendLine(formatReport(c.diagnostics.filter((d) => d.severity === 'error'), name, source));
        ch.show(true);
        return { problem: `${name}: ${c.errorCount} error${c.errorCount === 1 ? '' : 's'} (see Problems and the WAP Toolkit output)` };
    }
    return { unit: c.unit, names: c.debug };
}

/**
 * Arguments typed as WMLScript literals: 12, -1.5, "text", 'text', true,
 * false, invalid; anything else is a string. Separated by commas.
 */
export function parseArguments(text: string): Value[] {
    const { tokens } = lex(text, new Reporter());
    const out: Value[] = [];
    let start = 0;
    const flush = (end: number) => {
        const part = text.substring(start, end).trim();
        const toks = tokens.filter((t) => t.kind !== 'eof' && t.start >= start && t.end <= end);
        let v: Value = mkString(part);
        const neg = toks.length === 2 && toks[0].kind === 'op' && toks[0].value === '-';
        const t = neg ? toks[1] : toks[0];
        if (toks.length === 1 || neg) {
            if (t.kind === 'int') { v = mkInt(neg ? -t.num : t.num); }
            else if (t.kind === 'float') { v = mkFloat(neg ? -t.num : t.num); }
            else if (!neg && t.kind === 'string') { v = mkString(t.value); }
            else if (!neg && t.kind === 'word' && (t.value === 'true' || t.value === 'false')) { v = mkBool(t.value === 'true'); }
            else if (!neg && t.kind === 'word' && t.value === 'invalid') { v = mkInvalid(); }
        }
        out.push(v);
    };
    if (!text.trim()) { return out; }
    for (const t of tokens) {
        if (t.kind === 'op' && t.value === ',') { flush(t.start); start = t.end; }
    }
    flush(text.length);
    return out;
}

/** Run WMLScript: an extern function, its arguments asked for; dialogs asked as VS Code asks. */
async function runWmls(uri?: vscode.Uri): Promise<void> {
    const file = target(uri);
    if (!file) { vscode.window.showWarningMessage('Open or select a .wmls or .wmlsc file to run.'); return; }
    const { unit, problem, names } = await unitOf(file);
    if (!unit) { vscode.window.showErrorMessage(problem || 'nothing to run'); return; }
    if (!unit.names.length) { vscode.window.showErrorMessage(`${path.basename(file.fsPath)} has no extern function to run.`); return; }
    const picked = unit.names.length === 1 ? unit.names[0].name : await vscode.window.showQuickPick(unit.names.map((n) => n.name),
        { placeHolder: 'The extern function to run' });
    if (!picked) { return; }
    const index = unit.names.filter((n) => n.name === picked)[0].index;
    const fn = unit.functions[index];
    let args: Value[] = [];
    if (fn.args > 0) {
        const params = names ? names.varNames[index].slice(0, fn.args).join(', ') : `${fn.args} argument${fn.args === 1 ? '' : 's'}`;
        const typed = await vscode.window.showInputBox({
            prompt: `Arguments of ${picked}(${params}), as WMLScript literals separated by commas: 12, 1.5, "text", true, invalid`,
            ignoreFocusOut: true,
            validateInput: (s) => {
                const n = parseArguments(s).length;
                return n === fn.args ? undefined : `${picked} takes ${fn.args} argument${fn.args === 1 ? '' : 's'}; this is ${n}`;
            },
        });
        if (typed === undefined) { return; }
        args = parseArguments(typed);
    }
    const ch = outputChannel('WAP Toolkit');
    ch.clear();
    ch.show(true);
    ch.appendLine(`${path.basename(file.fsPath)}: ${picked}(${args.map(describeValue).join(', ')})`);
    const print = (t: string): void => ch.append(t.charAt(t.length - 1) === '\n' ? t : t + '\n');
    const vm = new Vm(unit, { base: fileUrl(file.fsPath), print, dialog: () => PENDING, callUrl: () => PENDING, loadString: () => PENDING });
    if (!vm.start(index, args)) { ch.appendLine(`Error: ${vm.result!.error}`); return; }
    const r = await drive(vm, fileUrl(file.fsPath), print, 0);
    ch.appendLine(r.error ? `Error (${r.errorKind}): ${r.error}` : `→ ${describeValue(r.value)}`);
    const peak = r.peak ? `; at most ${r.peak.stack} operand${r.peak.stack === 1 ? '' : 's'}, ${r.peak.frames} nested call${r.peak.frames === 1 ? '' : 's'}, ` +
        `${r.peak.slots} variable slot${r.peak.slots === 1 ? '' : 's'}` : '';
    ch.appendLine(`(${r.steps} instruction${r.steps === 1 ? '' : 's'}${peak})`);
}

/**
 * Run a started VM to its end, answering what it waits for: a dialog (VS
 * Code asks), a unit on disk called as an external function (WMLScript:
 * 8.4, its URL relative to the caller's; Lang.exit there ends the whole
 * script), a loadString of a file.
 */
function drive(vm: Vm, base: string, print: (t: string) => void, depth: number): Promise<RunResult> {
    return new Promise<RunResult>((resolve) => {
        const loop = (): void => {
            if (vm.run() !== 'waiting') { resolve(vm.result!); return; }
            const w = vm.wait!;
            if (w.kind === 'dialog') { void askUser(w.request).then((a) => { vm.resume(a); loop(); }); return; }
            if (w.kind === 'loadString') {
                try { vm.resume(fs.readFileSync(keyToPath(resolveUrl(base, w.url)), 'utf-8')); } catch { vm.resume(null); }
                loop();
                return;
            }
            const target = splitFragment(resolveUrl(base, w.url)).base;
            if (depth + 1 >= 8 || target.substring(0, 5) !== 'file:') {
                vm.fail(depth + 1 >= 8 ? 'more than 8 nested external calls' : `${target} is not a file: only units on disk can be called here`);
                loop();
                return;
            }
            let callee: Vm;
            try {
                callee = new Vm(loadUnit(keyToPath(target)).unit, { base: target, print, dialog: () => PENDING, callUrl: () => PENDING, loadString: () => PENDING });
            } catch (e) {
                vm.fail(`${w.url}#${w.functionName}: ${e instanceof Error ? e.message : String(e)}`);
                loop();
                return;
            }
            if (!callee.start(w.functionName, w.args)) { vm.fail(`${w.url}#${w.functionName}: ${callee.result!.error}`); loop(); return; }
            void drive(callee, target, print, depth + 1).then((r) => {
                if (r.error) { vm.fail(`${w.url}#${w.functionName}: ${r.error}`); } else if (r.exited) { vm.exit(r.value); } else { vm.resume(r.value); }
                loop();
            });
        };
        loop();
    });
}

/** Disassemble WMLSC: the listing in an editor (a .wmls is compiled first, its names in the listing). */
async function disassembleWmlsc(uri?: vscode.Uri): Promise<void> {
    const file = target(uri);
    if (!file) { vscode.window.showWarningMessage('Select a .wmlsc or .wmls file to disassemble.'); return; }
    const { unit, problem, names } = await unitOf(file);
    if (!unit) { vscode.window.showErrorMessage(problem || 'nothing to disassemble'); return; }
    const problems = verifyUnit(unit).map((d) => `; ${d.severity}[${d.code}]: ${d.message}`);
    const text = (problems.length ? problems.join('\n') + '\n\n' : '') + disassemble(unit, names || {}).text;
    const doc = await vscode.workspace.openTextDocument({ content: text, language: 'wmlsc-disasm' });
    await vscode.window.showTextDocument(doc);
}
