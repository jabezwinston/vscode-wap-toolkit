/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WBXML 1.3 global tokens and the WML token tables (WML 1.3: 14.3). Every
 * number here is checked against the spec's tables by test/core/wbxml.test.js.
 */

// WBXML 1.3: 7.1 Global Tokens
export const SWITCH_PAGE = 0x00;
export const END = 0x01;
export const ENTITY = 0x02;
export const STR_I = 0x03;
export const LITERAL = 0x04;
export const EXT_I_0 = 0x40;
export const EXT_I_1 = 0x41;
export const EXT_I_2 = 0x42;
export const PI = 0x43;
export const LITERAL_C = 0x44;
export const EXT_T_0 = 0x80;
export const EXT_T_1 = 0x81;
export const EXT_T_2 = 0x82;
export const STR_T = 0x83;
export const LITERAL_A = 0x84;
export const EXT_0 = 0xC0;
export const EXT_1 = 0xC1;
export const EXT_2 = 0xC2;
export const OPAQUE = 0xC3;
export const LITERAL_AC = 0xC4;

// WBXML 1.3: 5.8.2 Tag Code Space
export const TAG_ATTRS = 0x80;
export const TAG_CONTENT = 0x40;
export const TAG_MASK = 0x3F;

/** WBXML 1.3: 5.4 Version Number: 0x03 is WBXML 1.3. */
export const WBXML_1_3 = 0x03;

/** Public identifier 1, "unknown or missing" (WBXML 1.3: 5.5 Document Public Identifier). */
export const PUBLIC_ID_UNKNOWN = 0x01;

/** The conversion of each variable token, EXT_x_0, _1, _2 (WML 1.3: 14.1.1 Global Extension Tokens). */
export const CONVERSIONS: ('escape' | 'unesc' | 'noesc')[] = ['escape', 'unesc', 'noesc'];

/** WML 1.3: 14.3.2 Tag Tokens (code page 0) */
export const TAGS: { readonly [name: string]: number } = {
    pre: 0x1B, a: 0x1C, td: 0x1D, tr: 0x1E, table: 0x1F, p: 0x20, postfield: 0x21, anchor: 0x22,
    access: 0x23, b: 0x24, big: 0x25, br: 0x26, card: 0x27, do: 0x28, em: 0x29, fieldset: 0x2A,
    go: 0x2B, head: 0x2C, i: 0x2D, img: 0x2E, input: 0x2F, meta: 0x30, noop: 0x31, prev: 0x32,
    onevent: 0x33, optgroup: 0x34, option: 0x35, refresh: 0x36, select: 0x37, small: 0x38,
    strong: 0x39, template: 0x3B, timer: 0x3C, u: 0x3D, setvar: 0x3E, wml: 0x3F,
};

