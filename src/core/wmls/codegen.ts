/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 10.3 Optimisations
 *
 * The code generator: a checked syntax tree to a unit. Each function is
 * first a list of instructions with symbolic jumps and constants; then the
 * constants are numbered most-loaded first, so the most used ones fit the
 * one-byte LOAD_CONST_S, and the assembler gives every instruction its
 * shortest encoding, growing a jump only when its target is out of reach,
 * until nothing moves.
 *
 * What the code does, as wap-browser-c's compiler and VM agree:
 *   - TJUMP jumps when its operand is false; "&&" and "||" are SCAND or
 *     SCOR, a TJUMP over the right operand, and TOBOOL after it.
 *   - "var x;" stores "" (WMLScript: 6.2.1); an assignment leaves its value.
 *   - Unary "+" is a multiplication by true: the conversion rule 5 with no
 *     instruction of its own.
 *   - Every function ends with RETURN_ES (WMLScript: 6.4.3).
 */

import { LineIndex, Reporter } from '../util/diag';
import * as A from './ast';
import { WmlsCode } from './codes';
import { findLibFunction, libraryByName } from './libtable';
import {
    CONST_EMPTY, CONST_FLOAT32, CONST_INT16, CONST_INT32, CONST_INT8, CONST_UTF8, OP, PRAGMA_ACCESS_DOMAIN,
    PRAGMA_ACCESS_PATH, PRAGMA_UA_PROPERTY, PRAGMA_UA_PROPERTY_SCHEME, VERSION_1_1,
} from './opcodes';
import { Analysis, FunctionInfo } from './sema';
import { Constant, Unit } from './unit';

/** Where a statement's code starts, for the debugger. */
export interface LineEntry { pc: number; line: number; }

export interface DebugInfo {
    /** Per function: bytecode offset → 1-based source line, at each statement. */
    lineMaps: LineEntry[][];
    /** Per function: variable index → name (the parameters first). */
    varNames: string[][];
    /** Every function's name; the bytecode keeps only the extern ones'. */
    funcNames: string[];
}

type Ins =
    | { k: 'op'; op: number }
    | { k: 'var'; op: 'LOAD' | 'STORE' | 'INCR' | 'DECR' | 'ADD_ASG' | 'SUB_ASG'; v: number }
    | { k: 'const'; c: number }
    | { k: 'call'; f: number }
    | { k: 'lib'; f: number; l: number }
    | { k: 'url'; u: number; f: number; n: number }
    | { k: 'jump'; t: boolean; label: number }
    | { k: 'label'; id: number }
    | { k: 'line'; line: number };

const BINARY: { [op: string]: number } = {
    '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, 'div': OP.IDIV, '%': OP.REM,
    '&': OP.B_AND, '|': OP.B_OR, '^': OP.B_XOR, '<<': OP.B_LSHIFT, '>>': OP.B_RSSHIFT, '>>>': OP.B_RSZSHIFT,
    '==': OP.EQ, '!=': OP.NE, '<': OP.LT, '<=': OP.LE, '>': OP.GT, '>=': OP.GE,
};

/** Constants of the whole unit, deduplicated, counted. */
class Pool {
    readonly list: Constant[] = [];
    readonly loads: number[] = [];
    private readonly keys: { [key: string]: number } = {};

    add(type: number, value: number | string): number {
        const key = type + ':' + (typeof value === 'number' && value === 0 && 1 / value < 0 ? '-0' : String(value));
        if (Object.prototype.hasOwnProperty.call(this.keys, key)) { return this.keys[key]; }
        this.keys[key] = this.list.length;
        this.list.push({ type, value });
        this.loads.push(0);
        return this.list.length - 1;
    }

    str(s: string): number { return s === '' ? this.add(CONST_EMPTY, '') : this.add(CONST_UTF8, s); }

    int(n: number): number {
        return this.add(n >= -128 && n <= 127 ? CONST_INT8 : n >= -32768 && n <= 32767 ? CONST_INT16 : CONST_INT32, n);
    }

    /** New numbers: the most loaded first, then in order of first use. */
    order(): number[] {
        const ids = this.list.map((_c, i) => i);
        ids.sort((a, b) => this.loads[b] - this.loads[a] || a - b);
        const to: number[] = [];
        ids.forEach((id, n) => { to[id] = n; });
        return to;
    }
}

