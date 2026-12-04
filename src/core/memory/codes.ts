/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * The MEM family of diagnostics: a deck or a WMLScript unit that is valid
 * but larger than the device profile chosen (wap.deviceProfile) takes.
 * They are warnings: the spec sets no size, but a phone of that profile
 * cuts or refuses what is past its limit. Each message names the profile,
 * the limit and where the limit comes from.
 */

import { registerCodes } from '../util/diag';
import { Measure } from './profiles';

/** The code of each measure a deck or a unit can be checked for before it runs. */
export const MemCode: { [m in Measure]?: string } = {
    body: 'MEM0100',
    sdu: 'MEM0101',
    domNodes: 'MEM0110',
    domArena: 'MEM0111',
    depth: 'MEM0112',
    attr: 'MEM0113',
    url: 'MEM0114',
    focus: 'MEM0120',
    dos: 'MEM0121',
    options: 'MEM0122',
    vars: 'MEM0130',
    varName: 'MEM0131',
    varValue: 'MEM0132',
    urlArgs: 'MEM0140',
    unitArena: 'MEM0200',
    extArena: 'MEM0201',
    constants: 'MEM0202',
    functions: 'MEM0203',
    locals: 'MEM0204',
    pragmas: 'MEM0205',
    functionName: 'MEM0206',
    extArgs: 'MEM0207',
    stack: 'MEM0210',
    frames: 'MEM0211',
    varSlots: 'MEM0212',
};

const SPLIT = 'split the deck: cards the user reaches less often can move to a deck of their own';

registerCodes({
    MEM0100: { severity: 'warning', title: 'Deck larger than the device takes', help: SPLIT },
    MEM0101: { severity: 'warning', title: 'Compiled deck larger than one gateway reply', spec: 'WSP: 8.3.2.1 Service Data Unit Size',
        help: SPLIT },
    MEM0110: { severity: 'warning', title: 'More elements and text than the device holds', help: SPLIT },
    MEM0111: { severity: 'warning', title: 'Deck larger than the device\'s memory for it', help: SPLIT },
    MEM0112: { severity: 'warning', title: 'Elements nested deeper than the device reads',
        help: 'flatten the markup: a fieldset or table inside another adds levels' },
    MEM0113: { severity: 'warning', title: 'Attribute value longer than the device keeps', help: 'shorten the value' },
    MEM0114: { severity: 'warning', title: 'URL longer than the device takes',
        help: 'shorten the URL: a relative link is resolved against the deck\'s own URL first' },
    MEM0120: { severity: 'warning', title: 'More links and fields on a card than the device offers', help: 'spread them over several cards' },
    MEM0121: { severity: 'warning', title: 'More do elements on a card than the device offers', help: 'spread them over several cards, or use links' },
    MEM0122: { severity: 'warning', title: 'More options in a select than the device offers',
        help: 'narrow the choice first, with another select or a card per group' },
    MEM0130: { severity: 'warning', title: 'More variables than the device keeps', spec: 'WML 1.3: 12.2.2 Limited Browser Context Size',
        help: 'reuse variables, or clear those no longer needed (a setvar to "")' },
    MEM0131: { severity: 'warning', title: 'Variable name longer than the device keeps', help: 'shorten the name' },
    MEM0132: { severity: 'warning', title: 'Value longer than a variable holds on the device', help: 'shorten the value' },
    MEM0140: { severity: 'warning', title: 'More arguments in a script URL than the device passes', help: 'pass fewer arguments; a script can read variables itself (WMLBrowser.getVar)' },
    MEM0200: { severity: 'warning', title: 'Unit larger than the device loads',
        help: 'split the unit: functions called less often can move to a unit of their own, called with use url' },
    MEM0201: { severity: 'warning', title: 'Unit larger than the device loads for an external call', help: 'split the unit' },
    MEM0202: { severity: 'warning', title: 'More constants than the device loads', help: 'split the unit' },
    MEM0203: { severity: 'warning', title: 'More functions than the device loads', help: 'split the unit' },
    MEM0204: { severity: 'warning', title: 'More parameters and locals than the device gives a function', help: 'split the function' },
    MEM0205: { severity: 'warning', title: 'More pragmas than the device reads' },
    MEM0206: { severity: 'warning', title: 'Function name longer than the device keeps', help: 'shorten the name' },
    MEM0207: { severity: 'warning', title: 'More arguments in an external call than the device passes' },
    MEM0210: { severity: 'warning', title: 'Operand stack deeper than the device\'s',
        help: 'split long expressions with local variables, and nest calls less deeply' },
    MEM0211: { severity: 'warning', title: 'Calls nested deeper than the device allows', help: 'nest calls less deeply' },
    MEM0212: { severity: 'warning', title: 'Calls under way need more variable slots than the device has', help: 'nest calls less deeply, or use fewer locals' },
});
