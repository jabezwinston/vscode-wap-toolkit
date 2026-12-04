/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 10.5.12.1 Instruction: DEBUG
 *
 * The WMLScript debugger: breakpoints, stepping and inspection over the
 * one VM, wherever the VM runs. A debug adapter drives it with commands
 * and hears its events, in the same process (a launch from VS Code) or
 * over postMessage (a page runtime: the preview, the WAP Browser):
 *
 *   adapter ──command()──▶ VmDebugger ──step()──▶ Vm
 *           ◀──events─────
 *
 * Before each instruction it checks the breakpoints and the step it is
 * taking, and stops by returning from its loop; every few thousand
 * instructions it yields, so Pause works and a long loop does not freeze
 * the page. A unit called from another (an external function) runs as a
 * nested run: its frames sit above its caller's, and stepping goes into
 * it and out again.
 *
 * Scripts are known by a key, their URL: a file: URL for a unit on disk.
 */

import { DebugInfo, LineEntry } from './codegen';
import { lineToPc, pcToLine, StepMode, stepStops } from './debug';
import { describeValue, typeName, Value } from './values';
import { RunResult, Vm } from './vm';

export interface DebugScript {
    /** The script's key: its URL. */
    key: string;
    source?: string;
    debug?: DebugInfo;
    /** `source` is the unit's disassembly (it came compiled), `debug` its line map. */
    disassembly?: boolean;
}

export interface BreakpointStatus { id: number; line: number; verified: boolean; }

export interface DebugFrame { id: number; name: string; key: string; line: number; }

export interface DebugVariable { name: string; value: string; type: string; }

export interface DebuggerEvents {
    stopped(reason: string, key: string, line: number): void;
    /** A script began: an adapter can show its source; its breakpoints are verified now. */
    scriptStarted(key: string, source: string | undefined, breakpoints: BreakpointStatus[], disassembly: boolean): void;
    /** The outermost run ended (byUser: terminated). */
    ended(result: RunResult, byUser: boolean): void;
    output(text: string, category: string): void;
}

interface Run {
    vm: Vm;
    script: DebugScript;
    maps: LineEntry[][];
    bound: { [loc: string]: true };
    answer(vm: Vm): Promise<void>;
    resolve(r: RunResult): void;
    /** It waits for an answer that is being got (a dialog, a nested run). */
    answering: boolean;
}

const SLICE = 20000;
/** The scope references: the locals of frame i, the operand stack, WML variables. */
export const LOCALS_REF = 1000;
export const STACK_REF = 1;
export const WML_REF = 2;

export class VmDebugger {
    private readonly breakpoints: { [key: string]: Array<{ id: number; line: number }> } = {};
    private readonly maps: { [key: string]: LineEntry[][] } = {};
    private runs: Run[] = [];
    private bpSeq = 1;
    private mode: StepMode = 'run';
    private resuming = false;
    private pauseAsked = false;
    private paused = false;
    private pausedLine = 0;
    private pausedDepth = 0;
    /** Stop at the first instruction of the next run. */
    stopOnEntry = false;
    /** The browser's variables, for the WML Variables scope; absent outside a browser. */
    wmlVars?: () => { [name: string]: string };

    constructor(private readonly events: DebuggerEvents, private readonly defer: (fn: () => void) => void) {}

    // ── commands ───────────────────────────────────────────────────────

    /** One command of the adapter, by name; the result is plain data (it may cross postMessage). */
    command(cmd: string, args: { [k: string]: unknown }): unknown {
        switch (cmd) {
        case 'setBreakpoints': return this.setBreakpoints(String(args.key), (args.lines as number[]) || []);
        case 'continue': this.resume('run'); return true;
        case 'next': this.resume('over'); return true;
        case 'stepIn': this.resume('in'); return true;
        case 'stepOut': this.resume('out'); return true;
        case 'pause': this.pauseAsked = true; return true;
        case 'terminate': this.terminate(); return true;
        case 'stackTrace': return this.stackTrace();
        case 'variables': return this.variables(Number(args.ref));
        case 'evaluate': return this.evaluate(String(args.expression || ''), args.frameId as number | undefined);
        case 'stopOnEntry': this.stopOnEntry = !!args.value; return true;
        case 'running': return this.runs.length > 0;
        default: return null;
        }
    }

