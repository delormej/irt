# Plan Audit: phase-15-battery-led-and-page52-sync - slice-01-battery-led-and-servo-sampling

**Overall: PASS** *(0 blocking defects; 5 non-blocking `PLAN` notes for Engineer hygiene during implementation)*  
**Audited Baseline:** `v2.5.0` (`firmware/emotion/Makefile:93-95`, `.bin` `50,356 B`, free RAM `760 B`, `0` `__aeabi_d*` symbols)  
**Target Plan:** [plan.md](../active/phase-15-battery-led-and-page52-sync/slice-01-battery-led-and-servo-sampling/plan.md) (`114` lines; `<= 200` limit)  
**Inputs Cross-Checked:** [spec.md](../active/phase-15-battery-led-and-page52-sync/slice-01-battery-led-and-servo-sampling/spec.md), [SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md](SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md), [backlog.md](../active/phase-15-battery-led-and-page52-sync/backlog.md), [answers.md](../active/phase-15-battery-led-and-page52-sync/answers.md), [firmware/AGENTS.md](../../firmware/AGENTS.md), and live `v2.5.0` sources under `firmware/emotion/`, `firmware/emotion_test/`, and `firmware/nrf51sdk_7.2/` (read-only).

---

## Audit Check Table

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | **Line Count, Vertical Slice & Scope** | PASS | `plan.md` is `114` lines (`<= 200`); touches only `5` files (`battery.h`, `battery.c`, `main.c`, `emotion_test/makefile`, `test_battery.c`). Zero scope creep into `slice-02` (`fec_req_queue.c`, `ant_fec.c`), `* 255` encoding, `pwa/`, `cli/`, `nrf51sdk_7.2/`, or version bump (`Makefile:93-95` stays `2.5.0`). |
| 2 | **`-DUNIT_TEST` Compatibility Across Host Suite** | PASS | `grep -rn "UNIT_TEST"` across `firmware/emotion/`, `firmware/emotion_test/`, and `firmware/nrf51sdk_7.2/` finds **only** `firmware/emotion/libraries/boot_diag.c:5` (`#if defined(__arm__) && !defined(UNIT_TEST)`). No-op on x86_64 host, intentionally safe on ARM hosts, and undefined in ARM builds (`emotion/Makefile`, `nrf51sdk_7.2/toolchain/`). All 6 targets in `emotion_test/makefile` stay compatible. |
| 3 | **`battery.c` Pure Helpers, Hysteresis & Wire Math** | PASS | Pure `battery_status()` uses integer thresholds (`> 7900u`, `> 7600u`, `prior_warning ? >= 7350u : > 7300u`, `> 6800u`, else `BAT_CRITICAL`), retains `float volts = millivolts / 1000.0f;` and `(uint8_t)((volts - status.coarse_volt) * 255);` (`0` `__aeabi_d*` symbols), and matches every `ADC_RESULT_IN_MILLI_VOLTS` boundary (`169 → 5962/5`, `170 → 6000/6`, `191 → 6735/6`, `192 → 6772/6`, `193 → 6810/6`, `206 → 7267/7`, `207 → 7305/7`, `208 → 7335/7`, `209 → 7372/7`, `238 → 8400/8`, `255 → 9000/9`). |
| 4 | **`main.c` Volatility, Barriers & Preemption** | PASS | `m_battery_warning_active` is `volatile bool`; `on_battery_result()` snapshots `prior_warning`, emits `__asm__ volatile("" ::: "memory")` before and after `battery_status()`, and re-reads `*p_warning_active` inside `battery_warning_led_step()` (closing stale-flag reuse under `APP_IRQ_PRIORITY_HIGH` `GPIOTE_IRQn` preemption at `app_gpiote.c:183` per `SPEC-2`). `set_front_led_override()` and `on_power_down()` clear with compiler barrier before LED/powerdown calls. `m_battery_defer` is accessed solely from `app_sched_execute()` thread context (`APP_TIMER_INIT(..., true)` at `main.c:646`), and `pwm_is_moving()` reads `volatile` fields (`nrf_pwm.c:57-64,296-299`). |
| 5 | **Front-LED Override & `on_power_down()` Coverage** | PASS | Verified all `27` `led_set(` calls across `firmware/emotion/`: `8` repeating front-LED overrides routed via `set_front_led_override()` (`main.c:697,716,853,1284,1289,1486,1490,1494`); `3` battery-warning calls via `battery_warning_led_step()` (`main.c:1516,1529,1540`); `LED_POWER_OFF` (`irt_peripheral.c:255`) cleared inside `on_power_down()` (`main.c:730-742`, sole caller of `peripheral_powerdown()` at line `738`); boot `LED_POWER_ON` (`irt_peripheral.c:324`); fatal `LED_ERROR` (`main.c:188,196`); non-repeating `LED_ID_BLINK` (`main.c:1343`) and `11` back-LED-only calls (`irt_led.c:266,270`, `main.c:441,752,768,773,925,932,958,963,1559`) excluded. |
| 6 | **Boot Timing & 4 Hz Deferral Placement** | PASS *(with `[PLAN-1]` line nit)* | Moving `battery_read_start()` immediately before `resistance_init()` (`main.c:1854`) runs after `scheduler_init()` (`1802`), `peripheral_init()` (`1817`, `battery_init()`), and `s310_init()` (`1838`, `sd_nvic_*`). `nrf_pwm.c` sets pin `LOW` (`NRF_GPIOTE_INITIAL_VALUE_LOW` at line `157`), runs 3 SVCs in `pwm_ppi_init()`, and clamps `CC[0]` to `[PWM_PULSE_MIN=699u, PWM_PULSE_MAX=2107u]` (`resistance.c:238-248,326`), giving ample margin over 8-bit ADC conversion (`~20 µs` typ; `68 µs` conservative). 4 Hz flush sits right after `if (calibration_is_active()) ... else { ... }` (`main.c:567`) with zero early returns beforehand. |
| 7 | **RTM Completeness (`40/40`) & TDD Structure** | PASS | All `40` unique `spec.md` IDs (`INV-01..12`, `AC-01..10`, `EC-01..11`, `C-01..07`) map to named unit tests (`10` total in `cu_getsuite_battery()`, `155 + 7 = 162` expected) and concrete diff/build checks. Clean Red -> Green -> Refactor order; no tautological mocks. |
| 8 | **Live Verification Commands & Protected Paths** | PASS | Exact Python `.Map` / `__aeabi_d*` / RAM / `.bin` command in `plan.md` executed cleanly read-only on `v2.5.0`: `free_ram=760 B, aeabi_d=0`, `BIN_SIZE=50356`. `git status --short` shows only pre-existing dirty/untracked files plus `plans/active/` and `plans/audits/SPEC_AUDIT_*`. |