/** WML 1.3: 14.3.3 Attribute Start Tokens: [name, value prefix] of each token. */
export const ATTR_STARTS: { readonly [token: number]: [string, string] } = {
    0x05: ['accept-charset', ''], 0x06: ['align', 'bottom'], 0x07: ['align', 'center'],
    0x08: ['align', 'left'], 0x09: ['align', 'middle'], 0x0A: ['align', 'right'], 0x0B: ['align', 'top'],
    0x0C: ['alt', ''], 0x0D: ['content', ''], 0x0F: ['domain', ''], 0x10: ['emptyok', 'false'],
    0x11: ['emptyok', 'true'], 0x12: ['format', ''], 0x13: ['height', ''], 0x14: ['hspace', ''],
    0x15: ['ivalue', ''], 0x16: ['iname', ''], 0x18: ['label', ''], 0x19: ['localsrc', ''],
    0x1A: ['maxlength', ''], 0x1B: ['method', 'get'], 0x1C: ['method', 'post'], 0x1D: ['mode', 'nowrap'],
    0x1E: ['mode', 'wrap'], 0x1F: ['multiple', 'false'], 0x20: ['multiple', 'true'], 0x21: ['name', ''],
    0x22: ['newcontext', 'false'], 0x23: ['newcontext', 'true'], 0x24: ['onpick', ''],
    0x25: ['onenterbackward', ''], 0x26: ['onenterforward', ''], 0x27: ['ontimer', ''],
    0x28: ['optional', 'false'], 0x29: ['optional', 'true'], 0x2A: ['path', ''], 0x2E: ['scheme', ''],
    0x2F: ['sendreferer', 'false'], 0x30: ['sendreferer', 'true'], 0x31: ['size', ''], 0x32: ['src', ''],
    0x33: ['ordered', 'true'], 0x34: ['ordered', 'false'], 0x35: ['tabindex', ''], 0x36: ['title', ''],
    0x37: ['type', ''], 0x38: ['type', 'accept'], 0x39: ['type', 'delete'], 0x3A: ['type', 'help'],
    0x3B: ['type', 'password'], 0x3C: ['type', 'onpick'], 0x3D: ['type', 'onenterbackward'],
    0x3E: ['type', 'onenterforward'], 0x3F: ['type', 'ontimer'], 0x45: ['type', 'options'],
    0x46: ['type', 'prev'], 0x47: ['type', 'reset'], 0x48: ['type', 'text'], 0x49: ['type', 'vnd.'],
    0x4A: ['href', ''], 0x4B: ['href', 'http://'], 0x4C: ['href', 'https://'], 0x4D: ['value', ''],
    0x4E: ['vspace', ''], 0x4F: ['width', ''], 0x50: ['xml:lang', ''], 0x52: ['align', ''],
    0x53: ['columns', ''], 0x54: ['class', ''], 0x55: ['id', ''], 0x56: ['forua', 'false'],
    0x57: ['forua', 'true'], 0x58: ['src', 'http://'], 0x59: ['src', 'https://'], 0x5A: ['http-equiv', ''],
    0x5B: ['http-equiv', 'Content-Type'], 0x5C: ['content', 'application/vnd.wap.wmlc;charset='],
    0x5D: ['http-equiv', 'Expires'], 0x5E: ['accesskey', ''], 0x5F: ['enctype', ''],
    0x60: ['enctype', 'application/x-www-form-urlencoded'], 0x61: ['enctype', 'multipart/form-data'],
    0x62: ['xml:space', 'preserve'], 0x63: ['xml:space', 'default'], 0x64: ['cache-control', 'no-cache'],
};

/** WML 1.3: 14.3.4 Attribute Value Tokens */
export const ATTR_VALUES: { readonly [token: number]: string } = {
    0x85: '.com/', 0x86: '.edu/', 0x87: '.net/', 0x88: '.org/', 0x89: 'accept', 0x8A: 'bottom',
    0x8B: 'clear', 0x8C: 'delete', 0x8D: 'help', 0x8E: 'http://', 0x8F: 'http://www.', 0x90: 'https://',
    0x91: 'https://www.', 0x93: 'middle', 0x94: 'nowrap', 0x95: 'onpick', 0x96: 'onenterbackward',
    0x97: 'onenterforward', 0x98: 'ontimer', 0x99: 'options', 0x9A: 'password', 0x9B: 'reset',
    0x9D: 'text', 0x9E: 'top', 0x9F: 'unknown', 0xA0: 'wrap', 0xA1: 'www.',
};

/** Tag name of a code-page-0 token, or undefined. */
export const TAG_NAMES: { readonly [token: number]: string } = (function (): { [token: number]: string } {
    const out: { [token: number]: string } = {};
    for (const name of Object.keys(TAGS)) { out[TAGS[name]] = name; }
    return out;
}());

/** Attribute start tokens by name: [token, prefix], longest prefix first. */
export const ATTR_STARTS_BY_NAME: { readonly [name: string]: [number, string][] } = (function (): { [name: string]: [number, string][] } {
    const out: { [name: string]: [number, string][] } = {};
    for (const t of Object.keys(ATTR_STARTS)) {
        const [name, prefix] = ATTR_STARTS[+t];
        (out[name] = out[name] || []).push([+t, prefix]);
    }
    for (const name of Object.keys(out)) { out[name].sort((a, b) => b[1].length - a[1].length); }
    return out;
}());

/** Attribute value tokens, longest string first. */
export const ATTR_VALUES_BY_LENGTH: [number, string][] = Object.keys(ATTR_VALUES)
    .map((t): [number, string] => [+t, ATTR_VALUES[+t]])
    .sort((a, b) => b[1].length - a[1].length);
