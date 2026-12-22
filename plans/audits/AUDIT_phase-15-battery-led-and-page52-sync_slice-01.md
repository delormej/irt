# Code Audit: phase-15-battery-led-and-page52-sync - slice-01-battery-led-and-servo-sampling

**Overall: PASS** *(0 blocking defects; 4 non-blocking notes)*  
**Audited Working Tree:** `v2.5.0` (`firmware/emotion/Makefile:93-95`, 5 slice-01 files modified: `539 insertions(+), 60 deletions(-)`)  
**Audited Against:** [spec.md](../active/phase-15-battery-led-and-page52-sync/slice-01-battery-led-and-servo-sampling/spec.md), [plan.md](../active/phase-15-battery-led-and-page52-sync/slice-01-battery-led-and-servo-sampling/plan.md), [backlog.md](../active/phase-15-battery-led-and-page52-sync/backlog.md), [answers.md](../active/phase-15-battery-led-and-page52-sync/answers.md), [PLAN_AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md](PLAN_AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md), and [firmware/AGENTS.md](../../firmware/AGENTS.md).

---

## Live Verification Summary

| Check | Result | Output / Evidence |
| :--- | :--- | :--- |
| **CuTest Suite** (`cd firmware && ./docker-build.sh test`) | PASS | Exit `0`; **`162/162`** passed (`105 + 8 + 12 + 19 + 16 + 1 + 1`); `test.exe` (`16:07:46`) newer than `test_battery.c` / `makefile` (`16:06:48`) and `battery.{c,h}` (`16:07:41`); `cu_getsuite_battery()` registered in `test.c:32` with all 10 tests (`3` existing + `7` new). |
| **Host `-Wall` Syntax Check** (`gcc -fsyntax-only -Wall -DUNIT_TEST` in `irt-firmware-builder`) | PASS | Exit `0`; zero warnings on `../emotion/libraries/battery.c` and `libraries/test_battery.c`. |
| **Release Artifacts** (`firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.{Map,bin,zip}`) | PASS | All timestamps `2026-12-22 16:08:34` (newer than all 5 edited source files). `arm-none-eabi-size`: `text=50236, data=324, bss=3412` (`text + data = 50,560 B` == `.bin`). `arm-none-eabi-readelf -S`: only `.debug_frame` (no `.debug_info`/`.debug_line`). `.Map` has zero `debug_log` / `simple_uart_putstring` / `_printf_float` / `app_error_handler_bare` symbols → confirmed release build. `.zip` (`51,063 B`) contains `application.bin` (`50,560 B`, CRC32 `0x019e569e` == `.bin`), `application.dat` (`20 B`), and `manifest.json` (`147 B`). |
| **RAM / DFU / Soft-Float Budgets** | PASS | `__HeapLimit=0x20003488`, `__StackLimit=0x20003780`, **`free_ram=760 B`** (`0 B` delta vs `v2.5.0` baseline; `m_battery_warning_active` at `0x20002f89` and `m_battery_defer` at `0x20003175` fit inside existing `.bss` alignment padding below `__HeapBase=0x20003288`, `__bss_end__=0x20003284`). **`bin_size=50,560 B`** (`+204 B` vs `50,356 B` baseline, **`71,296 B`** headroom under `121,856 B` DFU ceiling). **`__aeabi_d*` count = `0`**. |
| **Debug Build** (`./docker-build.sh debug`) | NOTE | Not re-run during this audit pass (honoring instruction not to run `clean` unnecessarily / overwrite verified release `_build/`). Static diff review confirms `#ifndef UNIT_TEST` guards leave `BY_LOG` and all debug-only paths untouched and introduce zero `LOG()` calls in `main.c` or `battery.c` pure helpers. |
| **Scope, Version & Protected Paths** | PASS | `firmware/emotion/Makefile:93-95` remains `2 / 5 / 0`. `git status --short` shows only the 5 slice-01 files plus pre-existing dirty/untracked files (`data/README.md`, `docs/case-cad/irt-case-v2-behind-plate.scad`, `cli/scripts/analyze_small_mag_ride.py`, `plans/research/phase-13b-small-mag-ride-analysis.md`) and `plans/active/` + `plans/audits/{SPEC,PLAN}_AUDIT_*`. Zero changes to `firmware/nrf51sdk_7.2/`, `firmware/emotion/Makefile`, `pwa/`, or `cli/`. |

