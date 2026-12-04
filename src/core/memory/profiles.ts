/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * What a page costs a phone, measured against device profiles: the limits
 * of real WAP user agents, each number with where it comes from.
 *
 *   microwap-esp32  wap-browser-c (MicroWAP) on an ESP32: docs/limits.md
 *                   and src/wap_config.h, the ESP32 section
 *   microwap-pc     the same browser's desktop build
 *   wap1-generic    a WAP 1.x phone that takes what the specifications set
 *                   as defaults and minimums: 1400-octet replies (WSP:
 *                   8.3.3 Capability Defaults), ten history entries (WML
 *                   1.3: 12.2.1)
 *   unlimited       no limits: the figures alone
 *
 * A limit is "hard" when content past it is cut or refused, "soft" when
 * the user agent copes (the oldest history entry is dropped).
 */

/** What is measured. */
export type Measure =
    // a reply
    | 'body' | 'sdu'
    // the deck in memory
    | 'domNodes' | 'domArena' | 'depth' | 'attr' | 'url'
    // one card
    | 'focus' | 'dos' | 'options'
    // the browser context
    | 'vars' | 'varName' | 'varValue' | 'varPool' | 'history' | 'historyBytes' | 'historyPost' | 'postBody' | 'cookies'
    // a WMLScript unit
    | 'unitArena' | 'extArena' | 'constants' | 'functions' | 'locals' | 'pragmas' | 'functionName' | 'urlArgs' | 'extArgs'
    // a script while it runs
    | 'stack' | 'frames' | 'varSlots' | 'steps';

export interface MeasureInfo {
    label: string;
    unit: 'bytes' | 'count' | 'levels' | 'steps';
    /** Content past the limit is cut or refused (else the user agent copes). */
    hard: boolean;
    /** What happens past the limit, for messages. */
    past: string;
}

export const MEASURES: { [m in Measure]: MeasureInfo } = {
    body: { label: 'Reply body', unit: 'bytes', hard: true, past: 'the reply is cut short or refused' },
    sdu: { label: 'Reply through a gateway', unit: 'bytes', hard: true, past: 'the gateway cannot send the reply in one message' },
    domNodes: { label: 'Deck nodes', unit: 'count', hard: true, past: 'the rest of the deck is dropped' },
    domArena: { label: 'Deck memory', unit: 'bytes', hard: true, past: 'the rest of the deck is dropped' },
    depth: { label: 'Element nesting', unit: 'levels', hard: true, past: 'deeper elements and their content are skipped' },
    attr: { label: 'Longest attribute', unit: 'bytes', hard: true, past: 'the value is cut' },
    url: { label: 'Longest URL', unit: 'bytes', hard: true, past: 'the link cannot be followed' },
    focus: { label: 'Links and fields on a card', unit: 'count', hard: true, past: 'the later ones cannot be selected' },
    dos: { label: 'Do elements on a card', unit: 'count', hard: true, past: 'the later ones are not offered' },
    options: { label: 'Options in one select', unit: 'count', hard: true, past: 'the later options are not offered' },
    vars: { label: 'Variables', unit: 'count', hard: true, past: 'further variables are not set' },
    varName: { label: 'Longest variable name', unit: 'bytes', hard: true, past: 'the variable is not set' },
    varValue: { label: 'Longest variable value', unit: 'bytes', hard: true, past: 'the value is cut' },
    varPool: { label: 'Variable memory', unit: 'bytes', hard: true, past: 'further variables are not set' },
    history: { label: 'History entries', unit: 'count', hard: false, past: 'the oldest entries are forgotten' },
    historyBytes: { label: 'History memory', unit: 'bytes', hard: false, past: 'the oldest entries are forgotten' },
    historyPost: { label: 'Largest POST kept for Back', unit: 'bytes', hard: false, past: 'Back fetches the page again with GET' },
    postBody: { label: 'Largest POST body', unit: 'bytes', hard: true, past: 'the form cannot be sent' },
    cookies: { label: 'Cookies', unit: 'count', hard: false, past: 'older cookies are dropped' },
    unitArena: { label: 'Script memory (code, strings, constants)', unit: 'bytes', hard: true, past: 'the script is not loaded' },
    extArena: { label: 'Called unit memory', unit: 'bytes', hard: true, past: 'the external call fails' },
    constants: { label: 'Constants', unit: 'count', hard: true, past: 'the script is not loaded' },
    functions: { label: 'Functions', unit: 'count', hard: true, past: 'the script is not loaded' },
    locals: { label: 'Most parameters and locals of a function', unit: 'count', hard: true, past: 'the script is not loaded' },
    pragmas: { label: 'Pragmas', unit: 'count', hard: true, past: 'the script is not loaded' },
    functionName: { label: 'Longest function name', unit: 'bytes', hard: true, past: 'the function cannot be called' },
    urlArgs: { label: 'Arguments in a script URL', unit: 'count', hard: true, past: 'the call fails' },
    extArgs: { label: 'Arguments of an external call', unit: 'count', hard: true, past: 'the call fails' },
    stack: { label: 'Operand stack', unit: 'count', hard: true, past: 'the script stops with a stack overflow' },
    frames: { label: 'Nested calls', unit: 'levels', hard: true, past: 'the script stops with a stack overflow' },
    varSlots: { label: 'Variable slots of the calls under way', unit: 'count', hard: true, past: 'the script stops with a stack overflow' },
    steps: { label: 'Instructions run', unit: 'steps', hard: true, past: 'the script is stopped' },
};

