/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WML 1.3: 11.6.3 The Input Element
 *
 * Input masks, the one implementation: the validator reads them for their
 * errors, the user agent for what each position takes.
 *
 *   A a N n X x M m    one character of a class
 *   \c                 the character c itself, part of the value
 *   *f                 any number of class f, once, at the end
 *   nf                 up to n (1-9) of class f, once, at the end
 *
 * "User agents must ignore invalid masks": an invalid one is no mask.
 * The classes are the spec's, by Unicode category: a cased letter by its
 * case mapping, a caseless one (Lo, Lm) as either case ("in caseless
 * languages, format codes distinguishing between upper and lowercase are
 * equivalent"); Nd, punctuation and symbols by table (unicodeClasses.ts,
 * generated). Beyond the BMP only M and m take a character, a restriction
 * the spec allows ("need only be capable of ... the subsets ...
 * appropriate for all languages that they support").
 */

import { codePointAt, unitsOf } from '../util/text';
import { CASELESS, LOWER, PUNCT_SYMBOL, UPPER } from './unicodeClasses';

export type FormatCode = 'A' | 'a' | 'N' | 'n' | 'X' | 'x' | 'M' | 'm';

export type Slot =
    | { kind: 'code'; code: FormatCode }
    | { kind: 'literal'; char: string };

export interface Mask {
    /** Fixed slots, each one character. */
    slots: Slot[];
    /** The trailing *f or nf: up to `max` more of `code` (Infinity for *f). */
    tail?: { code: FormatCode; max: number };
}

export interface MaskError {
    /** Offsets in the mask. */
    start: number;
    end: number;
    message: string;
}

export type MaskResult = { mask: Mask; error?: undefined } | { mask?: undefined; error: MaskError };

const CODES = 'AaNnXxMm';

function isCode(c: string): c is FormatCode { return c.length === 1 && CODES.indexOf(c) >= 0; }

/** Parse a mask; the first error makes it invalid. */
export function parseMask(fmt: string): MaskResult {
    const slots: Slot[] = [];
    let i = 0;
    while (i < fmt.length) {
        const c = fmt.charAt(i);
        if (c === '\\') {
            if (i + 1 >= fmt.length) {
                return { error: { start: i, end: i + 1, message: '"\\" at the end escapes nothing' } };
            }
            const cp = codePointAt(fmt, i + 1);
            const w = unitsOf(cp);
            slots.push({ kind: 'literal', char: fmt.substring(i + 1, i + 1 + w) });
            i += 1 + w;
            continue;
        }
        if (c === '*' || (c >= '0' && c <= '9')) {
            let j = i + 1;
            while (j < fmt.length && fmt.charAt(j) >= '0' && fmt.charAt(j) <= '9') { j++; }
            const count = fmt.substring(i, j);
            const code = fmt.charAt(j);
            if (c !== '*' && (count.length > 1 || c === '0')) {
                return { error: { start: i, end: j, message: `the count "${count}" must be from 1 to 9` } };
            }
            if (c === '*' && j > i + 1) {
                return { error: { start: i, end: j + 1, message: '"*" is followed by a format code, not a count' } };
            }
            if (!isCode(code)) {
                return { error: { start: i, end: Math.min(fmt.length, j + 1),
                    message: code ? `"${count}" must be followed by a format code (A a N n X x M m), not "${code}"`
                        : `"${count}" must be followed by a format code (A a N n X x M m)` } };
            }
            if (j + 1 !== fmt.length) {
                return { error: { start: i, end: j + 1, message: `"${count}${code}" may appear once, at the end of the mask` } };
            }
            return { mask: { slots, tail: { code, max: c === '*' ? Infinity : +c } } };
        }
        if (!isCode(c)) {
            return { error: { start: i, end: i + 1,
                message: `"${c}" is not a format code (A a N n X x M m); write a literal character as "\\${c}"` } };
        }
        slots.push({ kind: 'code', code: c });
        i++;
    }
    if (!slots.length) { return { error: { start: 0, end: 0, message: 'the mask is empty' } }; }
    return { mask: { slots } };
}

/** The mask, or null when there is none or it is invalid (and so ignored). */
export function maskOf(fmt: string | undefined): Mask | null {
    if (!fmt) { return null; }
    const r = parseMask(fmt);
    return r.mask || null;
}

/** The most characters the mask lets the value have (literals counted); Infinity for *f. */
export function maxLength(mask: Mask): number {
    return mask.slots.length + (mask.tail ? mask.tail.max : 0);
}

/**
 * Whether the mask itself requires input; emptyok's implied value is its
 * negation, "true when the format attribute allows empty input (i.e., the
 * format mask is implied or a "*f" format code)": a lone *f. An nf alone
 * ("3N") still requires input.
 */
export function maskRequiresInput(mask: Mask): boolean {
    return !(mask.slots.length === 0 && mask.tail !== undefined && mask.tail.max === Infinity);
}

/**
 * WML 1.3: 11.6.3 The Input Element
 *
 * Whether the field may be left empty: emptyok when
 * given, else what the mask implies ("*M", none, or an invalid one: yes).
 */
export function emptyOk(emptyok: string | undefined, fmt: string | undefined): boolean {
    if (emptyok === 'true') { return true; }
    if (emptyok === 'false') { return false; }
    const mask = maskOf(fmt);
    return !mask || !maskRequiresInput(mask);
}

// ── Character classes ─────────────────────────────────────────────────────

/** First code points of the ten-digit Nd runs of the BMP (Unicode 15). */
const ND_STARTS = [
    0x0030, 0x0660, 0x06F0, 0x07C0, 0x0966, 0x09E6, 0x0A66, 0x0AE6, 0x0B66, 0x0BE6, 0x0C66, 0x0CE6,
    0x0D66, 0x0DE6, 0x0E50, 0x0ED0, 0x0F20, 0x1040, 0x1090, 0x17E0, 0x1810, 0x1946, 0x19D0, 0x1A80,
    0x1A90, 0x1B50, 0x1BB0, 0x1C40, 0x1C50, 0xA620, 0xA8D0, 0xA900, 0xA9D0, 0xA9F0, 0xAA50, 0xABF0, 0xFF10,
];

export function isNumeric(cp: number): boolean {
    for (const s of ND_STARTS) { if (cp >= s && cp < s + 10) { return true; } }
    return false;
}

/** Decode a run table of unicodeClasses.ts into [start, end] pairs. */
function runs(table: string): number[] {
    const out: number[] = [];
    let at = 0;
    for (const run of table.split(';')) {
        const comma = run.indexOf(',');
        const start = at + parseInt(run.substring(0, comma), 36);
        const end = start + parseInt(run.substring(comma + 1), 36) - 1;
        out.push(start, end);
        at = end + 1;
    }
    return out;
}

function inRuns(table: number[], cp: number): boolean {
    let lo = 0;
    let hi = table.length / 2 - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (cp < table[2 * mid]) { hi = mid - 1; } else if (cp > table[2 * mid + 1]) { lo = mid + 1; } else { return true; }
    }
    return false;
}

