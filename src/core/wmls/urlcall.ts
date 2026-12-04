/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 20-Mar-2026
 *
 * WMLScript:
 *  - 8.3.3 URL Call Syntax
 *  - 8.3.4 URL Calls and Parameter Passing
 *  - 8.3.5 Character Escaping
 *
 * A script called from a URL: "unit.wmls#name(arg, ...)". The fragment
 * names an extern function and gives its arguments as literals: a quoted
 * one is a String, an unquoted one is read by the literal grammar (a
 * decimal integer or float; true, false or invalid), and
 * anything else is taken as a String (lenient: the call would fail). Each
 * argument is unescaped once its extent is known, so "%27" and "%2C" stay
 * inside it. A quote ends a string only before a "," or the end, so
 * 'Co's' keeps its apostrophe.
 */

import { isDigit, isXmlSpace } from '../util/chars';
import { percentDecode } from '../util/url';
import { trimXmlSpace } from '../util/text';
import { mkBool, mkFloat, mkInt, mkInvalid, mkString, Value } from './values';

export interface UrlCall {
    /** The unit's URL, without the fragment. */
    unit: string;
    fn: string;
    args: Value[];
}

/** The fragment of a URL, unescaped where an escaped "#" stands for it ("s.wmls%23f()"). */
function splitCall(url: string): { unit: string; call: string } | null {
    const hash = url.indexOf('#');
    if (hash >= 0) { return { unit: url.substring(0, hash), call: url.substring(hash + 1) }; }
    const esc = url.indexOf('%23');
    if (esc >= 0) { return { unit: url.substring(0, esc), call: url.substring(esc + 3) }; }
    return null;
}

/** Read a URL call; null when the URL has no fragment (the unit is then a download). */
export function parseUrlCall(url: string): UrlCall | null {
    const parts = splitCall(url);
    if (!parts) { return null; }
    const call = parts.call;
    const paren = call.indexOf('(');
    if (paren < 0) { return { unit: parts.unit, fn: trimXmlSpace(percentDecode(call)), args: [] }; }
    const close = call.lastIndexOf(')');
    const inner = call.substring(paren + 1, close > paren ? close : call.length);
    return { unit: parts.unit, fn: trimXmlSpace(percentDecode(call.substring(0, paren))), args: splitArgs(inner).map(argValue) };
}

interface RawArg { text: string; quoted: boolean; }

/** The arguments between the parentheses, split at the commas outside strings. */
export function splitArgs(s: string): RawArg[] {
    const out: RawArg[] = [];
    if (!trimXmlSpace(s)) { return out; }
    const segments: string[] = [];
    let cur = '';
    let quote = '';
    for (let i = 0; i < s.length; i++) {
        const ch = s.charAt(i);
        if (quote) {
            cur += ch;
            if (ch === quote) {
                let j = i + 1;
                while (j < s.length && isXmlSpace(s.charCodeAt(j))) { j++; }
                if (j >= s.length || s.charAt(j) === ',') { quote = ''; }
            }
        } else if (ch === '\'' || ch === '"') {
            quote = ch;
            cur += ch;
        } else if (ch === ',') {
            segments.push(cur);
            cur = '';
        } else {
            cur += ch;
        }
    }
    segments.push(cur);
    for (const seg of segments) {
        const t = trimXmlSpace(seg);
        const q = t.charAt(0);
        if (t.length >= 2 && (q === '\'' || q === '"') && t.charAt(t.length - 1) === q) {
            out.push({ text: percentDecode(t.substring(1, t.length - 1)), quoted: true });
        } else {
            out.push({ text: percentDecode(t), quoted: false });
        }
    }
    return out;
}

/**
 * WMLScript: 8.3.3 URL Call Syntax: a NumericLiteral, decimal only (no
 * hexadecimal or octal there: "010" is ten), with a sign; or null. An
 * integer past 32 bits is taken as a float.
 */
export function numberLiteral(s: string): Value | null {
    let k = s.charAt(0) === '+' || s.charAt(0) === '-' ? 1 : 0;
    const start = k;
    while (k < s.length && isDigit(s.charCodeAt(k))) { k++; }
    const intDigits = k - start;
    let float = false;
    if (s.charAt(k) === '.') {
        float = true;
        k++;
        const f = k;
        while (k < s.length && isDigit(s.charCodeAt(k))) { k++; }
        if (!intDigits && k === f) { return null; }
    } else if (!intDigits) {
        return null;
    }
    if (s.charAt(k) === 'e' || s.charAt(k) === 'E') {
        float = true;
        k++;
        if (s.charAt(k) === '+' || s.charAt(k) === '-') { k++; }
        const e = k;
        while (k < s.length && isDigit(s.charCodeAt(k))) { k++; }
        if (k === e) { return null; }
    }
    if (k !== s.length) { return null; }
    const n = Number(s);
    if (!float && n >= -2147483648 && n <= 2147483647) { return mkInt(n); }
    return isFinite(n) ? mkFloat(n) : null;
}

function argValue(a: RawArg): Value {
    if (a.quoted) { return mkString(a.text); }
    if (a.text === 'true') { return mkBool(true); }
    if (a.text === 'false') { return mkBool(false); }
    if (a.text === 'invalid') { return mkInvalid(); }
    return numberLiteral(a.text) || mkString(a.text);
}
