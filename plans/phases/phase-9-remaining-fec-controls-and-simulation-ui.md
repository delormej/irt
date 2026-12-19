# Phase 9 — Remaining Live ANT+ FE-C Controls, Simulation UI & Negative `servo_offset`

**Status:** ✅ Complete — Audited `PASS` ([Phase 9 Audit Report](../audits/phase-9-audit.md)) *(bundles [Phase 11 — Negative `servo_offset` Support](phase-11-negative-servo-offset.md))*  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware Version:** `v2.1.5` (follows Phase 8 `v2.1.4`; PWA Sleep, Charger Toggle, `0x33` Crr, and `0x36`/`0x47` readbacks work on existing `<= v2.1.4` rollers immediately; `0x32` Wind Resistance writes, pre-command `0x32`/`0x33` readbacks, and negative `servo_offset` Page `0xF2` writes are gated on `swRevision >= 2.1.5`)  
**In Scope:**
- `pwa/` (Simulation mode UI in Bench & Ride, Device Power/Charger controls, FE-C `0x32`/`0x33`/`0x36`/`0x47` codecs & diagnostics, negative `servo_offset` sign-extended Page `0xF2` codec/UI/model/backup-restore & `<= v2.1.4` gates, validation, Vitest suite)
- `firmware/emotion/` & `firmware/emotion_test/` (targeted `ant_fec.c` fixes for Page `0x32` `WindSpeed` ANT+ spec decoding and `m_page50`/`m_page51` default initialization; bundled Phase 11 sign-extended Page `0xF2` `servo_offset` decode in `libraries/irt_settings_codec.h`, `PWM_PULSE_MIN`/`PWM_PULSE_MAX` exposure in `nrf_pwm.h`, and `resistance.c` lower-bound clamp + parked-2000 preservation + version bump to `v2.1.5`)
- `cli/` (`irt_cli` protocol encoders/decoders, `irt sim` / `irt sleep` subcommands, sign-extended `decode_irt_settings()`, and pytest suite)

**Bundled Scope:** Full specification for negative `servo_offset` support lives in [phase-11-negative-servo-offset.md](phase-11-negative-servo-offset.md) (all `<= v2.1.1` / `Post-v2.1.2` version thresholds updated to `<= v2.1.4` / `v2.1.5`, and legacy split paths `irt_pwa/` / `irt_pwa/cli/` + `irt_cli/` unified under mono-repo `pwa/` and `cli/`).

**Strictly Out of Scope:**
- `0xF2` Byte 7 `SETTING_*` bitmask UI — 7 of 8 bits (`SETTING_ACL_SLEEP_ON`..`SETTING_ANT_BIKE_SPEED_ENABLED`) are never read in firmware (`ble_ant_start()` starts all channels unconditionally), and the 8th (`SETTING_ANT_TR_PAUSE_ENABLED`) is an obsolete 2015 BLE-only TrainerRoad opcode that is **not** needed for ANT+ remote center-button resistance pause (`on_button_menu()` → `toggle_resistance_mode()` handles resistance pause unconditionally). All 8 `SETTING_*` defines and the `|=` write in `ant_fec.c:727-731` belong in Phase 7 Step 7.2 cleanup.
- Legacy `on_set_servo_positions()` (`main.c:1512-1536`, no ANT+ RX caller; Phase 7 cleanup).
- `irt_client/`, `irt/ant/ANT_IRT_GUI/`, `irt/ant/DEMO_NET/`.

---

## 9.1 Problem Summary & Firmware Audit Findings

An audit of `emotion/` ANT+ FE-C RX/TX handlers (`ant_fec.c`, `main.c`, `fec_req_queue.c`) against `irt_pwa/` identified five live capabilities exposed by the firmware that the PWA does not yet surface — plus two latent firmware bugs in `ant_fec.c` for Page `0x32`/`0x33`:

