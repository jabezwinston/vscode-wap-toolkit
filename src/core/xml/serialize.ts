/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The tree of dom.ts back to XML text, as it is: no layout is added or
 * taken away (the formatter does layout). What parseXml reads from the
 * output is the tree that was written.
 */

import { escapeXmlAttr, escapeXmlText, fromCodePoint, codePointAt, unitsOf, replaceAll } from '../util/text';
import { XmlDocument, XmlElement, XmlNode } from './dom';

export interface SerializeOptions {
    /**
     * The entity to write a character as, instead of itself: WML writes
     * U+00A0 and U+00AD as &nbsp; and &shy; so they stay visible in source.
     * Return undefined to write the character.
     */
    entityFor?: (cp: number) => string | undefined;
    /** Write empty elements as <x></x>, not <x/>. */
    expandEmpty?: boolean;
}

function withEntities(s: string, entityFor: SerializeOptions['entityFor']): string {
    if (!entityFor) { return s; }
    let out = '';
    for (let i = 0; i < s.length;) {
        const cp = codePointAt(s, i);
        const name = cp >= 0x80 ? entityFor(cp) : undefined;
        out += name ? '&' + name + ';' : fromCodePoint(cp);
        i += unitsOf(cp);
    }
    return out;
}

export function serializeNode(node: XmlNode, options: SerializeOptions = {}): string {
    switch (node.kind) {
    case 'text':
        if (node.cdata) { return '<![CDATA[' + replaceAll(node.value, ']]>', ']]]]><![CDATA[>') + ']]>'; }
        return withEntities(escapeXmlText(node.value), options.entityFor);
    case 'comment':
        return '<!--' + node.value + '-->';
    case 'pi':
        return '<?' + node.target + (node.data ? ' ' + node.data : '') + '?>';
    default:
        return serializeElement(node, options);
    }
}

export function serializeElement(el: XmlElement, options: SerializeOptions = {}): string {
    let out = '<' + el.name;
    for (const a of el.attrs) { out += ' ' + a.name + '="' + withEntities(escapeXmlAttr(a.value), options.entityFor) + '"'; }
    if (!el.children.length && !options.expandEmpty) { return out + '/>'; }
    out += '>';
    for (const c of el.children) { out += serializeNode(c, options); }
    return out + '</' + el.name + '>';
}

/** The XML declaration, the document type declaration and the root, one per line. */
export function serializeDocument(doc: XmlDocument, options: SerializeOptions = {}): string {
    const lines: string[] = [];
    if (doc.decl) {
        lines.push('<?xml version="' + (doc.decl.version || '1.0') + '"' +
            (doc.decl.encoding ? ' encoding="' + doc.decl.encoding + '"' : '') +
            (doc.decl.standalone ? ' standalone="' + doc.decl.standalone + '"' : '') + '?>');
    }
    if (doc.doctype) {
        const dt = doc.doctype;
        let s = '<!DOCTYPE ' + dt.name;
        if (dt.publicId !== undefined) { s += ' PUBLIC "' + dt.publicId + '"'; if (dt.systemId !== undefined) { s += ' "' + dt.systemId + '"'; } }
        else if (dt.systemId !== undefined) { s += ' SYSTEM "' + dt.systemId + '"'; }
        lines.push(s + '>');
    }
    for (const n of doc.prolog) { lines.push(serializeNode(n, options)); }
    if (doc.root) { lines.push(serializeElement(doc.root, options)); }
    for (const n of doc.epilog) { lines.push(serializeNode(n, options)); }
    return lines.join('\n') + '\n';
}
