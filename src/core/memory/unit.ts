/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WMLScript: 9.2 WMLScript Bytecode
 *
 * What a compiled unit costs a phone, worked out from its bytecode alone:
 * its size and pools, and bounds on what it needs while it runs: the
 * operand stack (one stack for all the calls under way, as interpreters
 * keep it), the nested calls and the variable slots of the calls under
 * way. A unit that calls itself, directly or not, has no bound.
 */

import { utf8Encode } from '../util/bytes';
import { libFunction } from '../wmls/libtable';
import { CONST_EMPTY, CONST_EXT, CONST_UTF8, decodeAt, Instruction, OP } from '../wmls/opcodes';
import { Unit } from '../wmls/unit';

export interface FunctionMeasure {
    index: number;
    /** Its name: the unit keeps only the extern functions'. */
    name?: string;
    args: number;
    locals: number;
    codeBytes: number;
    /** The deepest operand stack of this function alone; undefined when it cannot be bounded. */
    stack?: number;
    /** The most arguments of a call to another unit in it. */
    urlArgs: number;
}

export interface UnitMeasure {
    /** The unit's bytes; 0 when only the unit is known. */
    bytes: number;
    codeBytes: number;
    /** Bytes of its strings, each with a NUL (as a C interpreter keeps them). */
    stringBytes: number;
    constants: number;
    pragmas: number;
    functions: FunctionMeasure[];
    /** Code, strings and 5 bytes per constant: the memory MicroWAP loads a unit into. */
    arena: number;
    /** The most parameters and locals of one function. */
    maxLocals: number;
    longestName: number;
    /** Over every extern function as the entry point; undefined: no bound (recursion, or stack it cannot follow). */
    stack?: number;
    frames?: number;
    varSlots?: number;
    /** The most arguments of an external call. */
    urlArgs: number;
}

/** Bytes per constant in MicroWAP's unit arena (wap-browser-c src/script/wmls.h WMLS_CONST_SIZE). */
const CONST_ENTRY = 5;

/** Operators that take two operands and leave one. */
const BINARY: { [op: number]: true } = {};
for (const op of [OP.ADD, OP.SUB, OP.MUL, OP.DIV, OP.IDIV, OP.REM, OP.B_AND, OP.B_OR, OP.B_XOR, OP.B_LSHIFT,
    OP.B_RSSHIFT, OP.B_RSZSHIFT, OP.EQ, OP.LE, OP.LT, OP.GE, OP.GT, OP.NE]) { BINARY[op] = true; }
/** Operators that push a constant. */
const PUSH: { [op: number]: true } = {};
for (const op of [OP.CONST_0, OP.CONST_1, OP.CONST_M1, OP.CONST_ES, OP.CONST_INVALID, OP.CONST_TRUE, OP.CONST_FALSE]) { PUSH[op] = true; }

/** How an instruction changes the stack: what it takes, what it leaves; null when it is not followed. */
function effect(ins: Instruction, unit: Unit): { pop: number; push: number } | null {
    switch (ins.kind) {
    case 'LOAD_VAR': case 'LOAD_CONST': return { pop: 0, push: 1 };
    case 'STORE_VAR': case 'ADD_ASG': case 'SUB_ASG': return { pop: 1, push: 0 };
    case 'INCR_VAR': case 'DECR_VAR': return { pop: 0, push: 0 };
    case 'TJUMP_FW': case 'TJUMP_BW': return { pop: 1, push: 0 };
    case 'JUMP_FW': case 'JUMP_BW': return { pop: 0, push: 0 };
    case 'CALL': {
        const f = unit.functions[ins.index];
        return f ? { pop: f.args, push: 1 } : null;
    }
    case 'CALL_LIB': {
        const f = libFunction(ins.lib, ins.index);
        return f ? { pop: f.params.length, push: 1 } : null;
    }
    case 'CALL_URL': return { pop: ins.args, push: 1 };
    }
    const op = ins.op;
    if (PUSH[op]) { return { pop: 0, push: 1 }; }
    if (BINARY[op]) { return { pop: 2, push: 1 }; }
    switch (op) {
    case OP.INCR: case OP.DECR: case OP.UMINUS: case OP.B_NOT: case OP.NOT: case OP.TOBOOL:
    case OP.TYPEOF: case OP.ISVALID:
        return { pop: 1, push: 1 };
    case OP.POP: case OP.RETURN: return { pop: 1, push: 0 };
    case OP.RETURN_ES: case OP.DEBUG: return { pop: 0, push: 0 };
    }
    return null;
}

/**
 * The deepest stack one function reaches from an empty one, and what lies
 * under each local call it makes; null when it cannot be followed (an
 * instruction it does not know, a stack that grows around a loop). SCAND
 * and SCOR leave one value and go on, or two for the TJUMP after them to
 * take (WMLScript: 10.5.11), so the pair is followed as one branch.
 */
