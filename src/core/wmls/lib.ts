/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript Libraries: 6.3 Error Handling
 *
 * The standard libraries (WAP-194), and the Console. Each function takes
 * its arguments, already converted by nothing, and returns its value, or
 * PENDING when the host answers later (a dialog, an external call, a
 * load): the VM then waits for resume().
 *
 * An invalid argument makes the result invalid with no side effect, and
 * the VM sees to that before calling, except for the functions that take
 * one (Lang.exit, Lang.abort, String.toString and the Console).
 */

import { isVarName } from '../util/chars';
import { parseUrl, relativeToUnit, resolveUrl, smallestRelative, splitAuthority, escapeLatin1, unescapeAscii } from '../util/url';
import { fround } from '../util/bytes';
import { TYPE_FLOAT, TYPE_INTEGER, TYPE_INVALID, TYPE_STRING } from './opcodes';
import {
    INT_MAX, INT_MIN, isWmlsSpace, mkBool, mkFloat, mkInt, mkInvalid, mkString, scanDecimal, toNumber, toNumberValue,
    toStringValue, trunc, Value,
} from './values';

/** A host's answer that comes later: the VM suspends until resume(). */
export const PENDING = { pending: true };
export type Pending = typeof PENDING;

export interface DialogRequest {
    type: 'prompt' | 'confirm' | 'alert';
    message: string;
    /** prompt: the text the field starts with. */
    defaultInput?: string;
    /** The labels of the OK and Cancel buttons (WMLScript names them for confirm only). */
    ok?: string;
    cancel?: string;
}

/** WMLScript Libraries: 11 WMLBROWSER: the browser a script runs in. */
export interface BrowserHost {
    getVar(name: string): string | undefined;
    setVar(name: string, value: string): void;
    go(url: string): void;
    prev(): void;
    newContext(): void;
    refresh(): void;
    /** The current card's absolute URL; '' when there is none. */
    currentCard(): string;
}

export interface VmHost {
    /** Absent: every WMLBrowser function returns invalid. */
    browser?: BrowserHost;
    /** The unit's own URL (URL.getBase) and what called it (URL.getReferer). */
    base?: string;
    referer?: string;
    /** false: an integer-only device (WMLScript: 13). */
    floatSupported?: boolean;
    /** Console output, and what a headless dialog shows. */
    print?(text: string): void;
    /**
     * A dialog's answer: prompt's text (null: cancelled, which gives the
     * default), confirm's choice. Absent: prompt gives its default,
     * confirm true, alert "" (and print shows the message).
     */
    dialog?(req: DialogRequest): string | boolean | null | undefined | Pending;
    /** URL.loadString: the content, or the error code of a failed load (the HTTP status); null: cannot load. */
    loadString?(url: string, contentType: string): string | number | null | undefined | Pending;
    /** An external function's result; throw to fail the call, which is fatal. Absent: every external call fails. */
    callUrl?(url: string, functionName: string, args: Value[]): Value | Pending;
    /** A random number in [0, 1) for Lang.random before any seed (default Math.random). */
    random?(): number;
}

/** What a library call can reach: the host and the run's own state. */
export interface LibContext {
    host: VmHost;
    /** Console output and headless dialogs: kept with the run, and passed to host.print. */
    print(text: string): void;
    /** Lang.exit's value, or Lang.abort's reason; the run ends after the call. */
    exit?: { value: Value; abort: boolean };
    /** Lang.seed's state, Park–Miller; undefined: unseeded. */
    seed?: number;
}

type Fn = (a: Value[], c: LibContext) => Value | Pending;

const floats = (c: LibContext) => c.host.floatSupported !== false;

// ── Lang ───────────────────────────────────────────────────────────────────

/**
 * WMLScript Libraries: 7.4 parseInt
 *
 * White space, a sign, decimal digits: parsing ends at the first other character.
 */
