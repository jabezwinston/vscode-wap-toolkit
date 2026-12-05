/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 20-Mar-2026
 *
 * The WML preview page: a phone (or a plain screen) running the deck with
 * the one runtime, a toolbar with the deck's cards and the Phone / Plain
 * switch, and a status line. Two hosts serve it:
 *
 *   vscode  a VS Code webview: the extension host fetches (workspace files,
 *           and the network through the session), and a debugger can
 *           attach over postMessage
 *   http    the external-browser preview: the preview server the page
 *           came from serves the files raw
 *
 * The page (src/node/previewPage.ts) holds the markup; this wires it.
 */

import { fileName } from '../core/wml/content';
import { byId, clear, el, on, setText } from './dom';
import { debugAgent } from './debugAgent';
import { Listen, messageHost, Post, xhrHost } from './hosts';
import { drawMemory, memoryReport, memorySummary } from './memory';
import { PageHost, Runtime, RuntimeState } from './runtime';
import { DEFAULT_PROFILE } from '../core/memory/profiles';

export interface PreviewOptions {
    mode: 'vscode' | 'http';
    url: string;
    phone: boolean;
    /** The device profile the Memory drawer measures against (VS Code: wap.deviceProfile). */
    profile?: string;
}

interface VsCodeApi { postMessage(msg: unknown): void; }

function title(url: string): string { return fileName(url, true) || url; }

export function preview(opts: PreviewOptions): Runtime {
    let post: Post = () => { /* no host */ };
    let listen: Listen = () => { /* no host */ };
    let host: PageHost;
    if (opts.mode === 'vscode') {
        const acquire = (window as unknown as { acquireVsCodeApi?(): VsCodeApi }).acquireVsCodeApi;
        const api = acquire ? acquire() : null;
        post = (msg) => { if (api) { api.postMessage(msg); } };
        listen = (fn) => { on(window, 'message', (e) => { const d = (e as MessageEvent).data; if (d && d.type) { fn(d); } }); };
        host = messageHost(post, listen);
        // The deck is open in the editor beside the preview: a refusal has no View source.
        delete host.viewSource;
    } else {
        host = xhrHost();
    }
    const agent = opts.mode === 'vscode' ? debugAgent(post, listen) : null;
    if (agent) { host.debugger = agent; }
    const screen = byId('phone-screen')!;
    const baseChange = host.onChange;
    host.onChange = (state: RuntimeState) => {
        if (baseChange) { baseChange(state); }
        drawToolbar(state);
        drawMemoryBadge();
        if (opts.mode === 'http' && state.url && window.history && window.history.replaceState) {
            try { window.history.replaceState(null, '', state.url); } catch (e) { /* another origin */ }
        }
    };
    const rt = new Runtime({ screen, host });
    if (agent) { agent.setWmlVars(() => rt.ua.inspect().vars); }

    const setPhone = (phone: boolean): void => {
        const stage = byId('preview-stage');
        if (stage) { stage.className = 'preview-stage' + (phone ? '' : ' plain'); }
        const buttons = byId('frame-switch');
        if (buttons) {
            const b = buttons.getElementsByTagName('button');
            for (let i = 0; i < b.length; i++) { b[i].setAttribute('aria-pressed', String((b[i].getAttribute('data-phone') === 'true') === phone)); }
        }
    };
    setPhone(opts.phone);
    const sw = byId('frame-switch');
    if (sw) {
        const b = sw.getElementsByTagName('button');
        for (let i = 0; i < b.length; i++) {
            const phone = b[i].getAttribute('data-phone') === 'true';
            on(b[i], 'click', () => {
                setPhone(phone);
                post({ type: 'setPhoneFrame', show: phone });
            });
        }
    }

    // ── memory: a badge in the toolbar, the report in a drawer under it ──

    let profileId = opts.profile || DEFAULT_PROFILE;
    let drawerOpen = false;
    const badge = byId('memory-badge');
    const drawer = byId('memory-drawer');
    function drawMemoryBadge(): void {
        if (!badge || !rt) { return; }                   // a change while the runtime is being made
        const sections = memoryReport(rt, profileId);
        const sum = memorySummary(sections);
        setText(badge, sum.text + (sum.over.length ? ` · ${sum.over.length} past ${profileId}` : ''));
        badge.className = 'memory-badge' + (sum.over.length ? ' over' : '');
        badge.title = sum.over.length ? 'Past the device profile: ' + sum.over.map((r) => r.label).join(', ') : `Memory against ${profileId}`;
        if (drawerOpen && drawer) {
            drawMemory(drawer, sections, profileId, (id) => {
                profileId = id;
                post({ type: 'setDeviceProfile', profile: id });
                drawMemoryBadge();
            });
        }
    }
    if (badge) {
        on(badge, 'click', () => {
            drawerOpen = !drawerOpen;
            badge.setAttribute('aria-expanded', String(drawerOpen));
            if (drawer) { drawer.style.display = drawerOpen ? 'block' : 'none'; }
            drawMemoryBadge();
        });
    }

    function drawToolbar(state: RuntimeState): void {
        if (state.url) { setText(byId('toolbar-title'), title(state.url)); }
        const tabs = byId('card-tabs');
        if (!tabs) { return; }
        clear(tabs);
        for (const c of state.cards) {
            if (!c.id) { continue; }
            const b = el('button', '', '#' + c.id) as HTMLButtonElement;
            b.type = 'button';
            b.title = c.title;
            b.setAttribute('aria-pressed', String(c.id === state.card));
            on(b, 'click', () => { rt.goToCard(c.id); });
            tabs.appendChild(b);
        }
    }

    listen((msg) => {
        if (msg.type === 'open') { rt.open(String(msg.url)); }
        else if (msg.type === 'reload') { rt.reload(); }
        else if (msg.type === 'phone') { setPhone(!!msg.show); }
        else if (msg.type === 'deviceProfile') { profileId = String(msg.profile || DEFAULT_PROFILE); drawMemoryBadge(); }
    });
    rt.open(opts.url || window.location.href);
    return rt;
}
