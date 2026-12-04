/*
 * Copyright (C) 2026 Jabez Winston
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Date : 01-Dec-2026
 *
 * Identity of the page runtime and of its host interface.
 */

/**
 * Version of the interface between the page runtime (window.WapRuntime) and
 * its hosts: the VS Code panels, the external-browser preview and the Android
 * app's host.js. Raised whenever a host would have to change with it, so a
 * host can refuse a runtime it was not written for instead of failing later.
 */
export const RUNTIME_API = 1;
