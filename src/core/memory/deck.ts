/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WML 1.3:
 *   - 12.2.2 Limited Browser Context Size
 *   - 14 A Compact Binary Representation of WML
 *
 * What a deck costs a phone, worked out from its source: its size as text
 * and as WBXML (with each card's share), the deck as a small browser holds
 * it in memory, what each card offers the user, the variables it sets, and
 * every value long enough to pass a device's limit, with where it is
 * written.
 *
 * The deck in memory is counted as MicroWAP builds it (wap-browser-c
 * src/text/dom.c): a node per element and per run of text, white space
 * collapsed outside <pre>; each run's text with a NUL; for each element
 * its attributes as (attribute, value, NUL) and a closing NUL. Booleans
 * it keeps as flags are not counted. It is an estimate: MicroWAP also
 * keeps same-site links short and drops attributes it never reads.
 */

import { utf8Encode } from '../util/bytes';
import { isXmlSpace, lowerAscii } from '../util/chars';
import { hasScheme, resolveUrl, schemeLength } from '../util/url';
import { XmlDocument, XmlElement } from '../xml/dom';
import { parseXml } from '../xml/parse';
import { buildDeck } from '../wml/deck';
import { attrDef, elementDef } from '../wml/dtd';
import { deckResources, DeckResource } from '../wml/resources';
import { hasDollar, referencedNames } from '../wml/vars';
import { encodeDeck, EncodedPart } from '../wbxml/encode';
import { Diagnostic } from '../util/diag';
import { ValidateOptions } from '../wml/validate';
import { parseUrlCall } from '../wmls/urlcall';
import { Measure } from './profiles';

/** One value that may pass a limit, and where it is written. */
export interface Item {
    value: number;
    start: number;
    end: number;
    /** What it is, for messages: "<card id=\"main\">", "href=\"…\"". */
    what: string;
}

export interface CardMeasure {
    id: string;
    start: number;
    end: number;
    /** Links and fields: what the user moves between. */
    focus: number;
    /** Active <do>s, the template's among them. */
    dos: number;
    /** The most options of one select. */
    options: number;
    /** Its share of the WBXML body. */
    wbxml?: number;
}

/** The deck as MicroWAP holds it (see the head of this file). */
export interface DomMeasure {
    nodes: number;
    strings: number;
    depth: number;
    /** Runs of text long enough that a small browser may split them, each one node (domFor). */
    longRuns: string[];
}

export interface DeckMeasure {
    /** The deck as text, UTF-8. */
    sourceBytes: number;
    /** As WBXML; undefined when it does not compile. */
    wbxml?: { total: number; header: number; stringTable: number; body: number; template?: number };
    dom: DomMeasure;
    /** The <wml> start tag: where what concerns the whole deck is reported. */
    span: { start: number; end: number };
    cards: CardMeasure[];
    variables: { set: string[]; read: string[] };
    units: DeckResource[];
    images: DeckResource[];
    /** Every instance of what a profile limits, by measure. */
    items: { [m in Measure]?: Item[] };
    /** The deck's validation, done on the way. */
    diagnostics: Diagnostic[];
}

export interface MeasureDeckOptions {
    /** The deck's URL: relative links are measured resolved against it when it is http(s) (a file's path is not what a phone sees). */
    url?: string;
    /** How the deck is validated on the way (its diagnostics come back with the figures); default: no advice. */
    validate?: ValidateOptions;
}

/** Booleans and numbers an element keeps as bits (WML 1.3: 9.5.1, 9.7, 10.2, 11.3.2, 11.6.2.1, 11.6.3), not as a value. */
const FLAGS = ['newcontext', 'optional', 'multiple', 'sendreferer', 'emptyok', 'forua', 'tabindex', 'cache-control'];
/** Elements the user moves between on a card. */
const FOCUS = ['a', 'anchor', 'input', 'select'];

function isUnitUrl(url: string): boolean {
    const q = url.indexOf('?');
    const p = lowerAscii(q < 0 ? url : url.substring(0, q));
    return p.substring(p.length - 5) === '.wmls' || p.substring(p.length - 6) === '.wmlsc';
}

function bytesOf(s: string): number { return utf8Encode(s).length; }

/**
 * Text as MicroWAP stores it: a C1 code point (a reference such as &#150;)
 * as the Windows-1252 character it stands for on real pages, where there is
 * one (wap-browser-c src/text/utf8.c utf8_c1).
 */
const C1 = [0x20AC, 0, 0x201A, 0x0192, 0x201E, 0x2026, 0x2020, 0x2021, 0x02C6, 0x2030, 0x0160, 0x2039, 0x0152, 0, 0x017D, 0,
    0, 0x2018, 0x2019, 0x201C, 0x201D, 0x2022, 0x2013, 0x2014, 0x02DC, 0x2122, 0x0161, 0x203A, 0x0153, 0, 0x017E, 0x0178];

function held(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        out += c >= 0x80 && c < 0xA0 && C1[c - 0x80] ? String.fromCharCode(C1[c - 0x80]) : s.charAt(i);
    }
    return out;
}

