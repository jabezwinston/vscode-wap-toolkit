/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * The memory report: a deck's, a unit's and the browser's figures as rows
 * against a device profile (compile output, the preview's Memory drawer,
 * Page info), and the MEM warnings for what is past the profile's limits
 * (the Problems panel, compile output).
 */

import { Diagnostic, Reporter } from '../util/diag';
import { MemCode } from './codes';
import { DeckMeasure, domFor, DomMeasure } from './deck';
import { against, DeviceProfile, Measure, MEASURES } from './profiles';
import { UnitMeasure } from './unit';

export interface MemoryRow {
    label: string;
    /** A figure, or text when there is none ("no bound"). */
    value: number | string;
    unit?: 'bytes' | 'count' | 'levels' | 'steps';
    measure?: Measure;
    limit?: number;
    /** Where the limit comes from. */
    from?: string;
    over: boolean;
    /** What happens past the limit, when it is past. */
    past?: string;
    /** More about the figure: what it is made of, where it is. */
    detail?: string;
}

/** What the browser holds while a page is up (UserAgent.memory()). */
export interface RuntimeMemory {
    vars: { count: number; bytes: number; longestName: number; longestValue: number };
    history: { depth: number; bytes: number; largestPost: number };
    /** The deck on screen. */
    deck?: {
        url: string; bytes: number; wbxml: boolean; dom: DomMeasure; cards: number;
        card: string; focus: number; dos: number; options: number;
    };
    /** The last script run. */
    script?: { url: string; fn: string; steps: number; stack: number; frames: number; varSlots: number; arena: number };
    /** Units loaded for the page on screen. */
    units: { count: number; bytes: number };
    /** The largest form body sent. */
    postBody: number;
    /** Cookies held, when the host tells. */
    cookies?: number;
}

/** 1234567 → "1,234,567". */
export function grouped(n: number): string {
    const s = String(Math.round(n));
    const neg = s.charAt(0) === '-';
    const digits = neg ? s.substring(1) : s;
    let out = '';
    for (let i = 0; i < digits.length; i++) {
        if (i && (digits.length - i) % 3 === 0) { out += ','; }
        out += digits.charAt(i);
    }
    return (neg ? '-' : '') + out;
}

function row(p: DeviceProfile, m: Measure, value: number, detail?: string, label?: string): MemoryRow {
    const info = MEASURES[m];
    const a = against(p, m, value);
    const r: MemoryRow = { label: label || info.label, value, unit: info.unit, measure: m, over: a.over };
    if (a.limit !== undefined) { r.limit = a.limit; r.from = a.from; }
    if (a.over) { r.past = info.past; }
    if (detail) { r.detail = detail; }
    return r;
}

function plain(label: string, value: number | string, unit?: MemoryRow['unit'], detail?: string): MemoryRow {
    const r: MemoryRow = { label, value, over: false };
    if (unit) { r.unit = unit; }
    if (detail) { r.detail = detail; }
    return r;
}

/** The deck in memory: its arena when the profile lays the deck out in one (MicroWAP), its nodes and strings. */
function arenaBytes(p: DeviceProfile, nodes: number, strings: number): number | undefined {
    return p.nodeBytes ? (nodes + 1) * p.nodeBytes + strings : undefined;
}

function domRows(dom: DomMeasure, p: DeviceProfile): MemoryRow[] {
    const d = domFor(dom, p.textRun);
    const detail = `${grouped(d.nodes)} nodes, ${grouped(d.strings)} bytes of text and attributes`;
    const arena = arenaBytes(p, d.nodes, d.strings);
    const rows = [arena !== undefined ? row(p, 'domArena', arena, detail) : plain('Deck memory', detail)];
    if (p.limits.domNodes) { rows.push(row(p, 'domNodes', d.nodes)); }
    return rows;
}

