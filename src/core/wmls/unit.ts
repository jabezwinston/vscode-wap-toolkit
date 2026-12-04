/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 9.2 WMLScript Bytecode
 *
 * A compilation unit in its binary form, read and written:
 *
 *   header    version (u8), CodeSize (mb_u_int32): the bytes that follow
 *   constants count, charset (a MIBenum), then each a type and its value
 *   pragmas   count, then each a type and constant indices
 *   functions count (u8), the name table (u8: index and name of each
 *             extern function), then each: arguments, locals, code size, code
 */

import { ByteReader, ByteWriter, isByteError, utf8DecodeStrict, utf8Encode } from '../util/bytes';
import { charsetByMib, decodeText } from '../util/charset';
import { Diagnostic, Reporter } from '../util/diag';
import { WmlscCode } from './codes';
import {
    CONST_EMPTY, CONST_EXT, CONST_FLOAT32, CONST_INT16, CONST_INT32, CONST_INT8, CONST_UTF8,
    PRAGMA_ACCESS_DOMAIN, PRAGMA_ACCESS_PATH, PRAGMA_UA_PROPERTY, PRAGMA_UA_PROPERTY_SCHEME,
} from './opcodes';

export interface Constant { type: number; value: number | string; }
export interface Pragma { type: number; indices: number[]; }
export interface UnitFunction {
    args: number;
    locals: number;
    code: Uint8Array;
    /** Its name in the function name table: extern functions only. */
    name?: string;
    /** Where its code starts in the unit's bytes (a read unit). */
    offset?: number;
}

export interface Unit {
    version: number;
    /** WMLScript: 9.4 Constant Pool: the MIBenum of the external strings' charset. */
    charset: number;
    constants: Constant[];
    pragmas: Pragma[];
    functions: UnitFunction[];
    names: Array<{ index: number; name: string }>;
    /** A read unit: its CodeSize, the bytes after CodeSize, and those left after the last function. */
    codeSize?: number;
    contentSize?: number;
    trailing?: number;
}

export interface ReadResult {
    unit?: Unit;
    diagnostics: Diagnostic[];
}

/** WMLScript: 9.4.1 Constants: what each type is called in messages and the disassembly. */
export const CONSTANT_TYPES = ['INT8', 'INT16', 'INT32', 'FLOAT32', 'UTF8_STRING', 'EMPTY_STRING', 'EXT_STRING'];

