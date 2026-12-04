/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 01-Dec-2026
 *
 * The toolkit's stable entry point for code outside VS Code (out/api.js):
 *
 *   - wap-browser-c's spec suites, which run this toolkit as a second test
 *     subject (tests/spec/wmls/*_vscode.js, tests/spec/wsp/status_vscode.js,
 *     tests/compilers/*\/vscode_*.js);
 *   - WAP-Browser-Android's test servers (tools/wap-test-server.mjs,
 *     tools/wsp-test-gateway.mjs);
 *   - command-line use.
 *
 * Its shape is fixed: what sits behind it (src/core, src/node) may change,
 * these callers do not.
 * Loads in plain Node: nothing here, or below it, needs the vscode module.
 */

import { compileUnit } from './core/wmls/compile';
import { Unit as WmlsUnit } from './core/wmls/unit';
import { verifyUnit } from './core/wmls/verify';
import { formatWmls } from './core/wmls/format';
import { Vm } from './core/wmls/vm';
import { BrowserHost, VmHost } from './core/wmls/lib';
import {
    Value as WmlsValue, mkBool, mkFloat, mkInt, mkInvalid, mkString, toStringValue as valueToString, typeName,
} from './core/wmls/values';
import { compileWmls, decodeWml, decodeWmlsc, disassembleWmlsc, encodeWml } from './core/toolchain';
import { validateDeck } from './core/wml/validate';
import { formatDeck } from './core/wml/layout';
import { Diagnostic, formatReport } from './core/util/diag';
import { decodeDeck, encodeChar, setEastAsianDecoder } from './core/util/charset';
import { ByteReader, encodeMbUint32 } from './core/util/bytes';
import {
    statusToHttp, httpToStatus, CONTENT_TYPES, contentTypeCode,
    WSP_CONNECT, WSP_CONNECT_REPLY, WSP_REPLY, WSP_DISCONNECT, WSP_GET, WSP_POST,
    encodeGet, encodePost, encodeConnect, encodeConnectReply, encodeReply, decodeReply, decodeRequest,
} from './core/net/wsp';
import { WTP_INVOKE, WTP_RESULT, WTP_ACK, parseWtp, wtpInvoke, wtpResult, wtpAck } from './core/net/wtp';
import { WtlsServer } from './core/net/wtls/server';
import { WtlsClient, wtlsFailureKind } from './core/net/wtls/client';
import { GatewayPort } from './core/net/gateway';
import {
    certificateName, idField, makeCertificate, parseCertificate, signedBy, textIdentifier, verifyChain,
} from './core/net/wtls/cert';
import { hmacSha1, prf, sha1, Sha1 } from './core/net/wtls/sha1';
import { Rc5 } from './core/net/wtls/rc5';
import { rsaDecrypt, rsaEncrypt, rsaPrivate, rsaPublic, rsaSign, rsaVerify } from './core/net/wtls/rsa';
import { checksum, ReplayWindow, RecordCipher } from './core/net/wtls/record';
import { createGatewayCertificates, generateRsaKey, readGatewayKey, writeGatewayCertificates } from './node/wtlsKeys';
import { NodeDatagram } from './node/udp';
import { DEFAULT_PROFILE, MEASURES, PROFILES, profileById } from './core/memory/profiles';
import { domFor, measureDeck } from './core/memory/deck';
import { measureUnit } from './core/memory/unit';
import { checkDeck, checkUnit, deckRows, formatRows, profileTitle, runtimeRows, unitRows } from './core/memory/report';

/** Version of this interface; raised only by an incompatible change. */
export const API_VERSION = 1;

// ── WMLScript ─────────────────────────────────────────────────────────────

/** A WMLScript value (opaque: build one with `wmls.values`, read it the same way). */
export type Value = WmlsValue;

/** A decoded bytecode unit (opaque). */
export type Unit = WmlsUnit;

export type ValueType = 'integer' | 'float' | 'string' | 'boolean' | 'invalid';

/** What a script sees of the browser that runs it (WMLScript Libraries: 10, 11). */
export interface WmlsHost {
    /** The browser context's variables; WMLBrowser.setVar writes here. */
    vars?: Map<string, string>;
    /** The current card's absolute URL (deck#card); '' when there is none. */
    card?: string;
    /** The unit's own URL (URL.getBase). */
    base?: string;
    /** The URL of the resource that called the unit (URL.getReferer). */
    referer?: string;
    /** false: an integer-only device (WMLScript: 13). */
    floatSupported?: boolean;
    /** Instruction budget before the run is stopped (default 1,000,000). */
    maxSteps?: number;
    go?(url: string): void;
    prev?(): void;
    refresh?(): void;
    newContext?(): void;
    /**
     * URL.loadString: the content, or for a failed load the scheme's error
     * code (for HTTP and WSP the HTTP status); null/undefined: cannot load.
     */
    loadString?(url: string, contentType: string): string | number | null | undefined;
    /** An external call (CALL_URL): the callee's result; throw to fail it (fatal). */
    callUrl?(url: string, functionName: string, args: Value[]): Value;
}

export interface RunResult {
    value: Value;
    /** Set when the run ended in a fatal error (WMLScript: 12.3). */
    error?: string;
    errorKind?: string;
    output: string[];
    steps: number;
}

export const wmls = {
    /**
     * Compile WMLScript source to bytecode (core/wmls). Throws when the unit
     * has any error, with every error in the message; `strict: false` (a
     * browser's "run anyway") writes the code past the errors it can.
     */
    compile(source: string, options: { strict?: boolean } = {}): Uint8Array {
        return compileWmls(source, options);
    },
    /** Decode bytecode (WMLScript: 9). Throws when it cannot be read. */
    decode(bytes: Uint8Array): Unit {
        return decodeWmlsc(bytes);
    },
    /** The integrity and validity problems of a unit (WMLScript: 11.1, 11.2); [] when sound. */
    verify(unit: Unit): string[] {
        return verifyUnit(unit).filter((d) => d.severity === 'error').map((d) => d.message);
    },
    /** Call `functionName` (which must be extern) with `args`. */
    run(unit: Unit | Uint8Array, functionName: string, args: Value[] = [], host: WmlsHost = {}): RunResult {
        let mod: Unit;
        try {
            mod = unit instanceof Uint8Array ? wmls.decode(unit) : unit;
        } catch (e) {
            return { value: mkInvalid(), error: String(e instanceof Error ? e.message : e), output: [], steps: 0 };
        }
        const vars = host.vars || new Map<string, string>();
        const browser: BrowserHost = {
            getVar: (name) => vars.get(name),
            setVar: (name, value) => { vars.set(name, value); },
            go: (url) => { if (host.go) { host.go(url); } },
            prev: () => { if (host.prev) { host.prev(); } },
            refresh: () => { if (host.refresh) { host.refresh(); } },
            newContext: () => { vars.clear(); if (host.newContext) { host.newContext(); } },
            currentCard: () => host.card || '',
        };
        const vmHost: VmHost = {
            browser, base: host.base || '', referer: host.referer || '', floatSupported: host.floatSupported !== false,
        };
        if (host.loadString) { vmHost.loadString = host.loadString; }
        if (host.callUrl) { vmHost.callUrl = host.callUrl; }
        const vm = new Vm(mod, vmHost, { maxSteps: host.maxSteps || 1000000 });
        if (vm.start(functionName, args) && vm.run() === 'waiting') { vm.stop('the host did not answer at once'); }
        const r = vm.result!;
        return { value: r.value, error: r.error, errorKind: r.errorKind, output: r.output, steps: r.steps };
    },
    /** Every problem of a unit (core/wmls): lexical, syntactic, the checks, and the bytecode's limits. */
    check(source: string): { diagnostics: Diagnostic[]; errorCount: number } {
        const r = compileUnit(source);
        return { diagnostics: r.diagnostics, errorCount: r.errorCount };
    },
    /** The unit with its indentation and spacing fixed, line for line; null when a string or comment does not end. */
    format(source: string): string | null {
        const r = formatWmls(source);
        return r === undefined ? null : r;
    },
    /** A unit (or its bytes) as assembly text (WMLScript: 10). Throws when the bytes cannot be read. */
    disassemble(unit: Unit | Uint8Array): string {
        return disassembleWmlsc(unit);
    },
    values: {
        integer: mkInt,
        float: mkFloat,
        string: mkString,
        boolean: mkBool,
        invalid: mkInvalid,
        typeOf: (v: Value): ValueType => typeName(v),
        /** The value as WMLScript converts it to a string (WMLScript: 6.8). */
        toString: valueToString,
        /** An integer's or float's number; undefined for any other type. */
        toNumber(v: Value): number | undefined {
            return v.type === 0 || v.type === 1 ? v.value : undefined;
        },
    },
};

// ── WBXML ─────────────────────────────────────────────────────────────────

export const wbxml = {
    /**
     * WML text → WBXML (WAP-192, WML 1.3: 14). Throws when the deck has any
     * error (core/wml/validate), with every error in the message.
     */
    encode(wml: string): Uint8Array {
        return encodeWml(wml);
    },
    /**
     * WBXML → WML text; `charset` is the transport's, when the document
     * names none. A document cut short gives what was read; one with no
     * root element throws ("Unexpected end of WBXML data" when it ends early).
     */
    decode(bytes: Uint8Array, charset?: string): string {
        return decodeWml(bytes, charset);
    },
};

// ── WML ───────────────────────────────────────────────────────────────────

export const wml = {
    /** Every problem of a deck (core/wml/validate): XML, the WML 1.3 DTD and the spec's rules. */
    validate(source: string): { diagnostics: Diagnostic[]; errorCount: number } {
        const r = validateDeck(source);
        return { diagnostics: r.diagnostics, errorCount: r.errorCount };
    },
    /** The deck laid out (white space changed only where WML cannot tell); null if it is not well-formed. */
    format(source: string): string | null {
        const r = formatDeck(source);
        return r.text === undefined ? null : r.text;
    },
    /** Diagnostics as the compiler prints them (rustc style). */
    report(diagnostics: Diagnostic[], fileName: string, source?: string): string {
        return formatReport(diagnostics, fileName, source);
    },
};

// ── Character sets ────────────────────────────────────────────────────────

// Node's TextDecoder (full ICU) reads the East Asian charsets core has no table for
setEastAsianDecoder((bytes, name) => {
    try { return new TextDecoder(name).decode(bytes); } catch { return null; }
});

export const charset = {
    /** A deck's bytes as text, by BOM, transport charset, XML declaration, else UTF-8 (WML 1.3: 6). */
    decodeDeck(bytes: Uint8Array, transportCharset?: string): { text: string; charset: string } {
        const d = decodeDeck(bytes, transportCharset);
        return { text: d.text, charset: d.charset };
    },
    /** A code point's bytes in `name`, or null when the charset has no such character. */
    encodeChar(codePoint: number, name: string): number[] | null {
        return encodeChar(codePoint, name);
    },
};

// ── WSP / WTP ─────────────────────────────────────────────────────────────

/** Well-known content types (WSP Table 40): media type → code. */
const CONTENT_TYPE_CODES: { [media: string]: number } = {};
CONTENT_TYPES.forEach((m, i) => { CONTENT_TYPE_CODES[m] = i; });

export const wsp = {
    /** WSP status → HTTP status (WSP Table 36). */
    statusToHttp,
    /** HTTP status → WSP status (WSP Table 36); an unassigned one gets its class's first code. */
    httpToStatus,
    /** uintvar (WSP: 8.1.2) */
    encodeUintvar(value: number): Uint8Array { return encodeMbUint32(value); },
    decodeUintvar(bytes: Uint8Array, offset: number): { value: number; consumed: number } {
        const r = new ByteReader(bytes, offset);
        const value = r.mbUint32('a uintvar');
        return { value, consumed: r.pos - offset };
    },
    /** PDU types (WSP Table 34) */
    pdu: {
        CONNECT: WSP_CONNECT, CONNECT_REPLY: WSP_CONNECT_REPLY, REPLY: WSP_REPLY,
        DISCONNECT: WSP_DISCONNECT, GET: WSP_GET, POST: WSP_POST,
    },
    /** WTP PDU types (WTP: 8.2.4) */
    wtp: { INVOKE: WTP_INVOKE, RESULT: WTP_RESULT, ACK: WTP_ACK },
    /** Well-known content types: media type → code (WSP Table 40) */
    contentTypes: CONTENT_TYPE_CODES as Readonly<Record<string, number>>,
    /** A media type's Table 40 code; -1 when it has none. */
    contentTypeCode,
    /**
     * The PDUs, both ways, headers as HTTP text (lower-case names; Set-Cookie
     * a list): what the browser sends and reads, and what a server reads and
     * sends (core/net/wsp).
     */
    encodeGet, encodePost, encodeConnect, encodeConnectReply, encodeReply, decodeReply, decodeRequest,
    /** WTP framing (core/net/wtp): Invoke and Ack (the initiator's), Result (the responder's), any read. */
    wtpInvoke, wtpResult, wtpAck, parseWtp,
};

// ── WTLS ──────────────────────────────────────────────────────────────────

export const wtls = {
    /**
     * The gateway side (core/net/wtls/server), without sockets:
     * `new WtlsServer({ key, chain, random })`, then per datagram
     * `receive(peer, bytes, send)` → its application data (the handshakes done
     * behind it), and `seal(peer, reply)` → the record to send back.
     */
    WtlsServer,
    /** The browser side: `GatewayPort(new NodeDatagram(), new WtlsClient({...}), settings)` is an HttpPort to a gateway. */
    WtlsClient, GatewayPort, NodeDatagram, wtlsFailureKind,
    /** WTLS certificates (WTLS: 10.5.2): made, read, checked against trusted CAs; a text Identifier's fields. */
    makeCertificate, parseCertificate, verifyChain, certificateName, signedBy, idField, textIdentifier,
    /** The cryptography (wap-browser-c's spec/wtls runs its vectors through it): SHA-1, HMAC, the PRF, RC5-CBC, RSA. */
    crypto: { sha1, Sha1, hmacSha1, prf, Rc5, rsaPublic, rsaPrivate, rsaEncrypt, rsaDecrypt, rsaSign, rsaVerify },
    /** The record layer (WTLS: 9.2): one direction's protection, the replay window, alert checksums. */
    record: { RecordCipher, ReplayWindow, checksum },
    /** A gateway's keys and certificates (node's RSA keys), and mkcert.py's files: ca.wtls, gateway.json. */
    generateRsaKey, createGatewayCertificates, writeGatewayCertificates, readGatewayKey,
};

// ── Page memory ───────────────────────────────────────────────────────────

export const memory = {
    /** The device profiles (core/memory/profiles): their limits and where each comes from. */
    PROFILES, DEFAULT_PROFILE, profileById, MEASURES,
    /** A deck's figures from its source (sizes, the deck as MicroWAP holds it, cards, variables, long values). */
    measureDeck, domFor,
    /** A compiled unit's figures: sizes, pools, and bounds on its stack, nested calls and variable slots. */
    measureUnit,
    /** Figures as rows against a profile, as text; MEM warnings for what is past its limits. */
    deckRows, unitRows, runtimeRows, formatRows, profileTitle, checkDeck, checkUnit,
};

