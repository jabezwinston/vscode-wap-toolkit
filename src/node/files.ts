/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * Local files as a WAP server would serve them: the content type by the
 * name (WML 1.3: 13.1.2; WMLScript: 14), only what lies inside the
 * folders allowed (no "..", no prefix trick: "/work-other" is not inside
 * "/work"), and the compiled form when the source is not there (.wml →
 * .wmlc, .wmls → .wmlsc: a toolkit extension, marked as such).
 */

import * as fs from 'fs';
import * as path from 'path';

const TYPES: { [ext: string]: string } = {
    '.wml': 'text/vnd.wap.wml',
    '.wmlc': 'application/vnd.wap.wmlc',
    '.wmls': 'text/vnd.wap.wmlscript',
    '.wmlsc': 'application/vnd.wap.wmlscriptc',
    '.wbmp': 'image/vnd.wap.wbmp',
    // a WTLS CA certificate, for browsers to trust (WAE Media Types; WSP Table 40, 0x18)
    '.wtls': 'application/vnd.wap.wtls-ca-certificate',
    '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
    '.html': 'text/html', '.htm': 'text/html', '.txt': 'text/plain', '.css': 'text/css',
    '.js': 'application/javascript', '.json': 'application/json', '.xml': 'text/xml',
};

/** The content type a file is served with. */
export function contentTypeOf(file: string): string {
    return TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

/** Is `file` (absolute) inside `root` (absolute), or root itself? */
export function isInside(root: string, file: string): boolean {
    const r = path.resolve(root);
    const f = path.resolve(file);
    if (f === r) { return true; }
    const rel = path.relative(r, f);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export interface LocalFile {
    status: number;
    contentType: string;
    body: Uint8Array;
    /** The path served (the compiled one after a fallback). */
    file: string;
    fallback: boolean;
    directory?: boolean;
}

function bytes(b: Buffer): Uint8Array { return new Uint8Array(b.buffer, b.byteOffset, b.length); }

function text(status: number, message: string, file: string): LocalFile {
    return { status, contentType: 'text/plain; charset=utf-8', body: bytes(Buffer.from(message, 'utf-8')), file, fallback: false };
}

/** Read a file for a fetch: 403 outside `roots`, 404 when it is not there (after the compiled fallback). */
export function readLocal(file: string, roots: string[]): LocalFile {
    const abs = path.resolve(file);
    if (!roots.some((r) => isInside(r, abs))) { return text(403, `Forbidden: ${abs} is outside the workspace`, abs); }
    let st: fs.Stats | null = null;
    try { st = fs.statSync(abs); } catch { st = null; }
    if (st && st.isDirectory()) { return { status: 200, contentType: 'text/html', body: new Uint8Array(0), file: abs, fallback: false, directory: true }; }
    if (st && st.isFile()) {
        return { status: 200, contentType: contentTypeOf(abs), body: bytes(fs.readFileSync(abs)), file: abs, fallback: false };
    }
    const ext = path.extname(abs).toLowerCase();
    if (ext === '.wml' || ext === '.wmls') {
        const alt = abs + 'c';
        try {
            if (fs.statSync(alt).isFile()) {
                return { status: 200, contentType: contentTypeOf(alt), body: bytes(fs.readFileSync(alt)), file: alt, fallback: true };
            }
        } catch { /* not there either */ }
    }
    return text(404, `Not found: ${abs}`, abs);
}
