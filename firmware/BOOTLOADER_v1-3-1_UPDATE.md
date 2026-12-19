# Bootloader v1.3.1 OTA Update Guide

This guide documents how to upgrade an Inside Ride e-Motion roller (**nRF51422** / `bootloader_v2`) to bootloader **v1.3.1** over Bluetooth LE without a J-Link/SWD debugger, and then restore the application firmware.

> [!IMPORTANT]
> **Expect the board to go completely dark right after the bootloader flash finishes — it is NOT bricked.**
>
> `bootloader_v2` uses single-bank DFU (`dfu_single_bank.c`). Flashing a bootloader stages the image into **Bank 0** (overwriting the application firmware) while the bootloader settings page (`0x3FC00`) still marks `bank_0` as valid.
>
> After the MBR swaps the bootloader and reboots—**and even if you disconnect and reconnect the battery normally**—the new bootloader sees `bank_0` marked valid and jumps into Bank 0, leaving the board dark with no LEDs and no BLE advertising.
>
> To enter the new `v1.3.1` bootloader, you **must hold the pushbutton down while reconnecting the battery** (see Step 4 below), then re-flash the application `.zip`.

## Why Update to Bootloader v1.3.1?

Legacy bootloaders (`<= v1.2`) advertise the standard Nordic DFU service UUID (`00001530-1212-efde-1523-785feabcd123`), which Chrome/Chromium's Web Bluetooth blocklist can restrict. Bootloader `v1.3.1` switches to the Inside Ride custom DFU service UUID (`00001530-6972-4d30-a1b2-496e73696465`) so OTA application updates work reliably from both the PWA (Web Bluetooth) and `irt dfu`.

## Prerequisites

- **Docker** (only if rebuilding `IRT_BOOTLOADER_1_3_1.bin` from source)
- **Python virtualenv with `bleak`** (`/home/delormej/dev/inside-ride/irt_cli/.venv/bin/python`)
- **Roller powered on** and within BLE range
- **Do not use `irt dfu` to flash the bootloader `.bin`:** `irt dfu` hardcodes application mode (`0x04`). Use `flash_bootloader_ota.py` (bootloader mode `0x02`) for the bootloader, then `irt dfu` or the PWA for the application `.zip`.

---

## Step 1: Build (or Verify) the Bootloader Binary

If `bootloader_v2/_build/IRT_BOOTLOADER_1_3_1.bin` does not exist or bootloader source changed, build it via Docker:

```bash
cd /home/delormej/dev/inside-ride/irt/firmware
./docker-build.sh bootloader
```

Validate the binary's alignment, size, stack pointer, and reset vector before touching the roller:

```bash
/home/delormej/dev/inside-ride/irt_cli/.venv/bin/python \
  /home/delormej/dev/inside-ride/.agents/skills/irt-bootloader-ota/scripts/flash_bootloader_ota.py \
  --dry-run
```

Expected checks:
- 4-byte aligned, size `<= 18432` bytes (`0x3B400..0x3FC00`)
- Initial `SP == 0x20003f80`
- Reset vector within `[0x0003b400, 0x0003fc00)`

---

## Step 2: Put the Roller into DFU Mode

Use either method:
- **Button (most reliable):** Disconnect the battery, **hold the board pushbutton down**, and reconnect the battery until the **single solid back red LED** lights up. (Or hold the pushbutton for ~8 seconds while powered on.)
- **ANT+ command:** Click **Reboot to DFU (ANT+)** in the PWA, or trigger via `irt dfu --reboot`.

Confirm the roller shows a **single solid back red LED** (DFU advertising).

---

## Step 3: Flash Bootloader v1.3.1 OTA

Run `flash_bootloader_ota.py`:

```bash
/home/delormej/dev/inside-ride/irt_cli/.venv/bin/python \
  /home/delormej/dev/inside-ride/.agents/skills/irt-bootloader-ota/scripts/flash_bootloader_ota.py
```

Optional flags:
- `--address <MAC>` — target a specific roller if multiple are nearby
- `--bin <path>` — override the default `IRT_BOOTLOADER_1_3_1.bin`
- `--skip-cache-clear` — skip `bluetoothctl remove <MAC>` after reboot

