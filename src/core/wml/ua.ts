/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 20-Mar-2026
 *
 * WML 1.3: 12 User Agent Semantics
 *
 * The WML user agent: the browser context (variables, history), the deck
 * and card on screen, the card's timer and fields, the tasks (go, prev,
 * refresh, noop) and the WMLScript runs a URL starts. It draws nothing:
 * view() is what the card shows, onUpdate() says when that has changed.
 * It fetches nothing itself: its host fetches (the session, wherever the
 * sockets are), asks the user (dialogs) and keeps time.
 *
 * Every host runs this one: the VS Code preview and WAP Browser, the
 * external-browser preview, the Android app, and the tests' harness.
 *
 * A deck passes four stages before it is shown (WML 1.3: 12.3): its bytes
 * are decoded (BOM, transport charset, XML declaration, UTF-8; WBXML by its
 * header), parsed, validated, and built into the deck model. A deck that is
 * not valid WML is refused like a task that fails (12.5.5): the card stays,
 * and the errors are listed, with "Show anyway" for a developer.
 */

import { Diagnostic, countErrors } from '../util/diag';
import { decodeDeck, charsetByName, charsetFromContentType } from '../util/charset';
import { isVarName, isDigits } from '../util/chars';
import { percentEncode, resolveUrl, smallestRelative, splitFragment, parseUrl } from '../util/url';
import { base64Encode, utf8Encode } from '../util/bytes';
import { trimXmlSpace } from '../util/text';
import { serializeDocument } from '../xml/serialize';
import { decodeWbxml } from '../wbxml/decode';
import { wbmpDataUri } from '../image/wbmp';
import { compileUnit } from '../wmls/compile';
import { DebugInfo } from '../wmls/codegen';
import { DialogRequest, PENDING, VmHost } from '../wmls/lib';
import { PRAGMA_ACCESS_DOMAIN, PRAGMA_ACCESS_PATH } from '../wmls/opcodes';
import { readUnit, Unit } from '../wmls/unit';
import { parseUrlCall } from '../wmls/urlcall';
import { mkInvalid, Value } from '../wmls/values';
import { RunResult, Vm } from '../wmls/vm';
import { FetchRequest, FetchResult, SecureInfo } from '../net/session';
import { certificateName } from '../net/wtls/cert';
import { cardCounts, domOf, DomMeasure } from '../memory/deck';
import { RuntimeMemory } from '../memory/report';
import { measureUnit } from '../memory/unit';
import { accessAllows } from './access';
import { classify, ContentKind, fileName, isCompiledScript, mediaType, plainText } from './content';
import { buildDeck, Card, Deck, SetVar, Task } from './deck';
import { commitSelect, editInput, Field, FieldState, FieldVars, initInput, initSelect, inputAccepts } from './fields';
import { htmlView } from './html';
import { validateDeck } from './validate';
import { substitute } from './vars';
import { buildView, View, ViewNode, viewText } from './view';

// ── Host ──────────────────────────────────────────────────────────────────

export interface Clock {
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

/** A debugger that takes a script's run over (the VS Code debug adapter, over postMessage or in process). */
export interface ScriptDebugger {
    /** Run the started `vm` to its end; `answer(vm)` settles what a waiting VM waits for. */
    run(vm: Vm, script: { url: string; source?: string; debug?: DebugInfo }, answer: (vm: Vm) => Promise<void>): Promise<RunResult>;
}

export interface UaHost {
    /** The session: one request, redirects followed, the .wmlc fallback. */
    fetch(req: FetchRequest): Promise<FetchResult>;
    clock: Clock;
    /** A reply the browser does not show. */
    download?(res: FetchResult): void;
    /** Ask the user (WMLScript Libraries: 12). Absent: prompt gives its default, confirm true, alert "". */
    dialog?(req: DialogRequest): Promise<string | boolean | null>;
    /** The screen changed: draw view() again. */
    onUpdate?(): void;
    onStatus?(text: string, error: boolean): void;
    /** Console output of a script (the toolkit's Console library). */
    onConsole?(text: string): void;
    /** A deck was shown: its URL and source, for "View source" and the debugger. */
    onDeckLoaded?(url: string, source: string): void;
    /**
     * A reply about to be shown, by its kind (core/wml/content): false, or
     * the reason as text, refuses it, failing the task (WML 1.3: 12.5.5).
     * The Android app hands an HTML page to the system browser so.
     */
    onContent?(res: FetchResult, kind: ContentKind): boolean | string;
    /**
     * A task failed (WML 1.3: 12.5.5) fetching `url`: true when the host
     * shows the failure itself (the Android app's error page). The card
     * stays either way; without one, the runtime shows an error page
     * unless the host has.
     */
    onError?(message: string, url: string): boolean;
    random?(): number;
    debugger?: ScriptDebugger;
}

export interface UaOptions {
    /**
     * Refuse a deck that is not valid (default true); the developer can still
     * show it. Off, such a deck is shown as recovered and a WMLScript unit
     * with compile errors runs as far as it compiles, neither reported: a
     * phone browser for the WAP web as it was (setStrict).
     */
    strict?: boolean;
    /** An integer-only device (WMLScript: 13). */
    floatSupported?: boolean;
    /** Instructions a script may run (default 10,000,000). */
    maxSteps?: number;
}

// ── State ─────────────────────────────────────────────────────────────────

/** WML 1.3: 9.2 History: what each entry records. */
export interface HistoryEntry {
    /** The card's absolute URL ("deck#card"), variables already substituted. */
    url: string;
    method: 'GET' | 'POST';
    body?: string;
    charset?: string;
}

interface LoadedDeck {
    /** The deck's URL, no fragment: its base for relative URLs (WML 1.3: 5.3). */
    url: string;
    deck: Deck;
    source: string;
    charset: string;
    method: 'GET' | 'POST';
    body?: string;
    diagnostics: Diagnostic[];
    /** Shown though it has errors ("Show anyway"). */
    nonConformant: boolean;
    /** How it came: a WBXML deck, the toolkit's .wmlc fallback, an HTTP error status. */
    wbxml: boolean;
    fallback: boolean;
    status: number;
    /** Over WTLS or TLS: the padlock. */
    secure: SecureInfo | null;
    /** The reply's body, in bytes (Page info). */
    bytes: number;
    /** The deck as a small browser holds it: worked out when Page info asks. */
    dom?: DomMeasure;
}

/** A page that is not a deck: HTML, text, a bitmap (not WML: marked so). */
export interface Page {
    url: string;
    kind: 'html' | 'text' | 'image';
    title: string;
    view: View;
    secure?: SecureInfo | null;
}

/** A deck or a script refused for its errors. */
export interface Refusal {
    kind: 'deck' | 'script';
    url: string;
    source: string;
    diagnostics: Diagnostic[];
    secure?: SecureInfo | null;
}

interface Nav {
    seq: number;
    kind: 'go' | 'prev' | 'open' | 'reload';
    /** Absolute, with the fragment that names the card. */
    url: string;
    method: 'GET' | 'POST';
    body?: string;
    charset: string;
    referer?: string;
    noCache: boolean;
    staged: SetVar[];
    /** Typed in the address bar or picked from history: no access check, a new context once it arrives. */
    fresh: boolean;
    /** The deck it starts from, for access control. */
    from: string;
    /** prev: the entry it returns to. */
    entry?: HistoryEntry;
    /** The timer stopped when the task began, resumed if it fails. */
    timerLeft: number;
}

interface TimerRun { handle: unknown; end: number; name: string; card: Card; }

/**
 * Errors the spec tells a user agent how to recover from, which do not make
 * it refuse the deck: an invalid input mask is ignored (WML 1.3: 11.6.3,
 * "user agents must ignore invalid masks").
 */
const UA_RECOVERS = ['WML0600'];

/** WML user agents bound the chain of tasks one key press starts (wap-browser-c MAX_NAVIGATE_HOPS). */
const MAX_HOPS = 8;
/** Nested external calls (wap-browser-c, the WAP Browser). */
const MAX_EXTERNAL_DEPTH = 8;

export class UserAgent {
    vars: { [name: string]: string } = {};
    history: HistoryEntry[] = [];
    deck: LoadedDeck | null = null;
    card: Card | null = null;
    page: Page | null = null;
    refused: Refusal | null = null;
    status = { text: 'Ready', error: false };
    /** The dialog a script waits on. */
    dialog: DialogRequest | null = null;
    /** Fetches and scripts under way. */
    inflight = 0;

