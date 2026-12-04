/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 10.5 Instructions
 *
 * A unit as assembly text: the pools, then each function, one instruction
 * per line. lineMaps gives each instruction's line, so the debugger can
 * break on and step through a unit that has no source.
 */

import { libraryById, libFunction } from './libtable';
import { CONST_EMPTY, CONST_EXT, CONST_FLOAT32, CONST_UTF8, decodeAt, Instruction } from './opcodes';
import { CONSTANT_TYPES, Constant, Unit } from './unit';
import { formatFloat } from './values';

export interface DisasmLine { pc: number; line: number; }

/** Names the compiler knew, when the unit was compiled here: they comment the listing. */
export interface DisasmNames { funcNames?: string[]; varNames?: string[][]; }

const PRAGMAS = ['AccessDomain', 'AccessPath', 'UserAgentProperty', 'UserAgentPropertyScheme'];

export function formatConstant(c: Constant): string {
    switch (c.type) {
    case CONST_FLOAT32: return formatFloat(c.value as number);
    case CONST_UTF8: case CONST_EXT: case CONST_EMPTY: return JSON.stringify(String(c.value));
    default: return String(c.value);
    }
}

function pad(s: string, n: number, left = false): string {
    while (s.length < n) { s = left ? '0' + s : s + ' '; }
    return s;
}

function hex2(n: number): string { return pad(n.toString(16), 2, true); }

/** An instruction's operands and a comment, as the listing shows them. */
export function describeInstruction(ins: Instruction, unit: Unit, fi: number, names: DisasmNames = {}): { operands: string; comment: string } {
    const constant = (i: number) => (i < unit.constants.length ? formatConstant(unit.constants[i]) : '');
    const fname = (i: number) => (names.funcNames && names.funcNames[i]) || (unit.functions[i] && unit.functions[i].name) || '';
    switch (ins.kind) {
    case 'JUMP_FW': case 'JUMP_BW': case 'TJUMP_FW': case 'TJUMP_BW':
        return { operands: String(ins.index), comment: `to ${pad(String(ins.target), 4, true)}` };
    case 'CALL':
        return { operands: `func[${ins.index}]`, comment: fname(ins.index) };
    case 'CALL_LIB': {
        const f = libFunction(ins.lib, ins.index);
        const lib = libraryById(ins.lib);
        return { operands: f ? `${lib!.name}.${f.name}(${f.params.length} args)` : `Lib${ins.lib}.func${ins.index}`, comment: '' };
    }
    case 'CALL_URL':
        return { operands: `const[${ins.lib}]#const[${ins.index}](${ins.args} args)`, comment: `${constant(ins.lib)}#${constant(ins.index)}` };
    case 'LOAD_VAR': case 'STORE_VAR': case 'INCR_VAR': case 'DECR_VAR': case 'ADD_ASG': case 'SUB_ASG': {
        const v = names.varNames && names.varNames[fi] ? names.varNames[fi][ins.index] : undefined;
        return { operands: `var[${ins.index}]`, comment: v || '' };
    }
    case 'LOAD_CONST':
        return { operands: `const[${ins.index}]`, comment: constant(ins.index) };
    default:
        return { operands: '', comment: '' };
    }
}

export function disassemble(unit: Unit, names: DisasmNames = {}): { text: string; lineMaps: DisasmLine[][] } {
    const lines: string[] = [];
    const lineMaps: DisasmLine[][] = [];
    if (unit.constants.length) {
        lines.push('; === Constant Pool ===');
        unit.constants.forEach((c, i) => lines.push(`; const[${i}] ${CONSTANT_TYPES[c.type] || 'UNKNOWN'} = ${formatConstant(c)}`));
        lines.push('');
    }
    if (unit.pragmas.length) {
        lines.push('; === Pragmas ===');
        for (const p of unit.pragmas) {
            const vals = p.indices.map((i) => (i < unit.constants.length ? formatConstant(unit.constants[i]) : `const[${i}]`));
            lines.push(`; ${PRAGMAS[p.type] || 'Unknown'}: ${vals.join(', ')}`);
        }
        lines.push('');
    }
    unit.functions.forEach((fn, fi) => {
        const name = fn.name || (names.funcNames && names.funcNames[fi]) || `function_${fi}`;
        lines.push(`; === ${fn.name ? 'extern ' : ''}function ${name}(${fn.args} args, ${fn.locals} locals) ===`);
        const map: DisasmLine[] = [];
        for (let pc = 0; pc < fn.code.length;) {
            const ins = decodeAt(fn.code, pc);
            const size = ins.unknown || ins.truncated ? fn.code.length - pc : ins.size;
            const bytes: string[] = [];
            for (let k = 0; k < Math.min(size, 6); k++) { bytes.push(hex2(fn.code[pc + k])); }
            const d = ins.unknown || ins.truncated ? { operands: '', comment: ins.truncated ? 'cut short' : 'not an instruction' }
                : describeInstruction(ins, unit, fi, names);
            map.push({ pc, line: lines.length + 1 });
            lines.push(`  ${pad(String(pc), 4, true)}  ${pad(bytes.join(' '), 17)} ${ins.name}${d.operands ? ' ' + d.operands : ''}${d.comment ? '  ; ' + d.comment : ''}`);
            pc += size;
        }
        lineMaps.push(map);
        lines.push('');
    });
    return { text: lines.join('\n'), lineMaps };
}
