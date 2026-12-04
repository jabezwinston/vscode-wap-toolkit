/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * The WMLS and WMLSC families of diagnostics.
 *
 *   WMLS   a compilation unit's source breaks WMLScript: 6 or 7, the
 *          compile-time errors the specification names (literals out of
 *          range, reserved words, undeclared names, calls that cannot be
 *          resolved, pragmas out of place...)
 *   WMLSC  bytecode that is not a WMLScript unit (WMLScript: 9), or fails
 *          its verification (WMLScript: 11); offsets are bytes
 */

import { registerCodes } from '../util/diag';

export const WmlsCode = {
    UnterminatedString: 'WMLS0001',
    UnterminatedComment: 'WMLS0002',
    NestedComment: 'WMLS0003',
    BadEscape: 'WMLS0004',
    IntegerRange: 'WMLS0005',
    FloatRange: 'WMLS0006',
    BadNumber: 'WMLS0007',
    BadCharacter: 'WMLS0008',
    LineInString: 'WMLS0009',

    Expected: 'WMLS0100',
    ReservedWord: 'WMLS0101',
    NotAssignable: 'WMLS0102',
    PragmaAfterFunction: 'WMLS0103',
    InitializerAssignment: 'WMLS0104',
    UnknownPragma: 'WMLS0105',
    EmptyUnit: 'WMLS0106',

    NoExtern: 'WMLS0200',
    DuplicateFunction: 'WMLS0201',
    DuplicateParameter: 'WMLS0202',
    DuplicateVariable: 'WMLS0203',
    Undeclared: 'WMLS0204',
    UnknownFunction: 'WMLS0205',
    LocalArity: 'WMLS0206',
    UnknownLibrary: 'WMLS0207',
    UnknownLibFunction: 'WMLS0208',
    LibArity: 'WMLS0209',
    UnknownUnit: 'WMLS0210',
    DuplicateUnit: 'WMLS0211',
    TwoAccessPragmas: 'WMLS0212',
    BreakOutsideLoop: 'WMLS0213',
    ContinueOutsideLoop: 'WMLS0214',
    Limit: 'WMLS0215',
    Console: 'WMLS0216',
    MetaNotEncoded: 'WMLS0217',
    Unreachable: 'WMLS0218',
    NeverUsed: 'WMLS0219',
} as const;

export const WmlscCode = {
    Truncated: 'WMLSC0001',
    Version: 'WMLSC0002',
    CodeSize: 'WMLSC0003',
    Trailing: 'WMLSC0004',
    ConstantType: 'WMLSC0005',
    PragmaType: 'WMLSC0006',
    PragmaConstant: 'WMLSC0007',
    NoNames: 'WMLSC0008',
    NameIndex: 'WMLSC0009',
    BadName: 'WMLSC0010',
    TooManyVariables: 'WMLSC0011',
    UnknownOpcode: 'WMLSC0012',
    TruncatedInstruction: 'WMLSC0013',
    VariableIndex: 'WMLSC0014',
    ConstantIndex: 'WMLSC0015',
    FunctionIndex: 'WMLSC0016',
    LibraryFunction: 'WMLSC0017',
    JumpRange: 'WMLSC0018',
    JumpTarget: 'WMLSC0019',
    Charset: 'WMLSC0020',
    BadString: 'WMLSC0021',
    UrlConstant: 'WMLSC0022',
} as const;

const LEX = 'WMLScript: 7.2 WMLScript Lexical Grammar';
const SYN = 'WMLScript: 7.3 WMLScript Syntactic Grammar';
const INTEGRITY = 'WMLScript: 11.1 Integrity Check';
const VALIDITY = 'WMLScript: 11.2 Runtime Validity Checks';

