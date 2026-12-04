/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * The memory report in a page: the deck on screen as a phone would hold
 * it (worked out from its source) and what the browser holds now, both
 * against a device profile the user picks. The WAP Browser's Page info
 * and the preview's Memory drawer draw it; WAP-Browser-Android's Page info
 * takes the rows (memoryReport) and draws them its own way.
 * docs/render-dom.md names the classes.
 */

import { DeckMeasure, measureDeck } from '../core/memory/deck';
import { DEFAULT_PROFILE, PROFILES, profileById } from '../core/memory/profiles';
import { deckRows, grouped, MemoryRow, rowValue, runtimeRows } from '../core/memory/report';
import { clear, el, on } from './dom';
import { Runtime } from './runtime';

export interface MemorySection { title: string; rows: MemoryRow[]; }

/** The last deck measured: a page redraws the report on every change, the deck changes less often. */
let measured: { url: string; source: string; m: DeckMeasure } | null = null;

function deckMeasure(url: string, source: string): DeckMeasure {
    if (!measured || measured.url !== url || measured.source !== source) {
        measured = { url, source, m: measureDeck(source, { url }) };
    }
    return measured.m;
}

/** The report for what a runtime shows, against the profile of `profileId`. */
export function memoryReport(rt: Runtime, profileId: string): MemorySection[] {
    const p = profileById(profileId);
    const ua = rt.ua;
    const out: MemorySection[] = [];
    if (ua.deck && !ua.page && !ua.refused) {
        out.push({ title: 'This deck', rows: deckRows(deckMeasure(ua.deck.url, ua.deck.source), p) });
    }
    out.push({ title: 'The browser now', rows: runtimeRows(ua.memory(), p) });
    return out;
}

/** The short form for a badge: the deck's size as sent, and whether anything is past the profile. */
export function memorySummary(sections: MemorySection[]): { text: string; over: MemoryRow[] } {
    const over: MemoryRow[] = [];
    let size: MemoryRow | undefined;
    for (const s of sections) {
        for (const r of s.rows) {
            if (r.over) { over.push(r); }
            if (!size && r.measure === 'sdu') { size = r; }
        }
    }
    let text = 'Memory';
    if (size && typeof size.value === 'number') {
        text = `WBXML ${grouped(size.value)} B` + (size.limit ? ` · ${Math.round((100 * size.value) / size.limit)}%` : '');
    }
    return { text, over };
}

/**
 * Draw the report into `box`: a profile picker, then each section's rows
 * (label, figure, what it is made of). A row past its limit is marked and
 * says what the device does with it.
 */
export function drawMemory(box: HTMLElement, sections: MemorySection[], profileId: string, onProfile: (id: string) => void): void {
    clear(box);
    const p = profileById(profileId);
    const head = el('div', 'wml-memory-head');
    const pick = el('select', 'wml-memory-profile') as HTMLSelectElement;
    pick.title = 'Device profile';
    for (const q of PROFILES) {
        const o = el('option', '', q.label) as HTMLOptionElement;
        o.value = q.id;
        if (q.id === p.id) { o.selected = true; }
        pick.appendChild(o);
    }
    on(pick, 'change', () => { onProfile(pick.value || DEFAULT_PROFILE); });
    head.appendChild(pick);
    head.appendChild(el('div', 'wml-memory-source', p.source));
    box.appendChild(head);
    for (const s of sections) {
        box.appendChild(el('div', 'wml-memory-title', s.title));
        const table = el('table', 'wml-memory');
        const body = el('tbody');
        for (const r of s.rows) {
            const tr = el('tr', 'wml-memory-row' + (r.over ? ' wml-memory-over' : ''));
            // two columns, the notes under the figure: a phone-wide panel has no room for a third
            tr.appendChild(el('th', '', r.label));
            const value = el('td', 'wml-memory-value');
            const figure = el('span', 'wml-memory-figure', rowValue(r));
            if (r.from) { figure.title = r.from; }
            value.appendChild(figure);
            const notes: string[] = [];
            if (r.detail) { notes.push(r.detail); }
            if (r.over && r.past) { notes.push(`past ${r.from}: ${r.past}`); }
            if (notes.length) { value.appendChild(el('div', 'wml-memory-detail', notes.join(' · '))); }
            tr.appendChild(value);
            body.appendChild(tr);
        }
        table.appendChild(body);
        box.appendChild(table);
    }
}
