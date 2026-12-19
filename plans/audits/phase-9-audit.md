# Phase 9 Implementation — Independent Cross-Stack QA Audit Report

**Scope:** Live ANT+ FE-C Controls, Simulation UI & Negative `servo_offset` (Firmware `v2.1.5`, bundling Phase 9 + Phase 11) across `firmware/`, `pwa/`, and `cli/`  
**Audited Against:**
- `phase-9-execution-plan.md` (locked decisions, wire contracts, golden vectors `GV-1..GV-13`, RTM `FW-01..05`, `PWA-01..06`, `CLI-01..02`, `EDGE-01..05`)
- `plans/phases/phase-9-remaining-fec-controls-and-simulation-ui.md`
- `plans/phases/phase-11-negative-servo-offset.md`
- `AGENTS.md` and `firmware/AGENTS.md`

**Audit Date:** 2026-12-19  
**Verdict:** **PASS** (0 Blocker, 0 Major, 2 Minor non-blocking observations)

---

## 1. Independent Canonical Verification Results

All canonical build, test, and smoke commands were executed independently against the working tree (including clean host-test, debug-firmware, and release-firmware Docker builds, leaving the clean release build in place):

| Workstream | Command | Result | Key Metrics |
| :--- | :--- | :---: | :--- |
| **Firmware (Host Tests)** | Clean `make clean && make` in `emotion_test/` + `./docker-build.sh test` | **PASS** | **119/119** CuTest assertions (`test.exe`: 69, `test_power_speed.exe`: 8, `test_ant_bp.exe`: 12, `test_calibration.exe`: 18, `test_ant_fec.exe`: 10, `test_ctf_offset.exe`: 1, `overflow`: 1); 0 warnings in modified files |
| **Firmware (Debug)** | `./docker-build.sh clean && ./docker-build.sh debug` | **PASS** | Clean compile with `ENABLE_DEBUG_LOG`, `ENABLE_DEBUG_ASSERT`, `SIMPLE_UART`; 0 warnings in modified C/H files |
| **Firmware (Release)** | `./docker-build.sh clean && ./docker-build.sh` | **PASS** | `IRT_V2_REV_A1_C_2_1_5.bin`: **42,196 B** (`+236 B` vs v2.1.4; **79,660 B** free under `121,856 B` DFU ceiling); `.zip`: **42,699 B** (`+236 B`) |
| **Firmware (Map / ABI)** | Inspect `emotion/_build/IRT_V2_REV_A1_C_2_1_5.Map` & `arm-none-eabi-size` | **PASS** | `arm-none-eabi-size`: `text=41,868`, `data=328`, `bss=3,364` (`dec=45,560`); **`__aeabi_d*`: 0 matches**; Free RAM `__StackLimit (0x20003780) - __HeapLimit (0x20003458)` = **808 B** (`0 B` net delta vs v2.1.4; `data + bss = 3,692 B` unchanged) |
| **PWA** | `cd pwa && npm test && npm run build` | **PASS** | **16/16** Vitest files, **210/210** tests passing; `tsc -b && vite build` succeeded cleanly (PWA SW generated); `grep -n '^import ' src/ant/irtProtocol.ts` = **0 lines** |
| **CLI (Tests)** | `cd cli && uv run pytest -v` | **PASS** | **47/47** pytest tests passing (`16.90s`) |
| **CLI (Live Smoke)** | `uv run irt --help`, `sim --help`, `sleep --help`, `charger --help`, `sim --wind-speed 200`, `sim` | **PASS** | Help flags match spec; `irt sim --wind-speed 200` and `irt sim` both exit immediately with code **2** before touching USB |

### `firmware/CHANGELOG.txt` (`Version 2.1.5`) Byte-for-Byte Verification
Every metric published in `firmware/CHANGELOG.txt` (lines 9–68) was independently verified against live build outputs:
- `.bin`: `42,196 B` (`41,960 + 236`) — **EXACT MATCH**
- `.zip`: `42,699 B` (`42,463 + 236`) — **EXACT MATCH**
- `arm-none-eabi-size`: `text 41,868 B, data 328 B, bss 3,364 B` — **EXACT MATCH**
- Flash headroom: `121,856 - 42,196 = 79,660 B` — **EXACT MATCH**
- `__aeabi_d*` symbols: `0` — **EXACT MATCH**
- Free RAM (`__StackLimit - __HeapLimit`): `808 B` (`0 B` delta vs 2.1.4) — **EXACT MATCH**
- Host unit tests: `119/119` (`69 + 8 + 12 + 18 + 10 + 1 + 1`) — **EXACT MATCH**