*(Note: Repo stores audit files under `plans/audits/` plural; no stray `plans/audit/` directory was created.)*

---

## Cortex-M0 `-Os -flto` Disassembly Spot-Check

Verified directly on `firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.elf`:

* **`on_battery_result` (`0x24eb8`):**
  * `24ebe`: reads `m_battery_warning_active` (`0x20002f89`) into `[sp, #0]` before `battery_status()`.
  * `24ecc..24ef2`: single-precision float only (`__aeabi_i2f`, `__aeabi_fdiv` `1000.0f` / `0x447a0000`, `__aeabi_f2uiz`, `__aeabi_fsub`, `__aeabi_fmul` `255.0f` / `0x437f0000`, `__aeabi_f2uiz`).
  * `24efe..24f22`, `24f72`: exact thresholds `0x1edc` (`7900`), `0x1db0` (`7600`), `0x1cb5` (`7349` → `mv >= 7350` when `prior_warning != 0`), `0x1c84` (`7300` → `mv > 7300` when `prior_warning == 0`), `0x1a90` (`6800`).
  * `24f4e..24f5a`: returns immediately when `peripheral_plugged_in()` is true without mutating `m_battery_warning_active`.
  * `24fa2`: **`ldrb r3, [r5, #1]`** genuinely re-reads `m_battery_warning_active` from RAM after `battery_status()` on healthy status (does **not** reuse `[sp, #0]`); clears to `0` and calls `led_set(1)` (`LED_POWER_ON`) iff non-zero.
  * `24f76..24f7c`: `BAT_LOW` sets flag `1` and calls `led_set(2)` (`LED_BATT_LOW`).
  * `24f82..24fc6`: `BAT_CRITICAL` sets flag `1`; `coarse_volt <= 5` calls `on_resistance_off()`, `led_set(4)` (`LED_BATT_CRITICAL`), `nrf_delay_ms(3000)` (`0xbb8`), `on_power_down(0)`; else calls `on_resistance_off()`, `led_set(3)` (`LED_BATT_WARN`), `peripheral_low_power_set()`.
* **`set_front_led_override` (`0x269a4`):** `strb r2, [r3, #0]` (`0` → `0x20002f89`) strictly precedes `bl 234ac <led_set>`.
* **`on_power_down` (`0x268d2`):** `2692e..26932` clears `0x20002f89` to `0` strictly before `peripheral_low_power_set` (`2693e`) and `led_set(0)` (`LED_POWER_OFF`, `26944`).
* **`sensor_read_timeout_handler` (`0x2687c`):** unconditionally increments `m_battery_start_ticks` (`0x20003f80`, `+8`), calls `pwm_is_moving()`, sets `{1, 0}` and skips ADC when moving (or `{0, 0}` and calls `battery_read_start()` when idle), and unconditionally calls `temperature_read()`.
* **`ant_4hz_timeout_handler` (`0x1f144..0x1f168`, `0x1fd10`):** runs outside calibration branch with zero prior early returns; `cmp r2, #39; bhi.n 1f15e` (`ticks >= 40`) clears `{0, 0}` and calls `battery_read_start()`, else increments `ticks` (note: `-Os -flto` hoists pure `volatile`-read `pwm_is_moving()` ahead of `pending` check, zero side effects; `1f15a`/`1fd14` uses Thumb-1 long `bl` tail-merge, valid since `lr` is saved on entry and not reused).
* **`main` (`0x1e7be`):** calls `battery_read_start()` immediately before inlined `resistance_init()` (`memset(..., 0, 32)` at `0x1e7d6`).

---

## Requirements Traceability Matrix (RTM) — Row-by-Row Evidence

