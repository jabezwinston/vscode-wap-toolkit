/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * Editor help for WML, from the DTD (dtd.ts): what may be typed where
 * (completion) and what a name means (hover). Pure, so it is tested without
 * an editor; src/vscode turns it into VS Code's types.
 *
 *   - after "<": the elements the enclosing element's content model takes
 *     (all of them in mixed content, in order and number in element content);
 *   - in a tag: its attributes not yet given, required ones first;
 *   - in a value: an enumeration's values, a deck's card ids after "#";
 *   - after "$" or "$(": the variables the deck sets; after "$(name:": the
 *     conversions.
 */

import { isVarChar, isXmlNameChar, isXmlSpace } from '../util/chars';
import { lookupEntity } from '../util/entities';
import { fromCodePoint } from '../util/text';
import { parseXml } from '../xml/parse';
import { getAttr, XmlElement, XmlNode } from '../xml/dom';
import { AttrDef, childNames, ElementDef, elementDef, ELEMENTS, matchChildren } from './dtd';
import { scanVars } from './vars';

export type CompletionContext =
    | { kind: 'tag'; parent: string | null; prefix: string; start: number }
    | { kind: 'attribute'; element: string; given: string[]; prefix: string; start: number }
    | { kind: 'value'; element: string; attribute: string; prefix: string; start: number }
    | { kind: 'variable'; paren: boolean; prefix: string; start: number }
    | { kind: 'conversion'; prefix: string; start: number }
    | { kind: 'none' };

export interface Suggestion {
    label: string;
    kind: 'element' | 'attribute' | 'value' | 'variable' | 'conversion';
    detail: string;
    /** Markdown. */
    documentation?: string;
    /** A snippet: $1, ${1:x}, ${1|a,b|} and $0 placeholders. */
    snippet?: string;
    /** Sort first (required attributes, expected elements). */
    preferred?: boolean;
}

/** Where the cursor is, from the text before it. */
export function completionContext(text: string, offset: number): CompletionContext {
    const before = text.substring(0, offset);
    const lt = before.lastIndexOf('<');
    const gt = before.lastIndexOf('>');
    if (lt > gt) {
        // inside a tag
        if (before.charAt(lt + 1) === '/' || before.charAt(lt + 1) === '!' || before.charAt(lt + 1) === '?') { return { kind: 'none' }; }
        let i = lt + 1;
        while (i < before.length && isXmlNameChar(before.charCodeAt(i))) { i++; }
        const element = before.substring(lt + 1, i);
        if (i === before.length) { return { kind: 'tag', parent: parentAt(text, lt), prefix: element, start: lt + 1 }; }
        const given: string[] = [];
        for (;;) {
            while (i < before.length && isXmlSpace(before.charCodeAt(i))) { i++; }
            const nameStart = i;
            while (i < before.length && isXmlNameChar(before.charCodeAt(i))) { i++; }
            const name = before.substring(nameStart, i);
            if (i === before.length) { return { kind: 'attribute', element, given, prefix: name, start: nameStart }; }
            while (i < before.length && isXmlSpace(before.charCodeAt(i))) { i++; }
            if (before.charAt(i) !== '=') {
                if (!name) { return { kind: 'none' }; }
                given.push(name);
                continue;
            }
            i++;
            while (i < before.length && isXmlSpace(before.charCodeAt(i))) { i++; }
            const q = before.charAt(i);
            if (q !== '"' && q !== "'") { return { kind: 'none' }; }
            const close = before.indexOf(q, i + 1);
            if (close < 0) {
                const value = before.substring(i + 1);
                const v = variableContext(value, i + 1);
                if (v) { return v; }
                return { kind: 'value', element, attribute: name, prefix: value, start: i + 1 };
            }
            given.push(name);
            i = close + 1;
        }
    }
    // in content
    return variableContext(before.substring(gt + 1), gt + 1) || { kind: 'none' };
}

