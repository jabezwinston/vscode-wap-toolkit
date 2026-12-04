/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 7.3 WMLScript Syntactic Grammar
 *
 * A recursive-descent parser that recovers: a syntax error is reported,
 * the statement (or, at the top, the declaration) it is in is skipped to
 * its end, and parsing carries on, so every error in a unit is reported
 * in one pass, each where it is.
 */

import { Reporter } from '../util/diag';
import * as A from './ast';
import { WmlsCode } from './codes';
import { Comment, lex, Token } from './lexer';
import { INT_MAX } from './values';

export interface ParseResult {
    unit: A.CompilationUnit;
    tokens: Token[];
    comments: Comment[];
}

/** Thrown to unwind to the statement or declaration being parsed. */
const SYNTAX = { syntaxError: true };

const ASSIGN_OPS: { [op: string]: true } = {
    '=': true, '+=': true, '-=': true, '*=': true, '/=': true, 'div=': true, '%=': true,
    '&=': true, '|=': true, '^=': true, '<<=': true, '>>=': true, '>>>=': true,
};

/** WMLScript: 6.3.12 Expression Bindings: the binary operators, loosest first. */
const LEVELS: string[][] = [
    ['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '<=', '>', '>='], ['<<', '>>', '>>>'], ['+', '-'],
    ['*', '/', 'div', '%'],
];

const STATEMENT_WORDS: { [w: string]: true } = {
    var: true, if: true, while: true, for: true, break: true, continue: true, return: true,
};

export function parse(source: string, rep: Reporter): ParseResult {
    const { tokens, comments } = lex(source, rep);
    const p = new Parser(tokens, rep);
    return { unit: p.unit(source.length), tokens, comments };
}

function describe(t: Token): string {
    switch (t.kind) {
    case 'eof': return 'the end of the unit';
    case 'string': return 'a string';
    case 'int': case 'float': return `the number ${t.value}`;
    case 'name': return `"${t.value}"`;
    case 'word': return `the word "${t.value}"`;
    default: return `"${t.value}"`;
    }
}

class Parser {
    private pos = 0;
    private seenFunction = false;

    constructor(private readonly tokens: Token[], private readonly rep: Reporter) {}

    // ── tokens ─────────────────────────────────────────────────────────────

    private get t(): Token { return this.tokens[this.pos]; }
    private peek(k = 1): Token { return this.tokens[Math.min(this.pos + k, this.tokens.length - 1)]; }
    private next(): Token {
        const t = this.tokens[this.pos];
        if (this.pos < this.tokens.length - 1) { this.pos++; }
        return t;
    }
    private is(value: string): boolean {
        const t = this.t;
        return (t.kind === 'op' || t.kind === 'word') && t.value === value;
    }
    private eat(value: string): boolean {
        if (this.is(value)) { this.next(); return true; }
        return false;
    }
    private prevEnd(): number { return this.pos > 0 ? this.tokens[this.pos - 1].end : 0; }

    /** Report a syntax error at the current token, and unwind. */
    private fail(message: string, help?: string): never {
        const t = this.t;
        this.rep.report(WmlsCode.Expected, t.start, Math.max(t.end, t.start + 1), message, { help });
        throw SYNTAX;
    }

    private expect(value: string, after: string): Token {
        if (this.is(value)) { return this.next(); }
        // a missing ";" is reported where it belongs: after what it ends
        if (value === ';' && this.pos > 0) {
            const at = this.prevEnd();
            this.rep.report(WmlsCode.Expected, at, at, `expected ";" after ${after}, found ${describe(this.t)}`,
                { help: 'WMLScript statements end with ";" (WMLScript: 6.1.3)' });
            throw SYNTAX;
        }
        return this.fail(`expected "${value}"${after ? ' ' + after : ''}, found ${describe(this.t)}`);
    }

    /** An identifier; a reserved word is reported and taken as one. */
    private ident(what: string): A.Ident {
        const t = this.t;
        if (t.kind === 'name') { this.next(); return { name: t.value, start: t.start, end: t.end }; }
        if (t.kind === 'word' && !STATEMENT_WORDS[t.value] && t.value !== 'function' && t.value !== 'extern') {
            this.rep.report(WmlsCode.ReservedWord, t.start, t.end, `"${t.value}" is a reserved word: it cannot name a ${what}`);
            this.next();
            return { name: t.value, start: t.start, end: t.end };
        }
        return this.fail(`expected the name of a ${what}, found ${describe(t)}`);
    }

    // ── recovery ───────────────────────────────────────────────────────────

    /** Skip past the statement an error is in: to its ";", before a "}" or a statement's first word. */
    private syncStatement(from: number): void {
        if (this.pos === from && this.t.kind !== 'eof') { this.next(); }
        let depth = 0;
        while (this.t.kind !== 'eof') {
            const t = this.t;
            if (t.kind === 'op') {
                if (t.value === '(') { depth++; }
                else if (t.value === ')') { depth = Math.max(0, depth - 1); }
                else if (t.value === ';' && depth === 0) { this.next(); return; }
                else if (t.value === '{' || t.value === '}') { return; }
            } else if (t.kind === 'word' && (STATEMENT_WORDS[t.value] || t.value === 'function' || t.value === 'extern' || t.value === 'use')) {
                return;
            }
            this.next();
        }
    }

    /** Skip to the next declaration at the top: "use", "extern" or "function". */
    private syncTop(from: number): void {
        if (this.pos === from && this.t.kind !== 'eof') { this.next(); }
        while (this.t.kind !== 'eof' && !this.is('use') && !this.is('extern') && !this.is('function')) { this.next(); }
    }

    // ── the unit ───────────────────────────────────────────────────────────

    /** WMLScript: 6.4.1 Declaration */
    unit(length: number): A.CompilationUnit {
        const pragmas: A.Pragma[] = [];
        const functions: A.FunctionDecl[] = [];
        while (this.t.kind !== 'eof') {
            const from = this.pos;
            try {
                if (this.is('use')) {
                    const p = this.pragma();
                    if (p) { pragmas.push(p); }
                } else if (this.is('extern') || this.is('function')) {
                    functions.push(this.functionDecl());
                    this.seenFunction = true;
                } else {
                    this.fail(`expected a function or a "use" pragma, found ${describe(this.t)}`,
                        'a unit is "use" pragmas, then functions: [extern] function name(params) { ... }');
                }
            } catch (e) {
                if (e !== SYNTAX) { throw e; }
                this.syncTop(from);
            }
        }
        if (!functions.length) {
            this.rep.report(WmlsCode.EmptyUnit, 0, 0, 'the unit declares no function');
        }
        return { pragmas, functions, start: 0, end: length };
    }

    /** WMLScript: 6.7 Pragmas */
    private pragma(): A.Pragma | undefined {
        const use = this.next();
        if (this.seenFunction) {
            this.rep.report(WmlsCode.PragmaAfterFunction, use.start, use.end, 'a "use" pragma after a function');
        }
        const kind = this.t;
        let p: A.Pragma | undefined;
        if (this.eat('url')) {
            const name = this.ident('unit');
            const url = this.str('the URL of the unit');
            p = { k: 'url', name, url: url.value, urlSpan: { start: url.start, end: url.end }, start: use.start, end: url.end };
        } else if (this.eat('access')) {
            const a: A.AccessPragma = { k: 'access', start: use.start, end: kind.end };
            if (this.eat('domain')) { const d = this.str('a domain'); a.domain = d.value; a.domainSpan = d; a.end = d.end; }
            if (this.eat('path')) { const d = this.str('a path'); a.path = d.value; a.pathSpan = d; a.end = d.end; }
            if (a.domain === undefined && a.path === undefined) {
                this.fail(`expected "domain" or "path" after "use access", found ${describe(this.t)}`);
            }
            p = a;
        } else if (this.eat('meta')) {
            let meta: A.MetaPragma['meta'];
            if (this.eat('name')) { meta = 'name'; }
            else if (this.eat('http')) { this.expect('equiv', 'after "http"'); meta = 'http equiv'; }
            else if (this.eat('user')) { this.expect('agent', 'after "user"'); meta = 'user agent'; }
            else { return this.fail(`expected "name", "http equiv" or "user agent" after "use meta", found ${describe(this.t)}`); }
            const property = this.str('the property name').value;
            const content = this.str('the property value');
            const m: A.MetaPragma = { k: 'meta', meta, property, content: content.value, start: use.start, end: content.end };
            if (this.t.kind === 'string') { const s = this.next(); m.scheme = s.value; m.end = s.end; }
            p = m;
        } else {
            this.rep.report(WmlsCode.UnknownPragma, kind.start, Math.max(kind.end, kind.start + 1),
                `"use ${kind.value}" is not a pragma`);
            throw SYNTAX;
        }
        this.expect(';', 'the pragma');
        return p;
    }

    private str(what: string): Token {
        if (this.t.kind === 'string') { return this.next(); }
        return this.fail(`expected ${what} as a string literal, found ${describe(this.t)}`);
    }

    private functionDecl(): A.FunctionDecl {
        const start = this.t.start;
        const extern = this.eat('extern');
        this.expect('function', extern ? 'after "extern"' : '');
        const name = this.ident('function');
        this.expect('(', 'after the function\'s name');
        const params: A.Ident[] = [];
        if (!this.is(')')) {
            do { params.push(this.ident('parameter')); } while (this.eat(','));
        }
        this.expect(')', 'after the parameters');
        const body = this.block();
        this.eat(';');
        return { name, params, body, extern, start, end: body.end };
    }

    // ── statements ─────────────────────────────────────────────────────────

    /** WMLScript: 6.5.3 Block Statement */
    private block(): A.Block {
        const open = this.t;
        if (!this.is('{')) { this.fail(`expected "{", found ${describe(open)}`); }
        this.next();
        const body: A.Statement[] = [];
        while (!this.is('}')) {
            if (this.t.kind === 'eof') {
                this.rep.report(WmlsCode.Expected, open.start, open.end, 'this "{" is not closed', {
                    related: [{ start: this.t.start, end: this.t.end, message: 'the unit ends here' }],
                });
                return { k: 'block', body, start: open.start, end: this.t.start };
            }
            if (this.is('function') || this.is('extern')) {
                // a function inside a function: the "}" before it is missing
                this.rep.report(WmlsCode.Expected, open.start, open.end, 'this "{" is not closed before the next function', {
                    related: [{ start: this.t.start, end: this.t.end, message: 'the next function starts here' }],
                });
                return { k: 'block', body, start: open.start, end: this.t.start };
            }
            const s = this.statementRecovering();
            if (s) { body.push(s); }
        }
        const close = this.next();
        return { k: 'block', body, start: open.start, end: close.end };
    }

    private statementRecovering(): A.Statement | undefined {
        const from = this.pos;
        try {
            return this.statement();
        } catch (e) {
            if (e !== SYNTAX) { throw e; }
            this.syncStatement(from);
            return undefined;
        }
    }

    private statement(): A.Statement {
        const t = this.t;
        const start = t.start;
        if (t.kind === 'op' && t.value === '{') { return this.block(); }
        if (t.kind === 'op' && t.value === ';') { this.next(); return { k: 'empty', start, end: t.end }; }
        if (t.kind === 'word') {
            switch (t.value) {
            case 'var': {
                const v = this.varStatement();
                this.expect(';', 'the variable declaration');
                v.end = this.prevEnd();
                return v;
            }
            case 'if': {
                this.next();
                this.expect('(', 'after "if"');
                const test = this.expression();
                this.expect(')', 'after the condition');
                const then = this.body();
                const s: A.IfStatement = { k: 'if', test, then, start, end: then.end };
                if (this.eat('else')) { s.else = this.body(); s.end = s.else.end; }
                return s;
            }
            case 'while': {
                this.next();
                this.expect('(', 'after "while"');
                const test = this.expression();
                this.expect(')', 'after the condition');
                const body = this.body();
                return { k: 'while', test, body, start, end: body.end };
            }
            case 'for': return this.forStatement();
            case 'break': case 'continue': {
                this.next();
                this.expect(';', `"${t.value}"`);
                return { k: t.value as 'break', start, end: this.prevEnd() };
            }
            case 'return': {
                this.next();
                const s: A.ReturnStatement = { k: 'return', start, end: t.end };
                if (!this.is(';')) { s.value = this.expression(); }
                this.expect(';', 'the return statement');
                s.end = this.prevEnd();
                return s;
            }
            case 'else':
                return this.fail('"else" without an "if" before it');
            }
        }
        const expr = this.expression();
        this.expect(';', 'the expression');
        return { k: 'expr', expr, start, end: this.prevEnd() };
    }

    /** The statement an if, while or for runs: recovered on its own. */
    private body(): A.Statement {
        const s = this.statementRecovering();
        return s || { k: 'empty', start: this.prevEnd(), end: this.prevEnd() };
    }

    /** WMLScript: 6.5.4 Variable Statement */
    private varStatement(): A.VarStatement {
        const v = this.next();
        const decls: A.VarDecl[] = [];
        do {
            const name = this.ident('variable');
            const d: A.VarDecl = { name, start: name.start, end: name.end };
            if (this.eat('=')) {
                d.init = this.conditional();
                if (this.t.kind === 'op' && ASSIGN_OPS[this.t.value]) {
                    // reported, and kept as the assignment it reads as (a lenient compile runs it)
                    const op = this.t;
                    this.rep.report(WmlsCode.InitializerAssignment, op.start, op.end,
                        `"${op.value}" in the initializer of "${name.name}": an initializer cannot be an assignment`);
                    this.next();
                    const value = this.assignment();
                    const left = d.init;
                    d.init = left.k === 'name'
                        ? { k: 'assign', op: op.value as A.AssignOp, target: { name: left.name, start: left.start, end: left.end }, value, start: left.start, end: value.end }
                        : { k: 'error', start: left.start, end: value.end };
                }
                d.end = d.init.end;
            }
            decls.push(d);
        } while (this.eat(','));
        return { k: 'var', decls, start: v.start, end: this.prevEnd() };
    }

    /** WMLScript: 6.5.7 For Statement */
    private forStatement(): A.ForStatement {
        const start = this.next().start;
        this.expect('(', 'after "for"');
        let init: A.Expr | A.VarStatement | undefined;
        if (this.is('var')) { init = this.varStatement(); }
        else if (!this.is(';')) { init = this.expression(); }
        this.expect(';', 'the loop\'s initialization');
        const test = this.is(';') ? undefined : this.expression();
        this.expect(';', 'the loop\'s condition');
        const update = this.is(')') ? undefined : this.expression();
        this.expect(')', 'after the loop\'s update');
        const body = this.body();
        return { k: 'for', init, test, update, body, start, end: body.end };
    }

    // ── expressions ────────────────────────────────────────────────────────

    /** WMLScript: 6.3.7 Comma Operator */
    private expression(): A.Expr {
        const first = this.assignment();
        if (!this.is(',')) { return first; }
        const list = [first];
        while (this.eat(',')) { list.push(this.assignment()); }
        return { k: 'comma', list, start: first.start, end: list[list.length - 1].end };
    }

    /** WMLScript: 6.3.1 Assignment Operators */
    private assignment(): A.Expr {
        const left = this.conditional();
        const t = this.t;
        if (t.kind !== 'op' || !ASSIGN_OPS[t.value]) { return left; }
        this.next();
        const value = this.assignment();
        if (left.k !== 'name') {
            if (left.k !== 'error') {
                this.rep.report(WmlsCode.NotAssignable, left.start, left.end, `"${t.value}" needs a variable on its left`);
            }
            return { k: 'error', start: left.start, end: value.end };
        }
        return {
            k: 'assign', op: t.value as A.AssignOp, target: { name: left.name, start: left.start, end: left.end },
            value, start: left.start, end: value.end,
        };
    }

    /** WMLScript: 6.3.8 Conditional Operator */
    private conditional(): A.Expr {
        const test = this.binary(0);
        if (!this.eat('?')) { return test; }
        const then = this.assignment();
        this.expect(':', 'in the conditional expression');
        const els = this.assignment();
        return { k: 'cond', test, then, else: els, start: test.start, end: els.end };
    }

    private binary(level: number): A.Expr {
        if (level >= LEVELS.length) { return this.unary(); }
        let left = this.binary(level + 1);
        for (;;) {
            const t = this.t;
            if ((t.kind !== 'op' && !(t.kind === 'word' && t.value === 'div')) || LEVELS[level].indexOf(t.value) < 0) {
                return left;
            }
            this.next();
            const right = this.binary(level + 1);
            left = { k: 'binary', op: t.value as A.BinaryOp, left, right, start: left.start, end: right.end };
        }
    }

    /** WMLScript: 6.3 Operators and Expressions: the prefix operators. */
    private unary(): A.Expr {
        const t = this.t;
        const start = t.start;
        if (t.kind === 'op' && (t.value === '++' || t.value === '--')) {
            this.next();
            const arg = this.unary();
            if (arg.k !== 'name') {
                if (arg.k !== 'error') { this.rep.report(WmlsCode.NotAssignable, arg.start, arg.end, `"${t.value}" needs a variable`); }
                return { k: 'error', start, end: arg.end };
            }
            return { k: 'update', op: t.value, prefix: true, target: { name: arg.name, start: arg.start, end: arg.end }, start, end: arg.end };
        }
        if (t.kind === 'op' && t.value === '-' && (this.peek().kind === 'int' || this.peek().kind === 'float')) {
            // a negative literal, so -2147483648 is in range
            this.next();
            const lit = this.next();
            if (lit.kind === 'float') { return { k: 'float', value: -lit.num, start, end: lit.end }; }
            if (lit.num > INT_MAX + 1) { this.rangeError(lit, '-'); }
            return { k: 'int', value: -lit.num, start, end: lit.end };
        }
        if ((t.kind === 'op' && (t.value === '+' || t.value === '-' || t.value === '~' || t.value === '!')) ||
            (t.kind === 'word' && (t.value === 'typeof' || t.value === 'isvalid'))) {
            this.next();
            const arg = this.unary();
            return { k: 'unary', op: t.value as A.UnaryOp, arg, start, end: arg.end };
        }
        return this.postfix();
    }

    private rangeError(t: Token, sign: string): void {
        this.rep.report(WmlsCode.IntegerRange, t.start, t.end,
            `${sign}${t.value} is past the integer range, -2147483648 to 2147483647`);
    }

    private postfix(): A.Expr {
        const e = this.call();
        const t = this.t;
        if (t.kind === 'op' && (t.value === '++' || t.value === '--')) {
            this.next();
            if (e.k !== 'name') {
                if (e.k !== 'error') { this.rep.report(WmlsCode.NotAssignable, e.start, e.end, `"${t.value}" needs a variable`); }
                return { k: 'error', start: e.start, end: t.end };
            }
            return { k: 'update', op: t.value, prefix: false, target: { name: e.name, start: e.start, end: e.end }, start: e.start, end: t.end };
        }
        return e;
    }

    /** WMLScript: 6.4.2 Function Calls */
    private call(): A.Expr {
        const t = this.t;
        if (t.kind === 'name' || (t.kind === 'word' && !this.isExprWord(t.value) && !STATEMENT_WORDS[t.value])) {
            const after = this.peek();
            const sep = after.kind === 'op' ? after.value : '';
            if (sep === '(' || sep === '.' || sep === '#') {
                const name = this.ident(sep === '(' ? 'function' : sep === '.' ? 'library' : 'unit');
                if (sep === '(') {
                    const args = this.args();
                    return { k: 'call', callee: name, args, start: name.start, end: this.prevEnd() };
                }
                this.next();
                const fnTok = this.t;
                if (fnTok.kind !== 'name' && fnTok.kind !== 'word') {
                    this.fail(`expected a function name after "${name.name}${sep}", found ${describe(fnTok)}`);
                }
                this.next();
                const fn: A.Ident = { name: fnTok.value, start: fnTok.start, end: fnTok.end };
                if (!this.is('(')) {
                    this.fail(`expected "(" after "${name.name}${sep}${fn.name}", found ${describe(this.t)}`,
                        sep === '.' ? 'library functions are called; WMLScript has no properties' : undefined);
                }
                const args = this.args();
                return sep === '.'
                    ? { k: 'libcall', lib: name, fn, args, start: name.start, end: this.prevEnd() }
                    : { k: 'extcall', unit: name, fn, args, start: name.start, end: this.prevEnd() };
            }
        }
        return this.primary();
    }

    private isExprWord(w: string): boolean {
        return w === 'true' || w === 'false' || w === 'invalid' || w === 'typeof' || w === 'isvalid' || w === 'div';
    }

    private args(): A.Expr[] {
        this.expect('(', '');
        const args: A.Expr[] = [];
        if (!this.is(')')) {
            do { args.push(this.assignment()); } while (this.eat(','));
        }
        this.expect(')', 'after the arguments');
        return args;
    }

    private primary(): A.Expr {
        const t = this.t;
        switch (t.kind) {
        case 'int':
            this.next();
            if (t.num > INT_MAX) { this.rangeError(t, ''); }
            return { k: 'int', value: t.num, start: t.start, end: t.end };
        case 'float':
            this.next();
            return { k: 'float', value: t.num, start: t.start, end: t.end };
        case 'string':
            this.next();
            return { k: 'string', value: t.value, start: t.start, end: t.end };
        case 'name':
            this.next();
            return { k: 'name', name: t.value, start: t.start, end: t.end };
        case 'word':
            if (t.value === 'true' || t.value === 'false') {
                this.next();
                return { k: 'bool', value: t.value === 'true', start: t.start, end: t.end };
            }
            if (t.value === 'invalid') { this.next(); return { k: 'invalid', start: t.start, end: t.end }; }
            if (!STATEMENT_WORDS[t.value] && t.value !== 'function' && t.value !== 'extern' && t.value !== 'else') {
                // a reserved word as a variable: reported where it is declared, or by the checks if it is not
                this.next();
                return { k: 'name', name: t.value, start: t.start, end: t.end };
            }
            break;
        case 'op':
            if (t.value === '(') {
                this.next();
                const e = this.expression();
                this.expect(')', 'to close the parenthesis');
                return e;
            }
            break;
        }
        return this.fail(`expected an expression, found ${describe(t)}`);
    }
}
