/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 03-Apr-2026
 *
 * Pictures to make WBMPs from: PNG, JPEG, BMP and Nokia's OTB read to RGBA
 * pixels (core/image/wbmp makes the WBMP). PNG through Node's zlib, JPEG
 * through jpeg-js; BMP and OTB by hand. A file that is cut short or is not
 * what its name says is an Error naming why, never a garbled picture.
 */

import * as zlib from 'zlib';

export interface Rgba {
    width: number;
    height: number;
    /** 4 bytes a pixel: red, green, blue, alpha. */
    data: Uint8Array;
}

/** Larger than any picture a phone shows; past it the file is refused rather than decoded. */
const MAX_PIXELS = 4096 * 4096;

function sized(width: number, height: number, what: string): Uint8Array {
    if (width <= 0 || height <= 0) { throw new Error(`${what}: no picture (${width}×${height})`); }
    if (width * height > MAX_PIXELS) { throw new Error(`${what}: ${width}×${height} is too large to convert`); }
    return new Uint8Array(width * height * 4);
}

function put(out: Uint8Array, i: number, r: number, g: number, b: number, a: number): void {
    out[4 * i] = r; out[4 * i + 1] = g; out[4 * i + 2] = b; out[4 * i + 3] = a;
}

// ── BMP ──────────────────────────────────────────────────────────────────

/** A Windows bitmap: 1, 4, 8, 24 or 32 bits a pixel, uncompressed (BI_RGB) or BI_BITFIELDS at 32 bits. */
export function decodeBmp(b: Buffer): Rgba {
    if (b.length < 54 || b[0] !== 0x42 || b[1] !== 0x4D) { throw new Error('BMP: not a bitmap (no "BM" header)'); }
    const offset = b.readUInt32LE(10);
    const info = b.readUInt32LE(14);
    const width = b.readInt32LE(18);
    const rawHeight = b.readInt32LE(22);
    const bits = b.readUInt16LE(28);
    const compression = b.readUInt32LE(30);
    if (compression !== 0 && !(compression === 3 && bits === 32)) { throw new Error(`BMP: compression ${compression} is not supported`); }
    if ([1, 4, 8, 24, 32].indexOf(bits) < 0) { throw new Error(`BMP: ${bits} bits a pixel is not supported`); }
    const topDown = rawHeight < 0;
    const height = Math.abs(rawHeight);
    const data = sized(width, height, 'BMP');
    const palette: number[][] = [];
    if (bits <= 8) {
        const count = b.readUInt32LE(46) || (1 << bits);
        for (let i = 0; i < count; i++) {
            const at = 14 + info + 4 * i;
            if (at + 3 > b.length) { throw new Error('BMP: the palette is cut short'); }
            palette.push([b[at + 2], b[at + 1], b[at]]);
        }
    }
    const row = ((width * bits + 31) >> 5) << 2;
    if (offset + row * height > b.length) { throw new Error('BMP: the pixels are cut short'); }
    for (let y = 0; y < height; y++) {
        const at = offset + (topDown ? y : height - 1 - y) * row;
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (bits === 32) { put(data, i, b[at + 4 * x + 2], b[at + 4 * x + 1], b[at + 4 * x], compression === 3 ? 255 : b[at + 4 * x + 3] || 255); continue; }
            if (bits === 24) { put(data, i, b[at + 3 * x + 2], b[at + 3 * x + 1], b[at + 3 * x], 255); continue; }
            const index = bits === 8 ? b[at + x]
                : bits === 4 ? (b[at + (x >> 1)] >> (x & 1 ? 0 : 4)) & 0x0F
                    : (b[at + (x >> 3)] >> (7 - (x & 7))) & 1;
            const c = palette[index] || [0, 0, 0];
            put(data, i, c[0], c[1], c[2], 255);
        }
    }
    return { width, height, data };
}

// ── PNG ──────────────────────────────────────────────────────────────────

