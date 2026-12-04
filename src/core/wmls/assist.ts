/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WMLScript: 6.4 Functions
 *
 * What an editor offers at a place in a unit: completions (the library's
 * functions after "Lang.", then the variables in scope, the unit's
 * functions, the libraries and the keywords), hovers (a library function's
 * signature and what it does, a function's declaration, a variable's,
 * a number as WMLScript stores it) and the signature of the call being
 * typed. All from libtable and the checked tree, so they say what the
 * compiler will.
 */

import { Reporter } from '../util/diag';
import { fround } from '../util/bytes';
import * as A from './ast';
import { Comment, lex, Token } from './lexer';
import { findLibFunction, Library, LibFunction, libraryByName, LIBRARIES, signature } from './libtable';
import { parse } from './parser';
import { formatFloat, formatG } from './values';

export interface Suggestion {
    label: string;
    kind: 'function' | 'library' | 'keyword' | 'variable' | 'unit' | 'snippet';
    detail?: string;
    doc?: string;
    /** Text to insert, as a snippet ($1, ${1:name}) when it has placeholders. */
    insert?: string;
    /** Sorts first: the likeliest choices here. */
    preferred?: boolean;
}

export interface Hover { start: number; end: number; markdown: string; }

export interface SignatureHelp { label: string; params: string[]; active: number; doc?: string; }

const KEYWORD_DOCS: { [w: string]: string } = {
    var: 'Declares variables, each "" until assigned (WMLScript: 6.2.1).',
    function: 'Declares a function (WMLScript: 6.4.1).',
    extern: 'Makes a function callable from outside the unit: a deck, or another unit (WMLScript: 6.4.1).',
    if: 'if (condition) statement [else statement]: the condition false or invalid runs the else (WMLScript: 6.5.5).',
    else: 'The statement an if runs when its condition is false or invalid.',
    while: 'Repeats while the condition is true (WMLScript: 6.5.6).',
    for: 'for (init; condition; update) statement (WMLScript: 6.5.7).',
    break: 'Leaves the innermost loop (WMLScript: 6.5.8).',
    continue: 'Goes to the next iteration of the innermost loop (WMLScript: 6.5.9).',
    return: 'Returns from the function; without a value it returns "" (WMLScript: 6.5.10).',
    typeof: 'The type of a value as an integer: 0 integer, 1 float, 2 string, 3 boolean, 4 invalid (WMLScript: 6.3.9).',
    isvalid: 'false when the value is invalid, else true (WMLScript: 6.3.10).',
    div: 'Integer division: both operands integers, the result truncated (WMLScript: 6.3.2).',
    use: 'A pragma: use url, use access or use meta, before the functions (WMLScript: 6.7).',
    url: 'use url Name "unit.wmls"; then Name#function() calls into that unit (WMLScript: 6.7.1).',
    access: 'use access domain "d" path "/p"; limits who may call the unit\'s extern functions (WMLScript: 6.7.2).',
    meta: 'use meta name|http equiv|user agent "property" "content" ["scheme"]; (WMLScript: 6.7.3).',
    invalid: 'The invalid literal: the value of an error, such as a division by zero (WMLScript: 6.1.5.5).',
    true: 'Boolean true.',
    false: 'Boolean false.',
};

const STATEMENT_KEYWORDS = ['var', 'if', 'else', 'while', 'for', 'break', 'continue', 'return', 'typeof', 'isvalid', 'true', 'false', 'invalid'];

function tokenAt(tokens: Token[], offset: number): number {
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].start <= offset && offset <= tokens[i].end && tokens[i].kind !== 'eof') { return i; }
        if (tokens[i].start > offset) { return -1; }
    }
    return -1;
}

function inComment(comments: Comment[], offset: number): boolean {
    for (const c of comments) { if (offset > c.start && (offset < c.end || (!c.block && offset === c.end))) { return true; } }
    return false;
}

/** The function whose body holds `offset`. */
function functionAt(unit: A.CompilationUnit, offset: number): A.FunctionDecl | undefined {
    for (const f of unit.functions) { if (offset > f.body.start && offset < f.body.end + 1) { return f; } }
    return undefined;
}

/** The parameters, and the variables declared before `offset`, of f. */
function namesInScope(f: A.FunctionDecl, offset: number): Array<{ name: string; param: boolean; at: A.Span }> {
    const out: Array<{ name: string; param: boolean; at: A.Span }> = f.params.map((p) => ({ name: p.name, param: true, at: p }));
    const seen: { [n: string]: true } = {};
    for (const p of f.params) { seen[p.name] = true; }
    const visit = (s: A.Statement | A.VarStatement | A.Expr | undefined) => {
        if (!s || !('k' in s)) { return; }
        switch (s.k) {
        case 'var': for (const d of s.decls) { if (d.name.start < offset && !seen[d.name.name]) { seen[d.name.name] = true; out.push({ name: d.name.name, param: false, at: d.name }); } } break;
        case 'block': for (const b of s.body) { visit(b); } break;
        case 'if': visit(s.then); visit(s.else); break;
        case 'while': visit(s.body); break;
        case 'for': if (s.init && s.init.k === 'var') { visit(s.init); } visit(s.body); break;
        }
    };
    visit(f.body);
    return out;
}