interface Loop { breakLabel: number; continueLabel: number; }

class FunctionGen {
    readonly code: Ins[] = [];
    private labels = 0;
    private loops: Loop[] = [];

    constructor(private readonly info: FunctionInfo, private readonly analysis: Analysis, private readonly pool: Pool,
                private readonly urlConst: { [alias: string]: number }, private readonly lines: LineIndex) {}

    run(): void {
        this.statement(this.info.decl.body);
        this.op(OP.RETURN_ES);
    }

    private op(op: number): void { this.code.push({ k: 'op', op }); }
    private label(): number { return this.labels++; }
    private mark(id: number): void { this.code.push({ k: 'label', id }); }
    private jump(id: number, test = false): void { this.code.push({ k: 'jump', t: test, label: id }); }
    private v(op: 'LOAD' | 'STORE' | 'INCR' | 'DECR' | 'ADD_ASG' | 'SUB_ASG', name: string): void {
        this.code.push({ k: 'var', op, v: this.info.slots[name] });
    }
    private loadConst(c: number): void {
        this.pool.loads[c]++;
        this.code.push({ k: 'const', c });
    }
    private line(at: number): void {
        this.code.push({ k: 'line', line: this.lines.lineCol(at).line + 1 });
    }

    // ── statements ─────────────────────────────────────────────────────────

    private statement(s: A.Statement): void {
        if (s.k !== 'block' && s.k !== 'empty') { this.line(s.start); }
        switch (s.k) {
        case 'block': for (const b of s.body) { this.statement(b); } break;
        case 'empty': break;
        case 'var': this.vars(s); break;
        case 'expr': this.expr(s.expr, false); break;
        case 'if': {
            const els = this.label();
            this.expr(s.test, true);
            this.jump(els, true);
            this.statement(s.then);
            if (s.else) {
                const end = this.label();
                this.jump(end);
                this.mark(els);
                this.statement(s.else);
                this.mark(end);
            } else {
                this.mark(els);
            }
            break;
        }
        case 'while': {
            const top = this.label(), exit = this.label();
            this.mark(top);
            this.line(s.start);
            this.expr(s.test, true);
            this.jump(exit, true);
            this.loops.push({ breakLabel: exit, continueLabel: top });
            this.statement(s.body);
            this.loops.pop();
            this.jump(top);
            this.mark(exit);
            break;
        }
        case 'for': {
            const top = this.label(), next = this.label(), exit = this.label();
            if (s.init) { if (s.init.k === 'var') { this.vars(s.init); } else { this.expr(s.init, false); } }
            this.mark(top);
            if (s.test) {
                this.line(s.test.start);
                this.expr(s.test, true);
                this.jump(exit, true);
            }
            this.loops.push({ breakLabel: exit, continueLabel: next });
            this.statement(s.body);
            this.loops.pop();
            this.mark(next);
            if (s.update) { this.line(s.update.start); this.expr(s.update, false); }
            this.jump(top);
            this.mark(exit);
            break;
        }
        case 'break': this.jump(this.loops[this.loops.length - 1].breakLabel); break;
        case 'continue': this.jump(this.loops[this.loops.length - 1].continueLabel); break;
        case 'return':
            if (s.value) { this.expr(s.value, true); this.op(OP.RETURN); } else { this.op(OP.RETURN_ES); }
            break;
        }
    }

    private vars(s: A.VarStatement): void {
        for (const d of s.decls) {
            if (d.init) { this.expr(d.init, true); } else { this.op(OP.CONST_ES); }
            this.v('STORE', d.name.name);
        }
    }

    // ── expressions ────────────────────────────────────────────────────────

