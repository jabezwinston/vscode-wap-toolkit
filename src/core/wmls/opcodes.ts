/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 10 WMLSCRIPT INSTRUCTION SET
 *
 * The instructions and their encodings, read in one place (decodeAt) for
 * the verifier, the disassembler and the debugger; the VM decodes inline.
 *
 *   00xxxxxx  0x01-0x3C   an opcode, its operands in the bytes after it
 *   010xpppp  0x40-0x5F   STORE_VAR_S, LOAD_CONST_S: a 4-bit operand
 *   011xxppp  0x60-0x77   CALL_S, CALL_LIB_S (a library byte follows),
 *                         INCR_VAR_S: a 3-bit operand; 0x78-0x7F reserved
 *   1xxppppp  0x80-0xFF   JUMP_FW_S, JUMP_BW_S, TJUMP_FW_S, LOAD_VAR_S:
 *                         a 5-bit operand
 *
 * A forward jump's offset counts from the end of the instruction, a
 * backward one's from its start (WMLScript: 10.5.1).
 */

/** WMLScript: 9.3 Bytecode Header: the version this toolkit writes and runs (1.1). */
export const VERSION_1_1 = 0x01;

/** WMLScript: 9.4.1 Constants */
export const CONST_INT8 = 0, CONST_INT16 = 1, CONST_INT32 = 2, CONST_FLOAT32 = 3,
    CONST_UTF8 = 4, CONST_EMPTY = 5, CONST_EXT = 6;

/** WMLScript: 9.5.1 Pragmas */
export const PRAGMA_ACCESS_DOMAIN = 0, PRAGMA_ACCESS_PATH = 1, PRAGMA_UA_PROPERTY = 2, PRAGMA_UA_PROPERTY_SCHEME = 3;

export const OP = {
    JUMP_FW: 0x01, JUMP_FW_W: 0x02, JUMP_BW: 0x03, JUMP_BW_W: 0x04,
    TJUMP_FW: 0x05, TJUMP_FW_W: 0x06, TJUMP_BW: 0x07, TJUMP_BW_W: 0x08,
    CALL: 0x09, CALL_LIB: 0x0A, CALL_LIB_W: 0x0B, CALL_URL: 0x0C, CALL_URL_W: 0x0D,
    LOAD_VAR: 0x0E, STORE_VAR: 0x0F, INCR_VAR: 0x10, DECR_VAR: 0x11,
    LOAD_CONST: 0x12, LOAD_CONST_W: 0x13,
    CONST_0: 0x14, CONST_1: 0x15, CONST_M1: 0x16, CONST_ES: 0x17, CONST_INVALID: 0x18,
    CONST_TRUE: 0x19, CONST_FALSE: 0x1A,
    INCR: 0x1B, DECR: 0x1C, ADD_ASG: 0x1D, SUB_ASG: 0x1E, UMINUS: 0x1F,
    ADD: 0x20, SUB: 0x21, MUL: 0x22, DIV: 0x23, IDIV: 0x24, REM: 0x25,
    B_AND: 0x26, B_OR: 0x27, B_XOR: 0x28, B_NOT: 0x29, B_LSHIFT: 0x2A, B_RSSHIFT: 0x2B, B_RSZSHIFT: 0x2C,
    EQ: 0x2D, LE: 0x2E, LT: 0x2F, GE: 0x30, GT: 0x31, NE: 0x32,
    NOT: 0x33, SCAND: 0x34, SCOR: 0x35, TOBOOL: 0x36, POP: 0x37,
    TYPEOF: 0x38, ISVALID: 0x39, RETURN: 0x3A, RETURN_ES: 0x3B, DEBUG: 0x3C,

    STORE_VAR_S: 0x40, LOAD_CONST_S: 0x50, CALL_S: 0x60, CALL_LIB_S: 0x68, INCR_VAR_S: 0x70,
    JUMP_FW_S: 0x80, JUMP_BW_S: 0xA0, TJUMP_FW_S: 0xC0, LOAD_VAR_S: 0xE0,
};

