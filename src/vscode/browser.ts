/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * The WAP Browser: the page runtime with its chrome (chrome.html,
 * src/webview/browser.ts) in a webview, and here, in the extension host,
 * what a phone's network side does: the session (HTTP, or WSP through a
 * gateway, with its cookies), Save Page, Save Image, downloads, the visited
 * list, the settings, and the debugger's channel (Debug WAP Browser).
 */

import * as vscode from 'vscode';
import { deviceProfile, onDeviceProfile, setDeviceProfile } from './memory';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { FetchRequest, FetchResult, Session } from '../core/net/session';
import { toWire, fromWire, WireResult } from '../core/net/wire';
import { GatewayPort } from '../core/net/gateway';
import { CertificateQuestion, WtlsClient } from '../core/net/wtls/client';
import { lowerAscii } from '../core/util/chars';
import { resolveUrl } from '../core/util/url';
import { fileName, mediaType } from '../core/wml/content';
import { deckResources } from '../core/wml/resources';
import { NodeHttp } from '../node/http';
import { NodeDatagram } from '../node/udp';
import { browserPageHtml } from '../node/browserPage';
import { outputChannel } from './diagnostics';
import { userAgent } from './preview';
import { DebugChannel } from './wmlsDebug';
import { debugSources, showDebugSource } from './debugSources';
import { readUnit } from '../core/wmls/unit';
import { disassemble } from '../core/wmls/disasm';
import { decodeDeck, charsetFromContentType } from '../core/util/charset';
import { offerCa, random, trustedCas } from './wtls';

type Msg = { type: string; [k: string]: unknown };

export interface BrowserSettings {
    transport: 'http' | 'wsp';
    gatewayHost: string;
    gatewayPort: number;
    wspCoPort: number;
    /** The gateway's WTLS ports: connectionless, sessions (WAP-261). */
    wtlsPort: number;
    wtlsCoPort: number;
    /** The Security switch: every gateway request over WTLS. */
    secure: boolean;
    screenWidth: number;
    screenHeight: number;
}

export const DEFAULT_SETTINGS: BrowserSettings = {
    transport: 'http', gatewayHost: '127.0.0.1', gatewayPort: 9200, wspCoPort: 9201, wtlsPort: 9202, wtlsCoPort: 9203, secure: false,
    screenWidth: 280, screenHeight: 380,
};

/** WAE Media Types: a WTLS CA certificate a gateway hands out: offered to trust. */
const CA_CERT_TYPE = 'application/vnd.wap.wtls-ca-certificate';

const SETTINGS_KEY = 'wapBrowser.settings';

interface Download { name: string; path: string; size: number; date: string }
interface Visit { url: string; title: string; date: string }

function baseName(url: string): string { return fileName(url, true); }

export class WapBrowserPanel {
    static current: WapBrowserPanel | undefined;
    private readonly disposables: vscode.Disposable[] = [];
    private readonly listeners: Array<(m: Msg) => void> = [];
    private readonly session: Session;
    /** WTLS to the gateway: its sessions and the servers the user accepted last until the panel closes. */
    private readonly wtls: WtlsClient;
    private gateway: GatewayPort | null = null;
    /** Certificate questions the page is showing, by id. */
    private readonly asking = new Map<number, (yes: boolean) => void>();
    private nextQuestion = 1;
    private settings: BrowserSettings;
    private downloads: Download[] = [];
    private visits: Visit[] = [];
    private lastUrl = '';
    private deck: { url: string; source: string } | null = null;
    private debugging = false;
    sourceColumn: vscode.ViewColumn = vscode.ViewColumn.One;

