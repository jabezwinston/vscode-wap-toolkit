/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * RSA as WTLS uses it (WTLS: 11.1.1 RSA Encryption Scheme): PKCS #1 v1.5
 * encryption of the pre-master secret, and signatures over a bare SHA-1
 * hash (a DigestInfo is accepted too when verifying). Keys are big-endian
 * byte strings; a private key with its primes is used through the CRT.
 * The server needs the private side here: Node refuses PKCS #1 v1.5
 * private decryption, and the browser in a page has no crypto of its own.
 */

import { add, compare, fromBytes, Limbs, mod, Montgomery, mul, sub, toBytes } from './bignum';
import { SHA1_LEN } from './sha1';

export interface RsaPublicKey {
    /** The modulus; a leading zero octet (as a length-prefixed field may carry) is allowed. */
    n: Uint8Array;
    e: Uint8Array;
}

export interface RsaPrivateKey extends RsaPublicKey {
    d: Uint8Array;
    /** The primes and CRT exponents; all present, or none. */
    p?: Uint8Array;
    q?: Uint8Array;
    dp?: Uint8Array;
    dq?: Uint8Array;
    qi?: Uint8Array;
}

/** Random bytes, from the host (node's crypto, the page's getRandomValues). */
export type RandomBytes = (n: number) => Uint8Array;

/** The modulus without leading zero octets. */
function modulusBytes(n: Uint8Array): Uint8Array {
    let z = 0;
    while (z < n.length && n[z] === 0) { z++; }
    return n.subarray(z);
}

export function modulusLength(key: RsaPublicKey): number {
    return modulusBytes(key.n).length;
}

/** The modulus's size in bits. */
export function modulusBits(key: RsaPublicKey): number {
    const n = modulusBytes(key.n);
    if (!n.length) { return 0; }
    let bits = 8 * n.length;
    for (let top = n[0]; !(top & 0x80); top = (top << 1) & 0xFF) { bits--; }
    return bits;
}

/**
 * RFC 3447:
 *  - 5.1.1 RSAEP
 *  - 5.2.2 RSAVP1
 *
 * input^e mod n as `len` bytes (len: the input's own length): null for an
 * even modulus, an input not below it, or an exponent of zero.
 */
export function rsaPublic(key: RsaPublicKey, input: Uint8Array): Uint8Array | null {
    const n = modulusBytes(key.n);
    if (!n.length || !(n[n.length - 1] & 1)) { return null; }
    const m = fromBytes(n);
    const x = fromBytes(input);
    if (compare(x, m) >= 0) { return null; }
    const r = new Montgomery(m).pow(x, key.e);
    return r ? toBytes(r, Math.max(input.length, n.length)) : null;
}

/**
 * RFC 3447:
 *  - 5.1.2 RSADP
 *  - 5.2.1 RSASP1
 *
 * input^d mod n; with the primes, as m2 + q * (qInv * (m1 - m2) mod p).
 */
export function rsaPrivate(key: RsaPrivateKey, input: Uint8Array): Uint8Array | null {
    const n = modulusBytes(key.n);
    if (!n.length || !(n[n.length - 1] & 1)) { return null; }
    const m = fromBytes(n);
    const x = fromBytes(input);
    if (compare(x, m) >= 0) { return null; }
    let r: Limbs | null;
    if (key.p && key.q && key.dp && key.dq && key.qi) {
        const p = fromBytes(key.p), q = fromBytes(key.q);
        const m1 = new Montgomery(p).pow(mod(x, p), key.dp);
        const m2 = new Montgomery(q).pow(mod(x, q), key.dq);
        if (!m1 || !m2) { return null; }
        // (m1 - m2) mod p, kept non-negative
        const m2p = mod(m2, p);
        const diff = compare(m1, m2p) >= 0 ? sub(m1, m2p) : sub(add(m1, p), m2p);
        const h = mod(mul(fromBytes(key.qi), diff), p);
        r = add(m2, mul(q, h));
    } else {
        r = new Montgomery(m).pow(x, key.d);
    }
    return r ? toBytes(r, n.length) : null;
}

