# Design Audit: Phase 6 — On-Device ANT+ FE-C Spin-Down Calibration (`v2.1.0`)

**Mode:** `audit_design` (Re-audit after revisions)  
**Target Artifacts:**
- `plans/active/phase-6-spindown/spec.md` (92 lines)
- `plans/active/phase-6-spindown/plan.md` (123 lines)
- `plans/active/phase-6-spindown/answers.md` (15 lines)
- `plans/research/phase-6-context.md` (249 lines)

**Overall Verdict:** **PASS** *(0 CRITICAL, 0 MAJOR, 1 non-blocking MINOR hygiene note — ready for implementation)*

---

## Summary Check Matrix (Re-Audit)

| Audit Area | Status | Notes |
| :--- | :---: | :--- |
| 1. Spec Fidelity to Context & `answers.md` (Physics, Constants, Wire Vectors, `0x68`) | **PASS** | All locked constants (`M_eff = 11.2f`, `17.391304f`, `K_drag = 0.015728f`, `MAG_LUT_A10[12] = 3563u`, `0.0040f`, `0xFFFFFu`), warmup/decay (`35000u`, `29u`/tick), `-1 → 0` sentinel, FE-C Page `0x01`/`0x02`/`0x19` bitfields, all 9 golden hex vectors, `lroundf()` ms encoding, and `0x68` collision freedom verified against live code. |
| 2. Plan & RTM Completeness + Kinematics Math | **PASS** | All 32 spec IDs (`INV-01..14`, `AC-01..05`, `EC-01..09`, `C-01..04`) mapped 1:1 with zero orphans, including host test `test_resistance.c::test_resistance_calibration_hold`. Boundary-anchored kinematics simulated in Python across `F_rr ∈ [5, 35] N` and `k_gap ∈ [0.5, 2.0]` (incl. multi-edge crossings & accel→coast): `< 0.8%` worst-case error; dead-stop `d_ticks == 0` band timeout and `have_prev` reset on `ACCEL` cleanly specified. |
| 3. nRF51822 / Cortex-M0 & SoftDevice Safety | **PASS** | RAM budget (`+101..110 B <= 160 B`, free RAM `~786–795 B >= 736 B`), `user_profile` / `pstorage` ABI (`108 B` / `40 B`), WDT reload on start + active 4 Hz ticks, servo exit park to `MAGNET_POSITION_OFF` (`2000`) iff `servo_engaged`, IDLE-only zero-offset reject without LED/servo side effects, active-only abort, and full remote button guards (`up`/`down`/`long_up`/`long_down`/`menu`) all verified. |
| 4. Verification Commands Validity | **PASS** | Build order fixed (`test` → `clean && debug` → `clean && package` → `size` + release `.Map` & non-LTO `nm -u` audit). Both the release `.Map` RAM/`__aeabi_d*` diff script and the Docker non-LTO `calibration.o` / `ant_fec.o` `nm -u` command were live-tested against the current repo and succeeded (`Free RAM: 896 B; new __aeabi_d*: []`, `OK: zero __aeabi_d* in calibration.o & ant_fec.o`). *(See non-blocking `MINOR` note below.)* |

---

## Resolution Verification of Prior Findings

| Prior ID | Severity | Resolution Status | Verified Evidence in Revised Artifacts |
| :--- | :---: | :---: | :--- |
| `[PLAN-1]` | MAJOR | **RESOLVED** | `plan.md:57–62, 99, 114` now run both the release `.Map` baseline `__aeabi_d*` diff and a non-LTO (`-fno-lto`) `arm-none-eabi-nm -u` check on `calibration.o` and `ant_fec.o` (both live-verified via Docker & Python). |
| `[PLAN-2]` | MAJOR | **RESOLVED** | `plan.md:53–62, 114` enforce exact order: `test` → `clean && debug` → `clean && package` → `size` + release `.Map` audit, eliminating stale `.o` skips and debug-over-release contamination. |
| `[PLAN-3]` | MAJOR | **RESOLVED** | `spec.md:28` (`INV-09`), `plan.md:21, 113` explicitly reload WDT (`WDT_RELOAD()`) on calibration start in `on_request_calibration()` and on each 4 Hz tick while `calibration_is_active()`. |
| `[SPEC-1]` | MAJOR | **RESOLVED** | `spec.md:28, 67, 76, 80` (`INV-09`, `AC-03`, `EC-02`, `EC-06`) and `plan.md:7, 17, 87, 110, 112` park the servo back to `MAGNET_POSITION_OFF` (`2000`) on exiting any active session (`servo_engaged == true`) and verify this in `test_calibration.c`. |
| `[PLAN-5]` | MAJOR | **RESOLVED** | `spec.md:28, 35, 75, 80` and `plan.md:7, 17, 21, 90, 110, 112, 113` make `calibration_request_reject_zero_offset()` a strict no-op when `state != CAL_STATE_IDLE`, gate `LED_CALIBRATION_EXIT` and servo park on `servo_engaged`, guard all 5 remote button handlers (`up`/`down`/`long_up`/`long_down`/`menu`), and update `on_button_long_menu()` + forward declaration (`main.c:126`) to `(CAL_RX_START_MAG_OFF, false)`. |
| `[PLAN-6]` | MINOR | **RESOLVED** | `plan.md:23, 54, 79, 89, 110` add `test_resistance_calibration_hold()` to `emotion_test/libraries/test_resistance.c` (run in `test.exe`). |
| `[SPEC-2]` | MINOR | **RESOLVED** | `spec.md:44` (`INV-13`) uses `lroundf(...)` / `(uint32_t)(ms_f + 0.5f)`; `spec.md:76` (`EC-02`) and `plan.md:6, 91, 110, 112` increment `stage_ticks` on every 4 Hz tick in `COASTING` including `d_ticks == 0` dead-stop and reset `have_prev = false` on `ACCEL`. |
| `[PLAN-7]` | MINOR | **RESOLVED** | `plan.md:20, 21, 113` clean up `ant_fec_calibration_send(irt_context_t * p_power_meas)`; `spec.md:80` and `plan.md:17, 95, 110, 112` make `calibration_request_abort()` a no-op in `IDLE` and `RESPONDING`. |

---

## Remaining Non-Blocking Note

#### `[PLAN-8]` (MINOR — Non-Blocking Shell Hygiene)
- **Where:** `plans/active/phase-6-spindown/plan.md:61`.
- **Note:** Inside the Docker `bash -c 'for obj in calibration.o ant_fec.o; do ...; done'`, `set -e` is not enabled, so if `calibration.o` failed the `nm -u` grep while `ant_fec.o` passed, the `for` loop would still exit `0` (printing the offending symbol, though). When executing Verification Command #4 in Task 1.5, prepend `set -e;` inside `bash -c '...'` so any failure on the first object aborts with non-zero exit status immediately.

---

## Conclusion

All 5 prior `MAJOR` findings and all 3 prior `MINOR` findings are cleanly resolved in `spec.md` and `plan.md` with zero new defects or regressions introduced. **Overall Verdict: `PASS` — cleared to proceed to implementation.**
