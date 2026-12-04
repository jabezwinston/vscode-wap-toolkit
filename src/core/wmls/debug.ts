/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 10.5.12.1 Instruction: DEBUG
 *
 * Source lines and bytecode offsets, both ways, from the compiler's line
 * maps (or the disassembly's, for a unit with no source), and the step
 * rules a debugger follows. Shared by every host that debugs on the VM.
 */

import { LineEntry } from './codegen';

export interface Location { fn: number; pc: number; line: number; }

/**
 * Where a breakpoint on `line` stops: the first instruction of a statement
 * on that line, else of the next line that has one (the breakpoint moves
 * down to it), or undefined.
 */
export function lineToPc(lineMaps: LineEntry[][], line: number): Location | undefined {
    let exact: Location | undefined;
    let next: Location | undefined;
    lineMaps.forEach((map, fn) => {
        for (const e of map) {
            if (e.line === line) {
                if (!exact || e.pc < exact.pc) { exact = { fn, pc: e.pc, line }; }
            } else if (e.line > line && (!next || e.line < next.line || (e.line === next.line && e.pc < next.pc))) {
                next = { fn, pc: e.pc, line: e.line };
            }
        }
    });
    return exact || next;
}

/** The source line of the instruction at `pc` of function `fn` (0: not known). */
export function pcToLine(lineMaps: LineEntry[][], fn: number, pc: number): number {
    const map = lineMaps[fn];
    if (!map || !map.length) { return 0; }
    let line = map[0].line;
    for (const e of map) {
        if (e.pc <= pc) { line = e.line; } else { break; }
    }
    return line;
}

export type StepMode = 'run' | 'in' | 'over' | 'out';

/**
 * Whether a debugger stepping by `mode` from a pause at (`line`, `depth`)
 * stops before an instruction at (`atLine`, `atDepth`).
 */
export function stepStops(mode: StepMode, line: number, depth: number, atLine: number, atDepth: number): boolean {
    switch (mode) {
    case 'in': return atLine !== line || atDepth !== depth;
    case 'over': return atDepth < depth || (atDepth === depth && atLine !== line);
    case 'out': return atDepth < depth;
    default: return false;
    }
}
