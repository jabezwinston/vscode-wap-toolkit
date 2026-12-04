/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The extension's entry point: each part registers its own commands and
 * providers.
 *
 *   wml.ts            WML diagnostics, completion, hover, formatting, Compile
 *                     WML, Convert WBXML to WML, the WBXML viewer
 *   wmls.ts           WMLScript the same, Compile / Run WMLScript,
 *                     Disassemble WMLSC, the WMLSC viewer
 *   previewCommands   the WML preview (side panel, external browser), Debug
 *                     WML Preview
 *   browser.ts        the WAP Browser, Debug WAP Browser
 *   wapServer.ts      the WAP server, and the status bar's button for it
 *   wtls.ts           Create WTLS Certificates, Import WTLS CA Certificate
 *   wbmp.ts           the WBMP viewer, Convert Image to WBMP
 *   debugAdapter.ts   the WMLScript debugger, and wml-debug: documents
 */

import * as vscode from 'vscode';
import { WmlsDebugAdapterFactory } from './debugAdapter';
import { debugSources, DEBUG_SCHEME } from './debugSources';
import { WapBrowserPanel } from './browser';
import { activatePreview, stopPreviewServer } from './previewCommands';
import { statusBar } from './statusBar';
import { isWapServerRunning, startWapServer, stopWapServer } from './wapServer';
import { convertImageCommand, WBMP_VIEW_TYPE, wbmpViewer } from './wbmp';
import { activateWml } from './wml';
import { activateWmls } from './wmls';
import { createWtlsCertificates, importWtlsCa, initWtls } from './wtls';

export function activate(context: vscode.ExtensionContext): void {
    initWtls(context);
    activateWml(context);
    activateWmls(context);
    activatePreview(context);
    const bar = statusBar(context);
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(WBMP_VIEW_TYPE, wbmpViewer(), { webviewOptions: { retainContextWhenHidden: true } }),
        vscode.commands.registerCommand('wml.convertToWbmp', (uri?: vscode.Uri) => convertImageCommand(context, uri)),
        vscode.commands.registerCommand('wml.toggleWapServer', async () => {
            if (isWapServerRunning()) { stopWapServer(); } else { await startWapServer(); }
            bar.update();
        }),
        vscode.commands.registerCommand('wml.openBrowser', (url?: string) => {
            WapBrowserPanel.createOrShow(context, typeof url === 'string' ? url : undefined);
        }),
        // the same attach session the browser's debug button starts
        vscode.commands.registerCommand('wml.debugWapBrowser', async () => {
            await WapBrowserPanel.createOrShow(context).startDebugSession();
        }),
        vscode.commands.registerCommand('wml.createWtlsCertificates', () => createWtlsCertificates()),
        vscode.commands.registerCommand('wml.importWtlsCa', (uri?: vscode.Uri) => importWtlsCa(uri)),
        vscode.debug.registerDebugAdapterDescriptorFactory('wmlscript', new WmlsDebugAdapterFactory()),
        // scripts the debugger stops in that are no workspace file: fetched, or served compiled (their disassembly)
        vscode.workspace.registerTextDocumentContentProvider(DEBUG_SCHEME, debugSources),
        debugSources,
    );
}

export function deactivate(): void {
    stopPreviewServer();
    stopWapServer();
}
