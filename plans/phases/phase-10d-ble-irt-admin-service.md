# Phase 10D — BLE IRT Admin / Config Service (Settings `0xF0–0xF5`, Mag-ON `k_gap`, Direct Servo, Diagnostics & Power Controls)

**Status:** ✅ Complete (`v2.3.0` released; live smoke test passed on roller `#5680`)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Prerequisites:** Firmware `v2.2.0` (Phase 10A) & PWA Dual-Transport Mode (Phase 10B); pairs cleanly with Phase 10C  
**Target Components:** `firmware/emotion/`, `firmware/emotion_test/`, `pwa/`  
**Target Firmware Version:** Next minor release after `v2.2.0` (e.g., `v2.3.0`, coordinated with Phase 10C)

**In Scope:**
- New compact vendor-specific BLE GATT **IRT Admin Service** (128-bit UUID, **2 characteristics only**, `VLOC_STACK`, **0 bytes** added to advertising packet!)
- Reusing the **exact existing 8-byte ANT+ FE-C / IRT page wire format** (`0x01`, `0x02`, `0x37`, `0x46` Page Request `0x70`, `0x52`, `0xF0–0xF5`) with **zero duplicate codecs** on either firmware or PWA
- Full BLE parity with ANT+ WebUSB in the PWA for:
  - **Read/Write configuration:** `0xF2` (`drag`, `rr`, signed `servo_offset`, persist flag), `0xF3` (`power_meter_ant_id` incl. RAM-only `0xFFFF` override, `adjust/average`, `smoothing`, `min_speed`), `0x37` (`userWeightKg`, `bikeWeightKg`, `wheelSizeMm`), `0xF5` (`gap_offset`, `k_gap`, `version`, `v_pk0`, `drum_delta_t`) + `0xF0:0x67:0x20` write
  - **Full Calibration:** Mag-OFF (`F_rr`) **and** Mag-ON (`k_gap`) spin-down with **live warmup ticks, coast time (`ms`), temperature (`°C`), and bench `skip_warmup` override** (`0xF0:0x68`)
  - **Direct Servo Positioning (`0xF0:0x61`)** + **Extra Info (`0xF1`)** → unlocks all **7 remaining Calibration Lab suites** (`coastdown`, `full_suite`, `speed_sweep`, `sprints`, `thermal_soak`, `v2_0_2_quick_verify`, `verification_ride`) over BLE!
  - **Boot Diagnostics (`0xF4`)**, **Battery Status (`0x52`)**, **Power Controls** (Sleep `0xF0:0x67:0x1B`, Charger toggle `0xF0:0x67:0x15`), **Blink LED (`0xF0:0x66`)**, **Toggle BG Scan (`0xF0:0x65`)**, **1-click Enter DFU Mode (`0xF0:0x64`)**
  - **JSON Settings Backup & Restore** (unchanged `schemaVersion: 1` format)