    /** The code of e; `want`: leave its value on the stack, else nothing. */
    private expr(e: A.Expr, want: boolean): void {
        switch (e.k) {
        case 'int': if (want) { this.int(e.value); } return;
        case 'float': if (want) { this.loadConst(this.pool.add(CONST_FLOAT32, e.value)); } return;
        case 'string':
            if (want) { if (e.value === '') { this.op(OP.CONST_ES); } else { this.loadConst(this.pool.str(e.value)); } }
            return;
        case 'bool': if (want) { this.op(e.value ? OP.CONST_TRUE : OP.CONST_FALSE); } return;
        case 'invalid': if (want) { this.op(OP.CONST_INVALID); } return;
        case 'name': if (want) { this.v('LOAD', e.name); } return;
        case 'assign': this.assign(e, want); return;
        case 'update':
            if (want && !e.prefix) { this.v('LOAD', e.target.name); }
            this.v(e.op === '++' ? 'INCR' : 'DECR', e.target.name);
            if (want && e.prefix) { this.v('LOAD', e.target.name); }
            return;
        case 'cond': {
            const els = this.label(), end = this.label();
            this.expr(e.test, true);
            this.jump(els, true);
            this.expr(e.then, want);
            this.jump(end);
            this.mark(els);
            this.expr(e.else, want);
            this.mark(end);
            return;
        }
        case 'comma':
            for (let i = 0; i < e.list.length; i++) { this.expr(e.list[i], want && i === e.list.length - 1); }
            return;
        case 'binary':
            if (e.op === '&&' || e.op === '||') {
                const skip = this.label();
                this.expr(e.left, true);
                this.op(e.op === '&&' ? OP.SCAND : OP.SCOR);
                this.jump(skip, true);
                this.expr(e.right, true);
                this.op(OP.TOBOOL);
                this.mark(skip);
            } else {
                this.expr(e.left, true);
                this.expr(e.right, true);
                this.op(BINARY[e.op]);
            }
            break;
        case 'unary':
            if (e.op === '-' && (e.arg.k === 'int' || e.arg.k === 'float')) {
                if (!want) { return; }
                if (e.arg.k === 'int') { this.int(-e.arg.value); } else { this.loadConst(this.pool.add(CONST_FLOAT32, -e.arg.value)); }
                return;
            }
            this.expr(e.arg, true);
            switch (e.op) {
            case '-': this.op(OP.UMINUS); break;
            case '+': this.op(OP.CONST_TRUE); this.op(OP.MUL); break;
            case '~': this.op(OP.B_NOT); break;
            case '!': this.op(OP.NOT); break;
            case 'typeof': this.op(OP.TYPEOF); break;
            case 'isvalid': this.op(OP.ISVALID); break;
            }
            break;
        case 'call':
            for (const a of e.args) { this.expr(a, true); }
            this.code.push({ k: 'call', f: this.analysis.byName[e.callee.name].index });
            break;
        case 'libcall': {
            for (const a of e.args) { this.expr(a, true); }
            const lib = libraryByName(e.lib.name)!;
            const f = findLibFunction(lib, e.fn.name)!;
            this.code.push({ k: 'lib', f: f.index, l: lib.id });
            break;
        }
        case 'extcall':
            for (const a of e.args) { this.expr(a, true); }
            this.code.push({ k: 'url', u: this.urlConst[e.unit.name], f: this.pool.str(e.fn.name), n: e.args.length });
            break;
        case 'error':
            if (want) { this.op(OP.CONST_INVALID); }
            return;
        }
        if (!want) { this.op(OP.POP); }
    }

    private int(n: number): void {
        if (n === 0) { this.op(OP.CONST_0); }
        else if (n === 1) { this.op(OP.CONST_1); }
        else if (n === -1) { this.op(OP.CONST_M1); }
        else { this.loadConst(this.pool.int(n)); }
    }

    private assign(e: A.AssignExpr, want: boolean): void {
        const name = e.target.name;
        if (e.op === '=') {
            this.expr(e.value, true);
        } else if (e.op === '+=' || e.op === '-=') {
            this.expr(e.value, true);
            this.v(e.op === '+=' ? 'ADD_ASG' : 'SUB_ASG', name);
            if (want) { this.v('LOAD', name); }
            return;
        } else {
            this.v('LOAD', name);
            this.expr(e.value, true);
            const op = e.op === 'div=' ? 'div' : e.op.substring(0, e.op.length - 1);
            this.op(BINARY[op]);
        }
        this.v('STORE', name);
        if (want) { this.v('LOAD', name); }
    }
}

// ── The assembler ──────────────────────────────────────────────────────────

const JUMP_LIMIT = 0xFFFF;

