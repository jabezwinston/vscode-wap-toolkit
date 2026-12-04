/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WTLS: 10.5.2 Server Certificate
 *
 * A WAP gateway's WTLS keys and certificates: a root CA and the gateway's
 * certificate, signed by it, named for the address browsers reach the
 * gateway at. Node makes the RSA keys; the certificates are core's
 * (core/net/wtls/cert). The files are those of wap-browser-c's
 * extras/wtls/mkcert.py, so either gateway reads the other's:
 *
 *   ca.wtls       the CA's certificate: what a browser trusts
 *   gateway.json  the gateway's key and certificate chain
 */

import { generateKeyPairSync } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { base64Decode } from '../core/util/bytes';
import { makeCertificate, parseCertificate } from '../core/net/wtls/cert';
import { RsaPrivateKey } from '../core/net/wtls/rsa';

/** An RSA key from node's crypto, with its CRT numbers. */
export function generateRsaKey(bits: number): RsaPrivateKey {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: bits, publicExponent: 65537 });
    const j = privateKey.export({ format: 'jwk' }) as { [k: string]: string };
    const b = (s: string): Uint8Array => {
        const std = s.split('-').join('+').split('_').join('/');
        return base64Decode(std + '===='.substring(0, (4 - (std.length % 4)) % 4)) || new Uint8Array(0);
    };
    return { n: b(j.n), e: b(j.e), d: b(j.d), p: b(j.p), q: b(j.q), dp: b(j.dp), dq: b(j.dq), qi: b(j.qi) };
}

export interface GatewayCertificates {
    /** The root CA's certificate (self-signed). */
    ca: Uint8Array;
    caKey: RsaPrivateKey;
    caName: string;
    /** The gateway's key, and its chain (its own certificate). */
    key: RsaPrivateKey;
    chain: Uint8Array[];
    gatewayName: string;
}

export interface CertificateOptions {
    /** The gateway's address as browsers reach it: the certificate's commonname. */
    host: string;
    bits?: number;
    days?: number;
    /** The organization field (default "WAP Toolkit"). */
    organization?: string;
    /** Unix seconds (tests). */
    now?: number;
}

/** Names follow WTLS: 10.5.2: "<service>; <organization>; <country>[; <commonname>]". */
export function createGatewayCertificates(o: CertificateOptions): GatewayCertificates {
    const bits = o.bits || 1024;
    const now = o.now || Math.floor(Date.now() / 1000);
    const notBefore = now - 86400;
    const notAfter = now + (o.days || 3650) * 86400;
    const org = (o.organization || 'WAP Toolkit').split(';').join(';;');
    const caName = `Test CA; ${org}; FI`;
    const gatewayName = `Secure Gateway; ${org}; FI; ${o.host.split(';').join(';;')}`;
    const caKey = generateRsaKey(bits);
    const key = generateRsaKey(bits);
    const ca = makeCertificate(caName, caKey, caName, caKey, notBefore, notAfter);
    const cert = makeCertificate(gatewayName, key, caName, caKey, notBefore, notAfter);
    return { ca, caKey, caName, key, chain: [cert], gatewayName };
}

function hexNumber(b: Uint8Array): string {
    let s = '';
    for (let i = 0; i < b.length; i++) { s += (b[i] < 16 ? '0' : '') + b[i].toString(16); }
    let z = 0;
    while (z < s.length - 1 && s.charAt(z) === '0') { z++; }
    return '0x' + s.substring(z);
}

function hexBytes(b: Uint8Array): string {
    let s = '';
    for (let i = 0; i < b.length; i++) { s += (b[i] < 16 ? '0' : '') + b[i].toString(16); }
    return s;
}

function fromHex(s: string): Uint8Array {
    let h = s.substring(0, 2) === '0x' ? s.substring(2) : s;
    if (h.length % 2) { h = '0' + h; }
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) {
        const v = parseInt(h.substring(2 * i, 2 * i + 2), 16);
        if (isNaN(v)) { throw new Error(`not hexadecimal: ${s.substring(0, 16)}…`); }
        out[i] = v;
    }
    return out;
}

function keyJson(k: RsaPrivateKey): { [name: string]: string } {
    const out: { [name: string]: string } = { n: hexNumber(k.n), e: hexNumber(k.e), d: hexNumber(k.d) };
    if (k.p && k.q && k.dp && k.dq && k.qi) {
        out.p = hexNumber(k.p); out.q = hexNumber(k.q);
        out.dp = hexNumber(k.dp); out.dq = hexNumber(k.dq); out.qi = hexNumber(k.qi);
    }
    return out;
}

function keyOf(j: { [name: string]: string } | undefined, what: string): RsaPrivateKey {
    if (!j || typeof j.n !== 'string' || typeof j.e !== 'string' || typeof j.d !== 'string') {
        throw new Error(`gateway.json: ${what} needs n, e and d`);
    }
    const k: RsaPrivateKey = { n: fromHex(j.n), e: fromHex(j.e), d: fromHex(j.d) };
    if (j.p && j.q && j.dp && j.dq && j.qi) {
        k.p = fromHex(j.p); k.q = fromHex(j.q); k.dp = fromHex(j.dp); k.dq = fromHex(j.dq); k.qi = fromHex(j.qi);
    }
    return k;
}

/** Write ca.wtls and gateway.json (mkcert.py's form, plus the CRT numbers) into `dir`. */
export function writeGatewayCertificates(dir: string, c: GatewayCertificates): void {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ca.wtls'), c.ca);
    const json = {
        key: keyJson(c.key), ca_key: keyJson(c.caKey), chain: c.chain.map(hexBytes),
        ca_name: c.caName, gateway_name: c.gatewayName,
    };
    fs.writeFileSync(path.join(dir, 'gateway.json'), JSON.stringify(json, null, 1) + '\n', { mode: 0o600 });
}

/** The gateway's key and chain from a gateway.json (this toolkit's or mkcert.py's). */
export function readGatewayKey(file: string): { key: RsaPrivateKey; chain: Uint8Array[]; name: string } {
    const j = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const chain = Array.isArray(j.chain) ? (j.chain as string[]).map(fromHex) : [];
    for (const c of chain) {
        if (!parseCertificate(c)) { throw new Error('gateway.json: a certificate in its chain is not a WTLS certificate'); }
    }
    return { key: keyOf(j.key, 'key'), chain, name: typeof j.gateway_name === 'string' ? j.gateway_name : '' };
}
