# Third-Party Licenses and Data Sources

Wi-Fly itself is licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see [`LICENSE`](LICENSE).
This document lists the third-party databases and open-source components used by the application.

## Data sources

### IEEE Registration Authority OUI Database (`oui.txt`)

- **Source:** <https://standards-oui.ieee.org/oui/oui.txt>
- **License:** Public Domain
- **Usage:** lookup of the hardware vendor by the first three octets (OUI) of a BSSID.
- **Distribution:** downloaded automatically during the build or on first launch and cached as `oui.txt.gz` in the application data directory. The database is not redistributed in the source repository.

### wireless-regdb (`db.txt`)

- **Source:** <https://raw.githubusercontent.com/CaffeeLake/wireless-regdb/refs/heads/master/db.txt>
- **Upstream project:** wireless-regdb (Linux wireless regulatory database)
- **License:** ISC License
- **Usage:** per-country regulatory domains, allowed channels and transmit-power limits for the 2.4 / 5 / 6 GHz spectrum charts.
- **Distribution:** downloaded automatically during the build or on first launch and cached as `regdb.txt.gz` in the application data directory. The database is not redistributed in the source repository.

#### ISC License (wireless-regdb)

```text
Copyright (c) 2008, Luis R. Rodriguez <mcgrof@gmail.com>
Copyright (c) 2008, Johannes Berg <johannes@sipsolutions.net>
Copyright (c) 2008, Michael Green <Michael.Green@Atheros.com>

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

## Open-source libraries and frameworks

Unless a package states otherwise, the Rust crates and npm packages below are
distributed under their respective permissive licenses. Exact versions are
pinned in `src-tauri/Cargo.lock` and `package-lock.json`, and the full license
texts are shipped with each package or crate.

| Component | License |
| --- | --- |
| Tauri v2, Tauri CLI, `@tauri-apps/api`, `@tauri-apps/plugin-dialog`, `@tauri-apps/plugin-fs` | MIT OR Apache-2.0 |
| Rust standard library and Rust ecosystem crates (`serde`, `serde_json`, `flate2`, `windows`, and transitive dependencies) | MIT OR Apache-2.0 (per crate) |
| React, React DOM | MIT |
| Vite, `@vitejs/plugin-react` | MIT |
| TypeScript | Apache-2.0 |
| `lucide-react` icons | ISC |
| Manrope font (`@fontsource-variable/manrope`) | SIL Open Font License 1.1 |
| JetBrains Mono font (`@fontsource-variable/jetbrains-mono`) | SIL Open Font License 1.1 |

Tauri v2, the Rust toolchain and the React ecosystem are primarily dual-licensed
under MIT / Apache-2.0. Copies of the applicable license texts are available in
the corresponding upstream repositories and packaged dependencies.
