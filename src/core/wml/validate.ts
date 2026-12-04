/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WML 1.3: 15.3 WML Document - Server
 *
 * validateDeck: the one check of a WML deck, used by the editor, the
 * WBXML encoder, the WAP server, the browser and the preview alike. It
 * reports, in one pass and at their places:
 *
 *   - well-formedness (core/xml; WML-S-61);
 *   - validity against the WML 1.3 DTD: content models in order, attribute
 *     types, required and fixed attributes, ids (WML-S-62, WML-S-63);
 *   - variable references (WML-S-64, WML-S-65; 10.3.5) in every attribute
 *     and text, after entities (10.3.2: "&#x24;x" is a reference);
 *   - the document rules of the spec: WML-S-66 to WML-S-69, one task per
 *     anchor (9.8), one access per deck (11.3.1), no empty fieldset
 *     (11.6.4), input masks (11.6.3);
 *   - what a user agent will ignore (12.4: elements and attributes outside
 *     the DTD; events that do not apply), and advice.
 *
 * A deck with no errors is one a strict user agent and encoder accept.
 */

import { Diagnostic, Related, ReportExtra, Reporter, sortDiagnostics } from '../util/diag';
import { isDigits, isVarName, isXmlName, isXmlNmtoken, isXmlSpace } from '../util/chars';
import { parseXml, XmlParseOptions } from '../xml/parse';
import { getAttr, XmlAttr, XmlDocument, XmlElement, XmlNode, XmlText } from '../xml/dom';
import {
    allowsVariables, AttrDef, childNames, doctypeByPublicId, DO_TYPES, ElementDef, elementDef,
    INTRINSIC_EVENTS, matchChildren, WmlVersion,
} from './dtd';
import { hasDollar, scanVars } from './vars';
import { emptyOk, maskAccepts, parseMask } from './format';
import { WmlCode } from './codes';

export interface ValidateOptions extends XmlParseOptions {
    /** Report info-level advice (variables never set, unreachable cards); default true. */
    advice?: boolean;
}

export interface DeckInfo {
    /** The WML version the deck declares; 1.3 when it names none or another DTD. */
    version: WmlVersion;
    publicId?: string;
    /** The DOCTYPE names a DTD other than WML 1.1-1.3 (WML 1.3: 12.4). */
    alternateDtd: boolean;
}

export interface ValidateResult {
    doc: XmlDocument;
    diagnostics: Diagnostic[];
    info: DeckInfo;
    errorCount: number;
}

/** Validate WML source text. */
export function validateDeck(source: string, options: ValidateOptions = {}): ValidateResult {
    const parsed = parseXml(source, options);
    const r = new Reporter();
    for (const d of parsed.diagnostics) { r.list.push(d); }
    const v = new Validator(parsed.doc, r, options.advice !== false);
    v.run();
    if (v.info.alternateDtd) {
        // 14.2.3: validation is against the DOCTYPE the deck declares; this
        // one is not known, so what breaks WML 1.3 may be its own DTD's
        for (const d of r.list) {
            if (d.severity === 'error' && DTD_VALIDITY.indexOf(d.code) >= 0) {
                d.severity = 'warning';
                d.message += ' (in WML 1.3; the deck declares another DTD)';
            }
        }
    }
    const diagnostics = sortDiagnostics(r.list);
    let errorCount = 0;
    for (const d of diagnostics) { if (d.severity === 'error') { errorCount++; } }
    return { doc: parsed.doc, diagnostics, info: v.info, errorCount };
}

/** What only the WML DTD makes an error: under another DTD (12.4), warnings. */
const DTD_VALIDITY: string[] = [
    WmlCode.NotAllowedHere, WmlCode.Incomplete, WmlCode.TextNotAllowed, WmlCode.NotEmpty, WmlCode.MissingAttribute,
    WmlCode.BadEnumValue, WmlCode.BadFixedValue, WmlCode.NotNumber, WmlCode.NotNmtoken, WmlCode.NotId,
];

/** The attributes whose value is a URL that may name a card ("#id"). */
const URL_ATTRS = ['href', 'onenterforward', 'onenterbackward', 'ontimer', 'onpick'];