1. **Course Simulation is split and incomplete (`Page 0x33` + `Page 0x32`):** The top-level Trainer Mode selector (`App.tsx:2125`) is labeled **`Grade (%)`** and only sends Page `0x33` (`Track Resistance`) with a hardcoded `crr = 0.004`. Meanwhile, `simulation.c:11-54` computes full road-load power from **Grade**, **Crr** (`0x33`), **Wind Resistance Coeff** (`CdA·ρ`), **Wind Speed**, and **Drafting Factor** (`0x32`), all accepted by `ant_fec.c:514-540`. Promoting the top-level mode to **`Simulation`** unifies Track (`0x33`) and Wind (`0x32`) under one coherent control surface.
2. **Latent firmware bugs in `ant_fec.c` for Page `0x32` / `0x33`:**
   - **WindSpeed encoding bug (`ant_fec.c:166`):** `wind_resistance_get()` casts `m_page50.WindSpeed` directly to signed `(int8_t)` (`0 = 0 km/h`, `0xFF = -1 km/h`) instead of the ANT+ FE-C spec offset-binary encoding (`raw - 127` km/h, `0x7F = 0 km/h`, `0xFF = invalid`). Sending standard ANT+ FE-C `0 km/h` (`0x7F`) to `<= v2.1.1` firmware applies a **`+127 km/h` (79 mph) headwind**! Also `ant_fec.c:151` rejects `WindResistanceCoeff == 0` instead of allowing `0.00 kg/m` per spec.
   - **Zero-initialized `m_page50` / `m_page51` (`ant_fec.c:87-88`):** Requesting Page `0x32` (`50`) or `0x33` (`51`) via Page `0x46` before any simulation command has been received since boot transmits `DataPageNumber = 0x00` instead of `0x32`/`0x33` with `0xFF` invalid defaults.
3. **Sleep / Power Down (`0xF0 / 0x67`, subpage `27` / `0x1B`):** Live in `main.c:1476-1479` (`on_power_down(true)` — deep sleep with accelerometer wake disabled; requires pressing the physical push button on the board to wake). Constant `IrtSetParameterSubpage.SLEEP` exists in `irtProtocol.ts:78` with no encoder or UI.
4. **Battery Charger Toggle (`0xF0 / 0x67`, subpage `21` / `0x15`):** Live in `main.c:1481-1493` & `battery.c:203-219` (gated on factory flash flag `FEATURE_BATTERY_CHARGER`). Currently a **blind toggle** because charger state is not broadcast over ANT+. Constant `IrtSetParameterSubpage.CHARGER` exists in `irtProtocol.ts:77` with no encoder or UI.
5. **Standard FE-C readbacks (`0x32`, `0x33`, `0x36` FE Capabilities, `0x47` Command Status):** All 4 are supported in `fec_req_queue.c:24-40` via Page `0x46`, but the PWA never decodes or requests them.
6. **PM Background Scan Toggle (`0xF0 / 0x65`):** Live in `main.c:1382-1396`, but closes the roller's active PM connection and only prints discovered IDs to UART/RTT debug logs (`main.c:1375-1380`). Since `irt_pwa` already scans external ANT+ Power Meters natively on USB Channel 1, this belongs at most under a collapsed Bench debug section (or stays out of user-facing UI).

## 9.2 Wire Contracts

- **Device Sleep (`0xF0 / 0x67 / 0x1B`):** `[0xF0, 0x67, 0x1B, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]`
- **Battery Charger Toggle (`0xF0 / 0x67 / 0x15`):** `[0xF0, 0x67, 0x15, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]`
- **Toggle PM Background Scan (`0xF0 / 0x65`, debug-only):** `[0xF0, 0x65, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]`
- **FE-C Page `0x32` (Page 50, Wind Resistance — RX & Page `0x46` TX):**
  - `[0x32, 0xFF, 0xFF, 0xFF, 0xFF, windCoeff, windSpeed, draftingFactor]`
  - `windCoeff` (`uint8_t`): `0.01 kg/m`, `0..186` (`0.00..1.86`, default `51` = `0.51`, `0xFF` = invalid/default)
  - `windSpeed` (`uint8_t`, ANT+ FE-C spec): `round(kmh) + 127` (`0..254` = `-127..+127 km/h`, `127` = `0 km/h`, `0xFF` = invalid/default `0 km/h`) — *requires firmware fix in §9.4*
  - `draftingFactor` (`uint8_t`): `0.01` steps, `0..100` (`0.00..1.00`, default `100` = `1.00` solo, `0xFF` = invalid/default)