let punctSymbol: number[] | null = null;
let caseless: number[] | null = null;
let upper: number[] | null = null;
let lower: number[] | null = null;

/** Punctuation (Pc Pd Ps Pe Po) or a symbol (Sm Sc Sk So): WML 1.3: 11.6.3. */
export function isPunctOrSymbol(cp: number): boolean {
    if (!punctSymbol) { punctSymbol = runs(PUNCT_SYMBOL); }
    return inRuns(punctSymbol, cp);
}

/**
 * 'upper' (Lu, or Lm: "uppercase letter refers to Lu and Lm"), 'lower' (Ll),
 * 'caseless' (Lo and Lm: either case will do), or null (not a letter). A
 * cased letter is known by its case mapping, which matches Lu and Ll in the
 * BMP but for the Roman numerals (Nl) and U+0345 (Mn), or by table when it
 * has none; a titlecase letter (Lt) is in neither class.
 */
export function letterCase(ch: string): 'upper' | 'lower' | 'caseless' | null {
    const cp = codePointAt(ch, 0);
    const up = ch.toUpperCase();
    const low = ch.toLowerCase();
    if (up !== low) {
        if (cp === 0x345 || (cp >= 0x2160 && cp <= 0x217F)) { return null; }
        return ch === up ? 'upper' : ch === low ? 'lower' : null;
    }
    if (cp < 0x80) { return null; }
    if (!caseless) { caseless = runs(CASELESS); upper = runs(UPPER); lower = runs(LOWER); }
    if (inRuns(caseless, cp)) { return 'caseless'; }
    return inRuns(upper as number[], cp) ? 'upper' : inRuns(lower as number[], cp) ? 'lower' : null;
}

