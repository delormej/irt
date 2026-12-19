# Inside Ride ANT+ Bench (WebUSB PWA + Python CLI)

**Live App:** [https://delormej.github.io/irt-pwa/](https://delormej.github.io/irt-pwa/)

Cross-platform WebUSB Progressive Web App and companion Python CLI for Inside Ride (IRT) rollers — works on **Linux (Omarchy / Arch)**, **macOS**, **Windows (WinUSB)**, and **Android (USB-C OTG)** in Chrome / Chromium / Edge / Brave.

Supports **ANT+ FE-C (`0x11`)** rollers (`v1.15.x` / `v2.0.1+`; pages `0xF0`, `0xF1`, `0xF2`, `0xF3`, `0xF4`, `0x37`, `0x30`, `0x31`, `0x33`) plus optional pairing of an external **ANT+ Bike Power (`0x0B`)** meter on Channel 1 for live comparison and calibration.

## Features
- **Live Ride Tab:** Instant & max power, selectable 3s/10s/30s rolling average power, speed (mph & km/h), cadence, elapsed time & distance, live 5-minute SVG telemetry chart, and quick ERG / Sim Grade / Basic % / Servo controls.
- **Bench & Settings Tab:** ANT+ USB stick connect & device scanner, direct servo positioning (`800`–`2000`), trainer mode switcher, LED blink, full firmware/calibration read & write (with flash persist), DFU reboot trigger, and a filterable raw TX/RX ANT+ packet inspector.
- **Companion Python CLI (`cli/`):** Scriptable ANT+ commands (`scan`, `status`, `servo`, `blink`, `resistance`, `power`) **plus** Nordic Legacy BLE DFU firmware flashing (`irt dfu <firmware.zip>`).

## Linux One-Time USB Setup (Omarchy / Arch)

Plug in your Dynastream/Garmin ANT+ USB stick (`0fcf:1008` USB2 or `0fcf:1009` USB-m) and run:

```bash
./cli/setup-udev.sh
```

This installs `/etc/udev/rules.d/99-ant-usb.rules` to:
1. Grant non-root access (`MODE="0666"`) to the ANT+ stick.
2. Unbind Linux's `usb_serial_simple` kernel driver so Chrome WebUSB can claim interface `0`.

## Local Development (Desktop)

```bash
npm install
npm run dev
```

Open **`http://localhost:5173`** in Chromium/Chrome, click **Connect ANT+ Stick** → **Scan** → **Connect**.

## Running on Android (USB-C OTG)

1. Open **[https://delormej.github.io/irt-pwa/](https://delormej.github.io/irt-pwa/)** in Chrome on Android.
2. Tap **Add to Home Screen** to install as a standalone PWA.
3. Plug in your ANT+ USB stick via a USB-C OTG adapter and tap **Connect ANT+ Stick**.

## Flashing Firmware (BLE DFU)

### Browser DFU (Bootloader v1.3+ — Recommended)
Bootloader **v1.3+** uses a custom Inside Ride DFU base UUID (`0000xxxx-6972-4d30-a1b2-496e73696465`, service `00001530-6972-4d30-a1b2-496e73696465`) instead of Nordic's legacy base UUID (`00001530-1212-efde-1523-785feabcd123`, which Chrome's Web Bluetooth GATT blocklist blocks).

With bootloader v1.3+, you can flash directly from **Section 4** of the PWA on both **Desktop Chrome/Chromium** and **Android Chrome**:
1. Pick a DFU `.zip` or raw `.bin` file.
2. Click **1. Reboot to DFU (ANT+)** (or skip if already in DFU mode).
3. Click **2. Connect BLE & Flash**, select **`IRT DFU`** in the Bluetooth picker, and wait for 100% + reboot.

**GitHub Releases Mirror (CORS-free downloads):** During GitHub Pages deployment (`.github/workflows/deploy-pages.yml`), `npm run fetch:firmware` mirrors all `delormej/irt` release `.zip` assets into `public/firmware/` with a same-origin `manifest.json` so browsers never hit GitHub's cross-origin release-asset CORS block. Re-syncs are triggered automatically via `repository_dispatch: irt-release` (when a new `delormej/irt` release is published), `workflow_dispatch`, or any push to `main`. In CI, any failed `.zip` mirror aborts deployment so broken manifests are never published.

### Legacy Bootloader (≤ v1.2) — Python CLI or nRF Connect
Units still running older bootloaders (`00001530-1212-efde-1523-785feabcd123`) are blocked by Chrome's Web Bluetooth GATT blocklist. Use either:

- **Linux CLI (`cli/`, auto-detects both v1.3+ and legacy UUIDs):**
  ```bash
  cd cli && uv sync
  uv run irt dfu --reboot /path/to/IRT_V2_REV_A1_C_1_15_4.zip
  ```
- **Android:** Put the roller in DFU mode, then flash the `.zip` with **nRF Connect for Mobile** (or **nRF Device Firmware Update**).

## Tests & Production Build

```bash
# PWA tests & build
npm test
npm run build

# Python CLI tests
cd cli && uv run pytest
```