function worst(m: DeckMeasure, key: Measure): { value: number; what: string } | undefined {
    const list = m.items[key];
    if (!list || !list.length) { return undefined; }
    let best = list[0];
    for (const i of list) { if (i.value > best.value) { best = i; } }
    return best;
}

/** A deck's figures (measureDeck) against a profile. */
export function deckRows(m: DeckMeasure, p: DeviceProfile): MemoryRow[] {
    const rows: MemoryRow[] = [];
    rows.push(row(p, 'body', m.sourceBytes, undefined, 'WML text'));
    if (m.wbxml) {
        const w = m.wbxml;
        rows.push(row(p, 'sdu', w.total, `header ${grouped(w.header)}, string table ${grouped(w.stringTable)}, body ${grouped(w.body)}` +
            (w.template !== undefined ? ` (template ${grouped(w.template)})` : ''), 'WBXML'));
    } else {
        rows.push(plain('WBXML', 'not compiled: the deck has errors'));
    }
    rows.push(...domRows(m.dom, p));
    rows.push(row(p, 'depth', m.dom.depth));
    rows.push(plain('Cards', m.cards.length, 'count'));
    let largest: DeckMeasure['cards'][0] | undefined;
    for (const c of m.cards) { if (c.wbxml !== undefined && (!largest || c.wbxml > largest.wbxml!)) { largest = c; } }
    if (largest && m.cards.length > 1) {
        rows.push(plain('Largest card', largest.wbxml!, 'bytes', `${largest.id ? '#' + largest.id : 'card ' + (m.cards.indexOf(largest) + 1)}, of WBXML`));
    }
    const per = (key: Measure): void => {
        const w = worst(m, key);
        if (w) { rows.push(row(p, key, w.value, w.what)); }
    };
    per('focus');
    per('dos');
    per('options');
    rows.push(row(p, 'vars', m.variables.set.length, m.variables.set.length ? m.variables.set.join(', ') : undefined, 'Variables set'));
    per('varName');
    per('varValue');
    per('attr');
    per('url');
    per('urlArgs');
    if (m.units.length) { rows.push(plain('Scripts called', m.units.length, 'count', m.units.map((u) => u.url).join(', '))); }
    if (m.images.length) { rows.push(plain('Images', m.images.length, 'count', m.images.map((u) => u.url).join(', '))); }
    return rows;
}

/** A unit's figures (measureUnit) against a profile. */
export function unitRows(u: UnitMeasure, p: DeviceProfile): MemoryRow[] {
    const rows: MemoryRow[] = [];
    if (u.bytes) { rows.push(plain('Bytecode', u.bytes, 'bytes')); }
    const parts = `code ${grouped(u.codeBytes)}, strings ${grouped(u.stringBytes)}, ${grouped(u.constants)} constants × 5`;
    rows.push(row(p, 'unitArena', u.arena, parts));
    if (p.limits.extArena) { rows.push(row(p, 'extArena', u.arena, undefined, 'Memory when called from another unit')); }
    rows.push(row(p, 'constants', u.constants));
    rows.push(row(p, 'functions', u.functions.length));
    rows.push(row(p, 'locals', u.maxLocals));
    if (u.pragmas) { rows.push(row(p, 'pragmas', u.pragmas)); }
    if (u.longestName) { rows.push(row(p, 'functionName', u.longestName)); }
    if (u.urlArgs) { rows.push(row(p, 'extArgs', u.urlArgs)); }
    if (u.stack === undefined) {
        rows.push(plain('Operand stack', 'no bound', undefined, 'a function calls itself, or the code cannot be followed'));
    } else {
        rows.push(row(p, 'stack', u.stack, 'at most, from any extern function'));
        rows.push(row(p, 'frames', u.frames!));
        rows.push(row(p, 'varSlots', u.varSlots!));
    }
    return rows;
}

