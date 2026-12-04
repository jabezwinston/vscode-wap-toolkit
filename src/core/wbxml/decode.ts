/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WBXML 1.3: 5 Binary XML Content Structure
 *
 * WBXML to the tree of core/xml/dom (and, through the WML formatter, to
 * text). Any WBXML is read as far as it goes: what does not follow WBXML
 * 1.3 or WML 1.3: 14 is reported at its byte, never thrown.
 *
 *   - Strings are in the document's charset (5.6), else the transport's,
 *     else UTF-8; string table entries are byte offsets (5.7).
 *   - Code page switches are kept apart for tags and attributes (5.8.1).
 *     WML defines page 0 only, so a token of another page is unknown.
 *   - A variable token becomes "$(name:conv)" (escape and unesc written
 *     out, noesc as the context's default), and a "$" of a string "$$", so
 *     the text reads back as the same variables (WML 1.3: 10.3.3).
 */

import { ByteReader, isByteError } from '../util/bytes';
import { Diagnostic, Reporter } from '../util/diag';
import { charsetByMib, decodeText } from '../util/charset';
import { fromCodePoint, isSurrogate } from '../util/text';
import { TextMap, XmlAttr, XmlDocument, XmlElement, XmlNode, XmlPI } from '../xml/dom';
import { attrDef, WML_DOCTYPES } from '../wml/dtd';
import { escapeDollars } from '../wml/vars';
import { WbxCode } from './codes';
import * as T from './tokens';

export interface DecodeResult {
    doc: XmlDocument;
    diagnostics: Diagnostic[];
    errorCount: number;
    version: number;
    /** The public identifier's number (0: a string, in publicIdText). */
    publicId: number;
    publicIdText?: string;
    charset: string;
}

export function decodeWbxml(bytes: Uint8Array, transportCharset?: string): DecodeResult {
    return new Decoder(bytes, transportCharset).run();
}

/** Thrown inside the decoder to stop at the end of the data. */
const TRUNCATED = { truncated: true };

class Decoder {
    private readonly r: ByteReader;
    private readonly rep = new Reporter(true);
    private charset = 'utf-8';
    private tableStart = 0;
    private tableEnd = 0;
    private tagPage = 0;
    private attrPage = 0;
    private readonly doc: XmlDocument = { source: '', prolog: [], root: null, epilog: [] };
    /** Text read but not yet in the tree, kept when the data ends. */
    private pending: (() => void) | null = null;

    constructor(private readonly bytes: Uint8Array, private readonly transportCharset?: string) {
        this.r = new ByteReader(bytes);
    }

    private report(code: string, at: number, end: number, message: string): void {
        this.rep.report(code, at, Math.max(at + 1, end), message);
    }

    run(): DecodeResult {
        let version = 0;
        let publicId = 0;
        let publicIdText: string | undefined;
        try {
            version = this.u8();
            if (version < 0x01 || version > 0x03) {
                this.report(WbxCode.BadVersion, 0, 1, `version byte 0x${version.toString(16)} is not WBXML 1.1 to 1.3`);
            }
            const pidAt = this.r.pos;
            publicId = this.mb();
            let pidIndex = -1;
            if (publicId === 0) { pidIndex = this.mb(); }
            const csAt = this.r.pos;
            const mib = this.mb();
            const cs = mib === 0 ? '' : charsetByMib(mib);
            if (mib !== 0 && !cs) {
                this.report(WbxCode.UnknownCharset, csAt, this.r.pos, `charset ${mib} (an IANA MIBenum) is not one this decoder knows`);
            }
            this.charset = cs || this.transportCharset || 'utf-8';
            const len = this.mb();
            this.tableStart = this.r.pos;
            this.tableEnd = this.tableStart + len;
            if (this.tableEnd > this.bytes.length) {
                this.report(WbxCode.Truncated, this.tableStart, this.bytes.length, `the string table of ${len} bytes runs past the end`);
                this.tableEnd = this.bytes.length;
            }
            this.r.pos = this.tableEnd;
            if (pidIndex >= 0) { publicIdText = this.tableString(pidIndex, pidAt); }
            const known = WML_DOCTYPES.filter((d) => d.wbxml === publicId)[0];
            const dt = known || (publicIdText !== undefined ? undefined : WML_DOCTYPES[2]);
            if (!known && publicId !== 0 && publicId !== T.PUBLIC_ID_UNKNOWN) {
                this.report(WbxCode.NotWml, pidAt, pidAt + 1, `public identifier ${publicId} is not a WML DTD's; read as WML 1.3`);
            }
            this.doc.decl = { version: '1.0', encoding: 'UTF-8', start: 0, end: 0 };
            this.doc.doctype = {
                name: 'wml', start: 0, end: 0,
                publicId: dt ? dt.publicId : publicIdText,
                systemId: dt ? dt.systemId : undefined,
            };
            this.body();
        } catch (e) {
            if (e === TRUNCATED) {
                if (this.pending) { this.pending(); }
                this.report(WbxCode.Truncated, this.bytes.length, this.bytes.length,
                    'Unexpected end of WBXML data: the document ends inside an element or string');
            } else if (isByteError(e)) {
                this.report(WbxCode.BadMbUint, e.offset, e.offset + 1, e.message);
            } else {
                throw e;
            }
        }
        if (!this.doc.root) { this.report(WbxCode.NoRoot, this.r.pos, this.r.pos, 'the document has no root element'); }
        return {
            doc: this.doc, diagnostics: this.rep.list, errorCount: this.rep.errorCount,
            version, publicId, publicIdText, charset: this.charset,
        };
    }

    // ── bytes ────────────────────────────────────────────────────────────

    private u8(): number {
        if (this.r.atEnd()) { throw TRUNCATED; }
        return this.r.u8();
    }

    private peek(): number {
        if (this.r.atEnd()) { throw TRUNCATED; }
        return this.r.peek();
    }

    private mb(): number {
        // a multi-byte integer cut short by the end is the end
        let k = this.r.pos;
        while (k < this.bytes.length && (this.bytes[k] & 0x80)) { k++; }
        if (k >= this.bytes.length) { throw TRUNCATED; }
        return this.r.mbUint32();
    }

    /** An inline string up to its 0x00 (WBXML 1.3: 5.8.4.1 Strings) */
    private inline(): string {
        const start = this.r.pos;
        let k = start;
        while (k < this.bytes.length && this.bytes[k] !== 0) { k++; }
        if (k >= this.bytes.length) { throw TRUNCATED; }
        this.r.pos = k + 1;
        return decodeText(this.bytes, this.charset, start, k);
    }

    /** The string at a byte offset of the table (WBXML 1.3: 5.7 String Table) */
    private tableString(offset: number, at: number): string {
        const start = this.tableStart + offset;
        if (offset < 0 || start >= this.tableEnd) {
            this.report(WbxCode.BadTableOffset, at, this.r.pos, `string table offset ${offset} is past its end (${this.tableEnd - this.tableStart} bytes)`);
            return '';
        }
        let k = start;
        while (k < this.tableEnd && this.bytes[k] !== 0) { k++; }
        return decodeText(this.bytes, this.charset, start, k);
    }

    // ── structure ────────────────────────────────────────────────────────

    private body(): void {
        // pi* element pi*
        while (!this.r.atEnd()) {
            const at = this.r.pos;
            const t = this.peek();
            if (t === T.SWITCH_PAGE) { this.u8(); this.tagPage = this.u8(); continue; }
            if (t === T.PI) {
                this.u8();
                (this.doc.root ? this.doc.epilog : this.doc.prolog).push(this.pi(at));
                continue;
            }
            if (this.doc.root) {
                this.report(WbxCode.TrailingBytes, at, this.bytes.length, `${this.bytes.length - at} bytes follow the root element`);
                this.r.pos = this.bytes.length;
                return;
            }
            this.element(null);
        }
    }

    private pi(at: number): XmlPI {
        const list = this.attributes(true);
        const first = list[0];
        return { kind: 'pi', target: first ? first.name : '', data: first ? first.value : '', start: at, end: this.r.pos };
    }

    private element(parent: XmlElement | null): XmlElement {
        const at = this.r.pos;
        const token = this.u8();
        const id = token & T.TAG_MASK;
        let name: string;
        if (id === T.LITERAL || token === T.LITERAL_A || token === T.LITERAL_C || token === T.LITERAL_AC) {
            const refAt = this.r.pos;
            name = this.tableString(this.mb(), refAt);
            if (!name) {
                this.report(WbxCode.EmptyTag, at, this.r.pos, 'a literal tag with no name');
                name = 'unknown';
            }
        } else if (id < 0x05) {
            this.report(WbxCode.UnknownToken, at, at + 1, `token 0x${token.toString(16)} cannot start an element`);
            name = 'unknown';
        } else if (this.tagPage !== 0) {
            this.report(WbxCode.OtherCodePage, at, at + 1, `tag 0x${id.toString(16)} of code page ${this.tagPage}`);
            name = `unknown-p${this.tagPage}-${id.toString(16)}`;
        } else if (T.TAG_NAMES[id]) {
            name = T.TAG_NAMES[id];
        } else {
            this.report(WbxCode.UnknownTag, at, at + 1, `tag token 0x${id.toString(16)} is not one of WML`);
            name = `unknown-${id.toString(16)}`;
        }
        const el: XmlElement = {
            kind: 'element', name, attrs: [], children: [], parent,
            start: at, end: at, nameEnd: this.r.pos, startTagEnd: this.r.pos, endTagStart: -1,
            selfClosing: false, closed: false,
        };
        // in the tree at once: a document cut short keeps what was read
        if (parent) { parent.children.push(el); } else { this.doc.root = el; }
        if (token & T.TAG_ATTRS) {
            for (const a of this.attributes(false, name)) { el.attrs.push(a); }
        }
        el.startTagEnd = this.r.pos;
        if (!(token & T.TAG_CONTENT)) {
            el.selfClosing = true;
            el.closed = true;
            el.end = this.r.pos;
            return el;
        }
        let text = '';
        let textAt = -1;
        this.pending = (): void => flush();
        const flush = (): void => {
            if (!text) { return; }
            const map = new TextMap();
            map.mark(0, textAt);
            el.children.push({ kind: 'text', value: text, start: textAt, end: this.r.pos, cdata: false, map });
            text = '';
        };
        for (;;) {
            const tAt = this.r.pos;
            const t = this.peek();
            if (t === T.END) {
                this.u8();
                flush();
                el.endTagStart = tAt;
                el.end = this.r.pos;
                el.closed = true;
                return el;
            }
            if (textAt < 0 || !text) { textAt = tAt; }
            switch (t) {
            case T.SWITCH_PAGE: this.u8(); this.tagPage = this.u8(); continue;
            case T.STR_I: this.u8(); text += escapeDollars(this.inline()); continue;
            case T.STR_T: { this.u8(); const ref = this.r.pos; text += escapeDollars(this.tableString(this.mb(), ref)); continue; }
            case T.ENTITY: { this.u8(); text += escapeDollars(this.entity(tAt)); continue; }
            case T.EXT_I_0: case T.EXT_I_1: case T.EXT_I_2:
                this.u8();
                text += this.variable(t - T.EXT_I_0, this.inline(), false);
                continue;
            case T.EXT_T_0: case T.EXT_T_1: case T.EXT_T_2: {
                this.u8();
                const ref = this.r.pos;
                text += this.variable(t - T.EXT_T_0, this.tableString(this.mb(), ref), false);
                continue;
            }
            case T.EXT_0: case T.EXT_1: case T.EXT_2:
                this.u8();
                this.report(WbxCode.ReservedExtension, tAt, tAt + 1, `EXT_${t - T.EXT_0} is reserved in WML`);
                continue;
            case T.OPAQUE: {
                this.u8();
                const n = this.mb();
                this.report(WbxCode.Opaque, tAt, this.r.pos, `${n} bytes of opaque data`);
                if (this.r.pos + n > this.bytes.length) { throw TRUNCATED; }
                this.r.pos += n;
                continue;
            }
            case T.PI:
                flush();
                this.u8();
                el.children.push(this.pi(tAt));
                continue;
            default:
                flush();
                this.element(el);
                this.pending = (): void => flush();
            }
        }
    }

    private entity(at: number): string {
        const cp = this.mb();
        if (cp === 0 || cp > 0x10FFFF || isSurrogate(cp)) {
            this.report(WbxCode.BadEntity, at, this.r.pos, `ENTITY ${cp} is not a character`);
            return '?';
        }
        return fromCodePoint(cp);
    }

    /** A variable token as WML text: the conversion written unless it is the context's default. */
    private variable(kind: number, name: string, href: boolean): string {
        const conv = T.CONVERSIONS[kind];
        if (conv === 'noesc' && !href) { return `$(${name})`; }
        if (conv === 'escape' && href) { return `$(${name})`; }
        return `$(${name}:${conv})`;
    }

    /**
     * WBXML 1.3: 5.8.3 Attribute Code Space (ATTRSTART and ATTRVALUE)
     *
     * Attributes up to END: each a start token (or a
     * literal name) and value parts. A processing instruction (pi) is one.
     */
    private attributes(pi: boolean, element = ''): XmlAttr[] {
        const out: XmlAttr[] = [];
        const st: { cur: { name: string; value: string; at: number; href: boolean } | null } = { cur: null };
        const push = (): void => {
            const cur = st.cur;
            if (!cur) { return; }
            const map = new TextMap();
            map.mark(0, cur.at);
            out.push({
                name: cur.name, value: cur.value, start: cur.at, end: this.r.pos, nameEnd: cur.at + 1,
                valueStart: cur.at, valueEnd: this.r.pos, quote: '"', map,
            });
        };
        const start = (name: string, prefix: string, at: number): void => {
            push();
            const def = attrDef(element, name);
            st.cur = { name, value: pi ? prefix : escapeDollars(prefix), at, href: !!def && def.type === 'HREF' };
        };
        for (;;) {
            const at = this.r.pos;
            const t = this.u8();
            if (t === T.END) { push(); return out; }
            const cur = st.cur;
            const lit = (s: string): string => (pi ? s : escapeDollars(s));
            switch (t) {
            case T.SWITCH_PAGE: this.attrPage = this.u8(); continue;
            case T.STR_I: { const s = this.inline(); if (cur) { cur.value += lit(s); } continue; }
            case T.STR_T: { const ref = this.r.pos; const s = this.tableString(this.mb(), ref); if (cur) { cur.value += lit(s); } continue; }
            case T.ENTITY: { const c = this.entity(at); if (cur) { cur.value += lit(c); } continue; }
            case T.EXT_I_0: case T.EXT_I_1: case T.EXT_I_2: {
                const s = this.inline();
                if (cur) { cur.value += this.variable(t - T.EXT_I_0, s, cur.href); }
                continue;
            }
            case T.EXT_T_0: case T.EXT_T_1: case T.EXT_T_2: {
                const ref = this.r.pos;
                const s = this.tableString(this.mb(), ref);
                if (cur) { cur.value += this.variable(t - T.EXT_T_0, s, cur.href); }
                continue;
            }
            case T.EXT_0: case T.EXT_1: case T.EXT_2:
                this.report(WbxCode.ReservedExtension, at, at + 1, `EXT_${t - T.EXT_0} is reserved in WML`);
                continue;
            case T.OPAQUE: {
                const n = this.mb();
                this.report(WbxCode.Opaque, at, this.r.pos, `${n} bytes of opaque data in an attribute`);
                if (this.r.pos + n > this.bytes.length) { throw TRUNCATED; }
                this.r.pos += n;
                continue;
            }
            case T.LITERAL: {
                const ref = this.r.pos;
                start(this.tableString(this.mb(), ref) || 'unknown', '', at);
                continue;
            }
            default:
                break;
            }
            if (t < 0x80) {
                if (this.attrPage !== 0) {
                    this.report(WbxCode.OtherCodePage, at, at + 1, `attribute 0x${t.toString(16)} of code page ${this.attrPage}`);
                    start(`unknown-p${this.attrPage}-${t.toString(16)}`, '', at);
                } else if (T.ATTR_STARTS[t]) {
                    start(T.ATTR_STARTS[t][0], T.ATTR_STARTS[t][1], at);
                } else {
                    this.report(WbxCode.UnknownAttribute, at, at + 1, `attribute token 0x${t.toString(16)} is not one of WML`);
                    start(`unknown-${t.toString(16)}`, '', at);
                }
            } else if (this.attrPage === 0 && T.ATTR_VALUES[t]) {
                if (cur) { cur.value += lit(T.ATTR_VALUES[t]); }
            } else {
                this.report(this.attrPage === 0 ? WbxCode.UnknownAttribute : WbxCode.OtherCodePage, at, at + 1,
                    `attribute value token 0x${t.toString(16)}${this.attrPage ? ' of code page ' + this.attrPage : ' is not one of WML'}`);
            }
        }
    }
}

/** For tests and callers that want the nodes of a decoded document. */
export type { XmlNode };