/** Elements whose content model makes them at most once in their parent. */
const AT_MOST_ONCE: { [parent: string]: string[] } = { card: ['timer'], wml: ['head', 'template'] };

function list(names: string[]): string {
    const shown = names.map((n) => (n ? `<${n}>` : 'the end'));
    if (shown.length <= 1) { return shown.join(''); }
    return shown.slice(0, -1).join(', ') + ' or ' + shown[shown.length - 1];
}

function isBlankText(n: XmlNode): boolean {
    if (n.kind !== 'text') { return true; }
    for (let i = 0; i < n.value.length; i++) { if (!isXmlSpace(n.value.charCodeAt(i))) { return false; } }
    return true;
}

/** A child as its parent's content model sees it: unknown elements are transparent (WML 1.3: 12.4). */
interface Child {
    name: string;        // '' for text
    node: XmlNode;
}

class Validator {
    info: DeckInfo = { version: '1.3', alternateDtd: false };
    private readonly ids: { [id: string]: XmlAttr } = {};
    private readonly cardIds: string[] = [];
    private readonly fragmentRefs: { id: string; attr: XmlAttr }[] = [];
    private readonly varsSet: { [name: string]: boolean } = {};
    private readonly varsRead: { name: string; start: number; end: number }[] = [];

    constructor(private readonly doc: XmlDocument, private readonly r: Reporter, private readonly advice: boolean) {}

    private report(code: string, start: number, end: number, message: string, extra?: ReportExtra): void {
        this.r.report(code, start, end, message, extra);
    }

    run(): void {
        const doc = this.doc;
        const root = doc.root;
        if (!root) { return; }
        // ── WML 1.3: 11.1 Document Prologue ──
        if (!doc.decl) {
            this.report(WmlCode.NoXmlDecl, root.start, root.nameEnd, 'the deck has no XML declaration (<?xml version="1.0"?>)');
        }
        if (!doc.doctype) {
            this.report(WmlCode.NoDoctype, root.start, root.nameEnd, 'the deck has no document type declaration (<!DOCTYPE wml PUBLIC ...>)');
        } else {
            const dt = doc.doctype;
            if (dt.name && dt.name !== root.name) {
                this.report(WmlCode.DoctypeRoot, dt.start, dt.end, `the document type declaration names <${dt.name}>, but the root element is <${root.name}>`);
            }
            const known = doctypeByPublicId(dt.publicId);
            this.info.publicId = dt.publicId;
            if (known) {
                this.info.version = known.version;
            } else {
                this.info.alternateDtd = true;
                this.report(WmlCode.AlternateDtd, dt.start, dt.end,
                    dt.publicId ? `"${dt.publicId}" is not a WAP Forum WML DTD; the deck is checked against WML 1.3`
                        : 'the document type declaration names no public identifier; the deck is checked against WML 1.3');
            }
        }
        if (root.name !== 'wml') {
            this.report(WmlCode.RootNotWml, root.start, root.nameEnd, `the root element is <${root.name}>; a deck is a <wml> element`);
        }
        this.element(root, null);
        this.deckRules(root);
    }

    // ── one element ──────────────────────────────────────────────────────

    private element(el: XmlElement, parent: ElementDef | null): void {
        const def = elementDef(el.name);
        if (!def) {
            if (el !== this.doc.root) {
                const reserved = el.name === 'style' ? ' ("style" is a reserved word of WML, 13.3)' : '';
                this.report(WmlCode.UnknownElement, el.start, el.nameEnd,
                    `<${el.name}> is not a WML element${reserved}; user agents ignore the tag and show its content`);
            }
            for (const a of el.attrs) { this.variables(el, a, undefined); }
            this.texts(el);
            for (const c of el.children) { if (c.kind === 'element') { this.element(c, parent); } }
            return;
        }
        if (def.since && this.newer(def.since)) {
            this.report(WmlCode.NewerThanDeclared, el.start, el.nameEnd,
                `<${el.name}> is WML ${def.since}; this deck declares WML ${this.info.version}`);
        }
        this.attributes(el, def);
        this.content(el, def);
        this.rules(el);
        for (const c of el.children) { if (c.kind === 'element') { this.element(c, def); } }
    }