| ID | Status | Code Evidence | Test / Verification Evidence |
| :--- | :--- | :--- | :--- |
| INV-01 | Pass | `battery.h:96`, `battery.c:124-164` (`bool prior_warning`, no global state) | `test_battery.c:59-91::test_battery_status_thresholds_and_hysteresis` (`s_again` purity check) |
| INV-02 | Pass | `battery.h:17-21`, `battery.c:138-161` + ELF `24efe..24f22` | `test_battery.c:59-91::test_battery_status_thresholds_and_hysteresis` |
| INV-03 | Pass | `battery.c:128-133` (`float`, `* 255`, `resolution = 0`, `operating_time`) + ELF `24ecc..24ef2` | `test_battery.c:93-138::test_battery_status_adc_boundaries_and_wire_encoding` *(see `[CODE-1]`)* |
| INV-04 | Pass | `battery.c:185-189`, `main.c:1553-1580` | `test_battery.c:231-271::test_battery_warning_led_critical_boundaries` + ELF `24f8e..24fc6` |
| INV-05 | Pass | `battery.c:168-204`, `main.c:1548-1588` | `test_battery.c:140-200::test_battery_warning_led_latch_recovery_and_deadband`, `test_battery_warning_led_critical_boundaries` |
| INV-06 | Pass | `main.c:684-689` (`set_front_led_override`), 8 sites (`717,736,875,1306,1311,1508,1512,1516`), `main.c:758-759` (`on_power_down`); `LED_ID_BLINK` (`1365`), `LED_ERROR` (`190,198`), back-LEDs untouched | `test_battery.c:202-229::test_battery_warning_led_override_clear_and_plugged_in` + full `led_set(` grep audit |
| INV-07 | Pass | `main.c:121` (`volatile bool`), barriers at `687,759,1530,1535` | ELF `24fa2: ldrb r3, [r5, #1]` (re-reads RAM); `269aa`/`26932` store `0` before `led_set`/`peripheral_low_power_set` |
| INV-08 | Pass | `main.c:1889` before `resistance_init()` (`1892`), after `scheduler_init()` (`1837`), `peripheral_init()` (`1852`), `s310_init()` (`1873`); removed post-`bike_power_init()` | ELF `1e7be: bl battery_read_start` before inlined `resistance_init()` |
| INV-09 | Pass | `battery.c:209-226`, `main.c:600-603` | `test_battery.c:273-313::test_battery_defer_idle_and_delayed_flush` |
| INV-10 | Pass | `battery.c:229-245`, `main.c:572-575` (outside `if (calibration_is_active()) ... else ...`, no prior `return`) | `test_battery.c:273-313::test_battery_defer_idle_and_delayed_flush`, `315-353::test_battery_defer_starvation_cap_tick_40_and_retrigger` |
| INV-11 | Pass | `main.c:597` (`m_battery_start_ticks`), `606` (`temperature_read()`) | ELF `26880..26884`, `2689a..268a0` |
| INV-12 | Pass | `emotion_test/makefile:2,45` (`-DUNIT_TEST`, `../emotion/libraries/battery.c`), `battery.c:9,120,247,311` | `./docker-build.sh test` (`162/162` passed, `10` battery tests in `test.c:32`) |
| AC-01 | Pass | `main.c:1889,1892`, `battery.c:124-204` | `test_battery_status_adc_boundaries_and_wire_encoding`, `test_battery_warning_led_latch_recovery_and_deadband` (`ADC 209` → `BAT_OK`, `NONE`) |
| AC-02 | Pass | `battery.c:155,181-183`, `main.c:1548-1551` | `test_battery_warning_led_latch_recovery_and_deadband` (`ADC 206` → `BAT_LOW`, flag `true`, `BATTERY_LED_LOW`) |
| AC-03 | Pass | `battery.c:139,193-198`, `main.c:1582-1584` | `test_battery_warning_led_latch_recovery_and_deadband` (`ADC 209` w/ flag `true` → `BAT_OK`, flag `false`, `BATTERY_LED_POWER_ON`) |
| AC-04 | Pass | `battery.c:138-140,155,181-183` | `test_battery_warning_led_latch_recovery_and_deadband` (`ADC 207, 208` w/ flag `true` → `BAT_LOW`, flag `true`) |
| AC-05 | Pass | `battery.c:194-199` | `test_battery_warning_led_latch_recovery_and_deadband` (second `ADC 209` w/ flag `false` → `BATTERY_LED_NONE`) |
| AC-06 | Pass | `main.c:684-689,717,736,875,1306,1311,1508,1512,1516` | `test_battery_warning_led_override_clear_and_plugged_in` + `main.c` grep audit |
| AC-07 | Pass | `battery.c:209-245`, `main.c:572-575,600-603` | `test_battery_defer_idle_and_delayed_flush` |
| AC-08 | Pass | `battery.h:22` (`40u`), `battery.c:236-241` | `test_battery_defer_starvation_cap_tick_40_and_retrigger` (calls `#1..#40` defer, call `#41` / 0-indexed tick `40` fires) |
| AC-09 | Pass | `battery.c:185-189`, `main.c:1553-1565` | `test_battery_warning_led_critical_boundaries` (`ADC 169` → `5962 mV`, `coarse_volt == 5`, `BATTERY_LED_CRITICAL_SHUTDOWN`) |
| AC-10 | Pass | All 5 files + `emotion/Makefile:93-95` (`2.5.0`) | CuTest `162/162`, release `.Map`/`.bin`/`.zip` checks (`debug` note above) |
| EC-01 | Pass | `battery.c:138-161` | `test_battery_status_adc_boundaries_and_wire_encoding` (ADCs `191,192,193,206,207,208,209` literal mV & status checks) |
| EC-02 | Pass | `battery.c:138-161` | `test_battery_status_thresholds_and_hysteresis` (`6800/6801`, `7300/7301`, `7349/7350`, `7600/7601`, `7900/7901`) |
| EC-03 | Pass | `main.c:717,736,875,1306,1311,1508,1512,1516`; `774` (`LED_MODE_STANDARD` back-LED), `1365` (`LED_ID_BLINK`) | Full `led_set(` grep audit across `firmware/emotion/` |
| EC-04 | Pass | `main.c:1501-1518,1529-1545` + `irt_peripheral.c:66,77` | `test_battery_warning_led_override_clear_and_plugged_in` + ELF `24fa2`, `269aa` |
| EC-05 | Pass | `battery.c:174-177`, `main.c:1544` | `test_battery_warning_led_override_clear_and_plugged_in` (`plugged_in == true` suppresses actions without mutating flag) |
| EC-06 | Pass | `battery.c:185-189`, `main.c:1553-1580` | `test_battery_warning_led_critical_boundaries` (`ADC 169` shutdown vs `170,192` low-power warn; recovery clears flag & emits `POWER_ON`) |
| EC-07 | Pass | `main.c:1889,1892` (after `peripheral_init()`/`s310_init()`, before `resistance_init()`) | `PLAN_AUDIT` check #6 + ELF `1e7be` (`~20 µs` 8-bit ADC vs `>= 699 µs` `PWM_PULSE_MIN` first edge + 3 SVCs) |
| EC-08 | Pass | `battery.c:229-245`, `nrf_pwm.c:296-299` | `test_battery_defer_starvation_cap_tick_40_and_retrigger` |
| EC-09 | Pass | `battery.c:216-221` | `test_battery_defer_starvation_cap_tick_40_and_retrigger` (re-trigger at tick `25` resets to `0`, keeps `pending == true`) |
| EC-10 | Pass | `battery.c:174-177,209-245` | `test_battery_defer_idle_and_delayed_flush` + `test_battery_warning_led_override_clear_and_plugged_in` |
| EC-11 | Pass | `main.c:121-122,758-759` | `test_battery_defer_idle_and_delayed_flush` (zero-init) + ELF `26932` (`on_power_down` clears `0x20002f89`) |
| C-01 | Pass | `firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.{Map,bin}` | `free_ram=760 B` (`0 B` delta), `.bin=50,560 B` (`< 121,856 B`) |
| C-02 | Pass | `battery.c:128-131` (single-precision `float`) | `.Map` `__aeabi_d*` count = `0` |
| C-03 | Pass | `main.c:121,687,759,1530,1535`; `nrf_pwm.c:57-64` (`volatile`) | ELF disassembly verified |
| C-04 | Pass | Diff grep | Zero new `APP_ERROR_CHECK()` calls in diff |
| C-05 | Pass | `main.c:572-575,600-603`, `battery.c:209-245` | Zero new blocking loops, `nrf_delay_ms()`, or timers (only moved existing `nrf_delay_ms(3000)`) |
| C-06 | Pass | `firmware/emotion/Makefile:93-95` | `SW_REVISION_MAJ=2`, `MIN=5`, `BLD=0` |
| C-07 | Pass | `git status --short`, `git diff --stat -- firmware/` | `./docker-build.sh test` passed; protected paths untouched |

