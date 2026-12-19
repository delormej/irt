# Code Audit: Phase 6 — On-Device ANT+ FE-C Spin-Down Calibration (`phase-6-spindown`, `v2.1.0`)

**Overall: PASS**

All 32 Requirements Traceability Matrix (RTM) items (`INV-01..14`, `AC-01..05`, `EC-01..09`, `C-01..04`) are implemented and verified across both `irt/firmware/` (Group 1) and `irt_pwa/` (Group 2). All five canonical verification command suites pass with zero failures, zero new compiler warnings in modified files, zero new double-precision soft-float (`__aeabi_d*`) symbols, `104 B` calibration `.bss` (`<= 160 B`), and `792 B` release RAM headroom (`>= 736 B` floor). Four `MINOR` non-blocking polish findings are documented below.

---

## 1. Live Verification Results

Commands executed in exact canonical order from `plans/active/phase-6-spindown/plan.md`:

| # | Command | Exit | Measured Output / Result |
| :-: | :--- | :-: | :--- |
| 1 | `./irt/firmware/docker-build.sh test` | `0` | `test.exe`: **59/59** OK (incl. `test_resistance_calibration_hold`, `test_magnet`, `test_fec_req_queue`); `test_power_speed.exe`: **8/8** OK; `test_ant_bp.exe`: **12/12** OK; `test_calibration.exe`: **17/17** OK (**96 total host firmware tests passed**). |
| 2 | `./irt/firmware/docker-build.sh clean && ./irt/firmware/docker-build.sh debug` | `0` | `text=69840`, `data=688`, `bss=3636` (`dec=74164`, `0x121b4`). **0 compiler warnings** in any Phase 6 modified/new file (only 5 pre-existing warnings in untouched files: `irt_peripheral.c`, `debug.c`, `irt_led.c`, `sd_twi_hw_master.c`, `rem_pio2f.c`). |
| 3 | `./irt/firmware/docker-build.sh clean && ./irt/firmware/docker-build.sh package` | `0` | Built `_build/IRT_V2_REV_A1_C_2_1_0.{elf,Map,hex,bin,zip}` (`46,743 B` zip). `text=45916`, `data=324`, `bss=3380` (`dec=49620`, `0xc1d4`). **0 compiler warnings** in any Phase 6 modified/new file (`main.c:880` is pre-existing untouched `send_temperature()`). |
| 4 | `./irt/firmware/docker-build.sh size` + release `.Map` RAM & `__aeabi_d*` baseline diff + non-LTO `nm -u` (`set -e`) | `0` | **Flash:** `45,916 + 324 = 46,240 B / 143,360 B` (`32.3%`, `97,120 B` free; `+3,064 B` vs `v2.0.2`).<br>**RAM Headroom:** `__HeapLimit = 0x20003468`, `__StackLimit = 0x20003780` → **`792 B` free** (`>= 736 B` floor; `-104 B` vs `896 B` baseline).<br>**`calibration.c` `.bss` (`m_cal`):** `0x2000322c - 0x200031c4 = 104 B` (`<= 112 B` compile-time assert, `<= 160 B` budget).<br>**`__aeabi_d*`:** release `.Map` contains only the 9 baseline symbols (`new __aeabi_d*: []`); non-LTO `arm-none-eabi-nm -u` reports **zero `__aeabi_d*`** in `calibration.o` and `ant_fec.o`. |
| 5 | `cd irt_pwa && npm test && npx tsc --noEmit && npm run build` | `0` | Vitest: **14/14** test files, **162/162** tests passed (incl. `src/ant/spindown.test.ts` **17/17** and `src/hooks/useAntDevice.test.ts` **10/10**). `tsc --noEmit`: 0 errors. `vite build`: succeeded (`dist/assets/index-Cchghxiy.js 525.38 kB`, PWA SW generated). |

---

## 2. Diff Scope & ABI Integrity Audit

* **`irt/` modified files (16) & created files (1):** `docker-build.sh`, `emotion/Makefile`, `emotion/ble_ant.h`, `emotion/libraries/{calibration.{h,c}, resistance.{h,c}, speed.{h,c}, user_profile.c, wahoo.h}`, `emotion/main.c`, `emotion/services/ant_fec.{h,c}`, `emotion_test/libraries/test_resistance.c`, `emotion_test/makefile`, and new `emotion_test/calibration/test_calibration.c`.
  * **Untouched ABI & contract files verified clean (`git status --short` empty):** `fec_req_queue.c`, `user_profile.h` (`sizeof(user_profile_t) == 108` static assert), `magnet.h` (`sizeof(mag_calibration_factors_t) == 40` static assert), `ble_ant.c`.
  * Pre-existing untracked workspace dirs (`irt/firmware/plans/`, `irt/python/model_v2/`) predate Phase 6 (Dec 13 / Dec 15). Untracked build output `irt/firmware/emotion_test/test_calibration.exe` is flagged as `[CODE-2]` (`MINOR`).
