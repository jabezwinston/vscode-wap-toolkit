/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * The WML family of diagnostics: a well-formed deck that breaks the WML
 * 1.3 DTD (13.2) or a rule of the spec (the WML-S items of 15.3 among
 * them). Errors are spec violations; warnings are what the spec lets
 * through but a user agent will not do what was meant (WML 1.3: 12.4), or
 * deprecates; info is advice.
 */

import { registerCodes } from '../util/diag';

export const WmlCode = {
    NoXmlDecl: 'WML0100',
    NoDoctype: 'WML0101',
    RootNotWml: 'WML0102',
    AlternateDtd: 'WML0103',
    DoctypeRoot: 'WML0104',
    NewerThanDeclared: 'WML0105',

    UnknownElement: 'WML0200',
    NotAllowedHere: 'WML0201',
    Incomplete: 'WML0202',
    TextNotAllowed: 'WML0203',
    NotEmpty: 'WML0204',
    EmptyFieldset: 'WML0205',

    UnknownAttribute: 'WML0300',
    MissingAttribute: 'WML0301',
    BadEnumValue: 'WML0302',
    BadFixedValue: 'WML0303',
    NotNumber: 'WML0304',
    NotLength: 'WML0305',
    NotNmtoken: 'WML0306',
    NotId: 'WML0307',
    DuplicateId: 'WML0308',
    NotVarName: 'WML0309',

    BadVariable: 'WML0400',
    BadConversion: 'WML0401',
    DeprecatedConversion: 'WML0402',
    VariableNotAllowed: 'WML0403',

    DuplicateDo: 'WML0500',
    MetaName: 'WML0501',
    ZeroColumns: 'WML0502',
    EventConflict: 'WML0503',
    EventNotApplicable: 'WML0504',
    UnknownEvent: 'WML0505',
    AnchorTasks: 'WML0506',
    TwoAccess: 'WML0507',
    ReservedDoType: 'WML0509',
    NoSuchCard: 'WML0510',
    BadTableAlign: 'WML0511',

    BadMask: 'WML0600',
    ValueNotInMask: 'WML0602',
    MaxlengthTooShort: 'WML0603',

    BadTimerValue: 'WML0703',
    NeverSet: 'WML0701',
    Unreachable: 'WML0702',
} as const;

const DTD = 'WML 1.3: 13.2 Document Type Definition (DTD)';