---

## Anti-Shortcut Scan

* **`TODO` / `FIXME` / `HACK` added:** None (`git diff` grep returned zero hits).
* **Placeholder bodies / unwired code / mock URLs:** None; all new helpers in `battery.c` are wired into `main.c` and compiled directly into host CuTest.
* **Skipped or tautological tests:** None; all 10 CuTest functions ran and passed (`test_battery_status_adc_boundaries_and_wire_encoding` has one minor mirror-formula assertion noted below).
* **Swallowed errors / new `APP_ERROR_CHECK()` / new `nrf_delay_ms()`:** None (line `1563` moves pre-existing `nrf_delay_ms(3000)` unchanged).
* **Forbidden / out-of-slice edits or scratch files:** None.

---

## Findings

### Blocking Defects (`CODE` / `PLAN` / `SPEC`)
*None.*

### Non-Blocking Notes

* **`[CODE-1]` Minor mirror-formula assertion for `fractional_volt` in `test_battery.c`**
  * **Where:** `firmware/emotion_test/libraries/test_battery.c:123-124`.
  * **Observation:** `expected_frac` is computed with the same `float volts = mv / 1000.0f; (uint8_t)((volts - cases[i].expected_coarse) * 255);` formula as `battery.c:128-131` rather than literal expected bytes (`187, 196, 206, 68, 77, 85, 94`). All other fields (`expected_mv`, `expected_coarse`, `resolution == 0`, `operating_time`, `status`) use literal hardcoded expectations, and the `* 255` factor matches production verbatim (`answers.md` Q3).
  * **Optional Fix:** Hardcode the 7 expected `fractional_volt` bytes if touching `test_battery.c` again.