/** What the browser holds (UserAgent.memory()) against a profile. */
export function runtimeRows(r: RuntimeMemory, p: DeviceProfile): MemoryRow[] {
    const rows: MemoryRow[] = [];
    if (r.deck) {
        const d = r.deck;
        rows.push(row(p, d.wbxml ? 'sdu' : 'body', d.bytes, d.wbxml ? 'WBXML' : 'text', 'Reply'));
        rows.push(...domRows(d.dom, p));
        const card = d.card ? '#' + d.card : 'this card';
        rows.push(row(p, 'focus', d.focus, card));
        rows.push(row(p, 'dos', d.dos, card));
        if (d.options) { rows.push(row(p, 'options', d.options, card)); }
    }
    rows.push(row(p, 'vars', r.vars.count));
    rows.push(row(p, 'varPool', r.vars.bytes, 'names and values, each with a NUL'));
    if (r.vars.count) { rows.push(row(p, 'varValue', r.vars.longestValue)); }
    rows.push(row(p, 'history', r.history.depth));
    rows.push(row(p, 'historyBytes', r.history.bytes, 'URLs and POST bodies'));
    if (r.history.largestPost) { rows.push(row(p, 'historyPost', r.history.largestPost)); }
    if (r.postBody) { rows.push(row(p, 'postBody', r.postBody)); }
    if (r.cookies !== undefined) { rows.push(row(p, 'cookies', r.cookies)); }
    if (r.units.count) { rows.push(plain('Scripts loaded', r.units.bytes, 'bytes', `${r.units.count} unit${r.units.count === 1 ? '' : 's'}`)); }
    if (r.script) {
        const s = r.script;
        const what = `${s.url}#${s.fn}`;
        rows.push(row(p, 'steps', s.steps, what, 'Last script: instructions'));
        rows.push(row(p, 'stack', s.stack, undefined, 'Last script: operand stack'));
        rows.push(row(p, 'frames', s.frames, undefined, 'Last script: nested calls'));
        rows.push(row(p, 'varSlots', s.varSlots, undefined, 'Last script: variable slots'));
        rows.push(row(p, 'unitArena', s.arena, undefined, 'Last script: unit memory'));
    }
    return rows;
}

function unitText(u: MemoryRow['unit'], n: number): string {
    if (u === 'bytes') { return n === 1 ? 'byte' : 'bytes'; }
    if (u === 'levels') { return n === 1 ? 'level' : 'levels'; }
    if (u === 'steps') { return n === 1 ? 'instruction' : 'instructions'; }
    return '';
}

/** A row's figure: "1,234 bytes of 1,400 (88%)". */
export function rowValue(r: MemoryRow): string {
    if (typeof r.value === 'string') { return r.value; }
    const u = unitText(r.unit, r.value);
    let s = grouped(r.value) + (u ? ' ' + u : '');
    if (r.limit !== undefined) {
        s += ` of ${grouped(r.limit)}` + (r.limit > 0 ? ` (${Math.round((100 * r.value) / r.limit)}%)` : '');
    }
    return s;
}

/** Rows as text, for an output channel or a terminal. */
export function formatRows(rows: MemoryRow[], title: string): string {
    let width = 0;
    for (const r of rows) { width = Math.max(width, r.label.length); }
    const lines = [title];
    for (const r of rows) {
        let label = r.label;
        while (label.length < width) { label += ' '; }
        let line = `  ${r.over ? '!' : ' '} ${label}  ${rowValue(r)}`;
        if (r.detail) { line += `  · ${r.detail}`; }
        if (r.over && r.past) { line += `  · past ${r.from}: ${r.past}`; }
        lines.push(line);
    }
    return lines.join('\n');
}

/** The report heading for a profile. */
export function profileTitle(p: DeviceProfile, what: string): string {
    return `${what}, against ${p.id} (${p.label}; ${p.source}):`;
}

function message(p: DeviceProfile, key: Measure, value: number, what: string): string {
    const info = MEASURES[key];
    const l = p.limits[key]!;
    const u = unitText(info.unit, value);
    return `${what}: ${grouped(value)}${u ? ' ' + u : ''}; ${p.id} takes ${grouped(l.value)} (${l.from}), so ${info.past}`;
}

