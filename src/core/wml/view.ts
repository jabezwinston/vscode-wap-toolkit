/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WML 1.3: 11.8 Text
 *
 * What a card shows, independent of how it is drawn: a tree of view nodes
 * with every variable substituted, fields as their current state, links
 * and fields numbered for the user agent. Two renderers draw it: the page
 * runtime's DOM (src/webview/render.ts, docs/render-dom.md) and viewText()
 * below, the lines a reader sees, which the tests and the harness read.
 *
 * The view holds no markup: text is text, so nothing a deck or a variable
 * holds can become HTML.
 */

import { attrValue, XmlElement, XmlNode } from '../xml/dom';
import { isDigits } from '../util/chars';
import { collapseXmlSpace, trimXmlSpace } from '../util/text';
import { Card, childTask, Task } from './deck';
import { Field, FieldState, fieldOf, inputHint } from './fields';

export type Align = 'left' | 'center' | 'right';

export interface ViewOption {
    /** From 1, as iname counts. */
    index: number;
    label: string;
    title: string;
    /** Its optgroups' titles, outermost first. */
    groups: string[];
    selected: boolean;
}

export type ViewNode =
    | { k: 'text'; text: string }
    | { k: 'br' }
    | { k: 'p'; align: Align; nowrap: boolean; children: ViewNode[] }
    | { k: 'pre'; children: ViewNode[] }
    /** Text style; 'span' is an element WML does not know, shown as its content (WML 1.3: 12.4). */
    | { k: 'style'; tag: 'b' | 'i' | 'u' | 'em' | 'strong' | 'big' | 'small' | 'span'; children: ViewNode[] }
    /** An <a> or <anchor>: `link` indexes View.links. */
    | { k: 'link'; link: number; title: string; accesskey: string; children: ViewNode[] }
    /** `image` indexes View.images. */
    | { k: 'img'; image: number; alt: string; align: string; width: string; height: string; hspace: string; vspace: string }
    /** `field` indexes View.fields. */
    | { k: 'input'; field: number; name: string; password: boolean; value: string; title: string; hint: string;
        optional: boolean; maxLength: number; size: number; invalid: string }
    | { k: 'select'; field: number; name: string; title: string; multiple: boolean; options: ViewOption[] }
    | { k: 'fieldset'; title: string; children: ViewNode[] }
    | { k: 'table'; title: string; columns: number; align: Align[]; rows: ViewNode[][][] }
    /** Where a link's fragment points in a web page (an id, or <a name>): nothing is drawn. */
    | { k: 'anchor'; name: string };

/** A link; `fragment`: one to a place in the same web page, which scrolls there. */
export interface ViewLink { task: Task; title: string; fragment?: string; }
export interface ViewImage {
    /** The substituted, resolved URL ('' when none), and localsrc. */
    url: string;
    localsrc: string;
    /** The picture to show: a data URI, once loaded; '' while there is none (the alt shows). */
    data: string;
}
export interface ViewDo { index: number; type: string; label: string; }

export interface View {
    title: string;
    body: ViewNode[];
    links: ViewLink[];
    fields: Field[];
    images: ViewImage[];
    dos: ViewDo[];
}

export interface ViewContext {
    /** A vdata value substituted; `href`: the escape conversion by default (%HREF). */
    sub(s: string, href?: boolean): string;
    /** An absolute URL for a substituted reference. */
    resolve(url: string): string;
    /** A field's state, by its position in the card. */
    field(index: number, f: Field): FieldState;
    /** The picture for an image URL, if it has been loaded. */
    image(url: string): string;
}

const STYLES = ['b', 'i', 'u', 'em', 'strong', 'big', 'small'];

class Builder {
    readonly links: ViewLink[] = [];
    readonly fields: Field[] = [];
    readonly images: ViewImage[] = [];
    /** A paragraph without mode takes the one before it (WML 1.3: 11.8.3). */
    private nowrap = false;

    constructor(private readonly ctx: ViewContext) {}

    nodes(children: XmlNode[]): ViewNode[] {
        const out: ViewNode[] = [];
        for (const c of children) {
            if (c.kind === 'text') {
                const t = this.ctx.sub(c.value);
                if (t) { out.push({ k: 'text', text: t }); }
            } else if (c.kind === 'element') {
                const n = this.element(c);
                if (n) { out.push(n); }
            }
        }
        return out;
    }

