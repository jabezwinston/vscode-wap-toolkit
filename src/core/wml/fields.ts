/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WML 1.3:
 *  - 11.6.2 Select Lists
 *  - 11.6.3 The Input Element
 *
 * A card's input and select elements: what each one is, how it takes its
 * initial value when the card is rendered ("in the order that the elements
 * appear in the card"), and what an edit or a pick does to the variables.
 * The user agent keeps a FieldState for each; the view draws it.
 */

import { attrValue, XmlElement } from '../xml/dom';
import { isDigits, isVarName } from '../util/chars';
import { splitOn, trimXmlSpace } from '../util/text';
import { eventsOf, optionText, Task } from './deck';
import { describeCode, describeMask, emptyOk, fitsCode, Mask, maskAccepts, maskOf, maxLength, slotAt } from './format';

export interface OptionDef {
    el: XmlElement;
    /** As written (vdata). */
    value: string;
    title: string;
    label: string;
    /** Its optgroups' titles, outermost first. */
    groups: string[];
    onpick?: Task;
}

export type Field =
    | {
        kind: 'input';
        el: XmlElement;
        name: string;
        password: boolean;
        /** The value attribute, as written. */
        value: string;
        title: string;
        mask: Mask | null;
        /** May be left empty (WML 1.3: 11.6.3 emptyok). */
        emptyOk: boolean;
        /** maxlength, and the mask's own limit: the fewer (Infinity: none). */
        maxLength: number;
        size: number;
        tabindex: number;
    }
    | {
        kind: 'select';
        el: XmlElement;
        name: string;
        iname: string;
        value: string;
        ivalue: string;
        multiple: boolean;
        title: string;
        options: OptionDef[];
        tabindex: number;
    };

export type FieldState =
    | { kind: 'input'; value: string; invalid?: string }
    | { kind: 'select'; selected: number[] };

function number(s: string | undefined): number {
    return s !== undefined && isDigits(trimXmlSpace(s)) ? parseInt(trimXmlSpace(s), 10) : 0;
}

function optionsOf(el: XmlElement, groups: string[], out: OptionDef[]): OptionDef[] {
    for (const c of el.children) {
        if (c.kind !== 'element') { continue; }
        if (c.name === 'option') {
            const ev = eventsOf(c, ['onpick']);
            out.push({
                el: c, value: attrValue(c, 'value') || '', title: attrValue(c, 'title') || '',
                label: optionText(c), groups, onpick: ev.onpick,
            });
        } else if (c.name === 'optgroup') {
            optionsOf(c, groups.concat([attrValue(c, 'title') || '']), out);
        }
    }
    return out;
}

/** The field an element is, or null. */
export function fieldOf(el: XmlElement): Field | null {
    if (el.name === 'input') {
        const fmt = attrValue(el, 'format');
        const mask = maskOf(fmt);
        const ml = number(attrValue(el, 'maxlength'));
        const limit = mask ? maxLength(mask) : Infinity;
        return {
            kind: 'input', el, name: attrValue(el, 'name') || '',
            password: (attrValue(el, 'type') || 'text') === 'password',
            value: attrValue(el, 'value') || '', title: attrValue(el, 'title') || '',
            mask, emptyOk: emptyOk(attrValue(el, 'emptyok'), fmt),
            maxLength: ml > 0 ? Math.min(ml, limit) : limit,
            size: number(attrValue(el, 'size')), tabindex: number(attrValue(el, 'tabindex')),
        };
    }
    if (el.name === 'select') {
        return {
            kind: 'select', el, name: attrValue(el, 'name') || '', iname: attrValue(el, 'iname') || '',
            value: attrValue(el, 'value') || '', ivalue: attrValue(el, 'ivalue') || '',
            multiple: attrValue(el, 'multiple') === 'true', title: attrValue(el, 'title') || '',
            options: optionsOf(el, [], []), tabindex: number(attrValue(el, 'tabindex')),
        };
    }
    return null;
}

/** The fields of a card body, in card order. */
export function fieldsIn(el: XmlElement, out: Field[] = []): Field[] {
    for (const c of el.children) {
        if (c.kind !== 'element' || c.name === 'onevent' || c.name === 'do') { continue; }
        const f = fieldOf(c);
        if (f) { out.push(f); } else { fieldsIn(c, out); }
    }
    return out;
}

/** The variables a field reads and writes. */
export interface FieldVars {
    get(name: string): string | undefined;
    set(name: string, value: string): void;
    unset(name: string): void;
    /** A vdata value, substituted. */
    sub(s: string): string;
}

/** Does `value` fit the input's mask and length? */
export function inputAccepts(f: Field & { kind: 'input' }, value: string): boolean {
    if (!value) { return f.emptyOk; }
    if (value.length > f.maxLength) { return false; }
    return !f.mask || maskAccepts(f.mask, value);
}

/**
 * WML 1.3: 11.6.3 The Input Element
 *
 * The variable's value if it conforms (it is unset if not), else the value
 * attribute, substituted, if that does; else none, the variable left unset.
 * A variable set to "" is not set (WML 1.3: 10.3).
 */
export function initInput(f: Field & { kind: 'input' }, v: FieldVars): FieldState {
    if (!f.name) { return { kind: 'input', value: '' }; }
    const cur = v.get(f.name);
    if (cur) {
        if (f.mask ? maskAccepts(f.mask, cur) : cur.length <= f.maxLength) { return { kind: 'input', value: cur }; }
        v.unset(f.name);
    }
    const dflt = v.sub(f.value);
    if (dflt && (f.mask ? maskAccepts(f.mask, dflt) : dflt.length <= f.maxLength)) {
        v.set(f.name, dflt);
        return { kind: 'input', value: dflt };
    }
    return { kind: 'input', value: '' };
}

/** The validate operation (WML 1.3: 11.6.2.1): drop non-integer, out-of-range and repeated indices. */
function validate(list: string[], n: number): number[] {
    const out: number[] = [];
    for (const raw of list) {
        const s = trimXmlSpace(raw);
        if (!isDigits(s)) { continue; }
        const k = parseInt(s, 10);
        if (k >= 1 && k <= n && out.indexOf(k) < 0) { out.push(k); }
    }
    return out;
}

function indicesOfValues(f: Field & { kind: 'select' }, raw: string, v: FieldVars): number[] {
    const out: number[] = [];
    for (const val of f.multiple ? splitOn(raw, ';') : [raw]) {
        for (let i = 0; i < f.options.length; i++) {
            if (v.sub(f.options[i].value) === val) {
                if (out.indexOf(i + 1) < 0) { out.push(i + 1); }
                break;
            }
        }
    }
    return out;
}

/**
 * WML 1.3: 11.6.2.1 The Select Element
 *
 * Step 1, the default option index: the iname variable, else ivalue, else
 * the name variable's values, else the value attribute's, else (single
 * choice) the first option. Step 2 sets the variables, step 3 pre-selects.
 */
export function initSelect(f: Field & { kind: 'select' }, v: FieldVars): FieldState {
    const n = f.options.length;
    let idx: number[] = [];
    const iv = f.iname ? v.get(f.iname) : undefined;
    if (iv) { idx = validate(f.multiple ? splitOn(iv, ';') : [iv], n); }
    if (!idx.length) {
        const ivalue = v.sub(f.ivalue);
        if (ivalue) { idx = validate(f.multiple ? splitOn(ivalue, ';') : [ivalue], n); }
    }
    if (!idx.length && f.name) {
        const cur = v.get(f.name);
        if (cur) { idx = indicesOfValues(f, cur, v); }
    }
    if (!idx.length) {
        const value = v.sub(f.value);
        if (value) { idx = indicesOfValues(f, value, v); }
    }
    if (!idx.length && !f.multiple && n > 0) { idx = [1]; }
    if (!f.multiple && idx.length > 1) { idx = [idx[0]]; }
    const state: FieldState = { kind: 'select', selected: idx };
    commitSelect(f, idx, v);
    return state;
}

/**
 * The name and iname variables from a selection (WML 1.3: 11.6.2.1 step 2):
 * the chosen options' values (";"-joined for a multiple choice), their
 * indices, "0" when none is chosen.
 */
export function commitSelect(f: Field & { kind: 'select' }, selected: number[], v: FieldVars): void {
    const sorted = selected.slice().sort((a, b) => a - b);
    if (f.name) {
        const values: string[] = [];
        for (const k of sorted) {
            const val = v.sub(f.options[k - 1].value);
            if (val !== '') { values.push(val); }
        }
        const joined = f.multiple ? values.join(';') : (values[0] || '');
        if (joined) { v.set(f.name, joined); } else { v.unset(f.name); }
    }
    if (f.iname) { v.set(f.iname, sorted.join(';') || '0'); }
}

/** Is this a variable name a field may set? (A field with another name sets nothing.) */
export function settable(name: string): boolean { return isVarName(name); }

/** A letter in the case a code asks for, when the code takes that and not the letter as typed. */
function inCase(code: string, ch: string): string {
    if (code === 'A' || code === 'X') { return ch.toUpperCase(); }
    if (code === 'a' || code === 'x') { return ch.toLowerCase(); }
    return ch;
}

/**
 * WML 1.3: 11.6.3 The Input Element
 *
 * What the user typed, as the field takes it: each character checked
 * against its position's slot as it is entered ("validate each character
 * against the input mask as the user enters it"). A literal the mask writes
 * is put in where the user did not type it; a letter of the other case is
 * converted where the code takes only one. `reason` is set when a
 * character fits nowhere: the keystroke is refused, and the field keeps
 * the value it had.
 */
export function editInput(f: Field & { kind: 'input' }, typed: string): { value: string; reason: string } {
    if (!f.mask) {
        return typed.length > f.maxLength
            ? { value: typed, reason: f.maxLength === 1 ? 'only 1 character' : `only ${f.maxLength} characters` }
            : { value: typed, reason: '' };
    }
    const mask = f.mask;
    let out = '';
    let k = 0;
    for (let i = 0; i < typed.length;) {
        const cp = typed.charCodeAt(i);
        const ch = cp >= 0xD800 && cp <= 0xDBFF && i + 1 < typed.length ? typed.substr(i, 2) : typed.charAt(i);
        const slot = slotAt(mask, k);
        const limit = Math.min(f.maxLength, maxLength(mask));
        if (!slot || k >= limit) { return { value: out, reason: limit === 1 ? 'only 1 character' : `only ${limit} characters` }; }
        if (slot.kind === 'literal') {
            out += slot.char;
            k++;
            if (ch === slot.char) { i += ch.length; }
            continue;
        }
        const c = fitsCode(slot.code, ch) ? ch : inCase(slot.code, ch);
        if (!fitsCode(slot.code, c)) { return { value: out, reason: `"${ch}" is not ${describeCode(slot.code)}` }; }
        out += c;
        k++;
        i += ch.length;
    }
    return { value: out, reason: '' };
}

/** The hint under an input: what the mask takes, and whether it is optional. */
export function inputHint(f: Field & { kind: 'input' }): string {
    const parts: string[] = [];
    if (f.mask) { parts.push(describeMask(f.mask)); }
    else if (f.maxLength !== Infinity) { parts.push(`up to ${f.maxLength} characters`); }
    if (f.emptyOk && f.mask) { parts.push('optional'); }
    return parts.join(' · ');
}