registerCodes({
    WML0100: { severity: 'warning', title: 'No XML declaration', spec: 'WML 1.3: 11.1 Document Prologue',
        help: 'begin the deck with <?xml version="1.0"?>' },
    WML0101: { severity: 'warning', title: 'No document type declaration', spec: 'WML 1.3: 11.1 Document Prologue',
        help: 'add <!DOCTYPE wml PUBLIC "-//WAPFORUM//DTD WML 1.3//EN" "http://www.wapforum.org/DTD/wml13.dtd"> after the XML declaration' },
    WML0102: { severity: 'error', title: 'The root element is not <wml>', spec: 'WML 1.3: 11.2 The WML Element' },
    WML0103: { severity: 'info', title: 'Not a WAP Forum WML DTD', spec: 'WML 1.3: 12.4 Unknown DTD',
        help: 'the deck is checked against WML 1.3; user agents ignore elements and attributes they do not know' },
    WML0104: { severity: 'error', title: 'The document type names another root element', spec: 'WML 1.3: 11.1 Document Prologue' },
    WML0105: { severity: 'warning', title: 'Newer than the WML version the deck declares', spec: 'WML 1.3: 13.1.1 SGML Public Identifier',
        help: 'declare the WML version that has it, or do without it for older phones' },

    WML0200: { severity: 'warning', title: 'Not a WML element', spec: 'WML 1.3: 12.4 Unknown DTD',
        help: 'user agents ignore the tag and show its content; the WBXML encoder writes it as a literal' },
    WML0201: { severity: 'error', title: 'Element not allowed here', spec: DTD },
    WML0202: { severity: 'error', title: 'Element content is incomplete', spec: DTD },
    WML0203: { severity: 'error', title: 'Text not allowed here', spec: DTD,
        help: 'put text in a <p> (or <pre>) of a card' },
    WML0204: { severity: 'error', title: 'Content in an empty element', spec: DTD,
        help: 'this element is EMPTY: write it as <name .../>' },
    WML0205: { severity: 'error', title: 'Empty fieldset', spec: 'WML 1.3: 11.6.4 The Fieldset Element' },

    WML0300: { severity: 'warning', title: 'Not an attribute of this element', spec: 'WML 1.3: 12.4 Unknown DTD',
        help: 'user agents ignore it; its value is checked as %vdata (WML 1.3: 14.2.3.2)' },
    WML0301: { severity: 'error', title: 'A required attribute is missing', spec: DTD },
    WML0302: { severity: 'error', title: 'Value not among those allowed', spec: DTD },
    WML0303: { severity: 'error', title: 'Fixed attribute has another value', spec: DTD },
    WML0304: { severity: 'error', title: 'Not a number', spec: 'WML 1.3: 8.7 Number', help: 'a %number is digits only: [0-9]+' },
    WML0305: { severity: 'warning', title: 'Not a length', spec: 'WML 1.3: 8.2 Length', help: 'a length is pixels ("20") or a percentage ("50%")' },
    WML0306: { severity: 'error', title: 'Not a name token', spec: DTD, help: 'an NMTOKEN is letters, digits, ".", "-", "_" and ":" only' },
    WML0307: { severity: 'error', title: 'Not a valid id', spec: 'WML 1.3: 8.9 The id and class Attributes',
        help: 'an id starts with a letter or "_" (an XML Name)' },
    WML0308: { severity: 'error', title: 'Duplicate id', spec: 'WML 1.3: 8.9 The id and class Attributes',
        help: 'each id names one element of the deck' },
    WML0309: { severity: 'warning', title: 'Not a variable name', spec: 'WML 1.3: 10.3.1 Variable Substitution',
        help: 'a variable name is a letter or "_", then letters, digits or "_"' },

    WML0400: { severity: 'error', title: 'Malformed variable reference', spec: 'WML 1.3: 10.3.5 Validation', scr: 'WML-S-65',
        help: 'use $name, $(name) or $(name:escape|noesc|unesc); write a literal dollar sign as $$' },
    WML0401: { severity: 'error', title: 'Unknown conversion', spec: 'WML 1.3: 10.3.1 Variable Substitution', scr: 'WML-S-65',
        help: 'the conversions are escape, noesc and unesc' },
    WML0402: { severity: 'warning', title: 'Deprecated conversion', spec: 'WML 1.3: 10.3.1 Variable Substitution',
        help: '"Mixed case and abbreviated conversions have been deprecated. Authors should only use lower case conversions."' },
    WML0403: { severity: 'error', title: 'Variable in an attribute that cannot hold one', spec: 'WML 1.3: 7.5 Variables', scr: 'WML-S-64',
        help: 'only %vdata and %HREF attributes may hold variables; write a literal dollar sign as $$' },

    WML0500: { severity: 'error', title: 'Two do elements of one name', spec: 'WML 1.3: 9.7 The Do Element', scr: 'WML-S-66',
        help: 'give one of them another name; a do without a name is named by its type' },
    WML0501: { severity: 'error', title: 'meta needs exactly one of name and http-equiv', spec: 'WML 1.3: 11.3.2 The Meta Element', scr: 'WML-S-67' },
    WML0502: { severity: 'error', title: 'Table of zero columns', spec: 'WML 1.3: 11.8.5 The Table Element', scr: 'WML-S-68' },
    WML0503: { severity: 'error', title: 'Conflicting event bindings', spec: 'WML 1.3: 9.10 Intrinsic Events', scr: 'WML-S-69' },
    WML0504: { severity: 'warning', title: 'Event does not apply here', spec: 'WML 1.3: 9.10 Intrinsic Events',
        help: 'user agents ignore it: onenterforward, onenterbackward and ontimer belong to a card or template, onpick to an option' },
    WML0505: { severity: 'warning', title: 'Not an intrinsic event', spec: 'WML 1.3: 9.10 Intrinsic Events',
        help: 'the events are onenterforward, onenterbackward, ontimer and onpick' },
    WML0506: { severity: 'error', title: 'An anchor needs exactly one task', spec: 'WML 1.3: 9.8 The Anchor Element',
        help: 'put one go, prev or refresh in the anchor' },
    WML0507: { severity: 'error', title: 'More than one access element', spec: 'WML 1.3: 11.3.1 The Access Element' },
    WML0509: { severity: 'warning', title: 'Not a predefined do type', spec: 'WML 1.3: 9.7 The Do Element',
        help: 'the types are accept, prev, help, reset, options, delete and unknown; x-* and vnd.* are free for experiments and vendors; others are reserved' },
    WML0510: { severity: 'warning', title: 'No card of that id', spec: 'WML 1.3: 5.2 Fragment Anchors',
        help: 'a fragment that names no card enters the first card of the deck' },
    WML0511: { severity: 'warning', title: 'Table alignment is not L, C and R', spec: 'WML 1.3: 11.8.5 The Table Element' },

    WML0600: { severity: 'error', title: 'Invalid input mask', spec: 'WML 1.3: 11.6.3 The Input Element',
        help: 'user agents ignore an invalid mask; the codes are A a N n X x M m, \\c is a literal, and one *f or nf (n from 1 to 9) may end it' },
    WML0602: { severity: 'warning', title: 'Default value does not fit the mask', spec: 'WML 1.3: 11.6.3 The Input Element',
        help: 'a value that does not fit the mask is not taken: the field starts empty' },
    WML0603: { severity: 'warning', title: 'maxlength is shorter than the mask requires', spec: 'WML 1.3: 11.6.3 The Input Element' },

    WML0701: { severity: 'info', title: 'Variable never set in this deck', spec: 'WML 1.3: 10.3 Variables',
        help: 'an unset variable reads as ""; it may be set by another deck or a script' },
    WML0702: { severity: 'info', title: 'No link in this deck leads to the card', spec: 'WML 1.3: 5.2 Fragment Anchors',
        help: 'another deck or a script may still go to it' },
    WML0703: { severity: 'warning', title: 'Timer value is not a number', spec: 'WML 1.3: 11.7 The Timer Element',
        help: 'the value is in tenths of a second; one that is not a positive integer starts no timer' },
});