    setBreakpoints(key: string, lines: number[]): BreakpointStatus[] {
        const stored = lines.map((line) => ({ id: this.bpSeq++, line }));
        if (stored.length) { this.breakpoints[key] = stored; } else { delete this.breakpoints[key]; }
        for (const r of this.runs) { if (r.script.key === key) { this.bind(r); } }
        return stored.map((b) => this.status(b, this.maps[key]));
    }

    /** A script's line maps, known before it runs (a launch compiles first): its breakpoints' statuses. */
    knowScript(key: string, debug: DebugInfo | undefined): BreakpointStatus[] {
        if (debug && debug.lineMaps.length) { this.maps[key] = debug.lineMaps; }
        return (this.breakpoints[key] || []).map((b) => this.status(b, this.maps[key]));
    }

    /** Forget every breakpoint (the adapter went away). */
    clearBreakpoints(): void {
        for (const k of Object.keys(this.breakpoints)) { delete this.breakpoints[k]; }
        for (const r of this.runs) { r.bound = {}; }
        this.mode = 'run';
    }

    private status(b: { id: number; line: number }, maps: LineEntry[][] | undefined): BreakpointStatus {
        const at = maps ? lineToPc(maps, b.line) : undefined;
        return { id: b.id, verified: !!at, line: at ? at.line : b.line };
    }

    private bind(r: Run): void {
        r.bound = {};
        for (const b of this.breakpoints[r.script.key] || []) {
            const at = lineToPc(r.maps, b.line);
            if (at) { r.bound[at.fn + ':' + at.pc] = true; }
        }
    }

    // ── running ────────────────────────────────────────────────────────

    /**
     * Run a started VM under the debugger to its end; `answer(vm)` settles
     * what it waits for (a nested run is another call of this, made while
     * this one waits).
     */
    run(vm: Vm, script: DebugScript, answer: (vm: Vm) => Promise<void>): Promise<RunResult> {
        return new Promise<RunResult>((resolve) => {
            const maps = script.debug ? script.debug.lineMaps : [];
            if (maps.length) { this.maps[script.key] = maps; }
            const r: Run = { vm, script, maps, bound: {}, answer, resolve, answering: false };
            this.bind(r);
            const outer = this.runs.length === 0;
            this.runs.push(r);
            const bps = (this.breakpoints[script.key] || []).map((b) => this.status(b, maps.length ? maps : undefined));
            this.events.scriptStarted(script.key, script.source, bps, !!script.disassembly);
            if (outer) {
                this.mode = 'run';
                this.resuming = false;
                this.paused = false;
                if (this.stopOnEntry) { this.stopOnEntry = false; this.stop('entry'); return; }
            }
            this.drive();
        });
    }

    private top(): Run | undefined { return this.runs[this.runs.length - 1]; }

    private depth(): number {
        let n = 0;
        for (const r of this.runs) { n += r.vm.callStack().length; }
        return n;
    }

    private drive(): void {
        const r = this.top();
        if (!r || this.paused || r.answering) { return; }
        for (let n = 0; ; n++) {
            if (r.vm.state === 'done') { this.finish(r); return; }
            if (r.vm.state === 'waiting') {
                r.answering = true;
                r.answer(r.vm).then(() => { r.answering = false; this.drive(); }, (e: unknown) => {
                    r.answering = false;
                    r.vm.fail(e && (e as Error).message ? (e as Error).message : String(e));
                    this.drive();
                });
                return;
            }
            const loc = r.vm.location();
            if (loc) {
                const line = pcToLine(r.maps, loc.fn, loc.pc);
                let reason = '';
                if (this.resuming) { this.resuming = false; }
                else if (r.bound[loc.fn + ':' + loc.pc]) { reason = 'breakpoint'; }
                else if (this.pauseAsked) { reason = 'pause'; }
                else if (r.maps.length && stepStops(this.mode, this.pausedLine, this.pausedDepth, line, this.depth())) { reason = 'step'; }
                if (reason) { this.pauseAsked = false; this.stop(reason); return; }
            }
            r.vm.step();
            if (r.vm.debugBreak) { this.pauseAsked = true; }
            if (n >= SLICE) { this.defer(() => this.drive()); return; }
        }
    }