---

## Live Spot-Check Outputs

* **`emotion_test/makefile` & `battery.c` host seam:**
  * `firmware/emotion_test/include/boards.h` is empty (`//empty`); `irt_common.h` already compiles cleanly in `test_battery.c`.
  * `UNIT_TEST` grep hits: `firmware/emotion/libraries/boot_diag.c:5` only.
  * `battery.c:122-158` (`battery_status()`) has zero references to hardware headers/symbols guarded by `#ifndef UNIT_TEST`.
* **`resistance_level_set(0)` & `nrf_pwm.c`:**
  * `resistance.c:61,326` calls `resistance_position_set(mp_user_profile->servo_positions.positions[0], 0)`, clamped to `[699u, 2107u]` (`resistance.c:238-248`); `pwm_init()` initializes pin `LOW` (`nrf_pwm.c:154-157`).
* **Enum collision check (`firmware/emotion/`, `firmware/emotion_test/`, S310 headers):**
  * Zero code collisions for `NONE`, `POWER_ON`, `BATT_LOW`, `BATT_CRITICAL_SHUTDOWN`, `BATT_WARN_LOW_POWER` (only word `"NONE"` in a comment at `ble_cps.c:134`).
* **`peripheral_powerdown()` callers:** Sole caller is `on_power_down()` at `firmware/emotion/main.c:738`.
* **Verification snippet dry-run (live `v2.5.0` artifacts):**
  * `free_ram=760 B, aeabi_d=0`, `BIN_SIZE=50356` (`< 121856`), exit `0`.
  * `firmware/emotion/Makefile`: `93:SW_REVISION_MAJ := 2`, `94:SW_REVISION_MIN := 5`, `95:SW_REVISION_BLD := 0`.

---

## Non-Blocking Findings (`PLAN` Notes)