function functionSignature(f: A.FunctionDecl): string {
    return `${f.extern ? 'extern ' : ''}function ${f.name.name}(${f.params.map((p) => p.name).join(', ')})`;
}

function callSnippet(name: string, params: string[]): string {
    return `${name}(${params.map((p, i) => `\${${i + 1}:${p}}`).join(', ')})`;
}

function libDoc(f: LibFunction): string {
    return `${f.doc}\n\nReturns ${f.returns}.${f.spec ? `\n\n*${f.spec}*` : ''}`;
}

/** The completions at `offset` of `source`. */
export function completions(source: string, offset: number): Suggestion[] {
    const rep = new Reporter();
    const { tokens, comments } = lex(source, rep);
    if (inComment(comments, offset)) { return []; }
    // the tokens before the cursor; a word being typed is the prefix
    let i = tokens.length - 1;
    while (i >= 0 && (tokens[i].kind === 'eof' || tokens[i].start >= offset)) { i--; }
    let cur = i >= 0 ? tokens[i] : undefined;
    if (cur && cur.kind === 'string' && offset <= cur.end && offset > cur.start) { return []; }
    if (cur && (cur.kind === 'name' || cur.kind === 'word') && cur.end >= offset) { i--; cur = i >= 0 ? tokens[i] : undefined; }
    // Library.| and Unit#|
    if (cur && cur.kind === 'op' && (cur.value === '.' || cur.value === '#') && i > 0) {
        const owner = tokens[i - 1];
        if (cur.value === '#') { return []; }
        const lib = libraryByName(owner.value);
        if (!lib) { return []; }
        return lib.functions.map((f): Suggestion => ({
            label: f.name, kind: 'function', detail: signature(f), doc: libDoc(f),
            insert: callSnippet(f.name, f.params),
        }));
    }
    // "use |"
    if (cur && cur.kind === 'word' && cur.value === 'use') {
        return [
            { label: 'url', kind: 'snippet', insert: 'url ${1:Name} "${2:unit.wmls}";', detail: 'use url Name "unit.wmls";', doc: KEYWORD_DOCS.url },
            { label: 'access', kind: 'snippet', insert: 'access domain "${1:example.com}" path "${2:/}";', detail: 'use access domain "..." path "...";', doc: KEYWORD_DOCS.access },
            { label: 'meta', kind: 'snippet', insert: 'meta user agent "${1:property}" "${2:content}";', detail: 'use meta user agent "..." "...";', doc: KEYWORD_DOCS.meta },
        ];
    }
    const { unit } = parse(source, new Reporter());
    const fn = functionAt(unit, offset);
    if (!fn) {
        return [
            { label: 'extern function', kind: 'snippet', insert: 'extern function ${1:name}(${2}) {\n\t$0\n};', doc: KEYWORD_DOCS.extern, preferred: true },
            { label: 'function', kind: 'snippet', insert: 'function ${1:name}(${2}) {\n\t$0\n};', doc: KEYWORD_DOCS.function },
            { label: 'use', kind: 'keyword', doc: KEYWORD_DOCS.use },
        ];
    }
    const out: Suggestion[] = [];
    for (const v of namesInScope(fn, offset)) {
        out.push({ label: v.name, kind: 'variable', detail: v.param ? `parameter of ${fn.name.name}` : 'variable', preferred: true });
    }
    for (const f of unit.functions) {
        out.push({ label: f.name.name, kind: 'function', detail: functionSignature(f), insert: callSnippet(f.name.name, f.params.map((p) => p.name)) });
    }
    for (const p of unit.pragmas) {
        if (p.k === 'url') { out.push({ label: p.name.name, kind: 'unit', detail: `use url ${p.name.name} "${p.url}"`, insert: `${p.name.name}#` }); }
    }
    for (const l of LIBRARIES) {
        out.push({ label: l.name, kind: 'library', detail: l.nonStandard ? 'not a WAP library' : 'WMLScript library', doc: l.doc });
    }
    for (const k of STATEMENT_KEYWORDS) { out.push({ label: k, kind: 'keyword', doc: KEYWORD_DOCS[k] }); }
    return out;
}

