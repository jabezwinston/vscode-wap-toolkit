/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 20-Mar-2026
 *
 * The page runtime: the user agent (core/wml/ua) drawn into a page, with
 * the phone around it: title, softkeys and their menu, the select picker,
 * WMLScript dialogs, the status line, the refusal panel, keys. A host
 * (the VS Code preview, the external preview, the WAP Browser, the
 * Android app) gives it a screen element and a PageHost; the chrome
 * elements are found by their ids when the page has them:
 *
 *   card-title  status-bar  softkey-left  softkey-right  softkey-menu
 *   softkey-overlay  dialog-overlay  dialog-message  dialog-input
 *   dialog-ok  dialog-cancel
 */

import { RUNTIME_API } from '../core/runtimeInfo';
import { diagnosticParts, LineIndex } from '../core/util/diag';
import { DialogRequest } from '../core/wmls/lib';
import { FetchRequest, FetchResult, SecureInfo } from '../core/net/session';
import { ContentKind } from '../core/wml/content';
import { ScriptDebugger, UserAgent } from '../core/wml/ua';
import { View, ViewOption } from '../core/wml/view';
import { add, byId, clear, el, KEY, on, setText, show, withData } from './dom';
import { renderBody, selectLabel, updateImages } from './render';

export interface PageHost {
    fetch(req: FetchRequest): Promise<FetchResult>;
    download?(res: FetchResult): void;
    /** "View source" of a refused deck or script. */
    viewSource?(url: string, source: string): void;
    /** After every change: the host's own chrome (a toolbar, an address bar) follows. */
    onChange?(state: RuntimeState): void;
    onConsole?(text: string): void;
    onDeckLoaded?(url: string, source: string): void;
    /** A reply about to be shown: false, or the reason, refuses it (UaHost.onContent). */
    onContent?(res: FetchResult, kind: ContentKind): boolean | string;
    /** A failed task: true when the host shows it itself (UaHost.onError). */
    onError?(message: string, url: string): boolean;
    debugger?: ScriptDebugger;
    random?(): number;
}

export interface RuntimeOptions {
    screen: HTMLElement;
    host: PageHost;
    /** Refuse invalid decks (default true; UaOptions.strict). */
    strict?: boolean;
}

export interface RuntimeState {
    url: string;
    card: string;
    title: string;
    status: string;
    error: boolean;
    cards: Array<{ id: string; title: string }>;
    history: number;
    refused: boolean;
    /** The refused deck's or script's URL while its panel is up; '' otherwise. */
    refusedUrl: string;
    nonConformant: boolean;
    page: string;
    /** Replies shown so far: it moves when a deck, a page or a refusal arrives. */
    loads: number;
    /** What is on screen came over WTLS ("WTLS") or TLS ("TLS"); '' in the clear. */
    secure: string;
}

/** The runtime's version of the host interface (src/core/runtimeInfo.ts). */
export const API = RUNTIME_API;

export class Runtime {
    readonly ua: UserAgent;
    private readonly screen: HTMLElement;
    private readonly host: PageHost;
    private lastView: View | null = null;
    private cardBody: HTMLElement | null = null;
    private picker: HTMLElement | null = null;
    private dialogDone: ((ok: boolean) => void) | null = null;
    /** The user agent's status last drawn in #status-bar. */
    private shownStatus: { text: string; error: boolean } | null = null;

    constructor(opts: RuntimeOptions) {
        this.screen = opts.screen;
        this.host = opts.host;
        const self = this;
        this.ua = new UserAgent({
            fetch: (req) => this.host.fetch(req),
            clock: {
                now: () => new Date().getTime(),
                setTimeout: (fn, ms) => window.setTimeout(fn, ms),
                clearTimeout: (h) => { window.clearTimeout(h as number); },
            },
            download: (res) => { if (self.host.download) { self.host.download(res); } },
            dialog: (req) => this.showDialog(req),
            onUpdate: () => this.update(),
            onConsole: (t) => { if (self.host.onConsole) { self.host.onConsole(t); } },
            onDeckLoaded: (u, s) => { if (self.host.onDeckLoaded) { self.host.onDeckLoaded(u, s); } },
            onContent: (res, kind) => (self.host.onContent ? self.host.onContent(res, kind) : true),
            onError: (message, url) => !!self.host.onError && self.host.onError(message, url) === true,
            random: this.host.random,
            debugger: this.host.debugger,
        }, { strict: opts.strict !== false });
        this.wireChrome();
        this.update();
    }

