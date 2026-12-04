/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 01-Dec-2026
 *
 * The little DOM the runtime uses, within what Chromium 30 (Android 4.4's
 * WebView) has: no append(), closest(), matches(), NodeList.forEach,
 * listener option objects, CSS.escape or KeyboardEvent.key.
 */

export function el(tag: string, className?: string, text?: string): HTMLElement {
    const e = document.createElement(tag);
    if (className) { e.className = className; }
    if (text !== undefined) { e.appendChild(document.createTextNode(text)); }
    return e;
}

export function add(parent: Node, ...children: Node[]): void {
    for (const c of children) { parent.appendChild(c); }
}

export function clear(node: Node): void {
    while (node.firstChild) { node.removeChild(node.firstChild); }
}

export function byId(id: string): HTMLElement | null {
    return document.getElementById(id);
}

export function on(target: EventTarget, type: string, fn: (e: Event) => void): void {
    target.addEventListener(type, fn as EventListener, false);
}

export function setText(node: HTMLElement | null, text: string): void {
    if (node) { node.textContent = text; }
}

export function show(node: HTMLElement | null, visible: boolean): void {
    if (node) { node.style.display = visible ? '' : 'none'; }
}

/** The element itself or its nearest ancestor with a data-* attribute `name` (closest() is newer than Chromium 30). */
export function withData(start: EventTarget | null, name: string, stop?: Node): HTMLElement | null {
    for (let n = start as Node | null; n && n !== stop; n = n.parentNode) {
        if (n.nodeType === 1 && (n as HTMLElement).getAttribute('data-' + name) !== null) { return n as HTMLElement; }
    }
    return null;
}

/** keyCode, which every WebView has. */
export const KEY = { ENTER: 13, ESC: 27, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, BACKSPACE: 8 };
