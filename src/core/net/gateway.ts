/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 02-Dec-2026
 *
 * WSP: 7 WSP Protocol Operations
 *
 * The browser's requests through a WAP gateway, secured or not. https://
 * goes over WTLS to the gateway's secure ports (9202 connectionless, 9203
 * sessions), and with the Security switch on every request does. When the
 * secure port does not answer, an https:// request goes straight to the
 * server over TLS instead; a server the user refused, or one that is not
 * to be trusted, is never tried another way, and nothing secure is ever
 * sent in the clear.
 */

import { lowerAscii } from '../util/chars';
import { HttpPort, HttpRequest, HttpResponse } from './session';
import { DatagramPort, WspPort, WspPortOptions } from './wspPort';
import { WtlsClient, WtlsDatagram, wtlsFailureKind } from './wtls/client';

export interface GatewaySettings {
    host: string;
    /** Connectionless WSP (GET). */
    port: number;
    /** Connection-mode WSP over WTP (POST). */
    coPort: number;
    /** The same over WTLS. */
    securePort: number;
    secureCoPort: number;
    /** The Security switch: every request over WTLS. */
    secure: boolean;
}

export class GatewayPort implements HttpPort {
    private readonly plain: WspPort;
    private readonly secured: WspPort;
    private readonly wtlsDatagram: WtlsDatagram;

    /**
     * `direct` takes an https:// request the secure port did not answer
     * (node's HTTPS in VS Code, the app's on Android); without it such a
     * request fails.
     */
    constructor(datagram: DatagramPort, readonly wtls: WtlsClient, private readonly settings: () => GatewaySettings,
        private readonly direct?: HttpPort, options: WspPortOptions = {}) {
        this.plain = new WspPort(datagram, () => {
            const s = this.settings();
            return { host: s.host, port: s.port, coPort: s.coPort };
        }, options);
        this.wtlsDatagram = new WtlsDatagram(datagram, wtls);
        this.secured = new WspPort(this.wtlsDatagram, () => {
            const s = this.settings();
            return { host: s.host, port: s.securePort, coPort: s.secureCoPort };
        }, options);
    }

    request(req: HttpRequest): Promise<HttpResponse> {
        const https = lowerAscii(req.url.substring(0, 8)) === 'https://';
        if (!https && !this.settings().secure) { return this.plain.request(req); }
        return this.secured.request(req).catch((e: unknown) => {
            const kind = wtlsFailureKind(e);
            if (https && this.direct && kind !== 'security' && kind !== 'cancelled') { return this.direct.request(req); }
            throw e;
        });
    }

    /** Drop the secure connections (the gateway changed, the browser closes). */
    close(): void {
        this.wtlsDatagram.closeAll();
    }
}
