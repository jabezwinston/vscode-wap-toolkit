#!/usr/bin/env node
/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * The sources' layout, where wap-browser-c's C style (its uncrustify.cfg,
 * docs/development.md there: "Code style") is not already theirs:
 *
 *   - "case" and "default" level with their "switch".
 *   - Every file begins with the header: Copyright, SPDX, then
 *     "Date : DD-Mon-YYYY", the day its code was first written.
 *
 * Braces stay as they are written. Only a switch's indent changes; text
 * inside template literals is never touched.
 *
 *     node build/format.mjs            rewrite src/ in place
 *     node build/format.mjs --check    list what would change (exit 1)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function sourceFiles(dir)
{
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true }))
    {
        const p = path.join(dir, e.name);
        if (e.isDirectory())
            out.push(...sourceFiles(p));
        else if (e.name.endsWith('.ts') || e.name.endsWith('.js') || e.name.endsWith('.css') || e.name.endsWith('.html'))
            out.push(p);
    }
    return out.sort();
}

function parse(file, text)
{
    const kind = file.endsWith('.js') ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function indentAt(text, lineStart)
{
    let i = lineStart;
    while (text.charAt(i) === ' ')
        i++;
    return i - lineStart;
}

/** Apply [start, end, replacement] edits (not overlapping) to text. */
function applyEdits(text, edits)
{
    edits.sort((a, b) => b[0] - a[0]);
    for (const [start, end, s] of edits)
        text = text.substring(0, start) + s + text.substring(end);
    return text;
}

function walk(node, visit)
{
    visit(node);
    ts.forEachChild(node, (child) => walk(child, visit));
}

/** Lines inside a template literal, past its first: their text is the string's. */
function templateLines(sf)
{
    const lines = new Set();
    walk(sf, (n) =>
    {
        if (n.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral || n.kind === ts.SyntaxKind.TemplateExpression)
        {
            const a = sf.getLineAndCharacterOfPosition(n.getStart()).line;
            const b = sf.getLineAndCharacterOfPosition(n.end).line;
            for (let l = a + 1; l <= b; l++)
                lines.add(l);
        }
    });
    return lines;
}

/** "case" level with "switch": the clauses' lines moved left by their extra indent. */
function switchCases(file, text)
{
    const sf = parse(file, text);
    const starts = sf.getLineStarts();
    const line = (pos) => sf.getLineAndCharacterOfPosition(pos).line;
    const inTemplate = templateLines(sf);
    const shift = new Map();
    walk(sf, (n) =>
    {
        if (n.kind !== ts.SyntaxKind.SwitchStatement || !n.caseBlock.clauses.length)
            return;
        const first = line(n.caseBlock.clauses[0].getStart());
        const close = line(n.caseBlock.end - 1);
        if (first === line(n.getStart()) || close === first)
            return;
        const extra = indentAt(text, starts[first]) - indentAt(text, starts[line(n.getStart())]);
        if (extra <= 0)
            return;
        for (let l = first; l < close; l++)
        {
            if (!inTemplate.has(l))
                shift.set(l, (shift.get(l) || 0) + extra);
        }
    });
    const edits = [];
    for (const [l, by] of shift)
    {
        const s = starts[l];
        const n = Math.min(by, indentAt(text, s));
        const eol = text.indexOf('\n', s);
        if (n > 0 && (eol < 0 ? text.length : eol) > s + indentAt(text, s))
            edits.push([s, s + n, '']);
    }
    return applyEdits(text, edits);
}

/** What is wrong with a file's header: Copyright, SPDX, a Date as DD-Mon-YYYY. */
export function headerProblem(file, text)
{
    const html = file.endsWith('.html');
    const open = html ? '<!--' : '/*';
    const close = html ? '-->' : '*/';
    if (!text.startsWith(open + '\n'))
        return `does not begin with ${open}`;
    const end = text.indexOf(close);
    const lines = text.substring(open.length + 1, end).split('\n').map((l) => (html ? l : l.startsWith(' *') ? l.substring(2) : l).trim());
    const want = ['Copyright (C) 2026 Jabez Winston', 'SPDX-License-Identifier: Apache-2.0'];
    for (const w of want)
    {
        if (lines.indexOf(w) < 0)
            return `has no "${w}"`;
    }
    const date = lines.find((l) => l.startsWith('Date : '));
    if (!date)
        return 'has no "Date : DD-Mon-YYYY"';
    const d = date.substring(7);
    const ok = d.length === 11 && d.charAt(2) === '-' && d.charAt(6) === '-' && MONTHS.indexOf(d.substring(3, 6)) >= 0 &&
        +d.substring(0, 2) >= 1 && +d.substring(0, 2) <= 31 && +d.substring(7) >= 2026;
    return ok ? null : `has a Date that is not DD-Mon-YYYY: "${d}"`;
}

export function format(file, text)
{
    if (!file.endsWith('.ts') && !file.endsWith('.js'))
        return text;
    return switchCases(file, text);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
{
    const check = process.argv.includes('--check');
    let bad = 0;
    for (const file of sourceFiles(SRC))
    {
        const rel = path.relative(ROOT, file);
        const text = fs.readFileSync(file, 'utf8');
        const problem = headerProblem(file, text);
        if (problem)
        {
            console.error(`${rel}: the header ${problem}`);
            bad++;
        }
        const out = format(file, text);
        if (out === text)
            continue;
        if (check)
        {
            console.error(`${rel}: not laid out (node build/format.mjs)`);
            bad++;
        }
        else
        {
            fs.writeFileSync(file, out);
            console.log(`  formatted ${rel}`);
        }
    }
    process.exit(bad ? 1 : 0);
}