/** Bytes of the shortest encoding of a non-jump instruction. */
function fixedSize(i: Ins, cmap: number[]): number {
    switch (i.k) {
    case 'op': return 1;
    case 'var':
        switch (i.op) {
        case 'LOAD': return i.v < 32 ? 1 : 2;
        case 'STORE': return i.v < 16 ? 1 : 2;
        case 'INCR': return i.v < 8 ? 1 : 2;
        default: return 2;
        }
    case 'const': { const c = cmap[i.c]; return c < 16 ? 1 : c < 256 ? 2 : 3; }
    case 'call': return i.f < 8 ? 1 : 2;
    case 'lib': return i.l > 255 ? 4 : i.f < 8 ? 2 : 3;
    case 'url': return cmap[i.u] < 256 && cmap[i.f] < 256 ? 4 : 6;
    default: return 0;
    }
}

/** The size a jump from `at` to `to` needs, at least `min`. */
function jumpSize(test: boolean, at: number, to: number, min: number): number {
    for (let size = min; size <= 3; size++) {
        if (to > at) {
            const off = to - (at + size);
            if ((size === 1 && off <= 31) || (size === 2 && off <= 255) || size === 3) { return size; }
        } else {
            const off = at - to;
            if ((size === 1 && !test && off <= 31) || (size === 2 && off <= 255) || size === 3) { return size; }
        }
    }
    return 3;
}

function assemble(code: Ins[], cmap: number[], rep: Reporter, fnSpan: A.Span): { bytes: Uint8Array; lines: LineEntry[] } {
    const size = code.map((i) => (i.k === 'jump' ? 1 : fixedSize(i, cmap)));
    const at: number[] = [];
    const labelAt: number[] = [];
    for (let pass = 0; ; pass++) {
        let pc = 0;
        for (let k = 0; k < code.length; k++) {
            at[k] = pc;
            const i = code[k];
            if (i.k === 'label') { labelAt[i.id] = pc; }
            pc += size[k];
        }
        let grew = false;
        for (let k = 0; k < code.length; k++) {
            const i = code[k];
            if (i.k !== 'jump') { continue; }
            const need = jumpSize(i.t, at[k], labelAt[i.label], size[k]);
            if (need > size[k]) { size[k] = need; grew = true; }
        }
        if (!grew || pass > code.length) { break; }
    }
    const out: number[] = [];
    const lines: LineEntry[] = [];
    let tooFar = false;
    for (let k = 0; k < code.length; k++) {
        const i = code[k];
        const pc = at[k];
        switch (i.k) {
        case 'op': out.push(i.op); break;
        case 'label': break;
        case 'line':
            if (!lines.length || lines[lines.length - 1].pc !== pc) { lines.push({ pc, line: i.line }); }
            break;
        case 'var': {
            const v = i.v;
            const s = size[k];
            switch (i.op) {
            case 'LOAD': if (s === 1) { out.push(OP.LOAD_VAR_S | v); } else { out.push(OP.LOAD_VAR, v); } break;
            case 'STORE': if (s === 1) { out.push(OP.STORE_VAR_S | v); } else { out.push(OP.STORE_VAR, v); } break;
            case 'INCR': if (s === 1) { out.push(OP.INCR_VAR_S | v); } else { out.push(OP.INCR_VAR, v); } break;
            case 'DECR': out.push(OP.DECR_VAR, v); break;
            case 'ADD_ASG': out.push(OP.ADD_ASG, v); break;
            case 'SUB_ASG': out.push(OP.SUB_ASG, v); break;
            }
            break;
        }
        case 'const': {
            const c = cmap[i.c];
            if (c < 16) { out.push(OP.LOAD_CONST_S | c); }
            else if (c < 256) { out.push(OP.LOAD_CONST, c); }
            else { out.push(OP.LOAD_CONST_W, c >> 8, c & 0xFF); }
            break;
        }
        case 'call': if (i.f < 8) { out.push(OP.CALL_S | i.f); } else { out.push(OP.CALL, i.f); } break;
        case 'lib':
            if (i.l > 255) { out.push(OP.CALL_LIB_W, i.f, i.l >> 8, i.l & 0xFF); }
            else if (i.f < 8) { out.push(OP.CALL_LIB_S | i.f, i.l); }
            else { out.push(OP.CALL_LIB, i.f, i.l); }
            break;
        case 'url': {
            const u = cmap[i.u], f = cmap[i.f];
            if (size[k] === 4) { out.push(OP.CALL_URL, u, f, i.n); }
            else { out.push(OP.CALL_URL_W, u >> 8, u & 0xFF, f >> 8, f & 0xFF, i.n); }
            break;
        }
        case 'jump': {
            const to = labelAt[i.label];
            const s = size[k];
            if (to > pc) {
                const off = to - (pc + s);
                if (off > JUMP_LIMIT) { tooFar = true; }
                if (s === 1) { out.push((i.t ? OP.TJUMP_FW_S : OP.JUMP_FW_S) | off); }
                else if (s === 2) { out.push(i.t ? OP.TJUMP_FW : OP.JUMP_FW, off); }
                else { out.push(i.t ? OP.TJUMP_FW_W : OP.JUMP_FW_W, (off >> 8) & 0xFF, off & 0xFF); }
            } else {
                const off = pc - to;
                if (off > JUMP_LIMIT) { tooFar = true; }
                if (s === 1) { out.push(OP.JUMP_BW_S | off); }
                else if (s === 2) { out.push(i.t ? OP.TJUMP_BW : OP.JUMP_BW, off); }
                else { out.push(i.t ? OP.TJUMP_BW_W : OP.JUMP_BW_W, (off >> 8) & 0xFF, off & 0xFF); }
            }
            break;
        }
        }
    }
    if (tooFar) {
        rep.report(WmlsCode.Limit, fnSpan.start, fnSpan.end, 'the function is too long: a jump spans more than 65535 bytes',
            { help: 'split it into smaller functions' });
    }
    return { bytes: new Uint8Array(out), lines };
}