    private fields: FieldState[] = [];
    private cachedView: View | null = null;
    private timer: TimerRun | null = null;
    private navSeq = 0;
    private hops = 0;
    private images: { [url: string]: string } = {};
    private imageWanted: { [url: string]: true } = {};
    private retry: (() => void) | null = null;
    /** Replies shown so far (decks, pages, refusals): a host's "a new page" signal. */
    private loads = 0;
    private strict: boolean;
    /** For Page info (memory()): the largest form body sent, the units loaded for the page, the last script run, the cookies held. */
    private largestPost = 0;
    private unitBytes: { [url: string]: number } = {};
    private lastScript: RuntimeMemory['script'] | undefined;
    private cookies: number | undefined;

    constructor(private readonly host: UaHost, private readonly options: UaOptions = {}) {
        this.strict = options.strict !== false;
    }

    // ── the browser context ──────────────────────────────────────────────

    /** A variable's value; undefined when unset ("" is unset, WML 1.3: 10.3). */
    getVar(name: string): string | undefined {
        return Object.prototype.hasOwnProperty.call(this.vars, name) && this.vars[name] !== '' ? this.vars[name] : undefined;
    }

    setVar(name: string, value: string): void {
        if (!isVarName(name)) { return; }
        if (value === '') { delete this.vars[name]; } else { this.vars[name] = value; }
    }

    /** WML 1.3: 10.2 The Newcontext Attribute: no variables, no history but the current card. */
    newContext(): void {
        this.vars = {};
        this.history = [];
    }

    /** Back to a browser that has shown nothing: no deck, variables, history or timer (a host's "new tab", the harness). */
    reset(): void {
        this.stopTimer();
        this.navSeq++;
        this.newContext();
        this.deck = null;
        this.card = null;
        this.page = null;
        this.refused = null;
        this.retry = null;
        this.fields = [];
        this.images = {};
        this.imageWanted = {};
        this.status = { text: 'Ready', error: false };
        this.changed();
    }

    private sub(s: string, href = false): string {
        return substitute(s, (n) => this.getVar(n), href, this.deck ? this.deck.charset : 'utf-8');
    }

    /** The current card's absolute URL (deck#card). */
    cardUrl(): string {
        if (!this.deck) { return this.page ? this.page.url : ''; }
        return this.card && this.card.id ? this.deck.url + '#' + this.card.id : this.deck.url;
    }

    // ── what is on screen ────────────────────────────────────────────────

    /** The view of the card or page on screen; null before the first load. */
    view(): View | null {
        if (this.page) { return this.page.view; }
        if (!this.card || !this.deck) { return null; }
        if (!this.cachedView) { this.cachedView = this.buildCardView(this.card); }
        return this.cachedView;
    }

    /** The lines a reader sees. */
    text(): string[] {
        const v = this.view();
        return v ? viewText(v.body) : [];
    }

    title(): string {
        const v = this.view();
        return v ? v.title : '';
    }

    private buildCardView(card: Card): View {
        return buildView(card, {
            sub: (s, href) => this.sub(s, href),
            resolve: (u) => resolveUrl(this.deck!.url, u),
            field: (i) => this.fields[i] || { kind: 'input', value: '' },
            image: (u) => this.images[u] || '',
        });
    }

    /** Redraw: the view is built again from the context. */
    private changed(): void {
        this.cachedView = null;
        const v = this.view();
        if (v) { this.loadImages(v); }
        if (this.host.onUpdate) { this.host.onUpdate(); }
    }

    private setStatus(text: string, error = false): void {
        this.status = { text, error };
        if (this.host.onStatus) { this.host.onStatus(text, error); }
        if (this.host.onUpdate) { this.host.onUpdate(); }
    }

    // ── user actions ─────────────────────────────────────────────────────

    /** WML 1.3: 10.4 Context Restrictions: a URL typed in the address bar (or picked from history) starts a new context once it arrives. */
    open(url: string): void {
        this.hops = 0;
        const left = this.stopTimer();
        this.navigate({
            seq: ++this.navSeq, kind: 'open', url, method: 'GET', charset: 'utf-8', noCache: false,
            staged: [], fresh: true, from: '', timerLeft: left.left,
        });
    }

    /** Activate link `i` of the view (an <a> or an <anchor>). */
    follow(i: number): void {
        const v = this.view();
        if (!v || !v.links[i]) { return; }
        this.hops = 0;
        this.runTask(v.links[i].task);
    }

    /** Where link `i` (View.links) goes: its go task's URL, before any postfields; '' for another task (a host's "Copy link address"). */
    linkUrl(i: number): string {
        const v = this.view();
        const task = v && v.links[i] ? v.links[i].task : null;
        return task && task.kind === 'go' ? this.goUrl(task) : '';
    }

    /** Run the card's <do> `i` (View.dos). */
    runDo(i: number): void {
        if (!this.card || this.page || !this.card.dos[i]) { return; }
        this.hops = 0;
        this.runTask(this.card.dos[i].task);
    }