- **FE-C Page `0x33` (Page 51, Track Resistance — RX & Page `0x46` TX):**
  - `[0x33, 0xFF, 0xFF, 0xFF, 0xFF, gradeLSB, gradeMSB, crrRaw]`
  - `grade` (`uint16_t` LE): `round((gradePct + 200.0) / 0.01)` (`0xFFFF` = invalid/`0%`); `crrRaw` (`uint8_t`): `round(crr / 0.00005)` (`0..254` = `0.00000..0.01270`, default `80` = `0.0040`, `0xFF` = invalid/default)
- **FE-C Page `0x36` (Page 54, FE Capabilities — Page `0x46` TX):**
  - `[0x36, 0xFF, 0xFF, 0xFF, 0xFF, maxResLSB, maxResMSB, capBits]` (`0xFFFF` = invalid max resistance; `capBits`: bit 0 = Basic, bit 1 = Target Power/ERG, bit 2 = Simulation → `0x07`)
- **FE-C Page `0x47` (Page 71, Command Status — Page `0x46` TX):**
  - `[0x47, lastCmdId, sequence, status, data0, data1, data2, data3]` (`0`=Pass, `1`=Fail, `2`=Not Supported, `3`=Rejected, `4`=Pending, `0xFF`=Uninitialized)

## 9.3 Decisions to Lock Before Coding

1. **Page `0x32` `WindSpeed` compatibility with `<= v2.1.1` firmware:**
   - **Option A (Recommended — fail-closed):** Fix `wind_resistance_get()` in firmware (`> v2.1.1`) to standard ANT+ FE-C offset-127, and in the PWA gate `Wind Resistance (0x32)` writes (and auto-reads of `0x32`/`0x33`) on `swRevision >= MIN_WIND_SPEC_FW`, while keeping `Track Resistance (0x33)` (`Grade %` + `Crr`) enabled on all firmware versions.
   - **Option B (Dual encoding):** Encode raw `int8_t` for `<= v2.1.1` and offset-127 for `>= MIN_WIND_SPEC_FW`. Unlocks wind on older rollers at the cost of carrying a quirk encoder permanently.
2. **Battery Charger Readback:**
   - **Option A (PWA-only):** Add a `Toggle Charger` action in Bench → Power/Hardware with explicit copy noting it is a blind toggle (and no-ops on boards without `FEATURE_BATTERY_CHARGER`).
   - **Option B (Recommended if charger control is actively used):** Expose charger capability + live status (`FEATURE_BATTERY_CHARGER`, `battery_charge_status()`, `peripheral_plugged_in()`) in 1 byte of a vendor page (e.g., Byte 7 of Page `0xF5` or a future status byte) so the PWA only shows the control on charger-equipped units and displays live ON/OFF/Charging/Complete state.
3. **PM Background Scan (`0xF0 / 0x65`):**
   - **Option A (Recommended):** Keep out of main UI (or place inside a collapsed Bench → Advanced Debug section with a warning that it disconnects the active PM and prints discovered IDs to UART/RTT only).
   - **Option B:** Omit from PWA UI entirely (protocol helper only).

## 9.4 Firmware Bugfixes (`irt/firmware/emotion/` & `emotion_test/`)