/** The operands of an opcode in 0x01-0x3C, in the order they follow it. */
type Layout = '' | 'u8' | 'u16' | 'f8l8' | 'f8l16' | 'u8u8u8' | 'u16u16u8';

const LAYOUT: { [op: number]: Layout } = {};
const NAMES: { [op: number]: string } = {};
(function () {
    const layouts: { [name: string]: Layout } = {
        JUMP_FW: 'u8', JUMP_FW_W: 'u16', JUMP_BW: 'u8', JUMP_BW_W: 'u16',
        TJUMP_FW: 'u8', TJUMP_FW_W: 'u16', TJUMP_BW: 'u8', TJUMP_BW_W: 'u16',
        CALL: 'u8', CALL_LIB: 'f8l8', CALL_LIB_W: 'f8l16', CALL_URL: 'u8u8u8', CALL_URL_W: 'u16u16u8',
        LOAD_VAR: 'u8', STORE_VAR: 'u8', INCR_VAR: 'u8', DECR_VAR: 'u8', LOAD_CONST: 'u8', LOAD_CONST_W: 'u16',
        ADD_ASG: 'u8', SUB_ASG: 'u8',
    };
    const ops = OP as { [name: string]: number };
    for (const name of Object.keys(ops)) {
        const code = ops[name];
        if (code > 0x3C) { continue; }
        NAMES[code] = name;
        LAYOUT[code] = layouts[name] || '';
    }
}());

/** The name of an opcode in 0x01-0x3C, or undefined. */
export function opcodeName(op: number): string | undefined {
    return NAMES[op];
}

/** What an instruction does, whatever its encoding (JUMP_FW_S, JUMP_FW and JUMP_FW_W are all 'JUMP_FW'). */
export type Kind = 'JUMP_FW' | 'JUMP_BW' | 'TJUMP_FW' | 'TJUMP_BW' | 'CALL' | 'CALL_LIB' | 'CALL_URL' |
    'LOAD_VAR' | 'STORE_VAR' | 'INCR_VAR' | 'DECR_VAR' | 'ADD_ASG' | 'SUB_ASG' | 'LOAD_CONST' | 'OP';

/** One decoded instruction. */
export interface Instruction {
    /** Offset of its first byte in the function's code. */
    at: number;
    size: number;
    /** The mnemonic of this encoding: "LOAD_VAR_S", "CALL_LIB_W", "ADD". */
    name: string;
    kind: Kind;
    /** The opcode byte; for an operator, what it does. */
    op: number;
    /** Variable, constant, local function or library function index; jump offset. */
    index: number;
    /** CALL_LIB: the library; CALL_URL: the URL constant. */
    lib: number;
    /** CALL_URL: the argument count. */
    args: number;
    /** A jump's target offset in the function's code. */
    target: number;
    /** The opcode is not one WMLScript defines. */
    unknown?: boolean;
    /** The code ends before the operands do. */
    truncated?: boolean;
}

const PACKED: Array<[number, number, string, Kind, number]> = [
    // first byte, last byte, mnemonic, kind, operand mask
    [0x40, 0x4F, 'STORE_VAR_S', 'STORE_VAR', 0x0F],
    [0x50, 0x5F, 'LOAD_CONST_S', 'LOAD_CONST', 0x0F],
    [0x60, 0x67, 'CALL_S', 'CALL', 0x07],
    [0x68, 0x6F, 'CALL_LIB_S', 'CALL_LIB', 0x07],
    [0x70, 0x77, 'INCR_VAR_S', 'INCR_VAR', 0x07],
    [0x80, 0x9F, 'JUMP_FW_S', 'JUMP_FW', 0x1F],
    [0xA0, 0xBF, 'JUMP_BW_S', 'JUMP_BW', 0x1F],
    [0xC0, 0xDF, 'TJUMP_FW_S', 'TJUMP_FW', 0x1F],
    [0xE0, 0xFF, 'LOAD_VAR_S', 'LOAD_VAR', 0x1F],
];

