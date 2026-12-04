/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WML 1.3: 13.2 Document Type Definition (DTD)
 *
 * The WML DTD as data: one table that the validator, the WBXML encoder (an
 * attribute's type decides how its variables encode), the formatter (which
 * elements hold mixed content), completion and hover all read.
 *
 * Content models are written as the DTD writes them and compiled into small
 * automata, so a validation error can say which child is out of place and
 * what was expected there. Each element and attribute also records the WML
 * version that introduced it (WML 1.2 added pre, accesskey and enctype;
 * WML 1.3 added cache-control), and a one-line description for hovers.
 */

/** An attribute's declared type (WML 1.3: 8 Core WML Data Types). */
export type AttrType =
    | 'CDATA'        // no variables (WML 1.3: 14.2.3.2)
    | 'vdata'        // %vdata: may hold variables (8.3)
    | 'HREF'         // %HREF: vdata, a URL; variables escape by default (8.5, 10.3.1)
    | 'ContentType'  // %ContentType: vdata (8.10)
    | 'NMTOKEN'
    | 'ID'
    | 'number'       // %number: NMTOKEN of the form [0-9]+ (8.7)
    | 'length'       // %length: [0-9]+ or [0-9]+% (8.2)
    | 'enum';        // an enumeration, %boolean among them (8.6)

export type WmlVersion = '1.1' | '1.2' | '1.3';

export interface AttrDef {
    name: string;
    type: AttrType;
    values?: string[];
    required?: boolean;
    /** The DTD default, which an encoder may omit (WBXML 1.3: 6.3). */
    default?: string;
    fixed?: string;
    since?: WmlVersion;
    doc: string;
}

/** A content model, compiled from the DTD's notation. */
export type Model =
    | { kind: 'empty' }
    /** (#PCDATA | a | b)* — text and the listed elements in any order */
    | { kind: 'mixed'; allowed: string[] }
    /** element content: an automaton over child element names */
    | { kind: 'children'; source: string; nfa: Nfa };

export interface ElementDef {
    name: string;
    model: Model;
    attrs: { [name: string]: AttrDef };
    /** The section that defines it, as a spec tag. */
    spec: string;
    since?: WmlVersion;
    doc: string;
}

// ── Content-model automata ────────────────────────────────────────────────

interface Edge { label: string | null; to: number }

/** A Thompson NFA over element names; state 0 starts, `accept` accepts. */
export interface Nfa {
    edges: Edge[][];
    accept: number;
}

type Expr = { name: string; rep: string } | { seq: Expr[]; rep: string } | { alt: Expr[]; rep: string };

/** Parse "(onevent*, timer?, (do | p | pre)*)" — names, ',', '|', groups and ? * + */
function parseModel(src: string): Expr {
    let i = 0;
    const space = (): void => { while (i < src.length && (src.charAt(i) === ' ' || src.charAt(i) === '\n')) { i++; } };
    const rep = (): string => {
        const c = src.charAt(i);
        if (c === '?' || c === '*' || c === '+') { i++; return c; }
        return '';
    };
    function item(): Expr {
        space();
        if (src.charAt(i) === '(') {
            i++;
            const parts: Expr[] = [item()];
            space();
            let sep = '';
            while (src.charAt(i) === ',' || src.charAt(i) === '|') {
                const s = src.charAt(i);
                if (sep && s !== sep) { throw new Error(`mixed separators in content model ${src}`); }
                sep = s;
                i++;
                parts.push(item());
                space();
            }
            if (src.charAt(i) !== ')') { throw new Error(`content model ${src}: ")" expected at ${i}`); }
            i++;
            const r = rep();
            return sep === '|' ? { alt: parts, rep: r } : { seq: parts, rep: r };
        }
        const from = i;
        while (i < src.length && ' ,|()?*+\n'.indexOf(src.charAt(i)) < 0) { i++; }
        if (i === from) { throw new Error(`content model ${src}: a name expected at ${i}`); }
        return { name: src.substring(from, i), rep: rep() };
    }
    const e = item();
    space();
    if (i !== src.length) { throw new Error(`content model ${src}: junk at ${i}`); }
    return e;
}