function parseIntOf(v: Value): Value {
    const s = toStringValue(v);
    let i = 0;
    while (i < s.length && isWmlsSpace(s.charCodeAt(i))) { i++; }
    const start = i;
    if (s.charAt(i) === '+' || s.charAt(i) === '-') { i++; }
    const digits = i;
    while (i < s.length && s.charCodeAt(i) >= 0x30 && s.charCodeAt(i) <= 0x39) { i++; }
    if (i === digits) { return mkInvalid(); }
    return mkInt(Number(s.substring(start, i)));
}

/**
 * WMLScript Libraries: 7.5 parseFloat
 *
 * White space, then the longest float: "7.3e meters" is invalid, an exponent needs digits.
 */
function parseFloatOf(v: Value, c: LibContext): Value {
    if (!floats(c)) { return mkInvalid(); }
    const s = toStringValue(v);
    let i = 0;
    while (i < s.length && isWmlsSpace(s.charCodeAt(i))) { i++; }
    const r = scanDecimal(s, i, true, true);
    if (r.end <= i) { return mkInvalid(); }
    return mkFloat(Number(s.substring(i, r.end)));
}

/** A number value with the type the conversion gives it (rule 5), or invalid. */
function numberOf(v: Value): Value {
    return toNumberValue(v);
}

/** Float.int() of a value: its integer part; null when it is not a number. */
function intPart(v: Value): number | null {
    const n = toNumber(v);
    return n === null ? null : trunc(n);
}

function random(c: LibContext): number {
    if (c.seed === undefined) { return c.host.random ? c.host.random() : Math.random(); }
    c.seed = (c.seed * 16807) % 2147483647;
    return (c.seed - 1) / 2147483646;
}

const LANG: Fn[] = [
    // abs
    (a) => {
        const n = numberOf(a[0]);
        if (n.type === TYPE_INTEGER) { return mkInt(Math.abs(n.value)); }
        if (n.type === TYPE_FLOAT) { return mkFloat(Math.abs(n.value)); }
        return mkInvalid();
    },
    // min, max: the chosen operand with its type; on a tie, the first
    (a) => {
        const x = numberOf(a[0]), y = numberOf(a[1]);
        if (x.type === TYPE_INVALID || y.type === TYPE_INVALID) { return mkInvalid(); }
        return (y as { value: number }).value < (x as { value: number }).value ? y : x;
    },
    (a) => {
        const x = numberOf(a[0]), y = numberOf(a[1]);
        if (x.type === TYPE_INVALID || y.type === TYPE_INVALID) { return mkInvalid(); }
        return (y as { value: number }).value > (x as { value: number }).value ? y : x;
    },
    (a) => parseIntOf(a[0]),
    (a, c) => parseFloatOf(a[0], c),
    // isInt, isFloat
    (a) => mkBool(parseIntOf(a[0]).type !== TYPE_INVALID),
    (a, c) => (floats(c) ? mkBool(parseFloatOf(a[0], c).type !== TYPE_INVALID) : mkInvalid()),
    () => mkInt(INT_MAX),
    () => mkInt(INT_MIN),
    (_a, c) => mkBool(floats(c)),
    // exit, abort
    (a, c) => { c.exit = { value: a[0], abort: false }; return mkInvalid(); },
    (a, c) => { c.exit = { value: a[0], abort: true }; return mkInvalid(); },
    // random: 0 to n inclusive
    (a, c) => {
        const n = intPart(a[0]);
        if (n === null || n < 0) { return mkInvalid(); }
        return n === 0 ? mkInt(0) : mkInt(Math.floor(random(c) * (n + 1)));
    },
    // seed
    (a, c) => {
        const n = intPart(a[0]);
        if (n === null) { return mkInvalid(); }
        c.seed = n >= 0 ? (n % 2147483646) + 1 : Math.floor(Math.random() * 2147483646) + 1;
        return mkString('');
    },
    // characterSet: UTF-8
    () => mkInt(106),
];

// ── Float ──────────────────────────────────────────────────────────────────

