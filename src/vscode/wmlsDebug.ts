/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 10.5.12.1 Instruction: DEBUG
 *
 * The WMLScript debug adapter: the Debug Adapter Protocol in front of the
 * one debugger (core/wmls/debugger), wherever its VM runs.
 *
 *   VS Code ──DAP──▶ WmlsDebugSession ──link──▶ VmDebugger ──▶ Vm
 *
 * `launch` runs a function of a .wmls (compiled here, with line maps) or a
 * .wmlsc (no source: it runs, but breakpoints cannot bind) in this
 * process; the link is a direct call. `attach` debugs the scripts a page
 * runtime runs (the WML preview), its link postMessage. Scripts are known
 * by URL; a file: URL is shown as its file.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { compileUnit } from '../core/wmls/compile';
import { DebugInfo } from '../core/wmls/codegen';
import { BreakpointStatus, DebugFrame, DebugVariable, LOCALS_REF, STACK_REF, VmDebugger, WML_REF } from '../core/wmls/debugger';
import { DialogRequest, PENDING, VmHost } from '../core/wmls/lib';
import { readUnit, Unit } from '../core/wmls/unit';
import { describeValue, mkBool, mkFloat, mkInt, mkInvalid, mkString, Value } from '../core/wmls/values';
import { RunResult, Vm } from '../core/wmls/vm';
import { formatReport } from '../core/util/diag';
import { resolveUrl, splitFragment } from '../core/util/url';
import { debugKey, debugSources, showDebugSource } from './debugSources';

const DEFAULT_MAX_STEPS = 10000000;
const MAX_EXTERNAL_DEPTH = 8;

/** Wrap a launch.json argument as a WMLScript value. */
export function toValue(a: unknown): Value {
    if (typeof a === 'number') { return a === Math.floor(a) && a >= -2147483648 && a <= 2147483647 ? mkInt(a) : mkFloat(a); }
    if (typeof a === 'string') { return mkString(a); }
    if (typeof a === 'boolean') { return mkBool(a); }
    return mkInvalid();
}

type LinkEvents = (event: string, body: { [k: string]: unknown }) => void;

/** The debugger at the other end: a command answers now or later; events come as they happen. */
export interface DebugLink {
    call(cmd: string, args?: { [k: string]: unknown }): unknown;
    onEvent(fn: LinkEvents): void;
}

export interface DapSource { path?: string; name?: string; }
export interface DapRequest { type: string; seq: number; command: string; arguments?: { [k: string]: unknown }; }
export interface DapResponse {
    type: 'response'; request_seq: number; seq: number; command: string; success: boolean; body?: object; message?: string;
}

/** Act on a value that may be a promise: at once when it is not (a launch answers synchronously). */
function when<T>(v: unknown, fn: (x: T) => void): void {
    if (v && typeof (v as Promise<T>).then === 'function') { (v as Promise<T>).then(fn); } else { fn(v as T); }
}

/** A file: URL as its path; any other URL as it is. */
export function keyToPath(key: string): string {
    if (key.substring(0, 5) !== 'file:') { return key; }
    try { return fileURLToPath(splitFragment(key).base); } catch { return key; }
}

/** A path as a file: URL (the key a unit on disk is known by). */
export function fileUrl(file: string): string {
    return pathToFileURL(path.resolve(file)).toString();
}

export abstract class WmlsDebugSession implements vscode.DebugAdapter {
    private readonly emitter = new vscode.EventEmitter<vscode.DebugProtocolMessage>();
    readonly onDidSendMessage: vscode.Event<vscode.DebugProtocolMessage> = this.emitter.event;
    private seq = 1;
    private disposed = false;
    protected link: DebugLink | null = null;
    /** Breakpoints set before the link exists, by key. */
    private early: { [key: string]: number[] } = {};

    protected abstract readonly threadName: string;
    /** Handle launch or attach; must send `response`. */
    protected abstract onStart(request: DapRequest, response: DapResponse): void;
    protected onConfigurationDone(): void { /* nothing */ }
    /** Disconnect or terminate. */
    protected abstract onEnd(terminate: boolean): void;
    /** The scopes a frame has besides Locals and the operand stack. */
    protected extraScopes(): Array<{ name: string; variablesReference: number; expensive: boolean }> { return []; }

    handleMessage(message: vscode.DebugProtocolMessage): void {
        const m = message as unknown as DapRequest;
        if (m.type === 'request') { this.request(m); }
    }