// ── The unit ───────────────────────────────────────────────────────────────

export interface GenResult { unit: Unit; debug: DebugInfo; }

export function generate(ast: A.CompilationUnit, analysis: Analysis, source: string, rep: Reporter): GenResult {
    const pool = new Pool();
    const lines = new LineIndex(source);
    const urlConst: { [alias: string]: number } = {};
    for (const p of ast.pragmas) {
        if (p.k === 'url' && !Object.prototype.hasOwnProperty.call(urlConst, p.name.name)) { urlConst[p.name.name] = pool.str(p.url); }
    }
    // WMLScript: 9.5.1 Pragmas: the access pragma, and the user agent meta pragmas
    const pragmas: Array<{ type: number; consts: number[] }> = [];
    for (const p of ast.pragmas) {
        if (p.k === 'access') {
            if (p.domain !== undefined) { pragmas.push({ type: PRAGMA_ACCESS_DOMAIN, consts: [pool.str(p.domain)] }); }
            if (p.path !== undefined) { pragmas.push({ type: PRAGMA_ACCESS_PATH, consts: [pool.str(p.path)] }); }
            break;
        }
    }
    for (const p of ast.pragmas) {
        if (p.k !== 'meta' || p.meta !== 'user agent') { continue; }
        const consts = [pool.str(p.property), pool.str(p.content)];
        if (p.scheme !== undefined) { consts.push(pool.str(p.scheme)); }
        pragmas.push({ type: p.scheme !== undefined ? PRAGMA_UA_PROPERTY_SCHEME : PRAGMA_UA_PROPERTY, consts });
    }
    const gens = analysis.functions.map((info) => {
        const g = new FunctionGen(info, analysis, pool, urlConst, lines);
        g.run();
        return g;
    });
    const cmap = pool.order();
    const constants: Constant[] = [];
    pool.list.forEach((c, id) => { constants[cmap[id]] = c; });
    const debug: DebugInfo = { lineMaps: [], varNames: [], funcNames: [] };
    const unit: Unit = {
        version: VERSION_1_1,
        charset: 106,
        constants,
        pragmas: pragmas.map((p) => ({ type: p.type, indices: p.consts.map((c) => cmap[c]) })),
        functions: [],
        names: [],
    };
    analysis.functions.forEach((info, k) => {
        const { bytes, lines: lineMap } = assemble(gens[k].code, cmap, rep, info.decl.name);
        unit.functions.push({
            args: info.decl.params.length, locals: info.names.length - info.decl.params.length, code: bytes,
            name: info.decl.extern ? info.decl.name.name : undefined,
        });
        if (info.decl.extern) { unit.names.push({ index: k, name: info.decl.name.name }); }
        debug.lineMaps.push(lineMap);
        debug.varNames.push(info.names.slice());
        debug.funcNames.push(info.decl.name.name);
    });
    return { unit, debug };
}
