/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * The toolchain as plain calls that throw, for the hosts that show the
 * result rather than its diagnostics: out/api.js (the command line, the
 * test servers) and the page runtime's WapRuntime.tools (WAP-Browser-
 * Android's View Source). A refusal's message holds every error, printed
 * as the compilers print them.
 */

import { Diagnostic, formatReport } from './util/diag';
import { compileUnit } from './wmls/compile';
import { readUnit, Unit } from './wmls/unit';
import { disassemble } from './wmls/disasm';
import { encodeDeck } from './wbxml/encode';
import { decodeWbxml } from './wbxml/decode';
import { layoutDeck } from './wml/layout';

/** The errors of a refused unit or deck, as the compiler prints them. */
function refusal(diagnostics: Diagnostic[], source: string, what: string, file: string): string {
    const errors = diagnostics.filter((d) => d.severity === 'error');
    return `${what}: ${errors.length} error${errors.length === 1 ? '' : 's'}\n` + formatReport(errors, file, source);
}

/**
 * WMLScript source → bytecode. Throws when the unit has any error;
 * `strict: false` (a browser's "Run anyway") writes the code past the
 * errors it can.
 */
export function compileWmls(source: string, options: { strict?: boolean } = {}): Uint8Array {
    const r = compileUnit(source, { lenient: options.strict === false });
    if (!r.bytes) { throw new Error(refusal(r.diagnostics, source, 'the unit is refused', 'unit.wmls')); }
    return r.bytes;
}

/** Bytecode → a unit (WMLScript: 9). Throws when it cannot be read. */
export function decodeWmlsc(bytes: ArrayLike<number>): Unit {
    const r = readUnit(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>));
    if (!r.unit) {
        const e = r.diagnostics.filter((d) => d.severity === 'error')[0];
        throw new Error(e ? `${e.message} (offset ${e.start})` : 'not a WMLScript unit');
    }
    return r.unit;
}

/** A unit (or its bytes) as assembly text (WMLScript: 10). */
export function disassembleWmlsc(unit: Unit | ArrayLike<number>): string {
    return disassemble(isUnit(unit) ? unit : decodeWmlsc(unit)).text;
}

function isUnit(u: Unit | ArrayLike<number>): u is Unit {
    return !!(u as Unit).functions && !!(u as Unit).constants;
}

/** WML text → WBXML (WML 1.3: 14). Throws when the deck has any error. */
export function encodeWml(wml: string): Uint8Array {
    const r = encodeDeck(wml, { advice: false });
    if (!r.bytes) { throw new Error(refusal(r.diagnostics, wml, 'the deck is refused', 'deck')); }
    return r.bytes;
}

/**
 * WBXML → WML text; `charset` is the transport's, when the document names
 * none. A document cut short gives what was read; one with no root element
 * throws ("Unexpected end of WBXML data" when it ends early).
 */
export function decodeWml(bytes: ArrayLike<number>, charset?: string): string {
    const r = decodeWbxml(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>), charset);
    if (!r.doc.root) {
        const first = r.diagnostics.filter((d) => d.severity === 'error')[0];
        throw new Error(first ? first.message : 'WBXML decode failed: no root element');
    }
    return layoutDeck(r.doc);
}