/** After "$", "$(", "$name", "$(name" or "$(name:conv" at the end of s. */
function variableContext(s: string, base: number): CompletionContext | null {
    let i = s.length;
    while (i > 0 && isVarChar(s.charCodeAt(i - 1))) { i--; }
    const word = s.substring(i);
    if (s.charAt(i - 1) === ':') {
        let j = i - 1;
        while (j > 0 && isVarChar(s.charCodeAt(j - 1))) { j--; }
        if (s.charAt(j - 1) === '(' && s.charAt(j - 2) === '$' && j < i - 1 && !dollarEscaped(s, j - 2)) {
            return { kind: 'conversion', prefix: word, start: base + i };
        }
        return null;
    }
    if (s.charAt(i - 1) === '(' && s.charAt(i - 2) === '$' && !dollarEscaped(s, i - 2)) {
        return { kind: 'variable', paren: true, prefix: word, start: base + i };
    }
    if (s.charAt(i - 1) === '$' && !dollarEscaped(s, i - 1)) {
        return { kind: 'variable', paren: false, prefix: word, start: base + i };
    }
    return null;
}

/** Is the "$" at k the second of a "$$"? */
function dollarEscaped(s: string, k: number): boolean {
    let n = 0;
    while (k - 1 - n >= 0 && s.charAt(k - 1 - n) === '$') { n++; }
    return n % 2 === 1;
}

/** The element still open at offset (the parent of what is typed there). */
function parentAt(text: string, offset: number): string | null {
    const r = parseXml(text.substring(0, offset));
    let el: XmlElement | null = r.doc.root;
    if (!el || el.closed) { return null; }
    for (;;) {
        const cur: XmlElement = el;
        let next: XmlElement | null = null;
        for (let k = cur.children.length - 1; k >= 0; k--) {
            const c: XmlNode = cur.children[k];
            if (c.kind === 'element') { if (!c.closed && !c.selfClosing) { next = c; } break; }
        }
        if (!next) { return cur.name; }
        el = next;
    }
}

function attrDoc(a: AttrDef): string {
    const kind = a.type === 'enum' ? (a.values || []).map((v) => '`' + v + '`').join(' | ') : a.type;
    const notes: string[] = [];
    if (a.required) { notes.push('required'); }
    if (a.default !== undefined) { notes.push(`default \`${a.default}\``); }
    if (a.fixed !== undefined) { notes.push(`always \`${a.fixed}\``); }
    if (a.since) { notes.push(`WML ${a.since}`); }
    if (a.type === 'vdata' || a.type === 'HREF' || a.type === 'ContentType') { notes.push('may hold variables'); }
    return `${a.doc}\n\nType: ${kind}${notes.length ? ' · ' + notes.join(' · ') : ''}`;
}

function elementDoc(e: ElementDef): string {
    const model = e.model.kind === 'empty' ? 'EMPTY' : e.model.kind === 'mixed'
        ? (e.model.allowed.length ? '(#PCDATA | ' + e.model.allowed.join(' | ') + ')*' : '(#PCDATA)*') : e.model.source;
    const req = Object.keys(e.attrs).filter((k) => e.attrs[k].required);
    return `${e.doc}\n\n\`<!ELEMENT ${e.name} ${model}>\`` +
        (req.length ? `\n\nRequired: ${req.join(', ')}` : '') +
        `\n\n${e.spec}${e.since ? ` (WML ${e.since})` : ''}`;
}

function elementSnippet(e: ElementDef): string {
    let s = e.name;
    let n = 1;
    for (const name of Object.keys(e.attrs)) {
        const a = e.attrs[name];
        if (!a.required) { continue; }
        s += a.type === 'enum' && a.values ? ` ${name}="\${${n}|${a.values.join(',')}|}"` : ` ${name}="\${${n}}"`;
        n++;
    }
    if (e.model.kind === 'empty') { return s + '/>'; }
    if (e.model.kind === 'mixed') { return s + `>\${${n}}</${e.name}>`; }
    return s + `>\n\t\${${n}}\n</${e.name}>`;
}

/** The deck's card ids and the variables it sets, for values and variables. */
function deckNames(text: string): { cards: string[]; vars: string[] } {
    const r = parseXml(text);
    const cards: string[] = [];
    const vars: string[] = [];
    const add = (list: string[], v: string | undefined): void => { if (v && list.indexOf(v) < 0) { list.push(v); } };
    const walk = (el: XmlElement): void => {
        if (el.name === 'card') { const id = getAttr(el, 'id'); if (id) { add(cards, id.value); } }
        if (el.name === 'input' || el.name === 'select' || el.name === 'timer' || el.name === 'setvar') {
            const n = getAttr(el, 'name');
            if (n && n.value.indexOf('$') < 0) { add(vars, n.value); }
            const i = getAttr(el, 'iname');
            if (i) { add(vars, i.value); }
        }
        for (const c of el.children) { if (c.kind === 'element') { walk(c); } }
    };
    if (r.doc.root) { walk(r.doc.root); }
    return { cards, vars };
}