    /** Connect to the debugger; breakpoints set meanwhile go to it now. */
    protected connect(link: DebugLink): void {
        this.link = link;
        link.onEvent((event, body) => this.linkEvent(event, body));
        for (const key of Object.keys(this.early)) { link.call('setBreakpoints', { key, lines: this.early[key] }); }
        this.early = {};
    }

    private request(req: DapRequest): void {
        const res: DapResponse = { type: 'response', request_seq: req.seq, seq: this.seq++, command: req.command, success: true };
        const args = req.arguments || {};
        const link = this.link;
        switch (req.command) {
        case 'initialize':
            res.body = { supportsConfigurationDoneRequest: true, supportsEvaluateForHovers: true, supportsTerminateRequest: true };
            this.send(res);
            this.event('initialized');
            return;
        case 'launch': case 'attach': this.onStart(req, res); return;
        case 'setBreakpoints': {
            const key = this.keyOf(args.source as DapSource);
            const lines = ((args.breakpoints as Array<{ line: number }>) || []).map((b) => b.line);
            if (!link) {
                if (lines.length) { this.early[key] = lines; } else { delete this.early[key]; }
                res.body = { breakpoints: lines.map((line, i) => ({ id: 1000000 + i, verified: false, line })) };
                this.send(res);
                return;
            }
            when<BreakpointStatus[]>(link.call('setBreakpoints', { key, lines }), (st) => {
                res.body = { breakpoints: st || [] };
                this.send(res);
            });
            return;
        }
        case 'setExceptionBreakpoints': res.body = { breakpoints: [] }; this.send(res); return;
        case 'configurationDone': this.send(res); this.onConfigurationDone(); return;
        case 'threads': res.body = { threads: [{ id: 1, name: this.threadName }] }; this.send(res); return;
        case 'stackTrace':
            if (!link) { res.body = { stackFrames: [], totalFrames: 0 }; this.send(res); return; }
            when<DebugFrame[]>(link.call('stackTrace'), (frames) => {
                const list = (frames || []).map((f) => ({ id: f.id, name: f.name, source: this.sourceOf(f.key), line: f.line, column: 1 }));
                res.body = { stackFrames: list, totalFrames: list.length };
                this.send(res);
            });
            return;
        case 'scopes':
            res.body = {
                scopes: [
                    { name: 'Locals', variablesReference: LOCALS_REF + (args.frameId as number), expensive: false },
                    { name: 'Operand Stack', variablesReference: STACK_REF, expensive: false },
                ].concat(this.extraScopes()),
            };
            this.send(res);
            return;
        case 'variables':
            if (!link) { res.body = { variables: [] }; this.send(res); return; }
            when<DebugVariable[]>(link.call('variables', { ref: args.variablesReference }), (vars) => {
                res.body = { variables: (vars || []).map((v) => ({ name: v.name, value: v.value, type: v.type, variablesReference: 0 })) };
                this.send(res);
            });
            return;
        case 'evaluate':
            if (!link) { res.success = false; res.message = 'not available'; this.send(res); return; }
            when<DebugVariable | null>(link.call('evaluate', { expression: args.expression, frameId: args.frameId }), (v) => {
                if (v) { res.body = { result: v.value, type: v.type, variablesReference: 0 }; } else { res.success = false; res.message = 'not available'; }
                this.send(res);
            });
            return;
        case 'continue': res.body = { allThreadsContinued: true }; this.send(res); this.forward('continue'); return;
        case 'next': this.send(res); this.forward('next'); return;
        case 'stepIn': this.send(res); this.forward('stepIn'); return;
        case 'stepOut': this.send(res); this.forward('stepOut'); return;
        case 'pause': this.send(res); this.forward('pause'); return;
        case 'disconnect': case 'terminate':
            this.onEnd(req.command === 'terminate' || args.terminateDebuggee === true);
            this.send(res);
            if (req.command === 'terminate') { this.event('terminated'); }
            return;
        default: this.send(res);
        }
    }

    private forward(cmd: string): void { if (this.link) { this.link.call(cmd); } }

