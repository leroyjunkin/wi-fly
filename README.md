# Wi-Fly

[![License: GPL-3.0](https://img.shields.io/badge/License-GPL_3.0-blue.svg)](LICENSE)
[![Tauri v2](https://img.shields.io/badge/Tauri-2-28544F)](https://tauri.app)
![Rust](https://img.shields.io/badge/rust-1.85%2B-C1272D?logo=rust&logoColor=white)
[![Platforms](https://img.shields.io/badge/Platform-Windows-blue?logo=microsoft)](#)

**Wi-Fly** is a fast, lightweight Wi-Fi scanner and spectrum analyzer built with **Rust**, **Tauri v2**, and **React**. It monitors nearby networks in real time, draws clean channel graphs across 2.4, 5, and 6 GHz, and lets you inspect raw 802.11 frames down to individual bits.

## Screenshots

![Main Window](docs/screenshot-main.png)

![IE Inspector](docs/screenshot-ie.png)

## Features

- **Live scanning & hot-plug support** — uses native Windows WLAN APIs (`wlanapi.dll`) for fast, responsive scans without UI freezes. Automatically detects when you plug in or unplug a USB Wi-Fi adapter.
- **Spectrum analyzer** — draws smooth trapezoidal channel graphs for **2.4 GHz, 5 GHz, and 6 GHz** with automatic channel limits based on your country (`wireless-regdb`).
- **Wireshark-style IE decoder** — breaks down 802.11 Information Elements (HT/VHT/HE/EHT capabilities, WPA/RSN security, supported rates, WPS, and more) into a clean, readable tree.
- **Interactive Hex / ASCII inspector** — click any field in the tree to highlight its exact bytes and bits in the raw dump, or click any byte in the dump to jump straight to the matching field.
- **Snapshot freeze** — freeze a network's details or an entire scan to inspect them calmly while live scanning keeps running in the background.
- **Auto-updating databases** — keeps the IEEE OUI vendor registry and `wireless-regdb` channel rules up to date automatically.
- **Flexible workspace & localization** — reorder, resize, sort, or hide 30+ columns, blacklist noisy networks, customize signal indicators, and add custom translations via JSON files in `locales/`.

## Building from source

### Prerequisites

- **Windows 10 (21H2) or newer**
- [Rust](https://rust-lang.org) 1.85+ (`x86_64-pc-windows-msvc` toolchain)
- [Node.js](https://nodejs.org) 20+ and `npm`
- Microsoft C++ Build Tools
- *Note: If the app does not start on Windows, please check that [WebView2](https://developer.microsoft.com/en-us/microsoft-edge/webview2) is installed.*

### Commands

```powershell
# Install dependencies
npm install

# Run in development mode
npm run tauri dev

# Build release installer & executable
npm run tauri build
```

## License

Licensed under the **GNU General Public License v3.0 (GPL-3.0)**. See [`LICENSE`](LICENSE) and [`THIRD-PARTY-LICENSES.md`](THIRD-PARTY-LICENSES.md) for details.
