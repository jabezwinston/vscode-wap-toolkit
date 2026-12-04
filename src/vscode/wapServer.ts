/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 28-Mar-2026
 *
 * The WAP server's place in VS Code: the first workspace folder served on
 * the ports of the wap.* settings, its log in the "WAP Server" output.
 * The server itself is src/node/wapServer.ts.
 */

import * as vscode from 'vscode';
import { WapServer } from '../node/wapServer';
import { serverWtlsConfig } from './wtls';

let server: WapServer | null = null;
let starting = false;
let channel: vscode.OutputChannel | undefined;

function log(line: string): void {
    if (!channel) { channel = vscode.window.createOutputChannel('WAP Server'); }
    channel.appendLine(`[wap_server] ${line}`);
}

export function wapServerPorts(): { wspPort: number; wspCoPort: number; wtlsPort: number; wtlsCoPort: number; httpPort: number; bindAddress: string } {
    const c = vscode.workspace.getConfiguration('wap');
    return {
        wspPort: c.get<number>('wspPort', 9200),
        wspCoPort: c.get<number>('wspCoPort', 9201),
        wtlsPort: c.get<number>('wtlsPort', 9202),
        wtlsCoPort: c.get<number>('wtlsCoPort', 9203),
        httpPort: c.get<number>('httpPort', 3003),
        bindAddress: c.get<string>('bindAddress', '127.0.0.1') || '127.0.0.1',
    };
}

/** Is it listening (not merely asked to start)? */
export function isWapServerRunning(): boolean { return !!server && server.running; }

/** Start it; resolves true once all three ports listen. A port in use is reported and nothing stays bound. */
export async function startWapServer(): Promise<boolean> {
    if (isWapServerRunning() || starting) { return isWapServerRunning(); }
    const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    if (!folder) { vscode.window.showErrorMessage('No workspace folder open'); return false; }
    const p = wapServerPorts();
    const wtls = { port: p.wtlsPort, coPort: p.wtlsCoPort, config: serverWtlsConfig(log) };
    const s = new WapServer({ root: folder.uri.fsPath, ...p, wtls, log });
    starting = true;
    try {
        await s.start();
        server = s;
        if (channel) { channel.show(true); }
        vscode.window.showInformationMessage(`WAP Server running: WSP UDP :${p.wspPort}/:${p.wspCoPort}, WTLS :${p.wtlsPort}/:${p.wtlsCoPort}, HTTP :${p.httpPort}`);
        return true;
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        log(`could not start: ${msg}`);
        vscode.window.showErrorMessage(`WAP Server could not start: ${msg}`);
        return false;
    } finally {
        starting = false;
    }
}

export function stopWapServer(): void {
    if (!server) { return; }
    server.stop();
    server = null;
    vscode.window.showInformationMessage('WAP Server stopped');
}