    /**
     * A softkey: 'left' runs the one <do> that is not type prev (with several,
     * the host shows their menu, and calls runDo); 'right' runs the card's
     * <do type="prev">, else Back. True when it did something.
     *
     * While a refusal is shown, the softkeys are its own: 'left' is Show
     * anyway, 'right' closes it. The card under it is not on screen, so its
     * <do>s are not offered.
     */
    softkey(which: 'left' | 'right'): boolean {
        if (this.refused) {
            if (which === 'left') { this.showAnyway(); } else { this.dismiss(); }
            return true;
        }
        const dos = this.card && !this.page ? this.card.dos : [];
        if (which === 'right') {
            for (let i = 0; i < dos.length; i++) { if (dos[i].type === 'prev') { this.runDo(i); return true; } }
            return this.back();
        }
        const left: number[] = [];
        dos.forEach((d, i) => { if (d.type !== 'prev') { left.push(i); } });
        if (left.length !== 1) { return false; }
        this.runDo(left[0]);
        return true;
    }

    /** The user's Back: a prev task (WML 1.3: 9.2). False when there is nothing to go back to. */
    back(): boolean {
        if (this.dialog) { return false; }
        if (this.refused) { this.dismiss(); return true; }
        if (this.history.length < 2) { return false; }
        this.hops = 0;
        this.runTask({ kind: 'prev', setvars: [] });
        return true;
    }

    /** Fetch the deck on screen again, as it was fetched (a POST re-sent), and show the same card. */
    reload(): void {
        const entry = this.history[this.history.length - 1];
        if (!entry) { return; }
        this.hops = 0;
        const left = this.stopTimer();
        this.navigate({
            seq: ++this.navSeq, kind: 'reload', url: entry.url, method: entry.method, body: entry.body,
            charset: entry.charset || 'utf-8', noCache: true, staged: [], fresh: false, from: '', entry, timerLeft: left.left,
        });
    }

    /**
     * WML 1.3: 11.6.3 The Input Element
     *
     * The user changed input field `i` to `typed`. A character the mask does
     * not take is refused: the field keeps its value and says why. A value
     * that fits sets the variable; one not yet complete leaves it as it was
     * and marks the field. Nothing else is redrawn.
     */
    edit(i: number, typed: string): FieldState | null {
        const v = this.view();
        const f = v && v.fields[i];
        if (!f || f.kind !== 'input') { return null; }
        const prev = this.fields[i] && this.fields[i].kind === 'input' ? this.fields[i] as { kind: 'input'; value: string } : { value: '' };
        const r = editInput(f, typed);
        let st: FieldState;
        if (r.reason) {
            st = { kind: 'input', value: prev.value, invalid: r.reason };
        } else if (inputAccepts(f, r.value)) {
            if (f.name) { this.setVar(f.name, r.value); }
            st = { kind: 'input', value: r.value };
        } else {
            st = { kind: 'input', value: r.value, invalid: r.value ? 'not complete' : 'required' };
        }
        this.fields[i] = st;
        this.patchField(i, st);
        return st;
    }

    /**
     * WML 1.3:
     *  - 11.6.2.1 The Select Element
     *  - 11.6.2.2 The Option Element
     *
     * The user chose the options `indices` (from 1) of select `i`: its name
     * and iname variables are set, and each option picked runs its onpick
     * (in a multiple choice, each one selected or de-selected).
     */
    pick(i: number, indices: number[]): void {
        const v = this.view();
        const f = v && v.fields[i];
        if (!f || f.kind !== 'select') { return; }
        const was = this.fields[i] && this.fields[i].kind === 'select' ? (this.fields[i] as { selected: number[] }).selected : [];
        let now = indices.filter((k) => k >= 1 && k <= f.options.length);
        if (!f.multiple) { now = now.slice(0, 1); }
        const picked = f.multiple
            ? f.options.map((_o, k) => k + 1).filter((k) => (now.indexOf(k) >= 0) !== (was.indexOf(k) >= 0))
            : now.filter((k) => was.indexOf(k) < 0 || was.length !== 1);
        this.fields[i] = { kind: 'select', selected: now };
        commitSelect(f, now, this.fieldVars());
        this.patchField(i, this.fields[i]);
        this.hops = 0;
        for (const k of picked) {
            const t = f.options[k - 1].onpick;
            if (t) { this.runTask(t); }
        }
    }

    /** Answer the dialog a script waits on: the text (prompt), true / false (confirm); null: cancelled. */
    answer(value: string | boolean | null): void {
        const d = this.pendingAnswer;
        if (!d) { return; }
        this.pendingAnswer = null;
        this.dialog = null;
        d(value);
    }
    private pendingAnswer: ((v: string | boolean | null) => void) | null = null;

    /** Conformance checking on or off, from the next page (UaOptions.strict). */
    setStrict(on: boolean): void { this.strict = on; }

    /** Show the refused deck anyway, as recovered ("non-conformant"), or run the refused script leniently. */
    showAnyway(): void {
        const r = this.retry;
        this.retry = null;
        this.refused = null;
        if (r) { r(); }
    }

    /** Close the refusal and stay on the card. */
    dismiss(): void {
        this.retry = null;
        this.refused = null;
        this.changed();
    }

    /** A field's state changed in place: the cached view follows without a full redraw. */
    private patchField(i: number, st: FieldState): void {
        const v = this.cachedView;
        if (!v) { return; }
        const walk = (list: ViewNode[]): void => {
            for (const n of list) {
                if (n.k === 'input' && n.field === i && st.kind === 'input') { n.value = st.value; n.invalid = st.invalid || ''; }
                else if (n.k === 'select' && n.field === i && st.kind === 'select') {
                    for (const o of n.options) { o.selected = st.selected.indexOf(o.index) >= 0; }
                } else if (n.k === 'p' || n.k === 'pre' || n.k === 'style' || n.k === 'link' || n.k === 'fieldset') { walk(n.children); }
                else if (n.k === 'table') { for (const row of n.rows) { for (const cell of row) { walk(cell); } } }
            }
        };
        walk(v.body);
    }

    // ── tasks ────────────────────────────────────────────────────────────

    /** Substitute a task's setvars now, against the variables as they are (WML 1.3: 12.5.1 step 1). */
    private stage(setvars: SetVar[]): SetVar[] {
        return setvars.map((s) => ({ name: this.sub(s.name), value: this.sub(s.value) }));
    }

    private apply(staged: SetVar[]): void {
        for (const s of staged) { if (isVarName(s.name)) { this.setVar(s.name, s.value); } }
    }