    // ── actions for the host ─────────────────────────────────────────────

    open(url: string): void { this.ua.open(url); }
    /** Back: an open picker or softkey menu closes; else back a card (WML 1.3: 9.5.2). */
    back(): boolean { return this.closeOverlays() || this.ua.back(); }
    reload(): void { this.ua.reload(); }
    showAnyway(): void { this.ua.showAnyway(); }
    /** Conformance checking on or off, from the next page (UaOptions.strict). */
    setStrict(on: boolean): void { this.ua.setStrict(on); }
    /** Nothing shown, no context (UserAgent.reset). */
    reset(): void { this.closeOverlays(); this.ua.reset(); }

    /** Go to a card of the deck on screen, as a link to "#id" would. */
    goToCard(id: string): void {
        this.ua.runTask({
            kind: 'go', href: '#' + id, method: 'get', sendreferer: false, acceptCharset: '', noCache: false,
            enctype: 'application/x-www-form-urlencoded', postfields: [], setvars: [],
        });
    }

    softkeyLeft(): void {
        if (this.ua.refused) { this.ua.softkey('left'); return; }
        const v = this.ua.view();
        if (!v) { return; }
        const left = v.dos.filter((d) => d.type !== 'prev');
        if (left.length === 1) { this.ua.runDo(left[0].index); return; }
        if (left.length > 1) { this.openMenu(left); }
    }

    softkeyRight(): void {
        this.closeMenu();
        this.ua.softkey('right');
    }

    state(): RuntimeState {
        const s = this.ua.inspect();
        const cards = this.ua.deck && !this.ua.page
            ? this.ua.deck.deck.cards.map((c) => ({ id: c.id, title: c.title }))
            : [];
        return {
            url: s.url, card: s.card, title: s.title, status: s.status, error: s.error, cards,
            history: s.history, refused: s.refused, refusedUrl: this.ua.refused ? this.ua.refused.url : '',
            nonConformant: s.nonConformant, page: s.page, loads: s.loads,
            secure: this.ua.secure ? this.ua.secure.protocol : '',
        };
    }

    // ── drawing ──────────────────────────────────────────────────────────

    private update(): void {
        const v = this.ua.view();
        if (v !== this.lastView || !this.cardBody) {
            this.draw(v);
        } else if (this.cardBody && v) {
            updateImages(this.cardBody, v);
        }
        this.drawRefusal();
        this.drawChrome(v);
        if (this.host.onChange) { this.host.onChange(this.state()); }
    }

