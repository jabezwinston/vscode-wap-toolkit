/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The XML parser: the only one in the toolkit. It reads a deck into the
 * tree of dom.ts, keeping every position, and reports every way the text
 * falls short of well-formed XML 1.0 (WML 1.3: 7 WML Syntax).
 *
 * It never stops at the first error. Each one is reported, and the parser
 * goes on as wap-browser-c's lenient reader does, so the browser can still
 * show a broken deck when the developer asks it to ("Show anyway"):
 *
 *   - a '&' that starts no reference is a literal '&';
 *   - an unknown entity, or a reference to no character, reads as '?';
 *   - an end tag of an element further up closes the ones inside it;
 *   - a stray end tag is ignored, an element still open at the end closed;
 *   - an unquoted attribute value runs to the next space or '>'.
 *
 * Values are as XML reads them: references resolved, a line end as one
 * "\n" (XML 1.0: 2.11), white space in an attribute value as a space
 * (XML 1.0: 3.3.3). A '$' is plain text here; variables are the WML
 * layer's business.
 */

import { Reporter, Diagnostic } from '../util/diag';
import { isXmlChar, isXmlNameChar, isXmlNameStart, isXmlSpace, isDigit, hexValue, isPubidChar } from '../util/chars';
import { lookupEntity, EntityKind } from '../util/entities';
import { fromCodePoint } from '../util/text';
import { XmlCode } from './codes';
import {
    TextMap, XmlAttr, XmlComment, XmlDecl, XmlDoctype, XmlDocument, XmlElement, XmlNode, XmlPI, XmlText,
} from './dom';

export interface XmlParseOptions {
    /** A named entity beyond XML's five: WML's seven, and HTML 4's with a warning, by default. */
    entity?: (name: string) => { cp: number; kind: EntityKind };
}

export interface XmlParseResult {
    doc: XmlDocument;
    diagnostics: Diagnostic[];
}

export function parseXml(source: string, options: XmlParseOptions = {}): XmlParseResult {
    return new Parser(source, options).run();
}

const PREDEFINED: { [name: string]: string } = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' };

function show(s: string): string {
    return s.length > 40 ? s.substring(0, 37) + '...' : s;
}

class Parser {
    private i = 0;
    private readonly n: number;
    private readonly r = new Reporter();
    private readonly stack: XmlElement[] = [];
    private readonly doc: XmlDocument;
    private readonly entity: (name: string) => { cp: number; kind: EntityKind };

    constructor(private readonly s: string, options: XmlParseOptions) {
        this.n = s.length;
        this.doc = { source: s, prolog: [], root: null, epilog: [] };
        this.entity = options.entity || lookupEntity;
    }

    run(): XmlParseResult {
        const s = this.s;
        if (s.charCodeAt(0) === 0xFEFF) { this.i = 1; }
        if (this.startsWith('<?xml') && (isXmlSpace(s.charCodeAt(this.i + 5)) || s.charAt(this.i + 5) === '?')) {
            this.xmlDecl();
        }
        while (this.i < this.n) {
            if (s.charAt(this.i) !== '<') { this.charData(); continue; }
            const next = s.charAt(this.i + 1);
            if (this.startsWith('<!--')) { this.attach(this.comment()); }
            else if (this.startsWith('<![CDATA[')) { this.cdata(); }
            else if (this.startsWith('<!DOCTYPE')) { this.doctype(); }
            else if (next === '?') { this.pi(); }
            else if (next === '/') { this.endTag(); }
            else if (this.isNameStartAt(this.i + 1)) { this.startTag(); }
            else {
                this.r.report(XmlCode.Unexpected, this.i, this.i + 1, `"<" that starts no tag${next ? ` (followed by "${next}")` : ''}`);
                this.addText('<', this.i, this.i + 1);
                this.i++;
            }
        }
        for (let k = this.stack.length - 1; k >= 0; k--) {
            const el = this.stack[k];
            this.r.report(XmlCode.NotClosed, el.start, el.nameEnd, `<${el.name}> is not closed before the end of the document`);
            el.closed = false;
            el.end = this.n;
        }
        this.stack.length = 0;
        if (!this.doc.root) { this.r.report(XmlCode.NoRoot, 0, Math.min(1, this.n), 'the document has no root element'); }
        for (const d of this.r.list) {
            d.end = Math.min(d.end, this.n);
            d.start = Math.min(d.start, d.end);
        }
        return { doc: this.doc, diagnostics: this.r.list };
    }