    /** Run a task (WML 1.3: 12.5); one started while entering a card counts toward the chain's hops. */
    runTask(task: Task): void {
        if (task.kind === 'noop') { return; }
        if (++this.hops > MAX_HOPS) {
            this.setStatus('Too many redirects', true);
            return;
        }
        if (task.kind === 'refresh') { this.refreshTask(task.setvars); return; }
        // a task is a card exit (WML 1.3: 11.7): the timer stops, a named one's
        // time left is assigned with the task's setvars, before them
        const left = this.stopTimer();
        const staged = left.assign.concat(this.stage(task.setvars));
        if (task.kind === 'prev') { this.prevTask(staged, left.left); return; }
        this.goTask(task, staged, left.left);
    }

    /** WML 1.3: 12.5.4 The Refresh Task */
    private refreshTask(setvars: SetVar[]): void {
        const left = this.stopTimer();
        this.apply(left.assign.concat(this.stage(setvars)));
        if (this.card && !this.page) {
            this.startTimer(this.card, left.left);
            this.render();
        }
    }

    /** WML 1.3: 9.5.1 The Go Element; 12.5.1 The Go Task */
    /** The absolute URL a go task names, its variables substituted as running it does (WML 1.3: 9.5.1). */
    private goUrl(task: Task & { kind: 'go' }): string {
        const href = trimXmlSpace(this.sub(task.href, true));
        const base = this.cardUrl();
        return base ? resolveUrl(base, href) : href;
    }

    private goTask(task: Task & { kind: 'go' }, staged: SetVar[], timerLeft: number): void {
        const base = this.cardUrl();
        let url = this.goUrl(task);
        const charset = goCharset(task.acceptCharset, this.deck ? this.deck.charset : 'utf-8');
        const fields = task.postfields.map((p) => percentEncode(this.sub(p.name), charset) + '=' + percentEncode(this.sub(p.value), charset)).join('&');
        const method = task.method === 'post' ? 'POST' : 'GET';
        if (method === 'GET' && fields) {
            const f = splitFragment(url);
            url = f.base + (f.base.indexOf('?') >= 0 ? '&' : '?') + fields + (f.hasFragment ? '#' + f.fragment : '');
        }
        if (isScriptCall(url)) {
            this.apply(staged);
            this.runScript(url, this.deck ? this.deck.url : base);
            return;
        }
        const f = splitFragment(url);
        if (this.deck && !this.page && f.base === this.deck.url && f.hasFragment && method === 'GET' && !task.noCache) {
            this.enterCard(this.deck, this.deck.deck.card(f.fragment) || this.deck.deck.cards[0], 'forward', staged);
            return;
        }
        this.navigate({
            seq: ++this.navSeq, kind: 'go', url, method, body: method === 'POST' ? fields : undefined, charset,
            referer: task.sendreferer && this.deck ? smallestRelative(this.deck.url, f.base) : undefined,
            noCache: task.noCache, staged, fresh: false, from: this.deck ? this.deck.url : '', timerLeft,
        });
    }

    /** WML 1.3: 12.5.2 The Prev Task */
    private prevTask(staged: SetVar[], timerLeft: number): void {
        if (this.history.length < 2) { this.resumeTimer(timerLeft); return; }
        const entry = this.history[this.history.length - 2];
        const f = splitFragment(entry.url);
        if (this.deck && !this.page && f.base === this.deck.url) {
            this.history.pop();
            this.enterCard(this.deck, this.deck.deck.card(f.fragment) || this.deck.deck.cards[0], 'backward', staged);
            return;
        }
        this.navigate({
            seq: ++this.navSeq, kind: 'prev', url: entry.url, method: entry.method, body: entry.body,
            charset: entry.charset || 'utf-8', noCache: false, staged, fresh: false, from: '', entry, timerLeft,
        });
    }

    // ── fetching ─────────────────────────────────────────────────────────

    private navigate(nav: Nav): void {
        this.inflight++;
        this.setStatus(`Loading ${splitFragment(nav.url).base}…`);
        if (nav.method === 'POST' && nav.body) { this.largestPost = Math.max(this.largestPost, utf8Encode(nav.body).length); }
        this.host.fetch({
            url: splitFragment(nav.url).base, method: nav.method, body: nav.body, charset: nav.charset,
            referer: nav.referer, noCache: nav.noCache,
        }).then((res) => {
            this.inflight--;
            if (res.cookies !== undefined) { this.cookies = res.cookies; }
            if (nav.seq !== this.navSeq) { return; }
            this.receive(res, nav);
        }, (err: unknown) => {
            this.inflight--;
            if (nav.seq !== this.navSeq) { return; }
            this.fail(errorText(err), nav);
        });
    }

    /** WML 1.3: 12.5.5 Task Execution Failure: told, and nothing changes; the card's timer goes on. */
    private fail(message: string, nav: Nav): void {
        this.setStatus(message, true);
        const told = !!this.host.onError && this.host.onError(message, splitFragment(nav.url).base) === true;
        if (this.card || this.page) { this.resumeTimer(nav.timerLeft); return; }
        if (told) { return; }
        this.page = errorPage(nav.url, message);
        this.changed();
    }

    private receive(res: FetchResult, nav: Nav): void {
        const kind = classify(res.contentType, res.url, res.body);
        // an error reply is shown only when its type says it is a deck (some gateways report errors so)
        const errorKind = res.status >= 400 ? classify(res.contentType, '', res.body) : kind;
        if (res.status >= 400 && !((errorKind === 'deck' || errorKind === 'wbxml') && res.body.length > 0)) {
            this.fail(`HTTP ${res.status} — ${res.url}`, nav);
            return;
        }
        const verdict = this.host.onContent ? this.host.onContent(res, kind) : true;
        if (verdict === false || typeof verdict === 'string') {
            this.fail(typeof verdict === 'string' ? verdict : `Not shown: ${res.url}`, nav);
            return;
        }
        const fragment = splitFragment(nav.url);
        switch (kind) {
        case 'script':
            if (!fragment.hasFragment) { this.offerDownload(res, nav); return; }
            this.apply(nav.staged);
            this.runScript(res.url + '#' + fragment.fragment, nav.from || this.cardUrl(), res);
            return;
        case 'wbxml': {
            const d = decodeWbxml(res.body, charsetFromContentType(res.contentType) || undefined);
            if (!d.doc.root || d.doc.root.name !== 'wml') {
                if (mediaType(res.contentType).indexOf('wbxml') < 0 && mediaType(res.contentType).indexOf('wmlc') < 0) {
                    this.offerDownload(res, nav);
                } else {
                    this.fail(d.diagnostics.length ? d.diagnostics[0].message : 'Not a WML deck', nav);
                }
                return;
            }
            this.deckArrived(res, nav, serializeDocument(d.doc), d.charset || 'utf-8', true, d.diagnostics);
            return;
        }
        case 'deck': {
            const t = decodeDeck(res.body, charsetFromContentType(res.contentType) || undefined);
            this.deckArrived(res, nav, t.text, t.charset, false, []);
            return;
        }
        case 'wbmp': {
            const data = wbmpDataUri(res.body);
            if (!data) { this.fail('Invalid WBMP image', nav); return; }
            this.showPage(nav, res, {
                url: res.url, kind: 'image', title: fileName(res.url) || 'WBMP Image',
                view: pageView(fileName(res.url) || 'WBMP Image', [{ k: 'img', image: 0, alt: fileName(res.url), align: '', width: '', height: '', hspace: '', vspace: '' }],
                    [{ url: res.url, localsrc: '', data }]),
            });
            return;
        }
        case 'html': {
            const text = decodeDeck(res.body, charsetFromContentType(res.contentType) || undefined).text;
            const v = htmlView(text, res.url);
            this.showPage(nav, res, { url: res.url, kind: 'html', title: v.title || fileName(res.url) || 'HTML', view: v });
            return;
        }
        case 'text': {
            const text = plainText(decodeDeck(res.body, charsetFromContentType(res.contentType) || undefined).text);
            const name = fileName(res.url) || 'Text';
            this.showPage(nav, res, { url: res.url, kind: 'text', title: name, view: pageView(name, [{ k: 'pre', children: [{ k: 'text', text }] }], []) });
            return;
        }
        default:
            this.offerDownload(res, nav);
        }
    }

