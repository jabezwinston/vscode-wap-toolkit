/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WML 1.3: 10.3.1 Variable Substitution
 *
 * The one reader of variable references, for the validator, the WBXML
 * encoder and the user agent. It reads a value as XML has given it (WML
 * 1.3: 10.3.2: entities first, so "&#x24;x" is a reference) into text and
 * references, and says what is wrong with each one that breaks the grammar:
 *
 *   var  = "$" varname | "$(" varname [ ":" conv ] ")"
 *   conv = escape | noesc | unesc        (deprecated: any case, or the first letter)
 *
 * "$$" is a literal "$" (10.3.3). A user agent still has to show something
 * for a broken reference: it reads one as its text, and an unknown
 * conversion as the context's (as wap-browser-c does).
 */

import { isVarChar, isVarStart, lowerAscii } from '../util/chars';
import { percentDecode, percentEncode } from '../util/url';

export type Conversion = 'escape' | 'noesc' | 'unesc';

export interface TextSegment {
    kind: 'text';
    text: string;
    start: number;
    end: number;
}

export interface VarSegment {
    kind: 'var';
    name: string;
    /** The conversion written; undefined: the context's (escape in %HREF, else none). */
    conv?: Conversion;
    /** As written: "$x", "$(x)" or "$(x:escape)". */
    source: string;
    start: number;
    end: number;
}

export type Segment = TextSegment | VarSegment;

export type VarProblemKind =
    /** "$" that starts no reference ("$10.00", "$(x", "$(1x)") — WML-S-65 */
    | 'syntax'
    /** a conversion that is no form of escape, noesc or unesc — WML-S-65 */
    | 'conversion'
    /** a deprecated conversion: mixed case or abbreviated (WML 1.3: 10.3.1) */
    | 'deprecated';

export interface VarProblem {
    kind: VarProblemKind;
    start: number;
    end: number;
    message: string;
    /** The form to write instead, when there is one. */
    suggestion?: string;
}

export interface ScanResult {
    segments: Segment[];
    problems: VarProblem[];
}

const FULL: { [word: string]: Conversion } = { escape: 'escape', noesc: 'noesc', unesc: 'unesc' };

/**
 * A conversion's meaning (WML 1.3: 10.3.1): the full word in lower case;
 * deprecated, the full word in any case or its first letter; null for any
 * other. `lenient` (a user agent) also takes any prefix of a word, as
 * wap-browser-c does.
 */
export function readConversion(word: string, lenient = false): { conv: Conversion; deprecated: boolean } | null {
    if (Object.prototype.hasOwnProperty.call(FULL, word)) { return { conv: FULL[word], deprecated: false }; }
    const low = lowerAscii(word);
    for (const full of ['escape', 'noesc', 'unesc']) {
        if (low === full || low === full.charAt(0) || (lenient && low && full.indexOf(low) === 0)) {
            return { conv: full as Conversion, deprecated: true };
        }
    }
    return null;
}

