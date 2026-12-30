---
name: irt-release-smoke-test
description: >-
  Runs an end-to-end, non-destructive hardware release smoke test on an Inside
  Ride e-Motion roller over simultaneous ANT+ FE-C and BLE (FTMS 0x1826 + IRT
  Admin Service e8990001). Optionally flashes a DFU .zip first and tests
  buttonless Admin BLE DFU reboot (0xF0:0x64). Use after building a new
  firmware release (v2.3.0+) or before tagging/publishing a release.
---

# Inside Ride Release Smoke Test (ANT+ & BLE E2E)

Verifies an Inside Ride e-Motion firmware build on real nRF51422 hardware using `bleak` + `irt_cli` (no browser or debugger required):

1. **ANT+ baseline & coexistence** — reads `0x51` (FW version), `0xF4` (`last_err == 0x0000`), and `0xF1` while confirming ANT+ FE-C stays live throughout the BLE suite.
2. **BLE advertising & GATT table** — confirms `0x1818`, `0x1826` (Service Data `01 20 00`), `0x180A` (DIS `0x2A26` FW version), and all 6 services (`GAP`, `GATT`, `DIS`, `CPS`, `FTMS`, `e8990001-efd1-41bf-408c-e54bbbc844c4`).
3. **BLE FTMS & Spin-Down (Phase 10A / 10C)** — verifies `0x2ACC` (`80 40 00 00 0C E0 00 00`), `0x13 01` control gating (`0x05`), `0x00` Request Control (`0x01`), `0x13 03` bad param (`0x03`), `0x13 01` Start (`7 B` target window `3845..4205`) followed strictly by `0x2ADA 14 01`, live 1 Hz `0x2AD2` during calibration, busy guard (`0x04`), and `0x13 02` Abort + `0x2ADA 14 03`.
4. **BLE IRT Admin Service (Phase 10D & 19B)** — verifies auto `0xF4` + 1 Hz `0xF1` on CCCD enable, cal-active `ERR_BUSY_CAL (0x04)` guards (`0xF0:0x68:0x01`, `0x01:0x80`, `0xF0:0x61`), all `0x46` allowlisted pages (`0x37`, `0x52`, `0xF1`–`0xF5`, plus `0xF6`/`0xF7` on FW >= 2.10.0), `0xF9` FIFO start/idempotent double-start/stop + BLE disconnect auto-stop (FW >= 2.10.0), negative checks (`len=4` → `0x03`, `0x46 0x50` → `0x02`, `0x46 cmd=0x02` → `0x03`, `0xAA` → `0x02`), `0xF0:0x66` blink (`0x01`), and final `0xF4` `last_err == 0x0000`.
5. **Optional buttonless DFU test (`--test-dfu-trigger`)** — sends Admin `0xF0:0x64`, confirms `ACK_OK` arrives before disconnect, clears BlueZ cache, confirms `IRT DFU` (`0x1530`) advertises, and **re-flashes** `--flash <zip>` (or `--reflash <zip>`) so the roller is never left stuck in DFU mode.
6. **Optional WDT sleep & stay-off soak (`--test-sleep-stay-off`)** — passively waits on ANT+ FE-C (zero TX) for WDT `SYSTEMOFF` (<= 440 s), then soaks for `>= 120 s` (> 81.6 s MMA8652FC `ASLP_COUNT` window) asserting zero ANT+ packets and zero BLE advertisements (catches both `t = 0 s` immediate wake loops and `t = 81.6 s` `WAKE→SLEEP` self-wakes). Mandatory whenever touching sleep, WDT, accelerometer, TWI, or GPIOTE code.

## Prerequisites

- Python virtualenv with `bleak` and `openant`: `cli/.venv/bin/python` (via `cd cli && uv sync`)
- Roller powered on and within BLE range
- **Close/disconnect any Chrome PWA tab holding WebUSB or Web Bluetooth** (only one process can claim the ANT+ stick `0fcf:1008`/`1009`)
- Optional: ANT+ USB stick (omit with `--no-ant` for BLE-only verification)

## Usage

Run from the repo root:

```bash
# Non-destructive smoke test against an already-flashed roller (first roller found)
./cli/.venv/bin/python \
  .agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py \
  --expect-fw <X.Y.Z>

# Flash a release .zip first, run the full suite, AND verify buttonless Admin BLE DFU
./cli/.venv/bin/python \
  .agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py \
  --flash firmware/emotion/_build/IRT_V2_REV_A1_C_<X>_<Y>_<Z>.zip \
  --expect-fw <X.Y.Z> \
  --test-dfu-trigger

# Target a specific roller by ANT+ ID or BLE MAC when multiple are nearby
./cli/.venv/bin/python \
  .agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py \
  --device-id <ID> \
  --address <MAC> \
  --expect-fw <X.Y.Z>

# BLE-only mode (no ANT+ USB stick required)
./cli/.venv/bin/python \
  .agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py \
  --no-ant \
  --expect-fw <X.Y.Z>
```

### Flags

| Flag | Purpose |
| :--- | :--- |
| `--device-id <ID>` | Target ANT+ FE-C device ID (`0` = first matching roller) |
| `--address <MAC>` | Target specific BLE MAC (auto-discovers `E-Motion` / `0x1826` if omitted) |
| `--flash <zip>` | Reboot into DFU via ANT+ and flash `<zip>` before running checks |
| `--expect-fw <X.Y.Z>` | Assert ANT+ `0x51` and BLE DIS `0x2A26` both report `<X.Y.Z>` |
| `--test-dfu-trigger` | Verify Admin BLE `0xF0:0x64` flushes `ACK_OK` and enters `IRT DFU` (requires `--flash` or `--reflash` so the roller is re-flashed back cleanly) |
| `--test-sleep-stay-off` | Passively wait for WDT `SYSTEMOFF` (`<= 440 s`) and soak `>= 120 s` asserting zero ANT+/BLE wakeups (catches `t=0 s` and `t=81.6 s` self-wake loops) |
| `--reflash <zip>` | Package to flash back after `--test-dfu-trigger` (defaults to `--flash`) |
| `--skip-cache-clear` | Skip `bluetoothctl remove <MAC>` (non-Linux or when cache clearing is unwanted) |
| `--no-ant` | Skip ANT+ baseline & coexistence checks |

## Exit Codes

- `0` — All checks passed
- `1` — One or more smoke-test assertions failed
- `2` — Environment / USB / BLE discovery error (roller not found, ANT+ stick busy, missing args)

## Safety & Troubleshooting

- **Active calibration cleanup:** If any check fails after starting `0x13 01`, the script sends `0x13 02` (abort) in a `finally` block so the roller does not stay stuck in calibration.
- **No settings mutated:** The suite only reads pages (`0x46`), starts/aborts Mag-OFF spin-down, and blinks the LED (`0xF0:0x66`). It never writes `0x37`, `0xF2`, `0xF3`, `0xF0:0x67`, or sleep.
- **ANT+ stick unavailable:** Check `fuser /dev/bus/usb/*/*`; disconnect Chrome/PWA WebUSB tab before running.
- **Roller not advertising over BLE:** The BLE advertising timeout is 180 s (`APP_ADV_TIMEOUT_IN_SECONDS`). Wake the roller (press button or spin briefly) or pass `--no-ant` only after waking.
- **Linux BlueZ stale GATT/UUID cache after DFU:** The script runs `bluetoothctl remove <MAC>` automatically after flashing and after `0xF0:0x64`. Pass `--skip-cache-clear` on macOS/Windows.