function compile(e: Expr): Nfa {
    const edges: Edge[][] = [];
    const state = (): number => { edges.push([]); return edges.length - 1; };
    const link = (from: number, label: string | null, to: number): void => { edges[from].push({ label, to }); };
    function build(x: Expr): [number, number] {
        let s: number;
        let t: number;
        if ('name' in x) {
            s = state(); t = state();
            link(s, x.name, t);
        } else if ('seq' in x) {
            const parts = x.seq.map(build);
            s = parts[0][0];
            t = parts[parts.length - 1][1];
            for (let k = 1; k < parts.length; k++) { link(parts[k - 1][1], null, parts[k][0]); }
        } else {
            s = state(); t = state();
            for (const p of x.alt.map(build)) { link(s, null, p[0]); link(p[1], null, t); }
        }
        if (!x.rep) { return [s, t]; }
        const s2 = state();
        const t2 = state();
        link(s2, null, s);
        link(t, null, t2);
        if (x.rep === '?' || x.rep === '*') { link(s2, null, t2); }
        if (x.rep === '*' || x.rep === '+') { link(t, null, s); }
        return [s2, t2];
    }
    const start = state();
    const [s, t] = build(e);
    link(start, null, s);
    return { edges, accept: t };
}

function closure(nfa: Nfa, states: number[]): number[] {
    const seen: boolean[] = [];
    const out: number[] = [];
    const stack = states.slice();
    while (stack.length) {
        const s = stack.pop() as number;
        if (seen[s]) { continue; }
        seen[s] = true;
        out.push(s);
        for (const e of nfa.edges[s]) { if (e.label === null && !seen[e.to]) { stack.push(e.to); } }
    }
    return out;
}

/** The names the automaton can take next from `states`, sorted. */
function nextNames(nfa: Nfa, states: number[]): string[] {
    const names: string[] = [];
    for (const s of states) {
        for (const e of nfa.edges[s]) { if (e.label !== null && names.indexOf(e.label) < 0) { names.push(e.label); } }
    }
    return names.sort();
}

export interface ModelMatch {
    ok: boolean;
    /** The index of the first child that does not fit (children.length: the content ended too soon). */
    at: number;
    /** What the model would have taken at that point; '' in the list means "the end". */
    expected: string[];
}

/** Match a sequence of child element names against element content. */
export function matchChildren(nfa: Nfa, children: string[]): ModelMatch {
    let states = closure(nfa, [0]);
    for (let k = 0; k < children.length; k++) {
        const next: number[] = [];
        for (const s of states) {
            for (const e of nfa.edges[s]) { if (e.label === children[k]) { next.push(e.to); } }
        }
        if (!next.length) {
            const expected = nextNames(nfa, states);
            if (states.indexOf(nfa.accept) >= 0) { expected.push(''); }
            return { ok: false, at: k, expected };
        }
        states = closure(nfa, next);
    }
    if (states.indexOf(nfa.accept) >= 0) { return { ok: true, at: children.length, expected: [] }; }
    return { ok: false, at: children.length, expected: nextNames(nfa, states) };
}

// ── The DTD ───────────────────────────────────────────────────────────────

const EMPH = ['em', 'strong', 'b', 'i', 'u', 'big', 'small'];
const FLOW = EMPH.concat(['br', 'img', 'anchor', 'a', 'table']);
const FIELDS = FLOW.concat(['input', 'select', 'fieldset']);

const BOOLEAN = ['true', 'false'];

type A = Partial<AttrDef> & { type: AttrType; doc: string };

function attrs(list: { [name: string]: A }): { [name: string]: AttrDef } {
    const out: { [name: string]: AttrDef } = {};
    for (const name of Object.keys(list)) {
        const a = list[name];
        out[name] = {
            name, type: a.type, doc: a.doc, values: a.values, required: a.required,
            default: a.default, fixed: a.fixed, since: a.since,
        };
    }
    return out;
}

