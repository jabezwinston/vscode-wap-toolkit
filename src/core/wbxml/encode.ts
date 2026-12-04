/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WML 1.3: 14 A Compact Binary Representation of WML
 *
 * The WML compiler: a deck's text to WBXML 1.3. It encodes the tree
 * validateDeck reads, and writes nothing when that finds any error (WML
 * 1.3: 14.2.3: validation is part of tokenising; WML-S-61 to WML-S-65).
 *
 *   - Tags and attributes WML defines are tokens, others literals from the
 *     string table (14.2.2); an attribute's value starts with the longest
 *     value prefix its start token carries (14.3.3), and value tokens stand
 *     for the strings Table 7 names (14.3.4).
 *   - Variables are EXT_I_0 (escape), EXT_I_1 (unesc) or EXT_I_2 (noesc);
 *     one without a conversion takes its context's: escape in %HREF, none
 *     elsewhere (10.3.1, 14.1.1). "$$" is a "$".
 *   - Outside <pre> and xml:space="preserve", each run of white space is one
 *     space, and white space alone between elements that hold no text is
 *     dropped (11.8.1); comments, the XML declaration and the DOCTYPE go;
 *     processing instructions stay (WBXML 1.3: 6.1).
 *   - Strings are UTF-8 (charset 106); the public identifier is the
 *     DOCTYPE's, a known one by number (WBXML 1.3: 7.2), another as a
 *     string, none as 1, "unknown" (5.5).
 */

import { ByteWriter, utf8Encode } from '../util/bytes';
import { Diagnostic } from '../util/diag';
import { isXmlSpace } from '../util/chars';
import { attrValue, getAttr, XmlDocument, XmlElement, XmlNode, XmlPI } from '../xml/dom';
import { attrDef, doctypeByPublicId, isMixed } from '../wml/dtd';
import { scanVars } from '../wml/vars';
import { DeckInfo, validateDeck, ValidateOptions } from '../wml/validate';
import * as T from './tokens';

export interface EncodeResult {
    /** The WBXML, or undefined when the deck has errors. */
    bytes?: Uint8Array;
    diagnostics: Diagnostic[];
    errorCount: number;
    info: DeckInfo;
    /** Sizes of the parts of the output (for the memory report): the body's cards and template among them. */
    sizes?: { header: number; stringTable: number; body: number; parts: EncodedPart[] };
    /** The deck read. */
    doc: XmlDocument;
}

export interface EncodedPart { kind: 'card' | 'template'; id: string; start: number; end: number; bytes: number; }

export function encodeDeck(source: string, options: ValidateOptions = {}): EncodeResult {
    const v = validateDeck(source, options);
    if (v.errorCount || !v.doc.root) {
        return { diagnostics: v.diagnostics, errorCount: Math.max(1, v.errorCount), info: v.info, doc: v.doc };
    }
    const e = new Encoder();
    const body = new ByteWriter(source.length);
    for (const n of v.doc.prolog) { if (n.kind === 'pi') { e.pi(n, body); } }
    e.element(v.doc.root, body, false);
    for (const n of v.doc.epilog) { if (n.kind === 'pi') { e.pi(n, body); } }

    const head = new ByteWriter(16);
    head.u8(T.WBXML_1_3);
    const pid = v.doc.doctype ? v.doc.doctype.publicId : undefined;
    const known = doctypeByPublicId(pid);
    let pidRef = -1;
    if (pid === undefined) { head.mbUint32(T.PUBLIC_ID_UNKNOWN); }
    else if (known) { head.mbUint32(known.wbxml); }
    else { pidRef = e.tableRef(pid); head.mbUint32(0).mbUint32(pidRef); }
    head.mbUint32(106);                                   // UTF-8
    const table = e.table.toBytes();
    head.mbUint32(table.length);
    const headBytes = head.toBytes();
    const bodyBytes = body.toBytes();
    const out = new ByteWriter(headBytes.length + table.length + bodyBytes.length);
    out.bytes(headBytes).bytes(table).bytes(bodyBytes);
    return {
        bytes: out.toBytes(), diagnostics: v.diagnostics, errorCount: 0, info: v.info, doc: v.doc,
        sizes: { header: headBytes.length, stringTable: table.length, body: bodyBytes.length, parts: e.parts },
    };
}

function collapse(s: string): string {
    let out = '';
    let space = false;
    for (let i = 0; i < s.length; i++) {
        if (isXmlSpace(s.charCodeAt(i))) { space = true; continue; }
        if (space) { out += ' '; space = false; }
        out += s.charAt(i);
    }
    return space ? out + ' ' : out;
}

class Encoder {
    readonly table = new ByteWriter(64);
    readonly parts: EncodedPart[] = [];
    private readonly offsets: { [s: string]: number } = {};

    /** WBXML 1.3: 5.7 String Table: the byte offset of s, added once. */
    tableRef(s: string): number {
        if (Object.prototype.hasOwnProperty.call(this.offsets, s)) { return this.offsets[s]; }
        const at = this.table.length;
        this.offsets[s] = at;
        this.table.bytes(utf8Encode(s)).u8(0);
        return at;
    }