    // ── scanning helpers ─────────────────────────────────────────────────

    private startsWith(t: string, at = this.i): boolean { return this.s.substring(at, at + t.length) === t; }

    private cpAt(at: number): number {
        const hi = this.s.charCodeAt(at);
        if (hi >= 0xD800 && hi <= 0xDBFF && at + 1 < this.n) {
            const lo = this.s.charCodeAt(at + 1);
            if (lo >= 0xDC00 && lo <= 0xDFFF) { return 0x10000 + ((hi - 0xD800) << 10) + (lo - 0xDC00); }
        }
        return hi;
    }

    private isNameStartAt(at: number): boolean { return at < this.n && isXmlNameStart(this.cpAt(at)); }

    private skipSpace(): boolean {
        const from = this.i;
        while (this.i < this.n && isXmlSpace(this.s.charCodeAt(this.i))) { this.i++; }
        return this.i > from;
    }

    /** A Name at i (the caller has checked it starts one). */
    private name(): string {
        const from = this.i;
        let first = true;
        while (this.i < this.n) {
            const cp = this.cpAt(this.i);
            if (!(first ? isXmlNameStart(cp) : isXmlNameChar(cp))) { break; }
            this.i += cp >= 0x10000 ? 2 : 1;
            first = false;
        }
        return this.s.substring(from, this.i);
    }

    /** Characters at [from, to) that XML does not allow (XML 1.0: 2.2), one report per run. */
    private checkChars(from: number, to: number): void {
        let k = from;
        while (k < to) {
            const cp = this.cpAt(k);
            const w = cp >= 0x10000 ? 2 : 1;
            if (!isXmlChar(cp)) {
                const start = k;
                while (k < to && !isXmlChar(this.cpAt(k))) { k += this.cpAt(k) >= 0x10000 ? 2 : 1; }
                this.r.report(XmlCode.BadChar, start, k,
                    `character U+${cp.toString(16).toUpperCase()} is not allowed in XML`);
                continue;
            }
            k += w;
        }
    }

    // ── placing nodes ────────────────────────────────────────────────────

    private attach(node: XmlNode): void {
        const top = this.stack.length ? this.stack[this.stack.length - 1] : null;
        if (top) {
            if (node.kind === 'element') { node.parent = top; }
            top.children.push(node);
        } else if (node.kind === 'element' && !this.doc.root) {
            this.doc.root = node;
        } else if (this.doc.root) {
            if (node.kind === 'element' || node.kind === 'text') {
                this.r.report(XmlCode.AfterRoot, node.start, node.kind === 'element' ? node.nameEnd : node.end,
                    node.kind === 'element' ? `<${node.name}> follows the root element <${this.doc.root.name}>`
                        : 'text follows the root element');
            }
            this.doc.epilog.push(node);
        } else {
            if (node.kind === 'text') {
                this.r.report(XmlCode.Unexpected, node.start, node.end, 'text before the root element');
            }
            this.doc.prolog.push(node);
        }
    }

    private addText(value: string, start: number, end: number): void {
        const map = new TextMap();
        map.mark(0, start);
        this.attach({ kind: 'text', value, start, end, cdata: false, map });
    }

    // ── references ───────────────────────────────────────────────────────

