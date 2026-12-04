/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * WAE Media Types: 4.5.1 WBMP Type 0: B/W, Uncompressed Bitmap
 *
 * WBMP in VS Code: the viewer (zoom, invert, Resize… which saves a resized
 * copy beside the file; it follows the file, so a converted picture shows at
 * once) and Convert Image to WBMP (PNG, JPEG, BMP, OTB), dithered for
 * photographs or by a threshold for line art, scaled down to fit a phone.
 * The pixels are core/image/wbmp's; the decoders are src/node/images.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { decodeWbmp, ditherGray, encodeWbmp, fitGray, grayFromRgba, grayFromWbmp, resizeGray, thresholdGray, wbmpToBmp, Wbmp } from '../core/image/wbmp';
import { base64Encode } from '../core/util/bytes';
import { escapeHtml } from '../core/util/text';
import { decodeImage, IMAGE_EXTENSIONS } from '../node/images';
import { sibling, target } from './files';
import { FileViewer, viewerHtml } from './viewer';

export const WBMP_VIEW_TYPE = 'wml.wbmpViewer';

/** The longest side a converted picture keeps: the widest WAP screens were 128 to 176 pixels. */
export const MAX_SIDE = 128;
/** Resize… accepts up to this. */
const MAX_RESIZE = 1024;

const CSS = `
  .zoom-level { min-width: 48px; text-align: center; font-size: 12px; }
  .image-stage { display: flex; justify-content: center; padding: 24px; }
  .image-stage img { image-rendering: pixelated; image-rendering: crisp-edges; border: 1px solid var(--vscode-panel-border, #444); background: #fff; }
  .image-stage img.inverted { filter: invert(1); }
  .resize-modal { display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.5); z-index: 10; align-items: center; justify-content: center; }
  .resize-modal.visible { display: flex; }
  .resize-box { background: var(--vscode-editorWidget-background, #252526); border: 1px solid var(--vscode-editorWidget-border, #454545);
    border-radius: 8px; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
  .row { display: flex; align-items: center; gap: 8px; font-size: 12px; }
  .row.actions { justify-content: flex-end; }
  .row input[type="number"] { width: 72px; margin-left: 4px; background: var(--vscode-input-background, #3c3c3c);
    color: var(--vscode-input-foreground, #ccc); border: 1px solid var(--vscode-input-border, transparent); padding: 4px 6px; border-radius: 4px; font: inherit; }`;

const SCRIPT = `
  const vscode = acquireVsCodeApi();
  const img = document.getElementById('picture');
  const w0 = Number(img.dataset.width), h0 = Number(img.dataset.height);
  let scale = Number(img.dataset.scale);
  const level = document.getElementById('zoomLevel');
  const draw = () => { img.width = w0 * scale; img.height = h0 * scale; level.textContent = (scale * 100) + '%'; };
  document.getElementById('zoomOut').addEventListener('click', () => { scale = Math.max(1, scale - 1); draw(); });
  document.getElementById('zoomIn').addEventListener('click', () => { scale = Math.min(16, scale + 1); draw(); });
  document.getElementById('invert').addEventListener('click', () => { img.classList.toggle('inverted'); });
  const modal = document.getElementById('resizeModal');
  const rw = document.getElementById('resW'), rh = document.getElementById('resH'), keep = document.getElementById('keepAspect');
  rw.addEventListener('input', () => { if (keep.checked) { rh.value = Math.max(1, Math.round(Number(rw.value) * h0 / w0)); } });
  rh.addEventListener('input', () => { if (keep.checked) { rw.value = Math.max(1, Math.round(Number(rh.value) * w0 / h0)); } });
  document.getElementById('resize').addEventListener('click', () => { rw.value = w0; rh.value = h0; modal.classList.add('visible'); });
  document.getElementById('resizeCancel').addEventListener('click', () => { modal.classList.remove('visible'); });
  document.getElementById('resizeSave').addEventListener('click', () => {
    const w = Math.round(Number(rw.value)), h = Math.round(Number(rh.value));
    if (!(w >= 1 && h >= 1 && w <= ${MAX_RESIZE} && h <= ${MAX_RESIZE})) { return; }
    modal.classList.remove('visible');
    vscode.postMessage({ type: 'resize', width: w, height: h });
  });
  draw();`;

/** The viewer page for a WBMP's bytes. */
export function renderWbmp(bytes: Uint8Array, fileName: string, csp?: { source: string; nonce: string }): string {
    const img = decodeWbmp(bytes);
    if ('error' in img) {
        return viewerHtml({ fileName, facts: ['not a WBMP'], body: `<pre class="viewer-code">${escapeHtml(img.error)}</pre>`, csp });
    }
    const scale = Math.max(1, Math.min(8, Math.floor(400 / Math.max(img.width, img.height))));
    const src = 'data:image/bmp;base64,' + base64Encode(wbmpToBmp(img));
    return viewerHtml({
        fileName,
        facts: [`${img.width} × ${img.height}`, 'WBMP type 0', `${bytes.length} bytes`],
        actions: `<button id="zoomOut" title="Zoom out">−</button><span class="zoom-level" id="zoomLevel"></span>` +
            `<button id="zoomIn" title="Zoom in">+</button><button id="invert">Invert</button>` +
            `<button class="primary" id="resize">Resize…</button>`,
        body: `<div class="image-stage"><img id="picture" alt="${escapeHtml(fileName)}" src="${src}" ` +
            `data-width="${img.width}" data-height="${img.height}" data-scale="${scale}" width="${img.width * scale}" height="${img.height * scale}"></div>
  <div class="resize-modal" id="resizeModal"><div class="resize-box">
    <div class="row"><label>Width <input type="number" id="resW" min="1" max="${MAX_RESIZE}"></label>
      <label>Height <input type="number" id="resH" min="1" max="${MAX_RESIZE}"></label></div>
    <label class="row"><input type="checkbox" id="keepAspect" checked> Keep aspect ratio</label>
    <div class="row actions"><button id="resizeCancel">Cancel</button><button class="primary" id="resizeSave">Resize &amp; save</button></div>
  </div></div>`,
        css: CSS,
        script: SCRIPT,
        csp,
    });
}

