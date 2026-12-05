#!/usr/bin/env node
/*
 *  Copyright (C) 2026 Jabez Winston
 *
 *  SPDX-License-Identifier: Apache-2.0
 *
 *  Keeps README.md's Commands and Settings tables, between the
 *  <!-- commands --> and <!-- settings --> markers, in step with package.json
 *  (the contributed commands, their keybindings, and the configuration). The
 *  README chooses which rows to list, and may leave a table out; each listed
 *  row is rewritten from package.json, and a row for a command or setting the
 *  extension does not have is an error.
 *
 *      node build/readme-doc.mjs           write them
 *      node build/readme-doc.mjs --check   exit 1 if they are out of date
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const README = path.join(ROOT, 'README.md');

const cell = (s) => String(s).split('|').join('\\|').split('\n').join(' ');

function commands(pkg) {
    const keys = {};
    for (const k of pkg.contributes.keybindings || []) { keys[k.command] = (keys[k.command] ? keys[k.command] + ', ' : '') + '`' + k.key + '`'; }
    const lines = ['| Command | Keys |', '|---|---|'];
    const seen = {};
    for (const c of pkg.contributes.commands) {
        if (seen[c.command]) { continue; }
        seen[c.command] = true;
        lines.push(`| ${cell((c.category ? c.category + ': ' : '') + c.title)} | ${keys[c.command] || ''} |`);
    }
    return lines;
}

function settings(pkg) {
    const lines = ['| Setting | Default | What it does |', '|---|---|---|'];
    const props = pkg.contributes.configuration.properties;
    for (const name of Object.keys(props)) {
        const p = props[name];
        const def = p.default === undefined ? '' : '`' + JSON.stringify(p.default) + '`';
        let what = p.markdownDescription || p.description || '';
        if (p.enum) { what += ' One of ' + p.enum.map((e) => '`' + e + '`').join(', ') + '.'; }
        lines.push(`| \`${name}\` | ${def} | ${cell(what)} |`);
    }
    return lines;
}

// Each table lists what the README's author chose; the rows it has are rewritten
// from package.json, and a row for something package.json lacks is an error.
function between(text, marker, rows) {
    const open = `<!-- ${marker} -->`, close = `<!-- /${marker} -->`;
    const a = text.indexOf(open), b = text.indexOf(close);
    if (a < 0 && b < 0) { return text; }   // the README leaves this table out
    if (a < 0 || b < a) { throw new Error(`README.md has no ${open} … ${close}`); }
    const byKey = {};
    for (const row of rows.slice(2)) { byKey[rowKey(row)] = row; }
    let header = true;
    const body = text.substring(a + open.length, b).split('\n').map((line) => {
        const t = line.trim();
        if (!t.startsWith('|')) { return line; }
        if (header || t.startsWith('|---')) { header = false; return line; }
        const row = byKey[rowKey(t)];
        if (row === undefined) { throw new Error(`README.md's ${marker} table lists ${rowKey(t)}, which package.json does not have`); }
        return row;
    });
    return text.substring(0, a + open.length) + body.join('\n') + text.substring(b);
}

// a row's first cell, which names the command or setting
function rowKey(row) {
    return row.split(' | ')[0].substring(1).trim();
}

export function render() {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    let text = fs.readFileSync(README, 'utf8');
    text = between(text, 'commands', commands(pkg));
    text = between(text, 'settings', settings(pkg));
    return text;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    const text = render();
    if (process.argv.includes('--check')) {
        if (fs.readFileSync(README, 'utf8') !== text) { console.error('README.md\'s tables are out of date: node build/readme-doc.mjs'); process.exit(1); }
    } else {
        fs.writeFileSync(README, text);
        console.log('  README.md: commands and settings');
    }
}