function walk(code: Uint8Array, unit: Unit): { peak: number; calls: Array<{ fn: number; below: number }> } | null {
    const depthAt: { [pc: number]: number } = { 0: 0 };
    const work = [0];
    const calls: Array<{ fn: number; below: number }> = [];
    let peak = 0;
    let rounds = 0;
    while (work.length) {
        if (++rounds > code.length * 8 + 64) { return null; }
        const pc = work.pop()!;
        const d = depthAt[pc];
        const ins = decodeAt(code, pc);
        if (ins.unknown || ins.truncated) { return null; }
        const next: Array<[number, number]> = [];
        if (ins.kind === 'OP' && (ins.op === OP.SCAND || ins.op === OP.SCOR)) {
            if (d < 1) { return null; }
            peak = Math.max(peak, d + 1);
            const at = pc + ins.size;
            const t = at < code.length ? decodeAt(code, at) : null;
            // decided: the value stays and the TJUMP jumps past the other operand; else it goes on to it
            if (t && (t.kind === 'TJUMP_FW' || t.kind === 'TJUMP_BW') && !t.truncated) { next.push([t.target, d], [at + t.size, d - 1]); }
            else { next.push([at, d + 1]); }
        } else {
            const e = effect(ins, unit);
            if (!e || d < e.pop) { return null; }
            const after = d - e.pop + e.push;
            peak = Math.max(peak, after);
            if (ins.kind === 'CALL') { calls.push({ fn: ins.index, below: d - e.pop }); }
            if (!(ins.kind === 'OP' && (ins.op === OP.RETURN || ins.op === OP.RETURN_ES))) {
                if (ins.target >= 0) { next.push([ins.target, after]); }
                if (ins.kind !== 'JUMP_FW' && ins.kind !== 'JUMP_BW') { next.push([pc + ins.size, after]); }
            }
        }
        for (const [to, depth] of next) {
            if (to >= code.length || (depthAt[to] !== undefined && depthAt[to] >= depth)) { continue; }
            if (depth > 4096) { return null; }
            depthAt[to] = depth;
            work.push(to);
        }
    }
    return { peak, calls };
}

function stringBytes(unit: Unit): number {
    let n = 0;
    for (const c of unit.constants) {
        if (c.type === CONST_UTF8 || c.type === CONST_EXT) { n += utf8Encode(String(c.value)).length + 1; }
        else if (c.type === CONST_EMPTY) { n += 1; }
    }
    return n;
}

/** What a unit costs: its sizes, and bounds on its stack, calls and variables while it runs. */
export function measureUnit(unit: Unit, bytes = 0): UnitMeasure {
    const names: { [index: number]: string } = {};
    let longestName = 0;
    for (const n of unit.names) {
        names[n.index] = n.name;
        longestName = Math.max(longestName, utf8Encode(n.name).length);
    }
    const functions: FunctionMeasure[] = [];
    const walks: Array<ReturnType<typeof walk>> = [];
    let codeBytes = 0;
    let maxLocals = 0;
    let urlArgs = 0;
    unit.functions.forEach((f, index) => {
        codeBytes += f.code.length;
        maxLocals = Math.max(maxLocals, f.args + f.locals);
        let args = 0;
        for (let pc = 0; pc < f.code.length;) {
            const ins = decodeAt(f.code, pc);
            if (ins.unknown || ins.truncated) { break; }
            if (ins.kind === 'CALL_URL') { args = Math.max(args, ins.args); }
            pc += ins.size;
        }
        urlArgs = Math.max(urlArgs, args);
        const w = walk(f.code, unit);
        walks.push(w);
        functions.push({ index, name: names[index], args: f.args, locals: f.locals, codeBytes: f.code.length,
            stack: w ? w.peak : undefined, urlArgs: args });
    });
    const strings = stringBytes(unit);
    const m: UnitMeasure = {
        bytes, codeBytes, stringBytes: strings, constants: unit.constants.length, pragmas: unit.pragmas.length,
        functions, arena: codeBytes + strings + CONST_ENTRY * unit.constants.length,
        maxLocals, longestName, urlArgs,
    };

    // the deepest a run from an extern function goes: stack, frames, variable slots
    const memo: { [fn: number]: { stack: number; frames: number; slots: number } | null } = {};
    const active: { [fn: number]: true } = {};
    const run = (fn: number): { stack: number; frames: number; slots: number } | null => {
        if (memo[fn] !== undefined) { return memo[fn]; }
        if (active[fn]) { return null; }                       // recursion: no bound
        const f = functions[fn];
        const w = walks[fn];
        if (!f || !w) { memo[fn] = null; return null; }
        active[fn] = true;
        let stack = w.peak;
        let frames = 1;
        let slots = f.args + f.locals;
        for (const c of w.calls) {
            const inner = run(c.fn);
            if (!inner) { delete active[fn]; memo[fn] = null; return null; }
            stack = Math.max(stack, c.below + inner.stack);
            frames = Math.max(frames, 1 + inner.frames);
            slots = Math.max(slots, f.args + f.locals + inner.slots);
        }
        delete active[fn];
        memo[fn] = { stack, frames, slots };
        return memo[fn];
    };
    let bounded = true;
    let stack = 0, frames = 0, slots = 0;
    for (const n of unit.names) {
        const r = run(n.index);
        if (!r) { bounded = false; break; }
        stack = Math.max(stack, r.stack);
        frames = Math.max(frames, r.frames);
        slots = Math.max(slots, r.slots);
    }
    if (bounded && unit.names.length) { m.stack = stack; m.frames = frames; m.varSlots = slots; }
    return m;
}
