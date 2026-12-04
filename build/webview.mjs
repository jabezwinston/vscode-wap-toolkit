#!/usr/bin/env node
/*
 *  Copyright (C) 2026 Jabez Winston
 *
 *  SPDX-License-Identifier: Apache-2.0
 *
 *  Builds the page runtime: the one script every host loads.
 *
 *      node build/webview.mjs [--tsc <path to tsc>] [--outDir <dir>]
 *
 *  1. tsc -p tsconfig.webview.json emits src/webview + src/core as one ES5
 *     AMD file (no bundler: esbuild cannot lower async functions to ES5).
 *  2. The emit is parsed with acorn at ecmaVersion 5. Any ES2015+ syntax fails
 *     the build here, rather than white-screening a KitKat WebView.
 *  3. src/webview/amd-loader.js goes in front and a bootstrap that requires
 *     "webview/index" after it, giving <outDir>/wap-runtime.js.
 *  4. polyfills.js and the page assets (*.css, *.html) are copied beside it;
 *     the hand-written scripts get the same ES5 check.
 *
 *  The Android app runs this with its own tsc (--tsc) and output directory
 *  (--outDir), so it needs nothing installed in this repository.
 */

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = path.join(ROOT, 'src', 'webview');
const ENTRY = 'webview/index';

function fail(message) {
    console.error(`\n  webview.mjs: ${message}\n`);
    process.exit(1);
}

function arg(name) {
    const i = process.argv.indexOf(name);
    return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : undefined;
}

const outDir = path.resolve(arg('--outDir') || path.join(ROOT, 'out', 'webview'));
const tscBin = arg('--tsc') || path.join(ROOT, 'node_modules', '.bin',
    process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
if (!fs.existsSync(tscBin)) { fail(`no tsc at ${tscBin} (npm install, or pass --tsc)`); }

// acorn: from this repository, or from beside the tsc the caller passed
function loadAcorn() {
    for (const base of [path.join(ROOT, 'package.json'), tscBin]) {
        try { return createRequire(base)('acorn'); } catch { /* next */ }
    }
    fail('acorn is not installed (npm install)');
}
const { parse } = loadAcorn();

fs.mkdirSync(outDir, { recursive: true });
const amdPath = path.join(outDir, 'wap-runtime.amd.js');

// ── 1. tsc → one ES5 AMD file ─────────────────────────────────────────────
const tsc = spawnSync(tscBin, ['-p', path.join(ROOT, 'tsconfig.webview.json'), '--outFile', amdPath],
    { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
if (tsc.status !== 0) { fail('TypeScript compilation of the page runtime failed'); }
const amd = fs.readFileSync(amdPath, 'utf8');

// ── 2. the ES5 floor, and the module ids ──────────────────────────────────
function parseEs5(code, name) {
    try {
        return parse(code, { ecmaVersion: 5, sourceType: 'script', locations: true });
    } catch (e) {
        const at = e.loc ? `${name}:${e.loc.line}:${e.loc.column}` : name;
        fail(`ES5 parse failed at ${at}\n  ${e.message}\n  The runtime must run on Chromium 30 (Android 4.4).`);
    }
    return null;
}
const ast = parseEs5(amd, 'wap-runtime.amd.js');
const ids = [];
for (const node of ast.body) {
    const call = node.type === 'ExpressionStatement' ? node.expression : null;
    if (call && call.type === 'CallExpression' && call.callee.type === 'Identifier' &&
        call.callee.name === 'define' && call.arguments[0] && call.arguments[0].type === 'Literal') {
        ids.push(call.arguments[0].value);
    }
}
if (!ids.includes(ENTRY)) { fail(`entry module "${ENTRY}" not among: ${ids.join(', ')}`); }

// ── 3. loader + modules + bootstrap ───────────────────────────────────────
const loader = fs.readFileSync(path.join(SRC, 'amd-loader.js'), 'utf8');
parseEs5(loader, 'amd-loader.js');
const bundle = `${loader}\n${amd}\n// Instantiate the runtime: publishes window.WapRuntime.\nWapAMD.require(${JSON.stringify(ENTRY)});\n`;
fs.writeFileSync(path.join(outDir, 'wap-runtime.js'), bundle);
fs.unlinkSync(amdPath);

// ── 4. polyfills and page assets ──────────────────────────────────────────
let assets = 0;
for (const name of fs.readdirSync(SRC)) {
    const ext = path.extname(name);
    if (name === 'polyfills.js' || ext === '.css' || ext === '.html') {
        const text = fs.readFileSync(path.join(SRC, name), 'utf8');
        if (ext === '.js') { parseEs5(text, name); }
        fs.writeFileSync(path.join(outDir, name), text);
        assets++;
    }
}

console.log(`  webview: ${ids.length} modules → ${path.relative(ROOT, path.join(outDir, 'wap-runtime.js')) || outDir}` +
    ` (+${assets} assets), ES5 checked`);