    private draw(v: View | null): void {
        const focused = document.activeElement;
        const focusKey = focused && (focused as HTMLElement).getAttribute
            ? (focused as HTMLElement).getAttribute('data-field') || (focused as HTMLElement).getAttribute('data-link') : null;
        this.closePicker();
        clear(this.screen);
        this.lastView = v;
        this.cardBody = null;
        if (!v) {
            this.screen.appendChild(el('div', 'wml-empty', 'No page'));
            return;
        }
        const ua = this.ua;
        const badges = el('div', 'wml-badges');
        if (ua.page) { badges.appendChild(el('span', 'wml-badge wml-badge-notwml', ua.page.kind === 'image' ? 'WBMP image' : 'not WML')); }
        if (ua.deck && ua.deck.nonConformant) { badges.appendChild(el('span', 'wml-badge wml-badge-invalid', 'non-conformant')); }
        if (ua.deck && ua.deck.fallback) { badges.appendChild(el('span', 'wml-badge wml-badge-fallback', 'compiled fallback')); }
        if (badges.firstChild) { this.screen.appendChild(badges); }
        // every card of the deck is in the page, by id; the current one drawn
        const cards = ua.deck && !ua.page ? ua.deck.deck.cards : [];
        const current = el('div', 'wml-card' + (ua.page ? ' wml-page wml-page-' + ua.page.kind : ''));
        current.style.display = 'block';
        if (ua.page) { current.id = 'page'; }
        for (const c of cards) {
            if (c === ua.card) {
                if (c.id) { current.id = c.id; }
                current.setAttribute('data-card', String(c.index));
                this.screen.appendChild(current);
                continue;
            }
            const other = el('div', 'wml-card');
            if (c.id) { other.id = c.id; }
            other.setAttribute('data-card', String(c.index));
            other.style.display = 'none';
            this.screen.appendChild(other);
        }
        if (!cards.length) { this.screen.appendChild(current); }
        const body = el('div', 'wml-body');
        renderBody(body, v, {
            link: (i) => { this.followLink(i); },
            edit: (i, value) => {
                const st = this.ua.edit(i, value);
                return st && st.kind === 'input' ? st : null;
            },
            openSelect: (i) => { this.openPicker(i); },
        });
        current.appendChild(body);
        // the card's <do>s, for tests and assistive tools; the softkeys show them
        const dos = el('div', 'wml-dos');
        dos.style.display = 'none';
        for (const d of v.dos) {
            const b = el('button', 'wml-do', d.label) as HTMLButtonElement;
            b.type = 'button';
            b.setAttribute('data-do', String(d.index));
            b.setAttribute('data-type', d.type);
            on(b, 'click', () => { this.ua.runDo(d.index); });
            dos.appendChild(b);
        }
        current.appendChild(dos);
        this.cardBody = body;
        this.restoreFocus(body, focusKey);
    }

    private restoreFocus(body: HTMLElement, key: string | null): void {
        if (key === null) { return; }
        const list = body.getElementsByTagName('*');
        for (let i = 0; i < list.length; i++) {
            const e = list[i] as HTMLElement;
            if ((e.getAttribute('data-field') === key && (e.tagName === 'INPUT' || e.tagName === 'BUTTON')) || e.getAttribute('data-link') === key) {
                try { e.focus(); } catch (err) { /* not focusable */ }
                return;
            }
        }
    }

    /** WML 1.3: 12.3 Error Handling: the deck or script refused, its errors, and what the developer can do. */
    private drawRefusal(): void {
        const r = this.ua.refused;
        let panel = this.screen.querySelector('.wml-refusal') as HTMLElement | null;
        if (!r) {
            if (panel) { panel.parentNode!.removeChild(panel); }
            return;
        }
        if (panel) { return; }
        panel = el('div', 'wml-refusal');
        const errors = r.diagnostics.filter((d) => d.severity === 'error');
        add(panel,
            el('div', 'wml-refusal-title', r.kind === 'deck' ? 'This deck is not valid WML' : 'This script has compile errors'),
            el('div', 'wml-refusal-summary', `${errors.length} error${errors.length === 1 ? '' : 's'} in ${r.url}` +
                (r.kind === 'deck' ? ' — a browser refuses it (WML 1.3: 12.3)' : '')));
        const list = el('ul', 'wml-refusal-list');
        const index = new LineIndex(r.source);
        for (const d of r.diagnostics.slice(0, 50)) {
            // The head and notes wrap; the excerpt never does, or the
            // underline would leave its column on a narrow screen.
            const parts = diagnosticParts(d, fileOf(r.url), index, true);
            const text = el('div', 'wml-diag-text');
            text.appendChild(el('div', 'wml-diag-head', parts.head));
            if (parts.excerpt.length) { text.appendChild(el('pre', 'wml-diag-excerpt', parts.excerpt.join('\n'))); }
            for (const n of parts.notes) { text.appendChild(el('div', 'wml-diag-note', '= ' + n)); }
            const item = el('li', 'wml-diag wml-diag-' + d.severity);
            item.appendChild(text);
            list.appendChild(item);
        }
        panel.appendChild(list);
        const buttons = el('div', 'wml-refusal-buttons');
        const anyway = el('button', 'wml-button wml-show-anyway', r.kind === 'deck' ? 'Show anyway' : 'Run anyway') as HTMLButtonElement;
        on(anyway, 'click', () => { this.ua.showAnyway(); });
        buttons.appendChild(anyway);
        // Back closes the refusal onto the card under it; a first deck refused has none.
        if (this.ua.view()) {
            const dismiss = el('button', 'wml-button', 'Back') as HTMLButtonElement;
            on(dismiss, 'click', () => { this.ua.dismiss(); });
            buttons.appendChild(dismiss);
        }
        if (this.host.viewSource) {
            const src = el('button', 'wml-button', 'View source') as HTMLButtonElement;
            on(src, 'click', () => { this.host.viewSource!(r.url, r.source); });
            buttons.appendChild(src);
        }
        panel.appendChild(buttons);
        const cards = this.screen.querySelectorAll('.wml-card');
        for (let i = 0; i < cards.length; i++) { (cards[i] as HTMLElement).style.visibility = 'hidden'; }
        this.screen.insertBefore(panel, this.screen.firstChild);
        scrollToSpans(panel);
    }

