# WAP Toolkit for VSCode

- Modern replacement for the Nokia Mobile Internet Toolkit (NMIT)
- Develop websites for retro mobile devices & embedded devices using WML and WMLScript

## Features

**Editing (WML 1.3 & WMLScript)**
- Syntax highlighting, syntax checking, and code completion
- Code formatting
- Snippets for common WML/WMLScript patterns

**Preview & debugging**
- Live preview in a side panel or an external browser, with the same strict browser engine as the WAP Browser: decks run with their WMLScript, variables, timers and fields
- A deck that is not valid WML is shown as its list of errors, with **Show anyway** to show it regardless
- Run and debug WMLScript, standalone or as the preview runs it

**WAP Browser**
- Test external WAP sites
- View, Debug and Save WML/WMLScript of the currently loaded page
- Save WBMP images
- To launch click **🌐 WAP Browser** icon in the status bar
- Supports WSP and WAP-over-HTTP protocols
- Secure pages over WTLS through the gateway (`https://`, or every request with **Security** on in Settings), with a padlock in the title bar. A gateway it cannot verify is asked about first

**WAP networking**
- Minimal WAP server for serving WML, WMLScript, and WBMP files using the protocols below:
  - WSP connectionless (`wap.wspPort`)
  - WSP connection-oriented (`wap.wspCoPort`)
  - WAP-over-HTTP (`wap.httpPort`)
  - WSP over WTLS, connectionless and connection-oriented (`wap.wtlsPort`, `wap.wtlsCoPort`)
- Ports can be configured in settings.
- **Create WTLS Certificates** makes a CA and the server's certificate for the address browsers reach it at; the WAP Browser trusts the CA. Other browsers import `ca.wtls` (served as `application/vnd.wap.wtls-ca-certificate`), or use **Import WTLS CA Certificate**. Without a certificate the server offers anonymous key exchange only. The files are those of wap-browser-c's `mkcert.py`, so either gateway reads the other's.
- Listens on `127.0.0.1` by default; set `wap.bindAddress` to `0.0.0.0` to serve devices on your network.
- Click **Start WAP Server** in the status bar to launch the server.

