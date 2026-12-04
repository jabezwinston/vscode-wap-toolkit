/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * Layout of an XML tree as indented text: the WBXML decoder's output, and
 * the editor's formatter. It changes white space only where the reader
 * cannot tell:
 *
 *   - in element content (no text allowed), each child on its own line;
 *   - in mixed content, a run of white space may become a line end and an
 *     indent (in WML both read as one space, WML 1.3: 11.8.1), but no run
 *     is added where there was none, and none removed ("&nbsp;<u>x</u>"
 *     and "&nbsp; <u>x</u>" stay different);
 *   - preserved content (<pre>, xml:space="preserve") as it is.
 *
 * What is mixed, preserved or a block is the caller's (core/wml/layout
 * knows it for WML).
 */

import { escapeXmlAttr, escapeXmlText, codePointAt, fromCodePoint, unitsOf, replaceAll } from '../util/text';
import { isXmlSpace } from '../util/chars';
import { getAttr, XmlDocument, XmlElement, XmlNode } from './dom';

export interface LayoutOptions {
    /** One level of indentation. */
    indent: string;
    newline: string;
    /** Break mixed content at its white space past this column (0: only where it had line ends). */
    width: number;
    /** Text and elements mix in it: its white space is content. */
    isMixed(name: string): boolean;
    /** Mixed content laid out as a block: its leading and trailing white space go on their own lines. */
    isBlock(name: string): boolean;
    /** Elements after which white space breaks the line (e.g. <br/>). */
    breaksAfter(name: string): boolean;
    /** Characters written as named references. */
    entityFor?(cp: number): string | undefined;
}

export const DEFAULT_LAYOUT: LayoutOptions = {
    indent: '  ',
    newline: '\n',
    width: 0,
    isMixed: () => true,
    isBlock: () => false,
    breaksAfter: () => false,
};

function withEntities(s: string, o: LayoutOptions): string {
    if (!o.entityFor) { return s; }
    let out = '';
    for (let i = 0; i < s.length;) {
        const cp = codePointAt(s, i);
        const name = cp >= 0x80 ? o.entityFor(cp) : undefined;
        out += name ? '&' + name + ';' : fromCodePoint(cp);
        i += unitsOf(cp);
    }
    return out;
}

function startTag(el: XmlElement, o: LayoutOptions): string {
    let s = '<' + el.name;
    for (const a of el.attrs) { s += ' ' + a.name + '="' + withEntities(escapeXmlAttr(a.value), o) + '"'; }
    return s;
}

function isBlank(n: XmlNode): boolean {
    if (n.kind !== 'text' || n.cdata) { return false; }
    for (let i = 0; i < n.value.length; i++) { if (!isXmlSpace(n.value.charCodeAt(i))) { return false; } }
    return true;
}

function preserved(el: XmlElement, inherited: boolean): boolean {
    const sp = getAttr(el, 'xml:space');
    if (sp) { return sp.value === 'preserve'; }
    return inherited;
}

/** Verbatim: preserved content keeps every character. */
function verbatim(n: XmlNode, o: LayoutOptions): string {
    switch (n.kind) {
    case 'text':
        return n.cdata ? '<![CDATA[' + replaceAll(n.value, ']]>', ']]]]><![CDATA[>') + ']]>' : withEntities(escapeXmlText(n.value), o);
    case 'comment': return '<!--' + n.value + '-->';
    case 'pi': return '<?' + n.target + (n.data ? ' ' + n.data : '') + '?>';
    default: {
        if (!n.children.length) { return startTag(n, o) + '/>'; }
        let s = startTag(n, o) + '>';
        for (const c of n.children) { s += verbatim(c, o); }
        return s + '</' + n.name + '>';
    }
    }
}

type Item =
    | { kind: 'ws'; newline: boolean }
    | { kind: 'word'; text: string }
    | { kind: 'node'; node: XmlNode };

/** Mixed content as words, white space runs and nodes. */
function items(children: XmlNode[], o: LayoutOptions): Item[] {
    const out: Item[] = [];
    const ws = (newline: boolean): void => {
        const last = out[out.length - 1];
        if (last && last.kind === 'ws') { last.newline = last.newline || newline; } else { out.push({ kind: 'ws', newline }); }
    };
    for (const c of children) {
        if (c.kind !== 'text' || c.cdata) { out.push({ kind: 'node', node: c }); continue; }
        let word = '';
        let run = false;
        let nl = false;
        for (let i = 0; i <= c.value.length; i++) {
            const ch = i < c.value.length ? c.value.charCodeAt(i) : -1;
            if (ch >= 0 && isXmlSpace(ch)) {
                if (word) { out.push({ kind: 'word', text: withEntities(escapeXmlText(word), o) }); word = ''; }
                run = true;
                if (ch === 0x0A || ch === 0x0D) { nl = true; }
                continue;
            }
            if (run) { ws(nl); run = false; nl = false; }
            if (ch >= 0) { word += c.value.charAt(i); }
        }
        if (word) { out.push({ kind: 'word', text: withEntities(escapeXmlText(word), o) }); }
    }
    return out;
}