const KIND_OF: { [name: string]: Kind } = {
    JUMP_FW: 'JUMP_FW', JUMP_FW_W: 'JUMP_FW', JUMP_BW: 'JUMP_BW', JUMP_BW_W: 'JUMP_BW',
    TJUMP_FW: 'TJUMP_FW', TJUMP_FW_W: 'TJUMP_FW', TJUMP_BW: 'TJUMP_BW', TJUMP_BW_W: 'TJUMP_BW',
    CALL: 'CALL', CALL_LIB: 'CALL_LIB', CALL_LIB_W: 'CALL_LIB', CALL_URL: 'CALL_URL', CALL_URL_W: 'CALL_URL',
    LOAD_VAR: 'LOAD_VAR', STORE_VAR: 'STORE_VAR', INCR_VAR: 'INCR_VAR', DECR_VAR: 'DECR_VAR',
    ADD_ASG: 'ADD_ASG', SUB_ASG: 'SUB_ASG', LOAD_CONST: 'LOAD_CONST', LOAD_CONST_W: 'LOAD_CONST',
};

/** The instruction at `at` of `code` (WMLScript: 10.5 Instructions). */
export function decodeAt(code: ArrayLike<number>, at: number): Instruction {
    const byte = code[at];
    const ins: Instruction = { at, size: 1, name: '', kind: 'OP', op: byte, index: 0, lib: 0, args: 0, target: -1 };
    if (byte >= 0x40) {
        for (const [lo, hi, name, kind, mask] of PACKED) {
            if (byte < lo || byte > hi) { continue; }
            ins.name = name;
            ins.kind = kind;
            ins.index = byte & mask;
            if (kind === 'CALL_LIB') {
                if (at + 1 >= code.length) { ins.truncated = true; } else { ins.lib = code[at + 1]; ins.size = 2; }
            }
            jumpTarget(ins);
            return ins;
        }
        ins.name = 'RESERVED_' + hex2(byte);
        ins.unknown = true;
        return ins;
    }
    const name = NAMES[byte];
    if (!name) { ins.name = 'RESERVED_' + hex2(byte); ins.unknown = true; return ins; }
    ins.name = name;
    ins.kind = KIND_OF[name] || 'OP';
    const layout = LAYOUT[byte];
    const need = layout === '' ? 0 : layout === 'u8' ? 1 : layout === 'u16' || layout === 'f8l8' ? 2
        : layout === 'f8l16' || layout === 'u8u8u8' ? 3 : 5;
    if (at + 1 + need > code.length) { ins.truncated = true; return ins; }
    ins.size = 1 + need;
    const b = (k: number) => code[at + 1 + k];
    switch (layout) {
    case 'u8': ins.index = b(0); break;
    case 'u16': ins.index = (b(0) << 8) | b(1); break;
    case 'f8l8': ins.index = b(0); ins.lib = b(1); break;
    case 'f8l16': ins.index = b(0); ins.lib = (b(1) << 8) | b(2); break;
    case 'u8u8u8': ins.lib = b(0); ins.index = b(1); ins.args = b(2); break;
    case 'u16u16u8': ins.lib = (b(0) << 8) | b(1); ins.index = (b(2) << 8) | b(3); ins.args = b(4); break;
    }
    jumpTarget(ins);
    return ins;
}

function jumpTarget(ins: Instruction): void {
    if (ins.kind === 'JUMP_FW' || ins.kind === 'TJUMP_FW') { ins.target = ins.at + ins.size + ins.index; }
    else if (ins.kind === 'JUMP_BW' || ins.kind === 'TJUMP_BW') { ins.target = ins.at - ins.index; }
}

function hex2(n: number): string {
    const s = n.toString(16).toUpperCase();
    return s.length < 2 ? '0' + s : s;
}

/** WMLScript: 6.2.4 Variable Type: what typeof gives for each type. */
export const TYPE_INTEGER = 0, TYPE_FLOAT = 1, TYPE_STRING = 2, TYPE_BOOLEAN = 3, TYPE_INVALID = 4;
