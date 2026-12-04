/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 30-Oct-2026
 *
 * A web page in a WAP browser (not WML: a toolkit extension, marked so).
 * The page is read leniently, the way browsers read HTML, and rebuilt as a
 * view from what is allowed: text, paragraphs and line breaks, headings,
 * lists, emphasis, preformatted text, tables, links (followed by the
 * browser when they are http(s); a "#fragment" one scrolls to its place in
 * the page; any other scheme, javascript: included, does nothing) and
 * images whose source is http(s) or a data: image. Scripts, styles,
 * frames, objects, forms' behaviour and every event attribute are dropped:
 * nothing of the page runs, so <noscript> content shows. The head gives
 * only the title; its <base> and refresh are not followed.
 */

import { isAsciiAlpha, isAsciiAlnum, isXmlSpace, lowerAscii, isDigit, isHexDigit, hexValue } from '../util/chars';
import { lookupEntity } from '../util/entities';
import { collapseXmlSpace, fromCodePoint } from '../util/text';
import { resolveUrl, schemeLength } from '../util/url';
import { goTo } from './deck';
import { View, ViewImage, ViewLink, ViewNode } from './view';

const SKIP = ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'template', 'applet', 'math', 'select', 'textarea', 'button'];
const BLOCK = ['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'blockquote', 'center',
    'section', 'article', 'header', 'footer', 'nav', 'main', 'aside', 'form', 'address', 'hr', 'figure', 'figcaption', 'caption'];
const VOID = ['br', 'img', 'hr', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'param', 'source', 'track', 'wbr'];
const STYLE: { [tag: string]: 'b' | 'i' | 'u' | 'em' | 'strong' | 'big' | 'small' } = {
    b: 'b', strong: 'strong', i: 'i', em: 'em', u: 'u', big: 'big', small: 'small', cite: 'i', var: 'i', h1: 'strong',
    h2: 'strong', h3: 'strong', h4: 'strong', h5: 'strong', h6: 'strong', th: 'strong',
};

interface Tag { name: string; end: boolean; attrs: { [name: string]: string }; selfClosing: boolean; }

/** Decode character references, as an HTML reader does: a bad one stays as written. */
function decodeRefs(s: string): string {
    if (s.indexOf('&') < 0) { return s; }
    let out = '';
    for (let i = 0; i < s.length; i++) {
        if (s.charAt(i) !== '&') { out += s.charAt(i); continue; }
        let j = i + 1;
        let cp = -1;
        if (s.charAt(j) === '#') {
            j++;
            let n = 0;
            let digits = 0;
            if (s.charAt(j) === 'x' || s.charAt(j) === 'X') {
                j++;
                while (j < s.length && isHexDigit(s.charCodeAt(j))) { n = n * 16 + hexValue(s.charCodeAt(j)); j++; digits++; }
            } else {
                while (j < s.length && isDigit(s.charCodeAt(j))) { n = n * 10 + (s.charCodeAt(j) - 0x30); j++; digits++; }
            }
            if (digits && n > 0 && n <= 0x10FFFF) { cp = n; }
        } else {
            while (j < s.length && isAsciiAlnum(s.charCodeAt(j))) { j++; }
            const e = lookupEntity(s.substring(i + 1, j));
            if (e.kind !== 'unknown') { cp = e.cp; }
        }
        if (cp < 0) { out += '&'; continue; }
        out += fromCodePoint(cp);
        i = s.charAt(j) === ';' ? j : j - 1;
    }
    return out;
}

class Reader {
    i = 0;
    constructor(readonly s: string) {}

