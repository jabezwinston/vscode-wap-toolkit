/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 29-May-2026
 *
 * WMLScript: 6.1.2 Whitespace and Line Breaks
 *
 * The WMLScript formatter. White space between tokens means nothing to
 * the language, so it only changes that: each line's indentation (by the
 * braces, an open parenthesis, the body of an if, while, for or else
 * without braces, or an expression carried over), and the spaces between
 * the tokens of a line. Line breaks, blank lines and comments stay where
 * they are, so line N of the result is line N of the source, and a range
 * is formatted by taking its lines. The lines inside a comment over
 * several lines are kept as written.
 */

import { Reporter } from '../util/diag';
import { WmlsCode } from './codes';
import { lex, Token } from './lexer';

export interface FormatOptions {
    /** One level of indentation (default four spaces). */
    indent?: string;
}

interface Piece { start: number; end: number; tok?: Token; }

const SPACED: { [op: string]: true } = {};
for (const op of ['=', '+=', '-=', '*=', '/=', 'div=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>=', '==', '!=', '<',
    '<=', '>', '>=', '&&', '||', '|', '^', '&', '<<', '>>', '>>>', '*', '/', '%', '?', ':', '+', '-', '{', '}']) {
    SPACED[op] = true;
}

function op(t: Token | undefined): string { return t && t.kind === 'op' ? t.value : ''; }
function word(t: Token | undefined): string { return t && t.kind === 'word' ? t.value : ''; }

/** After this token, "+" and "-" are signs and "++" and "--" prefix. */
function opensOperand(prev: Token | undefined): boolean {
    if (!prev) { return true; }
    if (prev.kind === 'op') { return !(prev.value === ')' || prev.value === '++' || prev.value === '--'); }
    if (prev.kind === 'word') { return !(prev.value === 'true' || prev.value === 'false' || prev.value === 'invalid'); }
    return false;
}

function isUnary(t: Token, prev: Token | undefined): boolean {
    const v = op(t);
    if (v === '!' || v === '~') { return true; }
    if (v === '+' || v === '-' || v === '++' || v === '--') { return opensOperand(prev); }
    return false;
}

/** Whether a space separates two adjacent tokens on a line. */
function spaced(a: Token, b: Token, aUnary: boolean): boolean {
    const av = op(a), bv = op(b);
    if (bv === ';' || bv === ',' || bv === ')' || bv === '.' || bv === '#') { return false; }
    if (av === '(' || av === '.' || av === '#' || aUnary) { return false; }
    if ((bv === '++' || bv === '--') && (a.kind === 'name' || av === ')')) { return false; }   // x++
    if (bv === '(') { return a.kind !== 'name'; }               // f(x), but if (x), a + (b)
    return true;
}