    private offerDownload(res: FetchResult, nav: Nav): void {
        if (this.host.download) { this.host.download(res); }
        // A WTLS CA certificate (WAE Media Types) is not saved: the host offers it to trust
        const ca = mediaType(res.contentType) === 'application/vnd.wap.wtls-ca-certificate' ? certificateName(res.body) : null;
        this.setStatus(ca !== null ? `Certificate authority: ${ca}` : `Downloaded ${fileName(res.url) || res.url}`);
        if (this.card || this.page) { this.resumeTimer(nav.timerLeft); }
    }

    /** A page that is not a deck: shown, and in the history like a card. */
    private showPage(nav: Nav, res: FetchResult, page: Page): void {
        this.loads++;
        if (nav.fresh) { this.newContext(); }
        if (nav.kind === 'prev') { this.history.pop(); }
        else if (nav.kind !== 'reload') { this.history.push({ url: res.url, method: res.redirected ? 'GET' : nav.method, body: res.redirected ? undefined : nav.body, charset: nav.charset }); }
        this.apply(nav.staged);
        this.deck = null;
        this.card = null;
        this.page = page;
        this.page.secure = res.secure || null;
        this.fields = [];
        this.setStatus(res.status >= 400 ? `HTTP ${res.status}` : 'Done');
        this.changed();
    }

    /** WML 1.3: 12.3 Error Handling: validate, check access, build, enter. */
    private deckArrived(res: FetchResult, nav: Nav, source: string, charset: string, wbxml: boolean, decodeProblems: Diagnostic[]): void {
        const v = validateDeck(source, { advice: false });
        // what the spec has the browser recover from is a warning here: it does not refuse
        const diagnostics = decodeProblems.concat(v.diagnostics).map((d) => UA_RECOVERS.indexOf(d.code) >= 0 && d.severity === 'error'
            ? { ...d, severity: 'warning' as const, message: d.message + ' (the browser ignores it)' } : d);
        const errors = countErrors(diagnostics);
        const enter = (nonConformant: boolean): void => {
            const deck = buildDeck(v.doc);
            if (!deck || !deck.cards.length) { this.fail(`${res.url}: not a deck with a card`, nav); return; }
            if (!nav.fresh && nav.from && deck.access) {
                const verdict = accessAllows(deck.access.domain, deck.access.path, nav.from, res.url, 'deck');
                if (!verdict.allowed) { this.fail(verdict.reason!, nav); return; }
            }
            const loaded: LoadedDeck = {
                url: res.url, deck, source, charset,
                method: res.redirected ? 'GET' : nav.method, body: res.redirected ? undefined : nav.body,
                diagnostics, nonConformant, wbxml, fallback: res.fallback, status: res.status, secure: res.secure || null,
                bytes: res.body.length,
            };
            this.showDeck(loaded, nav);
        };
        if (errors && this.strict) {
            this.loads++;
            this.refused = { kind: 'deck', url: res.url, source, diagnostics, secure: res.secure || null };
            this.retry = () => enter(true);
            this.setStatus(`Not valid WML: ${errors} error${errors === 1 ? '' : 's'}, not shown (WML 1.3: 12.3)`, true);
            if (this.card || this.page) { this.resumeTimer(nav.timerLeft); }
            this.changed();
            return;
        }
        enter(false);
    }

    private showDeck(loaded: LoadedDeck, nav: Nav): void {
        this.loads++;
        if (!this.deck || this.deck.url !== loaded.url) { this.unitBytes = {}; this.lastScript = undefined; }
        if (nav.fresh) { this.newContext(); }
        const fragment = splitFragment(nav.url).fragment;
        const card = loaded.deck.card(fragment) || loaded.deck.cards[0];
        this.page = null;
        const marks: string[] = [];
        if (loaded.nonConformant) { marks.push('non-conformant'); }
        if (loaded.fallback) { marks.push('compiled fallback (not WAP)'); }
        if (loaded.status >= 400) { marks.push(`HTTP ${loaded.status}`); }
        if (this.host.onDeckLoaded) { this.host.onDeckLoaded(loaded.url, loaded.source); }
        if (nav.kind === 'reload') {
            // a reload that now passes ends an earlier refusal of the same deck
            this.refused = null;
            this.cachedView = null;
            this.deck = loaded;
            this.card = card;
            this.startTimer(card, 0);
            this.render();
        } else if (nav.kind === 'prev') {
            this.history.pop();
            this.enterCard(loaded, card, 'backward', nav.staged);
        } else {
            this.enterCard(loaded, card, 'forward', nav.staged);
        }
        if (!this.status.error || this.status.text.indexOf('Loading') === 0) {
            this.setStatus(marks.length ? `Done (${marks.join(', ')})` : 'Done');
        }
    }

