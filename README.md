# Inside Ride e-Motion Smart Rollers

Consolidated mono-repo for the Inside Ride e-Motion smart roller firmware, WebUSB ANT+ / Web Bluetooth DFU Progressive Web App, Python CLI & offline physics modeling toolkit, and 3D-printable calibration hardware.

## Live PWA & Documentation

- **Live Web App:** [https://delormej.github.io/irt/](https://delormej.github.io/irt/) — WebUSB ANT+ FE-C control, spin-down calibration, workout/calibration player, BLE DFU updater, interactive Settings Reference, and Model Explorer (usable in any browser with no hardware attached).
- **User Guides & Reference (`docs/`):**
  - [Bootloader v1.3.1 OTA Update Guide](docs/bootloader-ota-update.md) — Upgrade an nRF51 roller to bootloader v1.3.1 (Web Bluetooth DFU UUID) over BLE without a J-Link.
  - [3D-Printable Magnet Calibration Jig](docs/mag-calibration-cad/README.md) — Parametric OpenSCAD jig (`magnet_cal_jig.scad`) for Power HD 1201MG servo alignment.
  - [Hardware Reference & Diagrams](docs/hardware-reference.md) — Flywheel dimensions, belt ratios, drum thermal ODE, servo specs, and Big vs. Small magnet carrier reference.
  - [Zwift Pairing Guide & Gotchas](docs/zwift-pairing-guide.md) — Why Power Source must be paired first, how to pair a separate power meter with e-Motion resistance control, and BLE/ANT+ troubleshooting.
- **Component Guides:**
  - [Firmware Build, Flash ABI & `v_pk0` Architecture](firmware/README.md#magnet-calibration--v_pk0-architecture) · [Firmware Changelog](firmware/CHANGELOG.txt)
  - [PWA Guide](pwa/README.md) · [Python CLI & Model Analysis](cli/README.md)
  - [Engineering Master Plan & Research](plans/master_plan.md)

> **Windows ANT+ USB stick note (PWA vs. Zwift):** The same Dynastream/Garmin ANT+ stick (`0fcf:1008` USB2 or `0fcf:1009` USB-m) works with both the PWA and Zwift, but Windows binds only one driver per stick:
> - **WinUSB (`libwdi` / Zadig):** Required for Chrome/Edge WebUSB in the **PWA**. Zwift will not see the ANT+ stick at all while this driver is installed.
> - **Dynastream / `libusb-win32`:** Required for **Zwift** (and Garmin Express). With this driver installed, Chrome's WebUSB picker still lists the stick, but opening it fails with `Access denied`.
>
> To switch between them on Windows, use **Device Manager → Update driver → Browse my computer → Let me pick from a list** (or uninstall the `libwdi` driver and let Windows Update / Garmin Express reinstall the standard ANT driver). If you use both regularly, connect the PWA over **BLE** or use a second ANT+ stick.

## Button Press Guide

### Enclosure Pushbutton (`PIN_PBSW`)

Defined in [`irt_button.c`](firmware/emotion/libraries/irt_button.c) (`2 s`, `4 s`, and `8 s` thresholds), [`main.c`](firmware/emotion/main.c), and [`bootloader/main.c`](firmware/bootloader/main.c). Also available in the PWA under **LED & Button Guide**.

| Action | Hold / Press | Triggers | Behavior |
| :--- | :--- | :--- | :--- |
| **Wake from sleep** | Quick tap | While asleep | Wakes from System OFF sleep. Tap and release quickly — waking resets through the bootloader, which checks pin `22` immediately with no hold timer. |
| **Power down (sleep)** | `< 2 s` | On release | Stops timers, powers down peripherals, disables accelerometer wake, turns off LEDs, and enters System OFF sleep (`press_delay_short`). |
| **Pair / save ANT+ power meter** | `2–8 s` | On release | If unpaired, starts an open ANT+ power meter search. If paired, saves its ANT+ ID to flash and flashes front LED green/red (`press_delay_2_sec` / `press_delay_4_sec` do the same thing). |
| **Enter DFU bootloader mode** | `≥ 8 s` | While held | While already awake, triggers automatically at 8 s (no need to release) and reboots into BLE DFU mode; back LED turns solid red (`press_delay_8_sec`). |
| **Force DFU at power-on / wake** | Hold at boot / wake | At power-on | Holding the button while connecting power — or keeping it held while waking from sleep (~1–2 s) — enters BLE DFU mode immediately (no hold timer or debounce in bootloader). |

> **Tip (wake vs. DFU):** Because `PIN_PBSW` (pin `22`) is also `BOOTLOADER_BUTTON`, waking from System OFF sleep resets straight into the bootloader, which immediately samples pin `22`. If you're still holding the button when it checks, the roller enters DFU mode after ~1–2 s instead of booting the app. Use a quick tap and release to wake normally; the 8 s hold only applies when the roller is already awake.

### ANT+ Remote (`ANT_CTRL_BUTTON_*`)

Ignored while spin-down calibration is active. Outside of Pause, pressing any remote button updates the active resistance mode/target — any subsequent ANT+ or BLE command takes over normally.

| Button / Press | Active (Not Paused) | Paused |
| :--- | :--- | :--- |
| **Middle** (short) | **Global Pause** — parks servo to `2000` and ignores incoming ANT+, BLE, and arrow commands (saves current mode/target). | **Resume** *(2nd press)* — unlocks commands, restores the saved mode/target, and emits FTMS `Started or Resumed`. |
| **Middle** (long) | Switch to **Basic resistance (`%`)** mode at the current resistance *(spin-down calibration is in the PWA/CLI)*. | Ignored. |
| **Up / Down** (short) | **Basic `%`** (`±5%`), **Standard** (`±1` level), **ERG** (`±1%` target), **SIM** (`±0.5%` grade). | Ignored. |
| **Up / Down** (long) | **Basic `%`** (`±20%`), **Standard** (max / `0`), **ERG** (`±10%` target), **SIM** (`±2.0%` grade). | Ignored. |

## Repository Layout

| Path | Description |
| :--- | :--- |
| `firmware/emotion/` | nRF51422 application firmware (`S310 v2.0.1`, SDK 7.2) — Eddy-Current v2 33-pt LUT, rotational inertia (`11.2 kg`), virtual drum thermal ODE, ANT+ FE-C control, spin-down calibration, and `.NoInit` boot diagnostics. |
| `firmware/emotion_test/` | Host-side CuTest C unit test suite (`test.exe`, `test_power_speed.exe`, `test_ant_bp.exe`, `test_calibration.exe`). |
| `firmware/bootloader/` | BLE Legacy DFU bootloader (`v1.3.1`, custom Web Bluetooth compatible DFU UUID). |
| `firmware/nrf51sdk_7.2/` | Vendored Nordic nRF51 SDK 7.2 and SoftDevice `s310_nrf51422_2.0.1_softdevice.hex`. |
| `firmware/deploy/` | DFU `.zip` packaging script (`deploy.py`) invoked by `firmware/emotion/Makefile`. |
| `pwa/` | React 19 + Vite + TypeScript WebUSB ANT+ & Web Bluetooth DFU PWA. |
| `cli/` | Python `irt-cli` package for ANT+ FE-C control, BLE DFU flashing, and offline physics modeling (`irt analyze`, `irt coastdown`, `irt dashboard` via optional `[analysis]` / `[plots]` extras, with bundled `fitted_params.json`). |
| `docs/` | User-facing guides and hardware reference (`bootloader-ota-update.md`, `mag-calibration-cad/`). |
| `plans/` | Engineering master plan, phase specs, research reports & `model-v2` plots/validation outputs, audits, and archives (`plans/master_plan.md`). |
| `data/` | Local-only ride/calibration datasets, 2014 research corpus, and hardware photos (gitignored; see [`data/README.md`](data/README.md)). |

## Quick Start

### Firmware (Docker — reproducible `arm-none-eabi-gcc` 6.3.1)

```bash
./firmware/docker-build.sh test        # Run all host-side CuTest suites
./firmware/docker-build.sh             # Build release firmware + DFU .zip package
./firmware/docker-build.sh debug       # Build UART debug firmware
./firmware/docker-build.sh size        # Report flash/RAM footprint
./firmware/docker-build.sh bootloader  # Build BLE DFU bootloader v1.3.1
```

### PWA

```bash
cd pwa
npm ci
npm test
npm run dev       # Local dev server
npm run build     # Production build -> pwa/dist/
```

### Python CLI & Offline Model Analysis

```bash
cd cli
uv sync                          # Base ANT+ FE-C & BLE DFU CLI
uv run irt --help
uv run pytest tests/test_protocol.py

uv sync --extra analysis         # Adds numpy + scipy for offline modeling
uv run irt analyze --no-plots
uv run irt coastdown ../data/bench_2026/irt-cal-coastdown-2026-12-14_07-22-26.csv
uv run irt dashboard
```

### 3D-Printable Magnet Calibration Jig

```bash
openscad -o docs/mag-calibration-cad/magnet_cal_jig_both.stl \
  -D 'part="both"' docs/mag-calibration-cad/magnet_cal_jig.scad
```