    private constructor(private readonly panel: vscode.WebviewPanel, private readonly context: vscode.ExtensionContext) {
        this.settings = Object.assign({}, DEFAULT_SETTINGS, context.globalState.get<Partial<BrowserSettings>>(SETTINGS_KEY) || {});
        this.session = new Session(new NodeHttp(), { userAgent: userAgent() });
        this.wtls = new WtlsClient({
            random, trusted: trustedCas, confirm: (q) => this.confirmCertificate(q),
            unixTime: () => Math.floor(Date.now() / 1000),
        });
        this.applyTransport();
        const out = vscode.Uri.joinPath(context.extensionUri, 'out', 'webview');
        panel.webview.options = { enableScripts: true, localResourceRoots: [out] };
        const asset = (name: string): string => panel.webview.asWebviewUri(vscode.Uri.joinPath(out, name)).toString();
        panel.webview.html = browserPageHtml({
            assets: out.fsPath,
            scripts: [asset('wap-runtime.js')],
            styles: [asset('wml-elements.css'), asset('browser.css'), asset('vscode-theme.css')],
            boot: {},
            cspSource: panel.webview.cspSource,
            nonce: randomBytes(16).toString('base64'),
        });
        panel.webview.onDidReceiveMessage((m: Msg) => this.receive(m), null, this.disposables);
        panel.onDidDispose(() => this.dispose(), null, this.disposables);
        this.disposables.push(onDeviceProfile(() => this.postSettings()));
        vscode.debug.onDidTerminateDebugSession((s) => {
            if (s.configuration.target === 'browser') { this.setDebugging(false); }
        }, null, this.disposables);
    }

