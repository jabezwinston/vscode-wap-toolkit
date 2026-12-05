# Changelog

## 0.8.1

- The error panel for a refused deck no longer repeats the softkeys: **Show
  anyway** and **Back** are on the softkeys only.
- Reloading a refused deck shows it once its errors are fixed; the error panel
  no longer stays.
- The WML preview's error panel has no **View source**, since the deck is
  already open beside it. The WAP Browser keeps it.
- README shortened.

## 0.8.0

A ground-up rewrite: one implementation of each part of WAP, shared by the
editor, the preview, the WAP Browser, the WAP server and the
[Android app](https://github.com/jabezwinston/WAP-Browser-Android), and
tested against [wap-browser-c](https://github.com/jabezwinston/wap-browser-c)'s
conformance suites.

**Strict, informative compilers**
- WML is validated against the WML 1.3 DTD and the spec's rules. Every error is
  reported with a code, its place, the spec section and how to fix it, in the
  Problems panel and in a rustc-style report ([docs/diagnostics.md](docs/diagnostics.md)).
- Compile WML and Compile WMLScript write nothing while there is an error.
- WMLScript reports every compile-time error of WAP-193. Bytecode is verified
  (WMLScript 11) before it runs.
- Hover help for WML elements and attributes and for the WMLScript libraries.

**A strict browser**
- The preview and the WAP Browser run one engine. A deck that is not valid
  WML is refused with its list of errors; **Show anyway** shows it regardless.
- One WMLScript VM everywhere, with dialogs, external calls and loadString.
- Form controls redrawn: text boxes show their input mask, and dropdown and
  multi-select open a picker.
- Debug WMLScript as the preview or the WAP Browser runs it, including scripts
  fetched from a server or served compiled.

**Networking**
- WSP over WTP, connectionless and connection-oriented, through one session
  with cookies, redirects and the Accept headers.
- WTLS (WAP-261) to a gateway's secure ports, with a padlock and a question
  for a server that cannot be verified. The WAP server serves WTLS too.
  New commands: **Create WTLS Certificates** and **Import WTLS CA Certificate**.

**Page memory**
- What a page costs a phone, against a device profile (`wap.deviceProfile`):
  a WAP 1.x phone with the specifications' defaults, MicroWAP on an ESP32 or a
  desktop, or no limits.
- Shown as MEM warnings, in the compile report, on hover, in the preview's
  Memory drawer and in the WAP Browser's Page info.

**Images**
- Convert Image to WBMP dithers photographs (Floyd–Steinberg) or keeps line
  art black and white.
- The WBMP, WBXML and WMLSC viewers follow their file as it changes.

**Fixed** (among many)
- `$$(x)` was substituted.
- Refresh dropped POST data.
- The preview server allowed `..` paths.
- Compile commands could overwrite the source.
- The WBXML decoder reflowed mixed content.
- The example scripts unescaped twice.
- `parseFloat("7.3e meters")` and `String.find(s, "")` now follow WAP-194.

## 0.7.0 and earlier

See the [releases](https://github.com/jabezwinston/vscode-wap-toolkit/releases).
