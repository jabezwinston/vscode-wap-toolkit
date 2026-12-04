/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The WML preview: a deck run by the page runtime in a webview beside its
 * source. The runtime asks this host for every URL: a file: URL is read
 * from the workspace (only from inside it), an http(s) one goes through
 * the session, as the WAP Browser fetches. Saving a deck, a script or an
 * image reloads the preview (keeping its variables); the Phone / Plain
 * switch is the wap.wml.preview.phoneFrame setting. A debugger attaches
 * over the same channel (src/vscode/wmlsDebug.ts, WmlsAttachSession).
 */

import * as vscode from 'vscode';
import { fileName } from '../core/wml/content';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { FetchRequest, FetchResult, Session } from '../core/net/session';
import { toWire, WireResult, fromWire } from '../core/net/wire';
import { lowerAscii } from '../core/util/chars';
import { NodeHttp } from '../node/http';
import { readLocal } from '../node/files';
import { previewPageHtml } from '../node/previewPage';
import { outputChannel } from './diagnostics';
import { deviceProfile, setDeviceProfile } from './memory';
import { DebugChannel, keyToPath } from './wmlsDebug';

type Msg = { type: string; [k: string]: unknown };

const RELOAD_ON = ['.wml', '.wmlc', '.wmls', '.wmlsc', '.wbmp', '.png', '.gif', '.jpg', '.jpeg'];

export class WmlPreview {
    static current: WmlPreview | undefined;
    private readonly disposables: vscode.Disposable[] = [];
    private readonly listeners: Array<(m: Msg) => void> = [];
    private readonly session: Session;
    private state: { url: string } = { url: '' };