---

## 2. Requirements Traceability Matrix (RTM) Verification

| Req ID | Status | Implementation Evidence (`file:lines`) | Test / Verification Evidence |
| :--- | :---: | :--- | :--- |
| **FW-01** | **PASS** | `firmware/emotion/libraries/nrf_pwm.h:12-13` (`PWM_PULSE_MIN 699u`, `PWM_PULSE_MAX 2107u`), duplicates removed from `nrf_pwm.c` | Clean Release + Debug Docker builds; `test_resistance.c:89-93` stub enforces `[PWM_PULSE_MIN, PWM_PULSE_MAX]` |
| **FW-02** | **PASS** | `firmware/emotion/libraries/irt_settings_codec.h:1-103` (`irt_settings_decode_servo_offset` `[-500, 500]` excl. `-1` & always writes `*p_persist` first, `irt_fec_decode_wind_resistance` offset-127 + `0..186` + `0..100`, `irt_fec_decode_track_grade` `0xFFFF`/`>40000 -> 0.0f`, single-precision `f` only) | `emotion_test/ant_fec/test_ant_fec.c::test_irt_settings_decode_servo_offset`, `test_fec_decode_wind_and_track`; 0 `__aeabi_d*` in `.Map` |
| **FW-03** | **PASS** | `firmware/emotion/services/ant_fec.c:24,87-120,174-194,297-309,704-760,938-941` (`m_page50`/`m_page51`/`m_last_command` static + `ant_fec_tx_init()` defaults, `FEC_Page54.Reserved = {0xFF,...}`, `wind_resistance_get` reads `p_page`, `track_grade_get`, `HandleIRTSettingsPage` preserves `persist` on omit sentinel) | `emotion_test/ant_fec/test_ant_fec.c::test_page_46_uninitialized_sim_and_capabilities`, `test_page_32_wind_resistance_rx_and_tx`, `test_page_33_track_resistance_rx_and_tx`, `test_page_f2_negative_servo_offset_rx_and_tx` |
| **FW-04** | **PASS** | `firmware/emotion/libraries/resistance.c:146-172,184-269` (`clamp_user_servo_pos`, `int32_t` math, Option A fixed park `2000`, `[PWM_PULSE_MIN, PWM_PULSE_MAX]` clamp with logical `servo_pos` back-calculation preventing oscillation / `m_servo_ramping` reset, `[0, 2000]` readback clamp) | `emotion_test/libraries/test_resistance.c::test_negative_servo_offset_normal_and_park`, `test_negative_servo_offset_pwm_clamp_no_oscillation`, `test_negative_servo_offset_erg_smoothing_bypass`, `test_extreme_negative_servo_offset_no_underflow`, `test_resistance_servo_position_clamping` |
| **FW-05** | **PASS** | `firmware/emotion/Makefile:95` (`SW_REVISION_BLD := 5`), `firmware/CHANGELOG.txt:9-68`; zero ABI change (`sizeof(user_profile_t) == 108`, `user_profile.c` untouched) | Clean test/debug/release Docker runs; `.Map` verified byte-for-byte against `CHANGELOG.txt` |
| **PWA-01** | **PASS** | `pwa/src/ant/irtProtocol.ts:31,33,85-86,92-123,125-151,210-237,330-335,380-476,902-1002,1051-1091` (zero imports; `0x32`/`0x36`, `PWM_PULSE_MIN/MAX`, `MIN_*_FW = '2.1.5'`, semver helpers, `TrainerMode` `'simulation'`, `readS15LE`, `0x32`/`0x33`/`0x36`/`0x47`/`0xF0` codecs, `-1`/bounds `RangeError`) | `pwa/src/ant/protocol.test.ts` (`GV-1..GV-13`, semver matrix, backup round-trip); `grep '^import '` = 0 lines |
| **PWA-02** | **PASS** | `pwa/src/ant/settingsValidation.ts:57-73,215-262` (`SERVO_OFFSET_MIN_FEC = -200`, `-1` reserved rejection, `validateCrr`, `validateWindCoeff`, `validateWindSpeedKmh`, `validateWindSpeed`, `validateDraftingFactor`) | `pwa/src/ant/settingsValidation.test.ts` (all 6 test blocks passing) |
| **PWA-03** | **PASS** | `pwa/src/hooks/useAntDevice.ts:157-295,627-630,665-668,726-740,1010-1013,1217-1244,1327-1334,1618-1633,1752-1904,2083-2123,2224-2246,2402-2407` (version gates, `planSettingsBackupRestore` pre-flight against target `swRevision`, RX dispatch + `0x00` guard, `0x36` & gated `0x32`/`0x33` in `readAllCalibration`, all new actions & clean sleep handling) | `pwa/src/hooks/useAntDevice.test.ts` (29 tests passing) |
| **PWA-04** | **PASS** | `pwa/src/App.tsx:314-318,494,578-607,710-726,2113-2148,2365-2643`, `pwa/src/components/RideView.tsx:167-194,475-575` (unified Simulation mode in Bench & Ride with collapsible Road & Wind drawer, mph/kph wind conversion, `<= 2.1.4` Wind disable + note, `isSpinDownActive` disable) | `npm run build` (`tsc -b && vite build`); zero stale `'grade'` `TrainerMode` refs (only unrelated `calibrationSession.ts` `TrainerCommandMode`) |
| **PWA-05** | **PASS** | `pwa/src/App.tsx:786-800,836-839,1445-1474,2647-2653,3655-3689`, `pwa/src/components/BootDiagnosticsCard.tsx:182-247`, `pwa/src/ant/antRecorder.ts:219-247` (Sleep confirm + blind Toggle Charger + transient status, FE Capabilities & Command Status + `Read Status (0x47)`, collapsed Advanced Debug PM BG Scan, recorder & log filter) | `pwa/src/ant/antRecorder.test.ts` (14 tests), `npm run build` |
| **PWA-06** | **PASS** | `pwa/src/App.tsx:565-570,730-759,2813-2885`, `pwa/src/model/magnetServoModel.ts:18-19,220-237`, `pwa/src/components/ServoModelExplorerView.tsx:1691-1725,2328-2340`, `pwa/src/components/SettingsReferenceCard.tsx:45-48` (signed `-200..500` input + slider skipping `-1`, FW gate, `< -101` clip warning, roller-switch reset, model Option A park + `699 µs` clamp, explorer load clamp/warning, reference copy) | `pwa/src/model/magnetServoModel.test.ts` (10 tests), `npm run build` |
| **CLI-01** | **PASS** | `cli/src/irt_cli/protocol.py:29,51-52,98-129,211-278,325-360,411-482` (`PAGE_FE_CAPABILITIES`, `IRT_SUBPAGE_CHARGER/SLEEP`, signed 15-bit `decode_irt_settings`, dataclasses & encoders/decoders for `0x32`, `0x33`, `0x36`, sleep, charger, BG scan) | `cli/tests/test_protocol.py` (`GV-1..GV-13` + bool/NaN/inf/bounds checks) |
| **CLI-02** | **PASS** | `cli/src/irt_cli/cli.py:224-316,458-480,558-563` (`irt sleep`, `irt charger`, `irt sim` with pre-USB validation returning exit code `2`, `0.15 s` pacing, and `AntStickError` re-raise ahead of `RuntimeError` sleep catch) | `cli/tests/test_protocol.py::test_cli_sleep_charger_sim_parsers`, `test_cli_sim_pre_usb_validation_exit_code_2`, `test_cli_sleep_charger_and_sim_flows` + live smoke checks |
| **EDGE-01** | **PASS** | `App.tsx:739-749,2502-2510,2566-2633`, `useAntDevice.ts:157-295,2115-2118,2232,2402-2407` (fail-closed `<= 2.1.4` & missing `0x51` gates across Bench UI, `writeFecSettings`, `restoreSettingsBackup` pre-step-1 against target FW, `setWindResistance`, and `readAllCalibration`; `drag`/`rr`-only writes remain allowed) | `pwa/src/hooks/useAntDevice.test.ts`, `pwa/src/ant/protocol.test.ts` |
| **EDGE-02** | **PASS** | `useAntDevice.ts:238-243,1824-1859`, `cli.py:239-247` (post-send ACK timeout / channel loss / `RuntimeError` treated as clean sleep without error banner; `AntStickError` still surfaces exit code `2`) | `pwa/src/hooks/useAntDevice.test.ts`, `cli/tests/test_protocol.py` |
| **EDGE-03** | **PASS** | `settingsValidation.ts:60-73` (`validateServoOffset('32618')` fails), `ServoModelExplorerView.tsx:1691-1725` (clamps out-of-range loaded `servoOffset` to `[-200, 450]` with warning banner) | `pwa/src/ant/settingsValidation.test.ts:56`, code inspection |
| **EDGE-04** | **PASS** | `App.tsx:710-713,1456,1469,2125,2566-2633,2652,3682`, `RideView.tsx:167` (Simulation, Sleep, Toggle Charger, Read Status, and PM BG Scan disabled whenever spin-down calibration is active) | Code inspection + `npm run build` |
| **EDGE-05** | **PASS** | `pwa/src/ant/irtProtocol.ts` has strictly zero `import` statements | `grep -n '^import ' pwa/src/ant/irtProtocol.ts` → 0 lines |