* **`irt_pwa/` modified files (5) & created files (2):** `src/App.tsx`, `src/ant/antRecorder.ts`, `src/ant/irtProtocol.ts`, `src/hooks/useAntDevice.ts`, `src/hooks/useAntDevice.test.ts`, and new `src/ant/spindown.test.ts`, `src/components/SpinDownCalibrationCard.tsx`.
  * `antRecorder.ts` and `useAntDevice.test.ts` are tightly scoped additions supporting JSONL packet decoding of Pages `0x01`/`0x02` and hook helper unit tests.

---

## 3. Requirements Traceability Matrix (RTM) Walk

| ID | Status | Production Code (`path:lines`) | Test / Verification (`path::name`) |
| :--- | :---: | :--- | :--- |
| **INV-01** | PASS | `calibration.h:14-32`, `calibration.c:10, 102-104, 134-135`, `magnet.c:30-35, 114-138` | `test_calibration.c:265-281::test_locked_constants_and_mag_lut` |
| **INV-02** | PASS | `speed.c:329-339::speed_last_event_get`, `calibration.c:18-20, 108-141, 503-615` | `test_calibration.c:417-480::test_mag_off_frr_e2e_energy_balance` |
| **INV-03** | PASS | `calibration.c:91-94, 145-156, 211-241` (`ca_drag` never mutated) | `test_calibration.c:417-480::test_mag_off_frr_e2e_energy_balance` |
| **INV-04** | PASS | `calibration.c:95-105, 157-172, 242-281`, `main.c:558-583`, `power.c:142-147` | `test_calibration.c:485-556::test_mag_on_kgap_thermal_e2e` |
| **INV-05** | PASS | `calibration.c:128-141, 151-170, 185-201, 220-225, 254-263, 796-819` | `test_calibration.c:561-637::test_bounds_consistency_and_sentinel`, `test_calibration.c:664-677` |
| **INV-06** | PASS | `calibration.c:310-338::calibration_warmup_tick`, `main.c:549` | `test_calibration.c:286-322::test_warmup_accumulate_and_cooldown_decay` |
| **INV-07** | PASS | `calibration.c:380-387, 461-491`, `ant_fec.c:577-600` (`0x01` forces `skip_warmup=false`) | `test_calibration.c:327-361::test_warmup_strict_gate_vs_skip_override` |
| **INV-08** | PASS | `calibration.c:656-673::calibration_encode_temp`, `711`, `728` | `test_calibration.c:366-378::test_temperature_encoding_and_invalid` |
| **INV-09** | PASS | `resistance.c:573-580`, `calibration.c:355-398, 427-446, 534-539`, `ant_fec.c:1079-1083, 1123-1127`, `main.c:585-591, 976-1032, 1162-1165, 1641-1666` | `test_calibration.c:383-412::test_servo_hold_moving_guard_and_state_machine`, `test_resistance.c:840-874::test_resistance_calibration_hold`, `test_calibration.c:546-555, 916-950` |
| **INV-10** | PASS | `calibration.c:227-240, 261-280, 288-291`, `user_profile.c:283-286` | `test_calibration.c:449-450, 537-540, 802-843::test_flash_persist_once_and_revert_on_error` |
| **INV-11** | PASS | `calibration.c:400-414, 745-757`, `ant_fec.c:577-587, 1071-1073` | `test_calibration.c:848-856::test_golden_wire_vectors_rx_tx`, `test_calibration.c:916-950::test_zero_offset_only_rejected_3x` |
| **INV-12** | PASS | `calibration.c:631-636, 675-716`, `ant_fec.c:962-975::ant_fec_calibration_send` | `test_calibration.c:864-884::test_golden_wire_vectors_rx_tx`, `test_calibration.c:955-966::test_page2_page10_interleave` |
| **INV-13** | PASS | `calibration.c:579-594, 638-654, 718-743`, `ant_fec.c:952-961` | `test_calibration.c:885-899::test_golden_wire_vectors_rx_tx`, `test_calibration.c:971-993::test_response_3x_then_idle` |
| **INV-14** | PASS | `wahoo.h:23`, `calibration.c:759-794`, `ant_fec.c:592-600, 1137-1139` | `test_calibration.c:900-910::test_golden_wire_vectors_rx_tx`, `spindown.test.ts:39-71` |
| **AC-01** | PASS | `calibration.c`, `ant_fec.c`, `resistance.c`, `speed.c`, `main.c` | `test_calibration.c:417-480::test_mag_off_frr_e2e_energy_balance` |
| **AC-02** | PASS | `calibration.c:310-338, 380-387, 461-491` | `test_calibration.c::test_warmup_accumulate_and_cooldown_decay`, `test_warmup_strict_gate_vs_skip_override` |
| **AC-03** | PASS | `calibration.c`, `magnet.c`, `power.c` | `test_calibration.c:485-556::test_mag_on_kgap_thermal_e2e` |
| **AC-04** | PASS | `irtProtocol.ts:24-25, 64-74, 203-230, 477-622`, `useAntDevice.ts:75-113, 591-663, 1213-1295`, `SpinDownCalibrationCard.tsx:1-524`, `App.tsx:637-638, 2299-2315`, `antRecorder.ts:226-243` | `spindown.test.ts` (17/17 tests), `useAntDevice.test.ts:256-290`, `npx tsc --noEmit`, `npm run build` |
| **AC-05** | PASS | `emotion_test/makefile`, `test_resistance.c`, `docker-build.sh:93`, `emotion/Makefile:95-97` | `./irt/firmware/docker-build.sh test` (96/96) + clean `package` |
| **EC-01** | PASS | `calibration.c:400-414` (IDLE-only, `servo_engaged=0`, no LED/servo) | `test_calibration.c:916-950::test_zero_offset_only_rejected_3x` |
| **EC-02** | PASS | `calibration.c:494-501` (`stage_ticks++` before `d_ticks==0` return), `559-564`, `185-201` | `test_calibration.c:642-703::test_repedal_consistency_and_band_timeout_abort` |
| **EC-03** | PASS | `calibration.c:138, 151, 162, 167, 213, 220, 244, 254` (NaN-safe `!(x > 0.0f)`) | `test_calibration.c:561-637::test_bounds_consistency_and_sentinel` |
| **EC-04** | PASS | `calibration.c:11-14, 474-501` (`600s` total / `120s` stopped / `120s` accel / `30s` coast_ready) | `test_calibration.c:708-760::test_stage_timeouts` |
| **EC-05** | PASS | `calibration.c:125-126, 517-518, 579`, `speed.c:329-339` | `test_calibration.c:765-797::test_rtc1_20bit_wraparound` |
| **EC-06** | PASS | `calibration.c:357-360, 416-425`, `ant_fec.c:1079-1083, 1123-1127`, `main.c:976-1032, 1162-1165` | `test_calibration.c:998-1033::test_duplicate_start_ignored_and_vendor_abort` |
| **EC-07** | PASS | `calibration.c:235-240, 270-275, 656-673` | `test_calibration.c::test_temperature_encoding_and_invalid`, `test_flash_persist_once_and_revert_on_error` |
| **EC-08** | PASS | `calibration.c:796-819::calibration_encode_gap_offset` (`-1 -> 0`) | `test_calibration.c:563-570::test_bounds_consistency_and_sentinel` |
| **EC-09** | PASS | `calibration.h` (tentative `calibration_in_progress` & `calibration_end()` removed), `calibration.c:534-535` | `test_calibration.c:383-412::test_servo_hold_moving_guard_and_state_machine` + strict `-Wall` build |
| **C-01** | PASS | `calibration.c` (0 unsuffixed float literals; `fabsf`/`lroundf`; `!(x > 0.0f)`), `ant_fec.c` | Release `.Map` diff (`new __aeabi_d*: []`) + non-LTO `nm -u` on `calibration.o` & `ant_fec.o` |
| **C-02** | PASS | `calibration.c:63` (`sizeof(cal_ctx_t) <= 112`), `m_cal` = `104 B`, `m_cal_ops` in `.rodata` | Release `size` (`46,240 / 143,360 B` Flash) + `.Map` (`792 B` free RAM `>= 736 B`) |
| **C-03** | PASS | `irt/firmware/emotion/Makefile:95-97` (`2.1.0`), `docker-build.sh` | Clean `IRT_V2_REV_A1_C_2_1_0.zip` built via `docker-build.sh package` |
| **C-04** | PASS | `user_profile.h:78` (`108 B`), `magnet.h:46` (`40 B`), `fec_req_queue.c` untouched | `test.exe` (`59/59`), `test_calibration.c:267-270` |

