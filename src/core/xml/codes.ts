/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The XML family of diagnostics: a deck that is not well-formed XML (WML
 * 1.3: 7 WML Syntax says WML is XML) — WML-C-16, errors are enforced, not
 * guessed past (WML 1.3: 12.3).
 */

import { registerCodes } from '../util/diag';

const XML = 'XML 1.0 (Fifth Edition)';
const ERRORS = 'WML 1.3: 12.3 Error Handling';

export const XmlCode = {
    Unexpected: 'XML0001',
    EndTagMismatch: 'XML0002',
    NotClosed: 'XML0003',
    DuplicateAttribute: 'XML0004',
    UnquotedValue: 'XML0005',
    NoValue: 'XML0006',
    LtInValue: 'XML0007',
    BareAmpersand: 'XML0008',
    UnknownEntity: 'XML0009',
    HtmlEntity: 'XML0010',
    BadCharRef: 'XML0011',
    CdataEndInText: 'XML0012',
    DoubleHyphen: 'XML0013',
    Unterminated: 'XML0014',
    NoRoot: 'XML0015',
    AfterRoot: 'XML0016',
    BadDeclaration: 'XML0017',
    ReservedPi: 'XML0018',
    BadName: 'XML0019',
    BadChar: 'XML0020',
    BadDoctype: 'XML0021',
    InternalSubset: 'XML0022',
    StrayEndTag: 'XML0023',
    NoSpaceBetweenAttributes: 'XML0024',
} as const;

registerCodes({
    XML0001: { severity: 'error', title: 'Not well-formed', spec: ERRORS,
        help: `markup must follow ${XML}; write < as &lt; and & as &amp; in text` },
    XML0002: { severity: 'error', title: 'End tag does not match the element it closes', spec: ERRORS },
    XML0003: { severity: 'error', title: 'Element is not closed', spec: ERRORS,
        help: 'close it with an end tag, or write it as an empty element: <br/>' },
    XML0004: { severity: 'error', title: 'Attribute is given twice', spec: ERRORS,
        help: 'an attribute may appear once in a tag; remove the repeat' },
    XML0005: { severity: 'error', title: 'Attribute value is not quoted', spec: ERRORS,
        help: 'quote the value: name="value"' },
    XML0006: { severity: 'error', title: 'Attribute has no value', spec: ERRORS,
        help: 'XML has no minimised attributes; write name="value"' },
    XML0007: { severity: 'error', title: '"<" in an attribute value', spec: ERRORS,
        help: 'write it as &lt;' },
    XML0008: { severity: 'error', title: '"&" that starts no reference', spec: 'WML 1.3: 6.2 Character Entities',
        help: 'write a literal ampersand as &amp; (in a URL too: a=1&amp;b=2)' },
    XML0009: { severity: 'error', title: 'Unknown entity', spec: 'WML 1.3: 6.2 Character Entities',
        help: 'WML declares quot, amp, apos, lt, gt, nbsp and shy; write any other character as &#nnn; or itself' },
    XML0010: { severity: 'warning', title: 'HTML entity that WML does not declare', spec: 'WML 1.3: 6.2 Character Entities',
        help: 'WML declares only quot, amp, apos, lt, gt, nbsp and shy; write the character as &#nnn; or itself' },
    XML0011: { severity: 'error', title: 'Character reference to no character', spec: 'WML 1.3: 6.2 Character Entities' },
    XML0012: { severity: 'error', title: '"]]>" in text', spec: 'WML 1.3: 7.7 CDATA Section',
        help: 'write the ">" as &gt;' },
    XML0013: { severity: 'error', title: '"--" inside a comment', spec: 'WML 1.3: 7.4 Comments' },
    XML0014: { severity: 'error', title: 'Unterminated construct', spec: ERRORS },
    XML0015: { severity: 'error', title: 'No root element', spec: 'WML 1.3: 11.2 The WML Element' },
    XML0016: { severity: 'error', title: 'Content after the root element', spec: 'WML 1.3: 11.2 The WML Element',
        help: 'a deck is one <wml> element; move this inside it' },
    XML0017: { severity: 'error', title: 'Malformed or misplaced XML declaration', spec: 'WML 1.3: 11.1 Document Prologue',
        help: 'the XML declaration must be the very first thing: <?xml version="1.0"?>' },
    XML0018: { severity: 'error', title: 'Processing instruction named "xml"', spec: 'WML 1.3: 7.8 Processing Instructions' },
    XML0019: { severity: 'error', title: 'Not an XML name', spec: ERRORS },
    XML0020: { severity: 'error', title: 'Character not allowed in XML', spec: ERRORS,
        help: 'remove it, or write it as a character reference if it is a real character' },
    XML0021: { severity: 'error', title: 'Malformed document type declaration', spec: 'WML 1.3: 11.1 Document Prologue' },
    XML0022: { severity: 'warning', title: 'Internal DTD subset is ignored', spec: 'WML 1.3: 11.1 Document Prologue',
        help: 'WAP user agents and WBXML know only the WML DTD; declarations here have no effect' },
    XML0023: { severity: 'error', title: 'End tag with no element to close', spec: ERRORS },
    XML0024: { severity: 'error', title: 'No space between attributes', spec: ERRORS },
});
