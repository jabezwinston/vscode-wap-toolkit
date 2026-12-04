#!/usr/bin/env node
/*
 *  Copyright (C) 2026 Jabez Winston
 *
 *  SPDX-License-Identifier: Apache-2.0
 *
 *  Watch mode: tsc --watch for the Node build, and the page runtime (and its
 *  assets) rebuilt whenever src/core or src/webview changes (the F5 launch
 *  task runs this).
 */

import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsc = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');

function rebuild() {
    spawnSync(process.execPath, [path.join(ROOT, 'build', 'webview.mjs')], { cwd: ROOT, stdio: 'inherit' });
}

rebuild();
let timer = null;
for (const dir of ['core', 'webview']) {
    const p = path.join(ROOT, 'src', dir);
    if (!fs.existsSync(p)) { continue; }
    fs.watch(p, { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(rebuild, 200);
    });
}
spawn(tsc, ['-watch', '-p', ROOT], { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
