/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 09-Apr-2026
 *
 * The WAP Browser page: the chrome (chrome.html) around the runtime, in a
 * VS Code webview whose extension host runs the session (HTTP, or WSP
 * through a gateway) and keeps the history, downloads, cookies and
 * settings. The globals chrome.html's onclick attributes name are defined
 * here, as WAP-Browser-Android's ui.js knows them; a Content Security
 * Policy forbids inline handlers in VS Code, so the same globals are bound
 * to those buttons here.
 */

import { hasScheme } from '../core/util/url';
import { DialogRequest } from '../core/wmls/lib';
import { byId, clear, el, KEY, on, setText, withData } from './dom';
import { debugAgent } from './debugAgent';
import { Listen, messageHost, Post } from './hosts';
import { drawMemory, memoryReport } from './memory';
import { PageHost, Runtime, RuntimeState } from './runtime';
import { DEFAULT_PROFILE } from '../core/memory/profiles';

export interface BrowserSettings {
    transport: 'http' | 'wsp';
    gatewayHost: string;
    gatewayPort: number;
    wspCoPort: number;
    /** The gateway's WTLS ports (WAP-261): connectionless, sessions. */
    wtlsPort: number;
    wtlsCoPort: number;
    /** The Security switch: every gateway request over WTLS, not only https://. */
    secure: boolean;
    screenWidth: number;
    screenHeight: number;
    /** The device profile Page info measures against (core/memory/profiles; VS Code: wap.deviceProfile). */
    deviceProfile?: string;
}

export interface BrowserOptions {
    /** A URL to open at once. */
    url?: string;
    /**
     * What the page's own host does in place of the message host's: the
     * Android app runs the session in the page (fetch), saves downloads
     * itself, and shows refused content and failures on its own pages
     * (onContent, onError). onChange is called besides the chrome's own.
     */
    host?: Partial<PageHost>;
    /** Refuse invalid decks (default true): the Android app leaves it to a setting (UaOptions.strict). */
    strict?: boolean;
}

/** The options of chrome.html's dialog (WAP-Browser-Android's ui.js asks with these). */
interface DialogOptions { def?: string; okLabel?: string; cancelLabel?: string }

interface Download { name: string; path: string; size: number; date: string }
interface Visit { url: string; title: string; date: string }
interface VsCodeApi { postMessage(msg: unknown): void; }

type Globals = { [name: string]: unknown };

function formatSize(n: number): string {
    if (n < 1024) { return n + ' B'; }
    if (n < 1048576) { return (n / 1024).toFixed(1) + ' KB'; }
    return (n / 1048576).toFixed(1) + ' MB';
}

function visible(id: string, yes: boolean): void {
    const e = byId(id);
    if (!e) { return; }
    if (yes) { e.classList.add('visible'); } else { e.classList.remove('visible'); }
}

function isOpen(id: string): boolean {
    const e = byId(id);
    return !!e && e.classList.contains('visible');
}

function inputValue(id: string): string {
    const e = byId(id) as HTMLInputElement | null;
    return e ? e.value : '';
}

function setInput(id: string, v: string | number): void {
    const e = byId(id) as HTMLInputElement | null;
    if (e) { e.value = String(v); }
}