    /**
     * WML 1.3: 6.2 Character Entities
     *
     * The reference at i (s[i] is '&'): its text and where it ends, or null
     * for a '&' that starts no reference (reported; the caller keeps the '&').
     */
    private reference(): { text: string; end: number } | null {
        const s = this.s;
        const at = this.i;
        if (s.charAt(at + 1) === '#') {
            let k = at + 2;
            let hex = false;
            if (s.charAt(k) === 'x' || s.charAt(k) === 'X') { hex = true; k++; }
            const digitsFrom = k;
            let cp = 0;
            while (k < this.n && (hex ? hexValue(s.charCodeAt(k)) >= 0 : isDigit(s.charCodeAt(k)))) {
                cp = Math.min(cp * (hex ? 16 : 10) + (hex ? hexValue(s.charCodeAt(k)) : s.charCodeAt(k) - 0x30), 0x7FFFFFFF);
                k++;
            }
            if (k === digitsFrom || s.charAt(k) !== ';') {
                this.r.report(XmlCode.BareAmpersand, at, at + 1, `"${show(s.substring(at, Math.max(k, at + 2)))}" is not a complete character reference`);
                return null;
            }
            const end = k + 1;
            if (hex && s.charAt(at + 2) === 'X') {
                this.r.report(XmlCode.BadCharRef, at, end, `"${s.substring(at, end)}": a hexadecimal reference is written "&#x", lower case`);
            }
            if (!isXmlChar(cp)) {
                this.r.report(XmlCode.BadCharRef, at, end, `"${s.substring(at, end)}" refers to no character XML allows`);
                return { text: '?', end };
            }
            return { text: fromCodePoint(cp), end };
        }
        if (!this.isNameStartAt(at + 1)) {
            this.r.report(XmlCode.BareAmpersand, at, at + 1, '"&" starts no reference');
            return null;
        }
        this.i = at + 1;
        const name = this.name();
        const end = this.i;
        this.i = at;
        if (s.charAt(end) !== ';') {
            this.r.report(XmlCode.BareAmpersand, at, at + 1, `"&${show(name)}" has no ";": "&" starts no reference`);
            return null;
        }
        if (Object.prototype.hasOwnProperty.call(PREDEFINED, name)) { return { text: PREDEFINED[name], end: end + 1 }; }
        const e = this.entity(name);
        if (e.kind === 'unknown' || e.cp < 0) {
            this.r.report(XmlCode.UnknownEntity, at, end + 1, `"&${name};" is not an entity WML knows`);
            return { text: '?', end: end + 1 };
        }
        if (e.kind === 'html') {
            this.r.report(XmlCode.HtmlEntity, at, end + 1,
                `"&${name};" is an HTML entity, not a WML one; it reads as "${fromCodePoint(e.cp)}" (&#${e.cp};)`);
        }
        return { text: fromCodePoint(e.cp), end: end + 1 };
    }

    // ── character data ───────────────────────────────────────────────────

    private charData(): void {
        const s = this.s;
        const start = this.i;
        const map = new TextMap();
        let value = '';
        let runFrom = this.i;          // start of the current verbatim run
        const flush = (to: number): void => {
            if (to > runFrom) { map.mark(value.length, runFrom); value += s.substring(runFrom, to); }
        };
        while (this.i < this.n) {
            const c = s.charAt(this.i);
            if (c === '<') { break; }
            if (c === '&') {
                flush(this.i);
                const ref = this.reference();
                if (ref) {
                    map.mark(value.length, this.i);
                    value += ref.text;
                    this.i = ref.end;
                } else {
                    map.mark(value.length, this.i);
                    value += '&';
                    this.i++;
                }
                map.mark(value.length, this.i);
                runFrom = this.i;
                continue;
            }
            if (c === '\r') {
                flush(this.i);
                map.mark(value.length, this.i);
                value += '\n';
                this.i += s.charAt(this.i + 1) === '\n' ? 2 : 1;
                map.mark(value.length, this.i);
                runFrom = this.i;
                continue;
            }
            if (c === ']' && this.startsWith(']]>')) {
                this.r.report(XmlCode.CdataEndInText, this.i, this.i + 3, '"]]>" may not appear in text');
                this.i += 3;
                continue;
            }
            this.i++;
        }
        flush(this.i);
        map.mark(value.length, this.i);
        this.checkChars(start, this.i);
        const node: XmlText = { kind: 'text', value, start, end: this.i, cdata: false, map };
        if (!this.stack.length) {
            let blank = true;
            for (let k = 0; k < value.length; k++) { if (!isXmlSpace(value.charCodeAt(k))) { blank = false; break; } }
            if (blank) { return; }
        }
        this.attach(node);
    }