    private constructor(private readonly panel: vscode.WebviewPanel, private readonly extensionUri: vscode.Uri, private deck: vscode.Uri) {
        this.session = new Session(new NodeHttp(), { userAgent: userAgent() });
        panel.webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'out', 'webview')],
        };
        panel.webview.html = this.html();
        panel.webview.onDidReceiveMessage((m: Msg) => this.receive(m), null, this.disposables);
        panel.onDidDispose(() => this.dispose(), null, this.disposables);
        vscode.workspace.onDidSaveTextDocument((doc) => this.saved(doc.uri), null, this.disposables);
        const watcher = vscode.workspace.createFileSystemWatcher('**/*.{wmlc,wmlsc,wbmp,png,gif,jpg,jpeg}');
        watcher.onDidChange((u) => this.saved(u), null, this.disposables);
        this.disposables.push(watcher);
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('wap.wml.preview.phoneFrame')) { this.post({ type: 'phone', show: phoneFrame() }); }
            if (e.affectsConfiguration('wap.deviceProfile')) { this.post({ type: 'deviceProfile', profile: deviceProfile().id }); }
        }, null, this.disposables);
    }

    /** Show `deck` in the preview, beside the editor (one preview at a time). */
    static show(extensionUri: vscode.Uri, deck: vscode.Uri, preserveFocus = false): WmlPreview {
        const cur = WmlPreview.current;
        if (cur) {
            cur.deck = deck;
            cur.panel.reveal(vscode.ViewColumn.Beside, preserveFocus);
            cur.post({ type: 'open', url: deck.toString() });
            return cur;
        }
        const panel = vscode.window.createWebviewPanel('wmlPreview', 'WML Preview',
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus }, { enableScripts: true, retainContextWhenHidden: true });
        panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'wap-phone.png');
        WmlPreview.current = new WmlPreview(panel, extensionUri, deck);
        return WmlPreview.current;
    }

    /** The debug channel of the open preview, for an attach session. */
    static debugChannel(): DebugChannel | undefined {
        const cur = WmlPreview.current;
        if (!cur) { return undefined; }
        return {
            post: (m) => cur.post(m),
            onMessage: (fn) => {
                cur.listeners.push(fn);
                return { dispose: () => { const i = cur.listeners.indexOf(fn); if (i >= 0) { cur.listeners.splice(i, 1); } } };
            },
        };
    }

    private html(): string {
        const w = this.panel.webview;
        const asset = (name: string): string => w.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'out', 'webview', name)).toString();
        return previewPageHtml({
            title: path.basename(this.deck.fsPath),
            scripts: [asset('wap-runtime.js')],
            styles: [asset('wml-elements.css'), asset('preview.css'), asset('vscode-theme.css')],
            boot: { mode: 'vscode', url: this.deck.toString(), phone: phoneFrame(), profile: deviceProfile().id },
            cspSource: w.cspSource,
            nonce: randomBytes(16).toString('base64'),
        });
    }

    private post(m: Msg): void { void this.panel.webview.postMessage(m); }

    private receive(m: Msg): void {
        if (!m || typeof m.type !== 'string') { return; }
        for (const l of this.listeners.slice()) { l(m); }
        switch (m.type) {
        case 'fetch':
            this.fetch(m.req as FetchRequest).then(
                (res) => this.post({ type: 'fetched', id: m.id, res: toWire(res) }),
                (e: unknown) => this.post({ type: 'fetched', id: m.id, error: e instanceof Error ? e.message : String(e) }));
            return;
        case 'state': this.state = m.state as { url: string }; return;
        case 'setDeviceProfile': setDeviceProfile(String(m.profile)); return;
        case 'setPhoneFrame':
            void vscode.workspace.getConfiguration('wap').update('wml.preview.phoneFrame', !!m.show, vscode.ConfigurationTarget.Global);
            return;
        case 'viewSource':
            void vscode.workspace.openTextDocument({ content: String(m.source), language: 'wml' })
                .then((d) => vscode.window.showTextDocument(d, vscode.ViewColumn.Beside));
            return;
        case 'download': this.download(fromWire(m.res as WireResult)); return;
        case 'console': outputChannel('WAP Toolkit').append(String(m.text)); return;
        }
    }

    /** The session the runtime fetches through: workspace files, else the network. */
    private fetch(req: FetchRequest): Promise<FetchResult> {
        const scheme = lowerAscii(req.url.substring(0, req.url.indexOf(':')));
        if (scheme === 'file') {
            const file = keyToPath(req.url);
            const roots = (vscode.workspace.workspaceFolders || []).map((f) => f.uri.fsPath).concat([path.dirname(this.deck.fsPath)]);
            const got = readLocal(file, roots);
            if (got.directory) {
                return Promise.resolve({ status: 403, url: req.url, contentType: 'text/plain', headers: {}, body: new Uint8Array(0), redirected: false, fallback: false });
            }
            const url = got.fallback ? vscode.Uri.file(got.file).toString() : req.url;
            return Promise.resolve({ status: got.status, url, contentType: got.contentType, headers: {}, body: got.body, redirected: false, fallback: got.fallback });
        }
        if (scheme === 'http' || scheme === 'https') { return this.session.fetch(req); }
        return Promise.reject(new Error(`The preview cannot fetch ${scheme}: URLs`));
    }

    private download(res: FetchResult): void {
        const name = fileName(res.url, true) || 'download';
        void vscode.window.showInformationMessage(`${name} (${res.contentType || 'unknown type'}, ${res.body.length} bytes) is not a page.`, 'Save As…')
            .then(async (pick) => {
                if (!pick) { return; }
                const to = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(path.dirname(this.deck.fsPath), name)) });
                if (to) { await vscode.workspace.fs.writeFile(to, res.body); }
            });
    }

    /** A file the deck may use was saved: reload what is on screen, keeping the variables. */
    private saved(uri: vscode.Uri): void {
        if (!vscode.workspace.getConfiguration('wap.wml').get<boolean>('preview.autoRefresh', true)) { return; }
        if (RELOAD_ON.indexOf(path.extname(uri.fsPath).toLowerCase()) < 0) { return; }
        this.post({ type: 'reload' });
    }

    dispose(): void {
        WmlPreview.current = undefined;
        this.listeners.length = 0;
        while (this.disposables.length) { const d = this.disposables.pop(); if (d) { d.dispose(); } }
        this.panel.dispose();
    }

    /** The URL on screen (for tests and the debug command). */
    get url(): string { return this.state.url; }
}

function phoneFrame(): boolean {
    return vscode.workspace.getConfiguration('wap.wml').get<boolean>('preview.phoneFrame', true);
}

/** User-Agent: vscode-wap-toolkit/<version>. */
export function userAgent(): string {
    const ext = vscode.extensions.getExtension('jabezwinston.wap-toolkit');
    const v = ext && ext.packageJSON && ext.packageJSON.version ? ext.packageJSON.version : '0';
    return `vscode-wap-toolkit/${v}`;
}