    /**
     * The entry of a card (WML 1.3: 12.5.1 steps 4-10, 12.5.2 steps 3-7): the setvars applied, a
     * new context for a card that asks (forward only), the card pushed
     * (forward), its onenter event run, which ends the entry if it leaves
     * the card, else the timer started and the card displayed.
     */
    private enterCard(loaded: LoadedDeck, card: Card, dir: 'forward' | 'backward', staged: SetVar[]): void {
        // a card entered: an earlier task's failure is no longer news (one this entry has is set after)
        if (this.status.error) { this.status = { text: 'Done', error: false }; }
        this.apply(staged);
        if (dir === 'forward' && card.newcontext) { this.newContext(); }
        this.deck = loaded;
        this.card = card;
        this.page = null;
        this.refused = null;
        this.cachedView = null;
        if (dir === 'forward') {
            this.history.push({
                url: card.id ? loaded.url + '#' + card.id : loaded.url, method: loaded.method, body: loaded.body, charset: loaded.charset,
            });
        }
        const ev = card.events[dir === 'forward' ? 'onenterforward' : 'onenterbackward'];
        if (ev && ev.kind !== 'noop') {
            if (ev.kind === 'refresh') { this.refreshTask(ev.setvars); return; }
            this.fields = [];
            this.changed();
            this.runTask(ev);
            return;
        }
        this.startTimer(card, 0);
        this.render();
    }

    /** Display the card: its fields take their values (in card order), then it is drawn. */
    private render(): void {
        const card = this.card;
        if (!card) { return; }
        this.fields = [];
        this.cachedView = null;
        const fv = this.fieldVars();
        const probe = this.buildCardView(card);
        probe.fields.forEach((f: Field, i: number) => {
            this.fields[i] = f.kind === 'input' ? initInput(f, fv) : initSelect(f, fv);
        });
        this.changed();
    }

    private fieldVars(): FieldVars {
        return {
            get: (n) => this.getVar(n),
            set: (n, v) => this.setVar(n, v),
            unset: (n) => { delete this.vars[n]; },
            sub: (s) => this.sub(s),
        };
    }

    // ── the timer (WML 1.3: 11.7) ────────────────────────────────────────

    private startTimer(card: Card, resumeLeft: number): void {
        this.stopTimer();
        const t = card.timer;
        if (!t) { return; }
        let value: string;
        if (t.name) {
            value = this.getVar(t.name) || this.sub(t.value);
            if (!isDigits(value)) { return; }
            if (this.getVar(t.name) !== value) { this.setVar(t.name, value); }
        } else {
            value = resumeLeft > 0 ? String(resumeLeft) : trimXmlSpace(this.sub(t.value));
            if (!isDigits(value)) { return; }
        }
        const tenths = parseInt(value, 10);
        if (!(tenths > 0)) { return; }
        const clock = this.host.clock;
        const run: TimerRun = { handle: null, end: clock.now() + tenths * 100, name: t.name, card };
        run.handle = clock.setTimeout(() => {
            if (this.timer !== run) { return; }
            this.timer = null;
            if (this.card !== card || this.page) { return; }
            if (t.name) { this.setVar(t.name, '0'); }
            this.hops = 0;
            const task = card.events.ontimer;
            if (task) { this.runTask(task); }
        }, tenths * 100);
        this.timer = run;
    }

    /** Stop the timer: the time left (tenths, at least 1) and, for a named one, the assignment to stage. */
    private stopTimer(): { left: number; assign: SetVar[] } {
        const t = this.timer;
        if (!t) { return { left: 0, assign: [] }; }
        this.timer = null;
        this.host.clock.clearTimeout(t.handle);
        const left = Math.max(1, Math.ceil((t.end - this.host.clock.now()) / 100));
        return { left, assign: t.name ? [{ name: t.name, value: String(left) }] : [] };
    }

    /** After a task that failed or ran a script: the card is entered again as far as its timer goes. */
    private resumeTimer(left: number): void {
        if (this.card && !this.page) { this.startTimer(this.card, left); }
    }

    // ── images (WML 1.3: 11.9) ───────────────────────────────────────────

    private loadImages(v: View): void {
        for (const img of v.images) {
            const url = img.url;
            if (!url || img.data || this.imageWanted[url] || url.indexOf('data:') === 0) {
                if (url && url.indexOf('data:') === 0 && !img.data) { img.data = url; }
                continue;
            }
            this.imageWanted[url] = true;
            this.inflight++;
            this.host.fetch({ url, method: 'GET', fallback: false }).then((res) => {
                this.inflight--;
                const data = imageData(res);
                if (data) {
                    this.images[url] = data;
                    if (this.view() === v) {
                        for (const i of v.images) { if (i.url === url) { i.data = data; } }
                        if (this.host.onUpdate) { this.host.onUpdate(); }
                    }
                }
            }, () => { this.inflight--; });
        }
    }

    // ── WMLScript (WMLScript: 8.3 WMLScript and URLs) ────────────────────

    private runScript(callUrl: string, referer: string, fetched?: FetchResult, lenient = false): void {
        const call = parseUrlCall(callUrl);
        if (!call) { return; }
        this.inflight++;
        this.setStatus('Executing WMLScript…');
        const nav = { go: undefined as string | undefined, prev: false, refresh: false, newContext: false };
        const browser = {
            getVar: (n: string) => this.getVar(n),
            setVar: (n: string, v: string) => { this.setVar(n, v); },
            go: (u: string) => { nav.go = u; nav.prev = false; },
            prev: () => { if (!nav.newContext) { nav.prev = true; nav.go = undefined; } },
            newContext: () => { nav.newContext = true; nav.prev = false; this.vars = {}; },
            refresh: () => { nav.refresh = true; },
            currentCard: () => this.cardUrl(),
        };
        const unitUrl = resolveUrl(this.cardUrl() || call.unit, call.unit);
        let ran: Unit | undefined;
        this.loadUnit(unitUrl, referer, fetched, lenient).then((loaded) => {
            ran = loaded.unit;
            return this.callFunction(loaded, call.fn, call.args, referer, browser, 0);
        }).then((r) => {
            this.inflight--;
            if (ran && r.peak) {
                this.lastScript = { url: unitUrl, fn: call.fn, steps: r.steps, stack: r.peak.stack, frames: r.peak.frames,
                    varSlots: r.peak.slots, arena: measureUnit(ran).arena };
            }
            this.scriptEnded(r, nav);
        }, (err: unknown) => {
            this.inflight--;
            if (isRefused(err)) {
                // WMLScript fetched as text compiles strictly; "Run anyway" compiles it leniently
                this.loads++;
                this.refused = err.refusal;
                this.retry = () => this.runScript(callUrl, referer, fetched, true);
            }
            this.scriptEnded({ value: mkInvalid(), error: errorText(err), output: [], steps: 0 }, nav);
        });
    }

    /** WMLScript Libraries: 11 WMLBROWSER: what a script asked of the browser, done once it has ended. */
    private scriptEnded(r: RunResult, nav: { go?: string; prev: boolean; refresh: boolean; newContext: boolean }): void {
        if (nav.newContext) { this.history = this.history.length ? [this.history[this.history.length - 1]] : []; }
        if (r.error) {
            this.setStatus(`WMLScript error: ${r.error}`, true);
            this.resumeTimer(0);
            return;
        }
        this.setStatus('Done');
        if (nav.go !== undefined && nav.go !== '') {
            this.runTask(goTask(nav.go));
        } else if (nav.prev) {
            this.runTask({ kind: 'prev', setvars: [] });
        } else if (nav.refresh) {
            this.refreshTask([]);
        } else {
            this.resumeTimer(0);
        }
    }