/** Does one character (a code point, as a string) fit the code? */
export function fitsCode(code: FormatCode, ch: string): boolean {
    const cp = codePointAt(ch, 0);
    if (code === 'M' || code === 'm') { return true; }
    const ps = isPunctOrSymbol(cp);
    const num = isNumeric(cp);
    const lc = letterCase(ch);
    switch (code) {
    case 'A': return ps || lc === 'upper' || lc === 'caseless';
    case 'a': return ps || lc === 'lower' || lc === 'caseless';
    case 'N': return num;
    case 'n': return num || ps;
    case 'X': return ps || num || lc === 'upper' || lc === 'caseless';
    default: return ps || num || lc === 'lower' || lc === 'caseless';      // 'x'
    }
}

/** The characters of s, as code points (each a string). */
function chars(s: string): string[] {
    const out: string[] = [];
    for (let i = 0; i < s.length;) {
        const w = unitsOf(codePointAt(s, i));
        out.push(s.substring(i, i + w));
        i += w;
    }
    return out;
}

/**
 * Does the whole value fit the mask (WML 1.3: 11.6.3)? "" fits only a mask
 * that requires nothing; whether a field may be left empty is emptyOk's.
 */
export function maskAccepts(mask: Mask, value: string): boolean {
    if (!value) { return !maskRequiresInput(mask); }
    const cs = chars(value);
    if (cs.length < mask.slots.length) { return false; }
    for (let k = 0; k < mask.slots.length; k++) {
        const s = mask.slots[k];
        if (s.kind === 'literal' ? cs[k] !== s.char : !fitsCode(s.code, cs[k])) { return false; }
    }
    const rest = cs.length - mask.slots.length;
    if (!mask.tail) { return rest === 0; }
    if (rest > mask.tail.max) { return false; }
    for (let k = mask.slots.length; k < cs.length; k++) { if (!fitsCode(mask.tail.code, cs[k])) { return false; } }
    return true;
}

/** What position k of the value takes: a slot, the tail's code, or null (past the end). */
export function slotAt(mask: Mask, k: number): Slot | null {
    if (k < mask.slots.length) { return mask.slots[k]; }
    if (mask.tail && k - mask.slots.length < mask.tail.max) { return { kind: 'code', code: mask.tail.code }; }
    return null;
}

const DESCRIBE: { [c: string]: string } = {
    A: 'an upper-case letter, punctuation or symbol', a: 'a lower-case letter, punctuation or symbol',
    N: 'a digit', n: 'a digit, punctuation or symbol',
    X: 'an upper-case letter, digit, punctuation or symbol', x: 'a lower-case letter, digit, punctuation or symbol',
    M: 'any character', m: 'any character',
};

/** What a code takes, in words ("a digit"). */
export function describeCode(code: FormatCode): string { return DESCRIBE[code]; }

/** A short hint for the user: "4 digits", "letters", "3 digits, '-', 4 digits". */
export function describeMask(mask: Mask): string {
    const parts: string[] = [];
    let run: FormatCode | null = null;
    let n = 0;
    const plural: { [c: string]: [string, string] } = {
        A: ['capital', 'capitals'], a: ['letter', 'letters'], N: ['digit', 'digits'], n: ['digit or sign', 'digits or signs'],
        X: ['capital or digit', 'capitals or digits'], x: ['letter or digit', 'letters or digits'],
        M: ['character', 'characters'], m: ['character', 'characters'],
    };
    const flush = (): void => {
        if (run) { parts.push(`${n} ${plural[run][n === 1 ? 0 : 1]}`); }
        run = null;
        n = 0;
    };
    for (const s of mask.slots) {
        if (s.kind === 'literal') { flush(); parts.push(`"${s.char}"`); continue; }
        if (run !== s.code) { flush(); run = s.code; }
        n++;
    }
    flush();
    if (mask.tail) {
        const p = plural[mask.tail.code][1];
        parts.push(mask.tail.max === Infinity ? (parts.length ? `then any ${p}` : `any ${p}`) : `up to ${mask.tail.max} ${p}`);
    }
    return parts.join(', ');
}