const CORE: { [name: string]: A } = {
    id: { type: 'ID', doc: 'A name for the element, unique in the deck (WML 1.3: 8.9).' },
    class: { type: 'CDATA', doc: 'Class names for server-side transformations (WML 1.3: 8.9).' },
};
const LANG: { [name: string]: A } = {
    'xml:lang': { type: 'NMTOKEN', doc: 'The natural language of the content (WML 1.3: 8.8).' },
};
const CARDEV: { [name: string]: A } = {
    onenterforward: { type: 'HREF', doc: 'A URL to go to when the card is entered by a go task (WML 1.3: 9.10).' },
    onenterbackward: { type: 'HREF', doc: 'A URL to go to when the card is entered by a prev task (WML 1.3: 9.10).' },
    ontimer: { type: 'HREF', doc: 'A URL to go to when the card\'s timer expires (WML 1.3: 9.10).' },
};
const bool = (def: string | undefined, doc: string, since?: WmlVersion): A => ({ type: 'enum', values: BOOLEAN, default: def, doc, since });

function el(name: string, model: string, spec: string, doc: string, list: { [name: string]: A }, since?: WmlVersion): ElementDef {
    let m: Model;
    if (model === 'EMPTY') {
        m = { kind: 'empty' };
    } else if (model.indexOf('#PCDATA') >= 0) {
        const names: string[] = [];
        let cur = '';
        for (let i = 0; i <= model.length; i++) {
            const c = i < model.length ? model.charAt(i) : '|';
            if ('|()* \n'.indexOf(c) >= 0) {
                if (cur && cur !== '#PCDATA') { names.push(cur); }
                cur = '';
            } else {
                cur += c;
            }
        }
        m = { kind: 'mixed', allowed: names };
    } else {
        m = { kind: 'children', source: model, nfa: compile(parseModel(model)) };
    }
    const all: { [name: string]: A } = {};
    for (const k of Object.keys(list)) { all[k] = list[k]; }
    for (const k of Object.keys(CORE)) { all[k] = CORE[k]; }
    return { name, model: m, attrs: attrs(all), spec: 'WML 1.3: ' + spec, doc, since };
}

const mixed = (names: string[]): string => '(#PCDATA | ' + names.join(' | ') + ')*';
const emphEl = (name: string, doc: string): ElementDef =>
    el(name, mixed(FLOW), '11.8.2 Emphasis', doc, LANG);