- Fail-closed capability gating against `v2.2.0`/`v2.2.1` firmware that lacks the Admin Service
- *(Note: the existing `ant_fec.c:763-775` `0xF3` sentinel check bug was split out into **Phase 10.1 / `v2.2.1`** — [Issue #1](https://github.com/delormej/irt/issues/1).)*

**Strictly Out of Scope:**
- Changes to the `user_profile_t` 108-byte flash ABI or `irt_settings_codec.h` semantics
- Changes under `firmware/nrf51sdk_7.2/`
- External BLE Cycling Power Meter (`0x1818`) pairing (handled by **Phase 10E**)
- BLE advertising packet changes (already `30 B / 31 B`; Admin Service is discovered after connect via `optionalServices`)
- Bonded/encrypted pairing flows (documented as a conscious security decision in §10D.5 D-3)

---

## 10D.1 Why a Compact Page-Tunnel Service (Not Per-Field Characteristics)

The nRF51422 running S310 v2.0.1 has **severe hardware constraints**:
- **800 B free RAM** (`__StackLimit - __HeapLimit` in `v2.2.0`)
- **Fixed S310 v2.0.1 GATT attribute table** (no dynamic `attr_tab_size` knob in SDK 7.2 `ble_gatts_enable_params_t`)
- **121,856 B DFU flash ceiling** (`59,904 B` dual-bank reference ceiling; `v2.2.1` is `45,336 B`)
- **30 B / 31 B advertising payload** (no room for a 128-bit UUID)

Building separate BLE characteristics for `drag`, `rr`, `servo_offset`, `gap_offset`, `k_gap`, `power_adjust`, `user_config`, `boot_diag`, `extra_info`, `servo`, `sleep`, `charger`, `blink`, `dfu`, and `mag_cal` would consume **20–30+ GATT attributes**, **hundreds of bytes of RAM**, and **several KB of duplicated codec flash** across both firmware and PWA.

Instead, **Phase 10D uses a single 2-characteristic "IRT Admin Frame" service** that reuses the exact 8-byte ANT+ FE-C / IRT pages already implemented on both sides:

| Advantage | Impact |
| :--- | :--- |
| **GATT Attribute Table** | Only **1 primary service + 2 characteristics + 1 CCCD = 6 attributes** (minimal S310 table usage!) |
| **Vendor UUID Slots** | Only **1** `sd_ble_uuid_vs_add()` call (`BLE_NUS_ENABLED` is OFF in release builds at `Makefile:82`) |
| **Firmware Code Reuse** | Directly reuses `ant_fec.c` decoders/encoders, `irt_settings_codec.h`, `boot_diag_fill_page_f4`, `magnet_fill_page_f5`, `calibration_decode_irt_command`, `calibration_encode_page1_response`, `calibration_encode_page2` |
| **PWA Code Reuse** | Directly reuses **100%** of `irtProtocol.ts`, `settingsValidation.ts`, `settingsBackup.ts`, `bootDiagnosticsInfo.ts`, and `SpinDownCalibrationCard.tsx`! |
| **Flash / RAM Delta** | Estimated **`~1,200–2,200 B` flash** (skeleton spike measured `+556 B`) and **`~32–40 B` static RAM** (skeleton measured `-24 B`), keeping `~748–762 B` free RAM |
| **Advertising Packet** | **`0 B` added** — PWA filters on `0x1826` (`FTMS`) and includes IRT Admin Service UUID in `optionalServices` |

---

## 10D.2 GATT Service & Wire Protocol Contract

### 1. UUID Assignment
Locked UUIDv4 base (verified end-to-end on roller `5680` in the §10D.3 Step 0 spike; Nordic `ble_uuid128_t` bytes are little-endian):
- **Air UUIDs:** `e8990001/0002/0003-efd1-41bf-408c-e54bbbc844c4`
- **Nordic `ble_uuid128_t`:** `{ 0xC4, 0x44, 0xC8, 0xBB, 0x4B, 0xE5, 0x8C, 0x40, 0xBF, 0x41, 0xD1, 0xEF, 0x00, 0x00, 0x99, 0xE8 }`

| Attribute | 16-bit Offset | Properties | `max_len` / `vlen` | `vloc` | Security |
| :--- | :---: | :--- | :---: | :---: | :--- |
| **IRT Admin Service** (Primary) | `0x0001` | — | — | — | — |
| **Admin Command (RX)** | `0x0002` | `Write` (with response) | `10 B`, `vlen = 1` | `VLOC_STACK` | Open (see §10D.5 D-3) |
| **Admin Event / Response (TX)** | `0x0003` | `Notify` (+ CCCD) | `10 B`, `vlen = 1` | `VLOC_STACK` | Open |

### 2. Frame Envelopes
Keep framing dead simple and self-describing:

- **Command Write (App → Roller, Characteristic `0x0002`):**
  - **Length:** `8 B` raw IRT/FE-C page payload **OR** `9 B` with leading version/flags byte (recommended: **`8 B` raw page** for minimal overhead — page number is already byte `0`!). Let's lock **`len == 8`** exact page frame (or reject with error status notification!).
  - **Supported RX Page IDs (byte `0`):**
    | Page | Action | Existing Firmware Handler | Guard |
    | :---: | :--- | :--- | :--- |
    | `0x01` | Standard Calibration Request (`Mag-OFF`) | `HandleCalibrationRequestPage` | Allowed anytime (abort allowed) |
    | `0x37` | Write User Config (weight + wheel size) | `HandleUserConfigurationPage` | Reject if `cal_active` |
    | `0x46` (`0x70`) | Request Data Page (`0x37`, `0x52`, `0xF1`, `0xF2`, `0xF3`, `0xF4`, `0xF5`) | Dispatch immediate TX notify on `0x0003` | Allowed anytime |
    | `0xF0` | Vendor Commands:<br>• `0x61` Move Servo<br>• `0x64` Enter DFU Mode<br>• `0x65` Toggle BG Scan<br>• `0x66` Blink LED<br>• `0x67` Set Parameter (`0x15` Charger, `0x1B` Sleep, `0x20` `gap_offset`)<br>• `0x68` Calibration (`0x00` Abort, `0x01` Mag-OFF, `0x02` Mag-ON, optional `skip_warmup`) | Existing `main.c` callbacks (`on_enable_dfu_mode`, `on_toggle_bg_scanning`, `on_blink_led`, `on_set_parameter`, `on_request_calibration`, `resistance_position_set`) | Block `0x61` servo & `0x67:0x20` gap_offset while `cal_active`; allow `0x68:0x00` abort |
    | `0xF2` | Write IRT Settings (`drag`, `rr`, signed `servo_offset`, persist bit) | `HandleIRTSettingsPage` | Reject if `cal_active` |
    | `0xF3` | Write Power Adjust (`pm_id`, `adjust_s`, `avg_s`, `smoothing`, `min_speed`, persist) | `HandleIRTPowerAdjustPage` | Reject if `cal_active` |
    | `0xF0:0x60` *(optional)* | Set Weight (legacy) | Omit; use `0x37` instead | — |

- **Event / Response Notify (Roller → App, Characteristic `0x0003`):**
  - **Length:** `10 B` envelope: `[status, seq, page[0..7]]`
    - `status`:
      - `0x00` = `DATA_PAGE` (unsolicited stream or response to `0x46` Request Data Page)
      - `0x01` = `ACK_OK` (write command accepted & executed; `page[0]` echoes request page ID, `page[1]` echoes sub-command for `0xF0`)
      - `0x02` = `ERR_UNSUPPORTED` (unknown page ID or `0xF0` command)
      - `0x03` = `ERR_INVALID_PARAM` (bad length `!= 8`, invalid `0x46` requested page, or out-of-range value)
      - `0x04` = `ERR_BUSY_CALIBRATING` (command blocked while spin-down calibration is active)
    - `seq`: rolling `uint8` sequence counter (0..255) for correlating packet logs & detecting drops.
    - `page[0..7]`: exact 8-byte ANT+ FE-C / IRT TX page (`0x01` cal response, `0x02` cal progress, `0x37` user config, `0x52` battery status, `0xF1` extra info, `0xF2` settings, `0xF3` power adjust, `0xF4` boot diagnostics, `0xF5` mag cal).

### 3. Live Telemetry Stream Policy (Keep BLE Bandwidth Light)
- When Admin TX CCCD (`0x0003` notifications) is **enabled**:
  - Emit **`0xF1` (Extra Info: servo position, PCB temp, flywheel ticks, PM pass-through, resistance mode/target)** at **1 Hz** (piggybacked on `cycling_power_send()` / calibration tick) — gives live servo, temperature, and warmup flywheel ticks without needing ANT+!
  - During `calibration_is_active()`, emit **`0x02` (Cal Progress)** at **1 Hz** and **`0x01` (Cal Response)** on completion/failure (immediately upon entering `CAL_STATE_RESPONDING`, repeated once if needed or guaranteed via status).
  - Emit **`0xF4` (Boot Diagnostics)** once automatically when CCCD is enabled (or on explicit `0x46` request) so mid-session reboot detection works identically over BLE!
  - Emit **`0x52` (Battery)** on `0x46` request (and optionally every 60 s).
- **Important:** When `0x0003` CCCD is **disabled** (e.g., Zwift / TrainerRoad connected), the Admin Service sends **zero** notifications and uses **zero** airtime!

---

## 10D.3 Pre-Implementation Gate: S310 v2.0.1 Attribute Table Spike — ✅ PASS (2026-12-21)

Verified end-to-end on roller **`5680`** (`CE:77:86:CE:D0:FD`) via BLE DFU OTA (`ble_irt_admin` skeleton + non-resetting `boot_diag_record_error()` guard, then cleanly reverted and restored to `v2.2.1`):
- **All 4 S310 init calls returned `NRF_SUCCESS`** (`sd_ble_uuid_vs_add`, `sd_ble_gatts_service_add`, `cmd` `Write`, `evt` `Notify + CCCD`, `max_len=10`, `vlen=1`, `VLOC_STACK`).
- **Page `0xF4`:** `boot_count=2`, `reset_reason=0x04` (`SREQ`), **`last_err=0x0000`**, `last_line=0`.
- **BLE GATT discovery (after clearing BlueZ cache):** `e8990001-efd1-41bf-408c-e54bbbc844c4` with `e8990002` (`write`) and `e8990003` (`notify` + `0x2902` CCCD), alongside intact `GAP`, `GATT`, `DIS`, `CPS`, and `FTMS`; advdata unchanged (`0x1818`, `0x1826` + `01 20 00`, `0x180A`).
- **Measured app attrs:** Baseline had **`39` app attrs** (CPS `0x2A63` includes both `0x2901` User Description and `0x2902` CCCD, and `0x2A66` includes `0x2902`), so **`45` app attrs** total with IRT Admin — S310 v2.0.1 accepted it cleanly.
- **Measured skeleton footprint vs. `v2.2.1` (`45,336 B`, `800 B` free RAM):** `45,892 B` (**`+556 B`** flash), **`776 B` free RAM** (**`-24 B`**), `0` `__aeabi_d*` symbols.
- *(Contingency no longer required; fallbacks remain documented for reference: 1-char `Write + Notify + CCCD` = 4 attrs, or `0x2AD9` vendor opcode.)*

---

## 10D.4 Architecture & Concrete File-by-File Plan

### Firmware (`firmware/emotion/` & `firmware/emotion_test/`)
1. **Refactor shared page handlers (zero duplication!):**
   - Extract non-ANT-specific page handlers out of `services/ant_fec.c` into pure/callable helpers (e.g., `ant_fec_apply_page()`, `ant_fec_encode_page()` — or a small `services/irt_page_dispatch.h/.c`):
     - **RX:** `0x01`, `0x37`, `0xF0` (`0x61`, `0x64`, `0x65`, `0x66`, `0x67`, `0x68`), `0xF2`, `0xF3`
     - **TX:** `0x01` (cal response), `0x02` (cal progress), `0x37` (user config), `0x52` (battery), `0xF1` (extra info), `0xF2` (settings), `0xF3` (power adjust), `0xF4` (boot diag), `0xF5` (mag cal)
   - *(Prerequisite split out: the `ant_fec.c:763-775` `0xF3` sentinel check bug fix ships ahead of 10D in **Phase 10.1 / `v2.2.1`**, [Issue #1](https://github.com/delormej/irt/issues/1).)*
   - Guard against `sd_ant_broadcast_message_tx` inside the shared encoder helpers (encoders fill `uint8_t out[8]` only; ANT+ and BLE transport layers handle their own TX).
2. **`services/ble_irt_admin.h/.c` (New):**
   - Single vendor UUID registration via `sd_ble_uuid_vs_add()`.
   - `ble_irt_admin_t` struct (~24–32 B RAM: `conn_handle`, `service_handle`, `cmd_handles`, `evt_handles`, `evt_notify_enabled`, `tx_seq`, callback pointer).
   - Pure SoftDevice-free frame codec (`ble_irt_admin_decode_cmd` / `ble_irt_admin_encode_evt`) for host-side CuTest coverage.
   - Zero `APP_ERROR_CHECK` on runtime HVX TX errors (`NRF_ERROR_BUSY`, `BLE_ERROR_NO_TX_BUFFERS`, `NRF_ERROR_INVALID_STATE`, `BLE_ERROR_GATTS_SYS_ATTR_MISSING`).
   - Emit `0x2ADA` FTMS status updates when Admin commands change resistance (e.g., `0xF0:0x61` direct servo move).
3. **`ble_ant.h/.c`:**
   - Initialize `m_irt_admin` in `services_init()` **without** modifying `ble_advdata_set()` (keeps `30 B / 31 B` advertising packet untouched!).
   - Forward `ble_evt_t` in `on_ble_evt()`.
   - Trigger 1 Hz `0xF1` notify (and `0x02`/`0x01` during calibration) when `m_irt_admin.evt_notify_enabled`.
   - On `0xF0:0x64` (`on_enable_dfu_mode()`), cleanly initiate bootloader reboot (existing path handles `GPREGRET` + reset; verify BLE disconnect doesn't race).
4. **`emotion_test/`:**
   - New `test_ble_irt_admin.c` covering envelope encode/decode, invalid lengths, `cal_active` guards (`0x04`), `0x46` allowlist validation, and shared `0xF2`/`0xF3` sentinel bugfix regression tests.

### PWA (`pwa/src/`)
1. **`ble/bleIrtAdminProtocol.ts` (New, zero imports):**
   - Admin Service & Characteristic UUID constants + status codes (`0x00..0x04`) + envelope encoder/decoder (`encodeAdminCommand`, `decodeAdminEvent`).
   - Reuses `irtProtocol.ts` encoders/decoders directly without redefining any page layout.
2. **`ble/webBluetoothFtms.ts`:**
   - Add Admin Service UUID to `optionalServices` during `requestDevice()`!
   - Detect whether connected roller exposes the Admin Service (`adminSupported: boolean`, false on `v2.2.0` → clean fail-closed!).
   - Subscribe to `0x0003` notifications, send `8 B` commands via serialized write queue on `0x0002`, and match `ACK_OK` / `DATA_PAGE` / `ERR_*` responses with timeout (~2 s).
   - Provide `requestPage(pageId)`, `sendPage(frame)`, and stream callbacks for `0xF1`, `0x02`, `0x01`, `0xF4`, `0x52`.
3. **`hooks/useBleFtmsDevice.ts`:**
   - Populate the exact same state shapes as `useAntDevice.ts`:
     - `extraInfo`, `fecSettings`, `fecUserConfig`, `fecPowerAdjust`, `fecMagCal`, `bootDiagnostics`, `rebootDetectedInSession`, `batteryStatus`
     - `spinDownStage`, `spinDownMode`, `spinDownProgress`, `spinDownResponse`, `warmupTicks`, `spinDownPreviousRr`, `spinDownPreviousKGap`, `spinDownRefreshingSettings`
   - Expose matching actions: `requestFecSettings()`, `requestFecUserConfig()`, `requestFecPowerAdjust()`, `requestFecMagCal()`, `requestBootDiagnostics()`, `writeFecIrtSettings()`, `writeFecUserConfig()`, `writeFecPowerAdjust()`, `writeFecGapOffset()`, `moveServo()`, `startMagOffSpinDown()`, `startMagOnKGapSpinDown()`, `abortSpinDown()`, `blinkLed()`, `toggleBgScan()`, `sleepDevice()`, `toggleCharger()`, `enterDfuMode()`, `restoreSettingsBackup()`.
   - Log all Admin TX/RX frames into `antRecorder.ts` (`recordBleEvent`).
4. **`hooks/useTrainerDevice.ts`:**
   - Derive capabilities dynamically from `ble.adminSupported`:
     - When `adminSupported === true`: flip `canMoveServo`, `hasExtraInfo`, `canSpinDown`, `canSpinDownMagOn`, `canSkipWarmup`, `canReadWriteSettings`, `canReadBootDiag`, `canPowerControl`, `canTriggerDfuOverTransport` to **`true`**!
     - When `adminSupported === false` (e.g., `v2.2.0` roller or non-IRT FTMS trainer): keep them **`false`** (plus Phase 10C's `canSpinDown` if `0x2ACC` bit 15 is set).
5. **`App.tsx`, `RideView.tsx`, `CalibrationLabView.tsx`, `SpinDownCalibrationCard.tsx`:**
   - Replace direct `ant.*` reads for settings/backup/restore/boot-diag/power-controls/spin-down/servo with unified `trainer.*` properties from `useTrainerDevice()`!
   - All **7 servo-based Calibration Lab suites** (`coastdown`, `full_suite`, `speed_sweep`, `sprints`, `thermal_soak`, `v2_0_2_quick_verify`, `verification_ride`) automatically unlock in BLE mode when `caps.canMoveServo` is `true`!
   - Firmware Update tab can trigger 1-click **`0xF0:0x64` reboot into DFU** over BLE (disconnect FTMS/Admin → reconnect DFU bootloader → flash!).

---

## 10D.5 Locked Decisions

1. **D-1 — Fixed Vendor UUID Base:** ✅ **Locked** — `e8990001/0002/0003-efd1-41bf-408c-e54bbbc844c4` (Nordic LE `ble_uuid128_t`: `{ 0xC4, 0x44, 0xC8, 0xBB, 0x4B, 0xE5, 0x8C, 0x40, 0xBF, 0x41, 0xD1, 0xEF, 0x00, 0x00, 0x99, 0xE8 }`), verified on roller `5680`.
2. **D-2 — `0xF1` Extra Info Notification Rate:** ✅ **Locked: Option A** — **`1 Hz`** when `0x0003` CCCD is enabled (low airtime alongside `0x2AD2` + `0x2A63` + ANT+, keeps Servo/Temp/Warmup Ticks live without polling; zero traffic when CCCD is disabled).
3. **D-3 — Authorization / Security Model for Admin Writes:** ✅ **Locked: Option B** — **Purely open** (no bonding/encryption and no FTMS `has_control` check required on Admin writes). Matches the unencrypted ANT+ trust model and keeps manual debugging in nRF Connect simple. Calibration-active guards (`ERR_BUSY_CALIBRATING` = `0x04`) still apply to prevent corrupting an active spin-down.
4. **D-4 — Fix `ant_fec.c:763-775` Sentinel Bug:** ✅ **Split Out → Phase 10.1 (`v2.2.1`, [Issue #1](https://github.com/delormej/irt/issues/1))** — Prioritized ahead of 10C/10D as a standalone patch release rather than bundled into 10D.
5. **D-5 — Release Cadence (10C + 10D Together vs Separate):** ✅ **Locked: Option A** — Ship **10C + 10D together** as firmware **`v2.3.0`** (single OTA release cycle and unified firmware feature bump).

> **Why standard `0x181C` User Data Service is omitted:** Zwift, TrainerRoad, Rouvy, and MyWhoosh do not write rider weight to a trainer's BLE `0x181C` service (unlike ANT+ FE-C Page `0x37`); they keep weight in-app and send `(wind, grade, crr, cw)` via FTMS Op `0x11`. Skipping `0x181C` avoids extra S310 GATT attributes/RAM while `0x37` in the Admin Service handles rider weight, bike weight, and wheel size cleanly.
>
> **Step 0 contingency note:** If S310 v2.0.1 ever returns `NRF_ERROR_NO_MEM` for the separate 6-attribute Admin Service (and single-characteristic reduction isn't enough), fall back to tunneling a single vendor get/set opcode on `0x2AD9` Control Point (request/response indications only, zero unsolicited `0x2ADA` spam).

---

## 10D.6 Resource Budget & Key Hazards

| Resource | `v2.2.1` Baseline | Estimated Phase 10C + 10D Combined Delta | Remaining Headroom |
| :--- | :---: | :---: | :--- |
| **Flash (`.bin`)** | `45,336 B` | **`+1,600 to +2,900 B`** *(+`~80–150 B` if deferred DFU timer)* | ~`73,620 B` under `121,856 B` DFU ceiling (~`11,668 B` under dual-bank `59,904 B`) |
| **App RAM (free)** | `800 B` | **`-38 to -52 B`** (`ind_queue` +4 B, `cal_edge` +2 B, `m_irt_admin` ~24–40 B, optional DFU flag +1 B) | ~`748–762 B` free |
| **S310 GATT Attr Table** | `GAP/GATT/DIS/CPS/FTMS` (`39` app attrs) | **`+6` attributes** (`45` app attrs total + `1` VS UUID) | ✅ **Verified PASS in §10D.3 Step 0 spike** |
| **Advertising Payload** | `30 B / 31 B` | **`0 B`** | Unchanged |
| **Flash ABI (`user_profile_t`)** | `108 B` | **`0 B`** | Unchanged |

### Key Hazards & Mitigations
- **BLE DFU Reboot Race (`0xF0:0x64`):** `on_enable_dfu_mode()` in `main.c` calls `NVIC_SystemReset()` **immediately** (no existing deferred delay). For BLE Admin `0xF0:0x64`, emit `ACK_OK` first and defer reset by 1 tick of the existing 4 Hz timer (`~250 ms`, `+1 B` RAM) so the notification flushes cleanly; keep ANT+ DFU immediate. PWA also expects disconnect immediately after `0xF0:0x64` and proceeds to DFU scan.
- **Unpersisted `0xF3` Calibration Lab Override:** Ensure `writeFecPowerAdjust({ ..., persist: false })` works cleanly on `0xF3` byte 7 (`Persist = 0`) over BLE just like ANT+, and restores saved `powerMeterId` on workout complete/abort/unmount!
- **Negative `servo_offset` Version Gate:** Reuse existing `supportsNegativeServoOffset(swRevision)` (`>= 2.1.5`) using DIS `0x2A26` firmware revision.
- **Zero Regression to ANT+:** Keep `ant_fec_rx_handle()` and all existing ANT+ CuTest + Vitest suites green.

---

## 10D.7 Verification & Rollout Checklist

1. **Step 0 Spike:** Confirm S310 v2.0.1 attribute table accepts the Admin Service with `NRF_SUCCESS` and `Page 0xF4` shows zero faults.
2. **Firmware (Docker, from `firmware/`):**
   - `./docker-build.sh test` — all existing suites + `test_ble_irt_admin.c` + `0xF3` sentinel tests pass.
   - `./docker-build.sh clean && ./docker-build.sh` and `./docker-build.sh debug` (restore release).
   - Verify `0` `__aeabi_d*` symbols, free RAM `>= 740 B`, `.bin` under `59,904 B` dual-bank ceiling.
3. **PWA (from `pwa/`):**
   - `npm test && npm run build` pass.
   - Headless Chromium E2E covering: `v2.2.0` (Admin absent → fail-closed), `v2.3.0` (Admin present → read/write `0xF2`/`0xF3`/`0x37`/`0xF5`, `0xF4` boot diag, direct servo, Mag-OFF & Mag-ON spin-down, backup/restore JSON, `coastdown` Calibration Lab workout over BLE).
4. **Hardware Bench Bring-Up:**
   - Full **Mag-OFF + Mag-ON (`k_gap`)** spin-down over BLE (comparing saved `F_rr` / `k_gap` against ANT+ readback).
   - **Settings Backup -> Edit -> Restore** round-trip over BLE.
   - **1-click BLE DFU trigger (`0xF0:0x64`) -> OTA Flash -> Reboot** without pressing the hardware button!
   - **ANT+ coexistence test:** confirm simultaneous ANT+ FE-C head unit + BLE FTMS/Admin works with zero `0xF4` faults.