export function browser(opts: BrowserOptions = {}): Runtime {
    const acquire = (window as unknown as { acquireVsCodeApi?(): VsCodeApi }).acquireVsCodeApi;
    const api = acquire ? acquire() : null;
    const post: Post = (msg) => { if (api) { api.postMessage(msg); } };
    const listen: Listen = (fn) => { on(window, 'message', (e) => { const d = (e as MessageEvent).data; if (d && d.type) { fn(d); } }); };
    const g = window as unknown as Globals;

    const host = messageHost(post, listen);
    const agent = debugAgent(post, listen);
    host.debugger = agent;
    const own = opts.host || {};
    for (const k of Object.keys(own)) {
        if (k !== 'onChange') { (host as unknown as Globals)[k] = (own as unknown as Globals)[k]; }
    }
    const urlInput = byId('url-input') as HTMLInputElement | null;
    // The address bar follows the page: a refused deck's URL while its panel
    // is up, and the page's again once the panel is dismissed.
    let shown = '';
    const baseChange = host.onChange;
    host.onChange = (state: RuntimeState) => {
        if (baseChange) { baseChange(state); }
        if (own.onChange) { own.onChange(state); }
        const back = byId('btn-back') as HTMLButtonElement | null;
        if (back) { back.disabled = state.history < 2 && !state.refused; }
        const url = state.refusedUrl || state.url;
        if (url !== shown) {
            shown = url;
            if (urlInput && document.activeElement !== urlInput && url) { urlInput.value = url; }
        }
    };
    const rt = new Runtime({ screen: byId('phone-screen')!, host, strict: opts.strict });
    agent.setWmlVars(() => rt.ua.inspect().vars);

    // ── status ───────────────────────────────────────────────────────────

    const setStatus = (msg: string, isError?: boolean): void => {
        const bar = byId('status-bar');
        if (!bar) { return; }
        setText(bar, msg);
        if (isError) { bar.classList.add('error'); } else { bar.classList.remove('error'); }
    };

    // ── navigation ───────────────────────────────────────────────────────

    /** The address bar: a URL without a scheme is http (WML 1.3: 10.4: a new context). */
    const doNavigate = (): void => {
        if (!urlInput) { return; }
        let url = urlInput.value.trim();
        if (!url) { return; }
        if (!hasScheme(url)) { url = 'http://' + url; urlInput.value = url; }
        closePanels();
        rt.open(url);
    };

    const closePanels = (): boolean => {
        let closed = false;
        for (const id of ['browser-menu', 'history-overlay', 'downloads-overlay', 'settings-overlay', 'pageinfo-overlay']) {
            if (isOpen(id)) { visible(id, false); closed = true; }
        }
        const ctx = byId('img-context-menu');
        if (ctx && ctx.style.display === 'block') { ctx.style.display = 'none'; closed = true; }
        return closed;
    };

    /** Back closes a panel or menu first, then goes back a card (WML 1.3: 12.5.2). */
    const doBack = (): void => {
        if (closePanels()) { return; }
        if (!rt.back()) { setStatus('Nothing to go back to'); }
    };

    on(urlInput || document, 'keydown', (e) => {
        if ((e as KeyboardEvent).keyCode === KEY.ENTER && e.target === urlInput) { e.preventDefault(); doNavigate(); }
    });

    // ── menu ─────────────────────────────────────────────────────────────

    const toggleMenu = (): void => { visible('browser-menu', !isOpen('browser-menu')); };
    on(document, 'click', (e) => {
        const menu = byId('browser-menu');
        const btn = byId('btn-menu');
        if (menu && btn && isOpen('browser-menu') && !menu.contains(e.target as Node) && !btn.contains(e.target as Node)) {
            visible('browser-menu', false);
        }
        const ctx = byId('img-context-menu');
        if (ctx && ctx.style.display === 'block' && !ctx.contains(e.target as Node)) { ctx.style.display = 'none'; }
    });
    const menuThen = (fn: () => void) => (): void => { visible('browser-menu', false); fn(); };

    const doSavePage = menuThen(() => { post({ type: 'savePage' }); });
    const doClearCookies = menuThen(() => { post({ type: 'clearCookies' }); });

    on(document, 'keydown', (e) => {
        const k = e as KeyboardEvent;
        if (!(k.ctrlKey || k.metaKey)) { return; }
        if (k.keyCode === 83) { k.preventDefault(); doSavePage(); }            // Ctrl+S
        if (k.keyCode === 72) { k.preventDefault(); doShowHistory(); }         // Ctrl+H
    });

    // ── images: Save Image As ────────────────────────────────────────────

    const ctxMenu = byId('img-context-menu');
    let ctxTarget: HTMLImageElement | null = null;
    Object.defineProperty(g, '_ctxTarget', { configurable: true, get: () => ctxTarget, set: (v) => { ctxTarget = v; } });
    on(document, 'contextmenu', (e) => {
        const t = e.target as HTMLElement;
        if (!ctxMenu) { return; }
        if (!t || t.tagName !== 'IMG' || !t.classList.contains('wml-img')) { ctxMenu.style.display = 'none'; return; }
        e.preventDefault();
        ctxTarget = t as HTMLImageElement;
        const m = e as MouseEvent;
        ctxMenu.style.left = m.clientX + 'px';
        ctxMenu.style.top = m.clientY + 'px';
        ctxMenu.style.display = 'block';
        const r = ctxMenu.getBoundingClientRect();
        if (r.right > window.innerWidth) { ctxMenu.style.left = (window.innerWidth - r.width - 4) + 'px'; }
        if (r.bottom > window.innerHeight) { ctxMenu.style.top = (window.innerHeight - r.height - 4) + 'px'; }
    });
    /** The picture's own URL (a WBMP is shown converted; its bytes are saved as served). */
    const doSaveImageAs = (): void => {
        if (ctxMenu) { ctxMenu.style.display = 'none'; }
        const img = ctxTarget;
        ctxTarget = null;
        if (!img) { return; }
        const span = withData(img, 'image');
        const v = rt.ua.view();
        const k = span ? Number(span.getAttribute('data-image')) : -1;
        const url = v && k >= 0 && v.images[k] ? v.images[k].url : '';
        const src = img.getAttribute('src') || '';
        // An inline picture's URL is its data: URI: the data itself, nothing to fetch.
        if (url && url.substring(0, 5).toLowerCase() !== 'data:') { post({ type: 'saveImage', src: url, dataUri: '' }); return; }
        post({ type: 'saveImage', src: '', dataUri: url || src });
    };

    // ── downloads ────────────────────────────────────────────────────────

    const doShowDownloads = menuThen(() => { visible('downloads-overlay', true); post({ type: 'getDownloads' }); });
    const doCloseDownloads = (): void => { visible('downloads-overlay', false); };
    const doClearDownloads = (): void => { post({ type: 'clearDownloads' }); };
    const doOpenDownload = (path: string): void => { post({ type: 'openDownload', path }); };
    const doRevealDownload = (path: string): void => { post({ type: 'revealDownload', path }); };
    const drawDownloads = (list: Download[]): void => {
        const box = byId('downloads-list');
        if (!box) { return; }
        clear(box);
        if (!list || !list.length) { box.appendChild(el('div', 'panel-empty', 'No downloads yet.')); return; }
        for (let i = list.length - 1; i >= 0; i--) {
            const d = list[i];
            const row = el('div', 'panel-item');
            const info = el('div', 'item-info');
            info.appendChild(el('span', 'item-name', d.name));
            info.appendChild(el('span', 'item-meta', formatSize(d.size) + ' • ' + new Date(d.date).toLocaleString()));
            const actions = el('div', 'item-actions');
            const open = el('button', 'dialog-btn', 'Open') as HTMLButtonElement;
            const reveal = el('button', 'dialog-btn', 'Reveal') as HTMLButtonElement;
            open.type = reveal.type = 'button';
            reveal.title = 'Show in folder';
            on(open, 'click', () => { doOpenDownload(d.path); });
            on(reveal, 'click', () => { doRevealDownload(d.path); });
            actions.appendChild(open);
            actions.appendChild(reveal);
            row.appendChild(info);
            row.appendChild(actions);
            box.appendChild(row);
        }
    };

    // ── history ──────────────────────────────────────────────────────────

    const doShowHistory = (): void => { visible('browser-menu', false); visible('history-overlay', true); post({ type: 'getHistory' }); };
    const doCloseHistory = (): void => { visible('history-overlay', false); };
    const doClearHistory = (): void => { post({ type: 'clearHistory' }); };
    const doNavigateFromHistory = (url: string): void => {
        visible('history-overlay', false);
        if (urlInput) { urlInput.value = url; }
        rt.open(url);
    };
    const drawHistory = (list: Visit[]): void => {
        const box = byId('history-list');
        if (!box) { return; }
        clear(box);
        if (!list || !list.length) { box.appendChild(el('div', 'panel-empty', 'No history yet.')); return; }
        for (let i = list.length - 1; i >= 0; i--) {
            const h = list[i];
            const row = el('div', 'panel-item history-item');
            const info = el('div', 'item-info');
            info.appendChild(el('span', 'item-name', h.title || h.url));
            info.appendChild(el('span', 'item-meta', h.url));
            info.appendChild(el('span', 'item-meta', new Date(h.date).toLocaleString()));
            row.appendChild(info);
            on(row, 'click', () => { doNavigateFromHistory(h.url); });
            box.appendChild(row);
        }
    };

    // ── page info ────────────────────────────────────────────────────────

    let profileId = DEFAULT_PROFILE;
    /** What is on screen: where it came from, what it is, how it came, and its memory against a device profile. */
    const drawPageInfo = (): void => {
        const box = byId('pageinfo-list');
        if (!box) { return; }
        clear(box);
        const ua = rt.ua;
        const s = ua.inspect();
        const facts: Array<[string, string]> = [['Address', s.url || 'None']];
        if (ua.refused) {
            facts.push(['Type', ua.refused.kind === 'deck' ? 'WML deck, refused: not valid WML' : 'WMLScript, refused: compile errors']);
        } else if (ua.page) {
            facts.push(['Type', ua.page.kind === 'html' ? 'HTML page (not WML)' : ua.page.kind === 'text' ? 'Text (not WML)' : 'Image']);
        } else if (ua.deck) {
            const d = ua.deck;
            facts.push(['Type', 'WML deck' + (d.wbxml ? ', compiled (WBXML)' : ', text') + (d.fallback ? ', the compiled fallback (not WAP)' : '') +
                (d.nonConformant ? ', not conformant (shown anyway)' : '')]);
            facts.push(['Size', formatSize(d.bytes)]);
            facts.push(['Cards', String(d.deck.cards.length)]);
        }
        const sec = ua.secure;
        facts.push(['Connection', sec ? `Secure (${sec.protocol}${sec.suite ? ' ' + sec.suite : ''})` +
            (sec.verified ? (sec.server ? ', ' + sec.server : '') : ', server not verified') :
            s.url.substring(0, 5) === 'file:' ? 'A file' : 'Not encrypted']);
        const table = el('table', 'pageinfo-facts');
        for (const [k, v] of facts) {
            const tr = el('tr');
            tr.appendChild(el('th', '', k));
            tr.appendChild(el('td', '', v));
            table.appendChild(tr);
        }
        box.appendChild(table);
        const mem = el('div', 'pageinfo-memory');
        box.appendChild(mem);
        drawMemory(mem, memoryReport(rt, profileId), profileId, (id) => {
            profileId = id;
            post({ type: 'setDeviceProfile', profile: id });
            drawPageInfo();
        });
    };
    const doShowPageInfo = menuThen(() => { drawPageInfo(); visible('pageinfo-overlay', true); });
    const doClosePageInfo = (): void => { visible('pageinfo-overlay', false); };

    // ── settings ─────────────────────────────────────────────────────────

    const toggleWspFields = (): void => {
        const s = byId('wsp-settings');
        if (s) { s.style.display = inputValue('setting-transport') === 'wsp' ? 'block' : 'none'; }
    };
    const transport = byId('setting-transport');
    if (transport) { on(transport, 'change', toggleWspFields); }
    const applyScreenSize = (width: number, height: number): void => {
        const frame = document.querySelector('.wap-phone-frame') as HTMLElement | null;
        const screen = byId('phone-screen');
        if (frame) { frame.style.width = width + 'px'; }
        if (screen) { screen.style.height = height + 'px'; }
    };
    const populateSettings = (s: BrowserSettings): void => {
        setInput('setting-transport', s.transport);
        setInput('setting-gatewayHost', s.gatewayHost);
        setInput('setting-gatewayPort', s.gatewayPort);
        setInput('setting-wspCoPort', s.wspCoPort);
        setInput('setting-wtlsPort', s.wtlsPort || 9202);
        setInput('setting-wtlsCoPort', s.wtlsCoPort || 9203);
        setInput('setting-secure', s.secure ? 'on' : 'off');
        setInput('setting-screenWidth', s.screenWidth);
        setInput('setting-screenHeight', s.screenHeight);
        if (s.deviceProfile) { profileId = s.deviceProfile; }
        toggleWspFields();
        applyScreenSize(s.screenWidth, s.screenHeight);
    };
    const doShowSettings = menuThen(() => { visible('settings-overlay', true); post({ type: 'getSettings' }); });
    const doCloseSettings = (): void => { visible('settings-overlay', false); };
    const num = (id: string, dflt: number): number => { const n = parseInt(inputValue(id), 10); return n > 0 ? n : dflt; };
    const doSaveSettings = (): void => {
        const s: BrowserSettings = {
            transport: inputValue('setting-transport') === 'wsp' ? 'wsp' : 'http',
            gatewayHost: inputValue('setting-gatewayHost').trim() || '127.0.0.1',
            gatewayPort: num('setting-gatewayPort', 9200),
            wspCoPort: num('setting-wspCoPort', 9201),
            wtlsPort: num('setting-wtlsPort', 9202),
            wtlsCoPort: num('setting-wtlsCoPort', 9203),
            secure: inputValue('setting-secure') === 'on',
            screenWidth: num('setting-screenWidth', 280),
            screenHeight: num('setting-screenHeight', 380),
            deviceProfile: profileId,
        };
        post({ type: 'updateSettings', settings: s });
        applyScreenSize(s.screenWidth, s.screenHeight);
        visible('settings-overlay', false);
        setStatus('Settings updated');
    };

    // ── the globals chrome.html and ui.js call ───────────────────────────

    const globals: Globals = {
        doNavigate, doBack, doRefresh: () => { rt.reload(); }, doDebug: () => { post({ type: 'debug' }); },
        toggleMenu, doSavePage, doClearCookies, doSaveImageAs,
        doShowDownloads, doCloseDownloads, doClearDownloads, doOpenDownload, doRevealDownload,
        doShowHistory, doCloseHistory, doClearHistory, doNavigateFromHistory,
        doShowSettings, doCloseSettings, doSaveSettings, applyScreenSize, setStatus, doShowPageInfo, doClosePageInfo,
        wmlSoftkeyLeft: () => { rt.softkeyLeft(); },
        wmlSoftkeyRight: () => { rt.softkeyRight(); },
        /** A dialog of the chrome's: prompt (Cancel gives the default), confirm or alert. */
        wmlShowDialog: (type: DialogRequest['type'], message: string, o?: DialogOptions) => {
            const d = o || {};
            return rt.showDialog({ type, message: String(message), defaultInput: d.def, ok: d.okLabel, cancel: d.cancelLabel })
                .then((v) => (type === 'prompt' && v === null ? d.def || '' : v));
        },
    };
    for (const k of Object.keys(globals)) { g[k] = globals[k]; }
    Object.defineProperty(g, 'currentUrl', {
        configurable: true,
        get: () => rt.state().url,
        set: (v: string) => { if (urlInput) { urlInput.value = v; } },
    });
    bindInlineHandlers(g);

    listen((msg) => {
        switch (msg.type) {
        case 'open': rt.open(String(msg.url)); break;
        case 'settingsData': populateSettings(msg.settings as BrowserSettings); break;
        case 'historyList': drawHistory(msg.history as Visit[]); break;
        case 'downloadsList': drawDownloads(msg.downloads as Download[]); break;
        case 'cookiesCleared': setStatus(`Cleared ${msg.count} cookie${msg.count === 1 ? '' : 's'}`); break;
        case 'status': setStatus(String(msg.message), !!msg.error); break;
        // WTLS: a server that cannot be verified, put to the user (the session asks from the extension host)
        case 'confirmCertificate':
            rt.showDialog({ type: 'confirm', message: String(msg.message), ok: 'Continue', cancel: 'Cancel' })
                .then((yes) => { post({ type: 'certificateAnswer', id: msg.id, accept: yes === true }); });
            break;
        case 'debugState': {
            const b = byId('btn-debug');
            if (b) {
                if (msg.active) { b.classList.add('active'); } else { b.classList.remove('active'); }
                b.title = msg.active ? 'Debugging WMLScript' : 'Debug WMLScript';
            }
            break;
        }
        }
    });
    post({ type: 'getSettings' });
    if (opts.url) { rt.open(opts.url); }
    return rt;
}

/**
 * The buttons chrome.html wires with onclick="name()": under a Content
 * Security Policy those attributes never run, so each is replaced by a
 * listener calling the same global.
 */
function bindInlineHandlers(g: Globals): void {
    const all = document.querySelectorAll('[onclick]');
    for (let i = 0; i < all.length; i++) {
        const node = all[i] as HTMLElement;
        const code = node.getAttribute('onclick') || '';
        const paren = code.indexOf('(');
        const name = (paren < 0 ? code : code.substring(0, paren)).trim();
        if (typeof g[name] !== 'function') { continue; }
        node.removeAttribute('onclick');
        on(node, 'click', () => { (g[name] as () => void)(); });
    }
}