    private newer(since: WmlVersion): boolean {
        return !!this.info.publicId && !this.info.alternateDtd && since > this.info.version;
    }

    // ── attributes ───────────────────────────────────────────────────────

    private attributes(el: XmlElement, def: ElementDef): void {
        for (const name of Object.keys(def.attrs)) {
            if (def.attrs[name].required && !getAttr(el, name)) {
                this.report(WmlCode.MissingAttribute, el.start, el.nameEnd, `<${el.name}> needs the attribute ${name}`,
                    { help: `${name}: ${def.attrs[name].doc}`, spec: def.spec });
            }
        }
        for (const a of el.attrs) {
            const ad = Object.prototype.hasOwnProperty.call(def.attrs, a.name) ? def.attrs[a.name] : undefined;
            if (!ad) {
                const reserved = a.name === 'style' ? ' ("style" is a reserved word of WML, 13.3)' : '';
                this.report(WmlCode.UnknownAttribute, a.start, a.nameEnd, `<${el.name}> has no attribute ${a.name}${reserved}`);
                this.variables(el, a, undefined);
                continue;
            }
            if (ad.since && this.newer(ad.since)) {
                this.report(WmlCode.NewerThanDeclared, a.start, a.nameEnd,
                    `${a.name} on <${el.name}> is WML ${ad.since}; this deck declares WML ${this.info.version}`);
            }
            this.variables(el, a, ad);
            this.attrValue(el, a, ad, def);
        }
    }

    /** The whole value of an attribute, as source offsets. */
    private valueSpan(a: XmlAttr): [number, number] {
        return a.quote ? [a.valueStart, a.valueEnd] : [a.start, a.end];
    }

    private attrValue(el: XmlElement, a: XmlAttr, ad: AttrDef, def: ElementDef): void {
        const v = a.value;
        const [vs, ve] = this.valueSpan(a);
        if (hasDollar(v) && !allowsVariables(ad.type)) { return; }       // reported as WML0403
        switch (ad.type) {
        case 'enum':
            if (ad.values && ad.values.indexOf(v) < 0) {
                this.report(WmlCode.BadEnumValue, vs, ve, `${a.name}="${v}" on <${el.name}>: the value must be ${ad.values.map((x) => '"' + x + '"').join(' or ')}`,
                    { spec: def.spec });
            }
            break;
        case 'number':
            if (!isDigits(v)) { this.report(WmlCode.NotNumber, vs, ve, `${a.name}="${v}" on <${el.name}> is not a number`); }
            break;
        case 'length': {
            const digits = v.charAt(v.length - 1) === '%' ? v.substring(0, v.length - 1) : v;
            if (!hasDollar(v) && !isDigits(digits)) {
                this.report(WmlCode.NotLength, vs, ve, `${a.name}="${v}" on <${el.name}> is not a length`);
            }
            break;
        }
        case 'NMTOKEN':
            if (!isXmlNmtoken(v)) { this.report(WmlCode.NotNmtoken, vs, ve, `${a.name}="${v}" on <${el.name}> is not a name token`); }
            break;
        case 'ID':
            if (!isXmlName(v)) {
                this.report(WmlCode.NotId, vs, ve, `id="${v}" is not a valid id`);
            } else if (Object.prototype.hasOwnProperty.call(this.ids, v)) {
                const first = this.ids[v];
                this.report(WmlCode.DuplicateId, vs, ve, `the id "${v}" is used twice`,
                    { related: [{ start: first.valueStart, end: first.valueEnd, message: 'first used here' }] });
            } else {
                this.ids[v] = a;
            }
            break;
        default:
            break;
        }
        if (ad.fixed !== undefined && v !== ad.fixed) {
            this.report(WmlCode.BadFixedValue, vs, ve, `${a.name} on <${el.name}> is always "${ad.fixed}"`);
        }
        if (URL_ATTRS.indexOf(a.name) >= 0 && v.charAt(0) === '#' && !hasDollar(v)) {
            this.fragmentRefs.push({ id: v.substring(1), attr: a });
        }
    }

