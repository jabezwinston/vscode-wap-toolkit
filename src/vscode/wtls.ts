/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WTLS: 10.5.2 Server Certificate
 *
 * WTLS in VS Code: the WAP Browser's trusted CAs (kept in the extension's
 * global state), the WAP server's key and certificate (in its global
 * storage, written by "Create WTLS Certificates"), and the two commands.
 * Without a certificate the server still offers WTLS, anonymously
 * (RSA_anon): the browser then asks before going on.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import { base64Decode, base64Encode, bytesEqual } from '../core/util/bytes';
import { certificateName, parseCertificate } from '../core/net/wtls/cert';
import { WtlsServerConfig } from '../core/net/wtls/server';
import { createGatewayCertificates, generateRsaKey, readGatewayKey, writeGatewayCertificates } from '../node/wtlsKeys';

const CA_KEY = 'wapBrowser.wtlsCas';

let context: vscode.ExtensionContext | undefined;
/** A key for RSA_anon, made once per VS Code session when there is no certificate. */
let anonymousKey: WtlsServerConfig['key'] | undefined;

export function initWtls(ctx: vscode.ExtensionContext): void { context = ctx; }

/** Where the server's gateway.json and ca.wtls live. */
function certificateDir(): string | undefined {
    return context ? path.join(context.globalStorageUri.fsPath, 'wtls') : undefined;
}

export function random(n: number): Uint8Array { return new Uint8Array(randomBytes(n)); }

/** The WAP Browser's trusted CAs. */
export function trustedCas(): Uint8Array[] {
    const stored = context ? context.globalState.get<string[]>(CA_KEY) || [] : [];
    const out: Uint8Array[] = [];
    for (const s of stored) {
        const b = base64Decode(s);
        if (b && parseCertificate(b)) { out.push(b); }
    }
    return out;
}

/** Trust a CA: "added", "known" (already), or "invalid" (not a WTLS certificate). */
export async function trustCa(cert: Uint8Array): Promise<'added' | 'known' | 'invalid'> {
    if (!context || !parseCertificate(cert)) { return 'invalid'; }
    const now = trustedCas();
    if (now.some((c) => bytesEqual(c, cert))) { return 'known'; }
    now.push(cert);
    await context.globalState.update(CA_KEY, now.map((c) => base64Encode(c)));
    return 'added';
}

/**
 * A fetched application/vnd.wap.wtls-ca-certificate (WAE Media Types):
 * offered to the user to trust, as a phone does.
 */
export async function offerCa(cert: Uint8Array): Promise<string> {
    const name = certificateName(cert);
    if (!name) { return 'Not a WTLS CA certificate'; }
    const yes = await vscode.window.showWarningMessage(`Trust the WTLS certificate authority "${name}"? Gateways it certifies will be trusted by the WAP Browser.`,
        { modal: true }, 'Trust');
    if (yes !== 'Trust') { return `Not trusted: ${name}`; }
    const r = await trustCa(cert);
    return r === 'known' ? `Already trusted: ${name}` : `Trusted: ${name}`;
}

/** The WAP server's WTLS: its key and chain, or an anonymous key when there is no certificate. */
export function serverWtlsConfig(log: (line: string) => void): WtlsServerConfig {
    const dir = certificateDir();
    const file = dir ? path.join(dir, 'gateway.json') : '';
    if (file && fs.existsSync(file)) {
        try {
            const g = readGatewayKey(file);
            return { key: g.key, chain: g.chain, random };
        } catch (e) {
            log(`WTLS: ${file}: ${e instanceof Error ? e.message : String(e)}; anonymous key exchange only`);
        }
    }
    if (!anonymousKey) { anonymousKey = generateRsaKey(1024); }
    return { key: anonymousKey, chain: [], random };
}

/** WAP: Create WTLS Certificates: a CA and the gateway's certificate, the CA trusted by the WAP Browser. */
export async function createWtlsCertificates(): Promise<void> {
    const dir = certificateDir();
    if (!dir) { return; }
    const bind = vscode.workspace.getConfiguration('wap').get<string>('bindAddress', '127.0.0.1') || '127.0.0.1';
    const host = await vscode.window.showInputBox({
        title: 'Create WTLS Certificates (1/2)',
        prompt: 'The address browsers reach the WAP server at: the certificate\'s common name (a phone on the LAN needs this computer\'s LAN address)',
        value: bind === '0.0.0.0' ? '' : bind,
        validateInput: (v) => (!v.trim() ? 'An address or host name' : v.length > 200 ? 'Too long' : undefined),
    });
    if (!host) { return; }
    const bits = await vscode.window.showQuickPick([
        { label: '1024', description: 'quick on a phone' },
        { label: '2048', description: 'the largest WTLS clients take' },
    ], { title: 'Create WTLS Certificates (2/2): key size, bits' });
    if (!bits) { return; }
    const made = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Creating WTLS certificates…' },
        async () => createGatewayCertificates({ host: host.trim(), bits: parseInt(bits.label, 10) }));
    writeGatewayCertificates(dir, made);
    await trustCa(made.ca);
    const choice = await vscode.window.showInformationMessage(
        `WTLS certificates created for ${host.trim()}: the WAP Browser trusts their CA ("${made.caName}"). ` +
        'Restart the WAP server to use them. Other browsers need the CA: save ca.wtls where the server serves it, and open it there.',
        'Save CA Certificate…');
    if (choice) {
        const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
        const to = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(path.join(folder ? folder.uri.fsPath : dir, 'ca.wtls')),
            filters: { 'WTLS certificate': ['wtls'] },
        });
        if (to) { fs.writeFileSync(to.fsPath, made.ca); }
    }
}

/** WAP: Import WTLS CA Certificate: a .wtls file trusted by the WAP Browser. */
export async function importWtlsCa(uri?: vscode.Uri): Promise<void> {
    let file = uri && uri.fsPath;
    if (!file) {
        const pick = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'WTLS certificate': ['wtls', 'cer', 'der'], 'All Files': ['*'] } });
        if (!pick || !pick.length) { return; }
        file = pick[0].fsPath;
    }
    const bytes = new Uint8Array(fs.readFileSync(file));
    const r = await trustCa(bytes);
    const name = certificateName(bytes);
    if (r === 'invalid') { vscode.window.showErrorMessage(`${path.basename(file)} is not a WTLS certificate (WTLS: 10.5.2)`); return; }
    vscode.window.showInformationMessage(r === 'known' ? `Already trusted: ${name}` : `The WAP Browser now trusts "${name}"`);
}
