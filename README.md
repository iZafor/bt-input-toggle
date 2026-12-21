# Bluetooth Control Input Toggle (`bt-input-toggle@izafor.github.io`)

A GNOME Shell extension (GNOME 46–50, verified on GNOME Shell 50 / Wayland) that toggles control inputs from connected Bluetooth devices right from Quick Settings or via a keyboard shortcut.

## Features

- **Quick Settings Toggle & Submenu**:
  - One-click **BT Controls** toggle in GNOME Quick Settings to block/allow control inputs from all connected Bluetooth devices.
  - Expandable submenu listing each connected Bluetooth device with an individual toggle switch (e.g., block accidental touch controls on Bluetooth earbuds while keeping a Bluetooth keyboard or remote enabled).
- **Top Bar Indicator**:
  - Configurable status indicator (`When blocking is active`, `Always`, or `Never`) so you can tell at a glance when Bluetooth controls are muted.
- **Global Keyboard Shortcut**:
  - Default `<Super><Alt>b` (customizable or clearable in Preferences) with optional OSD notification.
- **Zero-Privilege Control Key Interception (Default)**:
  - Intercepts GNOME Shell's grabbed accelerator dispatch (`Main.shellDBusService._emitAcceleratorSignal`) and Shell stage events (`captured-event`), blocking media/AVRCP/volume keys (`Play/Pause`, `Next`, `Previous`, `Stop`, `Volume Up/Down`, `Mute`, `Mic Mute`, etc.) originating from blocked Bluetooth devices without affecting built-in or USB keyboards and without requiring root privileges.
- **Optional Kernel-Level Full Input Inhibit**:
  - For users who also want to block **all** raw HID inputs (Bluetooth mice, keyboards, presenters, and ungrabbed keys sent directly to Wayland apps), an optional mode in Preferences toggles Linux's `/sys/class/input/input*/inhibited` interface (requires running `scripts/install-udev-rule.sh` once).
  - Automatically uninhibits all devices when the extension is disabled.

## Project Structure

```text
bt-input-toggle/
├── LICENSE
├── Makefile
├── README.md
├── scripts/
│   ├── 99-bt-input-toggle.rules
│   └── install-udev-rule.sh
├── src/
│   ├── metadata.json
│   ├── extension.js
│   ├── prefs.js
│   ├── stylesheet.css
│   ├── lib/
│   │   ├── bluetoothManager.js
│   │   ├── deviceMatcher.js
│   │   ├── inputBlocker.js
│   │   └── quickSettings.js
│   └── schemas/
│       └── org.gnome.shell.extensions.bt-input-toggle.gschema.xml
└── tests/
    ├── check_publish_ready.js
    └── test_device_matcher.js
```

## Build, Test & Publish

```bash
# Package an extensions.gnome.org (EGO) compliant bundle via gnome-extensions pack
make pack

# Run unit tests, ESM syntax checks, and EGO review-guideline checks
make test

# Install locally
make install

# Enable the extension (on Wayland, log out & back in first if freshly installed)
gnome-extensions enable bt-input-toggle@izafor.github.io
```

Upload `dist/bt-input-toggle@izafor.github.io.shell-extension.zip` directly to <https://extensions.gnome.org/upload/>.

## Optional: Enable Kernel-Level Full HID Input Inhibit

By default, the extension works immediately with zero elevated permissions to block Bluetooth media/AVRCP/volume/system control keys.

If you also want to block all raw HID events (such as Bluetooth mice, keyboards, or presentation clickers) from reaching Wayland applications:

```bash
chmod +x scripts/install-udev-rule.sh
./scripts/install-udev-rule.sh
```

Then open the extension's **Preferences** and turn on **Kernel-Level Full Input Inhibit**.

To remove the udev rule later:

```bash
./scripts/install-udev-rule.sh --uninstall
```

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
