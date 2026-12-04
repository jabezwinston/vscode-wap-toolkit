/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 28-Mar-2026
 *
 * The browser's datagram socket in Node (core/net/wspPort's
 * DatagramPort): a udp4 socket that queues what arrives while nothing
 * waits, so a reply that beats its receive() is not lost.
 */

import * as dgram from 'dgram';
import { DatagramPort, DatagramSocket } from '../core/net/wspPort';

class NodeDatagramSocket implements DatagramSocket {
    private readonly socket = dgram.createSocket('udp4');
    private readonly queued: Uint8Array[] = [];
    private waiting: ((msg: Uint8Array | null) => void) | undefined;
    private failure: Error | undefined;
    private closed = false;

    constructor(private readonly host: string, private readonly port: number) {
        this.socket.on('message', (msg: Buffer) => { this.deliver(new Uint8Array(msg)); });
        this.socket.on('error', (err: Error) => { this.failure = err; this.deliver(null); });
    }

    private deliver(msg: Uint8Array | null): void {
        if (this.waiting) {
            const w = this.waiting;
            this.waiting = undefined;
            w(msg);
        } else if (msg) {
            this.queued.push(msg);
        }
    }

    send(packet: Uint8Array): void {
        if (this.closed) { return; }
        this.socket.send(Buffer.from(packet), this.port, this.host, (err) => {
            if (err) { this.failure = err; this.deliver(null); }
        });
    }

    receive(timeoutMs: number): Promise<Uint8Array | null> {
        if (this.failure) { return Promise.reject(this.failure); }
        const q = this.queued.shift();
        if (q) { return Promise.resolve(q); }
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (this.waiting) { this.waiting = undefined; resolve(null); }
            }, timeoutMs);
            this.waiting = (msg) => {
                clearTimeout(timer);
                if (msg === null && this.failure) { reject(this.failure); } else { resolve(msg); }
            };
        });
    }

    close(): void {
        if (this.closed) { return; }
        this.closed = true;
        try { this.socket.close(); } catch { /* already closed */ }
    }
}

export class NodeDatagram implements DatagramPort {
    open(host: string, port: number): Promise<DatagramSocket> {
        return Promise.resolve(new NodeDatagramSocket(host, port));
    }
}