---

## 3. Cross-Stack Wire Parity, Embedded Safety & Anti-Shortcut Checks

- **Golden Vectors (`GV-1..GV-13`):** Independently verified byte-for-byte identical encoding/decoding across `irt_settings_codec.h` + `ant_fec.c`, `irtProtocol.ts`, and `protocol.py`:
  - `0x32` offset-127 wind speed (`0x00 -> -127`, `0x6B -> -20`, `0x7F -> 0`, `0x93 -> +20`, `0xFE -> +127`, `0xFF -> default`), `windCoeff` (`0x00 -> 0.00`, `0x33 -> 0.51`, `0xBA -> 1.86`, `> 186 -> default`), `drafting` (`0x00 -> 0.00`, `0x41 -> 0.65`, `0x64 -> 1.00`, `> 100 -> default`).
  - `0x33` grade (`0x4F4C -> +3.00%`, `0x4BFA -> -5.50%`, `0xFFFF`/`> 40000 -> default`), `crr` (`0x50 -> 0.00400`, `0x8C -> 0.00700`, `0xFF -> default`).
  - `0x36` FE Capabilities ignores reserved bytes `1..4` in PWA & CLI so both `<= v2.1.4` (`0x00`) and `v2.1.5` (`0xFF`) decode identically; `v2.1.5` transmits `0xFF` reserved bytes.
  - `0x47` Command Status initializes to `47 FF FF FF FF FF FF FF` and wraps `Sequence` `0xFF -> 0x00` on first resistance command (`GV-9`).
  - `0xF0` vendor commands (`Sleep`, `Charger`, `BG Scan`) match `GV-10`.
  - `0xF2` signed 15-bit `servo_offset` matches `GV-11..GV-13` (`-150`, `-2`, `-101`, `-200`, `-500`, `+500`, `-1` sentinel rejection and `persist` preservation).