/** What to offer in a context. */
export function suggestions(ctx: CompletionContext, text: string): Suggestion[] {
    switch (ctx.kind) {
    case 'tag': {
        const parent = ctx.parent ? elementDef(ctx.parent) : undefined;
        let names = parent ? childNames(parent) : ['wml'];
        let expected: string[] = [];
        if (parent && parent.model.kind === 'children') {
            // what may come next, given the children already there
            const r = parseXml(text);
            const open = findOpen(r.doc.root, ctx.parent as string, ctx.start);
            const have = open ? open.children.filter((c) => c.kind === 'element' && c.start < ctx.start).map((c) => (c as XmlElement).name) : [];
            const m = matchChildren(parent.model.nfa, have.concat(['\u0000']));
            expected = m.expected.filter((x) => x);
            if (expected.length) { names = expected; }
        }
        if (!parent && ctx.parent) { names = Object.keys(ELEMENTS); }
        return names.map((n) => {
            const e = ELEMENTS[n];
            return {
                label: n, kind: 'element', detail: `<${n}>`, documentation: elementDoc(e),
                snippet: elementSnippet(e), preferred: expected.indexOf(n) >= 0,
            } as Suggestion;
        });
    }
    case 'attribute': {
        const e = elementDef(ctx.element);
        if (!e) { return []; }
        return Object.keys(e.attrs).filter((n) => ctx.given.indexOf(n) < 0).map((n) => {
            const a = e.attrs[n];
            return {
                label: n, kind: 'attribute', detail: a.required ? 'required' : a.type,
                documentation: attrDoc(a), preferred: !!a.required,
                snippet: a.type === 'enum' && a.values ? `${n}="\${1|${a.values.join(',')}|}"` : `${n}="$1"`,
            } as Suggestion;
        });
    }
    case 'value': {
        const e = elementDef(ctx.element);
        const a = e && Object.prototype.hasOwnProperty.call(e.attrs, ctx.attribute) ? e.attrs[ctx.attribute] : undefined;
        if (!a) { return []; }
        if (a.values) {
            return a.values.map((v) => ({ label: v, kind: 'value', detail: `${ctx.attribute} value`, preferred: v === a.default } as Suggestion));
        }
        if (ctx.element === 'do' && ctx.attribute === 'type') {
            return ['accept', 'prev', 'help', 'reset', 'options', 'delete', 'unknown'].map((v) => ({ label: v, kind: 'value', detail: 'do type' } as Suggestion));
        }
        if (ctx.element === 'onevent' && ctx.attribute === 'type') {
            return ['onenterforward', 'onenterbackward', 'ontimer', 'onpick'].map((v) => ({ label: v, kind: 'value', detail: 'intrinsic event' } as Suggestion));
        }
        if (a.type === 'HREF' && ctx.prefix.charAt(0) === '#') {
            return deckNames(text).cards.map((id) => ({ label: '#' + id, kind: 'value', detail: 'card of this deck' } as Suggestion));
        }
        return [];
    }
    case 'variable':
        return deckNames(text).vars.map((v) => ({
            label: v, kind: 'variable', detail: 'set in this deck',
            snippet: ctx.paren ? v : v,
        } as Suggestion));
    case 'conversion':
        return [
            { label: 'escape', kind: 'conversion', detail: 'URL-escape the value (the default in %HREF attributes)' },
            { label: 'noesc', kind: 'conversion', detail: 'the value as it is (the default elsewhere)' },
            { label: 'unesc', kind: 'conversion', detail: 'URL-unescape the value' },
        ];
    default:
        return [];
    }
}

function findOpen(root: XmlElement | null, name: string, before: number): XmlElement | null {
    let found: XmlElement | null = null;
    const walk = (el: XmlElement): void => {
        if (el.start >= before) { return; }
        if (el.name === name && el.startTagEnd <= before && (!el.closed || el.endTagStart < 0 || el.endTagStart >= before)) { found = el; }
        for (const c of el.children) { if (c.kind === 'element') { walk(c); } }
    };
    if (root) { walk(root); }
    return found;
}