    private linkEvent(event: string, body: { [k: string]: unknown }): void {
        switch (event) {
        case 'stopped':
            void this.beforeStop(String(body.key), Number(body.line)).then(() => {
                this.event('stopped', { reason: body.reason, threadId: 1, allThreadsStopped: true });
            });
            return;
        case 'scriptStarted':
            for (const b of (body.breakpoints as BreakpointStatus[]) || []) { this.event('breakpoint', { reason: 'changed', breakpoint: b }); }
            this.onScript(String(body.key), body.source as string | undefined, !!body.disassembly);
            return;
        case 'output': this.output(String(body.text), String(body.category || 'stdout')); return;
        case 'ended': this.onEnded(body); return;
        }
    }

    /** A script began running (attach: its source can be shown). */
    protected onScript(_key: string, _source: string | undefined, _disassembly: boolean): void { /* nothing */ }
    /** The outermost run ended. */
    protected onEnded(body: { [k: string]: unknown }): void {
        if (body.error) { this.output(`Error: ${body.error}\n`, 'stderr'); }
    }
    /** Before a "stopped" event: e.g. reveal the source. */
    protected beforeStop(_key: string, _line: number): Promise<void> { return Promise.resolve(); }

    /** A DAP source's key: a file's URL. */
    protected keyOf(source: DapSource | undefined): string {
        if (source && source.path) { return source.path.indexOf('://') > 0 ? source.path : fileUrl(source.path); }
        return String((source && source.name) || '');
    }

    protected sourceOf(key: string): { name: string; path: string } {
        const p = keyToPath(key);
        return { name: path.basename(p), path: p };
    }

    protected send(m: object): void { this.emitter.fire(m as vscode.DebugProtocolMessage); }
    protected event(event: string, body?: object): void { this.send({ type: 'event', seq: this.seq++, event, body }); }
    protected output(text: string, category = 'stdout'): void { this.event('output', { category, output: text }); }

    dispose(): void {
        if (this.disposed) { return; }
        this.disposed = true;
        this.onEnd(true);
        this.emitter.dispose();
    }
}

/** A unit read from a file: compiled with its line maps, or bytecode as it is. */
export function loadUnit(file: string): { unit: Unit; debug?: DebugInfo; source?: string } {
    const data = fs.readFileSync(file);
    if (file.toLowerCase().endsWith('.wmlsc')) {
        const r = readUnit(new Uint8Array(data));
        if (!r.unit) { throw new Error(`${path.basename(file)}: ${r.diagnostics[0] ? r.diagnostics[0].message : 'not a unit'}`); }
        return { unit: r.unit };
    }
    const source = data.toString('utf-8');
    const c = compileUnit(source);
    if (!c.unit || !c.debug) {
        throw new Error(`${path.basename(file)} does not compile:\n${formatReport(c.diagnostics.filter((d) => d.severity === 'error'), file, source)}`);
    }
    return { unit: c.unit, debug: c.debug, source };
}

/** launch: a function of a unit on disk, run here. */
export class WmlsLaunchSession extends WmlsDebugSession {
    protected readonly threadName = 'WMLScript main';
    private dbg: VmDebugger | null = null;
    private start: (() => void) | null = null;
    private configured = false;
    private maxSteps = DEFAULT_MAX_STEPS;

    protected onStart(request: DapRequest, response: DapResponse): void {
        const args = request.arguments || {};
        const listeners: LinkEvents[] = [];
        const emit: LinkEvents = (event, body) => { for (const l of listeners) { l(event, body); } };
        const dbg = new VmDebugger({
            stopped: (reason, key, line) => emit('stopped', { reason, key, line }),
            scriptStarted: (key, source, breakpoints, disassembly) => emit('scriptStarted', { key, source, breakpoints, disassembly }),
            ended: (result, byUser) => this.ended(result, byUser),
            output: (text, category) => emit('output', { text, category }),
        }, (fn) => { setTimeout(fn, 0); });
        dbg.stopOnEntry = !!args.stopOnEntry;
        this.dbg = dbg;
        this.maxSteps = Number(args.maxSteps) || DEFAULT_MAX_STEPS;
        this.connect({ call: (cmd, a) => dbg.command(cmd, a || {}), onEvent: (fn) => { listeners.push(fn); } });
        try {
            this.start = this.prepare(args, dbg);
        } catch (e) {
            response.success = false;
            response.message = e instanceof Error ? e.message : String(e);
            this.send(response);
            return;
        }
        this.send(response);
        this.maybeStart();
    }

    protected onConfigurationDone(): void {
        this.configured = true;
        this.maybeStart();
    }

    private maybeStart(): void {
        if (!this.start || !this.configured) { return; }
        const go = this.start;
        this.start = null;
        go();
    }