**Page memory**
- What a page costs a phone, against a device profile (`wap.deviceProfile`):
  - `wap1-generic`: a WAP 1.x phone with the specifications' defaults (replies of 1400 bytes, ten history entries)
  - `microwap-esp32`, `microwap-pc`: [wap-browser-c](https://github.com/jabezwinston/wap-browser-c)'s limits (`docs/limits.md`), its deck memory counted as it counts it
  - `unlimited`: the figures alone
- Static: the deck as text and as WBXML (each card's share), the deck in memory, links, fields, options and `<do>`s per card, the variables it sets, the longest names, values and URLs; for a script, its bytecode, constants, and bounds on its operand stack, nested calls and variable slots
- At run time (WAP Browser **Page info**, the preview's **Memory** drawer): variables, history with its POST bodies, the deck on screen, the last script's peaks, the units loaded, cookies
- **MEM** warnings in the Problems panel for what is past the profile; a memory report after **Compile WML** and **Compile WMLScript**; hover `<wml>` or `<card>` for its figures

**Compile & disassemble**
- Compile WML to WBXML and WMLScript to bytecode
- Disassemble WMLScript bytecode and WBXML/WMLC files
- View WBXML (`.wmlc`/`.wbxml`) files as WML

**Images**
- View WBMP images: zoom, invert, resize and save a copy; the view follows the file
- Convert PNG, JPEG, BMP and Nokia OTB pictures to WBMP, scaled to fit a phone (128 pixels), dithered for photographs or black and white for line art

---

## Examples

- [Nokia Mobile Internet Toolkit (NMIT) examples](https://github.com/jabezwinston/NMIT-examples)
- [WML/WMLScript examples](https://github.com/jabezwinston/WML-WMLScript-examples)

## Usage
See [Wiki](https://github.com/jabezwinston/vscode-wap-toolkit/wiki) for detailed usage.

### Commands

<!-- commands -->
| Command | Keys |
|---|---|
| WAP Toolkit: Toggle WML Server |  |
| WAP Toolkit: Toggle WAP Server (WSP/HTTP) |  |
| WAP Toolkit: Preview WML | `ctrl+shift+v` |
| WAP Toolkit: Compile WML |  |
| WAP Toolkit: Convert WBXML/WMLC to WML |  |
| WAP Toolkit: Stop Preview Server |  |
| WAP Toolkit: Compile WMLScript |  |
| WAP Toolkit: Disassemble WMLSC Bytecode |  |
| WAP Toolkit: Run WMLScript |  |
| WAP Toolkit: Convert Image to WBMP |  |
| WAP Toolkit: WAP Browser |  |
| WAP Toolkit: Debug WML Preview | `ctrl+k d` |
| WAP Toolkit: Debug WAP Browser | `ctrl+shift+i` |
| WAP Toolkit: Create WTLS Certificates |  |
| WAP Toolkit: Import WTLS CA Certificate |  |
<!-- /commands -->

### Settings

<!-- settings -->
| Setting | Default | What it does |
|---|---|---|
| `wap.wml.preview.port` | `2703` | Port number for the WML preview server |
| `wap.wspPort` | `9200` | WSP connectionless (UDP) port for the WAP server |
| `wap.wspCoPort` | `9201` | WSP connection-oriented (UDP) port for the WAP server |
| `wap.wtlsPort` | `9202` | WSP connectionless over WTLS (UDP) port for the WAP server (WAP-261). Its certificate comes from "WAP Toolkit: Create WTLS Certificates"; without one it offers anonymous key exchange only. |
| `wap.wtlsCoPort` | `9203` | WSP connection-oriented over WTLS (UDP) port for the WAP server (WAP-261) |
| `wap.deviceProfile` | `"wap1-generic"` | The phone page memory is measured against: MEM warnings in the Problems panel, the report after Compile WML and Compile WMLScript, hovers on `<wml>` and `<card>`, the preview's Memory drawer and the WAP Browser's Page info. One of `wap1-generic`, `microwap-esp32`, `microwap-pc`, `unlimited`. |
| `wap.httpPort` | `3003` | WAP-over-HTTP port for serving text WML/WMLScript files |
| `wap.bindAddress` | `"127.0.0.1"` | Address the WAP server and WML preview server listen on. The default accepts connections from this machine only; use 0.0.0.0 to let phones, emulators and other devices on the network connect. |
| `wap.wml.preview.phoneFrame` | `true` | Show phone frame around WML preview |
| `wap.wml.preview.autoRefresh` | `true` | Auto-refresh preview on file save |
<!-- /settings -->

Every problem the toolkit reports has a code, listed in [docs/diagnostics.md](docs/diagnostics.md).

---

## Background

[WAP (Wireless Application Protocol)](https://en.wikipedia.org/wiki/Wireless_Application_Protocol) was a standard for delivering internet content to mobile phones in the late 1990s and early 2000s, before modern smartphones. WML was WAP's markup language — a card/deck model designed for the constrained screens and bandwidth of early mobile devices.

WML and WMLScript are great for low-RAM embedded devices. This is an effort to revive the WAP/WML ecosystem for modern embedded devices.

---

## Specifications

- [WML 1.3 (WAP-191)](https://www.openmobilealliance.org/tech/affiliates/wap/wap-191-wml-20000219-a.pdf)
- [WBXML 1.3 (WAP-192)](https://www.openmobilealliance.org/tech/affiliates/wap/wap-192-wbxml-20010725-a.pdf)
- [WMLScript (WAP-193)](https://www.openmobilealliance.org/tech/affiliates/wap/wap-193-wmlscript-20001025-a.pdf)
- [WSP (WAP-230)](https://www.openmobilealliance.org/tech/affiliates/wap/wap-230-wsp-20010705-a.pdf)
- [WTLS (WAP-261)](https://www.openmobilealliance.org/tech/affiliates/wap/wap-261-wtls-20010406-a.pdf)

---

## License

[Apache 2.0](LICENSE)
