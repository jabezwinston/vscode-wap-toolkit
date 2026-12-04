/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WML 1.3: 11 The Structure of WML Decks
 *
 * A card's view (core/wml/view) as DOM, in the vocabulary of
 * docs/render-dom.md: every class and data-* attribute a stylesheet or a
 * test may rely on is listed there. Text goes in as text nodes, never as
 * markup. The controls are drawn by the runtime, the same in every host:
 *
 *   text box      a labelled field, the mask as a hint, the reason a key
 *                 was refused under it
 *   dropdown      the chosen option and a chevron; it opens a picker
 *   multi-select  a summary ("2 selected: Dog, Cat"); its picker has
 *                 check rows and Done
 */

import { View, ViewNode, ViewOption } from '../core/wml/view';
import { add, el, on } from './dom';

export interface RenderActions {
    link(i: number): void;
    /** The user typed in input `i`; returns what the field holds now and why a key was refused. */
    edit(i: number, value: string): { value: string; invalid?: string } | null;
    openSelect(i: number): void;
}

/** What a closed select shows. */
export function selectLabel(multiple: boolean, options: ViewOption[]): string {
    const chosen: string[] = [];
    for (const o of options) { if (o.selected) { chosen.push(o.label); } }
    if (!multiple) { return chosen[0] || ''; }
    if (!chosen.length) { return 'None selected'; }
    return chosen.length === 1 ? chosen[0] : `${chosen.length} selected: ${chosen.join(', ')}`;
}

const ALIGN: { [a: string]: string } = { left: 'L', center: 'C', right: 'R' };

class Renderer {
    constructor(private readonly view: View, private readonly act: RenderActions) {}

    nodes(parent: HTMLElement, list: ViewNode[]): void {
        for (const n of list) { this.node(parent, n); }
    }

    node(parent: HTMLElement, n: ViewNode): void {
        switch (n.k) {
        case 'text': parent.appendChild(document.createTextNode(n.text)); return;
        case 'br': parent.appendChild(el('br')); return;
        case 'p': {
            const p = el('p', 'wml-p' + (n.nowrap ? ' wml-nowrap' : '') + (n.align !== 'left' ? ' align-' + ALIGN[n.align] : ''));
            this.nodes(p, n.children);
            parent.appendChild(p);
            return;
        }
        case 'pre': {
            const pre = el('pre', 'wml-pre');
            this.nodes(pre, n.children);
            parent.appendChild(pre);
            return;
        }
        case 'style': {
            const s = el(n.tag === 'span' ? 'span' : n.tag, 'wml-' + n.tag);
            this.nodes(s, n.children);
            parent.appendChild(s);
            return;
        }
        case 'link': {
            const a = el('a', 'wml-link') as HTMLAnchorElement;
            a.href = '#';
            a.setAttribute('data-link', String(n.link));
            if (n.title) { a.title = n.title; }
            if (n.accesskey) { a.setAttribute('data-accesskey', n.accesskey); }
            this.nodes(a, n.children);
            on(a, 'click', (e) => { e.preventDefault(); this.act.link(n.link); });
            parent.appendChild(a);
            return;
        }
        case 'img': this.image(parent, n); return;
        case 'input': this.input(parent, n); return;
        case 'select': this.select(parent, n); return;
        case 'fieldset': {
            const f = el('fieldset', 'wml-fieldset');
            if (n.title) { f.appendChild(el('legend', 'wml-legend', n.title)); }
            this.nodes(f, n.children);
            parent.appendChild(f);
            return;
        }
        case 'table': this.table(parent, n); return;
        case 'anchor': {
            const a = el('span', 'wml-anchor');
            a.setAttribute('data-anchor', n.name);
            parent.appendChild(a);
            return;
        }
        }
    }

    /** WML 1.3: 11.9 Images: the picture when it has come, else its alt text. */
    image(parent: HTMLElement, n: ViewNode & { k: 'img' }): void {
        const data = this.view.images[n.image] ? this.view.images[n.image].data : '';
        const span = el('span', 'wml-image');
        span.setAttribute('data-image', String(n.image));
        const img = el('img', 'wml-img') as HTMLImageElement;
        img.alt = n.alt;
        if (n.width) { img.setAttribute('width', n.width); }
        if (n.height) { img.setAttribute('height', n.height); }
        if (n.hspace) { img.style.marginLeft = img.style.marginRight = n.hspace + 'px'; }
        if (n.vspace) { img.style.marginTop = img.style.marginBottom = n.vspace + 'px'; }
        if (n.align === 'top' || n.align === 'middle' || n.align === 'bottom') { img.style.verticalAlign = n.align === 'middle' ? 'middle' : n.align; }
        const alt = el('span', 'wml-alt', n.alt);
        if (data) { img.src = data; alt.style.display = 'none'; } else { img.style.display = 'none'; }
        add(span, img, alt);
        parent.appendChild(span);
    }

