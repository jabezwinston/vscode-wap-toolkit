/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript: 7.2 WMLScript Lexical Grammar
 *
 * The source as tokens, every lexical error reported at its place and the
 * scan carried on past it, so one pass finds them all. Comments are kept
 * aside, for the formatter.
 */

import { Reporter } from '../util/diag';
import { fround } from '../util/bytes';
import { fromCodePoint } from '../util/text';
import { WmlsCode } from './codes';

export type TokenKind = 'int' | 'float' | 'string' | 'name' | 'word' | 'op' | 'eof';

export interface Token {
    kind: TokenKind;
    /** The word or operator ('function', '>>>='), a string's value, a number's text. */
    value: string;
    /** A number's value. */
    num: number;
    start: number;
    end: number;
}

export interface Comment { start: number; end: number; block: boolean; }

/** WMLScript: 6.1.7 Reserved Words: the keywords WMLScript uses. */
export const KEYWORDS = [
    'access', 'agent', 'break', 'continue', 'div', 'domain', 'else', 'equiv', 'extern', 'for', 'function',
    'header', 'http', 'if', 'isvalid', 'meta', 'name', 'path', 'return', 'typeof', 'url', 'use', 'user', 'var',
    'while', 'true', 'false', 'invalid',
];
/** Words reserved but not used (KeywordNotUsedByWMLScript, FutureReservedWord). */
export const UNUSED_WORDS = [
    'delete', 'in', 'lib', 'new', 'null', 'this', 'void', 'with',
    'case', 'catch', 'class', 'const', 'debugger', 'default', 'do', 'enum', 'export', 'extends', 'finally',
    'import', 'private', 'public', 'sizeof', 'struct', 'super', 'switch', 'throw', 'try',
];

const RESERVED: { [w: string]: true } = {};
for (const w of KEYWORDS) { RESERVED[w] = true; }
for (const w of UNUSED_WORDS) { RESERVED[w] = true; }

export function isReservedWord(s: string): boolean {
    return Object.prototype.hasOwnProperty.call(RESERVED, s);
}

/** Operators and punctuators, longest first within each first character. */
const OPERATORS = [
    '>>>=', '>>>', '>>=', '<<=', '>>', '<<', '>=', '<=', '==', '!=', '&&', '||', '++', '--',
    '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
    '+', '-', '*', '/', '%', '&', '|', '^', '~', '!', '<', '>', '=', '.', '#', ';', ',', '?', ':', '(', ')', '{', '}',
];

export function isIdentStart(c: number): boolean {
    return (c >= 0x61 && c <= 0x7A) || (c >= 0x41 && c <= 0x5A) || c === 0x5F;
}
export function isIdentPart(c: number): boolean {
    return isIdentStart(c) || (c >= 0x30 && c <= 0x39);
}
function isDigit(c: number): boolean { return c >= 0x30 && c <= 0x39; }
function isOctal(c: number): boolean { return c >= 0x30 && c <= 0x37; }
function isHex(c: number): boolean {
    return isDigit(c) || (c >= 0x61 && c <= 0x66) || (c >= 0x41 && c <= 0x46);
}
function isSpace(c: number): boolean {
    return c === 0x20 || c === 0x09 || c === 0x0B || c === 0x0C || c === 0x0A || c === 0x0D;
}

export interface LexResult { tokens: Token[]; comments: Comment[]; }