/** A WBMP at another size: each pixel the majority of the area it covers. */
export function resizeWbmp(img: Wbmp, width: number, height: number): Wbmp {
    return thresholdGray(resizeGray(grayFromWbmp(img), width, height), 128);
}

/** Resize… : the resized picture saved beside the file, as name_WxH.wbmp, and opened. */
async function saveResized(uri: vscode.Uri, width: number, height: number): Promise<void> {
    if (!(width >= 1 && height >= 1 && width <= MAX_RESIZE && height <= MAX_RESIZE)) { return; }
    const img = decodeWbmp(await vscode.workspace.fs.readFile(uri));
    if ('error' in img) { vscode.window.showErrorMessage(`${path.basename(uri.fsPath)}: ${img.error}`); return; }
    const out = encodeWbmp(resizeWbmp(img, Math.round(width), Math.round(height)));
    const ext = path.extname(uri.fsPath);
    const to = vscode.Uri.file(path.join(path.dirname(uri.fsPath), `${path.basename(uri.fsPath, ext)}_${width}x${height}${ext}`));
    await vscode.workspace.fs.writeFile(to, out);
    await vscode.commands.executeCommand('vscode.openWith', to, WBMP_VIEW_TYPE);
    vscode.window.showInformationMessage(`${path.basename(to.fsPath)}: ${width}×${height}, ${out.length} bytes`);
}

export function wbmpViewer(): FileViewer {
    return new FileViewer(renderWbmp, true, (msg, uri) => {
        if (msg.type === 'resize') { void saveResized(uri, Number(msg.width), Number(msg.height)); }
    });
}

export type Conversion = 'dither' | 'threshold';

export interface Converted { bytes: Uint8Array; width: number; height: number; originalWidth: number; originalHeight: number; }

/** A picture's bytes (by its extension) as a WBMP: fitted into MAX_SIDE, then dithered or thresholded. */
export function convertToWbmp(bytes: Uint8Array, ext: string, how: Conversion): Converted {
    const rgba = decodeImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), ext);
    const gray = fitGray(grayFromRgba(rgba.width, rgba.height, rgba.data), MAX_SIDE);
    const img = how === 'dither' ? ditherGray(gray) : thresholdGray(gray);
    return { bytes: encodeWbmp(img), width: img.width, height: img.height, originalWidth: rgba.width, originalHeight: rgba.height };
}

const LAST_CONVERSION = 'wap.wbmp.lastConversion';

/** Convert Image to WBMP: the picture beside itself as .wbmp, then shown. */
export async function convertImageCommand(context: vscode.ExtensionContext, uri?: vscode.Uri): Promise<void> {
    let file = target(uri);
    if (!file) {
        const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Pictures: IMAGE_EXTENSIONS.map((e) => e.substring(1)) } });
        file = picked && picked[0];
        if (!file) { return; }
    }
    const name = path.basename(file.fsPath);
    const out = sibling(file.fsPath, '.wbmp', IMAGE_EXTENSIONS);
    if (!out) { vscode.window.showWarningMessage(`${name} is not a PNG, JPEG, BMP or OTB picture.`); return; }
    const last = context.globalState.get<Conversion>(LAST_CONVERSION, 'dither');
    const choices: Array<vscode.QuickPickItem & { how: Conversion }> = [
        { how: 'dither', label: 'Dithered', description: 'photographs and shading: grey as a mix of dots (Floyd–Steinberg)' },
        { how: 'threshold', label: 'Black and white', description: 'line art, logos and text: each pixel white or black by its brightness' },
    ];
    if (last === 'threshold') { choices.reverse(); }
    const pick = await vscode.window.showQuickPick(choices, { title: `Convert ${name} to WBMP` });
    if (!pick) { return; }
    await context.globalState.update(LAST_CONVERSION, pick.how);
    let r: Converted;
    try {
        r = convertToWbmp(await vscode.workspace.fs.readFile(file), path.extname(file.fsPath), pick.how);
    } catch (e) {
        vscode.window.showErrorMessage(`${name}: ${e instanceof Error ? e.message : String(e)}`);
        return;
    }
    const to = vscode.Uri.file(out);
    await vscode.workspace.fs.writeFile(to, r.bytes);
    const scaled = r.width !== r.originalWidth || r.height !== r.originalHeight
        ? `, scaled down from ${r.originalWidth}×${r.originalHeight}` : '';
    await vscode.commands.executeCommand('vscode.openWith', to, WBMP_VIEW_TYPE);
    vscode.window.showInformationMessage(`${path.basename(out)}: ${r.width}×${r.height}, ${r.bytes.length} bytes${scaled}`);
}