const FLOAT_FNS: Fn[] = [
    (a) => { const n = toNumber(a[0]); return n === null ? mkInvalid() : mkInt(trunc(n)); },
    (a) => { const n = toNumber(a[0]); return n === null ? mkInvalid() : mkInt(Math.floor(n)); },
    (a) => { const n = toNumber(a[0]); return n === null ? mkInvalid() : mkInt(Math.ceil(n)); },
    (a) => {
        const x = toNumber(a[0]), y = toNumber(a[1]);
        if (x === null || y === null) { return mkInvalid(); }
        if ((x === 0 && y < 0) || (x < 0 && trunc(y) !== y)) { return mkInvalid(); }
        return mkFloat(Math.pow(x, y));
    },
    (a) => { const n = toNumber(a[0]); return n === null ? mkInvalid() : mkInt(Math.round(n)); },
    (a) => { const n = toNumber(a[0]); return n === null || n < 0 ? mkInvalid() : mkFloat(Math.sqrt(n)); },
    () => mkFloat(fround(3.40282347e+38)),
    () => mkFloat(1.17549435e-38),
];
/** WMLScript Libraries: 6.4 Support for Integer-Only Devices: every Float function is invalid. */
const FLOAT: Fn[] = FLOAT_FNS.map((f): Fn => (a, c) => (floats(c) ? f(a, c) : mkInvalid()));

// ── String ─────────────────────────────────────────────────────────────────

function split(s: string, sep: string): string[] { return s.split(sep.charAt(0)); }

function clampIndex(i: number, count: number): number { return i < 0 ? 0 : i >= count ? count - 1 : i; }

/** The element functions' common checks: the index a number, the separator not "". */
function elementArgs(index: Value, sep: Value): { i: number; sep: string } | null {
    const i = intPart(index);
    const s = toStringValue(sep);
    return i === null || s === '' ? null : { i, sep: s };
}

function squeeze(s: string): string {
    let out = '';
    let space = false;
    for (let i = 0; i < s.length; i++) {
        if (isWmlsSpace(s.charCodeAt(i))) { space = true; continue; }
        if (space) { out += ' '; space = false; }
        out += s.charAt(i);
    }
    return space ? out + ' ' : out;
}

function trim(s: string): string {
    let a = 0, b = s.length;
    while (a < b && isWmlsSpace(s.charCodeAt(a))) { a++; }
    while (b > a && isWmlsSpace(s.charCodeAt(b - 1))) { b--; }
    return s.substring(a, b);
}

function padLeft(s: string, width: number, ch = ' '): string {
    while (s.length < width) { s = ch + s; }
    return s;
}

/** %d's integer: a string's leading integer, a float's integer part (Float.int). */
function formatInt(v: Value): number | null {
    if (v.type === TYPE_STRING) {
        const p = parseIntOf(v);
        return p.type === TYPE_INTEGER ? p.value : null;
    }
    return intPart(v);
}

/**
 * WMLScript Libraries: 9.16 format
 *
 * One specifier %[width][.precision]{d,f,s} takes the value; any after it
 * become ""; "%%" is "%". An illegal specifier makes the result invalid.
 */
