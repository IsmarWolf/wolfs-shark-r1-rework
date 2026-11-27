# Wolf's Shark R1 Rework

An unofficial replacement for the Attack Shark R1 mouse driver on Windows. It is faster to use, has a 3D view of the mouse, and adds features the vendor app doesn't have, such as an adjustable rapid fire stored on the mouse, multiple profiles and a macro editor.

Not affiliated with Attack Shark.

| Vendor app | R1 Control |
|---|---|
| ![Vendor app](docs/vendor-app.png) | ![R1 Control](docs/r1-control.png) |

## Download

**No install:** open the [web version](https://ismarwolf.github.io/wolfs-shark-r1-rework/) in Chrome or Edge, press *Connect mouse* and pick the R1. Settings are saved on the mouse. Tray icon and start with Windows need the desktop app.

**Desktop app:** get the installer from [Releases](../../releases): `R1 Control_x.y.z_x64-setup.exe`. Windows 10/11, x64.

Close the vendor app before using R1 Control. Both talk to the mouse, and only one should at a time.

## What it does

| Area | Features |
|---|---|
| Performance | Up to 8 DPI stages (100–18000), polling rate 125–1000 Hz, angle snap, ripple control |
| Buttons | Remap all 6 buttons to mouse, DPI, media, browser and shortcut actions, any key combo, or a macro |
| Rapid fire | Clicks repeatedly while held, at a speed you choose. Stored on the mouse, so it works without the app |
| Macros | Record keys and mouse clicks, edit delays, choose how it plays (N times / until another key / while held). Stored on the mouse |
| Profiles | As many as you like on the PC. Switch, then Apply to load one onto the mouse. Export and import as JSON |
| Device | Battery level, sleep and deep-sleep time, key response (debounce), factory reset |
| App | Optional tray icon and start with Windows |

Changes are staged. Nothing is written to the mouse until you press **Apply to mouse** (or Ctrl+S).

## Limitations

- The app can't read settings back from the mouse, so it shows what it last sent. If you change settings elsewhere, press Apply to sync them again.
- Rapid fire tops out around 32 clicks/s. The mouse stores delays in 10 ms steps and adds a little time to each click.
- Tested on the 2.4G dongle. Wired should work the same; Bluetooth isn't supported for configuration.

## How it works

The R1's USB protocol was worked out from the vendor's `Mouse.exe` (it talks to the mouse through HID feature reports). [`src-tauri/src/protocol.rs`](src-tauri/src/protocol.rs) documents each packet: DPI, polling rate, power, button remap, macros, factory reset, plus the status reports that carry battery level and DPI stage.

## Build from source

Requires Node.js and Rust.

```sh
npm install
npm run tauri dev     # run
npm run tauri build   # installer in src-tauri/target/release/bundle/
cargo test --manifest-path src-tauri/Cargo.toml   # protocol tests
```

Built with Tauri 2, TypeScript and three.js.
