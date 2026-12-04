/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WAE Media Types: 4.5.1 WBMP Type 0: B/W, Uncompressed Bitmap
 *
 * A level-0 WBMP: TypeField 0, FixHeaderField 0, the width and height as
 * multi-byte integers, then the rows, each padded to a whole byte, most
 * significant bit first, 1 white and 0 black. Read here, and drawn as a
 * 1-bit BMP, which every browser shows (none shows WBMP); and made from a
 * picture: its grey levels (transparency over white), scaled down by area
 * averaging, then to black and white by a threshold or by Floyd–Steinberg
 * error diffusion, which keeps a photograph's shading.
 */

import { base64Encode, ByteReader, ByteWriter } from '../util/bytes';

export interface Wbmp {
    width: number;
    height: number;
    /** The packed rows, ceil(width / 8) bytes each. */
    rows: Uint8Array;
}

/** Larger than any phone screen by far; beyond it the data is taken as not a WBMP. */
const MAX_SIDE = 10000;

/** A WBMP, or the reason it is not one. */
export function decodeWbmp(bytes: Uint8Array): Wbmp | { error: string } {
    try {
        const r = new ByteReader(bytes);
        const type = r.mbUint32();
        if (type !== 0) { return { error: `WBMP type ${type} is not supported (only type 0)` }; }
        const fix = r.u8();
        if (fix !== 0) { return { error: 'WBMP extension headers are not supported' }; }
        const width = r.mbUint32();
        const height = r.mbUint32();
        if (width <= 0 || height <= 0 || width > MAX_SIDE || height > MAX_SIDE) {
            return { error: `WBMP size ${width}×${height} is not a picture` };
        }
        const size = Math.ceil(width / 8) * height;
        if (r.remaining < size) { return { error: `WBMP data ends ${size - r.remaining} bytes short` }; }
        return { width, height, rows: r.take(size) };
    } catch {
        return { error: 'WBMP header is cut short' };
    }
}

function le32(out: number[], v: number): void { out.push(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF); }
function le16(out: number[], v: number): void { out.push(v & 0xFF, (v >>> 8) & 0xFF); }

/** The picture as a 1-bit BMP (rows bottom up, each padded to 4 bytes; colour 1 white). */
export function wbmpToBmp(img: Wbmp): Uint8Array {
    const rowIn = Math.ceil(img.width / 8);
    const rowOut = (rowIn + 3) & ~3;
    const header = 14 + 40 + 8;
    const size = header + rowOut * img.height;
    const out: number[] = [0x42, 0x4D];
    le32(out, size); le32(out, 0); le32(out, header);
    le32(out, 40); le32(out, img.width); le32(out, img.height); le16(out, 1); le16(out, 1);
    le32(out, 0); le32(out, rowOut * img.height); le32(out, 2835); le32(out, 2835); le32(out, 2); le32(out, 2);
    out.push(0, 0, 0, 0, 0xFF, 0xFF, 0xFF, 0);
    const bmp = new Uint8Array(size);
    for (let i = 0; i < out.length; i++) { bmp[i] = out[i]; }
    for (let y = 0; y < img.height; y++) {
        const src = y * rowIn;
        const dst = header + (img.height - 1 - y) * rowOut;
        for (let x = 0; x < rowIn; x++) { bmp[dst + x] = img.rows[src + x]; }
    }
    return bmp;
}

/** A WBMP as a data: URI the page can show; '' when it is not one. */
export function wbmpDataUri(bytes: Uint8Array): string {
    const img = decodeWbmp(bytes);
    return 'error' in img ? '' : 'data:image/bmp;base64,' + base64Encode(wbmpToBmp(img));
}

// ── Making one ───────────────────────────────────────────────────────────

/** A picture in grey levels: 0 black to 255 white, a byte a pixel, row by row. */
export interface Gray {
    width: number;
    height: number;
    data: Uint8Array;
}

