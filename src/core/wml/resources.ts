/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * WML 1.3:
 *  - 9.5.1 The Go Element
 *  - 11.9 Images
 *
 * What a deck uses, read with the one XML parser: its images and the
 * WMLScript units its tasks name. A host's Save Page saves them with the
 * deck, its debugger opens the called units ahead, and View Source lists
 * them (VS Code's WAP Browser, WAP-Browser-Android).
 */

import { lowerAscii } from '../util/chars';
import { splitFragment } from '../util/url';
import { descendants } from '../xml/dom';
import { parseXml } from '../xml/parse';

export interface DeckResource {
    /** As written, entities resolved, without its fragment (relative to the deck). */
    url: string;
    /** Where the reference is written in the source (its fragment not included for a unit). */
    start: number;
    end: number;
    /** A unit named with a "#function": the task runs it; without, a link to the file itself. */
    call: boolean;
}

/** The attributes whose URLs a deck runs scripts from (WML 1.3: 9.5.1, 9.6, 11.4). */
const TASK_ATTRS = ['href', 'onenterforward', 'onenterbackward', 'ontimer', 'onpick'];

/**
 * What a deck uses, with where each is written: its images, and the units
 * its tasks name (`call`: with a "#function", which runs it; without, a
 * link to the file itself).
 */
export function deckResources(source: string): DeckResource[] {
    const doc = parseXml(source).doc;
    const out: DeckResource[] = [];
    if (!doc.root) { return out; }
    for (const e of [doc.root].concat(descendants(doc.root))) {
        for (const a of e.attrs) {
            const raw = source.substring(a.valueStart, a.valueEnd);
            if (!raw || raw.indexOf('$') >= 0) { continue; }
            if (e.name === 'img' && a.name === 'src') { out.push({ url: a.value, start: a.valueStart, end: a.valueEnd, call: false }); continue; }
            if (TASK_ATTRS.indexOf(a.name) < 0) { continue; }
            const hash = raw.indexOf('#');
            const ref = hash < 0 ? raw : raw.substring(0, hash);
            const q = ref.indexOf('?');
            const p = lowerAscii(q < 0 ? ref : ref.substring(0, q));
            if (p.length > 5 && (p.substring(p.length - 5) === '.wmls' || p.substring(p.length - 6) === '.wmlsc')) {
                out.push({ url: splitFragment(a.value).base, start: a.valueStart, end: a.valueStart + ref.length, call: hash >= 0 });
            }
        }
    }
    return out;
}