    private prepare(args: { [k: string]: unknown }, dbg: VmDebugger): () => void {
        if (!args.program) { throw new Error('No program to debug: set "program" in launch.json'); }
        const file = path.resolve(String(args.program));
        const loaded = loadUnit(file);
        const key = fileUrl(file);
        const name = String(args.function || 'main');
        const vm = new Vm(loaded.unit, this.host(), { maxSteps: this.maxSteps });
        const params = ((args.args as unknown[]) || []).map(toValue);
        if (vm.findFunction(name) < 0) {
            throw new Error(`"${name}" is not an extern function of ${path.basename(file)}` +
                (loaded.unit.names.length ? `: it has ${loaded.unit.names.map((n) => n.name).join(', ')}` : ''));
        }
        if (!vm.start(name, params)) {
            throw new Error(`${vm.result!.error}${vm.result!.errorKind === 'invalid-arguments' ? ': set "args" in launch.json' : ''}`);
        }
        // its breakpoints are verified now that it has compiled
        for (const b of dbg.knowScript(key, loaded.debug)) { this.event('breakpoint', { reason: 'changed', breakpoint: b }); }
        return () => { void dbg.run(vm, { key, source: loaded.source, debug: loaded.debug }, (m) => this.answer(m, key, 0)); };
    }

    private host(): VmHost {
        return {
            print: (t) => this.output(t.charAt(t.length - 1) === '\n' ? t : t + '\n', 'console'),
            dialog: () => PENDING,
            callUrl: () => PENDING,
            loadString: () => PENDING,
        };
    }

    /** What the VM waits for: a dialog (VS Code asks), an external function (run here, under the debugger), a load. */
    private async answer(vm: Vm, unitUrl: string, depth: number): Promise<void> {
        const w = vm.wait!;
        if (w.kind === 'dialog') { vm.resume(await askUser(w.request)); return; }
        if (w.kind === 'loadString') {
            try { vm.resume(fs.readFileSync(keyToPath(resolveUrl(unitUrl, w.url)), 'utf-8')); } catch { vm.resume(null); }
            return;
        }
        if (depth + 1 >= MAX_EXTERNAL_DEPTH) { vm.fail(`more than ${MAX_EXTERNAL_DEPTH} nested external calls`); return; }
        const target = splitFragment(resolveUrl(unitUrl, w.url)).base;
        if (target.substring(0, 5) !== 'file:') { vm.fail(`${target} is not a file: only units on disk can be called here`); return; }
        const loaded = loadUnit(keyToPath(target));
        const callee = new Vm(loaded.unit, this.host(), { maxSteps: this.maxSteps });
        if (!callee.start(w.functionName, w.args)) { vm.fail(`${w.url}#${w.functionName}: ${callee.result!.error}`); return; }
        const r = await this.dbg!.run(callee, { key: target, source: loaded.source, debug: loaded.debug }, (m) => this.answer(m, target, depth + 1));
        if (r.error) { vm.fail(`${w.url}#${w.functionName}: ${r.error}`); return; }
        if (r.exited) { vm.exit(r.value); return; }
        vm.resume(r.value);
    }

    private ended(r: RunResult, byUser: boolean): void {
        if (byUser) { return; }
        if (r.error) { this.output(`Error: ${r.error}\n`, 'stderr'); } else { this.output(`→ ${describeValue(r.value)}\n`); }
        this.event('exited', { exitCode: r.error ? 1 : 0 });
        this.event('terminated');
    }

    protected onEnd(): void {
        if (this.dbg) { this.dbg.terminate(); }
    }
}

/** WMLScript Libraries: 12 DIALOGS, as VS Code asks. */
export async function askUser(req: DialogRequest): Promise<string | boolean | null> {
    if (req.type === 'prompt') {
        const v = await vscode.window.showInputBox({ prompt: req.message, value: req.defaultInput || '', ignoreFocusOut: true });
        return v === undefined ? null : v;
    }
    if (req.type === 'confirm') {
        const ok = req.ok || 'OK', cancel = req.cancel || 'Cancel';
        const v = await vscode.window.showInformationMessage(req.message, { modal: true }, ok, cancel);
        return v === ok;
    }
    await vscode.window.showInformationMessage(req.message, { modal: true });
    return null;
}

/** A page runtime's debug channel: postMessage to its webview. */
export interface DebugChannel {
    post(msg: { type: string; [k: string]: unknown }): void;
    onMessage(fn: (msg: { type: string; [k: string]: unknown }) => void): vscode.Disposable;
}