1. **Initialize cached FE-C simulation pages (`services/ant_fec.c:87-88`):**
   - Initialize `m_page50` with `.DataPageNumber = WIND_RESISTANCE_PAGE`, `.Reserved = {0xFF, 0xFF, 0xFF, 0xFF}`, `.WindResistanceCoeff = 0xFF`, `.WindSpeed = 0xFF`, `.DraftingFactor = 0xFF`.
   - Initialize `m_page51` with `.DataPageNumber = TRACK_RESISTANCE_PAGE`, `.Reserved = {0xFF, 0xFF, 0xFF, 0xFF}`, `.GradeLSB = 0xFF`, `.GradeMSB = 0xFF`, `.CoeffRollingResistance = 0xFF`.
2. **Fix ANT+ FE-C Page `0x32` decoding (`services/ant_fec.c:146-180`):**
   - Extract pure host-testable decode helper(s) (e.g. in `libraries/irt_settings_codec.h` or a shared pure FE-C codec header):
     - `WindSpeed`: `raw == 0xFFu ? 0 : (int8_t)((int16_t)raw - 127)` (standard ANT+ FE-C `-127..+127 km/h` with `127 = 0 km/h`).
     - `WindResistanceCoeff`: accept `0..186` (`raw / 100.0f`, allowing `0.00 kg/m` per spec), treat `> 186` / `0xFF` as default `0.51f`.
     - `DraftingFactor`: keep `0..100` (`raw / 100.0f`), treat `> 100` / `0xFF` as default `1.00f`.
3. **Host unit tests (`emotion_test/services/test_ant_fec.c`):** Verify `WindSpeed` decode (`0 → -127`, `107 → -20`, `127 → 0`, `147 → +20`, `254 → +127`, `0xFF → 0`), `WindResistanceCoeff` (`0`, `51`, `186`, `187 → 0.51`, `0xFF → 0.51`), and `DraftingFactor` (`0`, `65`, `100`, `0xFF → 1.00`).

## 9.5 PWA Implementation Plan & Edge Scenarios (`irt_pwa/`)

1. **Protocol codecs (`src/ant/irtProtocol.ts`):**
   - Add `WIND_RESISTANCE: 0x32` and `FE_CAPABILITIES: 0x36` to `AntPage` (`TRACK_RESISTANCE: 0x33` and `COMMAND_STATUS: 0x47` already exist at `lines 32, 35`).
   - Rename `TrainerMode` label for `'grade'` (or migrate `'grade'` → `'simulation'` across `irtProtocol.ts`, `App.tsx`, `RideView.tsx`, and tests) and update `RESISTANCE_MODE_LABELS[3]` from `'Sim / Grade'` to `'Simulation'`.
   - Add encoders:
     - `encodeWindResistance(opts: { windCoeffKgPerM?: number; windSpeedKmh?: number; draftingFactor?: number }): Uint8Array` (ANT+ FE-C offset-127 wind speed, `0xFF` for omitted fields).
     - `encodeDeviceSleep(): Uint8Array` (`0xF0 / 0x67 / 0x1B`).
     - `encodeToggleCharger(): Uint8Array` (`0xF0 / 0x67 / 0x15`).
     - `encodeToggleBgScan(): Uint8Array` (`0xF0 / 0x65`, debug-only).
   - Add decoders:
     - `decodeWindResistance(data): FecWindResistance`
     - `decodeTrackResistance(data): FecTrackResistance`
     - `decodeFeCapabilities(data): FecCapabilities`
     - `decodeCommandStatus(data): FecCommandStatus`
   - Add `supportsStandardWindSpeed(swRevision?: string): boolean` comparing connected firmware against `MIN_WIND_SPEC_FW` (shared semver helper also reusable by Phase 11).
2. **Validation (`src/ant/settingsValidation.ts`):**
   - Add `validateCrr` (`0..0.0127`), `validateWindCoeff` (`0..1.86 kg/m`), `validateWindSpeedKmh` (`-127..127 km/h`), and `validateDraftingFactor` (`0..1.00`).
