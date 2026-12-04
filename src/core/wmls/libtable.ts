/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 18-Mar-2026
 *
 * WMLScript Libraries: 6 WMLSCRIPT COMPLIANCE
 *
 * The standard libraries as data: their identifiers, and each function's
 * index, parameters and what it does. The compiler resolves calls with it,
 * the verifier and the VM take a call's argument count from it (CALL_LIB
 * carries none, so a wrong count here corrupts the operand stack), and
 * completion and hover show it.
 */

export interface LibFunction {
    lib: number;
    index: number;
    name: string;
    params: string[];
    /** What it returns, as the specification names the types. */
    returns: string;
    doc: string;
    /** "WMLScript Libraries: 9.4 subString" */
    spec?: string;
}

export interface Library {
    id: number;
    name: string;
    doc: string;
    spec?: string;
    /** Not a WAP-194 library: this toolkit's own. */
    nonStandard?: boolean;
    functions: LibFunction[];
}

type Row = [string, string, string, string];   // name, parameters, returns, doc

function lib(id: number, name: string, section: string, doc: string, rows: Row[], nonStandard?: boolean): Library {
    const functions = rows.map((r, index): LibFunction => ({
        lib: id, index, name: r[0], params: r[1] ? r[1].split(',') : [], returns: r[2], doc: r[3],
        spec: section ? `WMLScript Libraries: ${section}.${index + 1} ${r[0]}` : undefined,
    }));
    return { id, name, doc, spec: section ? `WMLScript Libraries: ${section} ${name.toUpperCase()}` : undefined, nonStandard, functions };
}