/** White space outside <pre>: each run of it one space (WML 1.3: 11.8.1). */
function collapsed(s: string): string {
    let out = '';
    let space = false;
    for (let i = 0; i < s.length; i++) {
        if (isXmlSpace(s.charCodeAt(i))) {
            if (!space) { out += ' '; }
            space = true;
            continue;
        }
        space = false;
        out += s.charAt(i);
    }
    return out;
}

/**
 * The attributes MicroWAP keeps of each element (wap-browser-c
 * src/text/wml_data.h wml_el_kept), accesskey on every one; the rest it
 * reads into flags or drops.
 */
const KEPT: { [element: string]: string[] } = {
    template: ['onenterforward', 'onenterbackward', 'ontimer'],
    card: ['id', 'title', 'ontimer', 'onenterforward', 'onenterbackward'],
    access: ['domain', 'path'],
    meta: ['name', 'content', 'http-equiv'],
    go: ['href', 'method', 'accept-charset'],
    do: ['type', 'label', 'name'],
    onevent: ['type'],
    timer: ['value', 'name'],
    setvar: ['name', 'value'],
    postfield: ['name', 'value'],
    p: ['align', 'mode'],
    table: ['columns', 'align', 'title'],
    fieldset: ['title'],
    a: ['href', 'title'],
    anchor: ['title'],
    img: ['src', 'alt', 'width', 'height'],
    input: ['name', 'maxlength', 'format', 'value', 'title'],
    select: ['name', 'value', 'iname', 'ivalue', 'title'],
    option: ['value', 'title', 'onpick'],
    optgroup: ['title'],
};
/** Elements whose text is shown; the text of others is only white space MicroWAP drops. */
const SHOWS_TEXT = ['p', 'card', 'fieldset', 'td', 'a', 'anchor', 'option', 'em', 'strong', 'b', 'i', 'u', 'big', 'small'];
/** Elements that start a line, and those whose edges end one (WML 1.3: 11.8.1). */
const BLOCK = ['br', 'p', 'pre', 'table', 'fieldset'];
const FLOW = ['p', 'card', 'fieldset', 'td'];

/** The deck in memory (see the head of this file). */
export function domOf(root: XmlElement, items: DeckMeasure['items'] = {}): DomMeasure {
    let nodes = 0, strings = 0, depth = 0;
    const longRuns: string[] = [];
    const deep: Item[] = [];
    const walk = (el: XmlElement, level: number, pre: boolean): void => {
        nodes++;
        if (level > depth) { depth = level; }
        // the first level MicroWAP drops (WML_MAX_PARSE_DEPTH 10), with all it holds
        if (level === 11) { deep.push({ value: level, start: el.start, end: el.startTagEnd, what: `<${el.name}>` }); }
        const known = elementDef(el.name) !== undefined;
        const kept = KEPT[el.name] || [];
        let list = 0;
        for (const a of el.attrs) {
            if (a.name === 'accesskey' || (known && kept.indexOf(a.name) >= 0)) { list += 1 + bytesOf(held(a.value)) + 1; }
        }
        if (list) { strings += list + 1; }
        const inPre = pre || el.name === 'pre';
        const showsText = !known || SHOWS_TEXT.indexOf(el.name) >= 0;
        let run = '';
        let last = '';                                   // the last node made here: an element's name, '#text'
        // white space alone before `next` (an element, '' for the end): dropped where layout skips it
        const droppable = (next: string): boolean => {
            if (inPre) { return false; }
            if (!showsText) { return true; }
            if (!next && FLOW.indexOf(el.name) >= 0) { return true; }
            if (next && BLOCK.indexOf(next) >= 0) { return true; }
            if (!last) { return FLOW.indexOf(el.name) >= 0 && el.name !== 'td'; }
            return BLOCK.indexOf(last) >= 0;
        };
        const endRun = (next: string): void => {
            if (!run) { return; }
            const text = held(inPre ? run : collapsed(run));
            run = '';
            if (text === ' ' && droppable(next)) { return; }
            nodes++;
            const n = bytesOf(text);
            strings += n + 1;
            if (n > SHORTEST_RUN) { longRuns.push(text); }
            last = '#text';
        };
        for (const c of el.children) {
            if (c.kind === 'text') { run += c.value; continue; }
            if (c.kind !== 'element') { continue; }      // a comment or a PI does not end the run
            endRun(c.name);
            walk(c, level + 1, inPre);
            last = c.name;
        }
        endRun('');
    };
    walk(root, 1, false);
    if (deep.length) { items.depth = deep; }
    return { nodes, strings, depth, longRuns };
}

