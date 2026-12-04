/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 06-Aug-2026
 *
 * Entry of the page runtime bundle (out/webview/wap-runtime.js): publishes
 * window.WapRuntime for the host page.
 *
 *     var rt = WapRuntime.create({ screen: el, host: WapRuntime.messageHost(post, listen) });
 *     rt.open('file:///deck.wml');
 *
 * A host that runs the session in the page itself (the Android app, over
 * its Kotlin bridge) builds it from WapRuntime.net; its View Source uses
 * WapRuntime.tools.
 */

import { RUNTIME_API } from '../core/runtimeInfo';
import { Session } from '../core/net/session';
import { DEFAULT_WSP_TIMINGS, WspPort } from '../core/net/wspPort';
import { GatewayPort } from '../core/net/gateway';
import { WtlsClient, wtlsFailureKind } from '../core/net/wtls/client';
import { certificateName } from '../core/net/wtls/cert';
import { compileWmls, decodeWml, decodeWmlsc, disassembleWmlsc, encodeWml } from '../core/toolchain';
import { Unit } from '../core/wmls/unit';
import { deckResources } from '../core/wml/resources';
import { base64Decode, base64Encode, utf8Encode } from '../core/util/bytes';
import { charsetByName, decodeText } from '../core/util/charset';
import { escapeHtml } from '../core/util/text';
import { messageHost, xhrHost } from './hosts';
import { PageHost, Runtime, RuntimeOptions } from './runtime';
import { debugAgent } from './debugAgent';
import { preview, PreviewOptions } from './preview';
import { browser, BrowserOptions } from './browser';
import { drawMemory, memoryReport, memorySummary } from './memory';
import { DEFAULT_PROFILE, PROFILES, profileById } from '../core/memory/profiles';
import { deckRows, formatRows, grouped, rowValue, runtimeRows, unitRows } from '../core/memory/report';
import { measureDeck } from '../core/memory/deck';
import { measureUnit } from '../core/memory/unit';

/** The toolchain, for a host's View Source; each call throws what it cannot do. */
const tools = {
    /** WBXML → WML text. */
    decodeWbxml: (bytes: ArrayLike<number>, charset?: string): string => decodeWml(bytes, charset),
    /** WML text → WBXML; throws when the deck has errors. */
    encodeWbxml: (wml: string): Uint8Array => encodeWml(wml),
    /** WMLScript → bytecode; `{ strict: false }` writes what it can past errors ("Run anyway"). */
    compileWmls: (source: string, options?: { strict?: boolean }): Uint8Array => compileWmls(source, options),
    decodeWmlsc: (bytes: ArrayLike<number>): Unit => decodeWmlsc(bytes),
    /** A unit as assembly: `{ text }`. */
    disassembleWithLineMap: (unit: Unit | ArrayLike<number>): { text: string } => ({ text: disassembleWmlsc(unit) }),
    escapeHtml,
    /** Bytes as text in a charset ("utf-8" when unknown). */
    decodeText: (bytes: ArrayLike<number>, charset?: string): string =>
        decodeText(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>), charsetByName(charset || '') || 'utf-8'),
    utf8Encode,
    base64Encode,
    /** null when it is not base64. */
    base64Decode,
    /** A deck's images and the units its tasks name (core/wml/resources). */
    deckResources,
};

/** The session, for a host that runs it in the page over sockets of its own; WTLS to the gateway. */
const net = { Session, WspPort, DEFAULT_WSP_TIMINGS, GatewayPort, WtlsClient, wtlsFailureKind, certificateName };

/**
 * Page memory (core/memory): what a page costs a phone against a device
 * profile. `report(rt, profileId)` gives the sections Page info shows,
 * `draw(box, sections, profileId, onProfile)` draws them as the WAP
 * Browser does.
 */
const memory = {
    PROFILES, DEFAULT_PROFILE, profileById,
    report: memoryReport, summary: memorySummary, draw: drawMemory,
    measureDeck, measureUnit, deckRows, unitRows, runtimeRows, rowValue, formatRows, grouped,
};

interface WapRuntimeGlobal {
    api: number;
    create(options: RuntimeOptions): Runtime;
    messageHost: typeof messageHost;
    xhrHost: typeof xhrHost;
    debugAgent: typeof debugAgent;
    /** The WML preview page (src/node/previewPage.ts). */
    preview(options: PreviewOptions): Runtime;
    /** The WAP Browser page (chrome.html, src/node/browserPage.ts, WAP-Browser-Android). */
    browser(options: BrowserOptions): Runtime;
    tools: typeof tools;
    net: typeof net;
    memory: typeof memory;
}

const runtime: WapRuntimeGlobal = {
    api: RUNTIME_API,
    create: (options: RuntimeOptions) => new Runtime(options),
    messageHost,
    xhrHost,
    debugAgent,
    preview,
    browser,
    tools,
    net,
    memory,
};

(window as unknown as { WapRuntime: WapRuntimeGlobal }).WapRuntime = runtime;

export type { PageHost };