/** At most this many warnings of one kind; the last says how many more. */
const PER_CODE = 5;

/** MEM warnings for a deck (measureDeck) past a profile's limits. */
export function checkDeck(m: DeckMeasure, p: DeviceProfile): Diagnostic[] {
    const rep = new Reporter();
    const at = m.span;
    const one = (key: Measure, value: number, what: string, start = at.start, end = at.end): void => {
        const a = against(p, key, value);
        if (a.over) { rep.report(MemCode[key]!, start, end, message(p, key, value, what)); }
    };
    one('body', m.sourceBytes, 'the deck as text, over HTTP');
    if (m.wbxml) { one('sdu', m.wbxml.total, 'the deck as WBXML, through a gateway'); }
    const dom = domFor(m.dom, p.textRun);
    one('domNodes', dom.nodes, 'the deck in memory, elements and runs of text');
    const arena = arenaBytes(p, dom.nodes, dom.strings);
    if (arena !== undefined) { one('domArena', arena, `the deck in memory (${grouped(dom.nodes)} nodes and ${grouped(dom.strings)} bytes of text)`); }
    for (const key of Object.keys(m.items) as Measure[]) {
        if (!MemCode[key] || !p.limits[key]) { continue; }
        const over = m.items[key]!.filter((i) => against(p, key, i.value).over);
        over.slice(0, PER_CODE).forEach((i, k) => {
            const d = rep.report(MemCode[key]!, i.start, i.end, message(p, key, i.value, i.what));
            if (k === PER_CODE - 1 && over.length > PER_CODE) { d.message += ` (and ${over.length - PER_CODE} more like it)`; }
        });
    }
    return rep.list;
}

/** Where a unit's warnings are reported: a function's (by index) declaration, or the unit's when none is given. */
export type UnitPlace = (fn?: number) => { start: number; end: number };

/** MEM warnings for a unit (measureUnit) past a profile's limits. */
export function checkUnit(u: UnitMeasure, p: DeviceProfile, place: UnitPlace): Diagnostic[] {
    const rep = new Reporter();
    const one = (key: Measure, value: number | undefined, what: string, fn?: number): void => {
        if (value === undefined || !against(p, key, value).over) { return; }
        const s = place(fn);
        rep.report(MemCode[key]!, s.start, s.end, message(p, key, value, what));
    };
    one('unitArena', u.arena, `the unit loaded (code ${grouped(u.codeBytes)}, strings ${grouped(u.stringBytes)}, ${u.constants} constants)`);
    one('constants', u.constants, 'the constants');
    one('functions', u.functions.length, 'the functions');
    one('pragmas', u.pragmas, 'the pragmas');
    let shown = 0;
    for (const f of u.functions) {
        if (shown >= PER_CODE) { break; }
        const name = f.name || `function ${f.index}`;
        if (against(p, 'locals', f.args + f.locals).over) { one('locals', f.args + f.locals, `${name}: parameters and locals`, f.index); shown++; }
        if (f.name && against(p, 'functionName', f.name.length).over) { one('functionName', f.name.length, `"${f.name}"`, f.index); }
        if (f.urlArgs && against(p, 'extArgs', f.urlArgs).over) { one('extArgs', f.urlArgs, `${name}: an external call's arguments`, f.index); }
        if (f.stack !== undefined && against(p, 'stack', f.stack).over) { one('stack', f.stack, `${name}: its operand stack`, f.index); }
    }
    if (u.stack !== undefined) {
        // the whole run's figures, where one function's alone did not pass
        if (!u.functions.some((f) => f.stack !== undefined && against(p, 'stack', f.stack).over)) {
            one('stack', u.stack, 'the operand stack of the calls under way');
        }
        one('frames', u.frames, 'nested calls');
        one('varSlots', u.varSlots, 'variable slots of the calls under way');
    }
    return rep.list;
}