function format(fmt: string, v: Value, c: LibContext): Value {
    let out = '';
    let used = false;
    let i = 0;
    while (i < fmt.length) {
        const ch = fmt.charAt(i);
        if (ch !== '%') { out += ch; i++; continue; }
        if (fmt.charAt(i + 1) === '%') { out += '%'; i += 2; continue; }
        i++;
        let width = -1, prec = -1;
        const ws = i;
        while (i < fmt.length && fmt.charCodeAt(i) >= 0x30 && fmt.charCodeAt(i) <= 0x39) { i++; }
        if (i > ws) { width = Number(fmt.substring(ws, i)); }
        if (fmt.charAt(i) === '.') {
            i++;
            const ps = i;
            while (i < fmt.length && fmt.charCodeAt(i) >= 0x30 && fmt.charCodeAt(i) <= 0x39) { i++; }
            prec = i > ps ? Number(fmt.substring(ps, i)) : 0;
        }
        const type = fmt.charAt(i++);
        if (type !== 'd' && type !== 'f' && type !== 's') { return mkInvalid(); }
        if (type === 'f' && !floats(c)) { return mkInvalid(); }
        if (used) { continue; }
        used = true;
        let text: string;
        if (type === 'd') {
            const n = formatInt(v);
            if (n === null) { return mkInvalid(); }
            const p = prec < 0 ? 1 : prec;
            let digits = p === 0 && n === 0 ? '' : String(Math.abs(n));
            digits = padLeft(digits, p, '0');
            text = padLeft((n < 0 ? '-' : '') + digits, width);
        } else if (type === 'f') {
            const n = toNumber(v);
            if (n === null) { return mkInvalid(); }
            text = padLeft(n.toFixed(prec < 0 ? 6 : prec), width);
        } else {
            text = toStringValue(v);
            if (prec >= 0) { text = text.substring(0, prec); }
            if (!(prec >= 0 && width > prec)) { text = padLeft(text, width); }
        }
        out += text;
    }
    return mkString(out);
}

const STRING: Fn[] = [
    (a) => mkInt(toStringValue(a[0]).length),
    (a) => mkBool(toStringValue(a[0]).length === 0),
    // charAt
    (a) => {
        const s = toStringValue(a[0]);
        const i = intPart(a[1]);
        if (i === null) { return mkInvalid(); }
        return mkString(i < 0 || i >= s.length ? '' : s.charAt(i));
    },
    // subString
    (a) => {
        const s = toStringValue(a[0]);
        const start = intPart(a[1]), len = intPart(a[2]);
        if (start === null || len === null) { return mkInvalid(); }
        const st = Math.max(0, Math.min(start, s.length));
        return mkString(len <= 0 ? '' : s.substring(st, st + len));
    },
    // find: "" is not a substring to look for
    (a) => {
        const sub = toStringValue(a[1]);
        return sub === '' ? mkInvalid() : mkInt(toStringValue(a[0]).indexOf(sub));
    },
    // replace
    (a) => {
        const old = toStringValue(a[1]);
        return old === '' ? mkInvalid() : mkString(toStringValue(a[0]).split(old).join(toStringValue(a[2])));
    },
    // elements: "" is one element
    (a) => {
        const sep = toStringValue(a[1]);
        return sep === '' ? mkInvalid() : mkInt(split(toStringValue(a[0]), sep).length);
    },
    // elementAt
    (a) => {
        const e = elementArgs(a[1], a[2]);
        if (!e) { return mkInvalid(); }
        const s = toStringValue(a[0]);
        if (s === '') { return mkString(''); }
        const parts = split(s, e.sep);
        return mkString(parts[clampIndex(e.i, parts.length)]);
    },
    // removeAt
    (a) => {
        const e = elementArgs(a[1], a[2]);
        if (!e) { return mkInvalid(); }
        const s = toStringValue(a[0]);
        if (s === '') { return mkString(''); }
        const parts = split(s, e.sep);
        parts.splice(clampIndex(e.i, parts.length), 1);
        return mkString(parts.join(e.sep.charAt(0)));
    },
    // replaceAt(string, element, index, separator)
    (a) => {
        const e = elementArgs(a[2], a[3]);
        if (!e) { return mkInvalid(); }
        const s = toStringValue(a[0]);
        const el = toStringValue(a[1]);
        if (s === '') { return mkString(el); }
        const parts = split(s, e.sep);
        parts[clampIndex(e.i, parts.length)] = el;
        return mkString(parts.join(e.sep.charAt(0)));
    },
    // insertAt(string, element, index, separator): an index past the end appends
    (a) => {
        const e = elementArgs(a[2], a[3]);
        if (!e) { return mkInvalid(); }
        const s = toStringValue(a[0]);
        const el = toStringValue(a[1]);
        if (s === '') { return mkString(el); }
        const parts = split(s, e.sep);
        parts.splice(e.i < 0 ? 0 : e.i > parts.length ? parts.length : e.i, 0, el);
        return mkString(parts.join(e.sep.charAt(0)));
    },
    (a) => mkString(squeeze(toStringValue(a[0]))),
    (a) => mkString(trim(toStringValue(a[0]))),
    // compare: by character code
    (a) => {
        const x = toStringValue(a[0]), y = toStringValue(a[1]);
        return mkInt(x < y ? -1 : x > y ? 1 : 0);
    },
    (a) => mkString(toStringValue(a[0])),
    (a, c) => format(toStringValue(a[0]), a[1], c),
];

