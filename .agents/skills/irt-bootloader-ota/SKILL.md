---
name: irt-bootloader-ota
description: >-
  Builds, validates, and flashes the Inside Ride e-Motion nRF51 bootloader
  (bootloader_v2, e.g. v1.3.1 with Web Bluetooth DFU UUID) over-the-air (OTA)
  via BLE Legacy DFU, then re-flashes the application firmware. Use when the
  user asks to upgrade or flash a roller's bootloader OTA without a J-Link/SWD
  debugger.
---

# Inside Ride Bootloader OTA Flash (BLE DFU)

Upgrades an Inside Ride e-Motion roller's nRF51422 bootloader over Bluetooth LE using Nordic Legacy DFU (SDK 7.x / S310) in Bootloader mode (`0x02`). Works from either legacy bootloaders (≤ v1.2, Nordic UUID) or v1.3+ bootloaders (Inside Ride custom UUID).

> **Important:** `bootloader_v2` uses single-bank DFU (`dfu_single_bank.c`). Flashing a bootloader stages the image in Bank 0 and **erases the application firmware** while leaving `bank_0` marked valid in bootloader settings (`0x3FC00`). **Right after the flash finishes, the board will go completely dark and appear bricked—even after a normal battery disconnect/reconnect.** It is **not** bricked: you must **hold the pushbutton down while reconnecting the battery** to force `dfu_start = true`, then re-flash the application `.zip`.
>
> Human-readable guide: [BOOTLOADER_v1-3-1_UPDATE.md](/home/delormej/dev/inside-ride/irt/firmware/BOOTLOADER_v1-3-1_UPDATE.md).
>
> **Do not use `irt dfu` for the bootloader `.bin`:** `irt dfu` hardcodes application mode (`0x04`). Always use `flash_bootloader_ota.py` (mode `0x02`) for the bootloader, then `irt dfu` or the PWA for the app `.zip`.

## Prerequisites

- Docker (only if rebuilding the bootloader binary)
- Python environment with `bleak` installed: `/home/delormej/dev/inside-ride/irt_cli/.venv/bin/python`
- Roller powered on and within BLE range

## Procedure

### 1. Build (or verify) the bootloader binary

If `IRT_BOOTLOADER_1_3_1.bin` does not exist or bootloader source changed, build it via Docker:

```bash
/home/delormej/dev/inside-ride/irt/firmware/docker-build.sh bootloader
```

Run a dry-run validation of the vector table, alignment, and flash bounds before touching the device:

```bash
/home/delormej/dev/inside-ride/irt_cli/.venv/bin/python \
  /home/delormej/dev/inside-ride/.agents/skills/irt-bootloader-ota/scripts/flash_bootloader_ota.py \
  --dry-run
```

Expected checks:
- Size is 4-byte aligned and `<= 18432` bytes (`0x3b400..0x3fc00`)
- Initial `SP == 0x20003f80`
- Reset vector within `[0x0003b400, 0x0003fc00)`

### 2. Put the roller into DFU mode

Use either method:
- **ANT+ command:** run `cd /home/delormej/dev/inside-ride/irt_pwa/cli && uv run irt dfu --reboot ...` or click **1. Reboot to DFU (ANT+)** in the PWA.
- **Button:** hold the board pushbutton for ~8 seconds (or hold it while applying power).

Confirm the roller shows a **single solid back red LED** (DFU advertising).

### 3. Flash the bootloader OTA

Run [flash_bootloader_ota.py](./scripts/flash_bootloader_ota.py):

```bash
/home/delormej/dev/inside-ride/irt_cli/.venv/bin/python \
  /home/delormej/dev/inside-ride/.agents/skills/irt-bootloader-ota/scripts/flash_bootloader_ota.py
```

Optional flags:
- `--address <MAC>` — target a specific roller if multiple are nearby
- `--bin <path>` — override the default `IRT_BOOTLOADER_1_3_1.bin`
- `--skip-cache-clear` — skip `bluetoothctl remove <MAC>` after reboot

What the script does:
1. Scans for `IRT DFU` and auto-detects legacy (`0000153x-1212-efde-1523-785feabcd123`) vs custom v1.3+ (`0000153x-6972-4d30-a1b2-496e73696465`) DFU characteristics.
2. Starts Bootloader DFU (`OP_START_DFU = 0x01`, `IMAGE_TYPE_BOOTLOADER = 0x02`, size packet `<III(0, len, 0)`).
3. Sends a **20-byte (4-byte aligned) init packet** (`bytes(16) + struct.pack("<HH", 0xFFFE, crc16(fw))`).
4. Uploads in 20-byte chunks with PRN = 10, validates (`0x04`), and activates+resets (`0x05`) for MBR copy.
5. Clears BlueZ's stale GATT cache (`bluetoothctl remove <MAC>`) and rescans to confirm `IRT DFU` advertises `00001530-6972-4d30-a1b2-496e73696465`.

### 4. Button-held power-cycle into the new bootloader & re-flash the application firmware

> **Expected "looks bricked" state:** Because Bank 0 was overwritten with the staged bootloader while `bank_0` is still marked valid in bootloader settings, the roller will go completely dark (no LEDs, no BLE advertising) after the MBR swap reboot—**and a normal battery unplug/replug without holding the button will also stay dark** because `main.c` jumps into the erased Bank 0.

1. **Disconnect the battery** (and any external power) and wait **2–3 seconds**.
2. **Press and HOLD the pushbutton down** (GPIO 22).
3. **While still holding the pushbutton down, reconnect the battery** and hold for **1–2 seconds** — this forces `dfu_start = true` and brings up the **single solid back red LED** advertising the new `1.3.1` custom UUID (`00001530-6972-4d30-a1b2-496e73696465`). Release the button.
4. Flash the application `.zip` (latest build, e.g. `IRT_V2_REV_A1_C_2_1_2.zip`):

- **Via CLI:**
  ```bash
  cd /home/delormej/dev/inside-ride/irt_pwa/cli
  uv run irt dfu /home/delormej/dev/inside-ride/irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_2.zip
  ```
- **Or via PWA:** open the PWA in Chrome/Chromium, pick `IRT_V2_REV_A1_C_2_1_2.zip`, and click **2. Connect BLE & Flash** → select **`IRT DFU`** / **`E-Motion`**.

Confirm the roller reboots into normal application mode (green power LED).

## Troubleshooting

- **Both front and back red LEDs stay solid, device won't advertise:** A previous BLE session is still connected or left DFU state stuck. Run `bluetoothctl disconnect <MAC>` (or power-cycle the roller by unplugging power/battery) until only the single back red LED is lit.
- **`INVALID_STATE (code=2)` on `OP_START_DFU` or `OP_INIT_PARAMS`:** A prior aborted DFU session left the bootloader mid-transfer. Power-cycle the roller to return to a clean DFU state, then retry.
- **Linux still shows old `1212-efde` UUID after flashing v1.3+:** Run `bluetoothctl remove <MAC>` to flush BlueZ's cached GATT table and rescan.
- **Board goes dark after Step 3; normal battery disconnect/reconnect shows no LEDs:** Expected after single-bank bootloader OTA (`bank_0` is still marked valid while Bank 0 holds the staged bootloader). Unplug battery, wait 2–3 s, **hold the pushbutton down while reconnecting the battery** until the single back red LED comes on, then re-flash the app `.zip`.
- **Still no LEDs at all even when holding the button during power-on:** Retry ensuring firm button contact before reconnecting power; if still dark, the MBR bootloader swap was interrupted — recover over SWD with a Segger J-Link using `make -C /home/delormej/dev/inside-ride/irt/firmware/bootloader_v2 install`.