    private drawChrome(v: View | null): void {
        const r = this.ua.refused;
        // A refusal is what is on screen: the title names it, and the softkeys
        // are its own (UserAgent.softkey), not those of the card hidden under it.
        const title = byId('card-title');
        setText(title, r ? fileOf(r.url) : v ? v.title : '');
        const secure = this.ua.secure;
        if (title && secure) { title.appendChild(padlock(secure)); }
        // Only a new status is drawn: the host's chrome writes the line too
        // (setStatus: "Settings updated", "Saving…"), and a redraw must not undo it.
        const bar = byId('status-bar');
        if (bar && this.ua.status !== this.shownStatus) {
            this.shownStatus = this.ua.status;
            bar.textContent = this.ua.status.text;
            if (this.ua.status.error) { bar.classList.add('error'); } else { bar.classList.remove('error'); }
        }
        const left = byId('softkey-left');
        const right = byId('softkey-right');
        if (r) {
            if (left) { left.textContent = r.kind === 'deck' ? 'Show anyway' : 'Run anyway'; show(left, true); }
            // Back closes the refusal onto the card or page under it; with none, there is nothing to go back to.
            if (right) { right.textContent = 'Back'; show(right, !!v); }
            return;
        }
        const dos = v ? v.dos : [];
        const leftDos = dos.filter((d) => d.type !== 'prev');
        if (left) {
            left.textContent = leftDos.length === 1 ? leftDos[0].label : leftDos.length > 1 ? 'Options' : '';
            show(left, leftDos.length > 0);
        }
        if (right) {
            const prev = dos.filter((d) => d.type === 'prev')[0];
            right.textContent = prev ? prev.label : 'Back';
            show(right, !!prev || this.ua.history.length > 1);
        }
        // No refusal: the cards it hid are shown again.
        const cards = this.screen.querySelectorAll('.wml-card');
        for (let i = 0; i < cards.length; i++) { (cards[i] as HTMLElement).style.visibility = ''; }
    }

    // ── the softkey menu ─────────────────────────────────────────────────

    private openMenu(dos: Array<{ index: number; label: string }>): void {
        const menu = byId('softkey-menu');
        if (!menu) { if (dos[0]) { this.ua.runDo(dos[0].index); } return; }
        clear(menu);
        for (const d of dos) {
            const item = el('button', 'softkey-menu-item', d.label) as HTMLButtonElement;
            item.type = 'button';
            on(item, 'click', () => { this.closeMenu(); this.ua.runDo(d.index); });
            menu.appendChild(item);
        }
        menu.classList.add('visible');
        const overlay = byId('softkey-overlay');
        if (overlay) { overlay.classList.add('visible'); }
    }

    private closeMenu(): void {
        const menu = byId('softkey-menu');
        const overlay = byId('softkey-overlay');
        if (menu) { menu.classList.remove('visible'); }
        if (overlay) { overlay.classList.remove('visible'); }
    }

    // ── the select picker (WML 1.3: 11.6.2) ──────────────────────────────