* **`[CODE-2]` Untested defensive `NULL` and `BAT_NEW`/`BAT_GOOD`-when-clear branches**
  * **Where:** `battery.h:107-113`, `battery.c:174,211,231`, `test_battery.c`.
  * **Observation:** Defensive `NULL` guards in `battery_warning_clear()`, `battery_warning_led_step()`, `battery_defer_on_sensor_tick()`, and `battery_defer_on_4hz_tick()`, as well as `BAT_NEW`/`BAT_GOOD` with `warning_active == false`, are not directly asserted in CuTest. All share simple, clearly correct code paths (`default`/`if` fall-through).

* **`[PLAN-NOTE-1]` Pre-existing `APP_IRQ_PRIORITY_HIGH` check-then-act window unchanged (`SPEC-2` / `[PLAN-5]`)**
  * **Where:** `main.c:1541-1588`.
  * **Observation:** Barriers + volatile re-read at `24fa2` close stale-flag reuse across `battery_status()`. The narrower pre-existing window where `on_charge_status()` (`GPIOTE_IRQn`) preempts *between* `battery_warning_led_step()` updating `m_battery_warning_active` and `main.c` calling `led_set(...)` remains intentionally out of scope per `plan.md:25` and `PLAN_AUDIT` `[PLAN-5]`.

* **`[VERIFY-NOTE-1]` Debug build not re-run during audit pass**
  * **Where:** `plan.md` Verification Commands (`./docker-build.sh debug`).
  * **Observation:** Per caller instructions not to run `clean` unnecessarily / overwrite verified release `_build/` artifacts, this audit verified the existing release `.Map`/`.bin`/`.zip` (`16:08:34`) directly and re-ran `./docker-build.sh test` + `-Wall` syntax check without re-running `debug`. Re-run `debug` (followed by `clean && release`) during the final `v2.5.1` release gate (`answers.md` Q5).

---

## Conclusion

**PASS.** `slice-01-battery-led-and-servo-sampling` conforms to all `40/40` requirements (`INV-01..12`, `AC-01..10`, `EC-01..11`, `C-01..07`), verified directly in host CuTest (`162/162`), `-Wall` syntax check, release `.Map`/`.bin`/`.zip` (`50,560 B`, `760 B` free RAM, `0` `__aeabi_d*`, version `2.5.0`), and Cortex-M0 `-Os -flto` disassembly. Zero blocking defects; ready to proceed to `slice-02-ant-page52-sync` (or commit `slice-01` first per workflow).