export function lex(src: string, rep: Reporter): LexResult {
    const tokens: Token[] = [];
    const comments: Comment[] = [];
    let i = 0;
    const n = src.length;
    const push = (kind: TokenKind, value: string, start: number, num = 0) => {
        tokens.push({ kind, value, num, start, end: i });
    };
    while (i < n) {
        const c = src.charCodeAt(i);
        if (isSpace(c)) { i++; continue; }
        const start = i;
        // WMLScript: 6.1.4 Comments
        if (c === 0x2F && src.charCodeAt(i + 1) === 0x2F) {
            while (i < n && src.charCodeAt(i) !== 0x0A && src.charCodeAt(i) !== 0x0D) { i++; }
            comments.push({ start, end: i, block: false });
            continue;
        }
        if (c === 0x2F && src.charCodeAt(i + 1) === 0x2A) {
            i += 2;
            let closed = false;
            while (i < n) {
                if (src.charCodeAt(i) === 0x2A && src.charCodeAt(i + 1) === 0x2F) { i += 2; closed = true; break; }
                if (src.charCodeAt(i) === 0x2F && src.charCodeAt(i + 1) === 0x2A) {
                    rep.report(WmlsCode.NestedComment, i, i + 2, 'a "/*" inside a comment does not start another: the first "*/" ends both');
                }
                i++;
            }
            if (!closed) { rep.report(WmlsCode.UnterminatedComment, start, start + 2, 'the comment is not closed: no "*/" before the end'); }
            comments.push({ start, end: i, block: true });
            continue;
        }
        if (isDigit(c) || (c === 0x2E && isDigit(src.charCodeAt(i + 1)))) {
            i = number(src, i, rep, tokens);
            continue;
        }
        if (isIdentStart(c)) {
            while (i < n && isIdentPart(src.charCodeAt(i))) { i++; }
            const word = src.substring(start, i);
            if (word === 'div' && src.charCodeAt(i) === 0x3D && src.charCodeAt(i + 1) !== 0x3D) {
                i++;
                push('op', 'div=', start);
            } else {
                push(isReservedWord(word) ? 'word' : 'name', word, start);
            }
            continue;
        }
        if (c === 0x22 || c === 0x27) {
            i = string(src, i, rep, tokens);
            continue;
        }
        let op = '';
        for (const o of OPERATORS) {
            if (src.substring(i, i + o.length) === o) { op = o; break; }
        }
        if (op) {
            i += op.length;
            push('op', op, start);
            continue;
        }
        // one character, a whole surrogate pair
        const w = c >= 0xD800 && c <= 0xDBFF && i + 1 < n ? 2 : 1;
        const shown = src.substring(i, i + w);
        i += w;
        rep.report(WmlsCode.BadCharacter, start, i,
            c < 0x20 || c === 0x7F ? `character U+${hex4(c)} is not allowed outside a string or comment`
                : `"${shown}" is not part of WMLScript outside a string or comment`,
            { help: c > 0x7F ? 'names are ASCII letters, digits and "_"' : undefined });
    }
    tokens.push({ kind: 'eof', value: '', num: 0, start: n, end: n });
    return { tokens, comments };
}

function hex4(c: number): string {
    const s = c.toString(16).toUpperCase();
    return '0000'.substring(s.length) + s;
}

/**
 * WMLScript:
 *  - 6.1.5.1 Integer Literals
 *  - 6.1.5.2 Floating-Point Literals
 *
 * A number from `i`; returns where it ends. The range of an integer is the
 * parser's to check: -2147483648 is a minus and 2147483648.
 */
function number(src: string, i: number, rep: Reporter, tokens: Token[]): number {
    const start = i;
    const n = src.length;
    const c1 = src.charCodeAt(i + 1);
    let kind: TokenKind = 'int';
    let num: number;
    if (src.charAt(i) === '0' && (c1 === 0x78 || c1 === 0x58)) {
        i += 2;
        const ds = i;
        while (i < n && isHex(src.charCodeAt(i))) { i++; }
        if (i === ds) {
            rep.report(WmlsCode.BadNumber, start, i, `"${src.substring(start, i)}" has no hexadecimal digits`);
            num = 0;
        } else {
            num = parseHex(src.substring(ds, i));
        }
    } else if (src.charAt(i) === '0' && isDigit(c1)) {
        i++;
        while (i < n && isDigit(src.charCodeAt(i))) { i++; }
        const digits = src.substring(start, i);
        let octal = true;
        for (let k = 1; k < digits.length; k++) { if (!isOctal(digits.charCodeAt(k))) { octal = false; } }
        if (!octal) {
            rep.report(WmlsCode.BadNumber, start, i, `"${digits}" is neither octal (its digits are 0-7) nor decimal (it starts with 0)`,
                { help: 'drop the leading zero for a decimal number' });
        }
        num = octal ? parseOctal(digits) : Number(digits.substring(1));
    } else {
        while (i < n && isDigit(src.charCodeAt(i))) { i++; }
        if (src.charAt(i) === '.') {
            kind = 'float';
            i++;
            while (i < n && isDigit(src.charCodeAt(i))) { i++; }
        }
        const e = src.charAt(i);
        if (e === 'e' || e === 'E') {
            let j = i + 1;
            if (src.charAt(j) === '+' || src.charAt(j) === '-') { j++; }
            const ds = j;
            while (j < n && isDigit(src.charCodeAt(j))) { j++; }
            if (j === ds) {
                rep.report(WmlsCode.BadNumber, start, j, `"${src.substring(start, j)}": the exponent has no digits`);
            }
            kind = 'float';
            i = j;
        }
        const text = src.substring(start, i);
        num = j0(Number(text));
        if (kind === 'float') {
            const f = fround(num);
            if (f - f !== 0) {
                rep.report(WmlsCode.FloatRange, start, i, `${text} is past the largest float, 3.40282347E+38`);
                num = 0;
            } else {
                num = f;   // an underflow is 0.0 (WMLScript: 6.1.5.2)
            }
        }
    }
    // "3in" is not a number and a word
    if (i < n && isIdentPart(src.charCodeAt(i))) {
        let j = i;
        while (j < n && isIdentPart(src.charCodeAt(j))) { j++; }
        rep.report(WmlsCode.BadNumber, start, j, `"${src.substring(start, j)}" is not a number: a letter follows the digits`);
        i = j;
    }
    tokens.push({ kind, value: src.substring(start, i), num, start, end: i });
    return i;
}

