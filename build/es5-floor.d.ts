/*
 *  Copyright (C) 2026 Jabez Winston
 *
 *  SPDX-License-Identifier: Apache-2.0
 *
 *  The ES2015+ members src/core and src/webview may use: exactly the ones
 *  src/webview/polyfills.js provides on a KitKat WebView (Chromium 30).
 *  tsconfig.core.json and tsconfig.webview.json compile against lib ES5 plus
 *  the collection/promise/iterable libs and this file, so anything else —
 *  String.fromCodePoint, Math.fround, Object.fromEntries, Array.prototype.flat,
 *  replaceAll — is a compile error there rather than a white screen on a phone.
 */

interface String {
    startsWith(searchString: string, position?: number): boolean;
    endsWith(searchString: string, endPosition?: number): boolean;
    includes(searchString: string, position?: number): boolean;
    repeat(count: number): string;
    padStart(maxLength: number, fillString?: string): string;
    padEnd(maxLength: number, fillString?: string): string;
}

interface Array<T> {
    find(predicate: (value: T, index: number, obj: T[]) => unknown, thisArg?: any): T | undefined;
    findIndex(predicate: (value: T, index: number, obj: T[]) => unknown, thisArg?: any): number;
    includes(searchElement: T, fromIndex?: number): boolean;
    fill(value: T, start?: number, end?: number): this;
}

interface ArrayConstructor {
    from<T>(arrayLike: ArrayLike<T>): T[];
    from<T, U>(arrayLike: ArrayLike<T>, mapfn: (v: T, k: number) => U, thisArg?: any): U[];
}

interface ObjectConstructor {
    assign<T extends {}, U>(target: T, source: U): T & U;
    assign<T extends {}, U, V>(target: T, source1: U, source2: V): T & U & V;
    entries<T>(o: { [s: string]: T } | ArrayLike<T>): [string, T][];
    values<T>(o: { [s: string]: T } | ArrayLike<T>): T[];
}

interface NumberConstructor {
    isInteger(n: unknown): boolean;
    isNaN(n: unknown): boolean;
    isFinite(n: unknown): boolean;
}

interface Math {
    trunc(x: number): number;
    sign(x: number): number;
}