    /** WML-S-64, WML-S-65: the variables of one attribute; `ad` undefined: not in the DTD, so %vdata (14.2.3.2). */
    private variables(el: XmlElement, a: XmlAttr, ad: AttrDef | undefined): void {
        const v = a.value;
        if (v.indexOf('$') < 0) { return; }
        const at = (i: number): number => a.map.source(i);
        if (ad && !allowsVariables(ad.type)) {
            for (let i = 0; i < v.length; i++) {
                if (v.charAt(i) !== '$') { continue; }
                if (v.charAt(i + 1) === '$') { i++; continue; }
                this.report(WmlCode.VariableNotAllowed, at(i), a.map.sourceEnd(i),
                    `${a.name} on <${el.name}> cannot hold a variable (its type is ${ad.type === 'enum' ? 'an enumeration' : ad.type})`);
                return;
            }
            return;
        }
        const scan = scanVars(v);
        const end = (i: number): number => a.map.sourceEnd(i);
        this.problems(scan.problems, at, end);
        for (const s of scan.segments) {
            if (s.kind === 'var') { this.varsRead.push({ name: s.name, start: at(s.start), end: end(s.end - 1) }); }
        }
    }

    private problems(list: ReturnType<typeof scanVars>['problems'], at: (i: number) => number, end: (i: number) => number): void {
        for (const p of list) {
            const code = p.kind === 'syntax' ? WmlCode.BadVariable : p.kind === 'conversion' ? WmlCode.BadConversion : WmlCode.DeprecatedConversion;
            const extra: ReportExtra = {};
            if (p.suggestion) { extra.help = `write ${p.suggestion}`; }
            this.report(code, at(p.start), end(Math.max(p.start, p.end - 1)), p.message, extra);
        }
    }

    /** The variables of each text child (10.3.5). */
    private texts(el: XmlElement): void {
        for (const c of el.children) {
            if (c.kind !== 'text' || c.value.indexOf('$') < 0) { continue; }
            const t = c;
            const at = (i: number): number => t.map.source(i);
            const end = (i: number): number => t.map.sourceEnd(i);
            const scan = scanVars(t.value);
            this.problems(scan.problems, at, end);
            for (const s of scan.segments) {
                if (s.kind === 'var') { this.varsRead.push({ name: s.name, start: at(s.start), end: end(s.end - 1) }); }
            }
        }
    }

    // ── content ──────────────────────────────────────────────────────────

    /** Children as the model sees them: elements outside the DTD are transparent. */
    private effectiveChildren(el: XmlElement, out: Child[] = []): Child[] {
        for (const c of el.children) {
            if (c.kind === 'element') {
                if (elementDef(c.name)) { out.push({ name: c.name, node: c }); } else { this.effectiveChildren(c, out); }
            } else if (c.kind === 'text' && !isBlankText(c)) {
                out.push({ name: '', node: c });
            }
        }
        return out;
    }