// ── Hover ─────────────────────────────────────────────────────────────────

export interface HoverInfo {
    /** Markdown. */
    contents: string;
    start: number;
    end: number;
}

/** What the name, reference or entity at offset means. */
export function hoverAt(text: string, offset: number): HoverInfo | null {
    const r = parseXml(text);
    let hit: HoverInfo | null = null;
    const walk = (el: XmlElement): void => {
        if (offset < el.start || offset > el.end) { return; }
        const def = elementDef(el.name);
        if (offset >= el.start && offset <= el.nameEnd) {
            hit = def ? { contents: `**<${el.name}>** — ${elementDoc(def)}`, start: el.start + 1, end: el.nameEnd }
                : { contents: `**<${el.name}>** is not a WML element; user agents ignore the tag and show its content (WML 1.3: 12.4).`, start: el.start + 1, end: el.nameEnd };
            return;
        }
        if (el.endTagStart >= 0 && offset >= el.endTagStart && offset <= el.end) {
            if (def) { hit = { contents: `**</${el.name}>** — ${def.doc}`, start: el.endTagStart + 2, end: el.end - 1 }; }
            return;
        }
        for (const a of el.attrs) {
            if (offset >= a.start && offset <= a.nameEnd) {
                const ad = def && Object.prototype.hasOwnProperty.call(def.attrs, a.name) ? def.attrs[a.name] : undefined;
                hit = { contents: ad ? `**${a.name}** on <${el.name}> — ${attrDoc(ad)}` : `**${a.name}** is not an attribute of <${el.name}>; user agents ignore it.`, start: a.start, end: a.nameEnd };
                return;
            }
            if (offset >= a.valueStart && offset <= a.valueEnd) {
                hit = referenceAt(text, a.valueStart, a.valueEnd, offset);
                return;
            }
        }
        for (const c of el.children) {
            if (c.kind === 'element') { walk(c); if (hit) { return; } }
            else if (c.kind === 'text' && offset >= c.start && offset <= c.end) { hit = referenceAt(text, c.start, c.end, offset); return; }
        }
    };
    if (r.doc.root) { walk(r.doc.root); }
    return hit;
}

/** A variable reference or entity in source[start, end) around offset. */
function referenceAt(text: string, start: number, end: number, offset: number): HoverInfo | null {
    // an entity reference
    let a = offset;
    while (a > start && text.charAt(a) !== '&' && text.charAt(a) !== ';' && !isXmlSpace(text.charCodeAt(a))) { a--; }
    if (text.charAt(a) === '&') {
        const semi = text.indexOf(';', a);
        if (semi > 0 && semi < end && semi - a < 12 && offset <= semi) {
            const name = text.substring(a + 1, semi);
            let cp = -1;
            let note = '';
            if (name.charAt(0) === '#') {
                cp = name.charAt(1) === 'x' ? parseInt(name.substring(2), 16) : parseInt(name.substring(1), 10);
                note = 'a character reference';
            } else {
                const e = lookupEntity(name);
                cp = e.cp;
                note = e.kind === 'wml' ? 'a WML entity' : e.kind === 'html' ? 'an HTML entity, not WML\'s: write &#' + e.cp + '; instead' : 'not an entity WML knows';
            }
            if (cp >= 0 && cp <= 0x10FFFF) {
                const hex = cp.toString(16).toUpperCase();
                return { contents: `\`${fromCodePoint(cp)}\` U+${'0000'.substring(hex.length) + hex} — ${note}`, start: a, end: semi + 1 };
            }
            return { contents: note, start: a, end: semi + 1 };
        }
    }
    // a variable reference (in the raw source: entities are rare in references)
    const raw = text.substring(start, end);
    for (const seg of scanVars(raw, true).segments) {
        if (seg.kind === 'var' && offset >= start + seg.start && offset <= start + seg.end) {
            const conv = seg.conv ? `, converted with **${seg.conv}**` : '';
            return {
                contents: `WML variable **${seg.name}**${conv} (WML 1.3: 10.3.1). An unset variable reads as "".`,
                start: start + seg.start, end: start + seg.end,
            };
        }
    }
    return null;
}