    element(el: XmlElement): ViewNode | null {
        const a = (name: string): string => attrValue(el, name) || '';
        switch (el.name) {
        case 'p': {
            const mode = a('mode');
            if (mode === 'nowrap' || mode === 'wrap') { this.nowrap = mode === 'nowrap'; }
            const align = a('align');
            return {
                k: 'p', align: align === 'center' || align === 'right' ? align : 'left', nowrap: this.nowrap,
                children: this.nodes(el.children),
            };
        }
        case 'pre': return { k: 'pre', children: this.nodes(el.children) };
        case 'br': return { k: 'br' };
        case 'a': {
            const link = this.links.length;
            this.links.push({ task: goHref(a('href')), title: this.ctx.sub(a('title')) });
            return { k: 'link', link, title: this.ctx.sub(a('title')), accesskey: a('accesskey'), children: this.nodes(el.children) };
        }
        case 'anchor': {
            const link = this.links.length;
            this.links.push({ task: childTask(el) || { kind: 'noop' }, title: this.ctx.sub(a('title')) });
            return { k: 'link', link, title: this.ctx.sub(a('title')), accesskey: a('accesskey'), children: this.nodes(el.children) };
        }
        case 'img': {
            const image = this.images.length;
            const src = this.ctx.sub(a('src'), true);
            const url = src ? this.ctx.resolve(src) : '';
            this.images.push({ url, localsrc: this.ctx.sub(a('localsrc')), data: url ? this.ctx.image(url) : '' });
            return {
                k: 'img', image, alt: this.ctx.sub(a('alt')), align: a('align'), width: a('width'), height: a('height'),
                hspace: a('hspace'), vspace: a('vspace'),
            };
        }
        case 'input': case 'select': {
            const f = fieldOf(el)!;
            const field = this.fields.length;
            this.fields.push(f);
            const st = this.ctx.field(field, f);
            if (f.kind === 'input') {
                const s = st.kind === 'input' ? st : { value: '', invalid: '' };
                return {
                    k: 'input', field, name: f.name, password: f.password, value: s.value, title: this.ctx.sub(f.title),
                    hint: inputHint(f), optional: f.emptyOk, maxLength: f.maxLength, size: f.size, invalid: s.invalid || '',
                };
            }
            const selected = st.kind === 'select' ? st.selected : [];
            return {
                k: 'select', field, name: f.name, title: this.ctx.sub(f.title), multiple: f.multiple,
                options: f.options.map((o, i) => ({
                    index: i + 1, label: this.ctx.sub(o.label), title: this.ctx.sub(o.title),
                    groups: o.groups.map((g) => this.ctx.sub(g)), selected: selected.indexOf(i + 1) >= 0,
                })),
            };
        }
        case 'fieldset': return { k: 'fieldset', title: this.ctx.sub(a('title')), children: this.nodes(el.children) };
        case 'table': return this.table(el);
        case 'do': case 'onevent': case 'timer': case 'go': case 'prev': case 'refresh': case 'noop':
        case 'setvar': case 'postfield':
            return null;
        default:
            if (STYLES.indexOf(el.name) >= 0) {
                return { k: 'style', tag: el.name as 'b' | 'i' | 'u' | 'em' | 'strong' | 'big' | 'small', children: this.nodes(el.children) };
            }
            return { k: 'style', tag: 'span', children: this.nodes(el.children) };
        }
    }

    /**
     * WML 1.3: 11.8.5 The Table Element
     *
     * Rows of `columns` cells: a short row padded with empty cells, the cells
     * past the last column joined into it with a space between.
     */
    table(el: XmlElement): ViewNode {
        const cols = attrValue(el, 'columns') || '';
        const columns = isDigits(trimXmlSpace(cols)) ? parseInt(trimXmlSpace(cols), 10) : 0;
        const alignStr = attrValue(el, 'align') || '';
        const align: Align[] = [];
        for (let i = 0; i < Math.max(columns, 1); i++) {
            const c = alignStr.charAt(i).toUpperCase();
            align.push(c === 'C' ? 'center' : c === 'R' ? 'right' : 'left');
        }
        const rows: ViewNode[][][] = [];
        for (const tr of el.children) {
            if (tr.kind !== 'element' || tr.name !== 'tr') { continue; }
            const cells: ViewNode[][] = [];
            for (const td of tr.children) {
                if (td.kind === 'element' && td.name === 'td') { cells.push(this.nodes(td.children)); }
            }
            if (columns > 0) {
                while (cells.length > columns) {
                    const extra = cells.splice(columns, 1)[0];
                    cells[columns - 1] = cells[columns - 1].concat([{ k: 'text', text: ' ' }], extra);
                }
                while (cells.length < columns) { cells.push([]); }
            }
            rows.push(cells);
        }
        return { k: 'table', title: this.ctx.sub(attrValue(el, 'title') || ''), columns, align, rows };
    }
}