const LIST: ElementDef[] = [
    el('wml', '(head?, template?, card+)', '11.2 The WML Element',
        'The deck: an optional head and template, then one or more cards.', LANG),
    el('head', '(access | meta)+', '11.3 The Head Element',
        'Information about the deck as a whole: access control and meta-data.', {}),
    el('template', '(do | onevent)*', '11.4 The Template Element',
        'Event bindings every card of the deck inherits, unless a card shadows them.', CARDEV),
    el('access', 'EMPTY', '11.3.1 The Access Element',
        'Which decks may link to this one: those whose URL matches domain and path.', {
            domain: { type: 'CDATA', doc: 'Referring decks must be in this domain (suffix match on whole labels); defaults to this deck\'s host.' },
            path: { type: 'CDATA', doc: 'Referring decks must be under this path (prefix match on whole segments); defaults to "/".' },
        }),
    el('meta', 'EMPTY', '11.3.2 The Meta Element',
        'A meta-data property of the deck; exactly one of name and http-equiv names it.', {
            'http-equiv': { type: 'CDATA', doc: 'The property, to be read as an HTTP response header.' },
            name: { type: 'CDATA', doc: 'The property name; user agents ignore meta-data named this way.' },
            forua: bool('false', 'Whether the meta-data must reach the user agent (true) or be removed by an intermediary (false).'),
            content: { type: 'CDATA', required: true, doc: 'The property value.' },
            scheme: { type: 'CDATA', doc: 'A form or structure to interpret the value with.' },
        }),
    el('card', '(onevent*, timer?, (do | p | pre)*)', '11.5.2 The Card Element',
        'One screen of the deck: events, an optional timer, then paragraphs and do elements.', Object.assign({
            title: { type: 'vdata', doc: 'A title the user agent may show, e.g. in a bookmark or the screen\'s header.' },
            newcontext: bool('false', 'Entering this card resets the browser context: variables and history (WML 1.3: 10.2).'),
            ordered: bool('true', 'Whether the card\'s fields are presented in order (true) or as a menu of them (false).'),
        }, LANG, CARDEV)),
    el('do', '(go | prev | noop | refresh)', '9.7 The Do Element',
        'A general mechanism to perform a task, usually bound to a softkey; holds exactly one task.', Object.assign({
            type: { type: 'CDATA', required: true, doc: 'What the do is for: accept, prev, help, reset, options, delete, unknown, x-* or vnd.*.' },
            label: { type: 'vdata', doc: 'The softkey\'s label; six characters or fewer work best.' },
            name: { type: 'NMTOKEN', doc: 'The binding\'s name, by which a card shadows a template do; defaults to the type.' },
            optional: bool('false', 'Whether the user agent may ignore this do.'),
        }, LANG)),
    el('onevent', '(go | prev | noop | refresh)', '9.10.1 The Onevent Element',
        'Binds a task to an intrinsic event of its parent element.', {
            type: { type: 'CDATA', required: true, doc: 'The event: onenterforward, onenterbackward or ontimer in a card or template; onpick in an option.' },
        }),
    el('go', '(postfield | setvar)*', '9.5.1 The Go Element',
        'Navigates to a URL, sending postfields and setting variables.', {
            href: { type: 'HREF', required: true, doc: 'The destination URL.' },
            sendreferer: bool('false', 'Whether to send the smallest relative URL of this deck as the Referer.'),
            method: { type: 'enum', values: ['post', 'get'], default: 'get', doc: 'The HTTP method: get puts the postfields in the query, post in the body.' },
            enctype: { type: 'ContentType', default: 'application/x-www-form-urlencoded', since: '1.2', doc: 'The content type of a post\'s body: application/x-www-form-urlencoded or multipart/form-data.' },
            'cache-control': { type: 'enum', values: ['no-cache'], since: '1.3', doc: 'no-cache: fetch the destination again even if it is cached.' },
            'accept-charset': { type: 'CDATA', doc: 'The charsets the server accepts the postfields in, a list; the deck\'s charset by default.' },
        }),
    el('prev', '(setvar)*', '9.5.2 The Prev Element', 'Goes back to the previous card in the history.', {}),
    el('refresh', '(setvar)*', '9.5.3 The Refresh Element', 'Sets variables and redraws the current card.', {}),
    el('noop', 'EMPTY', '9.5.4 The Noop Element', 'Does nothing; a do bound to noop is inactive and not shown.', {}),
    el('postfield', 'EMPTY', '9.3 The Postfield Element', 'A name and value to send with a go.', {
        name: { type: 'vdata', required: true, doc: 'The field name.' },
        value: { type: 'vdata', required: true, doc: 'The field value.' },
    }),
    el('setvar', 'EMPTY', '9.4 The Setvar Element', 'Sets a variable as a side effect of a task.', {
        name: { type: 'vdata', required: true, doc: 'The variable to set.' },
        value: { type: 'vdata', required: true, doc: 'The value to set it to.' },
    }),
    el('select', '(optgroup | option)+', '11.6.2.1 The Select Element',
        'A list of options to choose one or several of.', Object.assign({
            title: { type: 'vdata', doc: 'A title for the list.' },
            name: { type: 'NMTOKEN', doc: 'The variable set to the chosen options\' values (";" between several).' },
            value: { type: 'vdata', doc: 'The default value, if the variable is not set.' },
            iname: { type: 'NMTOKEN', doc: 'The variable set to the chosen options\' indexes, from 1.' },
            ivalue: { type: 'vdata', doc: 'The default index (or indexes, ";" between them).' },
            multiple: bool('false', 'Whether several options may be chosen.'),
            tabindex: { type: 'number', doc: 'The position in the tabbing order.' },
        }, LANG)),
    el('optgroup', '(optgroup | option)+', '11.6.2.3 The Optgroup Element',
        'A group of options, shown as a level of a hierarchy.', Object.assign({
            title: { type: 'vdata', doc: 'The group\'s title.' },
        }, LANG)),
    el('option', '(#PCDATA | onevent)*', '11.6.2.2 The Option Element',
        'One choice of a select list.', Object.assign({
            value: { type: 'vdata', doc: 'The value the select\'s variable gets when this option is chosen.' },
            title: { type: 'vdata', doc: 'A title for the option.' },
            onpick: { type: 'HREF', doc: 'A URL to go to when the user picks the option.' },
        }, LANG)),
    el('input', 'EMPTY', '11.6.3 The Input Element',
        'A text entry field.', Object.assign({
            name: { type: 'NMTOKEN', required: true, doc: 'The variable set to what is entered.' },
            type: { type: 'enum', values: ['text', 'password'], default: 'text', doc: 'password hides what is typed.' },
            value: { type: 'vdata', doc: 'The default value, if the variable is not set.' },
            format: { type: 'CDATA', doc: 'An input mask: A a N n X x M m codes, \\c literals, and one *f or nf at the end.' },
            emptyok: bool(undefined, 'Whether the field may be left empty; by default, what the format implies.'),
            size: { type: 'number', doc: 'The width of the field, in characters.' },
            maxlength: { type: 'number', doc: 'The most characters that may be entered.' },
            tabindex: { type: 'number', doc: 'The position in the tabbing order.' },
            title: { type: 'vdata', doc: 'A title for the field.' },
            accesskey: { type: 'vdata', since: '1.2', doc: 'A key that activates the field.' },
        }, LANG)),
    el('fieldset', mixed(FIELDS.concat(['do'])), '11.6.4 The Fieldset Element',
        'Groups related fields and text; must not be empty.', Object.assign({
            title: { type: 'vdata', doc: 'A title for the group.' },
        }, LANG)),
    el('timer', 'EMPTY', '11.7 The Timer Element',
        'Starts a timer when the card is entered; its expiry delivers ontimer.', {
            name: { type: 'NMTOKEN', doc: 'A variable that holds the time left, in tenths of a second.' },
            value: { type: 'vdata', required: true, doc: 'The timeout in tenths of a second, if the variable is not set.' },
        }),
    el('img', 'EMPTY', '11.9 Images', 'An image.', Object.assign({
        alt: { type: 'vdata', required: true, doc: 'Text shown when the image is not.' },
        src: { type: 'HREF', required: true, doc: 'The image\'s URL.' },
        localsrc: { type: 'vdata', doc: 'A built-in image of the user agent, used in place of src when it has it.' },
        vspace: { type: 'length', default: '0', doc: 'White space above and below, in pixels or percent.' },
        hspace: { type: 'length', default: '0', doc: 'White space left and right, in pixels or percent.' },
        align: { type: 'enum', values: ['top', 'middle', 'bottom'], default: 'bottom', doc: 'How the image sits on the line.' },
        height: { type: 'length', doc: 'A height hint, in pixels or percent.' },
        width: { type: 'length', doc: 'A width hint, in pixels or percent.' },
    }, LANG)),
    el('anchor', mixed(['br', 'img', 'go', 'prev', 'refresh']), '9.8 The Anchor Element',
        'A link that performs a task; holds exactly one go, prev or refresh.', Object.assign({
            title: { type: 'vdata', doc: 'A title for the link.' },
            accesskey: { type: 'vdata', since: '1.2', doc: 'A key that activates the link.' },
        }, LANG)),
    el('a', mixed(['br', 'img']), '9.9 The A Element', 'A link: shorthand for an anchor with a go.', Object.assign({
        href: { type: 'HREF', required: true, doc: 'The destination URL.' },
        title: { type: 'vdata', doc: 'A title for the link.' },
        accesskey: { type: 'vdata', since: '1.2', doc: 'A key that activates the link.' },
    }, LANG)),
    el('table', '(tr)+', '11.8.5 The Table Element', 'A table of rows and columns.', Object.assign({
        title: { type: 'vdata', doc: 'A title for the table.' },
        align: { type: 'CDATA', doc: 'Each column\'s alignment: a string of L, C and R, one letter per column.' },
        columns: { type: 'number', required: true, doc: 'The number of columns; not zero.' },
    }, LANG)),
    el('tr', '(td)+', '11.8.6 The Tr Element', 'A row of a table.', {}),
    el('td', mixed(EMPH.concat(['br', 'img', 'anchor', 'a'])), '11.8.7 The Td Element', 'A cell of a table row.', LANG),
    emphEl('em', 'Emphasis.'),
    emphEl('strong', 'Strong emphasis.'),
    emphEl('b', 'Bold text.'),
    emphEl('i', 'Italic text.'),
    emphEl('u', 'Underlined text.'),
    emphEl('big', 'Large text.'),
    emphEl('small', 'Small text.'),
    el('p', mixed(FIELDS.concat(['do'])), '11.8.3 Paragraphs', 'A paragraph of text and fields.', Object.assign({
        align: { type: 'enum', values: ['left', 'right', 'center'], default: 'left', doc: 'Line alignment.' },
        mode: { type: 'enum', values: ['wrap', 'nowrap'], doc: 'Whether lines wrap; by default, as the previous paragraph.' },
    }, LANG)),
    el('br', 'EMPTY', '11.8.4 The Br Element', 'A line break.', {}),
    el('pre', mixed(['a', 'anchor', 'do', 'u', 'br', 'i', 'b', 'em', 'strong', 'input', 'select']), '11.8.9 The Pre Element',
        'Preformatted text: white space is kept.', {
            'xml:space': { type: 'CDATA', fixed: 'preserve', doc: 'Always "preserve".' },
        }, '1.2'),
];

