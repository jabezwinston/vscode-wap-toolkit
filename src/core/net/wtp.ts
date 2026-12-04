/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 28-Mar-2026
 *
 * WTP: 8 Structure and Encoding of Protocol Data Units
 *
 * The WTP PDUs a class 2 transaction uses, both ways: the browser sends
 * Invoke and Ack and reads Result and Ack; the WAP server reads Invoke and
 * Ack and sends Result. Segmentation (optional) is not used.
 */

import { ByteWriter } from '../util/bytes';

// WTP: 8.2.4 PDU Type
export const WTP_INVOKE = 0x01;
export const WTP_RESULT = 0x02;
export const WTP_ACK = 0x03;
export const WTP_ABORT = 0x04;

// WTP:
//  - 8.2.1 Continue Flag (CON)
//  - 8.2.2 Group Trailer (GTR) and Transmission Trailer (TTR) Flag
//  - 8.2.6 Re-transmission Indicator (RID)
const CON = 0x80;
const GTR = 0x04;
const TTR = 0x02;
const RID = 0x01;
/** In an Ack: Tve from the responder ("is this transaction yours?"), Tok from the initiator (WTP: 7.9.2). */
const TVE_TOK = 0x04;
/** The responder's TIDs have bit 15 set (WTP: 7.8.1). */
export const WTP_RESPONDER = 0x8000;

/** A WTP PDU read. */
export interface WtpPdu {
    type: number;
    /** As on the wire, bit 15 included. */
    tid: number;
    /** A re-transmission. */
    rid: boolean;
    /** An Ack's Tve / Tok flag. */
    tve: boolean;
    /** An Invoke's transaction class (0-2). */
    tcl: number;
    /** What the PDU carries (a WSP PDU), after any TPIs. */
    payload: Uint8Array;
}

/**
 * WTP:
 *  - 8.3 Fixed Header Structure
 *  - 8.4.1 General
 *
 * A PDU's fixed header, then its TPIs while CON is set: a long TPI (bit 2)
 * has a length octet, a short one its length in bits 0-1. null when it is
 * too short or not a type read here.
 */
export function parseWtp(msg: Uint8Array): WtpPdu | null {
    if (msg.length < 3) { return null; }
    const b0 = msg[0];
    const type = (b0 >> 3) & 0x0F;
    if (type !== WTP_INVOKE && type !== WTP_RESULT && type !== WTP_ACK && type !== WTP_ABORT) { return null; }
    let off = type === WTP_INVOKE ? 4 : type === WTP_ABORT ? 4 : 3;
    if (msg.length < off) { return null; }
    let con = b0 & CON;
    while (con && off < msg.length) {
        const t = msg[off];
        con = t & CON;
        off += t & 0x04 ? 2 + (off + 1 < msg.length ? msg[off + 1] : 0) : 1 + (t & 0x03);
    }
    return {
        type,
        tid: (msg[1] << 8) | msg[2],
        rid: (b0 & RID) !== 0,
        tve: type === WTP_ACK && (b0 & TVE_TOK) !== 0,
        tcl: type === WTP_INVOKE ? msg[3] & 0x03 : 0,
        payload: msg.subarray(Math.min(off, msg.length)),
    };
}

/** WTP: 8.3.1 Invoke PDU: GTR and TTR (one packet), the TID (bit 15 clear), class 2 by default. */
export function wtpInvoke(tid: number, payload: Uint8Array, rid = false, tcl = 2): Uint8Array {
    const t = tid & ~WTP_RESPONDER;
    return new ByteWriter(payload.length + 4)
        .u8((WTP_INVOKE << 3) | GTR | TTR | (rid ? RID : 0)).u16(t).u8(tcl & 0x03).bytes(payload).toBytes();
}

/** WTP: 8.3.2 Result PDU: to the Invoke whose TID is given, with the responder's bit 15 set. */
export function wtpResult(invokeTid: number, payload: Uint8Array, rid = false): Uint8Array {
    return new ByteWriter(payload.length + 3)
        .u8((WTP_RESULT << 3) | GTR | TTR | (rid ? RID : 0)).u16(invokeTid ^ WTP_RESPONDER).bytes(payload).toBytes();
}

/**
 * WTP:
 *  - 8.3.3 Acknowledgement PDU
 *  - 7.9.3 Procedure
 *
 * An Ack from the initiator (bit 15 clear): Tok answers a TID
 * verification; RID on a re-transmission.
 */
export function wtpAck(tid: number, tok = false, rid = false): Uint8Array {
    return new ByteWriter(3).u8((WTP_ACK << 3) | (tok ? TVE_TOK : 0) | (rid ? RID : 0)).u16(tid & ~WTP_RESPONDER).toBytes();
}
