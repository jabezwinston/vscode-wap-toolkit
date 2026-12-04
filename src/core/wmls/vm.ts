/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 8 WMLSCRIPT BYTECODE INTERPRETER
 *
 * The one WMLScript VM: every host runs scripts on it (the WAP Browser,
 * the preview, the debugger, the commands, the outside tools).
 *
 * It runs one instruction per step(), synchronously; run() steps until the
 * script ends or waits. A script waits when the host answers a dialog, an
 * external call or a load later (it returns PENDING): the VM keeps its
 * state, the host calls resume(answer) and run() again. Nothing awaits per
 * instruction, so a slow Promise (Android's, through setTimeout) costs
 * nothing between those points.
 *
 * Fatal errors (WMLScript: 12.3) end the run with an error and its kind;
 * the others (12.4) are invalid values the script carries on with.
 */

import { Diagnostic } from '../util/diag';
import { dialogRequest, dialogResult, DialogRequest, IMPLEMENTATIONS, LibContext, loadStringResult, PENDING, takesInvalid, VmHost } from './lib';
import { libArity } from './libtable';
import { OP, TYPE_FLOAT, TYPE_INTEGER, TYPE_INVALID, TYPE_STRING, CONST_EMPTY, CONST_EXT, CONST_FLOAT32, CONST_UTF8 } from './opcodes';
import { Unit, UnitFunction } from './unit';
import {
    mkBool, mkFloat, mkInt, mkInvalid, mkString, toBool, toNumberValue, toStringValue, trunc, Value,
} from './values';
import { verifyUnit } from './verify';

/** WMLScript: 12.3 Fatal Errors */
export type ErrorKind =
    | 'verification-failed'       // 12.3.1.1
    | 'fatal-library'             // 12.3.1.2
    | 'invalid-arguments'         // 12.3.1.3
    | 'external-not-found'        // 12.3.1.4 to 12.3.1.6: the external call failed
    | 'stack-underflow'           // 12.3.1.7
    | 'programmed-abort'          // 12.3.2.1
    | 'stack-overflow'            // 12.3.3.1
    | 'execution-limit'           // 12.3.4.2: stopped by the system
    | 'internal-error';

export interface RunResult {
    value: Value;
    error?: string;
    errorKind?: ErrorKind;
    /** What the script printed (Console, headless dialogs). */
    output: string[];
    steps: number;
    /** The most the run held at once: operands, nested calls, variable slots of the calls under way. */
    peak?: Peak;
    /** It ended by Lang.exit (WMLScript Libraries: 7.11), which ends a calling unit's run too. */
    exited?: boolean;
}

export interface Peak { stack: number; frames: number; slots: number; }

/** What a waiting VM waits for. */
export type Wait =
    | { kind: 'dialog'; request: DialogRequest }
    | { kind: 'external'; url: string; functionName: string; args: Value[] }
    | { kind: 'loadString'; url: string; contentType: string };

export interface VmOptions {
    /** Instructions before the run is stopped (default 1,000,000). */
    maxSteps?: number;
    /** Call depth before a stack overflow (default 256). */
    maxFrames?: number;
    /** Verify the unit first (default true; WMLS-C-107). */
    verify?: boolean;
}

export interface Frame {
    fn: number;
    pc: number;
    vars: Value[];
}

export type VmState = 'idle' | 'running' | 'waiting' | 'done';

interface Fatal { fatal: true; kind: ErrorKind; message: string; }

function fatal(kind: ErrorKind, message: string): Fatal { return { fatal: true, kind, message }; }
function isFatal(e: unknown): e is Fatal { return !!e && (e as Fatal).fatal === true; }

const CMP: { [op: number]: true } = { [OP.EQ]: true, [OP.NE]: true, [OP.LT]: true, [OP.LE]: true, [OP.GT]: true, [OP.GE]: true };
const INT_ONLY: { [op: number]: true } = {
    [OP.IDIV]: true, [OP.REM]: true, [OP.B_AND]: true, [OP.B_OR]: true, [OP.B_XOR]: true,
    [OP.B_LSHIFT]: true, [OP.B_RSSHIFT]: true, [OP.B_RSZSHIFT]: true,
};

export class Vm {
    readonly verifyErrors: Diagnostic[];
    state: VmState = 'idle';
    /** Set when the state is 'waiting'. */
    wait?: Wait;
    /** Set when the state is 'done'. */
    result?: RunResult;
    /** The last step ran a DEBUG instruction (WMLScript: 10.5.12.1): a debugger stops. */
    debugBreak = false;

    private frames: Frame[] = [];
    private stack: Value[] = [];
    private steps = 0;
    private slots = 0;
    private peak: Peak = { stack: 0, frames: 0, slots: 0 };
    private output: string[] = [];
    private readonly ctx: LibContext;
    private readonly maxSteps: number;
    private readonly maxFrames: number;

    constructor(readonly unit: Unit, readonly host: VmHost = {}, options: VmOptions = {}) {
        this.maxSteps = options.maxSteps || 1000000;
        this.maxFrames = options.maxFrames || 256;
        this.verifyErrors = options.verify === false ? [] : verifyUnit(unit).filter((d) => d.severity === 'error');
        this.ctx = {
            host,
            print: (t: string) => {
                this.output.push(t);
                if (host.print) { host.print(t); }
            },
        };
    }

    /** The index of the extern function `name`, or -1. */
    findFunction(name: string): number {
        for (const n of this.unit.names) { if (n.name === name) { return n.index; } }
        return -1;
    }

    /**
     * Set up a call of `fn` (an extern function's name, or an index) with
     * `args`. Returns false, with the result set, when it cannot start.
     */
    start(fn: string | number, args: Value[]): boolean {
        this.output = [];
        this.steps = 0;
        this.stack = [];
        this.frames = [];
        this.slots = 0;
        this.peak = { stack: 0, frames: 0, slots: 0 };
        this.wait = undefined;
        this.result = undefined;
        this.ctx.exit = undefined;
        if (this.verifyErrors.length) {
            return this.finishError('verification-failed', `Verification failed: ${this.verifyErrors[0].message}`);
        }
        const index = typeof fn === 'number' ? fn : this.findFunction(fn);
        const f = this.unit.functions[index];
        if (!f) {
            return this.finishError('external-not-found', typeof fn === 'number' ? `No function ${fn}` : `Function not found: ${fn}`);
        }
        // WMLScript: 12.3.1.3 Invalid Function Arguments: a call from outside passes exactly the parameters
        if (args.length !== f.args) {
            return this.finishError('invalid-arguments', `${f.name || 'function ' + index} takes ${f.args} argument(s), not ${args.length}`);
        }
        this.enter(this.frame(index, f, args));
        this.state = 'running';
        return true;
    }

    private frame(index: number, f: UnitFunction, args: Value[]): Frame {
        const vars: Value[] = args.slice();
        for (let i = 0; i < f.locals; i++) { vars.push(mkString('')); }
        return { fn: index, pc: 0, vars };
    }

    private enter(frame: Frame): void {
        this.frames.push(frame);
        this.slots += frame.vars.length;
        if (this.frames.length > this.peak.frames) { this.peak.frames = this.frames.length; }
        if (this.slots > this.peak.slots) { this.peak.slots = this.slots; }
    }

    private finishError(kind: ErrorKind, message: string): false {
        this.state = 'done';
        this.result = { value: mkInvalid(), error: message, errorKind: kind, output: this.output, steps: this.steps, peak: this.peak };
        return false;
    }

    private finish(value: Value): void {
        this.state = 'done';
        this.frames = [];
        this.result = { value, output: this.output, steps: this.steps, peak: this.peak };
    }

    /** Run until the script ends or waits. */
    run(): VmState {
        while (this.state === 'running') { this.step(); }
        return this.state;
    }

    /** Give a waiting VM its answer: a dialog's, a load's (string, status or null), an external call's (a Value). */
    resume(answer: unknown): void {
        const w = this.wait;
        if (this.state !== 'waiting' || !w) { return; }
        this.wait = undefined;
        this.state = 'running';
        if (w.kind === 'dialog') { this.push(dialogResult(w.request, answer)); }
        else if (w.kind === 'loadString') { this.push(loadStringResult(answer as string) as Value); }
        else { this.push(answer as Value); }
    }

    /** End a waiting external call with a failure: fatal (WMLScript: 12.3.1.4). */
    fail(message: string): void {
        if (this.state !== 'waiting') { return; }
        this.wait = undefined;
        this.finishError('external-not-found', message);
    }

    /**
     * WMLScript Libraries: 7.11 exit
     *
     * End a waiting run as Lang.exit does, with `value`: the external
     * function it waits for called exit, which ends the whole script.
     */
    exit(value: Value): void {
        if (this.state !== 'waiting') { return; }
        this.wait = undefined;
        this.finish(value);
        this.result!.exited = true;
    }

    /** Stop the run from outside (WMLScript: 12.3.4.1 User Initiated). */
    stop(message = 'stopped'): void {
        if (this.state === 'done') { return; }
        this.wait = undefined;
        this.finishError('execution-limit', message);
    }

    // ── introspection, for the debugger ────────────────────────────────────

    /** The call stack, outermost first. */
    callStack(): ReadonlyArray<Readonly<Frame>> { return this.frames; }
    operandStack(): ReadonlyArray<Value> { return this.stack; }
    location(): { fn: number; pc: number } | null {
        const f = this.frames[this.frames.length - 1];
        return f ? { fn: f.fn, pc: f.pc } : null;
    }
    get stepCount(): number { return this.steps; }

    // ── execution ──────────────────────────────────────────────────────────

    private push(v: Value): void {
        this.stack.push(v);
        if (this.stack.length > this.peak.stack) { this.peak.stack = this.stack.length; }
    }
    private pop(): Value {
        if (!this.stack.length) { throw fatal('stack-underflow', 'Stack underflow'); }
        return this.stack.pop()!;
    }

    /** Execute one instruction. */
    step(): void {
        if (this.state !== 'running') { return; }
        this.debugBreak = false;
        try {
            this.exec();
        } catch (e) {
            if (!isFatal(e)) {
                this.finishError('internal-error', String(e && (e as Error).message ? (e as Error).message : e));
                return;
            }
            this.finishError(e.kind, e.message);
            return;
        }
        const exit = this.ctx.exit;
        if (exit && (this.state as VmState) === 'running') {
            if (exit.abort) {
                const reason = toStringValue(exit.value);
                this.finishError('programmed-abort', `Programmed abort${reason ? ': ' + reason : ''}`);
            } else {
                this.finish(exit.value);
                this.result!.exited = true;
            }
        }
    }

    private exec(): void {
        if (++this.steps > this.maxSteps) { throw fatal('execution-limit', `Execution limit exceeded (${this.maxSteps} steps)`); }
        const fr = this.frames[this.frames.length - 1];
        const code = this.unit.functions[fr.fn].code;
        if (fr.pc >= code.length) { this.ret(mkString('')); return; }
        const at = fr.pc;
        const b = code[fr.pc++];
        if (b >= 0x80) {
            const v = b & 0x1F;
            switch (b & 0xE0) {
            case 0x80: fr.pc += v; return;                                 // JUMP_FW_S
            case 0xA0: fr.pc = at - v; return;                             // JUMP_BW_S
            case 0xC0: if (!toBool(this.pop())) { fr.pc += v; } return;     // TJUMP_FW_S
            default: this.push(fr.vars[v] || mkString('')); return;       // LOAD_VAR_S
            }
        }
        if (b >= 0x40) {
            if (b < 0x50) { fr.vars[b & 0x0F] = this.pop(); return; }         // STORE_VAR_S
            if (b < 0x60) { this.pushConst(b & 0x0F); return; }               // LOAD_CONST_S
            if (b < 0x68) { this.call(b & 0x07); return; }                    // CALL_S
            if (b < 0x70) { this.callLib(code[fr.pc++], b & 0x07); return; }  // CALL_LIB_S
            if (b < 0x78) { fr.vars[b & 0x07] = this.incr(fr.vars[b & 0x07], 1); return; }   // INCR_VAR_S
            throw fatal('verification-failed', `Reserved instruction 0x${b.toString(16)}`);
        }
        const u8 = () => code[fr.pc++];
        const u16 = () => { const v = (code[fr.pc] << 8) | code[fr.pc + 1]; fr.pc += 2; return v; };
        switch (b) {
        case OP.JUMP_FW: { const o = u8(); fr.pc += o; return; }
        case OP.JUMP_FW_W: { const o = u16(); fr.pc += o; return; }
        case OP.JUMP_BW: fr.pc = at - u8(); return;
        case OP.JUMP_BW_W: fr.pc = at - u16(); return;
        case OP.TJUMP_FW: { const o = u8(); if (!toBool(this.pop())) { fr.pc += o; } return; }
        case OP.TJUMP_FW_W: { const o = u16(); if (!toBool(this.pop())) { fr.pc += o; } return; }
        case OP.TJUMP_BW: { const o = u8(); if (!toBool(this.pop())) { fr.pc = at - o; } return; }
        case OP.TJUMP_BW_W: { const o = u16(); if (!toBool(this.pop())) { fr.pc = at - o; } return; }
        case OP.CALL: this.call(u8()); return;
        case OP.CALL_LIB: { const f = u8(); this.callLib(u8(), f); return; }
        case OP.CALL_LIB_W: { const f = u8(); this.callLib(u16(), f); return; }
        case OP.CALL_URL: { const u = u8(); const f = u8(); this.callUrl(u, f, u8()); return; }
        case OP.CALL_URL_W: { const u = u16(); const f = u16(); this.callUrl(u, f, u8()); return; }
        case OP.LOAD_VAR: this.push(fr.vars[u8()] || mkString('')); return;
        case OP.STORE_VAR: fr.vars[u8()] = this.pop(); return;
        case OP.INCR_VAR: { const i = u8(); fr.vars[i] = this.incr(fr.vars[i], 1); return; }
        case OP.DECR_VAR: { const i = u8(); fr.vars[i] = this.incr(fr.vars[i], -1); return; }
        case OP.LOAD_CONST: this.pushConst(u8()); return;
        case OP.LOAD_CONST_W: this.pushConst(u16()); return;
        case OP.CONST_0: this.push(mkInt(0)); return;
        case OP.CONST_1: this.push(mkInt(1)); return;
        case OP.CONST_M1: this.push(mkInt(-1)); return;
        case OP.CONST_ES: this.push(mkString('')); return;
        case OP.CONST_INVALID: this.push(mkInvalid()); return;
        case OP.CONST_TRUE: this.push(mkBool(true)); return;
        case OP.CONST_FALSE: this.push(mkBool(false)); return;
        case OP.INCR: this.push(this.incr(this.pop(), 1)); return;
        case OP.DECR: this.push(this.incr(this.pop(), -1)); return;
        case OP.ADD_ASG: { const i = u8(); const v = this.pop(); fr.vars[i] = this.binop(OP.ADD, fr.vars[i], v); return; }
        case OP.SUB_ASG: { const i = u8(); const v = this.pop(); fr.vars[i] = this.binop(OP.SUB, fr.vars[i], v); return; }
        case OP.UMINUS: {
            const n = toNumberValue(this.pop());
            this.push(n.type === TYPE_FLOAT ? this.float(-n.value) : n.type === TYPE_INTEGER ? mkInt(-n.value) : mkInvalid());
            return;
        }
        case OP.B_NOT: this.push(this.binop(OP.B_XOR, this.pop(), mkInt(-1))); return;
        case OP.NOT: { const t = toBool(this.pop()); this.push(t === null ? mkInvalid() : mkBool(!t)); return; }
        case OP.SCAND: {
            // false or invalid: the result, then false for the TJUMP to skip the right operand
            const t = toBool(this.pop());
            if (t === true) { this.push(mkBool(true)); }
            else { this.push(t === null ? mkInvalid() : mkBool(false)); this.push(mkBool(false)); }
            return;
        }
        case OP.SCOR: {
            const t = toBool(this.pop());
            if (t === false) { this.push(mkBool(true)); }
            else { this.push(t === null ? mkInvalid() : mkBool(true)); this.push(mkBool(false)); }
            return;
        }
        case OP.TOBOOL: { const t = toBool(this.pop()); this.push(t === null ? mkInvalid() : mkBool(t)); return; }
        case OP.POP: this.pop(); return;
        case OP.TYPEOF: this.push(mkInt(this.pop().type)); return;
        case OP.ISVALID: this.push(mkBool(this.pop().type !== TYPE_INVALID)); return;
        case OP.RETURN: this.ret(this.pop()); return;
        case OP.RETURN_ES: this.ret(mkString('')); return;
        case OP.DEBUG: this.debugBreak = true; return;
        }
        if (b >= OP.ADD && b <= OP.NE) {
            const y = this.pop(), x = this.pop();
            this.push(this.binop(b, x, y));
            return;
        }
        throw fatal('verification-failed', `Unknown instruction 0x${b.toString(16)}`);
    }

    private ret(v: Value): void {
        const done = this.frames.pop()!;
        this.slots -= done.vars.length;
        if (!this.frames.length) { this.finish(v); return; }
        this.push(v);
    }

    /** WMLScript: 10.5.4 Access To Constants: a float on an integer-only device is invalid (WMLScript: 13). */
    private pushConst(i: number): void {
        const c = this.unit.constants[i];
        if (!c) { this.push(mkInvalid()); return; }
        switch (c.type) {
        case CONST_FLOAT32: this.push(this.float(c.value as number)); return;
        case CONST_UTF8: case CONST_EXT: case CONST_EMPTY: this.push(mkString(String(c.value))); return;
        default: this.push(mkInt(c.value as number));
        }
    }

    private float(n: number): Value {
        return this.host.floatSupported === false ? mkInvalid() : mkFloat(n);
    }

    /** ++ and -- by rule 5: an integer (invalid on overflow) or a float. */
    private incr(v: Value | undefined, d: number): Value {
        const n = toNumberValue(v || mkString(''));
        return n.type === TYPE_FLOAT ? this.float(n.value + d) : n.type === TYPE_INTEGER ? mkInt(n.value + d) : mkInvalid();
    }

    /**
     * WMLScript:
     *  - 6.9 Operator Data Type Conversion Rules
     *  - 12.4.1.2 Integer Overflow
     *
     * Invalid in, invalid out. "+" and the comparisons work on strings when
     * either operand is one (rule 7); else both convert to numbers (rule 5),
     * the integer-only operators refuse a float, "/" gives a float, and an
     * integer result past 32 bits is invalid.
     */
    private binop(op: number, a: Value, b: Value): Value {
        if (a.type === TYPE_INVALID || b.type === TYPE_INVALID) { return mkInvalid(); }
        const cmp = !!CMP[op];
        if ((cmp || op === OP.ADD) && (a.type === TYPE_STRING || b.type === TYPE_STRING)) {
            const x = toStringValue(a), y = toStringValue(b);
            return op === OP.ADD ? mkString(x + y) : order(op, x < y ? -1 : x > y ? 1 : 0);
        }
        const na = toNumberValue(a), nb = toNumberValue(b);
        if (na.type === TYPE_INVALID || nb.type === TYPE_INVALID) { return mkInvalid(); }
        const x = (na as { value: number }).value, y = (nb as { value: number }).value;
        const fl = na.type === TYPE_FLOAT || nb.type === TYPE_FLOAT;
        if (INT_ONLY[op] && fl) { return mkInvalid(); }
        if (cmp) { return order(op, x < y ? -1 : x > y ? 1 : 0); }
        if (fl || op === OP.DIV) {
            switch (op) {
            case OP.ADD: return this.float(x + y);
            case OP.SUB: return this.float(x - y);
            case OP.MUL: return this.float(x * y);
            default: return y === 0 ? mkInvalid() : this.float(x / y);
            }
        }
        switch (op) {
        case OP.ADD: return mkInt(x + y);
        case OP.SUB: return mkInt(x - y);
        case OP.MUL: return mkInt(x * y);
        case OP.IDIV: return y === 0 ? mkInvalid() : mkInt(trunc(x / y));
        case OP.REM: return y === 0 ? mkInvalid() : mkInt(y === -1 ? 0 : x % y);
        case OP.B_AND: return mkInt(x & y);
        case OP.B_OR: return mkInt(x | y);
        case OP.B_XOR: return mkInt(x ^ y);
        case OP.B_LSHIFT: return mkInt(x << y);
        case OP.B_RSSHIFT: return mkInt(x >> y);
        default: return mkInt((x >>> y) | 0);
        }
    }

    /** WMLScript: 10.5.2 Function Call Instructions */
    private call(index: number): void {
        const f = this.unit.functions[index];
        if (!f) { throw fatal('verification-failed', `No function ${index}`); }
        if (this.frames.length >= this.maxFrames) {
            throw fatal('stack-overflow', `Stack overflow: more than ${this.maxFrames} nested calls`);
        }
        const args: Value[] = [];
        for (let i = 0; i < f.args; i++) { args.unshift(this.pop()); }
        this.enter(this.frame(index, f, args));
    }

    /** WMLScript: 6.4.2.3 Library Functions */
    private callLib(lib: number, index: number): void {
        const n = libArity(lib, index);
        const impl = IMPLEMENTATIONS[lib] && IMPLEMENTATIONS[lib][index];
        if (n < 0 || !impl) { throw fatal('verification-failed', `No library function ${lib}.${index}`); }
        const args: Value[] = [];
        for (let i = 0; i < n; i++) { args.unshift(this.pop()); }
        if (!takesInvalid(lib, index)) {
            for (const a of args) { if (a.type === TYPE_INVALID) { this.push(mkInvalid()); return; } }
        }
        const r = impl(args, this.ctx);
        if (r !== PENDING) { this.push(r as Value); return; }
        this.state = 'waiting';
        this.wait = lib === 5 ? { kind: 'dialog', request: dialogRequest(index, args) }
            : { kind: 'loadString', url: toStringValue(args[0]), contentType: toStringValue(args[1]) };
    }

    /**
     * WMLScript:
     *  - 10.5.2.6 Instruction: CALL_URL urlindex findex args
     *  - 12.3.1.4 External Function Not Found
     *
     * The host loads the unit and runs the function; a call it cannot make is fatal.
     */
    private callUrl(urlIndex: number, fnIndex: number, n: number): void {
        const args: Value[] = [];
        for (let i = 0; i < n; i++) { args.unshift(this.pop()); }
        const url = this.constString(urlIndex);
        const name = this.constString(fnIndex);
        if (!this.host.callUrl) { throw fatal('external-not-found', `External function not found: ${url}#${name}`); }
        let r: Value | typeof PENDING;
        try {
            r = this.host.callUrl(url, name, args);
        } catch (e) {
            throw fatal('external-not-found', `${url}#${name}: ${e && (e as Error).message ? (e as Error).message : String(e)}`);
        }
        if (r !== PENDING) { this.push(r as Value); return; }
        this.state = 'waiting';
        this.wait = { kind: 'external', url, functionName: name, args };
    }

    private constString(i: number): string {
        const c = this.unit.constants[i];
        return c && typeof c.value === 'string' ? c.value : '';
    }
}

function order(op: number, c: number): Value {
    switch (op) {
    case OP.EQ: return mkBool(c === 0);
    case OP.NE: return mkBool(c !== 0);
    case OP.LT: return mkBool(c < 0);
    case OP.LE: return mkBool(c <= 0);
    case OP.GT: return mkBool(c > 0);
    default: return mkBool(c >= 0);
    }
}

/** Run `fn` to its end, the host answering at once (a host that returns PENDING stops the run). */
export function runFunction(unit: Unit, fn: string | number, args: Value[], host: VmHost = {}, options: VmOptions = {}): RunResult {
    const vm = new Vm(unit, host, options);
    if (!vm.start(fn, args)) { return vm.result!; }
    if (vm.run() === 'waiting') { vm.stop('the host did not answer at once, and this run cannot wait'); }
    return vm.result!;
}

/** The answers a run that waits gets, each in its own time. */
export interface Answers {
    dialog?(req: DialogRequest): Promise<string | boolean | null | undefined> | string | boolean | null | undefined;
    external?(url: string, functionName: string, args: Value[]): Promise<Value> | Value;
    loadString?(url: string, contentType: string): Promise<string | number | null | undefined> | string | number | null | undefined;
}

/** Drive a started VM to its end, waiting for each answer (WMLScript Libraries: 12 DIALOGS). */
export function runAsync(vm: Vm, answers: Answers): Promise<RunResult> {
    return new Promise<RunResult>((resolve) => {
        const loop = (): void => {
            for (;;) {
                const state = vm.run();
                if (state !== 'waiting') { resolve(vm.result!); return; }
                const w = vm.wait!;
                let answer: unknown;
                try {
                    answer = w.kind === 'dialog' ? (answers.dialog ? answers.dialog(w.request) : null)
                        : w.kind === 'external' ? (answers.external ? answers.external(w.url, w.functionName, w.args) : undefined)
                        : (answers.loadString ? answers.loadString(w.url, w.contentType) : null);
                } catch (e) {
                    vm.fail(String(e && (e as Error).message ? (e as Error).message : e));
                    continue;
                }
                if (w.kind === 'external' && answer === undefined) { vm.fail(`External function not found: ${w.url}#${w.functionName}`); continue; }
                if (answer && typeof (answer as Promise<unknown>).then === 'function') {
                    (answer as Promise<unknown>).then((a) => { vm.resume(a); loop(); }, (e) => {
                        vm.fail(String(e && (e as Error).message ? (e as Error).message : e));
                        loop();
                    });
                    return;
                }
                vm.resume(answer);
            }
        };
        loop();
    });
}