function j0(n: number): number { return n !== n ? 0 : n; }

function parseHex(s: string): number {
    let v = 0;
    for (let k = 0; k < s.length; k++) {
        const c = s.charCodeAt(k);
        v = v * 16 + (c <= 0x39 ? c - 0x30 : (c | 0x20) - 0x57);
    }
    return v;
}

function parseOctal(s: string): number {
    let v = 0;
    for (let k = 0; k < s.length; k++) { v = v * 8 + (s.charCodeAt(k) - 0x30); }
    return v;
}

/** WMLScript: 6.1.5.3 String Literals */
function string(src: string, i: number, rep: Reporter, tokens: Token[]): number {
    const start = i;
    const quote = src.charCodeAt(i++);
    const n = src.length;
    let value = '';
    for (;;) {
        if (i >= n) {
            rep.report(WmlsCode.UnterminatedString, start, i, 'the string is not closed before the end of the unit');
            break;
        }
        const c = src.charCodeAt(i);
        if (c === quote) { i++; break; }
        if (c === 0x0A || c === 0x0D) {
            rep.report(WmlsCode.LineInString, start, i, 'the string is not closed on its line');
            break;
        }
        if (c !== 0x5C) { value += src.charAt(i++); continue; }
        const esc = i;
        const e = src.charAt(i + 1);
        i += 2;
        switch (e) {
        case '\'': case '"': case '\\': case '/': value += e; continue;
        case 'b': value += '\b'; continue;
        case 'f': value += '\f'; continue;
        case 'n': value += '\n'; continue;
        case 'r': value += '\r'; continue;
        case 't': value += '\t'; continue;
        case 'x': case 'u': {
            const len = e === 'x' ? 2 : 4;
            let ok = true;
            for (let k = 0; k < len; k++) { if (!isHex(src.charCodeAt(i + k))) { ok = false; } }
            if (ok) {
                value += fromCodePoint(parseHex(src.substring(i, i + len)));
                i += len;
            } else {
                rep.report(WmlsCode.BadEscape, esc, i, `"\\${e}" needs ${len} hexadecimal digits after it`);
            }
            continue;
        }
        }
        const d = src.charCodeAt(i - 1);
        if (isOctal(d)) {
            // \o, \oo, \[0-3]oo
            let v = d - 0x30;
            const most = d <= 0x33 ? 3 : 2;
            let k = 1;
            while (k < most && isOctal(src.charCodeAt(i))) { v = v * 8 + (src.charCodeAt(i) - 0x30); i++; k++; }
            value += String.fromCharCode(v);
            continue;
        }
        if (i - 1 >= n || d === 0x0A || d === 0x0D) {
            i--;            // the line or the unit ends: reported above
            continue;
        }
        rep.report(WmlsCode.BadEscape, esc, i, `"\\${e}" is not an escape sequence`);
        value += e;
    }
    tokens.push({ kind: 'string', value, num: 0, start, end: i });
    return i;
}
