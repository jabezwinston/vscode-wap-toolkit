/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WTLS: 10.5.2 Server Certificate
 *
 * WTLS certificates (the compact WTLSCertificate, not X.509): read, made,
 * and the server's chain checked against the trusted CAs. Names are text
 * Identifiers, "<service>; <organization>; <country>[; <commonname>]",
 * more fields after them (a CA's "T=ca"); ";;" is a literal semicolon.
 */

import { ByteWriter, bytesEqual, utf8DecodeStrict, utf8Encode } from '../../util/bytes';
import { lowerAscii } from '../../util/chars';
import { RsaPrivateKey, RsaPublicKey, rsaSign, rsaVerify } from './rsa';
import { sha1, SHA1_LEN } from './sha1';
import { get16 } from './record';

// WTLS: 10.5.1.2 Client Hello: Identifier types
export const ID_NULL = 0;
export const ID_TEXT = 1;
export const ID_BINARY = 2;
export const ID_KEY_HASH = 254;
export const ID_X509_NAME = 255;

const CERT_VERSION = 1;
const SIG_RSA_SHA = 2;
const KEY_RSA = 2;
/** A ParameterIndex of 255: the parameter set follows. */
const PARAM_SET = 255;
/** IANA MIBenum of UTF-8, the charset of the names made here. */
const CHARSET_UTF8 = 106;

export interface WtlsCertificate {
    /** The signed part (version up to the public key). */
    tbs: Uint8Array;
    issuer: Uint8Array;
    subject: Uint8Array;
    notBefore: number;
    notAfter: number;
    key: RsaPublicKey;
    /** The RSAPublicKey as encoded (exponent<2>, modulus<2>): part of the pre-master secret. */
    keyBytes: Uint8Array;
    signature: Uint8Array;
}

class Reader {
    pos: number;
    bad = false;

    constructor(readonly data: Uint8Array, start: number, readonly end: number) { this.pos = start; }

    u8(): number {
        if (this.pos + 1 > this.end) { this.bad = true; return 0; }
        return this.data[this.pos++];
    }

    u32(): number {
        if (this.pos + 4 > this.end) { this.bad = true; return 0; }
        const d = this.data, p = this.pos;
        this.pos += 4;
        return ((d[p] << 24) >>> 0) + (d[p + 1] << 16) + (d[p + 2] << 8) + d[p + 3];
    }

    /** A vector<0..2^16-1>. */
    vec16(): Uint8Array {
        if (this.pos + 2 > this.end || get16(this.data, this.pos) > this.end - this.pos - 2) {
            this.bad = true;
            return new Uint8Array(0);
        }
        const n = get16(this.data, this.pos);
        this.pos += 2 + n;
        return this.data.subarray(this.pos - n, this.pos);
    }

    /** WTLS: 10.5.1.2 Client Hello: an Identifier, as its bytes. */
    identifier(): Uint8Array {
        const need = identifierLength(this.data, this.pos, this.end);
        if (!need || need > this.end - this.pos) { this.bad = true; return new Uint8Array(0); }
        this.pos += need;
        return this.data.subarray(this.pos - need, this.pos);
    }
}

/** An Identifier's length at `at` (0: its head is cut off). */
export function identifierLength(b: Uint8Array, at: number, end: number): number {
    const avail = end - at;
    if (avail < 1) { return 0; }
    const t = b[at];
    if (t === ID_NULL) { return 1; }
    if (t === ID_KEY_HASH) { return 1 + SHA1_LEN; }
    if (t === ID_TEXT) { return avail >= 4 ? 4 + b[at + 3] : 0; }
    return avail >= 2 ? 2 + b[at + 1] : 0;
}

/**
 * WTLS: 10.5.2 Server Certificate: a ParameterSpecifier, then an
 * RSAPublicKey; the key and its encoded bytes.
 */
function readRsaKey(r: Reader): { key: RsaPublicKey; bytes: Uint8Array } {
    if (r.u8() === PARAM_SET) { r.vec16(); }
    const start = r.pos;
    const e = r.vec16();
    const n = r.vec16();
    return { key: { n, e }, bytes: r.data.subarray(start, r.pos) };
}

/** An RSAPublicKey (WTLS: 10.5.2), after a ParameterSpecifier: its key, or null. */
export function parseKeyExchangeKey(b: Uint8Array): { key: RsaPublicKey; bytes: Uint8Array } | null {
    const r = new Reader(b, 0, b.length);
    const k = readRsaKey(r);
    return r.bad ? null : k;
}

/** A WTLSCertificate at `start`, and the bytes it took; null when it does not parse or is not RSA/SHA. */
export function parseCertificate(b: Uint8Array, start = 0, end = b.length): { cert: WtlsCertificate; used: number } | null {
    const r = new Reader(b, start, end);
    const version = r.u8();
    const algorithm = r.u8();
    const issuer = r.identifier();
    const notBefore = r.u32();
    const notAfter = r.u32();
    const subject = r.identifier();
    const keyType = r.u8();
    const k = readRsaKey(r);
    const tbs = b.subarray(start, r.pos);
    const signature = r.vec16();
    if (r.bad || version !== CERT_VERSION || algorithm !== SIG_RSA_SHA || keyType !== KEY_RSA) { return null; }
    return { cert: { tbs, issuer, subject, notBefore, notAfter, key: k.key, keyBytes: k.bytes, signature }, used: r.pos - start };
}

/** A text Identifier's name as text (UTF-8, else Latin-1), or null for another kind. */
export function identifierText(id: Uint8Array): string | null {
    if (id[0] !== ID_TEXT || id.length < 4) { return null; }
    const name = id.subarray(4, 4 + id[3]);
    const s = utf8DecodeStrict(name);
    if (s !== null) { return s; }
    let latin = '';
    for (let i = 0; i < name.length; i++) { latin += String.fromCharCode(name[i]); }
    return latin;
}

/**
 * Field `index` of a text Identifier ("a; b; c", ";;" a literal ';',
 * leading spaces dropped), or null when there is none.
 */
export function idField(id: Uint8Array, index: number): string | null {
    const name = identifierText(id);
    if (name === null) { return null; }
    let pos = 0;
    for (let field = 0; field < index;) {
        if (pos >= name.length) { return null; }
        if (name.charAt(pos) === ';' && name.charAt(pos + 1) === ';') { pos++; } else if (name.charAt(pos) === ';') { field++; }
        pos++;
    }
    while (pos < name.length && name.charAt(pos) === ' ') { pos++; }
    let out = '';
    while (pos < name.length) {
        const ch = name.charAt(pos++);
        if (ch === ';' && name.charAt(pos) === ';') { pos++; } else if (ch === ';') { break; }
        out += ch;
    }
    return out;
}

/** WTLS: 10.5.1.2 Client Hello: a text Identifier, UTF-8. */
export function textIdentifier(name: string): Uint8Array {
    const b = utf8Encode(name);
    if (b.length > 255) { throw new Error(`WTLS name longer than 255 bytes: ${name}`); }
    const w = new ByteWriter();
    w.u8(ID_TEXT);
    w.u8(CHARSET_UTF8 >> 8);
    w.u8(CHARSET_UTF8 & 0xFF);
    w.u8(b.length);
    w.bytes(b);
    return w.toBytes();
}

/** Minimal big-endian bytes (no leading zero octet; zero is one octet). */
function minimal(b: Uint8Array): Uint8Array {
    let z = 0;
    while (z < b.length - 1 && b[z] === 0) { z++; }
    return b.subarray(z);
}

/** RSAPublicKey: exponent<1..2^16-1>, modulus<1..2^16-1>. */
export function encodeRsaKey(key: RsaPublicKey): Uint8Array {
    const e = minimal(key.e), n = minimal(key.n);
    const w = new ByteWriter();
    w.u16(e.length);
    w.bytes(e);
    w.u16(n.length);
    w.bytes(n);
    return w.toBytes();
}

/**
 * WTLS: 10.5.2 Server Certificate
 *
 * A WTLSCertificate signed by the issuer's key: block type 1 over the bare
 * SHA-1 hash of the signed part (WTLS: 11.1.1). Times are Unix seconds.
 */
export function makeCertificate(subject: string, subjectKey: RsaPublicKey, issuer: string, issuerKey: RsaPrivateKey,
    notBefore: number, notAfter: number): Uint8Array {
    const w = new ByteWriter();
    w.u8(CERT_VERSION);
    w.u8(SIG_RSA_SHA);
    w.bytes(textIdentifier(issuer));
    w.u32(notBefore >>> 0);
    w.u32(notAfter >>> 0);
    w.bytes(textIdentifier(subject));
    w.u8(KEY_RSA);
    w.u8(0);
    w.bytes(encodeRsaKey(subjectKey));
    const tbs = w.toBytes();
    const sig = rsaSign(issuerKey, sha1(tbs));
    if (!sig) { throw new Error('WTLS: the issuer key cannot sign (too short)'); }
    const out = new ByteWriter();
    out.bytes(tbs);
    out.u16(sig.length);
    out.bytes(sig);
    return out.toBytes();
}

export function signedBy(cert: WtlsCertificate, key: RsaPublicKey): boolean {
    if (cert.signature.length !== key.n.length) { return false; }
    return rsaVerify(key, cert.signature, sha1(cert.tbs));
}

/** Is `cert` the issuer's (its name, and its signature)? */
function issuedBy(cert: WtlsCertificate, issuer: WtlsCertificate): boolean {
    return bytesEqual(cert.issuer, issuer.subject) && signedBy(cert, issuer.key);
}

/** A CA: a "T=ca" field (WTLS-C-210), or a self-signed root. */
function isCa(cert: WtlsCertificate): boolean {
    for (let index = 4; ; index++) {
        const f = idField(cert.subject, index);
        if (f === null) { break; }
        if (f === 'T=ca') { return true; }
    }
    return issuedBy(cert, cert);
}

/** Is `cert` one of the trusted CAs, or issued by one? */
function anchored(cert: WtlsCertificate, trusted: Uint8Array[]): boolean {
    for (const t of trusted) {
        const ca = parseCertificate(t);
        if (!ca) { continue; }
        const same = bytesEqual(cert.subject, ca.cert.subject) && bytesEqual(cert.key.n, ca.cert.key.n);
        if (same || issuedBy(cert, ca.cert)) { return true; }
    }
    return false;
}

export const WHY_EXPIRED = 'Certificate expired';
export const WHY_CHAIN = 'Bad certificate chain';
export const WHY_UNKNOWN = 'Unknown certificate';
export const WHY_NAME = 'Name mismatch';
export const WHY_ANON = 'Server not verified';

/**
 * The chain the server sent, its own first: null when it is trusted, else
 * why not. Each certificate in its validity period (when the time is
 * known), each after the first a CA, each issued by the next, the last a
 * trusted CA or issued by one; the commonname (the fourth field) the
 * gateway's address.
 */
export function verifyChain(chain: WtlsCertificate[], trusted: Uint8Array[], host: string, nowSeconds?: number): string | null {
    for (let i = 0; i < chain.length; i++) {
        const c = chain[i];
        if (nowSeconds && (nowSeconds < c.notBefore || nowSeconds > c.notAfter)) { return WHY_EXPIRED; }
        if (i > 0 && !isCa(c)) { return WHY_CHAIN; }
        if (i + 1 < chain.length && !issuedBy(c, chain[i + 1])) { return WHY_CHAIN; }
        if (i + 1 === chain.length && !anchored(c, trusted)) { return WHY_UNKNOWN; }
    }
    const name = idField(chain[0].subject, 3);
    if (name === null || lowerAscii(name) !== lowerAscii(host)) { return WHY_NAME; }
    return null;
}

/** Who a certificate names, for the prompt: its organization, else its first field. */
export function certificateOwner(cert: WtlsCertificate): string {
    const org = idField(cert.subject, 1);
    if (org) { return org; }
    return idField(cert.subject, 0) || '';
}

/** A certificate's subject as one line, for lists (Settings, the prompt's details). */
export function certificateName(cert: Uint8Array): string | null {
    const c = parseCertificate(cert);
    return c ? identifierText(c.cert.subject) : null;
}