/** The hover at `offset`. */
export function hover(source: string, offset: number): Hover | undefined {
    const rep = new Reporter();
    const { tokens, comments } = lex(source, rep);
    if (inComment(comments, offset)) { return undefined; }
    const i = tokenAt(tokens, offset);
    if (i < 0) { return undefined; }
    const t = tokens[i];
    const prev = tokens[i - 1], next = tokens[i + 1];
    const at = (markdown: string): Hover => ({ start: t.start, end: t.end, markdown });
    if (t.kind === 'int' || t.kind === 'float') {
        if (t.kind === 'int') { return at(`integer ${t.num}${t.value !== String(t.num) ? ` (${t.value})` : ''}`); }
        const f = fround(t.num);
        const exact = f === Number(t.value);
        return at(`float ${formatFloat(f)}${exact ? '' : ` (single precision: ${t.value} is stored as ${formatG(f, 9)})`}`);
    }
    if (t.kind === 'word' && Object.prototype.hasOwnProperty.call(KEYWORD_DOCS, t.value) &&
        !(prev && prev.kind === 'op' && prev.value === '.')) {
        return at(`**${t.value}**\n\n${KEYWORD_DOCS[t.value]}`);
    }
    if (t.kind !== 'name' && t.kind !== 'word') { return undefined; }
    // Library.function and Library
    if (prev && prev.kind === 'op' && prev.value === '.' && i >= 2) {
        const lib = libraryByName(tokens[i - 2].value);
        const f = lib && findLibFunction(lib, t.value);
        return f ? at('```wmlscript\n' + signature(f) + '\n```\n' + libDoc(f)) : undefined;
    }
    if (next && next.kind === 'op' && next.value === '.') {
        const lib: Library | undefined = libraryByName(t.value);
        return lib ? at(`**${lib.name}** library${lib.nonStandard ? ' (not a WAP library)' : ''}\n\n${lib.doc}`) : undefined;
    }
    const { unit } = parse(source, new Reporter());
    if (prev && prev.kind === 'op' && prev.value === '#') {
        const alias = tokens[i - 2] ? tokens[i - 2].value : '';
        const p = unit.pragmas.filter((x) => x.k === 'url' && x.name.name === alias)[0] as A.UrlPragma | undefined;
        return at(`function **${t.value}** of ${p ? `"${p.url}"` : `unit ${alias}`}, an extern function there`);
    }
    for (const p of unit.pragmas) {
        if (p.k === 'url' && p.name.name === t.value) { return at(`\`use url ${p.name.name} "${p.url}"\`\n\nAnother compilation unit.`); }
    }
    for (const f of unit.functions) {
        if (f.name.name === t.value && ((next && next.kind === 'op' && next.value === '(') || f.name.start === t.start)) {
            const docComment = leadingComment(source, comments, f.start);
            return at('```wmlscript\n' + functionSignature(f) + '\n```' + (docComment ? '\n' + docComment : ''));
        }
    }
    const fn = functionAt(unit, offset);
    if (fn) {
        for (const v of namesInScope(fn, source.length)) {
            if (v.name === t.value) {
                return at(v.param ? `parameter **${v.name}** of ${fn.name.name}` : `variable **${v.name}** of ${fn.name.name}`);
            }
        }
    }
    return undefined;
}

/** The comment just before a declaration, as text. */
function leadingComment(source: string, comments: Comment[], at: number): string {
    let text = '';
    for (let k = comments.length - 1; k >= 0; k--) {
        const c = comments[k];
        if (c.end > at) { continue; }
        const between = source.substring(c.end, at);
        let blank = true;
        for (let j = 0; j < between.length; j++) { const ch = between.charCodeAt(j); if (ch !== 0x20 && ch !== 0x09 && ch !== 0x0A && ch !== 0x0D) { blank = false; } }
        if (!blank) { break; }
        const body = source.substring(c.start, c.end);
        text = strip(body, c.block) + (text ? '\n' + text : '');
        at = c.start;
    }
    return text;
}

function strip(body: string, block: boolean): string {
    if (!block) { return body.substring(2).trim(); }
    const inner = body.substring(body.charAt(2) === '*' ? 3 : 2, body.length - 2);
    return inner.split('\n').map((l) => {
        let s = l.trim();
        if (s.charAt(0) === '*') { s = s.substring(1).trim(); }
        return s;
    }).join('\n').trim();
}

/** The signature of the call being typed at `offset`. */
export function signatureHelp(source: string, offset: number): SignatureHelp | undefined {
    const rep = new Reporter();
    const { tokens } = lex(source, rep);
    let depth = 0;
    let active = 0;
    let i = tokens.length - 1;
    while (i >= 0 && (tokens[i].kind === 'eof' || tokens[i].start >= offset)) { i--; }
    for (; i >= 0; i--) {
        const t = tokens[i];
        if (t.kind !== 'op') { continue; }
        if (t.value === ')') { depth++; }
        else if (t.value === '(') {
            if (depth === 0) { break; }
            depth--;
        } else if (t.value === ',' && depth === 0) { active++; }
        else if ((t.value === ';' || t.value === '{' || t.value === '}') && depth === 0) { return undefined; }
    }
    if (i < 1) { return undefined; }
    const callee = tokens[i - 1];
    if (callee.kind !== 'name' && callee.kind !== 'word') { return undefined; }
    if (i >= 3 && tokens[i - 2].kind === 'op' && tokens[i - 2].value === '.') {
        const lib = libraryByName(tokens[i - 3].value);
        const f = lib && findLibFunction(lib, callee.value);
        return f ? { label: signature(f), params: f.params, active, doc: f.doc } : undefined;
    }
    const { unit } = parse(source, new Reporter());
    for (const f of unit.functions) {
        if (f.name.name === callee.value) {
            return { label: functionSignature(f), params: f.params.map((p) => p.name), active };
        }
    }
    return undefined;
}