    private openPicker(i: number): void {
        const v = this.ua.view();
        let node: { title: string; multiple: boolean; options: ViewOption[] } | null = null;
        const find = (list: View['body']): void => {
            for (const n of list) {
                if (n.k === 'select' && n.field === i) { node = n; return; }
                if (n.k === 'p' || n.k === 'pre' || n.k === 'style' || n.k === 'link' || n.k === 'fieldset') { find(n.children); }
                if (n.k === 'table') { for (const r of n.rows) { for (const c of r) { find(c); } } }
            }
        };
        if (v) { find(v.body); }
        if (!node) { return; }
        const sel = node as { title: string; multiple: boolean; options: ViewOption[] };
        this.closePicker();
        const overlay = el('div', 'wml-picker-overlay');
        const box = el('div', 'wml-picker' + (sel.multiple ? ' wml-picker-multiple' : ''));
        box.setAttribute('data-field', String(i));
        box.appendChild(el('div', 'wml-picker-title', sel.title || (sel.multiple ? 'Choose any' : 'Choose one')));
        const list = el('div', 'wml-picker-list');
        const chosen: number[] = [];
        for (const o of sel.options) { if (o.selected) { chosen.push(o.index); } }
        let group = '';
        for (const o of sel.options) {
            const g = o.groups.join(' › ');
            if (g && g !== group) { list.appendChild(el('div', 'wml-picker-group', g)); }
            group = g;
            const row = el('button', 'wml-picker-row' + (o.selected ? ' wml-picked' : '') + (g ? ' wml-in-group' : '')) as HTMLButtonElement;
            row.type = 'button';
            row.setAttribute('data-option', String(o.index));
            add(row, el('span', sel.multiple ? 'wml-check' : 'wml-radio'), el('span', 'wml-option-label', o.label));
            if (o.title) { row.title = o.title; }
            on(row, 'click', () => {
                if (!sel.multiple) { this.closePicker(); this.ua.pick(i, [o.index]); this.redrawSelect(i); return; }
                const k = chosen.indexOf(o.index);
                if (k >= 0) { chosen.splice(k, 1); } else { chosen.push(o.index); }
                row.className = 'wml-picker-row' + (k < 0 ? ' wml-picked' : '') + (g ? ' wml-in-group' : '');
            });
            list.appendChild(row);
        }
        box.appendChild(list);
        const buttons = el('div', 'wml-picker-buttons');
        const cancel = el('button', 'wml-button', 'Cancel') as HTMLButtonElement;
        on(cancel, 'click', () => { this.closePicker(); });
        buttons.appendChild(cancel);
        if (sel.multiple) {
            const done = el('button', 'wml-button wml-primary', 'Done') as HTMLButtonElement;
            on(done, 'click', () => { this.closePicker(); this.ua.pick(i, chosen.slice()); this.redrawSelect(i); });
            buttons.appendChild(done);
        }
        box.appendChild(buttons);
        overlay.appendChild(box);
        on(overlay, 'click', (e) => { if (e.target === overlay) { this.closePicker(); } });
        this.screen.appendChild(overlay);
        this.picker = overlay;
        const first = list.querySelector('.wml-picked') || list.querySelector('.wml-picker-row');
        if (first) { try { (first as HTMLElement).focus(); } catch (e) { /* ignore */ } }
    }

    /** A pick changes the control's own label only (WML 1.3: 11.6.2.1: no redraw unless a task refreshes). */
    private redrawSelect(i: number): void {
        const v = this.ua.view();
        if (!v || v !== this.lastView || !this.cardBody) { return; }
        const buttons = this.cardBody.getElementsByTagName('button');
        for (let k = 0; k < buttons.length; k++) {
            const b = buttons[k];
            if (b.getAttribute('data-field') !== String(i)) { continue; }
            let opts: ViewOption[] = [];
            let multiple = false;
            const find = (list: View['body']): void => {
                for (const n of list) {
                    if (n.k === 'select' && n.field === i) { opts = n.options; multiple = n.multiple; }
                    if (n.k === 'p' || n.k === 'pre' || n.k === 'style' || n.k === 'link' || n.k === 'fieldset') { find(n.children); }
                    if (n.k === 'table') { for (const r of n.rows) { for (const c of r) { find(c); } } }
                }
            };
            find(v.body);
            setText(b.firstChild as HTMLElement, selectLabel(multiple, opts));
        }
    }

    private closePicker(): void {
        if (this.picker && this.picker.parentNode) { this.picker.parentNode.removeChild(this.picker); }
        this.picker = null;
    }