function goHref(href: string): Task {
    return {
        kind: 'go', href, method: 'get', sendreferer: false, acceptCharset: '', noCache: false,
        enctype: 'application/x-www-form-urlencoded', postfields: [], setvars: [],
    };
}

/** The view of a card: its body, links, fields, images and <do>s. */
export function buildView(card: Card, ctx: ViewContext): View {
    const b = new Builder(ctx);
    const body = b.nodes(card.el.children);
    return {
        title: collapseXmlSpace(ctx.sub(card.title)),
        body,
        links: b.links,
        fields: b.fields,
        images: b.images,
        dos: card.dos.map((d, index) => ({ index, type: d.type, label: collapseXmlSpace(ctx.sub(d.label)) || defaultLabel(d.type) })),
    };
}

/** A <do> with no label: its type, as a phone names the key (WML 1.3: 9.7). */
export function defaultLabel(type: string): string {
    switch (type) {
    case 'accept': return 'OK';
    case 'prev': return 'Back';
    case 'help': return 'Help';
    case 'reset': return 'Reset';
    case 'options': return 'Options';
    case 'delete': return 'Delete';
    default: return type || 'Do';
    }
}

// ── The text renderer ─────────────────────────────────────────────────────

/** What a select shows closed: the chosen option, or for a multiple choice each one. */
export function selectSummary(n: { multiple: boolean; options: ViewOption[] }): string {
    const chosen = n.options.filter((o) => o.selected).map((o) => o.label);
    return chosen.join(', ');
}

/**
 * The view as the lines a reader sees: blocks break lines, table cells are
 * spaced, <pre> keeps its spaces, a select shows "<Chosen>", an empty input
 * "[Title]", an image its alt text. White space is collapsed elsewhere.
 */
export function viewText(nodes: ViewNode[]): string[] {
    const lines: string[] = [];
    let cur = '';
    let pre = 0;
    const flush = (): void => {
        const line = pre > 0 ? cur : collapseXmlSpace(cur);
        if (line.length) { lines.push(line); }
        cur = '';
    };
    const emit = (t: string): void => {
        if (pre > 0) {
            for (let i = 0; i < t.length; i++) { if (t.charAt(i) === '\n') { flush(); } else { cur += t.charAt(i); } }
        } else { cur += t; }
    };
    const walk = (list: ViewNode[]): void => {
        for (const n of list) {
            switch (n.k) {
            case 'text': emit(n.text); break;
            case 'br': flush(); break;
            case 'p': case 'fieldset':
                flush();
                if (n.k === 'fieldset' && n.title) { emit(n.title); flush(); }
                walk(n.children);
                flush();
                break;
            case 'pre': flush(); pre++; walk(n.children); flush(); pre--; break;
            case 'style': case 'link': walk(n.children); break;
            case 'img': emit(n.alt); break;
            case 'anchor': break;
            case 'input':
                if (n.value) { emit(n.password ? repeat('*', n.value.length) : n.value); }
                else if (n.title) { emit('[' + n.title + ']'); }
                break;
            case 'select': emit('<' + selectSummary(n) + '>'); break;
            case 'table':
                flush();
                for (const row of n.rows) {
                    row.forEach((cell, i) => {
                        if (i > 0 && cur.length) { cur += ' '; }
                        walk(cell);
                    });
                    flush();
                }
                break;
            }
        }
    };
    walk(nodes);
    flush();
    return lines;
}

function repeat(s: string, n: number): string {
    let out = '';
    for (let i = 0; i < n; i++) { out += s; }
    return out;
}
