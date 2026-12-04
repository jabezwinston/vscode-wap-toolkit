/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 14 CONTENT TYPES
 *
 * The WMLScript compiler: text/vnd.wap.wmlscript to
 * application/vnd.wap.wmlscriptc. It reports every error in the unit and
 * writes nothing when there is one (WMLScript: 6.1.5.1, 6.1.5.2, 6.4.1).
 *
 * `lenient` is a browser's "run anyway" for a script it fetched: it still
 * writes the code when every error is one the code can be generated past
 * (a literal out of range, a reserved word as a name, a duplicate, a call
 * with the wrong number of arguments...), as wap-browser-c does with
 * WMLS_STRICT 0. The errors are still reported.
 */

import { countErrors, Diagnostic, Reporter, sortDiagnostics, Span } from '../util/diag';
import { CompilationUnit } from './ast';
import { WmlsCode } from './codes';
import { DebugInfo, generate } from './codegen';
import { Comment, Token } from './lexer';
import { parse } from './parser';
import { Analysis, analyze } from './sema';
import { Unit, UnitSizes, writeUnit } from './unit';

export interface CompileOptions { lenient?: boolean; }

export interface CompileResult {
    /** The bytecode; undefined when there are errors (and, lenient, one the code cannot be generated past). */
    bytes?: Uint8Array;
    unit?: Unit;
    debug?: DebugInfo;
    sizes?: UnitSizes;
    /** Where each function of the unit is declared (its name), by index: for what is reported of the code (MEM warnings). */
    functionSpans?: Span[];
    diagnostics: Diagnostic[];
    errorCount: number;
}

/** Errors the code can still be generated past (for `lenient`). */
const TOLERABLE: { [code: string]: true } = {
    [WmlsCode.IntegerRange]: true, [WmlsCode.FloatRange]: true, [WmlsCode.BadNumber]: true, [WmlsCode.BadEscape]: true,
    [WmlsCode.ReservedWord]: true, [WmlsCode.PragmaAfterFunction]: true, [WmlsCode.InitializerAssignment]: true,
    [WmlsCode.NoExtern]: true, [WmlsCode.DuplicateFunction]: true, [WmlsCode.DuplicateParameter]: true,
    [WmlsCode.DuplicateVariable]: true, [WmlsCode.LocalArity]: true, [WmlsCode.LibArity]: true,
    [WmlsCode.DuplicateUnit]: true, [WmlsCode.TwoAccessPragmas]: true,
};

export interface Checked {
    ast: CompilationUnit;
    analysis: Analysis;
    tokens: Token[];
    comments: Comment[];
    reporter: Reporter;
}

/** Parse and check a unit: its tree, and every diagnostic but the code generator's. */
export function checkSource(source: string): Checked {
    const reporter = new Reporter();
    const { unit: ast, tokens, comments } = parse(source, reporter);
    const analysis = analyze(ast, reporter);
    return { ast, analysis, tokens, comments, reporter };
}

export function compileUnit(source: string, options: CompileOptions = {}): CompileResult {
    const { ast, analysis, reporter } = checkSource(source);
    const errors = reporter.list.filter((d) => d.severity === 'error');
    const blocked = errors.some((d) => !(options.lenient && TOLERABLE[d.code]));
    if (blocked || !analysis.functions.length) {
        const diagnostics = sortDiagnostics(reporter.list);
        return { diagnostics, errorCount: Math.max(1, countErrors(diagnostics)) };
    }
    const { unit, debug } = generate(ast, analysis, source, reporter);
    const diagnostics = sortDiagnostics(reporter.list);
    const errorCount = countErrors(diagnostics);
    if (errorCount > errors.length) { return { diagnostics, errorCount }; }   // the code generator's own: a limit
    const { bytes, sizes } = writeUnit(unit);
    const functionSpans = analysis.functions.map((f) => ({ start: f.decl.name.start, end: f.decl.name.end }));
    return { bytes, unit, debug, sizes, functionSpans, diagnostics, errorCount };
}