    private content(el: XmlElement, def: ElementDef): void {
        const kids = this.effectiveChildren(el);
        const model = def.model;
        if (model.kind === 'mixed') {
            this.texts(el);
            for (const k of kids) {
                if (k.name && model.allowed.indexOf(k.name) < 0) {
                    const n = k.node as XmlElement;
                    this.report(WmlCode.NotAllowedHere, n.start, n.nameEnd, `<${k.name}> is not allowed in <${el.name}>`,
                        { help: `<${el.name}> holds text and ${list(model.allowed)}`, spec: def.spec });
                }
            }
            return;
        }
        if (model.kind === 'empty') {
            const k = kids[0] || null;
            const extra = el.children.filter((c) => c.kind === 'element' || !isBlankText(c));
            if (k || extra.length) {
                const n = (k ? k.node : extra[0]) as XmlNode;
                this.report(WmlCode.NotEmpty, n.start, n.kind === 'element' ? n.nameEnd : n.end,
                    `<${el.name}> is an empty element; it holds nothing`, { spec: def.spec });
            }
            return;
        }
        const names: string[] = [];
        const nodes: XmlElement[] = [];
        for (const k of kids) {
            if (!k.name) {
                const t = k.node as XmlText;
                this.report(WmlCode.TextNotAllowed, t.start, t.end, `text is not allowed in <${el.name}>`,
                    { help: el.name === 'card' ? 'put text in a <p> (or <pre>) of the card' : `<${el.name}> holds ${list(childNames(def))} only`, spec: def.spec });
                continue;
            }
            names.push(k.name);
            nodes.push(k.node as XmlElement);
        }
        const m = matchChildren(model.nfa, names);
        if (m.ok) { return; }
        const spec = `content model of <${el.name}>: ${model.source}`;
        if (m.at < names.length) {
            const n = nodes[m.at];
            const name = names[m.at];
            const before = names.slice(0, m.at);
            let message: string;
            const once = AT_MOST_ONCE[el.name];
            const related: Related[] = [];
            if (childNames(def).indexOf(name) < 0) {
                message = `<${name}> is not allowed in <${el.name}>`;
            } else if (once && once.indexOf(name) >= 0 && before.indexOf(name) >= 0) {
                message = `<${el.name}> may have only one <${name}>`;
                const first = nodes[before.indexOf(name)];
                related.push({ start: first.start, end: first.nameEnd, message: `the first <${name}>` });
            } else {
                message = `<${name}> is out of place in <${el.name}>: ${list(m.expected)} expected here`;
            }
            this.report(WmlCode.NotAllowedHere, n.start, n.nameEnd, message, { help: spec, related, spec: def.spec });
            return;
        }
        const missing = m.expected.filter((x) => x);
        let message = `<${el.name}> is incomplete: it needs ${list(missing)}`;
        if (el.name === 'do' || el.name === 'onevent') { message = `<${el.name}> needs a task: ${list(missing)}`; }
        if (el.name === 'wml') { message = '<wml> needs at least one <card>'; }
        this.report(WmlCode.Incomplete, el.start, el.nameEnd, message, { help: spec, spec: def.spec });
    }

    // ── the spec's rules beyond the DTD ──────────────────────────────────

    private rules(el: XmlElement): void {
        switch (el.name) {
        case 'card':
        case 'template':
            this.doNames(el);
            this.events(el);
            if (el.name === 'card') {
                const id = getAttr(el, 'id');
                if (id) { this.cardIds.push(id.value); }
            }
            break;
        case 'option':
            this.events(el);
            break;
        case 'meta': {
            const n = getAttr(el, 'name');
            const h = getAttr(el, 'http-equiv');
            if (n && h) {
                this.report(WmlCode.MetaName, h.start, h.nameEnd, '<meta> has both name and http-equiv; it may have only one');
            } else if (!n && !h) {
                this.report(WmlCode.MetaName, el.start, el.nameEnd, '<meta> needs name or http-equiv to say what property it sets');
            }
            break;
        }
        case 'table': {
            const cols = getAttr(el, 'columns');
            if (cols && isDigits(cols.value) && +cols.value === 0) {
                this.report(WmlCode.ZeroColumns, cols.valueStart, cols.valueEnd, 'a table must have at least one column');
            }
            const align = getAttr(el, 'align');
            if (align && !hasDollar(align.value)) {
                for (let i = 0; i < align.value.length; i++) {
                    if ('LCRD'.indexOf(align.value.charAt(i)) < 0) {
                        this.report(WmlCode.BadTableAlign, align.map.source(i), align.map.sourceEnd(i),
                            `"${align.value.charAt(i)}" is no column alignment: L, C, R or D (default)`);
                        break;
                    }
                }
            }
            break;
        }
        case 'anchor': {
            const tasks = el.children.filter((c) => c.kind === 'element' && (c.name === 'go' || c.name === 'prev' || c.name === 'refresh'));
            if (tasks.length !== 1) {
                const at = tasks.length > 1 ? tasks[1] as XmlElement : el;
                this.report(WmlCode.AnchorTasks, at.start, at.nameEnd,
                    tasks.length ? `<anchor> has ${tasks.length} tasks; it may have only one` : '<anchor> has no task: it needs a go, prev or refresh');
            }
            break;
        }
        case 'head': {
            const access = el.children.filter((c) => c.kind === 'element' && c.name === 'access') as XmlElement[];
            for (let k = 1; k < access.length; k++) {
                this.report(WmlCode.TwoAccess, access[k].start, access[k].nameEnd, 'a deck has at most one <access>',
                    { related: [{ start: access[0].start, end: access[0].nameEnd, message: 'the first <access>' }] });
            }
            break;
        }
        case 'fieldset':
            if (!el.children.some((c) => c.kind === 'element' || !isBlankText(c))) {
                this.report(WmlCode.EmptyFieldset, el.start, el.nameEnd, '<fieldset> is empty');
            }
            break;
        case 'do': {
            const type = getAttr(el, 'type');
            if (type && !this.knownDoType(type.value)) {
                this.report(WmlCode.ReservedDoType, type.valueStart, type.valueEnd,
                    `type="${type.value}" is not a predefined do type; user agents may treat it as "unknown"`);
            }
            break;
        }
        case 'input':
            this.input(el);
            this.varName(el, 'name');
            break;
        case 'select':
            this.varName(el, 'name');
            this.varName(el, 'iname');
            break;
        case 'timer': {
            this.varName(el, 'name');
            const value = getAttr(el, 'value');
            if (value && !hasDollar(value.value) && !isDigits(value.value)) {
                this.report(WmlCode.BadTimerValue, value.valueStart, value.valueEnd, `timer value="${value.value}" is not a number of tenths of a second`);
            }
            break;
        }
        case 'setvar':
            this.varName(el, 'name');
            break;
        default:
            break;
        }
    }