    /** Fetch a unit: compiled, or source compiled here (strictly: a unit with errors is refused, "Run anyway" compiles it leniently, as does a browser not checking conformance). */
    private loadUnit(url: string, referer: string, fetched?: FetchResult, lenient = false): Promise<{ url: string; unit: Unit; source?: string; debug?: DebugInfo }> {
        const got = fetched ? Promise.resolve(fetched) : this.host.fetch({ url, method: 'GET' });
        return got.then((res) => {
            if (res.status >= 400) { throw new Error(`WMLScript unit not loaded: ${url} (HTTP ${res.status})`); }
            if (res.cookies !== undefined) { this.cookies = res.cookies; }
            this.unitBytes[res.url] = res.body.length;
            let unit: Unit | undefined;
            let source: string | undefined;
            let debug: DebugInfo | undefined;
            if (isCompiledScript(res.contentType, res.url)) {
                const r = readUnit(res.body);
                if (!r.unit) { throw new Error(`${res.url}: ${r.diagnostics.length ? r.diagnostics[0].message : 'not a WMLScript unit'}`); }
                unit = r.unit;
            } else {
                source = decodeDeck(res.body, charsetFromContentType(res.contentType) || undefined).text;
                const c = compileUnit(source, { lenient: lenient || !this.strict });
                if (!c.unit) {
                    const n = countErrors(c.diagnostics);
                    const first = c.diagnostics.length ? ': ' + c.diagnostics[0].message : '';
                    const refused: Refused = {
                        refusal: { kind: 'script', url: res.url, source, diagnostics: c.diagnostics },
                        message: `${res.url}: ${n} compile error${n === 1 ? '' : 's'}${first}`,
                    };
                    throw refused;
                }
                unit = c.unit;
                debug = c.debug;
            }
            const access = unitAccess(unit, referer, res.url);
            if (access) { throw new Error(access); }
            return { url: res.url, unit, source, debug };
        });
    }

    /** Run `fn` of a loaded unit to its end, answering what it waits for. */
    private callFunction(loaded: { url: string; unit: Unit; source?: string; debug?: DebugInfo }, fn: string, args: Value[],
                         referer: string, browser: VmHost['browser'], depth: number): Promise<RunResult> {
        const host: VmHost = {
            browser, base: loaded.url, referer,
            floatSupported: this.options.floatSupported,
            print: (t) => { if (this.host.onConsole) { this.host.onConsole(t); } },
            dialog: () => PENDING,
            callUrl: () => PENDING,
            loadString: () => PENDING,
            random: this.host.random,
        };
        const vm = new Vm(loaded.unit, host, { maxSteps: this.options.maxSteps || 10000000 });
        if (!vm.start(fn, args)) { return Promise.resolve(vm.result!); }
        const answer = (m: Vm): Promise<void> => this.answerWait(m, loaded.url, browser, depth);
        if (this.host.debugger) {
            return this.host.debugger.run(vm, { url: loaded.url, source: loaded.source, debug: loaded.debug }, answer);
        }
        return new Promise<RunResult>((resolve) => {
            const loop = (): void => {
                if (vm.run() !== 'waiting') { resolve(vm.result!); return; }
                answer(vm).then(loop, (e: unknown) => { vm.fail(errorText(e)); loop(); });
            };
            loop();
        });
    }

    /** What a waiting VM waits for: a dialog, an external function, a loadString. */
    private answerWait(vm: Vm, unitUrl: string, browser: VmHost['browser'], depth: number): Promise<void> {
        const w = vm.wait!;
        if (w.kind === 'dialog') {
            return this.ask(w.request).then((a) => { vm.resume(a); });
        }
        if (w.kind === 'loadString') {
            const url = resolveUrl(unitUrl, w.url);
            return this.host.fetch({ url, method: 'GET', fallback: false }).then((res) => {
                if (res.status >= 400) { vm.resume(res.status); return; }
                if (mediaType(res.contentType) !== trimXmlSpace(w.contentType)) { vm.resume(null); return; }
                vm.resume(decodeDeck(res.body, charsetFromContentType(res.contentType) || undefined).text);
            }, () => { vm.resume(null); });
        }
        // WMLScript: 6.4.2.2 External Functions: its unit's URL relative to the caller's
        if (depth + 1 >= MAX_EXTERNAL_DEPTH) {
            return Promise.reject(new Error(`external calls nested deeper than ${MAX_EXTERNAL_DEPTH}`));
        }
        const target = resolveUrl(unitUrl, w.url);
        return this.loadUnit(splitFragment(target).base, unitUrl).then((loaded) =>
            this.callFunction(loaded, w.functionName, w.args, unitUrl, browser, depth + 1)).then((r) => {
            if (r.error) { vm.fail(`${w.url}#${w.functionName}: ${r.error}`); return; }
            if (r.exited) { vm.exit(r.value); return; }
            vm.resume(r.value);
        });
    }

    /** A dialog: the host asks the user; the script waits. */
    private ask(req: DialogRequest): Promise<string | boolean | null> {
        if (!this.host.dialog) {
            return Promise.resolve(req.type === 'confirm' ? true : req.type === 'prompt' ? (req.defaultInput || '') : '');
        }
        this.dialog = req;
        if (this.host.onUpdate) { this.host.onUpdate(); }
        return new Promise<string | boolean | null>((resolve) => {
            let settled = false;
            const done = (v: string | boolean | null): void => {
                if (settled) { return; }
                settled = true;
                this.dialog = null;
                this.pendingAnswer = null;
                if (this.host.onUpdate) { this.host.onUpdate(); }
                resolve(v);
            };
            this.pendingAnswer = done;
            this.host.dialog!(req).then(done, () => done(null));
        });
    }

    // ── for hosts and tests ──────────────────────────────────────────────

    /** A read-only summary of the state (the harness, Android's testhooks, Page info). */
    /** How what is on screen came: over WTLS or TLS (the padlock), else null. */
    get secure(): SecureInfo | null {
        if (this.refused) { return this.refused.secure || null; }
        if (this.page) { return this.page.secure || null; }
        return this.deck ? this.deck.secure : null;
    }

