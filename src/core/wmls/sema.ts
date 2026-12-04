/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 6 WMLSCRIPT CORE
 *
 * What the grammar does not say: names declared once and before use,
 * calls that resolve, with the right number of arguments, loops around
 * break and continue, pragmas that agree, and the limits of the bytecode
 * (WMLScript: 9.7). It also numbers what the code generator needs: the
 * functions, and each function's parameters and variables.
 */

import { Reporter } from '../util/diag';
import { lowerAscii } from '../util/chars';
import * as A from './ast';
import { WmlsCode } from './codes';
import { isReservedWord } from './lexer';
import { CONSOLE_LIB, findLibFunction, Library, libraryByName, LIBRARIES, signature } from './libtable';

export interface FunctionInfo {
    decl: A.FunctionDecl;
    index: number;
    /** Variable slots: the parameters, then the variables in the order declared. */
    slots: { [name: string]: number };
    names: string[];
}

export interface Analysis {
    functions: FunctionInfo[];
    byName: { [name: string]: FunctionInfo };
    units: { [alias: string]: A.UrlPragma };
}

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** The closest name in `names` to `name`, if it differs only in case or by one or two edits. */
export function closest(name: string, names: string[]): string | undefined {
    const low = lowerAscii(name);
    let best: string | undefined;
    let bestD = 3;
    for (const n of names) {
        if (lowerAscii(n) === low) { return n; }
        const d = distance(low, lowerAscii(n));
        if (d < bestD) { best = n; bestD = d; }
    }
    return bestD <= (name.length > 4 ? 2 : 1) ? best : undefined;
}

function distance(a: string, b: string): number {
    if (Math.abs(a.length - b.length) > 2) { return 3; }
    let prev: number[] = [];
    for (let j = 0; j <= b.length; j++) { prev.push(j); }
    for (let i = 1; i <= a.length; i++) {
        const cur = [i];
        for (let j = 1; j <= b.length; j++) {
            cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)));
        }
        prev = cur;
    }
    return prev[b.length];
}

export function analyze(unit: A.CompilationUnit, rep: Reporter): Analysis {
    const units: { [alias: string]: A.UrlPragma } = {};
    let access: A.AccessPragma | undefined;
    for (const p of unit.pragmas) {
        if (p.k === 'url') {
            if (has(units, p.name.name)) {
                rep.report(WmlsCode.DuplicateUnit, p.name.start, p.name.end, `"${p.name.name}" is already a unit's name`, {
                    related: [{ start: units[p.name.name].name.start, end: units[p.name.name].name.end, message: 'first declared here' }],
                });
            } else {
                units[p.name.name] = p;
            }
        } else if (p.k === 'access') {
            if (access) {
                rep.report(WmlsCode.TwoAccessPragmas, p.start, p.end, 'a second "use access" pragma', {
                    related: [{ start: access.start, end: access.end, message: 'the first one' }],
                });
            } else {
                access = p;
            }
        } else if (p.meta !== 'user agent') {
            rep.report(WmlsCode.MetaNotEncoded, p.start, p.end, `"use meta ${p.meta}" is not written to the bytecode`);
        }
    }

    const functions: FunctionInfo[] = [];
    const byName: { [name: string]: FunctionInfo } = {};
    for (const decl of unit.functions) {
        const info: FunctionInfo = { decl, index: functions.length, slots: {}, names: [] };
        if (has(byName, decl.name.name)) {
            const first = byName[decl.name.name].decl.name;
            rep.report(WmlsCode.DuplicateFunction, decl.name.start, decl.name.end, `function "${decl.name.name}" is declared twice`, {
                related: [{ start: first.start, end: first.end, message: 'first declared here' }],
            });
        } else {
            byName[decl.name.name] = info;
        }
        if (decl.name.name.length > 255) {
            rep.report(WmlsCode.Limit, decl.name.start, decl.name.end, 'a function name is at most 255 characters');
        }
        functions.push(info);
    }
    if (functions.length > 255) {
        const f = unit.functions[255];
        rep.report(WmlsCode.Limit, f.name.start, f.name.end, `${functions.length} functions: a unit holds at most 255`);
    }
    if (functions.length && !unit.functions.some((f) => f.extern)) {
        const f = unit.functions[0];
        rep.report(WmlsCode.NoExtern, f.start, f.name.end, 'no function is "extern": nothing can call into this unit');
    }
    for (const info of functions) {
        new FunctionChecker(info, byName, units, rep).check();
    }
    return { functions, byName, units };
}

interface VarState { decl: A.Ident; read: boolean; }

class FunctionChecker {
    private declared: { [name: string]: VarState } = {};
    /** Every variable the function declares anywhere, to tell "not yet" from "never". */
    private later: { [name: string]: A.Ident } = {};
    private loops = 0;

