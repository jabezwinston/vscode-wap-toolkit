/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * Page memory in VS Code: the device profile setting (wap.deviceProfile)
 * that the Problems panel, the compile commands, hovers, the preview's
 * Memory drawer and the WAP Browser's Page info all measure against.
 */

import * as vscode from 'vscode';
import { DeckMeasure } from '../core/memory/deck';
import { DEFAULT_PROFILE, DeviceProfile, MEASURES, profileById, PROFILES } from '../core/memory/profiles';
import { grouped, MemoryRow, rowValue } from '../core/memory/report';
import '../core/memory/codes';

export function deviceProfile(): DeviceProfile {
    return profileById(vscode.workspace.getConfiguration('wap').get<string>('deviceProfile', DEFAULT_PROFILE));
}

/** Set wap.deviceProfile (a page's profile picker), for every window. */
export function setDeviceProfile(id: string): void {
    if (!PROFILES.some((p) => p.id === id) || id === deviceProfile().id) { return; }
    void vscode.workspace.getConfiguration('wap').update('deviceProfile', id, vscode.ConfigurationTarget.Global);
}

/** Call `fn` whenever wap.deviceProfile changes. */
export function onDeviceProfile(fn: (p: DeviceProfile) => void): vscode.Disposable {
    return vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('wap.deviceProfile')) { fn(deviceProfile()); }
    });
}

/** Rows as a Markdown table, for a hover. */
export function rowsMarkdown(rows: MemoryRow[]): string {
    const cell = (s: string): string => s.split('|').join('\\|');
    const lines = ['| | |', '|:--|:--|'];
    for (const r of rows) {
        let v = rowValue(r);
        if (r.over) { v = `**${v}** ⚠ ${cell(r.past || '')}`; }
        lines.push(`| ${cell(r.label)} | ${cell(v)}${r.detail && !r.over ? ' · ' + cell(r.detail) : ''} |`);
    }
    return lines.join('\n');
}

/** A card's figures for a hover on its start tag. */
export function cardRows(m: DeckMeasure, start: number, p: DeviceProfile): MemoryRow[] {
    const c = m.cards.filter((x) => x.start === start)[0];
    if (!c) { return []; }
    const rows: MemoryRow[] = [];
    const lim = (measure: 'focus' | 'dos' | 'options', label: string, value: number): void => {
        const l = p.limits[measure];
        const over = !!l && value > l.value;
        rows.push({ label, value, unit: 'count', measure, over, limit: l && l.value, from: l && l.from, past: over ? MEASURES[measure].past : undefined });
    };
    if (c.wbxml !== undefined) {
        const total = m.wbxml ? m.wbxml.body : 0;
        rows.push({ label: 'WBXML', value: c.wbxml, unit: 'bytes', over: false,
            detail: total ? `${Math.round((100 * c.wbxml) / total)}% of the deck's body (${grouped(total)} bytes)` : undefined });
    }
    lim('focus', 'Links and fields', c.focus);
    lim('dos', 'Do elements (with the template\'s)', c.dos);
    if (c.options) { lim('options', 'Most options in a select', c.options); }
    return rows;
}