    /** Close the select picker and the softkey menu; true when one was open. */
    closeOverlays(): boolean {
        const menu = byId('softkey-menu');
        const open = !!this.picker || (!!menu && menu.classList.contains('visible'));
        this.closePicker();
        this.closeMenu();
        return open;
    }

    // ── WMLScript dialogs (WMLScript Libraries: 12) ──────────────────────

    showDialog(req: DialogRequest): Promise<string | boolean | null> {
        let overlay = byId('dialog-overlay');
        if (!overlay) { overlay = this.makeDialog(); }
        const msg = byId('dialog-message');
        const input = byId('dialog-input') as HTMLInputElement | null;
        const ok = byId('dialog-ok');
        const cancel = byId('dialog-cancel');
        setText(msg, req.message);
        setText(ok, req.ok || 'OK');
        setText(cancel, req.cancel || 'Cancel');
        show(input, req.type === 'prompt');
        show(cancel, req.type !== 'alert');
        if (input) { input.value = req.type === 'prompt' ? req.defaultInput || '' : ''; }
        overlay.classList.add('visible');
        if (input && req.type === 'prompt') { try { input.focus(); input.select(); } catch (e) { /* ignore */ } }
        return new Promise<string | boolean | null>((resolve) => {
            this.dialogDone = (yes: boolean) => {
                this.dialogDone = null;
                overlay!.classList.remove('visible');
                if (req.type === 'alert') { resolve(''); }
                else if (req.type === 'confirm') { resolve(yes); }
                else { resolve(yes ? (input ? input.value : '') : null); }
            };
        });
    }

    private makeDialog(): HTMLElement {
        const overlay = el('div', 'dialog-overlay');
        overlay.id = 'dialog-overlay';
        const box = el('div', 'dialog-box');
        const msg = el('div', 'dialog-message');
        msg.id = 'dialog-message';
        const input = el('input', 'dialog-input') as HTMLInputElement;
        input.id = 'dialog-input';
        input.type = 'text';
        const buttons = el('div', 'dialog-buttons');
        const cancel = el('button', 'dialog-btn', 'Cancel');
        cancel.id = 'dialog-cancel';
        const ok = el('button', 'dialog-btn primary', 'OK');
        ok.id = 'dialog-ok';
        add(buttons, cancel, ok);
        add(box, msg, input, buttons);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        this.wireDialog();
        return overlay;
    }

    private wireDialog(): void {
        const ok = byId('dialog-ok');
        const cancel = byId('dialog-cancel');
        const input = byId('dialog-input');
        if (ok) { on(ok, 'click', () => { if (this.dialogDone) { this.dialogDone(true); } }); }
        if (cancel) { on(cancel, 'click', () => { if (this.dialogDone) { this.dialogDone(false); } }); }
        if (input) {
            on(input, 'keydown', (e) => {
                const k = (e as KeyboardEvent).keyCode;
                if (k === KEY.ENTER && this.dialogDone) { this.dialogDone(true); }
                if (k === KEY.ESC && this.dialogDone) { this.dialogDone(false); }
            });
        }
    }

    // ── chrome and keys ──────────────────────────────────────────────────

    private wireChrome(): void {
        const left = byId('softkey-left');
        const right = byId('softkey-right');
        const overlay = byId('softkey-overlay');
        if (left && !left.getAttribute('onclick')) { on(left, 'click', () => { this.softkeyLeft(); }); }
        if (right && !right.getAttribute('onclick')) { on(right, 'click', () => { this.softkeyRight(); }); }
        if (overlay) { on(overlay, 'click', () => { this.closeMenu(); }); }
        if (byId('dialog-overlay')) { this.wireDialog(); }
        on(document, 'keydown', (e) => { this.key(e as KeyboardEvent); });
        on(document, 'keypress', (e) => { this.accessKey(e as KeyboardEvent); });
    }