/** The unit in `bytes`, or why it cannot be read. */
export function readUnit(bytes: Uint8Array): ReadResult {
    const rep = new Reporter(true);
    const r = new ByteReader(bytes);
    let what = 'the header';
    try {
        const version = r.u8('the version');
        const codeSize = r.mbUint32('the CodeSize');
        const contentSize = r.remaining;
        what = 'the constant pool';
        const count = r.mbUint32('the number of constants');
        const charsetAt = r.pos;
        const charset = r.mbUint32('the charset');
        let extCharset = charsetByMib(charset);
        const constants: Constant[] = [];
        for (let i = 0; i < count; i++) {
            const at = r.pos;
            const type = r.u8(`the type of constant ${i}`);
            switch (type) {
            case CONST_INT8: constants.push({ type, value: r.i8(`constant ${i}`) }); break;
            case CONST_INT16: constants.push({ type, value: r.i16(`constant ${i}`) }); break;
            case CONST_INT32: constants.push({ type, value: r.i32(`constant ${i}`) }); break;
            case CONST_FLOAT32: constants.push({ type, value: r.f32(`constant ${i}`) }); break;
            case CONST_EMPTY: constants.push({ type, value: '' }); break;
            case CONST_UTF8: {
                const len = r.mbUint32(`the length of constant ${i}`);
                const start = r.pos;
                const b = r.take(len, `constant ${i}`);
                let s = utf8DecodeStrict(b);
                if (s === null) {
                    rep.report(WmlscCode.BadString, start, start + len, `constant ${i} is not well-formed UTF-8`);
                    s = decodeText(b, 'utf-8');
                }
                constants.push({ type, value: s });
                break;
            }
            case CONST_EXT: {
                const len = r.mbUint32(`the length of constant ${i}`);
                if (!extCharset) {
                    rep.report(WmlscCode.Charset, charsetAt, charsetAt + 1, `charset ${charset} is not one this toolkit knows`);
                    extCharset = 'utf-8';
                }
                constants.push({ type, value: decodeText(r.take(len, `constant ${i}`), extCharset) });
                break;
            }
            default:
                rep.report(WmlscCode.ConstantType, at, at + 1, `constant ${i} has type ${type}: the types are 0 to 6`);
                return { diagnostics: rep.list };
            }
        }
        what = 'the pragma pool';
        const npragmas = r.mbUint32('the number of pragmas');
        const pragmas: Pragma[] = [];
        for (let i = 0; i < npragmas; i++) {
            const at = r.pos;
            const type = r.u8(`the type of pragma ${i}`);
            const n = type === PRAGMA_ACCESS_DOMAIN || type === PRAGMA_ACCESS_PATH ? 1 : type === PRAGMA_UA_PROPERTY ? 2
                : type === PRAGMA_UA_PROPERTY_SCHEME ? 3 : 0;
            if (!n) {
                rep.report(WmlscCode.PragmaType, at, at + 1, `pragma ${i} has type ${type}: the types are 0 to 3`);
                return { diagnostics: rep.list };
            }
            const indices: number[] = [];
            for (let k = 0; k < n; k++) { indices.push(r.mbUint32(`pragma ${i}`)); }
            pragmas.push({ type, indices });
        }
        what = 'the function pool';
        const nfunctions = r.u8('the number of functions');
        const nnames = r.u8('the number of function names');
        const names: Array<{ index: number; name: string }> = [];
        for (let i = 0; i < nnames; i++) {
            const index = r.u8(`function name ${i}`);
            const len = r.u8(`function name ${i}`);
            names.push({ index, name: decodeText(r.take(len, `function name ${i}`), 'utf-8') });
        }
        const functions: UnitFunction[] = [];
        for (let i = 0; i < nfunctions; i++) {
            const args = r.u8(`function ${i}`);
            const locals = r.u8(`function ${i}`);
            const size = r.mbUint32(`the code size of function ${i}`);
            const offset = r.pos;
            const code = new Uint8Array(r.take(size, `the code of function ${i}`));
            functions.push({ args, locals, code, offset });
        }
        for (const n of names) { if (n.index < functions.length) { functions[n.index].name = n.name; } }
        return {
            unit: { version, charset, constants, pragmas, functions, names, codeSize, contentSize, trailing: r.remaining },
            diagnostics: rep.list,
        };
    } catch (e) {
        if (!isByteError(e)) { throw e; }
        rep.report(WmlscCode.Truncated, e.offset, bytes.length, `the unit ends inside ${what}: ${e.message}`);
        return { diagnostics: rep.list };
    }
}

export interface UnitSizes { header: number; constants: number; pragmas: number; functions: number; total: number; }

/** WMLScript: 9.3 Bytecode Header: the unit as bytes, and the size of each part. */
export function writeUnit(unit: Unit): { bytes: Uint8Array; sizes: UnitSizes } {
    const body = new ByteWriter(256);
    body.mbUint32(unit.constants.length).mbUint32(unit.charset);
    for (const c of unit.constants) {
        body.u8(c.type);
        switch (c.type) {
        case CONST_INT8: body.u8((c.value as number) & 0xFF); break;
        case CONST_INT16: body.u16((c.value as number) & 0xFFFF); break;
        case CONST_INT32: body.u32((c.value as number) >>> 0); break;
        case CONST_FLOAT32: body.f32(c.value as number); break;
        case CONST_EMPTY: break;
        default: {
            const b = utf8Encode(String(c.value));
            body.mbUint32(b.length).bytes(b);
        }
        }
    }
    const constants = body.length;
    body.mbUint32(unit.pragmas.length);
    for (const p of unit.pragmas) {
        body.u8(p.type);
        for (const i of p.indices) { body.mbUint32(i); }
    }
    const pragmas = body.length - constants;
    body.u8(unit.functions.length).u8(unit.names.length);
    for (const n of unit.names) {
        const b = utf8Encode(n.name);
        body.u8(n.index).u8(b.length).bytes(b);
    }
    for (const f of unit.functions) {
        body.u8(f.args).u8(f.locals).mbUint32(f.code.length).bytes(f.code);
    }
    const functions = body.length - constants - pragmas;
    const content = body.toBytes();
    const head = new ByteWriter(8);
    head.u8(unit.version).mbUint32(content.length);
    const headBytes = head.toBytes();
    const out = new ByteWriter(headBytes.length + content.length);
    out.bytes(headBytes).bytes(content);
    return {
        bytes: out.toBytes(),
        sizes: { header: headBytes.length, constants, pragmas, functions, total: headBytes.length + content.length },
    };
}