export const ELEMENTS: { readonly [name: string]: ElementDef } = (function (): { [name: string]: ElementDef } {
    const out: { [name: string]: ElementDef } = {};
    for (const e of LIST) { out[e.name] = e; }
    return out;
}());

export function elementDef(name: string): ElementDef | undefined {
    return Object.prototype.hasOwnProperty.call(ELEMENTS, name) ? ELEMENTS[name] : undefined;
}

export function attrDef(element: string, attr: string): AttrDef | undefined {
    const e = elementDef(element);
    return e && Object.prototype.hasOwnProperty.call(e.attrs, attr) ? e.attrs[attr] : undefined;
}

/** May an attribute of this type hold variable references (WML 1.3: 14.2.3.2)? Undeclared ones may. */
export function allowsVariables(type: AttrType | undefined): boolean {
    return type === undefined || type === 'vdata' || type === 'HREF' || type === 'ContentType';
}

/** Element and text children: is white space between elements content here (mixed), or not? */
export function isMixed(element: string): boolean {
    const e = elementDef(element);
    return !e || e.model.kind === 'mixed';
}

/** The child elements a model may hold, in DTD order of first appearance. */
export function childNames(def: ElementDef): string[] {
    if (def.model.kind === 'empty') { return []; }
    if (def.model.kind === 'mixed') { return def.model.allowed.slice(); }
    const out: string[] = [];
    for (const edges of def.model.nfa.edges) {
        for (const e of edges) { if (e.label !== null && out.indexOf(e.label) < 0) { out.push(e.label); } }
    }
    return out;
}