    /** A link: a web page's "#fragment" one scrolls to its place; any other is the user agent's to follow. */
    private followLink(i: number): void {
        const v = this.ua.view();
        const frag = v && v.links[i] ? v.links[i].fragment : undefined;
        if (frag === undefined) { this.ua.follow(i); return; }
        if (!this.cardBody) { return; }
        const marks = this.cardBody.getElementsByTagName('span');
        for (let k = 0; k < marks.length; k++) {
            if (marks[k].getAttribute('data-anchor') === frag) {
                try { marks[k].scrollIntoView(true); } catch (e) { /* not in a scrollable view */ }
                return;
            }
        }
    }

    /** Arrow keys move between the card's links and fields; Esc closes a picker or menu. */
    private key(e: KeyboardEvent): void {
        if (this.dialogDone) { return; }
        const k = e.keyCode;
        if (k === KEY.ESC) { this.closeOverlays(); return; }
        if (k !== KEY.UP && k !== KEY.DOWN) { return; }
        // While a refusal is up, its buttons; the card under it is hidden.
        const panel = this.ua.refused ? this.screen.querySelector('.wml-refusal') as HTMLElement | null : null;
        const scope = this.picker || panel || this.cardBody;
        if (!scope) { return; }
        const all = scope.querySelectorAll('a.wml-link, input.wml-input, button.wml-select, button.wml-picker-row, button.wml-button');
        if (!all.length) { return; }
        let at = -1;
        for (let i = 0; i < all.length; i++) { if (all[i] === document.activeElement) { at = i; } }
        const next = k === KEY.DOWN ? Math.min(all.length - 1, at + 1) : Math.max(0, at < 0 ? 0 : at - 1);
        try { (all[next] as HTMLElement).focus(); } catch (err) { /* ignore */ }
        e.preventDefault();
    }

    /** WML 1.3: 9.8, 9.9, 11.6: accesskey: a key press activates the card's element that has it. */
    private accessKey(e: KeyboardEvent): void {
        // A hidden card's accesskeys are not live under a refusal.
        if (this.dialogDone || this.picker || this.ua.refused || !this.cardBody) { return; }
        const t = e.target as HTMLElement;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) { return; }
        const ch = String.fromCharCode(e.charCode || e.keyCode);
        const links = this.cardBody.getElementsByTagName('a');
        for (let i = 0; i < links.length; i++) {
            if (links[i].getAttribute('data-accesskey') === ch) {
                e.preventDefault();
                const n = withData(links[i], 'link');
                if (n) { this.followLink(+n.getAttribute('data-link')!); }
                return;
            }
        }
    }
}

/**
 * The padlock at the end of the title bar: what is on screen came over WTLS
 * (to the gateway) or TLS (https:// direct). Its tooltip says how, and
 * whether the server was verified or only accepted.
 */
function padlock(s: SecureInfo): HTMLElement {
    const lock = el('span', 'wml-padlock' + (s.verified ? '' : ' wml-padlock-accepted'));
    const parts = [s.protocol];
    if (s.suite) { parts.push(s.suite); }
    let tip = 'Secure: ' + parts.join(' ');
    if (s.server) { tip += ', ' + s.server; }
    if (!s.verified) { tip += ' (not verified: accepted by you)'; }
    lock.title = tip;
    lock.setAttribute('aria-label', tip);
    return lock;
}

function fileOf(url: string): string {
    const q = url.indexOf('?');
    const p = q < 0 ? url : url.substring(0, q);
    return p.substring(p.lastIndexOf('/') + 1) || url;
}

/**
 * A diagnostic excerpt wider than the panel (a phone) opens scrolled to its
 * underline, which would otherwise be off the right edge.
 */
function scrollToSpans(panel: HTMLElement): void {
    const excerpts = panel.querySelectorAll('.wml-diag-excerpt');
    for (let i = 0; i < excerpts.length; i++) {
        const pre = excerpts[i] as HTMLElement;
        if (pre.scrollWidth <= pre.clientWidth) { continue; }
        const lines = (pre.textContent || '').split('\n');
        const caret = lines.length > 1 ? lines[1].indexOf('^') : -1;
        const longest = Math.max(lines[0].length, lines.length > 1 ? lines[1].length : 0);
        if (caret < 0 || !longest) { continue; }
        // A monospace line: the width of a character is the width over the length.
        pre.scrollLeft = Math.max(0, Math.round(caret * pre.scrollWidth / longest - pre.clientWidth / 3));
    }
}
