/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The WBX family of diagnostics: a WBXML document that does not follow
 * WBXML 1.3: 5 Binary XML Content Structure, or WML 1.3: 14 A Compact
 * Binary Representation of WML (its tokens). Offsets are bytes.
 */

import { registerCodes } from '../util/diag';

export const WbxCode = {
    Truncated: 'WBX0001',
    BadVersion: 'WBX0002',
    UnknownCharset: 'WBX0003',
    BadTableOffset: 'WBX0004',
    UnknownTag: 'WBX0005',
    UnknownAttribute: 'WBX0006',
    UnknownToken: 'WBX0007',
    OtherCodePage: 'WBX0008',
    ReservedExtension: 'WBX0009',
    Opaque: 'WBX0010',
    NoRoot: 'WBX0011',
    TrailingBytes: 'WBX0012',
    BadEntity: 'WBX0013',
    BadMbUint: 'WBX0014',
    NotWml: 'WBX0015',
    EmptyTag: 'WBX0016',
} as const;

const DOC = 'WBXML 1.3: 5.3 BNF for Document Structure';

registerCodes({
    WBX0001: { severity: 'error', title: 'The document ends too soon', spec: DOC, help: 'the WBXML is cut short: an element or string is not finished' },
    WBX0002: { severity: 'warning', title: 'Unknown WBXML version', spec: 'WBXML 1.3: 5.4 Version Number' },
    WBX0003: { severity: 'warning', title: 'Unknown charset', spec: 'WBXML 1.3: 5.6 Charset',
        help: 'its strings are read as the transport\'s charset, else UTF-8' },
    WBX0004: { severity: 'error', title: 'String table reference out of range', spec: 'WBXML 1.3: 5.7 String Table' },
    WBX0005: { severity: 'warning', title: 'Not a WML tag token', spec: 'WML 1.3: 14.3.2 Tag Tokens' },
    WBX0006: { severity: 'warning', title: 'Not a WML attribute token', spec: 'WML 1.3: 14.3.3 Attribute Start Tokens' },
    WBX0007: { severity: 'error', title: 'Token not allowed here', spec: DOC },
    WBX0008: { severity: 'warning', title: 'Token of another code page', spec: 'WBXML 1.3: 5.8.1 Parser State Machine',
        help: 'WML defines tokens on code page 0 only (WML 1.3: 14.1.2, 14.1.3)' },
    WBX0009: { severity: 'warning', title: 'Reserved extension token', spec: 'WML 1.3: 14.3.1 WML Extension Token Assignment',
        help: 'EXT_0, EXT_1 and EXT_2 are reserved for future use; ignored' },
    WBX0010: { severity: 'warning', title: 'Opaque data in WML', spec: 'WBXML 1.3: 5.8.4.6 Opaque Data',
        help: 'WML defines no opaque data; skipped' },
    WBX0011: { severity: 'error', title: 'No root element', spec: DOC },
    WBX0012: { severity: 'error', title: 'Bytes after the root element', spec: DOC },
    WBX0013: { severity: 'error', title: 'Entity names no character', spec: 'WBXML 1.3: 5.8.4.3 Character Entity' },
    WBX0014: { severity: 'error', title: 'Malformed multi-byte integer', spec: 'WBXML 1.3: 5.1 Multi-byte Integers' },
    WBX0015: { severity: 'info', title: 'Not a WML public identifier', spec: 'WBXML 1.3: 5.5 Document Public Identifier' },
    WBX0016: { severity: 'error', title: 'Element has no name', spec: 'WBXML 1.3: 5.8.4.5 Literal Tag or Attribute Name' },
});
