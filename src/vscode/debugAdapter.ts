/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * The "wmlscript" debugger's sessions, one VM debugger behind each
 * (src/vscode/wmlsDebug.ts): launch runs a function of a .wmls / .wmlsc
 * in the extension host; attach debugs the scripts a page runs, in the
 * WML preview (target 'preview', the default) or the WAP Browser
 * (target 'browser').
 */

import * as vscode from 'vscode';
import { WmlsAttachSession, WmlsLaunchSession } from './wmlsDebug';
import { WmlPreview } from './preview';
import { WapBrowserPanel } from './browser';

export class WmlsDebugAdapterFactory implements vscode.DebugAdapterDescriptorFactory {
    createDebugAdapterDescriptor(session: vscode.DebugSession): vscode.ProviderResult<vscode.DebugAdapterDescriptor> {
        const c = session.configuration;
        if (c.request === 'attach') {
            const browser = c.target === 'browser';
            return new vscode.DebugAdapterInlineImplementation(new WmlsAttachSession(
                () => (browser ? WapBrowserPanel.debugChannel() : WmlPreview.debugChannel()), c.sourceColumn, browser ? 'browser' : 'preview'));
        }
        return new vscode.DebugAdapterInlineImplementation(new WmlsLaunchSession());
    }
}