What the script does:
1. Scans for `IRT DFU` and auto-detects legacy (`1212-efde`) vs. custom v1.3+ (`6972-4d30-...`) DFU characteristics.
2. Starts Bootloader DFU (`OP_START_DFU = 0x01`, `IMAGE_TYPE_BOOTLOADER = 0x02`, sizes `<III(0, len, 0)`).
3. Sends a **20-byte (4-byte aligned) init packet** (`bytes(16) + <HH(0xFFFE, crc16(fw))`).
4. Uploads in 20-byte chunks (`PRN = 10`), validates (`0x04`), and activates+resets (`0x05`) for MBR copy.
5. Clears BlueZ's stale GATT cache (`bluetoothctl remove <MAC>`) and runs a post-reboot scan.

> [!NOTE]
> The post-reboot scan will typically print `WARNING: Device not seen in post-reboot scan yet` and the board's LEDs will go completely dark. This is normal—proceed directly to Step 4.

---

## Step 4: Button-Held Power-Cycle into v1.3.1 (Required!)

> [!WARNING]
> Simply unplugging and reconnecting the battery **without** holding the pushbutton will leave the board dark. You **must** hold the pushbutton while reconnecting power so `main.c` forces `dfu_start = true` instead of jumping into the erased Bank 0.

1. **Disconnect the battery** (and any external power) and wait **2–3 seconds**.
2. **Press and HOLD the board pushbutton down** (GPIO 22).
3. **While still holding the pushbutton down, reconnect the battery** and keep holding for **1–2 seconds**.
4. Confirm the **single solid back red LED** lights up, then release the pushbutton.

The roller is now running bootloader **v1.3.1** and advertising the custom Web Bluetooth DFU service UUID `00001530-6972-4d30-a1b2-496e73696465`.

---

## Step 5: Re-Flash the Application Firmware

Flash the latest application `.zip` (e.g. `IRT_V2_REV_A1_C_2_1_2.zip`) back into Bank 0:

- **Via `irt` CLI:**
  ```bash
  cd /home/delormej/dev/inside-ride/irt_pwa/cli
  uv run irt dfu /home/delormej/dev/inside-ride/irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_2.zip
  ```
- **Or via PWA (Chrome/Chromium):** open the PWA, select `IRT_V2_REV_A1_C_2_1_2.zip`, and click **Connect BLE & Flash** → choose the roller (`IRT DFU` / `E-Motion`).

Once flashing completes, the roller reboots automatically into normal application mode (**green power LED**).

---

## Troubleshooting

| Symptom | Cause | Fix |
| :--- | :--- | :--- |
| **Board goes dark after Step 3; normal battery unplug/replug shows no LEDs** | Expected after single-bank bootloader OTA (`bank_0` still marked valid in settings, but app was overwritten by staged bootloader). | Follow **Step 4**: unplug battery, wait 2–3 s, **hold pushbutton down while reconnecting battery** until the single back red LED turns on, then flash the app `.zip`. |
| **Both front and back red LEDs stay solid; won't advertise** | Previous BLE session is still connected or left DFU state stuck. | Run `bluetoothctl disconnect <MAC>` or power-cycle with button held until only the single back red LED is lit. |
| **`INVALID_STATE (code=2)` on `OP_START_DFU` or `OP_INIT_PARAMS`** | Prior aborted DFU session left bootloader mid-transfer. | Power-cycle with button held to enter a clean DFU state, then retry. |
| **Linux still shows old `1212-efde` UUID after flashing v1.3+** | BlueZ cached the old GATT table. | Run `bluetoothctl remove <MAC>` and rescan. |
| **Still no LEDs even when holding the pushbutton during battery reconnect** | Button not making contact during power-on, or MBR swap was interrupted / UICR mismatch. | Retry Step 4 ensuring firm button contact before reconnecting power. If still dark, recover over SWD with a Segger J-Link: `make -C /home/delormej/dev/inside-ride/irt/firmware/bootloader_v2 install`. |