    /** WBXML 1.3: 5.8.4.1 Strings: STR_I */
    private str(s: string, out: ByteWriter): void {
        if (!s) { return; }
        out.u8(T.STR_I).bytes(utf8Encode(s)).u8(0);
    }

    /** Attribute value text, with the value tokens of Table 7 in it. */
    private attrText(s: string, out: ByteWriter): void {
        let lit = '';
        let i = 0;
        outer: while (i < s.length) {
            for (const [token, text] of T.ATTR_VALUES_BY_LENGTH) {
                if (s.substring(i, i + text.length) === text) {
                    this.str(lit, out);
                    lit = '';
                    out.u8(token);
                    i += text.length;
                    continue outer;
                }
            }
            lit += s.charAt(i++);
        }
        this.str(lit, out);
    }

    /** Text or an attribute value, its variables as tokens (WML 1.3: 14.2.1 Encoding Variables). */
    private value(s: string, href: boolean, attr: boolean, out: ByteWriter): void {
        for (const seg of scanVars(s).segments) {
            if (seg.kind === 'text') {
                if (attr) { this.attrText(seg.text, out); } else { this.str(seg.text, out); }
                continue;
            }
            const conv = seg.conv || (href ? 'escape' : 'noesc');
            out.u8([T.EXT_I_0, T.EXT_I_1, T.EXT_I_2][T.CONVERSIONS.indexOf(conv)]);
            out.bytes(utf8Encode(seg.name)).u8(0);
        }
    }

    private attribute(el: XmlElement, name: string, value: string, out: ByteWriter): void {
        const starts = T.ATTR_STARTS_BY_NAME[name];
        let prefix = '';
        let token = -1;
        if (starts) {
            for (const [t, p] of starts) {                      // longest prefix first
                if (value.substring(0, p.length) === p) { token = t; prefix = p; break; }
            }
        }
        if (token >= 0) { out.u8(token); } else { out.u8(T.LITERAL).mbUint32(this.tableRef(name)); }
        const def = attrDef(el.name, name);
        const href = !!def && def.type === 'HREF';
        this.value(value.substring(prefix.length), href, true, out);
    }

    /** WBXML 1.3: 5.8.4.4 Processing Instruction: PI, the target, the data, END */
    pi(n: XmlPI, out: ByteWriter): void {
        out.u8(T.PI);
        const starts = T.ATTR_STARTS_BY_NAME[n.target];
        const plain = starts ? starts.filter((s) => s[1] === '') : [];
        if (plain.length) { out.u8(plain[0][0]); } else { out.u8(T.LITERAL).mbUint32(this.tableRef(n.target)); }
        this.str(n.data, out);
        out.u8(T.END);
    }

    element(el: XmlElement, out: ByteWriter, preserveIn: boolean): void {
        if ((el.name === 'card' || el.name === 'template') && el.parent && !el.parent.parent) {
            const from = out.length;
            this.content(el, out, preserveIn);
            this.parts.push({ kind: el.name, id: attrValue(el, 'id') || '', start: el.start, end: el.end, bytes: out.length - from });
            return;
        }
        this.content(el, out, preserveIn);
    }

    private content(el: XmlElement, out: ByteWriter, preserveIn: boolean): void {
        let preserve = preserveIn || el.name === 'pre';
        const sp = getAttr(el, 'xml:space');
        if (sp) { preserve = sp.value === 'preserve'; }
        const mixed = isMixed(el.name);
        const content: XmlNode[] = [];
        for (const c of el.children) {
            if (c.kind === 'comment') { continue; }
            if (c.kind === 'text' && !preserve && !mixed) {
                let blank = true;
                for (let i = 0; i < c.value.length; i++) { if (!isXmlSpace(c.value.charCodeAt(i))) { blank = false; break; } }
                if (blank) { continue; }
            }
            content.push(c);
        }
        // adjacent texts (a CDATA section beside text) are one string
        const merged: XmlNode[] = [];
        for (const c of content) {
            const last = merged[merged.length - 1];
            if (c.kind === 'text' && last && last.kind === 'text') {
                merged[merged.length - 1] = { kind: 'text', value: last.value + c.value, start: last.start, end: c.end, cdata: false, map: last.map };
            } else {
                merged.push(c);
            }
        }
        const attrs = el.attrs.length > 0;
        const has = merged.length > 0;
        if (Object.prototype.hasOwnProperty.call(T.TAGS, el.name)) {
            out.u8(T.TAGS[el.name] | (attrs ? T.TAG_ATTRS : 0) | (has ? T.TAG_CONTENT : 0));
        } else {
            out.u8(attrs ? (has ? T.LITERAL_AC : T.LITERAL_A) : (has ? T.LITERAL_C : T.LITERAL));
            out.mbUint32(this.tableRef(el.name));
        }
        if (attrs) {
            for (const a of el.attrs) { this.attribute(el, a.name, a.value, out); }
            out.u8(T.END);
        }
        if (!has) { return; }
        for (const c of merged) {
            if (c.kind === 'element') { this.element(c, out, preserve); }
            else if (c.kind === 'pi') { this.pi(c, out); }
            else if (c.kind === 'text') { this.value(preserve ? c.value : collapse(c.value), false, false, out); }
        }
        out.u8(T.END);
    }
}