export function layoutElement(el: XmlElement, depth: number, o: LayoutOptions, keep = false): string {
    const pad = (d: number): string => { let s = ''; for (let k = 0; k < d; k++) { s += o.indent; } return s; };
    const keepHere = preserved(el, keep || el.name === 'pre');
    if (!el.children.length) { return startTag(el, o) + '/>'; }
    if (keepHere) {
        let s = startTag(el, o) + '>';
        for (const c of el.children) { s += verbatim(c, o); }
        return s + '</' + el.name + '>';
    }
    const nl = o.newline;
    if (!o.isMixed(el.name)) {
        const kids = el.children.filter((c) => !isBlank(c));
        if (!kids.length) { return startTag(el, o) + '/>'; }
        let s = startTag(el, o) + '>';
        for (const c of kids) {
            s += nl + pad(depth + 1) + (c.kind === 'element' ? layoutElement(c, depth + 1, o, keepHere)
                : c.kind === 'text' ? (c.cdata ? verbatim(c, o) : withEntities(escapeXmlText(trimText(c.value)), o)) : verbatim(c, o));
        }
        return s + nl + pad(depth) + '</' + el.name + '>';
    }
    // mixed content
    const list = items(el.children, o);
    const block = o.isBlock(el.name);
    const multiLine = (n: XmlNode): boolean => n.kind === 'element' && !o.isMixed(n.name) && n.children.some((c) => !isBlank(c));
    let s = startTag(el, o) + '>';
    let col = s.length + depth * o.indent.length;
    const inner = pad(depth + 1);
    for (let k = 0; k < list.length; k++) {
        const it = list[k];
        if (it.kind === 'ws') {
            const prev = list[k - 1];
            const next = list[k + 1];
            const first = k === 0;
            const last = k === list.length - 1;
            const nearBlock = (prev && prev.kind === 'node' && (multiLine(prev.node) || (prev.node.kind === 'element' && o.breaksAfter(prev.node.name)))) ||
                (next && next.kind === 'node' && multiLine(next.node));
            const wide = o.width > 0 && col > o.width;
            const brk = it.newline || nearBlock || wide || ((first || last) && block);
            if (brk) {
                const p = last ? pad(depth) : inner;
                s += nl + p;
                col = p.length;
            } else {
                s += ' ';
                col++;
            }
            continue;
        }
        const text = it.kind === 'word' ? it.text
            : it.node.kind === 'element' ? layoutElement(it.node, depth + 1, o, keepHere) : verbatim(it.node, o);
        s += text;
        const lastLine = text.lastIndexOf('\n');
        col = lastLine < 0 ? col + text.length : text.length - lastLine - 1;
    }
    return s + '</' + el.name + '>';
}

function trimText(s: string): string {
    let a = 0;
    let b = s.length;
    while (a < b && isXmlSpace(s.charCodeAt(a))) { a++; }
    while (b > a && isXmlSpace(s.charCodeAt(b - 1))) { b--; }
    return s.substring(a, b);
}

/** A whole document: declaration, document type, prolog, root, epilog. */
export function layoutDocument(doc: XmlDocument, o: LayoutOptions): string {
    const lines: string[] = [];
    if (doc.decl) {
        lines.push('<?xml version="' + (doc.decl.version || '1.0') + '"' +
            (doc.decl.encoding ? ' encoding="' + doc.decl.encoding + '"' : '') +
            (doc.decl.standalone ? ' standalone="' + doc.decl.standalone + '"' : '') + '?>');
    }
    if (doc.doctype) {
        const dt = doc.doctype;
        let s = '<!DOCTYPE ' + dt.name;
        if (dt.publicId !== undefined) {
            s += ' PUBLIC "' + dt.publicId + '"';
            if (dt.systemId !== undefined) { s += o.newline + o.indent + '"' + dt.systemId + '"'; }
        } else if (dt.systemId !== undefined) {
            s += ' SYSTEM "' + dt.systemId + '"';
        }
        if (dt.internalSubset !== undefined) { s += ' [' + dt.internalSubset + ']'; }
        lines.push(s + '>');
    }
    for (const n of doc.prolog) { lines.push(verbatim(n, o)); }
    if (doc.root) { lines.push(layoutElement(doc.root, 0, o)); }
    for (const n of doc.epilog) { lines.push(verbatim(n, o)); }
    return lines.join(o.newline) + o.newline;
}