    constructor(private readonly info: FunctionInfo, private readonly byName: { [name: string]: FunctionInfo },
                private readonly units: { [alias: string]: A.UrlPragma }, private readonly rep: Reporter) {}

    check(): void {
        const { decl } = this.info;
        decl.params.forEach((p, i) => {
            if (has(this.declared, p.name)) {
                this.rep.report(WmlsCode.DuplicateParameter, p.start, p.end, `parameter "${p.name}" is declared twice`);
                this.slot(`${p.name}\u0000${i}`);   // its argument still has a slot
                return;
            }
            this.declared[p.name] = { decl: p, read: true };
            this.slot(p.name);
        });
        if (decl.params.length > 255) {
            this.rep.report(WmlsCode.Limit, decl.name.start, decl.name.end, `${decl.params.length} parameters: a function takes at most 255`);
        }
        this.collect(decl.body);
        this.statement(decl.body);
        const locals = this.info.names.length - decl.params.length;
        if (locals > 255 || this.info.names.length > 256) {
            this.rep.report(WmlsCode.Limit, decl.name.start, decl.name.end,
                `${decl.params.length} parameters and ${locals} variables: a function has at most 255 variables, 256 with its parameters`);
        }
        for (const name of Object.keys(this.declared)) {
            const v = this.declared[name];
            if (!v.read) {
                this.rep.report(WmlsCode.NeverUsed, v.decl.start, v.decl.end, `variable "${name}" is never read`);
            }
        }
    }

    private slot(name: string): void {
        if (!has(this.info.slots, name)) {
            this.info.slots[name] = this.info.names.length;
            this.info.names.push(name);
        }
    }

    private collect(s: A.Statement): void {
        switch (s.k) {
        case 'var': for (const d of s.decls) { if (!has(this.later, d.name.name)) { this.later[d.name.name] = d.name; } } break;
        case 'block': for (const b of s.body) { this.collect(b); } break;
        case 'if': this.collect(s.then); if (s.else) { this.collect(s.else); } break;
        case 'while': this.collect(s.body); break;
        case 'for': if (s.init && s.init.k === 'var') { this.collect(s.init); } this.collect(s.body); break;
        }
    }

    // ── statements ─────────────────────────────────────────────────────────

    /** Returns whether control can go past the statement. */
    private statement(s: A.Statement): boolean {
        switch (s.k) {
        case 'block': {
            let live = true;
            let warned = false;
            for (const b of s.body) {
                if (!live && !warned && b.k !== 'empty') {
                    this.rep.report(WmlsCode.Unreachable, b.start, b.end, 'this statement is never reached');
                    warned = true;
                }
                if (!this.statement(b)) { live = false; }
            }
            return live;
        }
        case 'var':
            this.vars(s);
            return true;
        case 'expr':
            this.expr(s.expr);
            return true;
        case 'if': {
            this.expr(s.test);
            const a = this.statement(s.then);
            const b = s.else ? this.statement(s.else) : true;
            return a || b;
        }
        case 'while':
            this.expr(s.test);
            this.loop(s.body);
            return true;
        case 'for':
            if (s.init) { if (s.init.k === 'var') { this.vars(s.init); } else { this.expr(s.init); } }
            if (s.test) { this.expr(s.test); }
            if (s.update) { this.expr(s.update); }
            this.loop(s.body);
            return true;
        case 'break': case 'continue':
            if (!this.loops) {
                this.rep.report(s.k === 'break' ? WmlsCode.BreakOutsideLoop : WmlsCode.ContinueOutsideLoop,
                    s.start, s.end, `"${s.k}" is not inside a while or for loop`);
            }
            return false;
        case 'return':
            if (s.value) { this.expr(s.value); }
            return false;
        default:
            return true;
        }
    }

    private loop(body: A.Statement): void {
        this.loops++;
        this.statement(body);
        this.loops--;
    }

    private vars(s: A.VarStatement): void {
        for (const d of s.decls) {
            if (d.init) { this.expr(d.init); }
            const name = d.name.name;
            if (has(this.declared, name)) {
                const first = this.declared[name].decl;
                const param = this.info.decl.params.some((p) => p === first);
                this.rep.report(WmlsCode.DuplicateVariable, d.name.start, d.name.end,
                    `"${name}" is already declared in this function${param ? ', as a parameter' : ''}`,
                    { related: [{ start: first.start, end: first.end, message: 'declared here' }] });
                continue;
            }
            this.declared[name] = { decl: d.name, read: false };
            this.slot(name);
        }
    }

    // ── expressions ────────────────────────────────────────────────────────