    /** WML 1.3: 7.7 CDATA Section */
    private cdata(): void {
        const start = this.i;
        const from = this.i + 9;
        const close = this.s.indexOf(']]>', from);
        const to = close < 0 ? this.n : close;
        if (close < 0) { this.r.report(XmlCode.Unterminated, start, from, 'CDATA section has no "]]>"'); }
        this.checkChars(from, to);
        const map = new TextMap();
        let value = '';
        let k = from;
        map.mark(0, from);
        while (k < to) {
            const c = this.s.charAt(k);
            if (c === '\r') {
                map.mark(value.length, k);
                value += '\n';
                k += this.s.charAt(k + 1) === '\n' ? 2 : 1;
                map.mark(value.length, k);
                continue;
            }
            value += c;
            k++;
        }
        this.i = close < 0 ? this.n : close + 3;
        const node: XmlText = { kind: 'text', value, start, end: this.i, cdata: true, map };
        if (!this.stack.length) {
            this.r.report(this.doc.root ? XmlCode.AfterRoot : XmlCode.Unexpected, start, from, 'CDATA section outside the root element');
        }
        this.attach(node);
    }

    // ── markup ───────────────────────────────────────────────────────────

    /** WML 1.3: 7.4 Comments */
    private comment(): XmlComment {
        const start = this.i;
        const from = this.i + 4;
        let close = this.s.indexOf('-->', from);
        if (close < 0) {
            this.r.report(XmlCode.Unterminated, start, from, 'comment has no "-->"');
            close = this.n;
            this.i = this.n;
        } else {
            this.i = close + 3;
        }
        const body = this.s.substring(from, close);
        const dd = body.indexOf('--');
        if (dd >= 0 || body.charAt(body.length - 1) === '-') {
            const at = dd >= 0 ? from + dd : close - 1;
            this.r.report(XmlCode.DoubleHyphen, at, at + 2, '"--" may not appear inside a comment');
        }
        this.checkChars(from, close);
        return { kind: 'comment', value: body, start, end: this.i };
    }

    /** WML 1.3: 7.8 Processing Instructions */
    private pi(): void {
        const start = this.i;
        this.i += 2;
        if (!this.isNameStartAt(this.i)) {
            this.r.report(XmlCode.BadName, start, start + 2, '"<?" is not followed by a processing instruction target');
        }
        const target = this.isNameStartAt(this.i) ? this.name() : '';
        const close = this.s.indexOf('?>', this.i);
        const to = close < 0 ? this.n : close;
        if (close < 0) { this.r.report(XmlCode.Unterminated, start, this.i, `processing instruction <?${target} has no "?>"`); }
        if (target && to > this.i && !isXmlSpace(this.s.charCodeAt(this.i))) {
            this.r.report(XmlCode.Unexpected, this.i, this.i + 1, `processing instruction target "${target}" runs into its data`);
        }
        let dataFrom = this.i;
        while (dataFrom < to && isXmlSpace(this.s.charCodeAt(dataFrom))) { dataFrom++; }
        const data = this.s.substring(dataFrom, to);
        this.i = close < 0 ? this.n : close + 2;
        if (target.toLowerCase() === 'xml') {
            if (target === 'xml') {
                this.r.report(XmlCode.BadDeclaration, start, this.i, 'the XML declaration must be the first thing in the document');
            } else {
                this.r.report(XmlCode.ReservedPi, start, start + 2 + target.length, `"${target}" is reserved: no processing instruction may be named "xml"`);
            }
            return;
        }
        const node: XmlPI = { kind: 'pi', target, data, start, end: this.i };
        this.attach(node);
    }