function paeth(a: number, b: number, c: number): number {
    const p = a + b - c;
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** A PNG: every colour type and depth, not interlaced; tRNS for palettes. */
export function decodePng(b: Buffer): Rgba {
    for (let i = 0; i < 8; i++) { if (b[i] !== PNG_SIGNATURE[i]) { throw new Error('PNG: not a PNG (bad signature)'); } }
    let width = 0, height = 0, depth = 0, type = -1;
    const idat: Buffer[] = [];
    const palette: number[][] = [];
    for (let at = 8; at + 8 <= b.length;) {
        const len = b.readUInt32BE(at);
        const name = b.toString('latin1', at + 4, at + 8);
        if (at + 12 + len > b.length) { throw new Error(`PNG: the ${name} chunk is cut short`); }
        const c = b.subarray(at + 8, at + 8 + len);
        at += 12 + len;
        if (name === 'IHDR') {
            width = c.readUInt32BE(0); height = c.readUInt32BE(4); depth = c[8]; type = c[9];
            if (c[12] !== 0) { throw new Error('PNG: interlaced pictures are not supported'); }
        } else if (name === 'PLTE') {
            for (let i = 0; i + 2 < c.length; i += 3) { palette.push([c[i], c[i + 1], c[i + 2], 255]); }
        } else if (name === 'tRNS' && type === 3) {
            for (let i = 0; i < c.length && i < palette.length; i++) { palette[i][3] = c[i]; }
        } else if (name === 'IDAT') {
            idat.push(c);
        } else if (name === 'IEND') {
            break;
        }
    }
    if (type < 0) { throw new Error('PNG: no IHDR chunk'); }
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as { [t: number]: number })[type];
    if (!channels) { throw new Error(`PNG: colour type ${type} is not supported`); }
    const data = sized(width, height, 'PNG');
    let raw: Buffer;
    try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch (e) { throw new Error('PNG: the image data does not inflate'); }
    const bpp = Math.max(1, (channels * depth) >> 3);
    const line = Math.ceil((width * channels * depth) / 8);
    if (raw.length < (line + 1) * height) { throw new Error('PNG: the image data is cut short'); }
    const px = new Uint8Array(line * height);
    for (let y = 0, at = 0; y < height; y++) {
        const filter = raw[at++];
        const row = y * line, prev = row - line;
        for (let i = 0; i < line; i++) {
            const a = i >= bpp ? px[row + i - bpp] : 0;
            const up = y > 0 ? px[prev + i] : 0;
            const c = y > 0 && i >= bpp ? px[prev + i - bpp] : 0;
            const v = raw[at++];
            switch (filter) {
            case 0: px[row + i] = v; break;
            case 1: px[row + i] = (v + a) & 0xFF; break;
            case 2: px[row + i] = (v + up) & 0xFF; break;
            case 3: px[row + i] = (v + ((a + up) >> 1)) & 0xFF; break;
            case 4: px[row + i] = (v + paeth(a, up, c)) & 0xFF; break;
            default: throw new Error(`PNG: unknown filter ${filter}`);
            }
        }
    }
    // a sample at (x, channel), scaled to 0-255
    const sample = (y: number, x: number, ch: number): number => {
        const k = x * channels + ch;
        if (depth === 8) { return px[y * line + k]; }
        if (depth === 16) { return px[y * line + 2 * k]; }
        const per = 8 / depth;
        const v = (px[y * line + Math.floor(k / per)] >> ((per - 1 - (k % per)) * depth)) & ((1 << depth) - 1);
        return type === 3 ? v : Math.round((v * 255) / ((1 << depth) - 1));
    };
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * width + x;
            if (type === 3) { const c = palette[sample(y, x, 0)] || [0, 0, 0, 255]; put(data, i, c[0], c[1], c[2], c[3]); }
            else if (type === 0) { const g = sample(y, x, 0); put(data, i, g, g, g, 255); }
            else if (type === 4) { const g = sample(y, x, 0); put(data, i, g, g, g, sample(y, x, 1)); }
            else if (type === 2) { put(data, i, sample(y, x, 0), sample(y, x, 1), sample(y, x, 2), 255); }
            else { put(data, i, sample(y, x, 0), sample(y, x, 1), sample(y, x, 2), sample(y, x, 3)); }
        }
    }
    return { width, height, data };
}

// ── JPEG ─────────────────────────────────────────────────────────────────

export function decodeJpeg(b: Buffer): Rgba {
    const jpeg = require('jpeg-js') as { decode(b: Buffer, o: object): { width: number; height: number; data: Uint8Array } };
    let d: { width: number; height: number; data: Uint8Array };
    try { d = jpeg.decode(b, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 256 }); }
    catch (e) { throw new Error(`JPEG: ${e instanceof Error ? e.message : String(e)}`); }
    return { width: d.width, height: d.height, data: new Uint8Array(d.data) };
}

// ── OTB ──────────────────────────────────────────────────────────────────

/** Nokia's Over The Air bitmap: InfoField, width, height, depth 1, then the pixels in one run, 1 black. */
export function decodeOtb(b: Buffer): Rgba {
    if (b.length < 4) { throw new Error('OTB: the header is cut short'); }
    const width = b[1], height = b[2];
    if (b[3] !== 1) { throw new Error(`OTB: depth ${b[3]} is not supported (only 1)`); }
    const data = sized(width, height, 'OTB');
    if (b.length < 4 + Math.ceil((width * height) / 8)) { throw new Error('OTB: the pixels are cut short'); }
    for (let i = 0; i < width * height; i++) {
        const v = (b[4 + (i >> 3)] >> (7 - (i & 7))) & 1 ? 0 : 255;
        put(data, i, v, v, v, 255);
    }
    return { width, height, data };
}

/** The extensions convertible to WBMP, lower case with the dot. */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.bmp', '.otb'];

/** A picture by its file extension (".png", ".jpg", ".jpeg", ".bmp", ".otb"). */
export function decodeImage(bytes: Buffer, ext: string): Rgba {
    switch (ext.toLowerCase()) {
    case '.png': return decodePng(bytes);
    case '.jpg': case '.jpeg': return decodeJpeg(bytes);
    case '.bmp': return decodeBmp(bytes);
    case '.otb': return decodeOtb(bytes);
    }
    throw new Error(`${ext} pictures cannot be converted (PNG, JPEG, BMP and OTB can)`);
}