    private use(id: A.Ident | A.NameExpr, read: boolean): void {
        const name = id.name;
        if (has(this.declared, name)) {
            if (read) { this.declared[name].read = true; }
            return;
        }
        if (has(this.later, name)) {
            const d = this.later[name];
            this.rep.report(WmlsCode.Undeclared, id.start, id.end, `"${name}" is used before its declaration`, {
                related: [{ start: d.start, end: d.end, message: 'declared here' }],
                help: 'move the "var" before the first use',
            });
            return;
        }
        if (isReservedWord(name)) {
            this.rep.report(WmlsCode.ReservedWord, id.start, id.end, `"${name}" is a reserved word: it cannot name a variable`);
            return;
        }
        const guess = closest(name, Object.keys(this.declared));
        this.rep.report(WmlsCode.Undeclared, id.start, id.end, `"${name}" is not declared`,
            guess ? { help: `did you mean "${guess}"?` } : {});
    }

    private expr(e: A.Expr): void {
        switch (e.k) {
        case 'name': this.use(e, true); break;
        case 'assign':
            this.expr(e.value);
            this.use(e.target, e.op !== '=');
            break;
        case 'update': this.use(e.target, true); break;
        case 'cond': this.expr(e.test); this.expr(e.then); this.expr(e.else); break;
        case 'binary': this.expr(e.left); this.expr(e.right); break;
        case 'unary': this.expr(e.arg); break;
        case 'comma': for (const x of e.list) { this.expr(x); } break;
        case 'call': {
            for (const a of e.args) { this.expr(a); }
            const f = has(this.byName, e.callee.name) ? this.byName[e.callee.name] : undefined;
            if (!f) {
                const lib = libraryByName(e.callee.name);
                const guess = closest(e.callee.name, Object.keys(this.byName));
                this.rep.report(WmlsCode.UnknownFunction, e.callee.start, e.callee.end, `no function "${e.callee.name}" in this unit`, {
                    help: guess ? `did you mean "${guess}"?`
                        : lib ? `${lib.name} is a library: call its functions as ${lib.name}.name(...)`
                        : 'a function of another unit is called as Unit#name(...), after "use url Unit ..."',
                });
            } else if (f.decl.params.length !== e.args.length) {
                this.rep.report(WmlsCode.LocalArity, e.start, e.end,
                    `"${e.callee.name}" takes ${count(f.decl.params.length, 'argument')}, not ${e.args.length}`, {
                        related: [{ start: f.decl.name.start, end: f.decl.name.end, message: 'declared here' }],
                    });
            }
            break;
        }
        case 'libcall': {
            for (const a of e.args) { this.expr(a); }
            this.libCall(e);
            break;
        }
        case 'extcall':
            for (const a of e.args) { this.expr(a); }
            if (!has(this.units, e.unit.name)) {
                const guess = closest(e.unit.name, Object.keys(this.units));
                this.rep.report(WmlsCode.UnknownUnit, e.unit.start, e.unit.end, `no unit is named "${e.unit.name}"`,
                    guess ? { help: `did you mean "${guess}"?` } : {});
            }
            if (e.args.length > 255) {
                this.rep.report(WmlsCode.Limit, e.start, e.end, 'a call passes at most 255 arguments');
            }
            break;
        }
    }

    private libCall(e: A.LibCallExpr): void {
        const lib: Library | undefined = libraryByName(e.lib.name);
        if (!lib) {
            const guess = closest(e.lib.name, LIBRARIES.map((l) => l.name));
            this.rep.report(WmlsCode.UnknownLibrary, e.lib.start, e.lib.end, `no library is named "${e.lib.name}"`, {
                help: guess ? `did you mean "${guess}"?` : `the libraries are ${LIBRARIES.filter((l) => !l.nonStandard).map((l) => l.name).join(', ')}`,
            });
            return;
        }
        const f = findLibFunction(lib, e.fn.name);
        if (!f) {
            const guess = closest(e.fn.name, lib.functions.map((x) => x.name));
            this.rep.report(WmlsCode.UnknownLibFunction, e.fn.start, e.fn.end, `${lib.name} has no function "${e.fn.name}"`, {
                help: guess ? `did you mean ${lib.name}.${guess}? (names are case-sensitive)` : undefined,
            });
            return;
        }
        if (f.params.length !== e.args.length) {
            this.rep.report(WmlsCode.LibArity, e.start, e.end,
                `${lib.name}.${f.name} takes ${count(f.params.length, 'argument')}, not ${e.args.length}`,
                { help: signature(f), spec: f.spec });
        }
        if (lib.id === CONSOLE_LIB) {
            this.rep.report(WmlsCode.Console, e.lib.start, e.fn.end, `${lib.name}.${f.name} is not a WMLScript library function`);
        }
    }
}

function count(n: number, what: string): string {
    return `${n} ${what}${n === 1 ? '' : 's'}`;
}
