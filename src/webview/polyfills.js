/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 06-Aug-2026
 *
 * Polyfills for the KitKat (API 19) WebView — Chromium 30.
 *
 * The one copy, shared by every host of the page runtime: VS Code webviews,
 * the external-browser preview, and the WAP-Browser-Android app, which loads
 * this file ahead of out/webview/wap-runtime.js. Each shim exists because a
 * real call site needs it; this is not a general-purpose polyfill bundle. The
 * "since" note on each group is the Chrome version that shipped the feature,
 * so anything above 30 must be provided here.
 *
 * All shims are conditional: on a modern engine every one is inert.
 * test/kitkat.test.js deletes the natives and runs the runtime against these
 * shims, which keeps the API 19 floor honest without KitKat hardware.
 *
 * There is no Buffer shim: the runtime works on Uint8Array throughout.
 *
 * Written in ES5 on purpose — this file is never passed through tsc.
 */

(function (global) {
    'use strict';

    // ── Symbol (since Chrome 38) ─────────────────────────────────────────
    // Only needs to be good enough for TypeScript's downlevelIteration helper,
    // which tests `typeof Symbol === "function"` and then reads o[Symbol.iterator].
    // A string key behaves identically for that purpose.
    if (typeof global.Symbol !== 'function') {
        var symCounter = 0;
        var SymbolShim = function (description) {
            return '@@' + (description || 'sym') + '_' + (symCounter++);
        };
        SymbolShim.iterator = '@@iterator';
        SymbolShim.asyncIterator = '@@asyncIterator';
        global.Symbol = SymbolShim;
    }
    var ITERATOR = global.Symbol.iterator || '@@iterator';

    // ── Object (assign since Chrome 45, entries since Chrome 54) ─────────
    if (typeof Object.assign !== 'function') {
        Object.assign = function (target) {
            if (target == null) { throw new TypeError('Cannot convert undefined or null to object'); }
            var to = Object(target);
            for (var i = 1; i < arguments.length; i++) {
                var src = arguments[i];
                if (src == null) { continue; }
                for (var key in src) {
                    if (Object.prototype.hasOwnProperty.call(src, key)) { to[key] = src[key]; }
                }
            }
            return to;
        };
    }

    if (typeof Object.entries !== 'function') {
        Object.entries = function (obj) {
            var keys = Object.keys(Object(obj));
            var out = [];
            for (var i = 0; i < keys.length; i++) { out.push([keys[i], obj[keys[i]]]); }
            return out;
        };
    }

    if (typeof Object.values !== 'function') {
        Object.values = function (obj) {
            var keys = Object.keys(Object(obj));
            var out = [];
            for (var i = 0; i < keys.length; i++) { out.push(obj[keys[i]]); }
            return out;
        };
    }

    // ── Number / Math (isInteger since Chrome 34, trunc since Chrome 38) ─
    if (typeof Number.isInteger !== 'function') {
        Number.isInteger = function (v) {
            return typeof v === 'number' && isFinite(v) && Math.floor(v) === v;
        };
    }
    if (typeof Number.isNaN !== 'function') {
        Number.isNaN = function (v) { return typeof v === 'number' && v !== v; };
    }
    if (typeof Number.isFinite !== 'function') {
        Number.isFinite = function (v) { return typeof v === 'number' && isFinite(v); };
    }
    if (typeof Math.trunc !== 'function') {
        Math.trunc = function (v) {
            v = Number(v);
            if (!isFinite(v) || v === 0) { return v; }
            return v > 0 ? Math.floor(v) : Math.ceil(v);
        };
    }
    if (typeof Math.sign !== 'function') {
        Math.sign = function (v) {
            v = Number(v);
            if (v === 0 || v !== v) { return v; }
            return v > 0 ? 1 : -1;
        };
    }

    // ── String.prototype (startsWith/endsWith/includes/repeat: Chrome 41,
    //    padStart/padEnd: Chrome 57) ────────────────────────────────────────
    function defineIfMissing(proto, name, fn) {
        if (typeof proto[name] !== 'function') {
            // Non-enumerable so `for...in` over strings/arrays stays clean.
            try {
                Object.defineProperty(proto, name, {
                    value: fn, writable: true, configurable: true, enumerable: false
                });
            } catch (e) {
                proto[name] = fn;
            }
        }
    }

    defineIfMissing(String.prototype, 'startsWith', function (search, pos) {
        pos = pos || 0;
        return this.indexOf(search, pos) === pos;
    });

    defineIfMissing(String.prototype, 'endsWith', function (search, len) {
        var s = String(this);
        if (len === undefined || len > s.length) { len = s.length; }
        return s.substring(len - search.length, len) === search;
    });

    defineIfMissing(String.prototype, 'includes', function (search, start) {
        return String(this).indexOf(search, start || 0) !== -1;
    });

    defineIfMissing(String.prototype, 'repeat', function (count) {
        count = Math.floor(count) || 0;
        if (count < 0) { throw new RangeError('Invalid count value'); }
        var s = String(this), out = '';
        for (var i = 0; i < count; i++) { out += s; }
        return out;
    });

    function padWith(str, targetLength, padString, atStart) {
        targetLength = targetLength >> 0;
        padString = padString === undefined ? ' ' : String(padString);
        if (str.length >= targetLength || padString === '') { return str; }
        var pad = '';
        var needed = targetLength - str.length;
        while (pad.length < needed) { pad += padString; }
        pad = pad.slice(0, needed);
        return atStart ? pad + str : str + pad;
    }

    defineIfMissing(String.prototype, 'padStart', function (t, p) {
        return padWith(String(this), t, p, true);
    });
    defineIfMissing(String.prototype, 'padEnd', function (t, p) {
        return padWith(String(this), t, p, false);
    });
    function isSpace(ch) {
        return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
               ch === '\f' || ch === '\v' || ch === ' ' || ch === '﻿';
    }

    defineIfMissing(String.prototype, 'trimStart', function () {
        var s = String(this), i = 0;
        while (i < s.length && isSpace(s.charAt(i))) { i++; }
        return s.slice(i);
    });
    defineIfMissing(String.prototype, 'trimEnd', function () {
        var s = String(this), j = s.length;
        while (j > 0 && isSpace(s.charAt(j - 1))) { j--; }
        return s.slice(0, j);
    });

    // ── Array (find/findIndex/fill: Chrome 45, includes: Chrome 47) ──────
    defineIfMissing(Array.prototype, 'find', function (pred, thisArg) {
        for (var i = 0; i < this.length; i++) {
            if (pred.call(thisArg, this[i], i, this)) { return this[i]; }
        }
        return undefined;
    });

    defineIfMissing(Array.prototype, 'findIndex', function (pred, thisArg) {
        for (var i = 0; i < this.length; i++) {
            if (pred.call(thisArg, this[i], i, this)) { return i; }
        }
        return -1;
    });

    defineIfMissing(Array.prototype, 'includes', function (search, start) {
        var len = this.length >>> 0;
        var i = start | 0;
        if (i < 0) { i = Math.max(len + i, 0); }
        for (; i < len; i++) {
            // NaN must match NaN, unlike indexOf.
            if (this[i] === search || (search !== search && this[i] !== this[i])) { return true; }
        }
        return false;
    });

    defineIfMissing(Array.prototype, 'fill', function (value, start, end) {
        var len = this.length >>> 0;
        var i = start === undefined ? 0 : start | 0;
        var last = end === undefined ? len : end | 0;
        if (i < 0) { i = Math.max(len + i, 0); }
        if (last < 0) { last = Math.max(len + last, 0); }
        for (; i < Math.min(last, len); i++) { this[i] = value; }
        return this;
    });

    if (typeof Array.from !== 'function') {
        Array.from = function (arrayLike, mapFn, thisArg) {
            var out = [];
            if (arrayLike == null) { throw new TypeError('Array.from requires an array-like value'); }
            var iterFn = arrayLike[ITERATOR];
            if (typeof iterFn === 'function') {
                var iter = iterFn.call(arrayLike);
                var step, i = 0;
                while (!(step = iter.next()).done) {
                    out.push(mapFn ? mapFn.call(thisArg, step.value, i) : step.value);
                    i++;
                }
                return out;
            }
            var len = arrayLike.length >>> 0;
            for (var j = 0; j < len; j++) {
                out.push(mapFn ? mapFn.call(thisArg, arrayLike[j], j) : arrayLike[j]);
            }
            return out;
        };
    }

    // ── Typed arrays (slice/fill/indexOf since Chrome 45) ───────────────
    // Chromium 30 has only set() and subarray(). The runtime keeps to those
    // and these three; test/kitkat.test.js deletes every other ES2015 method.
    (function () {
        var proto = Object.getPrototypeOf(Uint8Array.prototype);
        var target = proto && proto !== Object.prototype ? proto : Uint8Array.prototype;
        function len(a) { return a.length; }
        function clamp(i, n, dflt) {
            if (i === undefined) { return dflt; }
            i = Math.floor(Number(i)) || 0;
            if (i < 0) { i += n; }
            return i < 0 ? 0 : (i > n ? n : i);
        }
        if (typeof target.slice !== 'function') {
            target.slice = function (start, end) {
                var n = len(this), s = clamp(start, n, 0), e = clamp(end, n, n);
                var out = new this.constructor(e > s ? e - s : 0);
                for (var i = s; i < e; i++) { out[i - s] = this[i]; }
                return out;
            };
        }
        if (typeof target.fill !== 'function') {
            target.fill = function (value, start, end) {
                var n = len(this), s = clamp(start, n, 0), e = clamp(end, n, n);
                for (var i = s; i < e; i++) { this[i] = value; }
                return this;
            };
        }
        if (typeof target.indexOf !== 'function') {
            target.indexOf = function (value, from) {
                var n = len(this);
                for (var i = clamp(from, n, 0); i < n; i++) { if (this[i] === value) { return i; } }
                return -1;
            };
        }
    }());

    // ── Map / Set (since Chrome 38 for reliable iteration) ───────────────
    // Linear scan on keys. The engine uses these for small tables — the WBXML
    // string table and the compiler's variable/label maps — so O(n) lookup is
    // not a concern at WAP deck sizes.
    function makeIterator(items, pick) {
        var i = 0;
        var iter = {
            next: function () {
                return i < items.length
                    ? { value: pick(items[i++]), done: false }
                    : { value: undefined, done: true };
            }
        };
        iter[ITERATOR] = function () { return iter; };
        return iter;
    }

    if (typeof global.Map !== 'function') {
        var MapShim = function (entries) {
            this._keys = [];
            this._vals = [];
            this.size = 0;
            if (entries) {
                for (var i = 0; i < entries.length; i++) { this.set(entries[i][0], entries[i][1]); }
            }
        };
        MapShim.prototype._idx = function (key) {
            for (var i = 0; i < this._keys.length; i++) {
                // SameValueZero: NaN is its own key.
                if (this._keys[i] === key || (key !== key && this._keys[i] !== this._keys[i])) { return i; }
            }
            return -1;
        };
        MapShim.prototype.get = function (k) { var i = this._idx(k); return i < 0 ? undefined : this._vals[i]; };
        MapShim.prototype.set = function (k, v) {
            var i = this._idx(k);
            if (i < 0) { this._keys.push(k); this._vals.push(v); this.size = this._keys.length; }
            else { this._vals[i] = v; }
            return this;
        };
        MapShim.prototype.has = function (k) { return this._idx(k) >= 0; };
        MapShim.prototype['delete'] = function (k) {
            var i = this._idx(k);
            if (i < 0) { return false; }
            this._keys.splice(i, 1); this._vals.splice(i, 1); this.size = this._keys.length;
            return true;
        };
        MapShim.prototype.clear = function () { this._keys = []; this._vals = []; this.size = 0; };
        MapShim.prototype.forEach = function (cb, thisArg) {
            for (var i = 0; i < this._keys.length; i++) { cb.call(thisArg, this._vals[i], this._keys[i], this); }
        };
        MapShim.prototype.keys = function () { return makeIterator(this._keys.slice(), function (k) { return k; }); };
        MapShim.prototype.values = function () { return makeIterator(this._vals.slice(), function (v) { return v; }); };
        MapShim.prototype.entries = function () {
            var pairs = [];
            for (var i = 0; i < this._keys.length; i++) { pairs.push([this._keys[i], this._vals[i]]); }
            return makeIterator(pairs, function (p) { return p; });
        };
        MapShim.prototype[ITERATOR] = MapShim.prototype.entries;
        global.Map = MapShim;
    }

    if (typeof global.Set !== 'function') {
        var SetShim = function (values) {
            this._items = [];
            this.size = 0;
            if (values) { for (var i = 0; i < values.length; i++) { this.add(values[i]); } }
        };
        SetShim.prototype._idx = function (v) {
            for (var i = 0; i < this._items.length; i++) {
                if (this._items[i] === v || (v !== v && this._items[i] !== this._items[i])) { return i; }
            }
            return -1;
        };
        SetShim.prototype.add = function (v) {
            if (this._idx(v) < 0) { this._items.push(v); this.size = this._items.length; }
            return this;
        };
        SetShim.prototype.has = function (v) { return this._idx(v) >= 0; };
        SetShim.prototype['delete'] = function (v) {
            var i = this._idx(v);
            if (i < 0) { return false; }
            this._items.splice(i, 1); this.size = this._items.length;
            return true;
        };
        SetShim.prototype.clear = function () { this._items = []; this.size = 0; };
        SetShim.prototype.forEach = function (cb, thisArg) {
            for (var i = 0; i < this._items.length; i++) { cb.call(thisArg, this._items[i], this._items[i], this); }
        };
        SetShim.prototype.values = function () { return makeIterator(this._items.slice(), function (v) { return v; }); };
        SetShim.prototype.keys = SetShim.prototype.values;
        SetShim.prototype[ITERATOR] = SetShim.prototype.values;
        global.Set = SetShim;
    }

    // ── Promise (since Chrome 32) ────────────────────────────────────────
    // Required both by wml-engine.js's dialog flow and by tsc's ES5 async/await
    // downlevel helper (__awaiter), which constructs Promises directly.
    if (typeof global.Promise !== 'function') {
        var PENDING = 0, FULFILLED = 1, REJECTED = 2;

        var schedule = (typeof setTimeout === 'function')
            ? function (fn) { setTimeout(fn, 0); }
            : function (fn) { fn(); };

        var PromiseShim = function (executor) {
            var self = this;
            self._state = PENDING;
            self._value = undefined;
            self._handlers = [];

            function settle(state, value) {
                if (self._state !== PENDING) { return; }
                // Resolving with a thenable adopts its state.
                if (state === FULFILLED && value && typeof value.then === 'function') {
                    try {
                        value.then(function (v) { settle(FULFILLED, v); },
                                   function (e) { settle(REJECTED, e); });
                    } catch (err) { settle(REJECTED, err); }
                    return;
                }
                self._state = state;
                self._value = value;
                schedule(function () {
                    for (var i = 0; i < self._handlers.length; i++) { self._handlers[i](); }
                    self._handlers = [];
                });
            }

            try {
                executor(function (v) { settle(FULFILLED, v); }, function (e) { settle(REJECTED, e); });
            } catch (err) {
                settle(REJECTED, err);
            }
        };

        PromiseShim.prototype.then = function (onFulfilled, onRejected) {
            var self = this;
            return new PromiseShim(function (resolve, reject) {
                function handle() {
                    var cb = self._state === FULFILLED ? onFulfilled : onRejected;
                    if (typeof cb !== 'function') {
                        // Pass through when there is no handler for this outcome.
                        if (self._state === FULFILLED) { resolve(self._value); } else { reject(self._value); }
                        return;
                    }
                    try { resolve(cb(self._value)); } catch (err) { reject(err); }
                }
                if (self._state === PENDING) { self._handlers.push(handle); } else { schedule(handle); }
            });
        };

        PromiseShim.prototype['catch'] = function (onRejected) {
            return this.then(undefined, onRejected);
        };

        PromiseShim.prototype['finally'] = function (onFinally) {
            return this.then(
                function (v) { if (onFinally) { onFinally(); } return v; },
                function (e) { if (onFinally) { onFinally(); } throw e; }
            );
        };

        PromiseShim.resolve = function (v) {
            if (v instanceof PromiseShim) { return v; }
            return new PromiseShim(function (res) { res(v); });
        };
        PromiseShim.reject = function (e) {
            return new PromiseShim(function (_res, rej) { rej(e); });
        };
        PromiseShim.all = function (list) {
            return new PromiseShim(function (resolve, reject) {
                var results = [], remaining = list.length;
                if (remaining === 0) { resolve(results); return; }
                for (var i = 0; i < list.length; i++) {
                    (function (idx) {
                        PromiseShim.resolve(list[idx]).then(function (v) {
                            results[idx] = v;
                            if (--remaining === 0) { resolve(results); }
                        }, reject);
                    }(i));
                }
            });
        };
        PromiseShim.race = function (list) {
            return new PromiseShim(function (resolve, reject) {
                for (var i = 0; i < list.length; i++) {
                    PromiseShim.resolve(list[i]).then(resolve, reject);
                }
            });
        };

        global.Promise = PromiseShim;
    }

    // ── URL (since Chrome 32; relative resolution unreliable until ~49) ──
    // Implements RFC 3986 reference resolution (RFC 3986: 5.2) plus the handful of
    // properties the engine reads: protocol, hostname, host, port, pathname,
    // search, hash, origin, href. deckAccess.ts, WMLScript's Url.resolve and
    // browser.js all depend on `new URL(relative, base)` behaving correctly.
    var needsUrl = typeof global.URL !== 'function';
    if (!needsUrl) {
        try {
            // Chrome 32-48 has a URL constructor that mishandles relative bases.
            var probe = new global.URL('b/c', 'http://h/a/d');
            if (probe.href !== 'http://h/a/b/c') { needsUrl = true; }
        } catch (e) {
            needsUrl = true;
        }
    }

    if (needsUrl) {
        function removeDotSegments(path) {
            var input = path, output = [];
            while (input.length > 0) {
                if (input.indexOf('../') === 0) { input = input.slice(3); }
                else if (input.indexOf('./') === 0) { input = input.slice(2); }
                else if (input.indexOf('/./') === 0) { input = '/' + input.slice(3); }
                else if (input === '/.') { input = '/'; }
                else if (input.indexOf('/../') === 0) { input = '/' + input.slice(4); output.pop(); }
                else if (input === '/..') { input = '/'; output.pop(); }
                else if (input === '.' || input === '..') { input = ''; }
                else {
                    var seg = input.charAt(0) === '/' ? '/' + input.slice(1).split('/')[0] : input.split('/')[0];
                    output.push(seg);
                    input = input.slice(seg.length);
                }
            }
            return output.join('');
        }

        // Split a URI into its components (RFC 3986: 3) by scanning, not matching.
        // The spec's Appendix B offers a regex for this, but a single forward
        // pass is both clearer about the delimiter precedence rules and free of
        // the backtracking cost on a slow device.
        function isSchemeStart(ch) {
            return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z');
        }
        function isSchemeChar(ch) {
            return isSchemeStart(ch) || (ch >= '0' && ch <= '9') ||
                   ch === '+' || ch === '-' || ch === '.';
        }

        function parse(str) {
            var s = String(str);
            var i = 0;
            var scheme;

            // scheme ":" — only if a colon precedes any of / ? #
            if (s.length > 0 && isSchemeStart(s.charAt(0))) {
                var j = 1;
                while (j < s.length && isSchemeChar(s.charAt(j))) { j++; }
                if (j < s.length && s.charAt(j) === ':') {
                    scheme = s.slice(0, j);
                    i = j + 1;
                }
            }

            // "//" authority
            var hasAuthority = false;
            var userinfo = '', host = '', port = '';
            if (s.charAt(i) === '/' && s.charAt(i + 1) === '/') {
                hasAuthority = true;
                i += 2;
                var authEnd = i;
                while (authEnd < s.length) {
                    var a = s.charAt(authEnd);
                    if (a === '/' || a === '?' || a === '#') { break; }
                    authEnd++;
                }
                var authority = s.slice(i, authEnd);
                i = authEnd;

                var at = authority.lastIndexOf('@');
                if (at >= 0) {
                    userinfo = authority.slice(0, at);
                    authority = authority.slice(at + 1);
                }
                // A colon is a port separator only after any IPv6 literal's "]".
                var colon = authority.lastIndexOf(':');
                if (colon > authority.lastIndexOf(']')) {
                    port = authority.slice(colon + 1);
                    authority = authority.slice(0, colon);
                }
                host = authority;
            }

            // path — up to "?" or "#"
            var pathEnd = i;
            while (pathEnd < s.length) {
                var p = s.charAt(pathEnd);
                if (p === '?' || p === '#') { break; }
                pathEnd++;
            }
            var path = s.slice(i, pathEnd);
            i = pathEnd;

            // query — "?" up to "#"
            var query;
            if (s.charAt(i) === '?') {
                var qEnd = s.indexOf('#', i);
                if (qEnd < 0) { qEnd = s.length; }
                query = s.slice(i + 1, qEnd);
                i = qEnd;
            }

            // fragment — everything after "#"
            var fragment;
            if (s.charAt(i) === '#') { fragment = s.slice(i + 1); }

            return {
                scheme: scheme, hasAuthority: hasAuthority, userinfo: userinfo,
                host: host, port: port, path: path,
                query: query, fragment: fragment
            };
        }

        var DEFAULT_PORTS = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ftp:': '21' };

        var UrlShim = function (url, base) {
            var R = parse(url);
            var T = {};

            if (R.scheme) {
                T = R;
            } else {
                if (base === undefined) { throw new TypeError('Invalid URL: ' + url); }
                var B = parse(base);
                if (!B.scheme) { throw new TypeError('Invalid base URL: ' + base); }
                if (R.hasAuthority) {
                    T = R; T.scheme = B.scheme;
                } else {
                    T.scheme = B.scheme;
                    if (R.path === '') {
                        T.hasAuthority = B.hasAuthority; T.userinfo = B.userinfo;
                        T.host = B.host; T.port = B.port; T.path = B.path;
                        T.query = R.query !== undefined ? R.query : B.query;
                    } else {
                        T.hasAuthority = B.hasAuthority; T.userinfo = B.userinfo;
                        T.host = B.host; T.port = B.port;
                        if (R.path.charAt(0) === '/') {
                            T.path = R.path;
                        } else {
                            // Merge against the base path (RFC 3986: 5.2.3).
                            var slash = B.path.lastIndexOf('/');
                            T.path = (B.hasAuthority && B.path === '')
                                ? '/' + R.path
                                : (slash >= 0 ? B.path.slice(0, slash + 1) : '') + R.path;
                        }
                        T.query = R.query;
                    }
                }
                T.fragment = R.fragment;
            }

            T.path = removeDotSegments(T.path || '');

            this.protocol = (T.scheme || '').toLowerCase() + ':';
            this.hostname = (T.host || '').toLowerCase();
            this.port = (T.port && T.port !== DEFAULT_PORTS[this.protocol]) ? T.port : '';
            this.host = this.hostname + (this.port ? ':' + this.port : '');
            this.username = T.userinfo ? T.userinfo.split(':')[0] : '';
            this.password = T.userinfo && T.userinfo.indexOf(':') >= 0 ? T.userinfo.split(':').slice(1).join(':') : '';
            this.pathname = T.hasAuthority && T.path === '' ? '/' : T.path;
            this.search = T.query !== undefined && T.query !== '' ? '?' + T.query : '';
            this.hash = T.fragment !== undefined && T.fragment !== '' ? '#' + T.fragment : '';
            this.origin = T.hasAuthority ? this.protocol + '//' + this.host : 'null';
            this.href = this.protocol + (T.hasAuthority ? '//' : '') +
                (T.userinfo ? T.userinfo + '@' : '') + this.host +
                this.pathname + this.search + this.hash;
        };

        UrlShim.prototype.toString = function () { return this.href; };
        UrlShim.prototype.toJSON = function () { return this.href; };

        global.URL = UrlShim;
    }

}(typeof window !== 'undefined' ? window : globalThis));