    /** The next tag at i ("<" seen), or null when it is not one (the "<" is text). */
    tag(): Tag | null {
        const s = this.s;
        let j = this.i + 1;
        const end = s.charAt(j) === '/';
        if (end) { j++; }
        if (!isAsciiAlpha(s.charCodeAt(j))) { return null; }
        const start = j;
        while (j < s.length && !isXmlSpace(s.charCodeAt(j)) && s.charAt(j) !== '>' && s.charAt(j) !== '/') { j++; }
        const name = lowerAscii(s.substring(start, j));
        const attrs: { [name: string]: string } = {};
        let selfClosing = false;
        while (j < s.length && s.charAt(j) !== '>') {
            const c = s.charAt(j);
            if (isXmlSpace(s.charCodeAt(j))) { j++; continue; }
            if (c === '/') { selfClosing = true; j++; continue; }
            const a = j;
            while (j < s.length && !isXmlSpace(s.charCodeAt(j)) && s.charAt(j) !== '=' && s.charAt(j) !== '>' && s.charAt(j) !== '/') { j++; }
            const an = lowerAscii(s.substring(a, j));
            while (j < s.length && isXmlSpace(s.charCodeAt(j))) { j++; }
            let value = '';
            if (s.charAt(j) === '=') {
                j++;
                while (j < s.length && isXmlSpace(s.charCodeAt(j))) { j++; }
                const q = s.charAt(j);
                if (q === '"' || q === '\'') {
                    const close = s.indexOf(q, j + 1);
                    const stop = close < 0 ? s.length : close;
                    value = s.substring(j + 1, stop);
                    j = stop + 1;
                } else {
                    const v = j;
                    while (j < s.length && !isXmlSpace(s.charCodeAt(j)) && s.charAt(j) !== '>') { j++; }
                    value = s.substring(v, j);
                }
            }
            if (an && !Object.prototype.hasOwnProperty.call(attrs, an)) { attrs[an] = decodeRefs(value); }
        }
        this.i = j + 1;
        return { name, end, attrs, selfClosing };
    }

    /** Skip past "-->", "?>" or ">" for a comment, PI or declaration at i. */
    skipMarkup(): void {
        const s = this.s;
        if (s.substring(this.i, this.i + 4) === '<!--') {
            const e = s.indexOf('-->', this.i + 4);
            this.i = e < 0 ? s.length : e + 3;
            return;
        }
        const e = s.indexOf('>', this.i);
        this.i = e < 0 ? s.length : e + 1;
    }

    /** Skip the content of an element read as raw text (script, style, ...) and its end tag. */
    skipRaw(name: string): void {
        const low = lowerAscii(this.s);
        const e = low.indexOf('</' + name, this.i);
        if (e < 0) { this.i = this.s.length; return; }
        const gt = this.s.indexOf('>', e);
        this.i = gt < 0 ? this.s.length : gt + 1;
    }
}

interface Open { name: string; children: ViewNode[]; node?: ViewNode; }

/** A fragment as the id it names (percent-escapes undone when they decode). */
function decodeFragment(f: string): string {
    try { return decodeURIComponent(f); } catch (e) { return f; }
}

