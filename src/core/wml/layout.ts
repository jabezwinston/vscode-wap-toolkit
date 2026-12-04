/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 29-May-2026
 *
 * WML laid out as text: the WBXML decoder's output and the editor's
 * formatter, with what the WML DTD says about each element (which are
 * mixed, which break lines), and U+00A0 and U+00AD written as &nbsp; and
 * &shy; (WML 1.3: 6.2) so they stay visible.
 */

import { DEFAULT_LAYOUT, layoutDocument, layoutElement, LayoutOptions } from '../xml/format';
import { XmlDocument, XmlElement } from '../xml/dom';
import { parseXml } from '../xml/parse';
import { Diagnostic } from '../util/diag';
import { isMixed } from './dtd';

const BLOCKS = ['p', 'fieldset', 'option', 'td'];

export function wmlLayout(overrides: Partial<LayoutOptions> = {}): LayoutOptions {
    return {
        indent: overrides.indent !== undefined ? overrides.indent : DEFAULT_LAYOUT.indent,
        newline: overrides.newline || '\n',
        width: overrides.width !== undefined ? overrides.width : 0,
        isMixed,
        isBlock: (name) => BLOCKS.indexOf(name) >= 0,
        breaksAfter: (name) => name === 'br',
        entityFor: (cp) => (cp === 0xA0 ? 'nbsp' : cp === 0xAD ? 'shy' : undefined),
    };
}

export function layoutDeck(doc: XmlDocument, overrides: Partial<LayoutOptions> = {}): string {
    return layoutDocument(doc, wmlLayout(overrides));
}

export function layoutWmlElement(el: XmlElement, depth: number, overrides: Partial<LayoutOptions> = {}): string {
    return layoutElement(el, depth, wmlLayout(overrides));
}

export interface FormatResult {
    /** The formatted text; undefined when the source is not well-formed (nothing is changed then). */
    text?: string;
    diagnostics: Diagnostic[];
}

/** Format WML source; a deck that is not well-formed is left as it is. */
export function formatDeck(source: string, overrides: Partial<LayoutOptions> = {}): FormatResult {
    const r = parseXml(source);
    if (r.diagnostics.some((d) => d.severity === 'error')) { return { diagnostics: r.diagnostics }; }
    return { text: layoutDeck(r.doc, overrides), diagnostics: r.diagnostics };
}