/** The link to a page's debug agent (src/webview/debugAgent.ts). */
export function channelLink(channel: DebugChannel): DebugLink & vscode.Disposable {
    let seq = 0;
    const pending: { [id: number]: (v: unknown) => void } = {};
    const listeners: LinkEvents[] = [];
    const sub = channel.onMessage((msg) => {
        if (msg.type === 'dbgReply') {
            const p = pending[msg.id as number];
            if (p) { delete pending[msg.id as number]; p(msg.result); }
        } else if (msg.type === 'dbgEvent') {
            for (const l of listeners) { l(String(msg.event), (msg.body || {}) as { [k: string]: unknown }); }
        }
    });
    return {
        call: (cmd, args) => new Promise((resolve) => {
            const id = ++seq;
            pending[id] = resolve;
            channel.post({ type: 'dbg', id, cmd, args: args || {} });
        }),
        onEvent: (fn) => { listeners.push(fn); },
        dispose: () => sub.dispose(),
    };
}

/** attach: the scripts a page runtime runs (the WML preview), debugged where they run. */
export class WmlsAttachSession extends WmlsDebugSession {
    protected readonly threadName = 'WMLScript (page)';
    private channel: (DebugLink & vscode.Disposable) | null = null;
    /** Scripts shown as wml-debug: documents (fetched from a server, or as disassembly): key → its document. */
    private readonly remote = new Map<string, vscode.Uri>();

    /**
     * `what`: 'preview' (the WML preview) or 'browser' (the WAP Browser);
     * `find` gives its debug channel when it is open.
     */
    constructor(private readonly find: () => DebugChannel | undefined, private readonly sourceColumn?: vscode.ViewColumn,
        private readonly what: 'preview' | 'browser' = 'preview') { super(); }

    private get label(): string { return this.what === 'browser' ? 'the WAP Browser' : 'the WML preview'; }

    protected onStart(_request: DapRequest, response: DapResponse): void {
        const channel = this.find();
        if (!channel) {
            response.success = false;
            response.message = this.what === 'browser'
                ? 'Open the WAP Browser first (WAP: Open Browser), then attach'
                : 'Open the WML preview first (WML: Preview), then attach';
            this.send(response);
            return;
        }
        const link = channelLink(channel);
        this.channel = link;
        this.connect(link);
        void Promise.resolve(link.call('attach')).then(() => {
            this.send(response);
            this.output(`Attached to ${this.label}: its WMLScript stops at your breakpoints.\n`, 'console');
        });
    }

    protected extraScopes(): Array<{ name: string; variablesReference: number; expensive: boolean }> {
        return [{ name: 'WML Variables', variablesReference: WML_REF, expensive: false }];
    }

    /** A script that is no workspace file (a server's, or one served compiled) is shown read-only. */
    protected onScript(key: string, source: string | undefined, disassembly: boolean): void {
        if (source === undefined || (key.substring(0, 5) === 'file:' && !disassembly)) { return; }
        this.remote.set(key, debugSources.register(key, source, disassembly));
    }

    protected keyOf(source: DapSource | undefined): string {
        const k = source && source.path ? debugKey(source.path) : undefined;
        return k !== undefined ? k : super.keyOf(source);
    }

    protected sourceOf(key: string): { name: string; path: string } {
        const uri = this.remote.get(key);
        if (uri) { return { name: uri.path.substring(1), path: uri.toString() }; }
        return super.sourceOf(key);
    }

    protected async beforeStop(key: string): Promise<void> {
        const uri = this.remote.get(key);
        if (uri) { await showDebugSource(uri, this.sourceColumn, true); return; }
        const p = keyToPath(key);
        if (p === key) { return; }
        try {
            const doc = await vscode.workspace.openTextDocument(p);
            await vscode.window.showTextDocument(doc, { viewColumn: this.sourceColumn, preserveFocus: false, preview: false });
        } catch { /* the editor shows it from the stack frame */ }
    }

    protected onEnded(body: { [k: string]: unknown }): void {
        if (body.error) { this.output(`Error: ${body.error}\n`, 'stderr'); }
        if (body.output) { this.output(String(body.output), 'console'); }
    }

    protected onEnd(): void {
        if (this.channel) {
            this.channel.call('detach');
            this.channel.dispose();
            this.channel = null;
        }
    }
}