    /** WML 1.3: 11.1 Document Prologue — <?xml version="1.0" encoding="..." standalone="..."?> */
    private xmlDecl(): void {
        const start = this.i;
        this.i += 5;
        const pseudo: { name: string; value: string; at: number }[] = [];
        for (;;) {
            const spaced = this.skipSpace();
            if (this.startsWith('?>')) { this.i += 2; break; }
            if (this.i >= this.n || this.s.charAt(this.i) === '<') {
                this.r.report(XmlCode.Unterminated, start, start + 5, 'XML declaration has no "?>"');
                break;
            }
            if (!spaced || !this.isNameStartAt(this.i)) {
                this.r.report(XmlCode.BadDeclaration, this.i, this.i + 1, 'malformed XML declaration');
                const close = this.s.indexOf('?>', this.i);
                this.i = close < 0 ? this.n : close + 2;
                break;
            }
            const at = this.i;
            const name = this.name();
            this.skipSpace();
            if (this.s.charAt(this.i) !== '=') {
                this.r.report(XmlCode.BadDeclaration, at, this.i, `"${name}" in the XML declaration has no value`);
                continue;
            }
            this.i++;
            this.skipSpace();
            const q = this.s.charAt(this.i);
            if (q !== '"' && q !== "'") {
                this.r.report(XmlCode.BadDeclaration, at, this.i, `the value of "${name}" in the XML declaration is not quoted`);
                continue;
            }
            const close = this.s.indexOf(q, this.i + 1);
            const value = this.s.substring(this.i + 1, close < 0 ? this.n : close);
            this.i = close < 0 ? this.n : close + 1;
            pseudo.push({ name, value, at });
        }
        const decl: XmlDecl = { version: '', start, end: this.i };
        const order = ['version', 'encoding', 'standalone'];
        let last = -1;
        for (const p of pseudo) {
            const k = order.indexOf(p.name);
            if (k < 0) {
                this.r.report(XmlCode.BadDeclaration, p.at, p.at + p.name.length, `the XML declaration has no "${p.name}"`);
                continue;
            }
            if (k <= last) {
                this.r.report(XmlCode.BadDeclaration, p.at, p.at + p.name.length, 'the XML declaration lists version, encoding and standalone in that order');
            }
            last = Math.max(last, k);
            if (p.name === 'version') { decl.version = p.value; }
            else if (p.name === 'encoding') { decl.encoding = p.value; }
            else { decl.standalone = p.value; }
        }
        if (!decl.version) {
            this.r.report(XmlCode.BadDeclaration, start, start + 5, 'the XML declaration has no version');
        } else if (decl.version.substring(0, 2) !== '1.' || decl.version.length < 3 || !isDigitsOnly(decl.version.substring(2))) {
            this.r.report(XmlCode.BadDeclaration, start, this.i, `XML version "${decl.version}" is not 1.x`);
        }
        if (decl.standalone !== undefined && decl.standalone !== 'yes' && decl.standalone !== 'no') {
            this.r.report(XmlCode.BadDeclaration, start, this.i, `standalone="${decl.standalone}" is not "yes" or "no"`);
        }
        this.doc.decl = decl;
    }

    /** WML 1.3: 11.1 Document Prologue — <!DOCTYPE wml PUBLIC "..." "..."> */
    private doctype(): void {
        const start = this.i;
        this.i += 9;
        const misplaced = this.doc.doctype || this.doc.root || this.stack.length;
        const dt: XmlDoctype = { name: '', start, end: start };
        const bad = (msg: string): void => { this.r.report(XmlCode.BadDoctype, start, this.i, msg); };
        if (!this.skipSpace() || !this.isNameStartAt(this.i)) { bad('<!DOCTYPE is not followed by the root element\'s name'); }
        else { dt.name = this.name(); }
        const literal = (pubid: boolean): string | undefined => {
            this.skipSpace();
            const q = this.s.charAt(this.i);
            if (q !== '"' && q !== "'") { bad(pubid ? 'PUBLIC is not followed by a quoted public identifier' : 'the system identifier is not quoted'); return undefined; }
            const close = this.s.indexOf(q, this.i + 1);
            const v = this.s.substring(this.i + 1, close < 0 ? this.n : close);
            if (pubid) {
                for (let k = 0; k < v.length; k++) {
                    if (!isPubidChar(v.charCodeAt(k))) { bad(`"${v.charAt(k)}" may not appear in a public identifier`); break; }
                }
            }
            this.i = close < 0 ? this.n : close + 1;
            return v;
        };
        this.skipSpace();
        if (this.startsWith('PUBLIC')) {
            this.i += 6;
            dt.publicId = literal(true);
            this.skipSpace();
            if (this.s.charAt(this.i) === '"' || this.s.charAt(this.i) === "'") { dt.systemId = literal(false); }
            else { bad('a PUBLIC document type declaration needs its system identifier too'); }
        } else if (this.startsWith('SYSTEM')) {
            this.i += 6;
            dt.systemId = literal(false);
        }
        this.skipSpace();
        if (this.s.charAt(this.i) === '[') {
            const from = this.i + 1;
            let k = from;
            while (k < this.n && this.s.charAt(k) !== ']') {
                const c = this.s.charAt(k);
                if (c === '"' || c === "'") { const close = this.s.indexOf(c, k + 1); k = close < 0 ? this.n : close + 1; continue; }
                if (this.startsWith('<!--', k)) { const close = this.s.indexOf('-->', k + 4); k = close < 0 ? this.n : close + 3; continue; }
                k++;
            }
            dt.internalSubset = this.s.substring(from, k);
            this.r.report(XmlCode.InternalSubset, this.i, Math.min(k + 1, this.n), 'the internal DTD subset is ignored');
            this.i = Math.min(k + 1, this.n);
            this.skipSpace();
        }
        if (this.s.charAt(this.i) === '>') { this.i++; }
        else {
            bad('malformed document type declaration');
            const close = this.s.indexOf('>', this.i);
            this.i = close < 0 ? this.n : close + 1;
        }
        dt.end = this.i;
        if (misplaced) {
            this.r.report(XmlCode.BadDoctype, start, start + 9,
                this.doc.doctype ? 'a second document type declaration' : 'the document type declaration must come before the root element');
            return;
        }
        this.doc.doctype = dt;
    }