/** Read the references in a value; offsets index the value. */
export function scanVars(s: string, lenient = false): ScanResult {
    const segments: Segment[] = [];
    const problems: VarProblem[] = [];
    let text = '';
    let textStart = 0;
    const flush = (end: number): void => {
        if (text) { segments.push({ kind: 'text', text, start: textStart, end }); }
        text = '';
    };
    let i = 0;
    while (i < s.length) {
        const c = s.charAt(i);
        if (c !== '$') {
            if (!text) { textStart = i; }
            text += c;
            i++;
            continue;
        }
        if (s.charAt(i + 1) === '$') {                          // "$$": a literal "$"
            if (!text) { textStart = i; }
            text += '$';
            i += 2;
            continue;
        }
        const start = i;
        if (isVarStart(s.charCodeAt(i + 1))) {                  // $name
            let j = i + 2;
            while (j < s.length && isVarChar(s.charCodeAt(j))) { j++; }
            flush(start);
            segments.push({ kind: 'var', name: s.substring(i + 1, j), source: s.substring(start, j), start, end: j });
            i = j;
            continue;
        }
        if (s.charAt(i + 1) === '(') {                          // $(name[:conv])
            let j = i + 2;
            const nameStart = j;
            if (isVarStart(s.charCodeAt(j))) {
                j++;
                while (j < s.length && isVarChar(s.charCodeAt(j))) { j++; }
            }
            const name = s.substring(nameStart, j);
            let conv: Conversion | undefined;
            let convProblem: VarProblem | undefined;
            if (name && s.charAt(j) === ':') {
                const cs = j + 1;
                let k = cs;
                while (k < s.length && s.charAt(k) !== ')' && s.charAt(k) !== '$' && k - cs < 16) { k++; }
                const word = s.substring(cs, k);
                if (s.charAt(k) === ')') {
                    const r = readConversion(word, lenient);
                    if (!r) {
                        convProblem = {
                            kind: 'conversion', start: cs, end: k,
                            message: `"${word}" is not a conversion; use escape, noesc or unesc`,
                        };
                    } else {
                        conv = r.conv;
                        if (r.deprecated) {
                            convProblem = {
                                kind: 'deprecated', start: cs, end: k,
                                message: `the conversion "${word}" is deprecated; write "${r.conv}"`,
                                suggestion: `$(${name}:${r.conv})`,
                            };
                        }
                    }
                    j = k;
                }
            }
            if (name && s.charAt(j) === ')') {
                flush(start);
                segments.push({ kind: 'var', name, conv, source: s.substring(start, j + 1), start, end: j + 1 });
                if (convProblem) { problems.push(convProblem); }
                i = j + 1;
                continue;
            }
            problems.push({
                kind: 'syntax', start, end: Math.max(j, start + 2),
                message: !name
                    ? `"${s.substring(start, Math.min(s.length, start + 6))}" is no variable: a name starts with a letter or "_"`
                    : `"$(${name}" is not closed by ")"`,
                suggestion: !name ? '$$' : `$(${name})`,
            });
        } else {
            problems.push({
                kind: 'syntax', start, end: start + 1,
                message: `"$" starts no variable reference here; write a literal dollar sign as "$$"`,
                suggestion: '$$',
            });
        }
        if (!text) { textStart = i; }                            // a broken reference reads as its text
        text += '$';
        i++;
    }
    flush(s.length);
    return { segments, problems };
}

/** Does the value hold a reference, or a "$" meant as one? (A "$$" alone does not.) */
export function hasDollar(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        if (s.charAt(i) === '$') {
            if (s.charAt(i + 1) === '$') { i++; continue; }
            return true;
        }
    }
    return false;
}

/** The names a value reads. */
export function referencedNames(s: string): string[] {
    const out: string[] = [];
    for (const seg of scanVars(s, true).segments) {
        if (seg.kind === 'var' && out.indexOf(seg.name) < 0) { out.push(seg.name); }
    }
    return out;
}

/** "$" written so it reads back as itself: every "$" doubled. */
export function escapeDollars(s: string): string {
    let out = '';
    for (let i = 0; i < s.length; i++) { out += s.charAt(i) === '$' ? '$$' : s.charAt(i); }
    return out;
}

/** A variable's value, undefined when it is unset ("" counts as unset, WML 1.3: 10.3). */
export type VarLookup = (name: string) => string | undefined;

/**
 * WML 1.3:
 *  - 10.3.1 Variable Substitution
 *  - 10.3.3 The Dollar-sign Character
 *
 * s with each reference replaced by its variable's value, converted: by the
 * conversion written, else escape in a %HREF value (`href`) and none
 * elsewhere. An unset variable is the empty string; "$$" is "$", read
 * before any reference; a broken reference stays as its text. A user agent
 * reads conversions leniently ("$(x:esc)"); an unknown one is the default.
 * Escaping is in the deck's charset (WML 1.3: 9.5.1).
 */
export function substitute(s: string, lookup: VarLookup, href: boolean, charset = 'utf-8'): string {
    if (s.indexOf('$') < 0) { return s; }
    let out = '';
    for (const seg of scanVars(s, true).segments) {
        if (seg.kind === 'text') { out += seg.text; continue; }
        const v = lookup(seg.name);
        if (!v) { continue; }
        const conv = seg.conv || (href ? 'escape' : 'noesc');
        out += conv === 'escape' ? percentEncode(v, charset) : conv === 'unesc' ? percentDecode(v, charset) : v;
    }
    return out;
}