registerCodes({
    WMLS0001: { severity: 'error', title: 'Unterminated string literal', spec: 'WMLScript: 6.1.5.3 String Literals',
        help: 'close the string with the quote it starts with' },
    WMLS0002: { severity: 'error', title: 'Unterminated comment', spec: 'WMLScript: 6.1.4 Comments', help: 'end the comment with */' },
    WMLS0003: { severity: 'warning', title: 'Comments do not nest', spec: 'WMLScript: 6.1.4 Comments',
        help: 'the first */ ends the comment; a /* inside it is just text' },
    WMLS0004: { severity: 'error', title: 'Unknown escape sequence', spec: 'WMLScript: 6.1.5.3 String Literals',
        help: 'the escapes are \\\' \\" \\\\ \\/ \\b \\f \\n \\r \\t, \\x and two hex digits, \\u and four, \\ and up to three octal digits' },
    WMLS0005: { severity: 'error', title: 'Integer literal out of range', spec: 'WMLScript: 6.1.5.1 Integer Literals',
        help: 'integers are 32 bits: -2147483648 to 2147483647 (WMLScript: 6.2.7.1); write a larger number as a float' },
    WMLS0006: { severity: 'error', title: 'Floating-point literal out of range', spec: 'WMLScript: 6.1.5.2 Floating-Point Literals',
        help: 'floats are single precision: at most about 3.40282347E+38 (WMLScript: 6.2.7.2)' },
    WMLS0007: { severity: 'error', title: 'Malformed number', spec: 'WMLScript: 6.1.5.1 Integer Literals' },
    WMLS0008: { severity: 'error', title: 'Character not allowed here', spec: LEX },
    WMLS0009: { severity: 'error', title: 'Line break in a string literal', spec: 'WMLScript: 6.1.5.3 String Literals',
        help: 'a string ends on its line; write a line break as \\n' },

    WMLS0100: { severity: 'error', title: 'Syntax error', spec: SYN },
    WMLS0101: { severity: 'error', title: 'Reserved word used as a name', spec: 'WMLScript: 6.1.7 Reserved Words',
        help: 'reserved words cannot name a variable, a parameter, a function or a unit' },
    WMLS0102: { severity: 'error', title: 'Not a variable', spec: 'WMLScript: 6.2.5 L-Values',
        help: 'only a variable can be assigned, incremented or decremented' },
    WMLS0103: { severity: 'error', title: 'Pragma after a function', spec: 'WMLScript: 6.7 Pragmas',
        help: 'every "use" pragma comes before the first function' },
    WMLS0104: { severity: 'error', title: 'Assignment in a variable initializer', spec: 'WMLScript: 6.5.4 Variable Statement',
        help: 'an initializer is a conditional expression; put an assignment in parentheses' },
    WMLS0105: { severity: 'error', title: 'Unknown pragma', spec: 'WMLScript: 6.7 Pragmas',
        help: 'a pragma is "use url", "use access" or "use meta"' },
    WMLS0106: { severity: 'error', title: 'No functions', spec: 'WMLScript: 6.4.1 Declaration',
        help: 'a compilation unit holds at least one function' },

    WMLS0200: { severity: 'error', title: 'No extern function', spec: 'WMLScript: 6.4.1 Declaration',
        help: 'mark the functions a deck or another unit calls "extern"' },
    WMLS0201: { severity: 'error', title: 'Function declared twice', spec: 'WMLScript: 6.4.1 Declaration',
        help: 'function names are unique within a compilation unit' },
    WMLS0202: { severity: 'error', title: 'Parameter declared twice', spec: 'WMLScript: 6.4.1 Declaration' },
    WMLS0203: { severity: 'error', title: 'Variable declared twice', spec: 'WMLScript: 6.2.1 Variable Declaration',
        help: 'a variable is declared once in a function, its parameters included' },
    WMLS0204: { severity: 'error', title: 'Variable not declared', spec: 'WMLScript: 6.2.1 Variable Declaration',
        help: 'declare it with "var" before its first use' },
    WMLS0205: { severity: 'error', title: 'No such function', spec: 'WMLScript: 6.4.2.1 Local Script Functions' },
    WMLS0206: { severity: 'error', title: 'Wrong number of arguments', spec: 'WMLScript: 6.4.2.1 Local Script Functions',
        help: 'a local call passes exactly the function\'s parameters' },
    WMLS0207: { severity: 'error', title: 'No such library', spec: 'WMLScript: 6.4.2.3 Library Functions' },
    WMLS0208: { severity: 'error', title: 'No such library function', spec: 'WMLScript: 6.4.2.3 Library Functions' },
    WMLS0209: { severity: 'error', title: 'Wrong number of arguments', spec: 'WMLScript: 6.4.2.3 Library Functions' },
    WMLS0210: { severity: 'error', title: 'Unit not declared', spec: 'WMLScript: 6.7.1 External Compilation Units',
        help: 'declare it first: use url Name "unit.wmls";' },
    WMLS0211: { severity: 'error', title: 'Unit name declared twice', spec: 'WMLScript: 6.7.1 External Compilation Units' },
    WMLS0212: { severity: 'error', title: 'Second access pragma', spec: 'WMLScript: 6.7.2 Access Control',
        help: 'a unit has at most one "use access"; put domain and path in one' },
    WMLS0213: { severity: 'error', title: 'break outside a loop', spec: 'WMLScript: 6.5.8 Break Statement' },
    WMLS0214: { severity: 'error', title: 'continue outside a loop', spec: 'WMLScript: 6.5.9 Continue Statement' },
    WMLS0215: { severity: 'error', title: 'Past a bytecode limit', spec: 'WMLScript: 9.7 Limitations' },
    WMLS0216: { severity: 'warning', title: 'Console is not a standard library',
        help: 'Console (print, println) is this toolkit\'s own; other browsers refuse the unit' },
    WMLS0217: { severity: 'info', title: 'Meta pragma not in the bytecode', spec: 'WMLScript: 9.5.1.2 Meta-Information Pragmas',
        help: 'only "use meta user agent" reaches the user agent; name is for origin servers, http equiv becomes a response header' },
    WMLS0218: { severity: 'warning', title: 'Unreachable code', spec: 'WMLScript: 6.5 Statements' },
    WMLS0219: { severity: 'info', title: 'Variable never used', spec: 'WMLScript: 6.2.1 Variable Declaration' },

    WMLSC0001: { severity: 'error', title: 'The unit ends too soon', spec: 'WMLScript: 9.2 WMLScript Bytecode' },
    WMLSC0002: { severity: 'error', title: 'Unsupported bytecode version', spec: INTEGRITY,
        help: 'this interpreter runs version 1.1 and older 1.x' },
    WMLSC0003: { severity: 'error', title: 'CodeSize is not the size of the unit', spec: 'WMLScript: 9.3 Bytecode Header' },
    WMLSC0004: { severity: 'error', title: 'Bytes after the last function', spec: INTEGRITY },
    WMLSC0005: { severity: 'error', title: 'Unknown constant type', spec: 'WMLScript: 9.4.1 Constants' },
    WMLSC0006: { severity: 'error', title: 'Unknown pragma type', spec: 'WMLScript: 9.5.1 Pragmas' },
    WMLSC0007: { severity: 'error', title: 'Pragma names a constant that is not a string', spec: INTEGRITY },
    WMLSC0008: { severity: 'error', title: 'No function names', spec: 'WMLScript: 9.6.1 Function Name Table',
        help: 'a unit names at least one function: the ones it exports' },
    WMLSC0009: { severity: 'error', title: 'Name for a function that does not exist', spec: 'WMLScript: 9.6.1 Function Name Table' },
    WMLSC0010: { severity: 'error', title: 'Not a function name', spec: 'WMLScript: 9.6.1.1 Function Names' },
    WMLSC0011: { severity: 'error', title: 'More than 256 arguments and variables', spec: 'WMLScript: 9.7 Limitations' },
    WMLSC0012: { severity: 'error', title: 'Unknown instruction', spec: 'WMLScript: 10.5 Instructions' },
    WMLSC0013: { severity: 'error', title: 'Instruction cut short', spec: INTEGRITY },
    WMLSC0014: { severity: 'error', title: 'Variable index out of range', spec: VALIDITY },
    WMLSC0015: { severity: 'error', title: 'Constant index out of range', spec: VALIDITY },
    WMLSC0016: { severity: 'error', title: 'Function index out of range', spec: VALIDITY },
    WMLSC0017: { severity: 'error', title: 'No such library function', spec: VALIDITY },
    WMLSC0018: { severity: 'error', title: 'Jump out of the function', spec: VALIDITY },
    WMLSC0019: { severity: 'error', title: 'Jump into an instruction', spec: VALIDITY },
    WMLSC0020: { severity: 'warning', title: 'Unknown constant charset', spec: 'WMLScript: 9.1.3 Character Encoding',
        help: 'its external strings are read as UTF-8' },
    WMLSC0021: { severity: 'warning', title: 'String constant is not well-formed UTF-8', spec: 'WMLScript: 9.4.1.3.1 UTF-8 Strings' },
    WMLSC0022: { severity: 'error', title: 'Call names a constant that is not a string', spec: VALIDITY },
});