// ── Public identifiers (WML 1.3: 13.1.1; WBXML 1.3: 7.2) ────────────────────

export interface WmlDoctype {
    publicId: string;
    version: WmlVersion;
    /** WBXML 1.3: 7.2 Public Identifiers */
    wbxml: number;
    systemId: string;
}

export const WML_DOCTYPES: WmlDoctype[] = [
    { publicId: '-//WAPFORUM//DTD WML 1.1//EN', version: '1.1', wbxml: 0x04, systemId: 'http://www.wapforum.org/DTD/wml_1.1.xml' },
    { publicId: '-//WAPFORUM//DTD WML 1.2//EN', version: '1.2', wbxml: 0x09, systemId: 'http://www.wapforum.org/DTD/wml12.dtd' },
    { publicId: '-//WAPFORUM//DTD WML 1.3//EN', version: '1.3', wbxml: 0x0A, systemId: 'http://www.wapforum.org/DTD/wml13.dtd' },
];

export function doctypeByPublicId(id: string | undefined): WmlDoctype | undefined {
    for (const d of WML_DOCTYPES) { if (d.publicId === id) { return d; } }
    return undefined;
}

/** The predefined do types (WML 1.3: 9.7 The Do Element, Table 1). */
export const DO_TYPES = ['accept', 'prev', 'help', 'reset', 'options', 'delete', 'unknown'];

/** WML 1.3: 9.10 Intrinsic Events: the events each element may bind. */
export const INTRINSIC_EVENTS: { readonly [element: string]: string[] } = {
    card: ['onenterforward', 'onenterbackward', 'ontimer'],
    template: ['onenterforward', 'onenterbackward', 'ontimer'],
    option: ['onpick'],
};

/** WML 1.3: 13.3 Reserved Words */
export const RESERVED_WORDS = ['style'];

/** a later than b */
export function versionAfter(a: WmlVersion, b: WmlVersion): boolean { return a > b; }