    private knownDoType(t: string): boolean {
        if (t === '' || DO_TYPES.indexOf(t) >= 0) { return true; }
        const low = t.toLowerCase();
        return low.indexOf('x-') === 0 || low.indexOf('vnd.') === 0;
    }

    /** A name that sets a variable must be one (10.3.1); with a "$" it is known only at run time. */
    private varName(el: XmlElement, attr: string): void {
        const a = getAttr(el, attr);
        if (!a || hasDollar(a.value)) { return; }
        if (!isVarName(a.value)) {
            this.report(WmlCode.NotVarName, a.valueStart, a.valueEnd,
                `${attr}="${a.value}" on <${el.name}> is not a variable name; it can never be read`);
            return;
        }
        this.varsSet[a.value] = true;
    }

    /** WML-S-66: two do elements of one name in a card or the template. */
    private doNames(el: XmlElement): void {
        const seen: { [name: string]: XmlElement } = {};
        const visit = (node: XmlElement, top: boolean): void => {
            for (const c of node.children) {
                if (c.kind !== 'element') { continue; }
                if (c.name === 'do') {
                    const n = getAttr(c, 'name') || getAttr(c, 'type');
                    if (n) {
                        const name = n.value;
                        if (Object.prototype.hasOwnProperty.call(seen, name)) {
                            const first = seen[name];
                            this.report(WmlCode.DuplicateDo, c.start, c.nameEnd,
                                `two <do> elements named "${name}" in this ${el.name}${getAttr(c, 'name') ? '' : ' (a do without a name is named by its type)'}`,
                                { related: [{ start: first.start, end: first.nameEnd, message: 'the first one' }] });
                        } else {
                            seen[name] = c;
                        }
                    }
                } else if (!top || el.name === 'card') {
                    visit(c, false);
                }
            }
        };
        visit(el, true);
    }

