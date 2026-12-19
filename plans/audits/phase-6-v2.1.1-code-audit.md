# Code Audit: Phase 6 Enhancement — Low-Effort Mag-ON `k_gap` Spin-Down (`v2.1.1`)

- **Date:** 2026-12-18
- **Auditor:** Independent Verification Gatekeeper (`audit_code`)
- **Plan Reference:** `/home/delormej/dev/inside-ride/plans/active/phase-6-spindown/v2.1.1-plan.md`
- **Overall:** **PASS**

---

## 1. Executive Summary

All `v2.1.1` requirements across `irt/` (nRF51 firmware + host unit tests) and `irt_pwa/` (TypeScript/React PWA + Vitest suite) have been adversarially inspected on disk and independently verified via all 5 canonical build, test, binary size, RAM headroom, double-float, and production bundle commands.

- **Mag-OFF (`F_rr`) parity:** 100% unchanged (`10.0 -> 8.0 -> 6.0 -> 4.0 -> 2.0 m/s`, `5720 ms` / `0x58, 0x16`, servo parked at `2000`).
- **Low-effort Mag-ON (`k_gap`):** Spins up at `MAGNET_POSITION_OFF` (`2000`) through `WARMUP` and `ACCEL`; commands `1100` exclusively on `ACCEL -> COAST_READY`; enforces both `stage_ticks >= 2u` (`500 ms` @ 4 Hz) and `!is_servo_moving()` before capturing `8.0 -> 6.5 -> 5.0 -> 3.5 -> 2.0 m/s`; aborts cleanly (3× Page `0x01` Failure, flash untouched, servo parked to `2000`) if speed drops `<= 8.0 m/s` before servo settles; maintains exact `prev_event`/`prev_v_raw`/`prev_dt_s`/`have_prev = 2u` continuity across `ACCEL -> COAST_READY` and late coasting; emits `1830 ms` (`0x26, 0x07`); parks servo to `2000` on all exit paths.
- **Memory & Toolchain Budgets:** `0 B` RAM delta (`__HeapLimit = 0x20003468`, `__StackLimit = 0x20003780`, Free RAM = **`792 B`** `>= 736 B` floor), **`0` new `__aeabi_d*` symbols** in release `.Map` and non-LTO `calibration.o`/`ant_fec.o`, `0` compiler warnings in modified files, clean `IRT_V2_REV_A1_C_2_1_1.zip`.
- **PWA Verification:** Rider-friendly copy without ANT+/hardware jargon, `DEFAULT_MAG_ON_TARGET_MS === 1830`, `inferSpinDownModeFromProgress` handles both `1830 ms` (`v2.1.1`) and `2360 ms` (`v2.1.0`), 166/166 Vitest tests pass, `tsc --noEmit` clean, production Vite PWA bundle builds cleanly.

---

## 2. Requirements Traceability Matrix (RTM) Verification

