/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 11 BYTECODE VERIFICATION
 *
 * What a unit must be before any of it runs (WMLS-C-107): its header and
 * pools consistent (11.1), and every instruction one WMLScript defines,
 * whole, its indices in range and its jumps landing on instructions
 * (11.2, checked once here rather than at each step). The VM refuses a
 * unit with any of these errors.
 */

import { Diagnostic, Reporter } from '../util/diag';
import { WmlscCode } from './codes';
import { isIdentPart, isIdentStart } from './lexer';
import { libFunction } from './libtable';
import { CONST_EMPTY, CONST_EXT, CONST_UTF8, decodeAt, VERSION_1_1 } from './opcodes';
import { Unit } from './unit';

function isName(s: string): boolean {
    if (!s || !isIdentStart(s.charCodeAt(0))) { return false; }
    for (let i = 1; i < s.length; i++) { if (!isIdentPart(s.charCodeAt(i))) { return false; } }
    return true;
}

export function verifyUnit(unit: Unit): Diagnostic[] {
    const rep = new Reporter(true);
    const nConst = unit.constants.length;
    const nFunc = unit.functions.length;
    // WMLScript: 11.1 Integrity Check: the major version this interpreter's, the minor one no newer
    if ((unit.version >> 4) !== (VERSION_1_1 >> 4) || (unit.version & 0x0F) > (VERSION_1_1 & 0x0F)) {
        rep.report(WmlscCode.Version, 0, 1, `bytecode version ${(unit.version >> 4) + 1}.${unit.version & 0x0F} is not supported`);
    }
    if (unit.codeSize !== undefined && unit.codeSize !== unit.contentSize) {
        rep.report(WmlscCode.CodeSize, 1, 2, `CodeSize ${unit.codeSize} is not the ${unit.contentSize} bytes of the unit`);
    }
    if (unit.trailing) {
        rep.report(WmlscCode.Trailing, 0, 0, `${unit.trailing} bytes after the last function`);
    }
    const isString = (i: number) => i < nConst &&
        (unit.constants[i].type === CONST_UTF8 || unit.constants[i].type === CONST_EMPTY || unit.constants[i].type === CONST_EXT);
    unit.pragmas.forEach((p, k) => {
        for (const i of p.indices) {
            if (!isString(i)) {
                rep.report(WmlscCode.PragmaConstant, 0, 0, `pragma ${k} names constant ${i}, ${i < nConst ? 'not a string' : `past the ${nConst} constants`}`);
                break;
            }
        }
    });
    if (!unit.names.length) { rep.report(WmlscCode.NoNames, 0, 0, 'the function name table is empty'); }
    for (const n of unit.names) {
        if (n.index >= nFunc) { rep.report(WmlscCode.NameIndex, 0, 0, `"${n.name}" names function ${n.index}; the unit has ${nFunc}`); }
        if (!isName(n.name)) { rep.report(WmlscCode.BadName, 0, 0, `"${n.name}" is not a function name`); }
    }
    unit.functions.forEach((fn, fi) => {
        const base = fn.offset || 0;
        const label = fn.name ? `function ${fi} (${fn.name})` : `function ${fi}`;
        const flag = (code: string, at: number, message: string) => rep.report(code, base + at, base + at + 1, `${label}, offset ${at}: ${message}`);
        const nVars = fn.args + fn.locals;
        if (nVars > 256) { flag(WmlscCode.TooManyVariables, 0, `${fn.args} arguments and ${fn.locals} variables: 256 at most`); }
        const code = fn.code;
        const starts: { [at: number]: true } = {};
        starts[code.length] = true;
        const jumps: Array<[number, number]> = [];
        for (let pc = 0; pc < code.length;) {
            const ins = decodeAt(code, pc);
            starts[pc] = true;
            if (ins.unknown) { flag(WmlscCode.UnknownOpcode, pc, `0x${hex(code[pc])} is not an instruction`); return; }
            if (ins.truncated) { flag(WmlscCode.TruncatedInstruction, pc, `${ins.name} is cut short by the end of the function`); return; }
            switch (ins.kind) {
            case 'LOAD_VAR': case 'STORE_VAR': case 'INCR_VAR': case 'DECR_VAR': case 'ADD_ASG': case 'SUB_ASG':
                if (ins.index >= nVars) { flag(WmlscCode.VariableIndex, pc, `${ins.name} variable ${ins.index}; the function has ${nVars}`); }
                break;
            case 'LOAD_CONST':
                if (ins.index >= nConst) { flag(WmlscCode.ConstantIndex, pc, `${ins.name} constant ${ins.index}; the unit has ${nConst}`); }
                break;
            case 'CALL':
                if (ins.index >= nFunc) { flag(WmlscCode.FunctionIndex, pc, `${ins.name} function ${ins.index}; the unit has ${nFunc}`); }
                break;
            case 'CALL_LIB':
                if (!libFunction(ins.lib, ins.index)) { flag(WmlscCode.LibraryFunction, pc, `library ${ins.lib} has no function ${ins.index}`); }
                break;
            case 'CALL_URL':
                if (!isString(ins.lib) || !isString(ins.index)) {
                    flag(WmlscCode.UrlConstant, pc, `${ins.name} names constants ${ins.lib} and ${ins.index}: both must be strings`);
                }
                break;
            case 'JUMP_FW': case 'TJUMP_FW': case 'JUMP_BW': case 'TJUMP_BW':
                if (ins.target < 0 || ins.target > code.length) { flag(WmlscCode.JumpRange, pc, `${ins.name} jumps to ${ins.target}, outside the function`); }
                else { jumps.push([pc, ins.target]); }
                break;
            }
            pc += ins.size;
        }
        for (const [at, target] of jumps) {
            if (!starts[target]) { flag(WmlscCode.JumpTarget, at, `the jump lands at ${target}, inside an instruction`); }
        }
    });
    return rep.list;
}

function hex(n: number): string {
    const s = n.toString(16).toUpperCase();
    return s.length < 2 ? '0' + s : s;
}
