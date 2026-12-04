#!/usr/bin/env node
/*
 *  Copyright (C) 2026 Jabez Winston
 *
 *  SPDX-License-Identifier: Apache-2.0
 *
 *  Runs every test/**\/*.test.js with node:test. The files are listed
 *  explicitly (Node 21+ no longer takes a directory) and found here rather than
 *  by a shell glob, so this works the same on every platform.
 *
 *      node build/test.mjs [filter...]     only files whose path has a filter
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filters = process.argv.slice(2);

function walk(dir, out) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { walk(p, out); } else if (e.name.endsWith('.test.js')) { out.push(p); }
    }
    return out;
}

const files = walk(path.join(ROOT, 'test'), [])
    .map((f) => path.relative(ROOT, f))
    .filter((f) => !filters.length || filters.some((s) => f.includes(s)))
    .sort();
if (!files.length) { console.error('no test files match'); process.exit(1); }
const r = spawnSync(process.execPath, ['--test', ...files], { cwd: ROOT, stdio: 'inherit' });
const status = r.status === null ? 1 : r.status;
process.exit(status);