---

## 4. Anti-Shortcut Scan

* **`TODO` / `FIXME` / `HACK` / `XXX`:** None introduced in any modified or new firmware or PWA file.
* **Unsuffixed float literals (`calibration.c`):** `0` found.
* **Placeholder bodies / skipped or tautological tests:** None; `test_calibration.c` links and exercises real `calibration.c`, `speed.c`, `speed_event_fifo.c`, `magnet.c`, and `power.c` using RK2 midpoint physics ODEs and sub-millisecond GPIOTE flywheel ticks.
* **Swallowed errors:** Firmware `user_profile_store()` failure is explicitly checked and reverts in-memory `ca_rr` / `ca_mag_factors`; ANT TX errors are logged; PWA `startMagOffSpinDown` / `startMagOnKGapSpinDown` revert local state on `sendPayload` failure.

---

## 5. Findings (Non-Blocking)

### `[CODE-1]` (MINOR) — Missing `DeviceType.FEC` guard on Page `0x01`/`0x02` RX in `useAntDevice.ts`
* **Where:** `irt_pwa/src/hooks/useAntDevice.ts:591, 609`
* **Problem:** `handlePage()` intercepts `page === AntPage.CALIBRATION_IN_PROGRESS` (`0x02`) and `page === AntPage.CALIBRATION_REQUEST_RESPONSE` (`0x01`) on the trainer channel without checking `dev.deviceType === DeviceType.FEC`. By contrast, `antRecorder.ts:229, 238` explicitly excludes `DeviceType.BIKE_POWER`. If a user connects to a roller via the legacy Bike Power (`0x0B`) profile on the trainer channel, Bike Power Page `0x01` (zero-offset calibration) or Page `0x02` (Get/Set Parameters) would be misdecoded as FE-C spin-down packets.
* **Fix:** Gate both branches with `dev.deviceType === DeviceType.FEC &&` (and consider guarding `connected` or displaying a profile notice in `SpinDownCalibrationCard` when connected via Bike Power).