- **nRF51 Embedded Safety:**
  - Zero `__aeabi_d*` symbols in `IRT_V2_REV_A1_C_2_1_5.Map`.
  - Zero net RAM growth (`__StackLimit - __HeapLimit = 808 B`, `data + bss = 3,692 B` vs `3,692 B` in `v2.1.4`).
  - Zero flash ABI drift (`sizeof(user_profile_t) == 108`, `user_profile.c` untouched).
  - `resistance_position_set()` handles `800 / -150`, `800 / +400`, `800 / -900`, `1600 / +400`, `1600 / +600`, and `2000` (park) with `int32_t` math, `[699, 2107]` PWM clamping, and logical `servo_pos` back-calculation without wraparound, oscillation, or `APP_ERROR_CHECK` faults.
  - Zero `nrf51sdk_7.2/` modifications.
- **Anti-Shortcut & Hygiene Scan:**
  - Zero `TODO`, `FIXME`, `HACK`, `XXX`, or skipped tests added across `firmware/`, `pwa/`, or `cli/`.
  - Zero references to forbidden legacy paths (`irt_client/`, `ANT_IRT_GUI/`, `DEMO_NET/`, `irt_pwa/`) added in the diff.
  - Zero stale `<= 2.1.1` or `<= 2.1.3` copy in Phase 9/11 code (the lone `<= 2.1.3` string at `App.tsx:3113` is the Phase 8 Page `0xF5` readback note, which is accurate).