| Requirement / Delta Item | Verdict | Implementation Evidence (`file:lines`) | Test / Verification Evidence |
| :--- | :--- | :--- | :--- |
| Low-effort Mag-ON spin-up (`servo = 2000` in `WARMUP`/`ACCEL`, `1100` **only** on `ACCEL -> COAST_READY`) | **PASS** | `irt/firmware/emotion/libraries/calibration.c:398-402` (`hold_servo(CALIBRATION_SERVO_MAG_OFF)` on start for both modes); `calibration.c:541-553` (`hold_servo(CALIBRATION_SERVO_MAG_ON)` only on `ACCEL -> COAST_READY`) | `test_calibration.c::test_warmup_strict_gate_vs_skip_override` (`L356-368`), `test_mag_on_kgap_thermal_e2e` (`L512-540`), `test_repedal_consistency_and_band_timeout_abort` (`L707-711`), `test_duplicate_start_ignored_and_vendor_abort` (`L1037-1041`) |
| Mag-ON band edges `8.0 -> 6.5 -> 5.0 -> 3.5 -> 2.0 m/s` & `1830 ms` (`0x26, 0x07`) | **PASS** | `irt/firmware/emotion/libraries/calibration.h:19` (`CALIBRATION_TARGET_TIME_MAG_ON_MS 1830u`); `calibration.c:22-24` (`BAND_EDGES_MAG_ON`); `calibration.c:71-74` (`active_band_edges()`); `calibration.c:556,589,727-738` | `test_calibration.c::test_locked_constants_and_mag_lut` (`L280`), `test_mag_on_kgap_thermal_e2e` (`L518-570`); `irt_pwa/src/ant/spindown.test.ts` (`L116-132,178-187`); `irt_pwa/src/hooks/useAntDevice.test.ts` (`L145-166`) |
| Unsettled servo guard (`stage_ticks >= 2u && !is_servo_moving()`) & clean abort (3× Fail, flash untouched, park `2000`) | **PASS** | `irt/firmware/emotion/libraries/calibration.h:20` (`CALIBRATION_COAST_MIN_SETTLE_TICKS 2u`); `calibration.c:503,547,559-567` (`enter_fail_response(); return;`); `calibration.c:436-455,661-677` (`calibration_stop()` parks to `MAGNET_POSITION_OFF`) | `test_calibration.c::test_mag_on_unsettled_servo_abort` Cases A & B (`L1072-1120`) |
| Exact `prev_event`/`have_prev` continuity on `ACCEL -> COAST_READY` & late stop-pedaling | **PASS** | `irt/firmware/emotion/libraries/calibration.c:541-553` falls through `else if` to `L634-637` (`prev_event`, `prev_v_raw`, `prev_dt_s`, `have_prev = 2u`); `COAST_READY` ticks `> 8.0 m/s` continuously refresh snapshot | `test_calibration.c::test_mag_on_unsettled_servo_abort` Case C (`L1122-1155`, 2.0 s hold at 11.5 m/s then coast -> `k_gap` within ±2%); `test_mag_on_kgap_thermal_e2e` (`L544-570`) |
| Thermal sync (`power_thermal_step()` sees `2000` in `WARMUP`/`ACCEL`, `1100` in `COAST_READY`/`COASTING`, `2000` on exit) | **PASS** | `irt/firmware/emotion/libraries/resistance.c:573-580,152-159,225`; `nrf_pwm.c:96-104,230-231` (synchronous `m_last_us` update); `main.c:529,560-569,589` | `test_calibration.c::test_mag_on_kgap_thermal_e2e` (`L541-570`, `drum_delta_t = 15 °C`, recovers `k_gap = 1.12 ± 2%`) |
| Mag-OFF (`F_rr`) zero-regression parity (`10->8->6->4->2 m/s`, `5720 ms`, servo `2000`) | **PASS** | `irt/firmware/emotion/libraries/calibration.h:18` (`5720u`); `calibration.c:18-20` (`BAND_EDGES_MAG_OFF`); `calibration.c:71-74,548,559` (all Mag-ON gates scoped strictly to `CAL_MODE_MAG_ON`) | `test_calibration.c::test_mag_off_frr_e2e_energy_balance`, `test_golden_wire_vectors_rx_tx` (Vectors 1–7); `irt_pwa/src/ant/spindown.test.ts` (`L79-114,156-165`) |
| Version bump (`v2.1.1`), `0 B` RAM delta (`>= 736 B`), `0` new `__aeabi_d*` | **PASS** | `irt/firmware/emotion/Makefile:97` (`SW_REVISION_BLD := 1`); `calibration.c:67` (`sizeof(cal_ctx_t) <= 112u`); `.rodata` band edge tables; all float literals `f`-suffixed | Canonical Commands 2, 3, 4 (`IRT_V2_REV_A1_C_2_1_1.Map`, `.zip`, non-LTO `nm -u`) |
| PWA UI copy (rider-friendly), `DEFAULT_MAG_ON_TARGET_MS === 1830`, `inferSpinDownModeFromProgress` (`1830 ms` & `2360 ms`) | **PASS** | `irt_pwa/src/components/SpinDownCalibrationCard.tsx:39-40,246-250,354-358,440-444`; `irt_pwa/src/hooks/useAntDevice.ts:100-107` | `irt_pwa/src/ant/spindown.test.ts` (`L116-132,178-187`); `irt_pwa/src/hooks/useAntDevice.test.ts` (`L139-166`); Canonical Command 5 |

---

## 3. Live Verification Command Results

All 5 canonical commands from `v2.1.1-plan.md` were executed independently and exited with status **`0`**:

1. **Firmware Host Unit Tests (`./irt/firmware/docker-build.sh test` + forced `-B` clean rebuild check):**
   - Clean rebuild of `test_calibration.exe` (`-Wall`): **0 warnings** in `calibration.c` and `test_calibration.c`.
   - Test suites executed: **59 + 8 + 12 + 18 = 97 / 97 tests PASSED** (all 18 tests in `test_calibration.exe` passed).
2. **Firmware Clean Debug Build (`./irt/firmware/docker-build.sh clean && ./irt/firmware/docker-build.sh debug`):**
   - Exit `0`; **0 warnings** in `calibration.c`.
   - `arm-none-eabi-size _build/IRT_V2_REV_A1_C_2_1_1.elf`: `text=69936, data=688, bss=3636, dec=74260 (0x12214)`.
3. **Firmware Clean Release Package (`./irt/firmware/docker-build.sh clean && ./irt/firmware/docker-build.sh package`):**
   - Exit `0`; **0 warnings** in `calibration.c`.
   - `arm-none-eabi-size _build/IRT_V2_REV_A1_C_2_1_1.elf`: `text=45952, data=324, bss=3380, dec=49656 (0xc1f8)`.
   - Archive created: `irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.zip` containing `application.bin`, `application.dat`, `manifest.json`.
4. **Firmware Release Size, RAM Headroom & Non-LTO Double-Float Audit (`set -e`):**
   - `__HeapLimit = 0x20003468`, `__StackLimit = 0x20003780` → **Free RAM: `792 B`** (`0 B` delta vs `v2.1.0`, `>= 736 B` floor).
   - Release `.Map` double-float diff vs baseline: **`new __aeabi_d*: []`**.
   - Non-LTO `arm-none-eabi-nm -u` on `calibration.o` and `ant_fec.o`: **`OK: zero __aeabi_d* in calibration.o & ant_fec.o`**.
5. **PWA Tests, Typecheck & Production Build (`cd irt_pwa && npm test && npx tsc --noEmit && npm run build`):**
   - Vitest: **14 test files passed, 166 / 166 tests PASSED**.
   - TypeScript (`npx tsc --noEmit`): **0 errors**.
   - Production build (`tsc -b && vite build`): **Succeeded** (`dist/assets/index-BefBbevc.js`, `dist/sw.js`, 19 precached entries).

---

## 4. Anti-Shortcut & Hygiene Scan

- **`TODO`/`FIXME`/`HACK`/`XXX` scan across all 8 modified files:** `0` matches.
- **Stale `2360` / `0x38, 0x09` source scan:** `0` stale references; only the intentional backward-compatibility JSDoc (`useAntDevice.ts:100`) and v2.1.0 backward-compatibility test vector (`useAntDevice.test.ts:158`) remain.
- **Mocked-out or skipped tests:** None; all 18 firmware calibration tests and 166 PWA tests assert real domain/protocol behavior.
- **Rider-facing PWA copy check (`SpinDownCalibrationCard.tsx`):** Verified zero ANT+ page IDs (`0x01`, `0x02`, `0xF0`), zero raw servo PWM µs values (`1100`, `2000`), and accurate mph conversions (`25.0 mph`, `~18 mph`, `4.5 mph`, `~190 W`).
- **Git working tree (`git status --porcelain`):**
  - `irt/`: 4 modified tracked files (`firmware/emotion/Makefile`, `firmware/emotion/libraries/calibration.c`, `firmware/emotion/libraries/calibration.h`, `firmware/emotion_test/calibration/test_calibration.c`). *(Non-blocking observation: pre-existing untracked directories `irt/firmware/plans/` and `irt/python/model_v2/` from earlier phases are present outside this delta; do not accidentally commit them when tagging `v2.1.1`.)*
  - `irt_pwa/`: 4 modified tracked files (`src/ant/spindown.test.ts`, `src/components/SpinDownCalibrationCard.tsx`, `src/hooks/useAntDevice.test.ts`, `src/hooks/useAntDevice.ts`), zero untracked files.

---

## 5. Findings

*None blocking.* No `CODE` or `PLAN` defects found.

---

## 6. Conclusion

**Overall Verdict: PASS.** The `v2.1.1` Low-Effort Mag-ON `k_gap` Spin-Down Calibration delta is complete, verified end-to-end across firmware and PWA, preserves 100% Mag-OFF parity and `0 B` RAM / `0` double-float overhead, and is ready for release packaging/commit.