export function formatWmls(source: string, options: FormatOptions = {}): string | undefined {
    const unit = options.indent || '    ';
    const rep = new Reporter();
    const { tokens, comments } = lex(source, rep);
    for (const d of rep.list) {
        if (d.code === WmlsCode.UnterminatedComment || d.code === WmlsCode.UnterminatedString || d.code === WmlsCode.LineInString) {
            return undefined;   // where a string or comment ends is not known: leave the text alone
        }
    }
    const starts: number[] = [0];
    for (let i = 0; i < source.length; i++) { if (source.charCodeAt(i) === 0x0A) { starts.push(i + 1); } }
    const lineOf = (offset: number): number => {
        let lo = 0, hi = starts.length - 1;
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) { lo = mid; } else { hi = mid - 1; } }
        return lo;
    };
    const lineText = (l: number): string => {
        let e = l + 1 < starts.length ? starts[l + 1] - 1 : source.length;
        if (e > starts[l] && source.charCodeAt(e - 1) === 0x0D) { e--; }
        return source.substring(starts[l], e);
    };

    // each line's pieces; the lines a comment continues on are kept as written
    const lines: Piece[][] = starts.map(() => []);
    const verbatim: boolean[] = [];
    let ci = 0;
    const addComment = (c: { start: number; end: number }) => {
        const l = lineOf(c.start), last = lineOf(c.end);
        lines[l].push({ start: c.start, end: last > l ? lineEndOffset(l) : c.end });
        for (let m = l + 1; m <= last; m++) { verbatim[m] = true; }
    };
    const lineEndOffset = (l: number) => starts[l] + lineText(l).length;
    for (const t of tokens) {
        while (ci < comments.length && comments[ci].start < t.start) { addComment(comments[ci++]); }
        if (t.kind !== 'eof') { lines[lineOf(t.start)].push({ start: t.start, end: t.end, tok: t }); }
    }
    while (ci < comments.length) { addComment(comments[ci++]); }

    let braces = 0;
    const parens: boolean[] = [];        // per open "(": whether it opened an if, while or for header
    let prev: Token | undefined;         // the last token seen
    let lastCode: Token | undefined;     // the last token of the last line with code
    let headerEnd = false;               // that line ended an if/while/for header or an "else"
    let headerExtra = 0;
    let closedHeader = false;
    const track = (t: Token) => {
        closedHeader = false;
        const v = op(t);
        if (v === '{') { braces++; }
        else if (v === '}') { braces = Math.max(0, braces - 1); }
        else if (v === '(') { parens.push(['if', 'while', 'for'].indexOf(word(prev)) >= 0); }
        else if (v === ')') { closedHeader = parens.length ? parens.pop()! : false; }
        prev = t;
    };

    const out: string[] = [];
    for (let l = 0; l < starts.length; l++) {
        const pieces = lines[l];
        if (verbatim[l]) {
            out.push(trimRight(lineText(l)));
            for (const p of pieces) { if (p.tok) { track(p.tok); } }
            continue;
        }
        if (!pieces.length) { out.push(''); continue; }
        const first = pieces[0].tok;
        let level = braces + (parens.length ? 1 : 0);
        let extra = 0;
        if (first) {
            if (op(first) === '}') { level = Math.max(0, level - 1); }
            if (headerEnd) { extra = op(first) === '{' ? headerExtra : headerExtra + 1; }
            else if (lastCode && !parens.length && op(lastCode) !== ';' && op(lastCode) !== '{' && op(lastCode) !== '}' &&
                op(first) !== '{' && op(first) !== '}') {
                extra = 1;   // an expression carried over from the line before
            }
        } else if (headerEnd) {
            extra = headerExtra + 1;
        }
        let text = '';
        let before: Token | undefined;
        let beforeUnary = false;
        let beforeEnd = -1;
        let lastTok: Token | undefined;
        for (const p of pieces) {
            const piece = source.substring(p.start, p.end);
            if (!p.tok) {
                // a comment: after code, keep a gap of one or two spaces as the source had
                if (text) { text += beforeEnd >= 0 && p.start - beforeEnd > 1 ? '  ' : ' '; }
                text += trimRight(piece);
                before = undefined;
                beforeEnd = p.end;
                continue;
            }
            const unary = isUnary(p.tok, prev);
            if (text) { text += before && !spaced(before, p.tok, beforeUnary) ? '' : ' '; }
            text += piece;
            track(p.tok);
            before = p.tok;
            beforeUnary = unary;
            beforeEnd = p.end;
            lastTok = p.tok;
        }
        let pad = '';
        for (let i = 0; i < level + extra; i++) { pad += unit; }
        out.push(trimRight(pad + text));
        if (lastTok) {
            lastCode = lastTok;
            headerEnd = word(lastTok) === 'else' || (op(lastTok) === ')' && closedHeader);
            headerExtra = headerEnd ? extra : 0;
        }
    }
    return out.join('\n');
}

function trimRight(s: string): string {
    let e = s.length;
    while (e > 0 && (s.charCodeAt(e - 1) === 0x20 || s.charCodeAt(e - 1) === 0x09 || s.charCodeAt(e - 1) === 0x0D)) { e--; }
    return s.substring(0, e);
}