---

## 4. Findings

### BLOCKER
*None.*

### MAJOR
*None.*

### MINOR (Non-Blocking Observations)

#### `[MIN-1]` (`PWA`) — Bench/Ride Simulation Input Fields Not Reset on Direct Roller-to-Roller Switch
- **Where:** `pwa/src/App.tsx:565-607`.
- **Observation:** `useAntDevice.ts` properly clears `fecWindResistance` and `fecTrackResistance` in both `clearRollerData()` and `connectDevice()`, and `App.tsx:565-570` cleanly resets `gapOffset`, `dragVal`, `rrVal`, and `servoOffset` whenever `ant.activeDevice` changes. However, `gradeInput`, `crrInput`, `windCoeffInput`, `windSpeedInput`, and `draftingInput` are not reset in that `[ant.activeDevice]` effect. If a user connects to Roller A (`v2.1.5`) with non-default simulation readbacks (e.g., `-5.5%`, `Crr 0.0070`, `20 km/h`, `Draft 0.65`) and switches directly to Roller B (`<= v2.1.4`, or a freshly booted `v2.1.5` roller whose `0xFF` defaults decode to `undefined`), the editable Simulation form inputs retain Roller A's synced values until edited or overwritten.
- **Suggested Polish:** Reset `gradeInput` (`'3.0'`), `crrInput` (`'0.0040'`), `windCoeffInput` (`'0.51'`), `windSpeedInput` (`'0'`), and `draftingInput` (`'1.00'`) inside the `[ant.activeDevice]` reset `useEffect` in `App.tsx:565-570`.
- **Post-Audit Resolution:** Resolved in `pwa/src/App.tsx` (reset all 5 simulation inputs in the `[ant.activeDevice]` `useEffect`) and re-verified (`16/16` Vitest files, `210/210` tests, clean `tsc -b && vite build`).

#### `[MIN-2]` (`PWA`) — `isExpectedSleepDisconnectError()` Regex Edge Case for Unplugged USB Stick Message
- **Where:** `pwa/src/hooks/useAntDevice.ts:238-243` (vs. `pwa/src/ant/webusbAnt.ts:430,449`).
- **Observation:** `isExpectedSleepDisconnectError()` excludes `/stick not connected/i` before matching `usb`, whereas `WebUsbAntStick.writeRaw()` (`webusbAnt.ts:430`) throws `'ANT+ USB stick is not connected'` (containing `'is'` between `'stick'` and `'not connected'`, so it would match `'usb'` if the USB dongle were physically yanked mid-sleep). Additionally, `waitForFrame()` (`webusbAnt.ts:449`) throws `'Timed out waiting for ANT+ USB response'`, which currently matches via `'usb'` rather than an explicit `'timed out'` token. Low impact since `putDeviceToSleep()` already guards `!stick || !activeDeviceRef.current` before sending.
- **Suggested Polish:** Tighten the exclusion to `/stick (?:is )?not connected/i` and include `timed? ?out` in the expected-disconnect regex.
- **Post-Audit Resolution:** Resolved in `pwa/src/hooks/useAntDevice.ts` with regression assertions added in `pwa/src/hooks/useAntDevice.test.ts`, and re-verified (`16/16` Vitest files, `210/210` tests, clean `tsc -b && vite build`).

---

## 5. Conclusion

**Final Verdict: `PASS`**

All 18 RTM requirements (`FW-01..05`, `PWA-01..06`, `CLI-01..02`, `EDGE-01..05`) and all 13 cross-stack Golden Vectors (`GV-1..GV-13`) are implemented and verified independently across clean Docker firmware builds (`v2.1.5`), host CuTest (`119/119`), PWA Vitest (`210/210`) + production Vite build, and Python CLI pytest (`47/47`) + live CLI smoke checks. Zero blocker or major defects were found; Phase 9 (`v2.1.5`) is ready for release/bench verification.