    private startTag(): void {
        const start = this.i;
        this.i++;
        const name = this.name();
        const el: XmlElement = {
            kind: 'element', name, attrs: [], children: [], parent: null,
            start, end: this.n, nameEnd: this.i, startTagEnd: this.n, endTagStart: -1,
            selfClosing: false, closed: true,
        };
        for (;;) {
            const spaced = this.skipSpace();
            if (this.i >= this.n) {
                this.r.report(XmlCode.Unterminated, start, el.nameEnd, `start tag <${name}> has no ">"`);
                el.startTagEnd = this.n;
                break;
            }
            const c = this.s.charAt(this.i);
            if (c === '>') {
                this.i++;
                el.startTagEnd = this.i;
                break;
            }
            if (c === '/' && this.s.charAt(this.i + 1) === '>') {
                this.i += 2;
                el.startTagEnd = el.end = this.i;
                el.selfClosing = true;
                this.attach(el);
                return;
            }
            if (c === '<') {
                this.r.report(XmlCode.Unterminated, start, el.nameEnd, `start tag <${name}> has no ">" before the next tag`);
                el.startTagEnd = this.i;
                break;
            }
            if (this.isNameStartAt(this.i)) {
                if (!spaced) {
                    this.r.report(XmlCode.NoSpaceBetweenAttributes, this.i, this.i + 1, `attributes of <${name}> must be separated by a space`);
                }
                this.attribute(el);
                continue;
            }
            this.r.report(XmlCode.Unexpected, this.i, this.i + 1, `"${c}" is not allowed in the tag <${name}>`);
            this.i++;
        }
        this.attach(el);
        this.stack.push(el);
    }

    private attribute(el: XmlElement): void {
        const start = this.i;
        const name = this.name();
        const nameEnd = this.i;
        const map = new TextMap();
        const attr: XmlAttr = { name, value: '', start, end: nameEnd, nameEnd, valueStart: nameEnd, valueEnd: nameEnd, quote: '', map };
        const save = this.i;
        this.skipSpace();
        if (this.s.charAt(this.i) !== '=') {
            this.i = save;
            this.r.report(XmlCode.NoValue, start, nameEnd, `attribute "${name}" of <${el.name}> has no value`);
        } else {
            this.i++;
            this.skipSpace();
            const q = this.s.charAt(this.i);
            if (q === '"' || q === "'") {
                attr.quote = q;
                this.i++;
                attr.valueStart = this.i;
                attr.value = this.attrValue(q, map, el);
                attr.valueEnd = this.i;
                if (this.s.charAt(this.i) === q) { this.i++; }
                else { this.r.report(XmlCode.Unterminated, start, attr.valueStart, `the value of "${name}" has no closing ${q}`); }
            } else {
                this.r.report(XmlCode.UnquotedValue, start, Math.max(this.i + 1, nameEnd), `the value of "${name}" in <${el.name}> is not quoted`);
                attr.valueStart = this.i;
                attr.value = this.attrValue('', map, el);
                attr.valueEnd = this.i;
            }
            attr.end = this.i;
        }
        const first = el.attrs.find((a) => a.name === name);
        if (first) {
            this.r.report(XmlCode.DuplicateAttribute, start, nameEnd, `"${name}" is given twice in <${el.name}>`,
                { related: [{ start: first.start, end: first.nameEnd, message: 'first given here' }] });
            return;
        }
        el.attrs.push(attr);
    }

