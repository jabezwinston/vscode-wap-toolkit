/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WML 1.3: 11.5 The Card Element
 *
 * A deck as the user agent sees it: its cards, each with the tasks it can
 * run (its <do>s after the template's are shadowed, its intrinsic events,
 * its timer and fields), the deck's <access> and template. Built once from
 * the parsed (or decoded) document; the card bodies stay XML elements, which
 * the view (view.ts) walks to draw them.
 *
 * Attribute values are kept as written (after character references): they
 * are vdata, substituted each time they are used (WML 1.3: 10.3.1).
 */

import { attrValue, childElements, textContent, XmlDocument, XmlElement } from '../xml/dom';
import { collapseXmlSpace } from '../util/text';
import { doctypeByPublicId, WmlVersion } from './dtd';

export interface SetVar { name: string; value: string; }
export interface PostField { name: string; value: string; }

/** WML 1.3: 9.5 Tasks */
export type Task =
    | {
        kind: 'go';
        href: string;
        method: 'get' | 'post';
        sendreferer: boolean;
        /** As written: a list of charsets (WML 1.3: 9.5.1). */
        acceptCharset: string;
        /** cache-control="no-cache" */
        noCache: boolean;
        enctype: string;
        postfields: PostField[];
        setvars: SetVar[];
    }
    | { kind: 'prev'; setvars: SetVar[] }
    | { kind: 'refresh'; setvars: SetVar[] }
    | { kind: 'noop' };

export type EventType = 'onenterforward' | 'onenterbackward' | 'ontimer';

/** WML 1.3: 9.7 The Do Element */
export interface DoElement {
    type: string;
    /** The name, defaulting to the type (WML 1.3: 9.6). */
    name: string;
    /** The label as written (vdata); '' when none. */
    label: string;
    optional: boolean;
    task: Task;
    /** From the deck's <template>. */
    fromTemplate: boolean;
}

/** WML 1.3: 11.7 The Timer Element */
export interface TimerDef { name: string; value: string; }

export interface Card {
    /** The id, '' when it has none. */
    id: string;
    /** Its position in the deck, from 0. */
    index: number;
    /** The title as written (vdata). */
    title: string;
    newcontext: boolean;
    ordered: boolean;
    /** Bound intrinsic events, the card's over the template's (WML 1.3: 9.10, 11.4). */
    events: { [type: string]: Task | undefined };
    timer: TimerDef | null;
    /** The active <do>s in order (WML 1.3: 9.6): a card's shadows the template's by name; one bound to noop is inactive. */
    dos: DoElement[];
    el: XmlElement;
}

/** WML 1.3: 11.3.1 The Access Element */
export interface AccessDef { domain?: string; path?: string; }

export interface Meta { name?: string; httpEquiv?: string; forua: boolean; content: string; scheme?: string; }

export interface Deck {
    doc: XmlDocument;
    root: XmlElement;
    version: WmlVersion;
    cards: Card[];
    access: AccessDef | null;
    metas: Meta[];
    /** The card with this id; null when no card has it (another element's id names no card, WML 1.3: 8.9). */
    card(id: string): Card | null;
}

function setvarsOf(el: XmlElement): SetVar[] {
    return childElements(el, 'setvar').map((s) => ({ name: attrValue(s, 'name') || '', value: attrValue(s, 'value') || '' }));
}

/** The task an element is: go, prev, refresh or noop; null for anything else. */
export function taskOf(el: XmlElement): Task | null {
    switch (el.name) {
    case 'go': {
        const method = (attrValue(el, 'method') || 'get').toLowerCase() === 'post' ? 'post' : 'get';
        return {
            kind: 'go',
            href: attrValue(el, 'href') || '',
            method,
            sendreferer: attrValue(el, 'sendreferer') === 'true',
            acceptCharset: attrValue(el, 'accept-charset') || '',
            noCache: attrValue(el, 'cache-control') === 'no-cache',
            enctype: attrValue(el, 'enctype') || 'application/x-www-form-urlencoded',
            postfields: childElements(el, 'postfield').map((p) => ({ name: attrValue(p, 'name') || '', value: attrValue(p, 'value') || '' })),
            setvars: setvarsOf(el),
        };
    }
    case 'prev': return { kind: 'prev', setvars: setvarsOf(el) };
    case 'refresh': return { kind: 'refresh', setvars: setvarsOf(el) };
    case 'noop': return { kind: 'noop' };
    default: return null;
    }
}

/** The one task among an element's children (a <do>, <anchor> or <onevent>). */
export function childTask(el: XmlElement): Task | null {
    for (const c of el.children) {
        if (c.kind === 'element') {
            const t = taskOf(c);
            if (t) { return t; }
        }
    }
    return null;
}

