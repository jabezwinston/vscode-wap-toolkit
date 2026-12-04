/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 29-May-2026
 *
 * WMLScript: 10.5.12.1 Instruction: DEBUG
 *
 * The page's end of the debugger: the VmDebugger (core/wmls/debugger)
 * runs here, beside the VM, and the debug adapter in VS Code drives it
 * over postMessage:
 *
 *   { type: 'dbg', id, cmd, args }          adapter → page
 *   { type: 'dbgReply', id, result }        page → adapter
 *   { type: 'dbgEvent', event, body }       page → adapter
 *
 * Until the adapter attaches ({ cmd: 'attach' }) scripts run as they would
 * with no debugger.
 */

import { DebugInfo } from '../core/wmls/codegen';
import { RunResult, Vm } from '../core/wmls/vm';
import { DebugScript, VmDebugger } from '../core/wmls/debugger';
import { disassemble } from '../core/wmls/disasm';
import { ScriptDebugger } from '../core/wml/ua';
import { Listen, Post } from './hosts';

export interface DebugAgent extends ScriptDebugger {
    /** The browser's variables, for the WML Variables scope. */
    setWmlVars(get: () => { [name: string]: string }): void;
}

export function debugAgent(post: Post, listen: Listen): DebugAgent {
    let attached = false;
    const dbg = new VmDebugger({
        stopped: (reason, key, line) => post({ type: 'dbgEvent', event: 'stopped', body: { reason, key, line } }),
        scriptStarted: (key, source, breakpoints, disassembly) => post({ type: 'dbgEvent', event: 'scriptStarted', body: { key, source, breakpoints, disassembly } }),
        ended: (result, byUser) => post({
            type: 'dbgEvent', event: 'ended',
            body: { error: result.error || '', output: result.output.join(''), byUser },
        }),
        output: (text, category) => post({ type: 'dbgEvent', event: 'output', body: { text, category } }),
    }, (fn) => { window.setTimeout(fn, 0); });
    listen((msg) => {
        if (msg.type !== 'dbg') { return; }
        const cmd = String(msg.cmd);
        const args = (msg.args || {}) as { [k: string]: unknown };
        let result: unknown = true;
        if (cmd === 'attach') { attached = true; }
        else if (cmd === 'detach') { attached = false; dbg.clearBreakpoints(); dbg.command('continue', {}); }
        else { result = dbg.command(cmd, args); }
        post({ type: 'dbgReply', id: msg.id, result });
    });
    return {
        run(vm: Vm, script: { url: string; source?: string; debug?: DebugInfo }, answer: (vm: Vm) => Promise<void>): Promise<RunResult> {
            const s: DebugScript = { key: script.url, source: script.source, debug: script.debug };
            if (s.source === undefined && !s.debug) {
                // served compiled: debugged through its disassembly, a line per instruction
                const d = disassemble(vm.unit);
                s.source = d.text;
                s.debug = { lineMaps: d.lineMaps, varNames: [], funcNames: [] };
                s.disassembly = true;
            }
            if (!attached) {
                return new Promise<RunResult>((resolve) => {
                    const loop = (): void => {
                        if (vm.run() !== 'waiting') { resolve(vm.result!); return; }
                        answer(vm).then(loop, (e: unknown) => { vm.fail(String(e && (e as Error).message ? (e as Error).message : e)); loop(); });
                    };
                    loop();
                });
            }
            return dbg.run(vm, s, answer);
        },
        setWmlVars(get: () => { [name: string]: string }): void { dbg.wmlVars = get; },
    };
}