export interface DeviceProfile {
    id: string;
    label: string;
    /** Where the numbers come from. */
    source: string;
    /** The limits it has, each with its source (a macro, a section). */
    limits: { [m in Measure]?: { value: number; from: string } };
    /**
     * How the deck is laid out in memory (MicroWAP: one arena, nodes from the
     * bottom and strings from the top): the bytes of a node.
     */
    nodeBytes?: number;
    /** The longest run of text kept as one node: longer runs are split. */
    textRun?: number;
}

type Table = { [m in Measure]?: [number, string] };

function profile(id: string, label: string, source: string, table: Table, nodeBytes?: number, textRun?: number): DeviceProfile {
    const limits: DeviceProfile['limits'] = {};
    for (const m of Object.keys(table) as Measure[]) {
        const t = table[m]!;
        limits[m] = { value: t[0], from: t[1] };
    }
    return { id, label, source, limits, nodeBytes, textRun };
}

/**
 * MicroWAP: the deck arena holds MAX_NODES nodes of 16 bytes (20 past 255
 * nodes) plus MAX_STR_POOL, and nodes are 8 bytes (12) in it, so a deck may
 * trade strings for nodes (src/text/dom.h DOM_ARENA_SIZE); a node index is
 * one byte up to 255 nodes. A run of text is one node up to MAX_VAR_VALUE
 * less 6 bytes, and is split past that. A WMLScript unit's arena holds its code, its
 * strings (each with a NUL) and 5 bytes per constant (src/browser/script.c,
 * src/script/load.c).
 */