    input(parent: HTMLElement, n: ViewNode & { k: 'input' }): void {
        const box = el('label', 'wml-field wml-textbox' + (n.invalid ? ' wml-invalid' : ''));
        box.setAttribute('data-field', String(n.field));
        if (n.title) { box.appendChild(el('span', 'wml-field-title', n.title)); }
        const input = el('input', 'wml-input') as HTMLInputElement;
        input.type = n.password ? 'password' : 'text';
        input.name = n.name;
        input.value = n.value;
        input.setAttribute('data-field', String(n.field));
        if (n.maxLength !== Infinity && n.maxLength > 0) { input.maxLength = n.maxLength; }
        if (n.size > 0) { input.size = n.size; }
        input.setAttribute('autocomplete', 'off');
        const hint = el('span', 'wml-hint', n.hint);
        if (!hint.textContent) { hint.style.display = 'none'; }
        const reason = el('span', 'wml-reason', n.invalid);
        if (!n.invalid) { reason.style.display = 'none'; }
        on(input, 'input', () => {
            const st = this.act.edit(n.field, input.value);
            if (!st) { return; }
            if (st.value !== input.value) {
                input.value = st.value;
                try { input.setSelectionRange(st.value.length, st.value.length); } catch (e) { /* not focused */ }
            }
            reason.textContent = st.invalid || '';
            reason.style.display = st.invalid ? '' : 'none';
            box.className = 'wml-field wml-textbox' + (st.invalid ? ' wml-invalid' : '');
        });
        add(box, input, hint, reason);
        parent.appendChild(box);
    }

    select(parent: HTMLElement, n: ViewNode & { k: 'select' }): void {
        const box = el('span', 'wml-field wml-choice' + (n.multiple ? ' wml-multiple' : ''));
        box.setAttribute('data-field', String(n.field));
        if (n.title) { box.appendChild(el('span', 'wml-field-title', n.title)); }
        const button = el('button', 'wml-select') as HTMLButtonElement;
        button.type = 'button';
        button.setAttribute('data-field', String(n.field));
        button.setAttribute('data-name', n.name);
        add(button, el('span', 'wml-select-value', selectLabel(n.multiple, n.options)), el('span', 'wml-chevron', '▾'));
        on(button, 'click', (e) => { e.preventDefault(); this.act.openSelect(n.field); });
        box.appendChild(button);
        parent.appendChild(box);
    }

    /** WML 1.3: 11.8.5 The Table Element: the rows already have `columns` cells (view.ts); each column aligned. */
    table(parent: HTMLElement, n: ViewNode & { k: 'table' }): void {
        const t = el('table', 'wml-table');
        if (n.title) { t.title = n.title; }
        const body = el('tbody');
        for (const row of n.rows) {
            const tr = el('tr');
            row.forEach((cell, i) => {
                const td = el('td', 'align-' + ALIGN[n.align[i] || 'left']);
                this.nodes(td, cell);
                tr.appendChild(td);
            });
            body.appendChild(tr);
        }
        t.appendChild(body);
        parent.appendChild(t);
    }
}

/** The card's body as DOM, into `card` (emptied first by the caller). */
export function renderBody(card: HTMLElement, view: View, act: RenderActions): void {
    new Renderer(view, act).nodes(card, view.body);
}

/** Show the pictures that have arrived since the card was drawn. */
export function updateImages(card: HTMLElement, view: View): void {
    const spans = card.getElementsByTagName('span');
    for (let i = 0; i < spans.length; i++) {
        const s = spans[i];
        const k = s.getAttribute('data-image');
        if (k === null) { continue; }
        const data = view.images[+k] ? view.images[+k].data : '';
        const img = s.firstChild as HTMLImageElement;
        const alt = s.lastChild as HTMLElement;
        if (data && img.getAttribute('src') !== data) {
            img.src = data;
            img.style.display = '';
            alt.style.display = 'none';
        }
    }
}