/** The view of an HTML page, its links absolute against `base`. */
export function htmlView(html: string, base: string): View {
    const r = new Reader(html);
    const links: ViewLink[] = [];
    const images: ViewImage[] = [];
    const root: ViewNode[] = [];
    const stack: Open[] = [{ name: '#root', children: root }];
    let title = '';
    let pre = 0;
    const top = (): Open => stack[stack.length - 1];
    const close = (name: string): void => {
        for (let k = stack.length - 1; k > 0; k--) {
            if (stack[k].name === name) {
                while (stack.length > k) {
                    const o = stack.pop()!;
                    if (o.name === 'pre') { pre--; }
                }
                return;
            }
        }
    };
    let text = '';
    const flushText = (): void => {
        if (!text) { return; }
        const t = decodeRefs(text);
        top().children.push({ k: 'text', text: t });
        text = '';
    };
    while (r.i < html.length) {
        const lt = html.indexOf('<', r.i);
        if (lt < 0) { text += html.substring(r.i); break; }
        text += html.substring(r.i, lt);
        r.i = lt;
        const next = html.charAt(lt + 1);
        if (next === '!' || next === '?') { flushText(); r.skipMarkup(); continue; }
        const t = r.tag();
        if (!t) { text += '<'; r.i = lt + 1; continue; }
        flushText();
        if (t.name === 'title' && !t.end) {
            const e = lowerAscii(html).indexOf('</title', r.i);
            title = collapseXmlSpace(decodeRefs(html.substring(r.i, e < 0 ? html.length : e)));
            r.skipRaw('title');
            continue;
        }
        if (t.name === 'head') {
            // only its <title>: what else it holds (base, refresh, scripts) is not followed
            if (!t.end && !t.selfClosing) {
                const low = lowerAscii(html);
                const end = low.indexOf('</head', r.i);
                const stop = end < 0 ? html.length : end;
                const ti = low.indexOf('<title', r.i);
                if (ti >= 0 && ti < stop) {
                    const open = html.indexOf('>', ti);
                    const close = low.indexOf('</title', open);
                    if (open >= 0 && close >= 0 && close < stop) { title = collapseXmlSpace(decodeRefs(html.substring(open + 1, close))); }
                }
                r.skipRaw('head');
            }
            continue;
        }
        if (SKIP.indexOf(t.name) >= 0) {
            if (!t.end && !t.selfClosing) { r.skipRaw(t.name); }
            continue;
        }
        if (t.end) {
            close(t.name);
            continue;
        }
        const id = t.attrs.id || (t.name === 'a' ? t.attrs.name || '' : '');
        if (id) { top().children.push({ k: 'anchor', name: id }); }
        const add = (n: ViewNode, children?: ViewNode[]): void => {
            top().children.push(n);
            if (children && !t.selfClosing && VOID.indexOf(t.name) < 0) { stack.push({ name: t.name, children, node: n }); }
        };
        if (t.name === 'br') { add({ k: 'br' }); continue; }
        if (t.name === 'img') {
            const src = t.attrs.src || '';
            const abs = src ? resolveUrl(base, src) : '';
            const low = lowerAscii(abs);
            const ok = low.indexOf('http://') === 0 || low.indexOf('https://') === 0 || low.indexOf('data:image/') === 0;
            const image = images.length;
            images.push({ url: ok ? abs : '', localsrc: '', data: '' });
            add({ k: 'img', image, alt: t.attrs.alt || '', align: '', width: t.attrs.width || '', height: t.attrs.height || '', hspace: '', vspace: '' });
            continue;
        }
        if (t.name === 'a') {
            close('a');
            const href = t.attrs.href || '';
            const link = links.length;
            const abs = href ? resolveUrl(base, href) : '';
            const scheme = lowerAscii(abs.substring(0, schemeLength(abs)));
            const followed = scheme === 'http' || scheme === 'https' || (scheme === 'file' && lowerAscii(base).indexOf('file:') === 0);
            if (href.charAt(0) === '#') {
                links.push({ task: { kind: 'noop' }, title: t.attrs.title || '', fragment: decodeFragment(href.substring(1)) });
            } else {
                links.push({ task: followed ? goTo(abs) : { kind: 'noop' }, title: t.attrs.title || '' });
            }
            const children: ViewNode[] = [];
            add({ k: 'link', link, title: t.attrs.title || '', accesskey: '', children }, children);
            continue;
        }
        if (t.name === 'pre') {
            const children: ViewNode[] = [];
            pre++;
            add({ k: 'pre', children }, children);
            continue;
        }
        if (t.name === 'table' || t.name === 'tr' || t.name === 'td' || t.name === 'th' || t.name === 'tbody' || t.name === 'thead') {
            // a table as rows of text: each row its own paragraph, cells spaced
            if (t.name === 'tr') {
                close('tr');
                const children: ViewNode[] = [];
                add({ k: 'p', align: 'left', nowrap: false, children }, children);
            } else if (t.name === 'td' || t.name === 'th') {
                top().children.push({ k: 'text', text: ' ' });
            }
            continue;
        }
        if (BLOCK.indexOf(t.name) >= 0) {
            if (t.name === 'p' || t.name === 'li') { close(t.name); }
            const children: ViewNode[] = [];
            const style = STYLE[t.name];
            if (style) {
                const inner: ViewNode[] = [];
                add({ k: 'p', align: t.name === 'center' ? 'center' : 'left', nowrap: false, children: [{ k: 'style', tag: style, children: inner }] }, inner);
            } else {
                add({ k: 'p', align: t.name === 'center' || lowerAscii(t.attrs.align || '') === 'center' ? 'center' : 'left', nowrap: false, children }, children);
            }
            if (t.name === 'li') { children.push({ k: 'text', text: '• ' }); }
            continue;
        }
        const style = STYLE[t.name];
        const children: ViewNode[] = [];
        add({ k: 'style', tag: style || 'span', children }, children);
    }
    flushText();
    return { title, body: root, links, fields: [], images, dos: [] };
}