function microwap(esp32: boolean): Table {
    const nodes = esp32 ? 160 : 1024;
    const pool = esp32 ? 2048 : 24576;
    const arena = nodes * (nodes > 255 ? 20 : 16) + pool;
    const nodeBytes = nodes > 255 ? 12 : 8;
    const nodeMax = Math.min(Math.floor(arena / nodeBytes) - 1, nodes > 255 ? 65534 : 254);
    const pick = (e: number, p: number) => (esp32 ? e : p);
    return {
        body: [pick(4096, 16384), 'WAP_MAX_BODY'],
        sdu: [pick(2048, 4096), 'WAP_MAX_PDU (the Client-SDU-Size it offers)'],
        domNodes: [nodeMax, 'MAX_NODES, DOM_ARENA_SIZE'],
        domArena: [arena, 'DOM_ARENA_SIZE = MAX_NODES nodes + MAX_STR_POOL'],
        depth: [10, 'WML_MAX_PARSE_DEPTH'],
        attr: [pick(160, 256), 'WML_ATTR_MAX'],
        url: [pick(160, 512), 'WAP_MAX_URL'],
        focus: [pick(32, 48), 'MAX_FOCUS_ITEMS'],
        dos: [16, 'MAX_DO_ITEMS'],
        options: [pick(32, 64), 'MAX_DIR_ENTRIES'],
        vars: [pick(16, 64), 'MAX_VARS'],
        varName: [24 - 1, 'MAX_VAR_NAME (with its NUL)'],
        varValue: [pick(192, 256) - 1, 'MAX_VAR_VALUE (with its NUL)'],
        varPool: [pick(768, 8192), 'VAR_POOL_SIZE'],
        history: [8, 'MAX_HISTORY'],
        historyBytes: [pick(384, 512), 'HISTORY_POOL_SIZE'],
        historyPost: [96, 'HISTORY_POST_MAX'],
        postBody: [pick(256, 1024), 'PF_BUF_MAX'],
        cookies: [pick(3, 4), 'WAP_MAX_COOKIES'],
        unitArena: [pick(2048 + 1024, 4096 + 2048), 'WMLS_MAX_CODE + WMLS_MAX_STRINGS'],
        extArena: [pick(512 + 256, 4096 + 2048), 'WMLS_EXT_MAX_CODE + WMLS_EXT_MAX_STRINGS'],
        constants: [pick(144, 256), 'WMLS_MAX_CONSTS'],
        functions: [24, 'WMLS_MAX_FUNCS'],
        locals: [24, 'WMLS_MAX_VARS'],
        pragmas: [8, 'WMLS_MAX_PRAGMAS'],
        functionName: [32 - 1, 'WMLS_MAX_FUNC_NAME (with its NUL)'],
        urlArgs: [8, 'MAX_WMLS_ARGS'],
        extArgs: [8, 'WMLS_EXT_MAX_ARGS'],
        stack: [32, 'WMLS_MAX_STACK'],
        frames: [8, 'WMLS_MAX_FRAMES'],
        varSlots: [pick(64, 192), 'WMLS_VAR_POOL'],
        steps: [1000000, 'WMLS_MAX_STEPS'],
    };
}

export const PROFILES: DeviceProfile[] = [
    profile('wap1-generic', 'WAP 1.x phone (specification defaults)',
        'WSP: 8.3.3 Capability Defaults, WML 1.3: 12.2.1', {
            sdu: [1400, 'Client SDU Size and Client Message Size (WSP: 8.3.3)'],
            history: [10, 'the recommended minimum (WML 1.3: 12.2.1)'],
        }),
    profile('microwap-esp32', 'MicroWAP on an ESP32', 'wap-browser-c docs/limits.md (src/wap_config.h, ESP32)', microwap(true), 8, 192 - 6),
    profile('microwap-pc', 'MicroWAP, desktop build', 'wap-browser-c docs/limits.md (src/wap_config.h, PC)', microwap(false), 12, 256 - 6),
    profile('unlimited', 'No limits', 'the figures alone', {}),
];

export const DEFAULT_PROFILE = 'wap1-generic';

/** The profile of an id; the default for an unknown one. */
export function profileById(id: string | undefined): DeviceProfile {
    for (const p of PROFILES) { if (p.id === id) { return p; } }
    return profileById(DEFAULT_PROFILE);
}

/** How a figure stands against a profile: its limit (none: undefined) and whether it is past it. */
export function against(p: DeviceProfile, m: Measure, value: number): { limit?: number; from?: string; over: boolean } {
    const l = p.limits[m];
    if (!l) { return { over: false }; }
    return { limit: l.value, from: l.from, over: value > l.value };
}