/** An event attribute's URL as a go task (WML 1.3: 9.10: "the same as a go task with that href"). */
export function goTo(href: string): Task {
    return {
        kind: 'go', href, method: 'get', sendreferer: false, acceptCharset: '', noCache: false,
        enctype: 'application/x-www-form-urlencoded', postfields: [], setvars: [],
    };
}

/** An element's intrinsic event bindings: attributes and <onevent> children (WML 1.3: 9.10). */
export function eventsOf(el: XmlElement, types: string[]): { [type: string]: Task | undefined } {
    const out: { [type: string]: Task | undefined } = {};
    for (const t of types) {
        const href = attrValue(el, t);
        if (href !== undefined) { out[t] = goTo(href); }
    }
    for (const ev of childElements(el, 'onevent')) {
        const type = attrValue(ev, 'type') || '';
        const task = childTask(ev);
        if (types.indexOf(type) >= 0 && task && out[type] === undefined) { out[type] = task; }
    }
    return out;
}

function doOf(el: XmlElement, fromTemplate: boolean): DoElement {
    const type = attrValue(el, 'type') || 'unknown';
    return {
        type,
        name: attrValue(el, 'name') || type,
        label: attrValue(el, 'label') || '',
        optional: attrValue(el, 'optional') === 'true',
        task: childTask(el) || { kind: 'noop' },
        fromTemplate,
    };
}

/** The <do> elements of a card body, in document order (in any element of it). */
function dosIn(el: XmlElement, out: XmlElement[]): XmlElement[] {
    for (const c of el.children) {
        if (c.kind !== 'element') { continue; }
        if (c.name === 'do') { out.push(c); } else if (c.name !== 'onevent') { dosIn(c, out); }
    }
    return out;
}

const EVENTS = ['onenterforward', 'onenterbackward', 'ontimer'];

/**
 * WML 1.3:
 *  - 9.6 Card/Deck Task Shadowing
 *  - 11.4 The Template Element
 */
function effectiveDos(card: XmlElement, template: XmlElement | null): DoElement[] {
    const own = dosIn(card, []).map((d) => doOf(d, false));
    const names: { [n: string]: true } = {};
    for (const d of own) { names[d.name] = true; }
    const inherited = template ? childElements(template, 'do').map((d) => doOf(d, true)).filter((d) => !names[d.name]) : [];
    return own.concat(inherited).filter((d) => d.task.kind !== 'noop');
}

/** Build the model of a parsed deck; null when its root is not <wml>. */
export function buildDeck(doc: XmlDocument): Deck | null {
    const root = doc.root;
    if (!root || root.name !== 'wml') { return null; }
    const dt = doctypeByPublicId(doc.doctype && doc.doctype.publicId);
    const template = childElements(root, 'template')[0] || null;
    const tEvents = template ? eventsOf(template, EVENTS) : {};
    const head = childElements(root, 'head')[0];
    let access: AccessDef | null = null;
    const metas: Meta[] = [];
    if (head) {
        const a = childElements(head, 'access')[0];
        if (a) { access = { domain: attrValue(a, 'domain'), path: attrValue(a, 'path') }; }
        for (const m of childElements(head, 'meta')) {
            metas.push({
                name: attrValue(m, 'name'), httpEquiv: attrValue(m, 'http-equiv'), forua: attrValue(m, 'forua') === 'true',
                content: attrValue(m, 'content') || '', scheme: attrValue(m, 'scheme'),
            });
        }
    }
    const cards: Card[] = childElements(root, 'card').map((el, index) => {
        const own = eventsOf(el, EVENTS);
        const events: { [type: string]: Task | undefined } = {};
        for (const t of EVENTS) { events[t] = own[t] !== undefined ? own[t] : tEvents[t]; }
        const timerEl = childElements(el, 'timer')[0];
        return {
            id: attrValue(el, 'id') || '',
            index,
            title: attrValue(el, 'title') || '',
            newcontext: attrValue(el, 'newcontext') === 'true',
            ordered: attrValue(el, 'ordered') !== 'false',
            events,
            timer: timerEl ? { name: attrValue(timerEl, 'name') || '', value: attrValue(timerEl, 'value') || '' } : null,
            dos: effectiveDos(el, template),
            el,
        };
    });
    return {
        doc, root, cards, access, metas,
        version: dt ? dt.version : '1.3',
        card(id: string): Card | null {
            if (!id) { return null; }
            for (const c of cards) { if (c.id === id) { return c; } }
            return null;
        },
    };
}

/** An option's label: its text, white space collapsed (WML 1.3: 11.6.2.2). */
export function optionText(el: XmlElement): string {
    let out = '';
    for (const c of el.children) {
        if (c.kind === 'text') { out += c.value; }
    }
    return collapseXmlSpace(out);
}

/** The anchor's text, for the harness and screen readers: its text content, collapsed. */
export function plainText(el: XmlElement): string {
    return collapseXmlSpace(textContent(el));
}