    /** What the browser holds now, for Page info against a device profile (core/memory). */
    memory(): RuntimeMemory {
        let varBytes = 0, longestName = 0, longestValue = 0, count = 0;
        for (const name of Object.keys(this.vars)) {
            const n = utf8Encode(name).length, v = utf8Encode(this.vars[name]).length;
            count++;
            varBytes += n + 1 + v + 1;
            longestName = Math.max(longestName, n);
            longestValue = Math.max(longestValue, v);
        }
        let historyBytes = 0, largestPost = 0;
        for (const h of this.history) {
            historyBytes += utf8Encode(h.url).length + 1;
            if (h.body) {
                const b = utf8Encode(h.body).length;
                historyBytes += b + 1;
                largestPost = Math.max(largestPost, b);
            }
        }
        let units = 0, unitBytes = 0;
        for (const u of Object.keys(this.unitBytes)) { units++; unitBytes += this.unitBytes[u]; }
        const r: RuntimeMemory = {
            vars: { count, bytes: varBytes, longestName, longestValue },
            history: { depth: this.history.length, bytes: historyBytes, largestPost },
            units: { count: units, bytes: unitBytes },
            postBody: this.largestPost,
        };
        if (this.deck && !this.page) {
            const d = this.deck;
            if (!d.dom) { d.dom = domOf(d.deck.root); }
            const counts = this.card ? cardCounts(this.card.el) : { focus: 0, options: 0 };
            r.deck = {
                url: d.url, bytes: d.bytes, wbxml: d.wbxml, dom: d.dom, cards: d.deck.cards.length,
                card: this.card ? this.card.id : '', focus: counts.focus, dos: this.card ? this.card.dos.length : 0, options: counts.options,
            };
        }
        if (this.lastScript) { r.script = this.lastScript; }
        if (this.cookies !== undefined) { r.cookies = this.cookies; }
        return r;
    }

    inspect(): {
        url: string; deck: string; card: string; title: string; cards: number; history: number; deckHistory: number;
        vars: { [name: string]: string }; status: string; error: boolean; dialog: boolean; refused: boolean;
        inflight: number; nonConformant: boolean; page: string; loads: number;
    } {
        let decks = 0;
        for (let i = this.history.length - 2; i >= 0; i--) {
            if (splitFragment(this.history[i].url).base !== splitFragment(this.history[i + 1].url).base) { decks++; }
        }
        return {
            url: this.deck ? this.deck.url : this.page ? this.page.url : '',
            deck: this.deck ? this.deck.url : '',
            card: this.card && !this.page ? this.card.id : this.page ? this.page.kind : '',
            title: this.title(),
            cards: this.deck && !this.page ? this.deck.deck.cards.length : this.page ? 1 : 0,
            history: this.history.length,
            deckHistory: decks,
            vars: copy(this.vars),
            status: this.status.text,
            error: this.status.error,
            dialog: !!this.dialog,
            refused: !!this.refused,
            inflight: this.inflight,
            nonConformant: !!(this.deck && this.deck.nonConformant),
            page: this.page ? this.page.kind : this.deck ? 'deck' : '',
            loads: this.loads,
        };
    }
}

// ── helpers ──────────────────────────────────────────────────────────────

/** A unit refused for its compile errors (a plain object: an Error subclass loses its prototype in ES5). */
interface Refused { refusal: Refusal; message: string; }

function isRefused(e: unknown): e is Refused { return !!e && !!(e as Refused).refusal; }

function copy(o: { [k: string]: string }): { [k: string]: string } {
    const out: { [k: string]: string } = {};
    for (const k of Object.keys(o)) { out[k] = o[k]; }
    return out;
}

function errorText(e: unknown): string {
    return e && (e as Error).message ? (e as Error).message : String(e);
}

function goTask(href: string): Task {
    return {
        kind: 'go', href, method: 'get', sendreferer: false, acceptCharset: '', noCache: false,
        enctype: 'application/x-www-form-urlencoded', postfields: [], setvars: [],
    };
}

/** WMLScript: 8.3 WMLScript and URLs: a URL that calls a function of a unit (by its name: other URLs are fetched and their type decides). */
export function isScriptCall(url: string): boolean {
    const f = splitFragment(url);
    let base = f.base;
    let has = f.hasFragment;
    if (!has) {
        const esc = url.indexOf('%23');
        if (esc < 0) { return false; }
        base = url.substring(0, esc);
        has = true;
    }
    const q = base.indexOf('?');
    const p = (q < 0 ? base : base.substring(0, q)).toLowerCase();
    return has && (p.substring(p.length - 5) === '.wmls' || p.substring(p.length - 6) === '.wmlsc');
}

/** WML 1.3: 9.5.1 The Go Element: the first charset of accept-charset the browser knows, else the deck's. */
export function goCharset(acceptCharset: string, deckCharset: string): string {
    let name = '';
    for (let i = 0; i <= acceptCharset.length; i++) {
        const c = acceptCharset.charAt(i);
        if (i === acceptCharset.length || c === ',' || c === ' ' || c === '\t') {
            const cs = name ? charsetByName(name) : '';
            if (cs) { return cs; }
            name = '';
        } else {
            name += c;
        }
    }
    return deckCharset || 'utf-8';
}

/** WMLScript: 6.7.2 Access Control: a unit's use access against its caller; the reason it refuses, or ''. */
function unitAccess(unit: Unit, referer: string, url: string): string {
    let domain: string | undefined;
    let path: string | undefined;
    for (const p of unit.pragmas) {
        const c = unit.constants[p.indices[0]];
        const v = c && typeof c.value === 'string' ? c.value : '';
        if (p.type === PRAGMA_ACCESS_DOMAIN) { domain = v; }
        if (p.type === PRAGMA_ACCESS_PATH) { path = v; }
    }
    if (domain === undefined && path === undefined) { return ''; }
    const verdict = accessAllows(domain || undefined, path || undefined, referer, url, 'unit');
    return verdict.allowed ? '' : verdict.reason!;
}

/** An image reply as a data: URI: WBMP drawn as BMP, other images as they are; '' for anything else. */
function imageData(res: FetchResult): string {
    if (res.status >= 400) { return ''; }
    const t = mediaType(res.contentType);
    const p = parseUrl(res.url).path.toLowerCase();
    if (t === 'image/vnd.wap.wbmp' || p.substring(p.length - 5) === '.wbmp' ||
        (t.indexOf('image/') !== 0 && res.body.length > 4 && res.body[0] === 0 && res.body[1] === 0)) {
        return wbmpDataUri(res.body);
    }
    if (t.indexOf('image/') === 0) { return 'data:' + t + ';base64,' + base64Encode(res.body); }
    return '';
}

function pageView(title: string, body: ViewNode[], images: { url: string; localsrc: string; data: string }[]): View {
    return { title, body, links: [], fields: [], images, dos: [] };
}

function errorPage(url: string, message: string): Page {
    return { url, kind: 'text', title: 'Error', view: pageView('Error', [{ k: 'p', align: 'left', nowrap: false, children: [{ k: 'text', text: message }] }], []) };
}

