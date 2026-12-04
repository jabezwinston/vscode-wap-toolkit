/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * Diagnostics: the one shape every validator, compiler, decoder and the
 * browser report problems in, and the one way they are printed.
 *
 *   deck.wml:12:20: error[WML0412]: <go method="put">: method must be "get" or "post"
 *      12 |   <go href="a.wml" method="put"/>
 *         |                    ^^^^^^^^^^^^
 *      = spec: WML 1.3: 9.5.1 The Go Element
 *      = help: use method="post" to send the postfields in the request body
 *
 * Every code is registered (registerCodes) with what docs/diagnostics.md
 * says about it, so a code means one thing everywhere it is reported.
 */

export type Severity = 'error' | 'warning' | 'info';

/** A source span: offsets into the text (or bytes) the diagnostic is about. */
export interface Span {
    start: number;
    end: number;
}

export interface Related extends Span {
    message: string;
}

export interface Diagnostic extends Span {
    /** Stable code: a family (XML, WML, WBX, WMLS, WMLSC, NET, MEM) and a number. */
    code: string;
    severity: Severity;
    /** One sentence; quotes the offending value. */
    message: string;
    /** The section it breaks, as a spec tag: "WML 1.3: 9.5.1 The Go Element". */
    spec?: string;
    /** The conformance item, when one applies: "WML-S-66". */
    scr?: string;
    /** How to fix it. */
    help?: string;
    related?: Related[];
    /** The offsets are bytes of a binary source (WBXML, bytecode), not characters. */
    bytes?: boolean;
}

// ── The code registry ─────────────────────────────────────────────────────

/** What is known of a code before any instance of it is reported. */
export interface CodeInfo {
    severity: Severity;
    /** A short title, for the docs and for hovers. */
    title: string;
    spec?: string;
    scr?: string;
    help?: string;
}

const REGISTRY: { [code: string]: CodeInfo } = {};

/** Register a family's codes. A code may be registered only once. */
export function registerCodes(table: { [code: string]: CodeInfo }): void {
    for (const code of Object.keys(table)) {
        if (Object.prototype.hasOwnProperty.call(REGISTRY, code)) {
            throw new Error(`diagnostic code ${code} is registered twice`);
        }
        REGISTRY[code] = table[code];
    }
}

export function codeInfo(code: string): CodeInfo | undefined {
    return Object.prototype.hasOwnProperty.call(REGISTRY, code) ? REGISTRY[code] : undefined;
}

/** Every registered code, sorted (for docs/diagnostics.md). */
export function allCodes(): string[] {
    return Object.keys(REGISTRY).sort();
}

// ── Collecting ────────────────────────────────────────────────────────────

/** Extra fields of one report; the registry supplies spec/scr/help unless given. */
export interface ReportExtra {
    spec?: string;
    scr?: string;
    help?: string;
    related?: Related[];
    severity?: Severity;
}

/** Collects diagnostics of one source, defaults from the registry. */
export class Reporter {
    readonly list: Diagnostic[] = [];

    constructor(readonly bytes = false) {}

    report(code: string, start: number, end: number, message: string, extra: ReportExtra = {}): Diagnostic {
        const info = codeInfo(code);
        if (!info) { throw new Error(`diagnostic code ${code} is not registered`); }
        const d: Diagnostic = {
            code,
            severity: extra.severity || info.severity,
            message,
            start,
            end: Math.max(start, end),
        };
        const spec = extra.spec !== undefined ? extra.spec : info.spec;
        const scr = extra.scr !== undefined ? extra.scr : info.scr;
        const help = extra.help !== undefined ? extra.help : info.help;
        if (spec) { d.spec = spec; }
        if (scr) { d.scr = scr; }
        if (help) { d.help = help; }
        if (extra.related && extra.related.length) { d.related = extra.related; }
        if (this.bytes) { d.bytes = true; }
        this.list.push(d);
        return d;
    }

    get errorCount(): number { return countErrors(this.list); }
}

export function countErrors(list: Diagnostic[]): number {
    let n = 0;
    for (const d of list) { if (d.severity === 'error') { n++; } }
    return n;
}

/** Diagnostics in source order (then errors before warnings). */
export function sortDiagnostics(list: Diagnostic[]): Diagnostic[] {
    const rank: { [s: string]: number } = { error: 0, warning: 1, info: 2 };
    return list.slice().sort((a, b) => a.start - b.start || rank[a.severity] - rank[b.severity] || a.end - b.end);
}

// ── Positions ─────────────────────────────────────────────────────────────

/** 0-based line and column of an offset. */
export interface LineCol {
    line: number;
    col: number;
}

/** Offsets ↔ lines of a text (a line ends at \n; \r\n counts as one end). */
export class LineIndex {
    private readonly starts: number[] = [0];

    constructor(readonly text: string) {
        for (let i = 0; i < text.length; i++) {
            if (text.charCodeAt(i) === 0x0A) { this.starts.push(i + 1); }
        }
    }

    get lineCount(): number { return this.starts.length; }

