/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 28-Mar-2026
 *
 * The status bar: "WAP browser" and "Start / Stop WAP Server", shown while
 * the workspace holds a deck (.wml or .wmlc).
 */

import * as vscode from 'vscode';
import { isWapServerRunning } from './wapServer';

export interface StatusBar {
    /** Show the server's button as it is now (after a start or stop). */
    update(): void;
}

function serverTooltip(): string {
    const c = vscode.workspace.getConfiguration('wap');
    return `Start the WAP server (WSP UDP :${c.get<number>('wspPort', 9200)}/:${c.get<number>('wspCoPort', 9201)}, ` +
        `WTLS :${c.get<number>('wtlsPort', 9202)}/:${c.get<number>('wtlsCoPort', 9203)}, HTTP :${c.get<number>('httpPort', 3003)})`;
}

export function statusBar(context: vscode.ExtensionContext): StatusBar {
    const browser = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    browser.command = 'wml.openBrowser';
    browser.text = '$(globe) WAP browser';
    browser.tooltip = 'Open the WAP Browser';
    const server = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 99);
    server.command = 'wml.toggleWapServer';
    const update = (): void => {
        const running = isWapServerRunning();
        server.text = running ? '$(debug-stop) Stop WAP Server' : '$(broadcast) Start WAP Server';
        server.tooltip = running ? 'Stop the WAP server (WSP, WTLS and HTTP)' : serverTooltip();
    };
    const show = async (): Promise<void> => {
        const decks = await vscode.workspace.findFiles('**/*.{wml,wmlc}', '**/node_modules/**', 1);
        update();
        for (const item of [browser, server]) { if (decks.length) { item.show(); } else { item.hide(); } }
    };
    void show();
    const watcher = vscode.workspace.createFileSystemWatcher('**/*.{wml,wmlc}');
    watcher.onDidCreate(() => { void show(); });
    watcher.onDidDelete(() => { void show(); });
    context.subscriptions.push(watcher, browser, server,
        vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('wap')) { update(); } }));
    return { update };
}