### `[CODE-2]` (MINOR) — `test_calibration.exe` missing from `irt/.gitignore`
* **Where:** `irt/.gitignore:104-106`
* **Problem:** `irt/.gitignore` ignores `test.exe`, `test_power_speed.exe`, and `test_ant_bp.exe` individually, leaving `irt/firmware/emotion_test/test_calibration.exe` untracked in `git status` after running `./irt/firmware/docker-build.sh test`.
* **Fix:** Add `test_calibration.exe` to `irt/.gitignore`.

### `[CODE-3]` (MINOR) — Stale `spinDownModeRef` on external restart across opposite modes
* **Where:** `irt_pwa/src/hooks/useAntDevice.ts:593-604`
* **Problem:** When a completed calibration result is still displayed (user has not clicked "Clear Result") and a new spin-down is initiated externally (e.g., remote long-menu button for Mag-OFF after a prior Mag-ON run), line 593 clears `spinDownResponseRef`, but line 599 only infers `spinDownMode` when `spinDownModeRef.current === null`. As a result, `spinDownModeRef` retains the previous mode until cleared.
* **Fix:** Also clear `spinDownModeRef.current = null` (or re-infer directly from `decoded.targetSpinDownTimeMs`) inside the `if (decoded.spinDownPending && spinDownResponseRef.current !== null)` block at lines 593–598.

### `[CODE-4]` (MINOR) — `spinDownRefreshingSettings` clears before Page `0xF2` response arrives
* **Where:** `irt_pwa/src/hooks/useAntDevice.ts:647-656`
* **Problem:** `.finally(() => setSpinDownRefreshingSettings(false))` executes as soon as the roller ACKs the Page `0x46` Request Data Page (~250–500 ms before the roller transmits Page `0xF2`), briefly showing the previous `F_rr` before Page `0xF2` updates `fecSettings` at line 695.
* **Fix:** Clear `spinDownRefreshingSettings` in `.catch(...)` (on TX failure) and via a short fallback timeout if Page `0xF2` does not arrive, letting the Page `0xF2` RX handler clear it on normal arrival.

---

## 6. Conclusion

Phase 6 (`phase-6-spindown`, `v2.1.0`) meets every domain invariant, acceptance criterion, edge case, and Cortex-M0/nRF51 resource constraint in `spec.md` and `plan.md`. **Verdict: PASS.**
