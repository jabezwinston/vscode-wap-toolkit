# WAP Toolkit for VSCode

- Modern replacement for the Nokia Mobile Internet Toolkit (NMIT)
- Develop websites for retro mobile devices & embedded devices using WML and WMLScript

## Features

**Editing (WML 1.3 & WMLScript)**
- Syntax highlighting, syntax checking, and code completion
- Code formatting
- Snippets for common WML/WMLScript patterns

**Preview & debugging**
- Live preview in a side panel or an external browser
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
- Listens on `127.0.0.1` by default; set `wap.bindAddress` to `0.0.0.0` to serve devices on your network.
- Click **Start WAP Server** in the status bar to launch the server.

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

### Settings

<!-- settings -->
| Setting | Default | What it does |
|---|---|---|
| `wap.wml.preview.port` | `2703` | Port number for the WML preview server |
| `wap.wspPort` | `9200` | WSP connectionless (UDP) port for the WAP server |
| `wap.wspCoPort` | `9201` | WSP connection-oriented (UDP) port for the WAP server |
| `wap.wtlsPort` | `9202` | WSP connectionless over WTLS (UDP) port for the WAP server (WAP-261). Its certificate comes from "WAP Toolkit: Create WTLS Certificates"; without one it offers anonymous key exchange only. |
| `wap.wtlsCoPort` | `9203` | WSP connection-oriented over WTLS (UDP) port for the WAP server (WAP-261) |
| `wap.httpPort` | `3003` | WAP-over-HTTP port for serving text WML/WMLScript files |
| `wap.bindAddress` | `"127.0.0.1"` | Address the WAP server and WML preview server listen on. The default accepts connections from this machine only; use 0.0.0.0 to let phones, emulators and other devices on the network connect. |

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