    /** An attribute value up to quote q ('' for an unquoted one: to a space or '>'). */
    private attrValue(q: string, map: TextMap, el: XmlElement): string {
        const s = this.s;
        let value = '';
        let runFrom = this.i;
        const flush = (to: number): void => {
            if (to > runFrom) { map.mark(value.length, runFrom); value += s.substring(runFrom, to); }
        };
        const from = this.i;
        while (this.i < this.n) {
            const c = s.charAt(this.i);
            if (q ? c === q : (isXmlSpace(s.charCodeAt(this.i)) || c === '>' || (c === '/' && s.charAt(this.i + 1) === '>'))) { break; }
            if (c === '<') {
                if (!q) { break; }
                this.r.report(XmlCode.LtInValue, this.i, this.i + 1, `"<" in the value of an attribute of <${el.name}>`);
                if (this.isNameStartAt(this.i + 1) || s.charAt(this.i + 1) === '/') {
                    // a tag: the value's closing quote is missing, unless
                    // the quote comes before this tag's '>'
                    const quoteAt = s.indexOf(q, this.i + 1);
                    const gtAt = s.indexOf('>', this.i + 1);
                    if (quoteAt < 0 || (gtAt >= 0 && gtAt < quoteAt)) { break; }
                }
            }
            if (c === '&') {
                flush(this.i);
                const ref = this.reference();
                map.mark(value.length, this.i);
                if (ref) { value += ref.text; this.i = ref.end; } else { value += '&'; this.i++; }
                map.mark(value.length, this.i);
                runFrom = this.i;
                continue;
            }
            if (c === '\t' || c === '\n' || c === '\r') {
                flush(this.i);
                map.mark(value.length, this.i);
                value += ' ';
                this.i += c === '\r' && s.charAt(this.i + 1) === '\n' ? 2 : 1;
                map.mark(value.length, this.i);
                runFrom = this.i;
                continue;
            }
            this.i++;
        }
        flush(this.i);
        map.mark(value.length, this.i);
        this.checkChars(from, this.i);
        return value;
    }

    private endTag(): void {
        const start = this.i;
        this.i += 2;
        let name = '';
        if (this.isNameStartAt(this.i)) { name = this.name(); }
        else { this.r.report(XmlCode.BadName, start, start + 2, '"</" is not followed by an element name'); }
        this.skipSpace();
        if (this.s.charAt(this.i) === '>') { this.i++; }
        else {
            this.r.report(XmlCode.Unterminated, start, this.i, `end tag </${name}> has no ">"`);
            const gt = this.s.indexOf('>', this.i);
            const lt = this.s.indexOf('<', this.i);
            this.i = gt >= 0 && (lt < 0 || gt < lt) ? gt + 1 : (lt >= 0 ? lt : this.n);
        }
        const end = this.i;
        let k = this.stack.length - 1;
        while (k >= 0 && this.stack[k].name !== name) { k--; }
        if (k < 0) {
            const top = this.stack.length ? this.stack[this.stack.length - 1] : null;
            if (top) {
                this.r.report(XmlCode.EndTagMismatch, start, end, `</${name}> does not close <${top.name}>`,
                    { related: [{ start: top.start, end: top.nameEnd, message: `<${top.name}> is opened here` }] });
            } else {
                this.r.report(XmlCode.StrayEndTag, start, end, `</${name}> closes no element`);
            }
            return;
        }
        for (let j = this.stack.length - 1; j > k; j--) {
            const inner = this.stack[j];
            this.r.report(XmlCode.NotClosed, inner.start, inner.nameEnd, `<${inner.name}> is not closed before </${name}>`,
                { related: [{ start, end, message: `</${name}> is here` }] });
            inner.closed = false;
            inner.end = start;
        }
        const el = this.stack[k];
        el.endTagStart = start;
        el.end = end;
        this.stack.length = k;
    }
}

function isDigitsOnly(s: string): boolean {
    if (!s) { return false; }
    for (let i = 0; i < s.length; i++) { if (!isDigit(s.charCodeAt(i))) { return false; } }
    return true;
}