* **`[PLAN-1]` Minor off-by-one / comment line citations in `plan.md`**
  * **Where:** `plan.md:15,28,39` (`battery.c:166-224`, `nrf_pwm.c:151`, `main.c:1803,1839,1855`).
  * **Problem:** Exact live `v2.5.0` lines are: `main.c` `scheduler_init()` = `1802` (not `1803`), `s310_init()` = `1838` (not `1839`), `resistance_init(...)` = `1854` (not `1855`, comment on `1853`); `nrf_pwm.c` `NRF_GPIOTE_INITIAL_VALUE_LOW` = `157` (`nrf_gpiote_task_config()` spans `154-157`; `151` is a comment); `battery.c` `battery_charge_status()` doc comment starts on `160` (`166` is the function signature, so wrapping `160-224` avoids leaving a dangling doc comment). Also `Makefile.common` lives at `firmware/nrf51sdk_7.2/toolchain/gcc/Makefile.common:73`.
  * **Fix:** Follow the live function anchors when editing; no plan rewrite needed.

* **`[PLAN-2]` Include `<stddef.h>` if `battery_warning_clear()` checks `NULL` in `battery.h`**
  * **Where:** `plan.md:78` (`battery.h` `static inline void battery_warning_clear(volatile bool *p_warning_active)`).
  * **Problem:** Neither `<stdbool.h>`, `<stdint.h>`, nor `irt_common.h` directly includes `<stddef.h>` (`pstorage_platform.h` is empty). If `battery_warning_clear()` writes `if (p_warning_active != NULL)` in `battery.h`, a translation unit that includes `battery.h` before `<stddef.h>`/`<string.h>` could fail to compile.
  * **Fix:** Add `#include <stddef.h>` in `battery.h` (or omit `NULL` macro in favor of `if (p_warning_active)` / `(void)` precondition) during Task 2.

* **`[PLAN-3]` Prefix `battery_led_action_t` enumerators for C namespace hygiene**
  * **Where:** `plan.md:78` (`NONE`, `POWER_ON`, `BATT_LOW`, `BATT_CRITICAL_SHUTDOWN`, `BATT_WARN_LOW_POWER`).
  * **Problem:** No collisions exist today in `firmware/`, but `battery.h` is included transitively by `23+` firmware `.c` files via `irt_peripheral.h`, so bare `NONE` is broad in C's global enum namespace.
  * **Fix:** Optional improvement during Task 2: prefix as `BATTERY_LED_NONE`, `BATTERY_LED_POWER_ON`, `BATTERY_LED_LOW`, `BATTERY_LED_CRITICAL_SHUTDOWN`, `BATTERY_LED_WARN_LOW_POWER`.

* **`[PLAN-4]` Minor note on nRF51 8-bit ADC timing & `.bss` alignment expectation**
  * **Where:** `plan.md:28,36`.
  * **Problem:** nRF51422 8-bit ADC conversion is `20 µs` typ (`68 µs` corresponds to 10-bit); either way, it is `> 10x` shorter than `PWM_PULSE_MIN = 699 µs` + 3 SVCs. For RAM delta, `m_battery_warning_active` (`1 B`) + `m_battery_defer` (`2 B`) = `3 B` (typically `0..4 B` free-RAM delta, or occasionally `<= 8 B` depending on `-fdata-sections` `.bss` padding).
  * **Fix:** Informational only; assert exact delta in `audit_code` from the built `.Map`.

* **`[PLAN-5]` Reiterate `SPEC-2` `APP_IRQ_PRIORITY_HIGH` check-then-act boundary**
  * **Where:** `plan.md:25,87`.
  * **Problem:** Adding barriers and re-reading `*p_warning_active` inside `battery_warning_led_step()` closes stale-flag reuse across `battery_status()`. The narrower pre-existing window where `on_charge_status()` preempts *between* `battery_warning_led_step()` updating `m_battery_warning_active` and `main.c` calling `led_set(...)` remains intentionally unchanged per `SPEC-2` (do not pull `app_gpiote` / `led_set()` refactoring into Phase 15).
  * **Fix:** None required; verify `on_battery_result()` preserves this exact pattern in `audit_code`.

---

## Conclusion

**PASS.** `slice-01/plan.md` is grounded in live `v2.5.0` code, concise (`114` lines), completely traces all `40/40` `spec.md` IDs to real host unit tests and build/diff checks, introduces zero `-DUNIT_TEST` regressions, preserves `0` `__aeabi_d*` and version `2.5.0`, avoids scope creep into `slice-02`, and is ready for **Engineer (TDD implementation)**.