    static createOrShow(context: vscode.ExtensionContext, url?: string): WapBrowserPanel {
        const cur = WapBrowserPanel.current;
        if (cur) {
            cur.panel.reveal(vscode.ViewColumn.Beside);
            if (url) { cur.post({ type: 'open', url }); }
            return cur;
        }
        const panel = vscode.window.createWebviewPanel('wapBrowser', 'WAP Browser', vscode.ViewColumn.Beside,
            { enableScripts: true, retainContextWhenHidden: true });
        panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'wap-phone.png');
        WapBrowserPanel.current = new WapBrowserPanel(panel, context);
        if (url) { WapBrowserPanel.current.post({ type: 'open', url }); }
        return WapBrowserPanel.current;
    }

    /** The debug channel of the open browser, for an attach session. */
    static debugChannel(): DebugChannel | undefined {
        const cur = WapBrowserPanel.current;
        if (!cur) { return undefined; }
        cur.setDebugging(true);
        return {
            post: (m) => cur.post(m),
            onMessage: (fn) => {
                cur.listeners.push(fn);
                return { dispose: () => { const i = cur.listeners.indexOf(fn); if (i >= 0) { cur.listeners.splice(i, 1); } cur.setDebugging(false); } };
            },
        };
    }

    /** Start the attach session (the chrome's debug button, Debug WAP Browser). */
    async startDebugSession(): Promise<void> {
        if (this.debugging) { this.post({ type: 'status', message: 'Already debugging WMLScript.' }); return; }
        const col = this.panel.viewColumn || vscode.ViewColumn.One;
        this.sourceColumn = col === vscode.ViewColumn.One ? vscode.ViewColumn.Two : vscode.ViewColumn.One;
        const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
        await vscode.debug.startDebugging(folder, {
            type: 'wmlscript', request: 'attach', target: 'browser', name: 'Debug WAP Browser', sourceColumn: this.sourceColumn,
        });
    }

    private setDebugging(on: boolean): void {
        if (this.debugging === on) { return; }
        this.debugging = on;
        this.post({ type: 'debugState', active: on });
        if (on && this.deck) { void this.prepareDebugSources(this.deck.url, this.deck.source); }
    }

    /**
     * While debugging, each unit the deck on screen calls is opened as a
     * read-only document, so breakpoints can be set before it runs: its
     * source, or its disassembly when the server has only the compiled
     * form (the page's debugger keys and maps it the same way).
     */
    private async prepareDebugSources(deckUrl: string, source: string): Promise<void> {
        const seen: string[] = [];
        for (const r of deckResources(source)) {
            if (!r.call) { continue; }
            const abs = resolveUrl(deckUrl, r.url);
            if (seen.indexOf(abs) >= 0) { continue; }
            seen.push(abs);
            try {
                const res = await this.fetch({ url: abs, method: 'GET' });
                if (res.status !== 200 || !this.debugging) { continue; }
                const t = mediaType(res.contentType);
                let uri: vscode.Uri | undefined;
                if (t === 'application/vnd.wap.wmlscriptc') {
                    const u = readUnit(res.body).unit;
                    if (u) { uri = debugSources.register(res.url, disassemble(u).text, true); }
                } else {
                    uri = debugSources.register(res.url, decodeDeck(res.body, charsetFromContentType(res.contentType) || undefined).text, false);
                }
                if (uri) { await showDebugSource(uri, this.sourceColumn, false); }
            } catch { /* a unit that cannot be fetched is shown when it runs, if it does */ }
        }
    }

    private applyTransport(): void {
        if (this.gateway) { this.gateway.close(); this.gateway = null; }
        this.wtls.reset();
        if (this.settings.transport === 'wsp') {
            this.gateway = new GatewayPort(new NodeDatagram(), this.wtls, () => ({
                host: this.settings.gatewayHost, port: this.settings.gatewayPort, coPort: this.settings.wspCoPort,
                securePort: this.settings.wtlsPort, secureCoPort: this.settings.wtlsCoPort, secure: this.settings.secure,
            }), new NodeHttp());
            this.session.setTransport(this.gateway);
        } else {
            this.session.setTransport(new NodeHttp());
        }
    }

    /** WTLS: a server that cannot be verified, put to the user on the phone's screen. */
    private confirmCertificate(q: CertificateQuestion): Promise<boolean> {
        const id = this.nextQuestion++;
        return new Promise<boolean>((resolve) => {
            this.asking.set(id, resolve);
            this.post({ type: 'confirmCertificate', id, message: q.message, why: q.why, who: q.who, host: q.host });
        });
    }

    private post(m: Msg): void { void this.panel.webview.postMessage(m); }

    /** The settings for the page's Settings panel and Page info: the device profile is wap.deviceProfile. */
    private postSettings(): void {
        this.post({ type: 'settingsData', settings: Object.assign({}, this.settings, { deviceProfile: deviceProfile().id }) });
    }

    private status(message: string, error = false): void { this.post({ type: 'status', message, error }); }

    private receive(m: Msg): void {
        if (!m || typeof m.type !== 'string') { return; }
        for (const l of this.listeners.slice()) { l(m); }
        switch (m.type) {
        case 'fetch':
            this.fetch(m.req as FetchRequest).then(
                (res) => this.post({ type: 'fetched', id: m.id, res: toWire(res) }),
                (e: unknown) => this.post({ type: 'fetched', id: m.id, error: e instanceof Error ? e.message : String(e) }));
            return;
        case 'state': this.visited(m.state as { url: string; title: string; refused: boolean }); return;
        case 'deckLoaded':
            this.deck = { url: String(m.url), source: String(m.source) };
            if (this.debugging) { void this.prepareDebugSources(this.deck.url, this.deck.source); }
            return;
        case 'download': void this.download(fromWire(m.res as WireResult)); return;
        case 'viewSource':
            void vscode.workspace.openTextDocument({ content: String(m.source), language: 'wml' })
                .then((d) => vscode.window.showTextDocument(d, vscode.ViewColumn.Beside));
            return;
        case 'console': outputChannel('WAP Toolkit').append(String(m.text)); return;
        case 'debug': void this.startDebugSession(); return;
        case 'savePage': void this.savePage(); return;
        case 'saveImage': void this.saveImage(String(m.src || ''), String(m.dataUri || '')); return;
        case 'getDownloads': this.post({ type: 'downloadsList', downloads: this.downloads }); return;
        case 'clearDownloads': this.downloads = []; this.post({ type: 'downloadsList', downloads: [] }); return;
        case 'openDownload': if (m.path) { void vscode.commands.executeCommand('vscode.open', vscode.Uri.file(String(m.path))); } return;
        case 'revealDownload': if (m.path) { void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(String(m.path))); } return;
        case 'getHistory': this.post({ type: 'historyList', history: this.visits }); return;
        case 'clearHistory': this.visits = []; this.post({ type: 'historyList', history: [] }); return;
        case 'getSettings': this.postSettings(); return;
        case 'updateSettings': {
            const got = Object.assign({}, m.settings as Partial<BrowserSettings> & { deviceProfile?: string });
            // the device profile is VS Code's wap.deviceProfile, not the browser's own
            if (got.deviceProfile) { setDeviceProfile(got.deviceProfile); }
            delete got.deviceProfile;
            this.settings = Object.assign({}, DEFAULT_SETTINGS, got);
            this.applyTransport();
            void this.context.globalState.update(SETTINGS_KEY, this.settings);
            this.postSettings();
            return;
        }
        case 'setDeviceProfile': setDeviceProfile(String(m.profile)); return;
        case 'clearCookies': this.post({ type: 'cookiesCleared', count: this.session.cookies.clear() }); return;
        case 'certificateAnswer': {
            const done = this.asking.get(Number(m.id));
            if (done) { this.asking.delete(Number(m.id)); done(m.accept === true); }
            return;
        }
        }
    }

    /** Through the session: http and https only (a gateway takes either). */
    private fetch(req: FetchRequest): Promise<FetchResult> {
        const scheme = lowerAscii(req.url.substring(0, Math.max(0, req.url.indexOf(':'))));
        if (scheme !== 'http' && scheme !== 'https') {
            return Promise.reject(new Error(`The WAP Browser opens http: and https: URLs, not ${scheme || 'this'}`));
        }
        return this.session.fetch(req);
    }

    /** The visited list: each deck or page once it is shown. */
    private visited(state: { url: string; title: string; refused: boolean }): void {
        if (!state || !state.url || state.refused || state.url === this.lastUrl) { return; }
        this.lastUrl = state.url;
        this.visits.push({ url: state.url, title: state.title || state.url, date: new Date().toISOString() });
        if (this.visits.length > 200) { this.visits.shift(); }
    }

    private defaultFolder(): string {
        const f = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
        return f ? f.uri.fsPath : os.homedir();
    }

    private record(file: string): Download {
        const d = { name: path.basename(file), path: file, size: fs.statSync(file).size, date: new Date().toISOString() };
        this.downloads.push(d);
        return d;
    }

    /** A reply the browser cannot show: offered to save; a WTLS CA certificate offered to trust. */
    private async download(res: FetchResult): Promise<void> {
        if (mediaType(res.contentType) === CA_CERT_TYPE) { this.status(await offerCa(res.body)); return; }
        const name = baseName(res.url) || 'download';
        const to = await vscode.window.showSaveDialog({ defaultUri: vscode.Uri.file(path.join(this.defaultFolder(), name)), filters: { 'All Files': ['*'] } });
        if (!to) { this.status(`Not saved: ${name}`); return; }
        try {
            fs.writeFileSync(to.fsPath, res.body);
            this.status(`Downloaded: ${this.record(to.fsPath).name}`);
        } catch (e) {
            this.status(`Download failed: ${e instanceof Error ? e.message : String(e)}`, true);
        }
    }

    /**
     * Save Page: the deck (as WML text, under the name the user gives it) and
     * what it uses beside it (its images, the units its tasks call; a .wmls
     * that is only served compiled is saved as the .wmlsc), with the
     * references rewritten to the saved names.
     */
    private async savePage(): Promise<void> {
        const deck = this.deck;
        if (!deck) { this.status('No page loaded'); return; }
        let suggested = baseName(deck.url) || 'index.wml';
        if (lowerAscii(suggested).substring(suggested.length - 5) === '.wmlc') { suggested = suggested.substring(0, suggested.length - 1); }
        if (lowerAscii(path.extname(suggested)) !== '.wml') { suggested += '.wml'; }
        // A Save dialog, not a folder picker: a folder picker's button can
        // show as "Open" whatever label it is given (as on GNOME).
        const to = await vscode.window.showSaveDialog({
            title: 'Save Page', saveLabel: 'Save Page',
            defaultUri: vscode.Uri.file(path.join(this.defaultFolder(), suggested)),
            filters: { 'WML deck': ['wml'], 'All Files': ['*'] },
        });
        if (!to) { return; }
        const dir = path.dirname(to.fsPath);
        const name = path.basename(to.fsPath);
        this.status('Saving page…');
        try {
            const refs = deckResources(deck.source);
            const saved = new Map<string, string>();
            for (const r of refs) {
                const abs = resolveUrl(deck.url, r.url);
                if (saved.has(abs)) { continue; }
                try {
                    const res = await this.session.fetch({ url: abs, method: 'GET' });
                    if (res.status !== 200) { continue; }
                    const local = baseName(res.url) || `resource_${saved.size}`;
                    fs.writeFileSync(path.join(dir, local), res.body);
                    saved.set(abs, local);
                } catch { /* a resource that cannot be fetched is left as written */ }
            }
            let text = deck.source;
            for (const r of refs.slice().sort((a, b) => b.start - a.start)) {
                const local = saved.get(resolveUrl(deck.url, r.url));
                if (local) { text = text.substring(0, r.start) + local + text.substring(r.end); }
            }
            const file = path.join(dir, name);
            fs.writeFileSync(file, text, 'utf8');
            this.record(file);
            this.status(`Saved: ${name} + ${saved.size} resource${saved.size === 1 ? '' : 's'}`);
        } catch (e) {
            this.status(`Save page failed: ${e instanceof Error ? e.message : String(e)}`, true);
        }
    }

    /** Save Image As: the image as served (a WBMP as its bytes), or a data: URI's bytes. */
    private async saveImage(src: string, dataUri: string): Promise<void> {
        try {
            let bytes: Uint8Array;
            let ext = 'png';
            let name = 'image';
            if (src) {
                const res = await this.session.fetch({ url: src, method: 'GET', fallback: false });
                if (res.status !== 200) { this.status(`Save failed: HTTP ${res.status}`, true); return; }
                bytes = res.body;
                const t = mediaType(res.contentType);
                ext = t.indexOf('wbmp') >= 0 ? 'wbmp' : t.indexOf('gif') >= 0 ? 'gif' : t.indexOf('jpeg') >= 0 ? 'jpg' : t.indexOf('bmp') >= 0 ? 'bmp' : 'png';
                const b = baseName(src);
                if (b) { name = b.indexOf('.') > 0 ? b.substring(0, b.lastIndexOf('.')) : b; }
            } else {
                const comma = dataUri.indexOf(',');
                const head = dataUri.substring(5, comma);
                if (dataUri.indexOf('data:') !== 0 || comma < 0 || head.indexOf(';base64') < 0) { this.status('Invalid image data', true); return; }
                bytes = new Uint8Array(Buffer.from(dataUri.substring(comma + 1), 'base64'));
                const t = head.substring(0, head.indexOf(';'));
                ext = t.indexOf('bmp') >= 0 ? 'bmp' : t.indexOf('gif') >= 0 ? 'gif' : t.indexOf('jpeg') >= 0 ? 'jpg' : 'png';
            }
            const to = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(path.join(this.defaultFolder(), `${name}.${ext}`)),
                filters: { 'Images': ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'wbmp'], 'All Files': ['*'] },
            });
            if (!to) { return; }
            fs.writeFileSync(to.fsPath, bytes);
            this.status(`Saved: ${this.record(to.fsPath).name}`);
        } catch (e) {
            this.status(`Save failed: ${e instanceof Error ? e.message : String(e)}`, true);
        }
    }

    dispose(): void {
        WapBrowserPanel.current = undefined;
        for (const done of Array.from(this.asking.values())) { done(false); }
        this.asking.clear();
        if (this.gateway) { this.gateway.close(); }
        this.listeners.length = 0;
        while (this.disposables.length) { const d = this.disposables.pop(); if (d) { d.dispose(); } }
        this.panel.dispose();
    }
}