/** RGBA pixels (4 bytes each) as grey levels, each composited over white (ITU-R BT.601 luma). */
export function grayFromRgba(width: number, height: number, rgba: ArrayLike<number>): Gray {
    const data = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
        const a = rgba[4 * i + 3] / 255;
        const r = rgba[4 * i] * a + 255 * (1 - a);
        const g = rgba[4 * i + 1] * a + 255 * (1 - a);
        const b = rgba[4 * i + 2] * a + 255 * (1 - a);
        data[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
    return { width, height, data };
}

/** A WBMP's pixels as grey levels (0 or 255). */
export function grayFromWbmp(img: Wbmp): Gray {
    const row = Math.ceil(img.width / 8);
    const data = new Uint8Array(img.width * img.height);
    for (let y = 0; y < img.height; y++) {
        for (let x = 0; x < img.width; x++) {
            data[y * img.width + x] = (img.rows[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
        }
    }
    return { width: img.width, height: img.height, data };
}

/** The picture at width × height, each new pixel the average of the area it covers. */
export function resizeGray(img: Gray, width: number, height: number): Gray {
    const data = new Uint8Array(width * height);
    const xr = img.width / width;
    const yr = img.height / height;
    for (let y = 0; y < height; y++) {
        const y0 = Math.floor(y * yr);
        const y1 = Math.max(y0 + 1, Math.min(Math.ceil((y + 1) * yr), img.height));
        for (let x = 0; x < width; x++) {
            const x0 = Math.floor(x * xr);
            const x1 = Math.max(x0 + 1, Math.min(Math.ceil((x + 1) * xr), img.width));
            let sum = 0, n = 0;
            for (let sy = y0; sy < y1; sy++) {
                for (let sx = x0; sx < x1; sx++) { sum += img.data[sy * img.width + sx]; n++; }
            }
            data[y * width + x] = Math.round(sum / n);
        }
    }
    return { width, height, data };
}

/** Scaled down, keeping its shape, so its longer side is at most `maxSide`; as it is when it fits. */
export function fitGray(img: Gray, maxSide: number): Gray {
    const side = Math.max(img.width, img.height);
    if (side <= maxSide) { return img; }
    const k = maxSide / side;
    return resizeGray(img, Math.max(1, Math.round(img.width * k)), Math.max(1, Math.round(img.height * k)));
}

function packed(width: number, height: number, white: (x: number, y: number) => boolean): Wbmp {
    const row = Math.ceil(width / 8);
    const rows = new Uint8Array(row * height);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (white(x, y)) { rows[y * row + (x >> 3)] |= 0x80 >> (x & 7); }
        }
    }
    return { width, height, rows };
}

/** Black and white by a threshold: white from `level` up. Line art and logos stay crisp. */
export function thresholdGray(img: Gray, level = 128): Wbmp {
    return packed(img.width, img.height, (x, y) => img.data[y * img.width + x] >= level);
}

/**
 * Black and white by Floyd–Steinberg error diffusion: each pixel's error
 * goes on to its neighbours (7/16 right, 3/16 below left, 5/16 below, 1/16
 * below right), so areas of grey come out as a mix of dots. Photographs
 * keep their shading.
 */
export function ditherGray(img: Gray): Wbmp {
    const w = img.width, h = img.height;
    const level = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) { level[i] = img.data[i]; }
    const white = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = y * w + x;
            const v = level[i];
            const on = v >= 128;
            white[i] = on ? 1 : 0;
            const err = v - (on ? 255 : 0);
            if (x + 1 < w) { level[i + 1] += err * 7 / 16; }
            if (y + 1 < h) {
                if (x > 0) { level[i + w - 1] += err * 3 / 16; }
                level[i + w] += err * 5 / 16;
                if (x + 1 < w) { level[i + w + 1] += err / 16; }
            }
        }
    }
    return packed(w, h, (x, y) => white[y * w + x] === 1);
}

/**
 * WAE Media Types:
 *   - 4.4 Header Data Structure
 *   - 4.5.1 WBMP Type 0: B/W, Uncompressed Bitmap
 *
 * The file: TypeField 0, FixHeaderField 0, width and height as multi-byte integers, the rows.
 */
export function encodeWbmp(img: Wbmp): Uint8Array {
    const out = new ByteWriter(8 + img.rows.length);
    out.u8(0).u8(0).mbUint32(img.width).mbUint32(img.height).bytes(img.rows);
    return out.toBytes();
}