    /** WML-S-69 and 9.10: the event bindings of a card, template or option. */
    private events(el: XmlElement): void {
        const legal = INTRINSIC_EVENTS[el.name] || [];
        const seen: { [type: string]: XmlElement } = {};
        for (const c of el.children) {
            if (c.kind !== 'element' || c.name !== 'onevent') { continue; }
            const t = getAttr(c, 'type');
            if (!t) { continue; }
            const type = t.value;
            if (legal.indexOf(type) < 0) {
                const anywhere = ['onenterforward', 'onenterbackward', 'ontimer', 'onpick'].indexOf(type) >= 0;
                this.report(anywhere ? WmlCode.EventNotApplicable : WmlCode.UnknownEvent, t.valueStart, t.valueEnd,
                    anywhere ? `<${el.name}> has no ${type} event; user agents ignore this binding`
                        : `"${type}" is not an intrinsic event; user agents ignore this binding`);
                continue;
            }
            if (Object.prototype.hasOwnProperty.call(seen, type)) {
                this.report(WmlCode.EventConflict, c.start, c.nameEnd, `<${el.name}> binds ${type} twice`,
                    { related: [{ start: seen[type].start, end: seen[type].nameEnd, message: 'the first binding' }] });
            } else {
                seen[type] = c;
            }
            const attr = getAttr(el, type);
            if (attr) {
                this.report(WmlCode.EventConflict, c.start, c.nameEnd,
                    `<${el.name}> binds ${type} both with its ${type} attribute and with an <onevent>`,
                    { related: [{ start: attr.start, end: attr.nameEnd, message: `the ${type} attribute` }] });
            }
        }
    }

    /** The mask, and what it says of the other attributes (WML 1.3: 11.6.3 The Input Element). */
    private input(el: XmlElement): void {
        const fmt = getAttr(el, 'format');
        if (!fmt || hasDollar(fmt.value)) { return; }
        const r = parseMask(fmt.value);
        if (r.error) {
            const e = r.error;
            const s = e.end > e.start ? fmt.map.source(e.start) : fmt.valueStart;
            const t = e.end > e.start ? fmt.map.sourceEnd(e.end - 1) : fmt.valueEnd;
            this.report(WmlCode.BadMask, s, t, `format="${fmt.value}": ${e.message}`);
            return;
        }
        const mask = r.mask;
        const value = getAttr(el, 'value');
        const ok = emptyOk(getAttr(el, 'emptyok') ? (getAttr(el, 'emptyok') as XmlAttr).value : undefined, fmt.value);
        if (value && !hasDollar(value.value) && (value.value ? !maskAccepts(mask, value.value) : !ok)) {
            this.report(WmlCode.ValueNotInMask, value.valueStart, value.valueEnd,
                `the default value "${value.value}" does not fit format="${fmt.value}"`);
        }
        const max = getAttr(el, 'maxlength');
        if (max && isDigits(max.value) && +max.value < mask.slots.length) {
            this.report(WmlCode.MaxlengthTooShort, max.valueStart, max.valueEnd,
                `maxlength="${max.value}" is shorter than format="${fmt.value}" needs (${mask.slots.length} characters)`);
        }
    }

    // ── the deck as a whole ──────────────────────────────────────────────

    private deckRules(root: XmlElement): void {
        for (const ref of this.fragmentRefs) {
            const id = ref.id;
            if (id && this.cardIds.indexOf(id) < 0) {
                const a = ref.attr;
                this.report(WmlCode.NoSuchCard, a.valueStart, a.valueEnd, `no card of this deck has the id "${id}"`);
            }
        }
        if (!this.advice) { return; }
        const told: { [name: string]: boolean } = {};
        for (const v of this.varsRead) {
            if (this.varsSet[v.name] || told[v.name]) { continue; }
            told[v.name] = true;
            this.report(WmlCode.NeverSet, v.start, v.end, `$(${v.name}) is read, but nothing in this deck sets it`);
        }
        const reached: { [id: string]: boolean } = {};
        for (const ref of this.fragmentRefs) { reached[ref.id] = true; }
        const cards = root.children.filter((c) => c.kind === 'element' && c.name === 'card') as XmlElement[];
        for (let k = 1; k < cards.length; k++) {
            const id = getAttr(cards[k], 'id');
            if (id && !reached[id.value]) {
                this.report(WmlCode.Unreachable, id.valueStart, id.valueEnd, `no link in this deck leads to the card "${id.value}"`);
            }
        }
    }
}