export const LIBRARIES: Library[] = [
    lib(0, 'Lang', '7', 'Core functions: numbers, conversions, the end of a script, random numbers.', [
        ['abs', 'value', 'Integer or Float', 'The absolute value; an integer stays an integer, a float a float.'],
        ['min', 'value1,value2', 'Integer or Float', 'The smaller of the two numbers, with its own type; on a tie, the first.'],
        ['max', 'value1,value2', 'Integer or Float', 'The larger of the two numbers, with its own type; on a tie, the first.'],
        ['parseInt', 'value', 'Integer', 'The integer at the start of the string, after any white space: "+12 m/s" is 12. Invalid when none is there.'],
        ['parseFloat', 'value', 'Float', 'The floating-point number at the start of the string: " +7.34e2 Hz" is 734.0. Invalid when none is there, or an exponent has no digits.'],
        ['isInt', 'value', 'Boolean', 'Whether parseInt(value) gives an integer.'],
        ['isFloat', 'value', 'Boolean', 'Whether parseFloat(value) gives a float.'],
        ['maxInt', '', 'Integer', 'The largest integer: 2147483647.'],
        ['minInt', '', 'Integer', 'The smallest integer: -2147483648.'],
        ['float', '', 'Boolean', 'Whether the device supports floating-point numbers.'],
        ['exit', 'value', 'none', 'Ends the script normally; value is what the script returns.'],
        ['abort', 'errorDescription', 'none', 'Ends the script with a fatal error (WMLScript: 12.3.2.1).'],
        ['random', 'value', 'Integer', 'A random integer from 0 to value, inclusive. Invalid when value is negative.'],
        ['seed', 'value', 'String', 'Seeds random(): the same seed gives the same numbers; a negative one, unpredictable ones. Returns "".'],
        ['characterSet', '', 'Integer', 'The MIBenum of the interpreter\'s character set: 106, UTF-8.'],
    ]),
    lib(1, 'Float', '8', 'Floating-point functions; on a device without floats each returns invalid.', [
        ['int', 'value', 'Integer', 'The integer part: 3.7 is 3, -3.7 is -3.'],
        ['floor', 'value', 'Integer', 'The largest integer not greater than value.'],
        ['ceil', 'value', 'Integer', 'The smallest integer not less than value.'],
        ['pow', 'value1,value2', 'Float', 'value1 to the power value2. Invalid for 0 to a negative power, or a negative number to a fractional one.'],
        ['round', 'value', 'Integer', 'The nearest integer; halves round up: -2.5 is -2.'],
        ['sqrt', 'value', 'Float', 'The square root. Invalid for a negative number.'],
        ['maxFloat', '', 'Float', 'The largest single-precision float: 3.40282347E+38.'],
        ['minFloat', '', 'Float', 'The smallest normal single-precision float: 1.17549435E-38.'],
    ]),
    lib(2, 'String', '9', 'String functions. A string\'s characters are indexed from 0; "elements" are the parts between separators.', [
        ['length', 'string', 'Integer', 'The number of characters.'],
        ['isEmpty', 'string', 'Boolean', 'Whether the string has no characters.'],
        ['charAt', 'string,index', 'String', 'The character at index; "" when the index is outside the string.'],
        ['subString', 'string,startIndex,length', 'String', 'length characters from startIndex; "" when there are none.'],
        ['find', 'string,subString', 'Integer', 'The index of the first subString in string, or -1. Invalid when subString is "".'],
        ['replace', 'string,oldSubString,newSubString', 'String', 'Every oldSubString replaced by newSubString. Invalid when oldSubString is "".'],
        ['elements', 'string,separator', 'Integer', 'The number of elements: the first character of separator splits them. Invalid when separator is "".'],
        ['elementAt', 'string,index,separator', 'String', 'The element at index; an index past either end means the first or the last.'],
        ['removeAt', 'string,index,separator', 'String', 'The string without the element at index (and its separator).'],
        ['replaceAt', 'string,element,index,separator', 'String', 'The string with the element at index replaced.'],
        ['insertAt', 'string,element,index,separator', 'String', 'The string with element inserted at index.'],
        ['squeeze', 'string', 'String', 'Each run of white space reduced to one space.'],
        ['trim', 'string', 'String', 'The string without white space at either end.'],
        ['compare', 'string1,string2', 'Integer', '-1, 0 or 1 as string1 sorts before, equal to or after string2, by character code.'],
        ['toString', 'value', 'String', 'The value as a string; invalid is "invalid".'],
        ['format', 'format,value', 'String', 'value formatted by %[width][.precision]d, f or s; %% is a percent sign. Only the first specifier takes the value.'],
    ]),
    lib(3, 'URL', '10', 'URL functions (RFC 2396). Each takes absolute and relative URLs.', [
        ['isValid', 'url', 'Boolean', 'Whether url has valid URL syntax.'],
        ['getScheme', 'url', 'String', 'The scheme: "http".'],
        ['getHost', 'url', 'String', 'The host.'],
        ['getPort', 'url', 'String', 'The port, or "" when there is none.'],
        ['getPath', 'url', 'String', 'The path, without parameters.'],
        ['getParameters', 'url', 'String', 'The parameters of the last path segment, after its ";".'],
        ['getQuery', 'url', 'String', 'The query, without the "?".'],
        ['getFragment', 'url', 'String', 'The fragment, without the "#".'],
        ['getBase', '', 'String', 'The absolute URL of this compilation unit, without fragment.'],
        ['getReferer', '', 'String', 'The smallest relative URL of what called this unit; "" when nothing did.'],
        ['resolve', 'baseUrl,embeddedUrl', 'String', 'embeddedUrl resolved against baseUrl.'],
        ['escapeString', 'string', 'String', 'The string with every character outside the unreserved set as %xx. Invalid for a character past U+00FF.'],
        ['unescapeString', 'string', 'String', 'Every %xx as its character. Invalid for a character past US-ASCII.'],
        ['loadString', 'url,contentType', 'String', 'The content at url, of the one text/* type given; the error code (the HTTP status) when the load fails.'],
    ]),
    lib(4, 'WMLBrowser', '11', 'The WML browser that runs the script: its variables and navigation. Without one, every function returns invalid.', [
        ['getVar', 'name', 'String', 'The browser variable\'s value; "" when it is not set. Invalid for a name WML does not allow.'],
        ['setVar', 'name,value', 'Boolean', 'Sets the browser variable; true when set. Invalid for a name WML does not allow.'],
        ['go', 'url', 'String', 'Goes to url when the script ends; the last go or prev called wins, go("") cancels. Returns "".'],
        ['prev', '', 'String', 'Goes back when the script ends; the last go or prev called wins. Returns "".'],
        ['newContext', '', 'String', 'Clears the browser\'s variables and history; a pending go stays, a prev goes. Returns "".'],
        ['getCurrentCard', '', 'String', 'The smallest relative URL of the current card. Invalid when there is none.'],
        ['refresh', '', 'String', 'Redraws the current card with the variables\' new values. Returns "".'],
    ]),
    lib(5, 'Dialogs', '12', 'Dialogs with the user; the script waits for the answer.', [
        ['prompt', 'message,defaultInput', 'String', 'Asks for a line of text; the answer, defaultInput to start with.'],
        ['confirm', 'message,ok,cancel', 'Boolean', 'Asks to choose: true for ok, false for cancel (ok and cancel are the buttons\' labels).'],
        ['alert', 'message', 'String', 'Shows message and waits for the user. Returns "".'],
    ]),
    lib(6, 'Console', '', 'Output to the toolkit\'s console. Not a WAP library: other browsers refuse a unit that calls it.', [
        ['print', 'value', 'String', 'Writes the value. Returns "".'],
        ['println', 'value', 'String', 'Writes the value and a line break. Returns "".'],
    ], true),
];

/** WMLScript Libraries: 12.5 WMLScript Bytecode Interpreter Capabilities */
export const CONSOLE_LIB = 6;

export function libraryByName(name: string): Library | undefined {
    for (const l of LIBRARIES) { if (l.name === name) { return l; } }
    return undefined;
}

export function libraryById(id: number): Library | undefined {
    return id >= 0 && id < LIBRARIES.length ? LIBRARIES[id] : undefined;
}

export function libFunction(lib: number, index: number): LibFunction | undefined {
    const l = libraryById(lib);
    return l && index >= 0 && index < l.functions.length ? l.functions[index] : undefined;
}

export function findLibFunction(l: Library, name: string): LibFunction | undefined {
    for (const f of l.functions) { if (f.name === name) { return f; } }
    return undefined;
}

/** The argument count a library call pops (-1: no such function). */
export function libArity(lib: number, index: number): number {
    const f = libFunction(lib, index);
    return f ? f.params.length : -1;
}

/** "String.subString(string, startIndex, length)" */
export function signature(f: LibFunction): string {
    return `${LIBRARIES[f.lib].name}.${f.name}(${f.params.join(', ')})`;
}