/** The least a profile's text buffer holds (MicroWAP on an ESP32: MAX_VAR_VALUE 192 less 6). */
const SHORTEST_RUN = 186;

/**
 * The deck's nodes and string bytes on a device whose text buffer holds
 * `run` bytes: a longer run is stored as several nodes, each cut after its
 * last space in the second half, else where the buffer is full
 * (wap-browser-c src/text/dom.c dom_char, run_cut).
 */
export function domFor(dom: DomMeasure, run: number | undefined): { nodes: number; strings: number } {
    let nodes = dom.nodes;
    let strings = dom.strings;
    if (!run) { return { nodes, strings }; }
    for (const text of dom.longRuns) {
        const b = utf8Encode(text);
        let from = 0;                                   // the buffer holds b[from..at)
        for (let at = 0; at < b.length;) {
            let size = 1;
            while (at + size < b.length && (b[at + size] & 0xC0) === 0x80) { size++; }
            if (at - from >= run) {
                const len = at - from;
                let cut = len;
                while (cut > (len >> 1) && b[from + cut - 1] !== 0x20) { cut--; }
                if (cut <= (len >> 1)) { cut = len; }
                from += cut;
                nodes++;
                strings++;
            }
            at += size;
        }
    }
    return { nodes, strings };
}

/** What a card offers the user: links and fields, and the options of each select. */
export function cardCounts(card: XmlElement): { focus: number; options: number; selects: Array<{ el: XmlElement; options: number }> } {
    let focus = 0, options = 0;
    const selects: Array<{ el: XmlElement; options: number }> = [];
    const count = (s: XmlElement): number => {
        let n = 0;
        for (const o of s.children) {
            if (o.kind !== 'element') { continue; }
            if (o.name === 'option') { n++; } else if (o.name === 'optgroup') { n += count(o); }
        }
        return n;
    };
    (function walk(el: XmlElement): void {
        for (const c of el.children) {
            if (c.kind !== 'element') { continue; }
            if (FOCUS.indexOf(c.name) >= 0) { focus++; }
            if (c.name === 'select') {
                const n = count(c);
                options = Math.max(options, n);
                selects.push({ el: c, options: n });
            }
            walk(c);
        }
    }(card));
    return { focus, options, selects };
}

function add(items: DeckMeasure['items'], m: Measure, item: Item): void {
    (items[m] || (items[m] = [])).push(item);
}

function quote(s: string): string {
    return s.length > 40 ? s.substring(0, 37) + '…' : s;
}

