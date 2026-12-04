/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The XML document tree every WML consumer works on — validator, WBXML
 * encoder, renderer, formatter, editor features. Every node keeps where it
 * was in the source, so a problem found anywhere can point at it.
 *
 * Offsets are into the source text as given (line ends not normalised);
 * values are as XML reads them (references resolved, line ends normalised).
 */

/**
 * Maps an index into a value (an attribute's or a text's) back to the
 * source offset it came from, across resolved references and normalised
 * line ends.
 */
export class TextMap {
    private readonly at: number[] = [];
    private readonly src: number[] = [];

    /** From value index `valueIndex` on, the value follows the source from `sourceOffset`. */
    mark(valueIndex: number, sourceOffset: number): void {
        const n = this.at.length;
        if (n && this.at[n - 1] === valueIndex) { this.src[n - 1] = sourceOffset; return; }
        this.at.push(valueIndex);
        this.src.push(sourceOffset);
    }

    /** The source offset of value index i. */
    source(i: number): number {
        let lo = 0;
        let hi = this.at.length - 1;
        if (hi < 0) { return i; }
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.at[mid] <= i) { lo = mid; } else { hi = mid - 1; }
        }
        return this.src[lo] + (i - this.at[lo]);
    }

    /** The source offset just after value index i (after the whole reference it came from). */
    sourceEnd(i: number): number {
        let lo = 0;
        let hi = this.at.length - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (this.at[mid] === i + 1) { return this.src[mid]; }
            if (this.at[mid] < i + 1) { lo = mid + 1; } else { hi = mid - 1; }
        }
        return this.source(i) + 1;
    }
}

export interface XmlText {
    kind: 'text';
    value: string;
    start: number;
    end: number;
    /** Written as a CDATA section (WML 1.3: 7.7). */
    cdata: boolean;
    map: TextMap;
}

export interface XmlComment {
    kind: 'comment';
    value: string;
    start: number;
    end: number;
}

export interface XmlPI {
    kind: 'pi';
    target: string;
    data: string;
    start: number;
    end: number;
}

export interface XmlAttr {
    name: string;
    value: string;
    /** The whole attribute, name to closing quote. */
    start: number;
    end: number;
    nameEnd: number;
    /** Inside the quotes. */
    valueStart: number;
    valueEnd: number;
    /** '"', "'", or '' when the value was not quoted (an error, recovered). */
    quote: string;
    map: TextMap;
}

export interface XmlElement {
    kind: 'element';
    name: string;
    attrs: XmlAttr[];
    children: XmlNode[];
    parent: XmlElement | null;
    /** From '<' of the start tag to '>' of the end tag (or of the start tag when empty). */
    start: number;
    end: number;
    /** Where the name of the start tag ends, and the start tag itself. */
    nameEnd: number;
    startTagEnd: number;
    /** The end tag's '<', when there is one. */
    endTagStart: number;
    selfClosing: boolean;
    /** false: the parser closed it itself (its end tag was missing) — an error was reported. */
    closed: boolean;
}

export type XmlNode = XmlElement | XmlText | XmlComment | XmlPI;

export interface XmlDecl {
    version: string;
    encoding?: string;
    standalone?: string;
    start: number;
    end: number;
}

export interface XmlDoctype {
    name: string;
    publicId?: string;
    systemId?: string;
    internalSubset?: string;
    start: number;
    end: number;
}

export interface XmlDocument {
    source: string;
    decl?: XmlDecl;
    doctype?: XmlDoctype;
    /** Comments and processing instructions before the root element. */
    prolog: XmlNode[];
    root: XmlElement | null;
    /** Whatever follows the root element (only comments and PIs are allowed). */
    epilog: XmlNode[];
}

// ── Reading the tree ──────────────────────────────────────────────────────

export function getAttr(el: XmlElement, name: string): XmlAttr | undefined {
    for (const a of el.attrs) { if (a.name === name) { return a; } }
    return undefined;
}

export function attrValue(el: XmlElement, name: string): string | undefined {
    const a = getAttr(el, name);
    return a ? a.value : undefined;
}

export function childElements(el: XmlElement, name?: string): XmlElement[] {
    const out: XmlElement[] = [];
    for (const c of el.children) {
        if (c.kind === 'element' && (name === undefined || c.name === name)) { out.push(c); }
    }
    return out;
}

/** The text of an element and its descendants, joined. */
export function textContent(node: XmlNode): string {
    if (node.kind === 'text') { return node.value; }
    if (node.kind !== 'element') { return ''; }
    let out = '';
    for (const c of node.children) { out += textContent(c); }
    return out;
}

/** Every element below `root` (and root), in document order. */
export function descendants(root: XmlElement): XmlElement[] {
    const out: XmlElement[] = [];
    (function walk(el: XmlElement): void {
        out.push(el);
        for (const c of el.children) { if (c.kind === 'element') { walk(c); } }
    }(root));
    return out;
}