    lineCol(offset: number): LineCol {
        const o = Math.max(0, Math.min(offset, this.text.length));
        let lo = 0;
        let hi = this.starts.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.starts[mid] <= o) { lo = mid; } else { hi = mid - 1; }
        }
        return { line: lo, col: o - this.starts[lo] };
    }

    offset(line: number, col: number): number {
        const l = Math.max(0, Math.min(line, this.starts.length - 1));
        return Math.min(this.starts[l] + col, this.lineEnd(l));
    }

    lineStart(line: number): number { return this.starts[line]; }

    /** End of a line's text (before its \r\n or \n). */
    lineEnd(line: number): number {
        let e = line + 1 < this.starts.length ? this.starts[line + 1] - 1 : this.text.length;
        if (e > this.starts[line] && this.text.charCodeAt(e - 1) === 0x0D) { e--; }
        return e;
    }

    lineText(line: number): string { return this.text.substring(this.starts[line], this.lineEnd(line)); }
}

// ── Printing ──────────────────────────────────────────────────────────────

function pad(s: string, n: number): string {
    while (s.length < n) { s = ' ' + s; }
    return s;
}

function hexOffset(n: number): string {
    let h = n.toString(16);
    while (h.length < 4) { h = '0' + h; }
    return '0x' + h;
}

/** A diagnostic's text in its three parts, for a view that lays them out itself. */
export interface DiagnosticParts {
    /** `file:line:col: severity[CODE]: message`. */
    head: string;
    /** The source line and the line underlining the span, column-aligned (empty for a binary source). */
    excerpt: string[];
    /** `note: …`, `spec: …`, `help: …`, without the `=` gutter. */
    notes: string[];
}

/**
 * A diagnostic's parts. `source` is the text the offsets are in (omit it for
 * a binary source: the offset is printed). `dedent` drops the source line's
 * indentation from the excerpt, for a narrow screen; the underline keeps its
 * column.
 */
export function diagnosticParts(d: Diagnostic, fileName: string, source?: string | LineIndex, dedent = false): DiagnosticParts {
    const what = `${d.severity}[${d.code}]: ${d.message}`;
    const parts: DiagnosticParts = { head: '', excerpt: [], notes: [] };
    if (d.bytes || source === undefined) {
        parts.head = `${fileName}: ${d.bytes ? 'byte ' + hexOffset(d.start) + ': ' : ''}${what}`;
    } else {
        const idx = typeof source === 'string' ? new LineIndex(source) : source;
        const at = idx.lineCol(d.start);
        parts.head = `${fileName}:${at.line + 1}:${at.col + 1}: ${what}`;
        const num = String(at.line + 1);
        const text = idx.lineText(at.line);
        const endCol = d.end > d.start ? Math.min(idx.lineCol(d.end).line === at.line ? idx.lineCol(d.end).col : text.length, text.length) : at.col + 1;
        const width = Math.max(1, endCol - at.col);
        let indent = 0;
        if (dedent) {
            while (indent < at.col && indent < text.length && (text.charAt(indent) === ' ' || text.charAt(indent) === '\t')) { indent++; }
        }
        let lead = '';
        for (let i = indent; i < at.col && i < text.length; i++) { lead += text.charAt(i) === '\t' ? '\t' : ' '; }
        let marks = '';
        for (let i = 0; i < width; i++) { marks += '^'; }
        parts.excerpt.push(`${pad(num, 4)} | ${text.substring(indent)}`);
        parts.excerpt.push(`${pad('', 4)} | ${lead}${marks}`);
        for (const r of d.related || []) {
            const rat = idx.lineCol(r.start);
            parts.notes.push(`note: ${r.message} (line ${rat.line + 1}, column ${rat.col + 1})`);
        }
    }
    if (d.spec) { parts.notes.push(`spec: ${d.spec}${d.scr ? ' (' + d.scr + ')' : ''}`); }
    else if (d.scr) { parts.notes.push(`conformance: ${d.scr}`); }
    if (d.help) { parts.notes.push(`help: ${d.help}`); }
    return parts;
}

/**
 * One diagnostic as text: the location, the message, the source line with
 * the span underlined, and the spec and help notes. `source` is the text
 * the offsets are in (omit it for a binary source: the offset is printed).
 */
export function formatDiagnostic(d: Diagnostic, fileName: string, source?: string | LineIndex): string {
    const parts = diagnosticParts(d, fileName, source);
    const lines = [parts.head].concat(parts.excerpt);
    for (const n of parts.notes) { lines.push(`${pad('', 4)} = ${n}`); }
    return lines.join('\n');
}

/** All of a source's diagnostics, sorted, then a count line. */
export function formatReport(list: Diagnostic[], fileName: string, source?: string): string {
    const idx = source === undefined ? undefined : new LineIndex(source);
    const parts = sortDiagnostics(list).map((d) => formatDiagnostic(d, fileName, idx));
    const errors = countErrors(list);
    const warnings = list.filter((d) => d.severity === 'warning').length;
    parts.push(`${fileName}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`);
    return parts.join('\n\n');
}