// ── URL ────────────────────────────────────────────────────────────────────

/** WMLScript Libraries: 10.1 isValid: no character a URL must escape. */
function isValidUrl(u: string): boolean {
    for (let i = 0; i < u.length; i++) {
        const c = u.charCodeAt(i);
        if (c <= 0x20 || c >= 0x7F || c === 0x3C || c === 0x3E || c === 0x22 || c === 0x7B || c === 0x7D ||
            c === 0x7C || c === 0x5C || c === 0x5E || c === 0x60) {
            return false;
        }
    }
    return true;
}

function part(a: Value[], get: (u: string) => string): Value {
    const s = toStringValue(a[0]);
    return isValidUrl(s) ? mkString(get(s)) : mkInvalid();
}

function host(u: string): { host: string; port: string } {
    const auth = parseUrl(u).authority;
    return auth === undefined ? { host: '', port: '' } : splitAuthority(auth);
}

function pathWithoutParams(path: string): string {
    const segs = path.split('/');
    for (let i = 0; i < segs.length; i++) {
        const k = segs[i].indexOf(';');
        if (k >= 0) { segs[i] = segs[i].substring(0, k); }
    }
    return segs.join('/');
}

function lastParams(path: string): string {
    const last = path.substring(path.lastIndexOf('/') + 1);
    const k = last.indexOf(';');
    return k >= 0 ? last.substring(k + 1) : '';
}

/** WMLScript Libraries: 10.14 loadString: one text type, no spaces, no list. */
function isTextType(ct: string): boolean {
    if (ct.substring(0, 5) !== 'text/' || ct.length === 5) { return false; }
    for (let i = 5; i < ct.length; i++) {
        const c = ct.charCodeAt(i);
        if (c === 0x2C || isWmlsSpace(c)) { return false; }
    }
    return true;
}

function baseOf(c: LibContext): string {
    const b = c.host.base || '';
    const h = b.indexOf('#');
    return h >= 0 ? b.substring(0, h) : b;
}

const URL_FNS: Fn[] = [
    (a) => mkBool(isValidUrl(toStringValue(a[0]))),
    (a) => part(a, (u) => parseUrl(u).scheme || ''),
    (a) => part(a, (u) => host(u).host),
    (a) => part(a, (u) => host(u).port),
    (a) => part(a, (u) => pathWithoutParams(parseUrl(u).path)),
    (a) => part(a, (u) => lastParams(parseUrl(u).path)),
    (a) => part(a, (u) => parseUrl(u).query || ''),
    (a) => part(a, (u) => parseUrl(u).fragment || ''),
    (_a, c) => mkString(baseOf(c)),
    (_a, c) => mkString(smallestRelative(c.host.referer || '', c.host.base || '')),
    (a) => {
        const base = toStringValue(a[0]), ref = toStringValue(a[1]);
        return isValidUrl(base) && isValidUrl(ref) ? mkString(resolveUrl(base, ref)) : mkInvalid();
    },
    (a) => { const r = escapeLatin1(toStringValue(a[0])); return r === null ? mkInvalid() : mkString(r); },
    (a) => { const r = unescapeAscii(toStringValue(a[0])); return r === null ? mkInvalid() : mkString(r); },
    // loadString
    (a, c) => {
        const url = toStringValue(a[0]);
        const ct = toStringValue(a[1]);
        if (!isTextType(ct) || !isValidUrl(url) || !c.host.loadString) { return mkInvalid(); }
        return loadStringResult(c.host.loadString(url, ct));
    },
];

