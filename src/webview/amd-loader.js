/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 06-Aug-2026
 *
 * Minimal AMD loader for the tsc --outFile bundle (build/webview.mjs puts it
 * in front of out/webview/wap-runtime.js).
 *
 * tsc can emit an entire module graph into one file when module=amd, which is
 * how this project bundles without webpack/rollup/esbuild. All that is missing
 * is a ~40-line define()/require() implementation; that is this file.
 *
 * (esbuild would be the obvious bundler choice, but it cannot lower async
 * functions and generators to ES5, and ES5 is the KitKat requirement.)
 *
 * Written in ES5 — never passed through tsc.
 */

(function (global) {
    'use strict';

    var registry = {};   // name -> { deps, factory }
    var instances = {};  // name -> exports (also marks in-progress modules)

    function define(name, deps, factory) {
        // tsc always emits the named form: define("id", [deps], factory).
        registry[name] = { deps: deps || [], factory: factory };
    }
    define.amd = true;

    function require(name) {
        if (Object.prototype.hasOwnProperty.call(instances, name)) {
            return instances[name];
        }

        var mod = registry[name];
        if (!mod) { throw new Error('WapAMD: module not found: ' + name); }

        var exports = {};
        // Registered before the factory runs so circular imports resolve to the
        // partially-populated object rather than recursing forever.
        instances[name] = exports;

        var args = [];
        for (var i = 0; i < mod.deps.length; i++) {
            var dep = mod.deps[i];
            if (dep === 'require') { args.push(require); }
            else if (dep === 'exports') { args.push(exports); }
            else { args.push(require(dep)); }
        }

        var returned = mod.factory.apply(global, args);
        if (returned !== undefined) { instances[name] = returned; }
        return instances[name];
    }

    global.define = define;
    global.WapAMD = {
        require: require,
        has: function (name) { return Object.prototype.hasOwnProperty.call(registry, name); },
        moduleNames: function () { return Object.keys(registry); }
    };

}(typeof window !== 'undefined' ? window : globalThis));