/** What a deck costs a phone (see the head of this file). */
export function measureDeck(source: string, options: MeasureDeckOptions = {}): DeckMeasure {
    const enc = encodeDeck(source, options.validate || { advice: false });
    const doc: XmlDocument = enc.doc && enc.doc.root ? enc.doc : parseXml(source).doc;
    const items: DeckMeasure['items'] = {};
    const m: DeckMeasure = {
        sourceBytes: bytesOf(source),
        dom: { nodes: 0, strings: 0, depth: 0, longRuns: [] },
        span: { start: 0, end: 0 },
        cards: [],
        variables: { set: [], read: [] },
        units: [],
        images: [],
        items,
        diagnostics: enc.diagnostics,
    };
    if (enc.bytes && enc.sizes) {
        const s = enc.sizes;
        m.wbxml = { total: enc.bytes.length, header: s.header, stringTable: s.stringTable, body: s.body };
        for (const p of s.parts) { if (p.kind === 'template') { m.wbxml.template = p.bytes; } }
    }
    const root = doc.root;
    if (!root) { return m; }
    m.span = { start: root.start, end: root.startTagEnd };
    m.dom = domOf(root, items);

    // cards: what each offers the user, and its share of the WBXML
    const parts: { [start: number]: EncodedPart } = {};
    if (enc.sizes) { for (const p of enc.sizes.parts) { parts[p.start] = p; } }
    const deck = buildDeck(doc);
    if (deck) {
        for (const card of deck.cards) {
            const label = card.id ? `<card id="${card.id}">` : `card ${card.index + 1}`;
            const counts = cardCounts(card.el);
            for (const sel of counts.selects) {
                add(items, 'options', { value: sel.options, start: sel.el.start, end: sel.el.startTagEnd, what: `a select of ${label}` });
            }
            const focus = counts.focus, options = counts.options;
            const head = { start: card.el.start, end: card.el.startTagEnd };
            const p = parts[card.el.start];
            m.cards.push({ id: card.id, start: card.el.start, end: card.el.end, focus, dos: card.dos.length, options,
                wbxml: p ? p.bytes : undefined });
            add(items, 'focus', { value: focus, start: head.start, end: head.end, what: label });
            add(items, 'dos', { value: card.dos.length, start: head.start, end: head.end, what: label });
        }
    }

    // variables, values, links; a link measured as the device fetches it, resolved against an http(s) deck
    const scheme = options.url ? lowerAscii(options.url.substring(0, schemeLength(options.url))) : '';
    const base = scheme === 'http' || scheme === 'https' ? options.url : '';
    const set: string[] = [];
    const read: string[] = [];
    const setName = (name: string, at: { start: number; end: number }): void => {
        if (!name || hasDollar(name) || set.indexOf(name) >= 0) { return; }
        set.push(name);
        add(items, 'vars', { value: set.length, start: at.start, end: at.end, what: `"${name}"` });
        add(items, 'varName', { value: bytesOf(name), start: at.start, end: at.end, what: `"${name}"` });
    };
    const all: XmlElement[] = [];
    (function collect(el: XmlElement): void {
        all.push(el);
        for (const c of el.children) {
            if (c.kind === 'element') { collect(c); }
            else if (c.kind === 'text') { for (const n of referencedNames(c.value)) { if (read.indexOf(n) < 0) { read.push(n); } } }
        }
    }(root));
    for (const el of all) {
        for (const a of el.attrs) {
            const at = { start: a.valueStart, end: a.valueEnd };
            for (const n of referencedNames(a.value)) { if (read.indexOf(n) < 0) { read.push(n); } }
            if (FLAGS.indexOf(a.name) < 0) {
                add(items, 'attr', { value: bytesOf(a.value), start: at.start, end: at.end, what: `${a.name}="${quote(a.value)}"` });
            }
            const def = attrDef(el.name, a.name);
            if (def && def.type === 'HREF' && a.value && !hasDollar(a.value)) {
                const abs = base && !hasScheme(a.value) ? resolveUrl(base, a.value) : a.value;
                add(items, 'url', { value: bytesOf(abs), start: at.start, end: at.end, what: `${a.name}="${quote(a.value)}"` });
                const call = parseUrlCall(a.value);
                if (call && a.value.indexOf('(') >= 0) {
                    add(items, 'urlArgs', { value: call.args.length, start: at.start, end: at.end, what: `${call.fn}()` });
                }
            }
        }
        const literal = (name: string): void => {
            const a = el.attrs.filter((x) => x.name === name)[0];
            if (a && !hasDollar(a.value)) {
                add(items, 'varValue', { value: bytesOf(a.value), start: a.valueStart, end: a.valueEnd, what: `${name}="${quote(a.value)}"` });
            }
        };
        const named = (name: string): void => {
            const a = el.attrs.filter((x) => x.name === name)[0];
            if (a) { setName(a.value, { start: a.valueStart, end: a.valueEnd }); }
        };
        switch (el.name) {
        case 'setvar': named('name'); literal('value'); break;
        case 'input': named('name'); literal('value'); break;
        case 'select': named('name'); named('iname'); literal('value'); literal('ivalue'); break;
        case 'timer': named('name'); literal('value'); break;
        }
    }
    m.variables = { set, read };

    for (const r of deckResources(source)) {
        const list = r.call || isUnitUrl(r.url) ? m.units : m.images;
        if (!list.some((u) => u.url === r.url)) { list.push(r); }
    }
    return m;
}