export function loadStringResult(r: string | number | null | undefined | Pending): Value | Pending {
    if (r === PENDING) { return PENDING; }
    if (typeof r === 'number') { return mkInt(r); }
    return typeof r === 'string' ? mkString(r) : mkInvalid();
}

// ── WMLBrowser ─────────────────────────────────────────────────────────────

const WMLBROWSER_FNS: Array<(a: Value[], b: BrowserHost, c: LibContext) => Value> = [
    (a, b) => {
        const name = toStringValue(a[0]);
        if (!isVarName(name)) { return mkInvalid(); }
        const v = b.getVar(name);
        return mkString(v === undefined ? '' : v);
    },
    (a, b) => {
        const name = toStringValue(a[0]);
        if (!isVarName(name)) { return mkInvalid(); }
        b.setVar(name, toStringValue(a[1]));
        return mkBool(true);
    },
    (a, b) => { b.go(toStringValue(a[0])); return mkString(''); },
    (_a, b) => { b.prev(); return mkString(''); },
    (_a, b) => { b.newContext(); return mkString(''); },
    (_a, b, c) => {
        const card = b.currentCard();
        return card ? mkString(relativeToUnit(card, c.host.base || '')) : mkInvalid();
    },
    (_a, b) => { b.refresh(); return mkString(''); },
];
const WMLBROWSER: Fn[] = WMLBROWSER_FNS.map((f): Fn => (a, c) => (c.host.browser ? f(a, c.host.browser, c) : mkInvalid()));

// ── Dialogs ────────────────────────────────────────────────────────────────

/** What a dialog's answer gives the script. */
export function dialogResult(req: DialogRequest, answer: unknown): Value {
    if (req.type === 'confirm') { return mkBool(answer === true || answer === 'true'); }
    if (req.type === 'alert') { return mkString(''); }
    return mkString(answer === null || answer === undefined ? req.defaultInput || '' : String(answer));
}

function dialog(req: DialogRequest, c: LibContext): Value | Pending {
    if (!c.host.dialog) {
        c.print(`[${req.type.toUpperCase()}] ${req.message}`);
        return dialogResult(req, req.type === 'confirm' ? true : null);
    }
    const r = c.host.dialog(req);
    return r === PENDING ? PENDING : dialogResult(req, r);
}

/** The request each Dialogs function makes, for a suspended VM to name. */
export function dialogRequest(index: number, a: Value[]): DialogRequest {
    switch (index) {
    case 0: return { type: 'prompt', message: toStringValue(a[0]), defaultInput: toStringValue(a[1]) };
    case 1: return { type: 'confirm', message: toStringValue(a[0]), ok: toStringValue(a[1]), cancel: toStringValue(a[2]) };
    default: return { type: 'alert', message: toStringValue(a[0]) };
    }
}

const DIALOGS: Fn[] = [0, 1, 2].map((i): Fn => (a, c) => dialog(dialogRequest(i, a), c));

// ── Console (this toolkit's own) ───────────────────────────────────────────

const CONSOLE: Fn[] = [
    (a, c) => { c.print(toStringValue(a[0])); return mkString(''); },
    (a, c) => { c.print(toStringValue(a[0]) + '\n'); return mkString(''); },
];

/** The implementations, by library id and function index (as libtable numbers them). */
export const IMPLEMENTATIONS: Fn[][] = [LANG, FLOAT, STRING, URL_FNS, WMLBROWSER, DIALOGS, CONSOLE];

/** WMLScript Libraries: 6.3 Error Handling: the functions an invalid argument is passed to. */
export function takesInvalid(lib: number, index: number): boolean {
    return lib === 6 || (lib === 0 && (index === 10 || index === 11)) || (lib === 2 && index === 14);
}

export function isPending(v: unknown): v is Pending { return v === PENDING; }