3. **ANT+ hook (`src/hooks/useAntDevice.ts`):**
   - Add state + refs (cleared on disconnect/switch): `fecWindResistance`, `fecTrackResistance`, `fecCapabilities`, `fecCommandStatus`.
   - Decode Pages `0x32`, `0x33`, `0x36`, `0x47` in RX dispatch.
   - Request `AntPage.FE_CAPABILITIES` (`0x36`) in `readAllCalibration()` (and expose on-demand `requestCommandStatus()` / `requestSimulationPages()` helpers).
   - Add actions:
     - `setWindResistance(opts)`: enforces §9.3 firmware guard on `<= v2.1.1`.
     - `setSimulation(opts)`: sends `0x32` (when supported & provided) + `0x33` (grade + Crr) with brief inter-frame pacing.
     - `putDeviceToSleep()`: sends `encodeDeviceSleep()` and treats immediate post-send link drop / ACK timeout as expected power-down rather than an error.
     - `toggleBatteryCharger()`: sends `encodeToggleCharger()`.
     - *(Optional debug)* `toggleBgScanning()`: sends `encodeToggleBgScan()`.
4. **Top-Level `Simulation` Mode UI (`src/App.tsx:2118-2258` & `src/components/RideView.tsx:370-415`):**
   - **Bench Trainer Mode (`App.tsx`):** Change the 4th segmented button from **`Grade (%)`** to **`Simulation`**. Selecting **`Simulation`** reveals a unified Simulation panel:
     - **Track (`Page 0x33`):** `Grade (%)` (`-200..200`, step `0.5`) + `Rolling Resistance Crr` (default `0.0040`, quick road-surface presets: Smooth `0.0035`, Road `0.0040`, Rough/Gravel `0.0070`).
     - **Wind (`Page 0x32`):** `Wind Coeff (CdA·ρ, kg/m)` (default `0.51`), `Wind Speed` (displayed in user's `mph` or `kph` unit with headwind `+` / tailwind `−` hint, converted to `km/h` on wire), and `Drafting Factor` (`0.00–1.00`, presets: Solo `1.00`, Pack `0.65`, Deep Draft `0.40`).
     - Action buttons (`Apply Simulation` or separate `Set Track (0x33)` / `Set Wind (0x32)`), plus live readback chips when `0x32`/`0x33` are read back.
     - On `<= v2.1.1` rollers (under §9.3 Option A), keep `Grade (%)` + `Crr` (`0x33`) active and disable Wind (`0x32`) controls with an inline firmware-upgrade note.
   - **Ride View (`RideView.tsx`):** Rename `Sim Grade (%)` → **`Simulation`**, keeping the fast `−1%` / input / `+1%` / `Set` grade controls prominent and tucking `Crr`, `Wind Speed`, `Wind Coeff`, and `Drafting` into a compact collapsible **"Road & Wind"** drawer underneath so the live ride controls stay clean.
5. **Device Power, Charger & FE-C Diagnostics UI (`src/App.tsx`):**
   - **Sleep (`0xF0 / 0x67 / 0x1B`):** Add a `Sleep` action in Bench Device Actions (with confirmation prompt warning that accelerometer wake is disabled and the physical board button is required to wake the roller).
   - **Battery Charger (`0xF0 / 0x67 / 0x15`):** Add a `Toggle Charger` action in Bench Device Actions (explicitly labeled as a blind toggle on hardware with `FEATURE_BATTERY_CHARGER`, or state-aware if §9.3 Option B is implemented).
   - **FE Capabilities (`0x36`) & Command Status (`0x47`):** Display capability badges (`Basic · ERG · Simulation`) and last command status (`Last Cmd · Status · Seq`) in Bench Diagnostics with an on-demand `Read Command Status (0x47)` button.
   - **PM BG Scan (`0xF0 / 0x65`, if kept per §9.3):** Place inside a collapsed Bench → Advanced Debug disclosure with explicit warning that it drops the roller's PM connection and logs only to UART/RTT.
6. **PWA Edge Scenarios to Handle Explicitly:**
   - **Sleep ACK race:** `sd_power_system_off()` runs immediately on RX; treat ACK timeout or channel loss immediately after `encodeDeviceSleep()` as clean sleep success and reset connected device state gracefully.
   - **`<= v2.1.1` Page `0x32`/`0x33` zero-init guard:** Never auto-request `0x32`/`0x33` on connect for `<= v2.1.1` (and silently ignore `page === 0x00` frames).
   - **Wind Speed display units:** Convert cleanly between `mph`/`kph` UI inputs and `km/h` wire bytes, clamping to `[-127, +127] km/h`.
   - **Calibration active guard:** Disable Simulation, Sleep, Charger Toggle, and BG Scan actions while spin-down calibration is active.
   - **Blind charger state:** Do not invent a local ON/OFF boolean when firmware provides no readback; show transient `"Charger toggle sent"` feedback only.
7. **PWA Vitest coverage:**
   - `src/ant/protocol.test.ts`: round-trip `encodeWindResistance` / `decodeWindResistance` (including `-127`, `0`, `+20`, `+127 km/h` and `0xFF` omitted fields), `decodeTrackResistance`, `decodeFeCapabilities`, `decodeCommandStatus`, `encodeDeviceSleep`, `encodeToggleCharger`, and `Simulation` mode mapping.
   - `src/ant/settingsValidation.test.ts`: range checks for `Crr`, `WindCoeff`, `WindSpeedKmh`, `DraftingFactor`.
   - `src/hooks/useAntDevice.test.ts`: `putDeviceToSleep` graceful disconnect/timeout handling and `setWindResistance` `<= v2.1.1` version gate.

## 9.6 Python CLI Parity (`irt_pwa/cli/` & `irt_cli/`)

- Add `PAGE_WIND_RESISTANCE = 0x32`, `PAGE_TRACK_RESISTANCE = 0x33`, `PAGE_FE_CAPABILITIES = 0x36`, `encode_wind_resistance()`, `decode_wind_resistance()`, `decode_track_resistance()`, `decode_fe_capabilities()`, `encode_device_sleep()`, and `encode_toggle_charger()` to both `irt_pwa/cli/src/irt_cli/protocol.py` and `irt_cli/src/irt_cli/protocol.py` (`decode_command_status()` already exists), with unit tests in both `test_protocol.py` files.
- Optionally add `irt sleep` and `irt sim --grade ... --crr ... --wind-speed ...` CLI subcommands.

## 9.7 Verification & Rollout Sequence

1. **Firmware:** From `irt/firmware/`, run `./docker-build.sh test` and `./docker-build.sh`; confirm zero flash/RAM regressions.
2. **PWA:** From `irt_pwa/`, run `npm test` and `npm run build`.
3. **Python CLIs:** Run `pytest` in both `irt_pwa/cli/` and `irt_cli/`.
4. **Bench verification:**
   - Before sending any sim command after boot, request `0x32` and `0x33` on upgraded firmware → confirm valid page headers (`0x32`/`0x33`) with `0xFF` invalid defaults (not `0x00`).
   - Select **Simulation** in PWA Bench & Ride → verify `Grade` + `Crr` (`0x33`) and `Wind Speed` (`0`, `+20 km/h` headwind, `-15 km/h` tailwind) / `Wind Coeff` / `Drafting` (`0x32`) produce expected servo/power changes and read back cleanly via `0x32`/`0x33`/`0x47`.
   - Verify `0x36` displays `Basic · ERG · Simulation` capabilities and `0x47` reflects the last resistance command (`PASS`).
   - Test `Sleep` → confirm roller powers down cleanly with no PWA error banner and wakes via physical board button.
   - Test `Toggle Charger` on a charger-equipped unit → confirm charger stops/resumes as expected.
   - Connect a `<= v2.1.1` roller → confirm `Grade` + `Crr` (`0x33`) work while `Wind Resistance (0x32)` is cleanly gated (preventing the `+127 km/h` headwind bug).