/**
 * RFC 3447: 7.2.1 Encryption operation
 *
 * EM = 00 02 PS 00 M, PS at least eight nonzero random octets.
 */
export function rsaEncrypt(key: RsaPublicKey, msg: Uint8Array, random: RandomBytes): Uint8Array | null {
    const k = modulusLength(key);
    const padLen = k - 3 - msg.length;
    if (padLen < 8) { return null; }
    const em = new Uint8Array(k);
    em[1] = 0x02;
    const ps = random(padLen);
    for (let i = 0; i < padLen; i++) {
        let byte = ps[i];
        while (!byte) { byte = random(1)[0]; }
        em[2 + i] = byte;
    }
    em.set(msg, 3 + padLen);
    return rsaPublic(key, em);
}

/**
 * RFC 3447: 7.2.2 Decryption operation
 *
 * The message, or null when the block does not decode (00 02, at least
 * eight padding octets, a 00).
 */
export function rsaDecrypt(key: RsaPrivateKey, ct: Uint8Array): Uint8Array | null {
    const em = rsaPrivate(key, ct);
    if (!em || em[0] !== 0 || em[1] !== 2) { return null; }
    let i = 2;
    while (i < em.length && em[i] !== 0) { i++; }
    if (i >= em.length || i < 10) { return null; }
    return em.subarray(i + 1);
}

/** RFC 3447: 9.2 EMSA-PKCS1-v1_5: the DigestInfo of a SHA-1 hash, before the hash. */
const SHA1_DIGEST_INFO = [0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2B, 0x0E, 0x03, 0x02, 0x1A, 0x05, 0x00, 0x04, 0x14];

/**
 * RFC 2313: 10.1 Signature process
 *
 * Block type 1 over the bare 20-byte hash, as WTLS signs (WTLS: 11.1.1):
 * 00 01 FF.. 00 hash.
 */
export function rsaSign(key: RsaPrivateKey, hash: Uint8Array): Uint8Array | null {
    const k = modulusLength(key);
    if (k < hash.length + 11) { return null; }
    const em = new Uint8Array(k);
    em[1] = 0x01;
    for (let i = 2; i < k - hash.length - 1; i++) { em[i] = 0xFF; }
    em.set(hash, k - hash.length);
    return rsaPrivate(key, em);
}

/**
 * RFC 2313: 10.2 Verification process
 *
 * Is `sig` a block type 1 signature of the SHA-1 hash, bare (WTLS:
 * 11.1.1) or in a DigestInfo (RFC 3447: 9.2)? The signature is as long as
 * the modulus field.
 */
export function rsaVerify(key: RsaPublicKey, sig: Uint8Array, hash: Uint8Array): boolean {
    const len = modulusLength(key);
    if (len < 46 || hash.length !== SHA1_LEN) { return false; }
    const out = rsaPublic(key, sig);
    if (!out) { return false; }
    const em = out.subarray(out.length - len);
    for (let i = 0; i < out.length - len; i++) { if (out[i]) { return false; } }
    let tail = SHA1_LEN;
    let info = em[len - 36] === 0;
    for (let i = 0; info && i < SHA1_DIGEST_INFO.length; i++) { info = em[len - 35 + i] === SHA1_DIGEST_INFO[i]; }
    if (info) { tail += SHA1_DIGEST_INFO.length; }
    const padEnd = len - tail - 1;
    let ok = em[0] === 0 && em[1] === 1 && em[padEnd] === 0;
    for (let i = 2; i < padEnd; i++) { ok = ok && em[i] === 0xFF; }
    for (let i = 0; i < SHA1_LEN; i++) { ok = ok && em[len - SHA1_LEN + i] === hash[i]; }
    return ok;
}
