/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 17-Mar-2026
 *
 * The file a command acts on, and the file it writes beside it.
 */

import * as vscode from 'vscode';
import * as path from 'path';

/** The file a command acts on: the one given (an explorer or editor menu), else the active editor's. */
export function target(uri?: vscode.Uri): vscode.Uri | undefined {
    return uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor ? vscode.window.activeTextEditor.document.uri : undefined;
}

/** `file` with its extension, one of `from`, replaced by `ext`; null for any other file, so a command never writes over its input. */
export function sibling(file: string, ext: string, from: string[]): string | null {
    const e = path.extname(file).toLowerCase();
    if (from.indexOf(e) < 0) { return null; }
    return file.substring(0, file.length - path.extname(file).length) + ext;
}