    private stop(reason: string): void {
        const r = this.top()!;
        const loc = r.vm.location();
        this.pausedLine = loc ? pcToLine(r.maps, loc.fn, loc.pc) : 0;
        this.pausedDepth = this.depth();
        this.paused = true;
        this.events.stopped(reason, r.script.key, this.pausedLine);
    }

    private resume(mode: StepMode): void {
        if (!this.runs.length || !this.paused) { return; }
        this.mode = mode;
        this.resuming = true;
        this.paused = false;
        this.drive();
    }

    private finish(r: Run): void {
        this.runs.pop();
        const result = r.vm.result!;
        if (!this.runs.length) {
            this.paused = false;
            this.events.ended(result, false);
        }
        r.resolve(result);
    }

    /** End every run (the adapter disconnected or terminated). */
    terminate(): void {
        const runs = this.runs;
        this.runs = [];
        this.paused = false;
        for (let i = runs.length - 1; i >= 0; i--) {
            runs[i].vm.stop('terminated');
            if (i === 0) { this.events.ended(runs[i].vm.result!, true); }
            runs[i].resolve(runs[i].vm.result!);
        }
    }

    get isPaused(): boolean { return this.paused; }

    // ── inspecting ─────────────────────────────────────────────────────

    /** The frames, innermost first; ids number them across nested runs. */
    stackTrace(): DebugFrame[] {
        const out: DebugFrame[] = [];
        let id = 0;
        for (const r of this.runs) {
            const names = r.script.debug ? r.script.debug.funcNames : [];
            for (const f of r.vm.callStack()) {
                out.push({
                    id: id++,
                    name: names[f.fn] || r.vm.unit.functions[f.fn].name || `function_${f.fn}`,
                    key: r.script.key,
                    line: pcToLine(r.maps, f.fn, f.pc),
                });
            }
        }
        return out.reverse();
    }

    private frameAt(id: number): { run: Run; frame: { fn: number; vars: ReadonlyArray<Value> } } | null {
        let k = 0;
        for (const r of this.runs) {
            for (const f of r.vm.callStack()) {
                if (k++ === id) { return { run: r, frame: f }; }
            }
        }
        return null;
    }

    variables(ref: number): DebugVariable[] {
        if (ref === WML_REF) {
            const vars = this.wmlVars ? this.wmlVars() : {};
            return Object.keys(vars).sort().map((k) => ({ name: k, value: JSON.stringify(vars[k]), type: 'string' }));
        }
        const r = this.top();
        if (ref === STACK_REF) {
            return r ? r.vm.operandStack().map((v, i) => ({ name: `[${i}]`, value: describeValue(v), type: typeName(v) })) : [];
        }
        const at = this.frameAt(ref - LOCALS_REF);
        if (!at) { return []; }
        const names = at.run.script.debug ? at.run.script.debug.varNames[at.frame.fn] || [] : [];
        return at.frame.vars.map((v, i) => ({
            name: names[i] && names[i].indexOf('\u0000') < 0 ? names[i] : `var_${i}`,
            value: describeValue(v), type: typeName(v),
        }));
    }

    evaluate(expr: string, frameId?: number): DebugVariable | null {
        const name = trimName(expr);
        if (!name) { return null; }
        const frames = this.stackTrace();
        const id = typeof frameId === 'number' ? frameId : frames.length ? frames[0].id : -1;
        const at = this.frameAt(id);
        if (at) {
            const names = at.run.script.debug ? at.run.script.debug.varNames[at.frame.fn] || [] : [];
            const i = names.indexOf(name);
            if (i >= 0 && at.frame.vars[i]) {
                return { name, value: describeValue(at.frame.vars[i]), type: typeName(at.frame.vars[i]) };
            }
        }
        if (this.wmlVars && name.charAt(0) === '$') {
            const v = this.wmlVars()[name.substring(1)];
            if (v !== undefined) { return { name, value: JSON.stringify(v), type: 'string' }; }
        }
        return null;
    }
}

function trimName(s: string): string {
    let a = 0;
    let b = s.length;
    while (a < b && s.charCodeAt(a) <= 0x20) { a++; }
    while (b > a && s.charCodeAt(b - 1) <= 0x20) { b--; }
    return s.substring(a, b);
}
