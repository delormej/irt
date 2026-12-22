# Technical Plan: phase-15-battery-led-and-page52-sync - slice-01-battery-led-and-servo-sampling

## Context & Seams
* **References:**
  * [spec.md](spec.md), [backlog.md](../backlog.md), [answers.md](../answers.md) (Q1–Q5)
  * [SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md](../../../audits/SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md) (`SPEC-1`..`SPEC-5`)
  * No `okf/` directory exists in this repo; live `v2.5.0` sources and `firmware/AGENTS.md` serve as ground truth.
* **Affected Files (5 files, zero new production `.c` files):**
  * `firmware/emotion/libraries/battery.h` — self-contained `<stdbool.h>`/`<stdint.h>`, threshold/cap constants, updated `battery_status()` signature, `battery_led_action_t`, `battery_warning_led_step()`, `battery_warning_clear()`, `battery_defer_state_t`, `battery_defer_on_sensor_tick()`, `battery_defer_on_4hz_tick()`.
  * `firmware/emotion/libraries/battery.c` — `#ifndef UNIT_TEST` guards around hardware headers/driver (`9-118`, `166-224`); pure `battery_status()` hysteresis (keeping `float` & `* 255`), `battery_warning_led_step()`, `battery_defer_on_sensor_tick()`, `battery_defer_on_4hz_tick()`.
  * `firmware/emotion/main.c` — `m_battery_warning_active` (`volatile bool`), `m_battery_defer` (`battery_defer_state_t`), `set_front_led_override()`, updates to `ant_4hz_timeout_handler()`, `sensor_read_timeout_handler()`, `bike_power_init()`, `on_power_down()`, `on_button_pbsw()`, `on_bp_power_data()`, `on_charge_status()`, `on_battery_result()`, and moving boot `battery_read_start()` before `resistance_init()`.
  * `firmware/emotion_test/makefile` — add `-DUNIT_TEST` to `CFLAGS` and `../emotion/libraries/battery.c` to `SOURCES` (leaving all shared stub headers in `emotion_test/include/` untouched).
  * `firmware/emotion_test/libraries/test_battery.c` — retain existing 3 `ADC_RESULT_IN_MILLI_VOLTS` tests; add 7 CuTest functions exercising real `battery.c` production logic.
* **Key Architectural Decisions & `SPEC-1`..`SPEC-5` Mitigations:**
  1. **Single cohesive module via `#ifndef UNIT_TEST` (`battery.c`):** Follows `boot_diag.c:5` (`UNIT_TEST` convention); compiles pure `battery.c` directly on host with `-Wall` and zero fake `NRF_ADC`/`sd_nvic_*`/`nrf_delay.h` stubs or edits to `emotion_test/include/*`. Hardware driver sections inside `#ifndef UNIT_TEST` are compiled by ARM release & debug Docker builds.
  2. **Pure `battery_status()` keeping `float` & `* 255` (`INV-01..03`):**
     ```c
     #define BATTERY_NEW_MV          7900u
     #define BATTERY_GOOD_MV         7600u
     #define BATTERY_OK_MV           7300u
     #define BATTERY_OK_RECOVERY_MV  7350u
     #define BATTERY_CRITICAL_MV     6800u
     #define BATTERY_DEFER_MAX_TICKS 40u

     irt_battery_status_t battery_status(uint16_t millivolts, uint32_t operating_time, bool prior_warning);
     ```
     Preserve `float volts = millivolts / 1000.0f;` and `(uint8_t)((volts - status.coarse_volt) * 255);` verbatim (zero `__aeabi_d*` symbols). Threshold branch: `prior_warning ? (millivolts >= BATTERY_OK_RECOVERY_MV) : (millivolts > BATTERY_OK_MV)`.
  3. **Exact warning enum & `SPEC-2` volatile re-read (`SPEC-1`, `SPEC-2`, `INV-05`, `INV-07`):** Use only `BAT_LOW` / `BAT_CRITICAL` and `LED_BATT_LOW` / `LED_BATT_WARN` / `LED_BATT_CRITICAL` (no `BAT_WARN`). In `on_battery_result()`, snapshot `prior_warning = m_battery_warning_active`, barrier (`__asm__ volatile("" ::: "memory")`), call `battery_status(..., prior_warning)`, barrier, then call `battery_warning_led_step(status, coarse_volt, SHUTDOWN_VOLTS, peripheral_plugged_in(), &m_battery_warning_active)` which re-reads `*p_warning_active` directly (never reusing `prior_warning`). Because `GPIOTE_IRQn` runs at `APP_IRQ_PRIORITY_HIGH` (`app_gpiote.c:183`), `on_charge_status()` can preempt `on_battery_result()`: this barrier + re-read closes stale-flag reuse across `battery_status()`, while leaving the narrow pre-existing check-then-act window before `led_set()` untouched (do not refactor `app_gpiote` or wrap `led_set()` in critical regions in Phase 15).
  4. **Front-LED override ownership & `on_power_down()` (`SPEC-5`, `INV-06`):** Define `static void set_front_led_override(led_state_e state)` in `main.c` that calls `battery_warning_clear(&m_battery_warning_active); __asm__ volatile("" ::: "memory"); led_set(state);`. Route all 8 repeating front-LED override calls through it: `bike_power_init()` (`697`, `716`), `on_button_pbsw()` (`853`), `on_bp_power_data()` (`1284`, `1289`), `on_charge_status()` (`1486`, `1490`, `1494`). Clear `m_battery_warning_active` with barrier inside `on_power_down()` (`734-739`, sole caller of `peripheral_powerdown()`, avoiding `irt_peripheral.c` -> `main.c` coupling). Exclude non-repeating `LED_ID_BLINK` (`1343`, `irt_led.c:306-309`), fatal `LED_ERROR` (`188`, `196`), and back-LED-only states.
  5. **Servo-deferral helper & tick-40 semantics (`SPEC-3`, `SPEC-5`, `INV-09..11`):** `APP_TIMER_INIT(..., true)` (`main.c:646`) serializes `ant_4hz_timeout_handler()` and `sensor_read_timeout_handler()` in `app_sched_execute()` thread context (no ISR race on `m_battery_defer`). Place `battery_defer_on_4hz_tick(&m_battery_defer, pwm_is_moving())` **outside** the `if (calibration_is_active()) ... else ...` block (`main.c:550-567`) so active calibration cannot starve battery reads. 0-indexed tick `40` semantics: moving sensor tick sets `{ true, 0u }`; 4 Hz calls `#1..#40` increment `ticks` `0 -> 40` and return `false`; call `#41` (0-indexed tick `40`, `10.0–10.25 s`) sees `ticks >= 40`, resets `{ false, 0u }`, and returns `true` to call `battery_read_start()`.
  6. **Boot async ADC ordering (`INV-08`, `EC-07`, `SPEC-4`):** Move `battery_read_start()` from `main.c:1881` to immediately before `resistance_init()` (`main.c:1855`). `scheduler_init()` (`1803`), `peripheral_init()` (`1818`), and `s310_init()` (`1839`) are already complete; `USE_BATTERY_READ_PIN` is undefined (`board_irt_v2a1.h:11-12`). No busy-wait spin is needed: 8-bit ADC conversion (~20–68 µs) finishes well before `pwm_gpiote_init()` + `pwm_ppi_init()` (3 SVCs) + `pwm_timer_init()` + `resistance_level_set(0)` + initial `CC[0]` pulse delay (`PWM_PULSE_MIN = 699u` in `nrf_pwm.h:12`, pin starts `LOW` at `nrf_pwm.c:151`, typically `>= 1 ms` before rising edge). `app_sched_execute()` drains `on_battery_result()` at `1888`. (`AC-01` assumes `power_meter_ant_id == 0xFFFF`, else `bike_power_init()` at `1878` sets `LED_POWER_METER_SEARCH`.)

## Verification Commands
* **Host Unit Tests (CuTest in Docker):**
  `cd firmware && ./docker-build.sh test`
* **Clean Release Build + DFU `.zip`:**
  `cd firmware && ./docker-build.sh clean && ./docker-build.sh`
* **Release `.Map` / `__aeabi_d*` / Free RAM / `.bin` Ceiling Check:**
  `python3 -c 'import re; s=open("firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.Map").read(); h=int(re.search(r"0x([0-9a-f]+)\s+__HeapLimit\s*=",s).group(1),16); k=int(re.search(r"0x([0-9a-f]+)\s+__StackLimit\s*=",s).group(1),16); d=len(re.findall(r"__aeabi_d\w*",s)); print(f"free_ram={k-h} B, aeabi_d={d}"); assert d==0 and k>h' && test "$(stat -c %s firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.bin)" -lt 121856`
  *(Baseline `v2.5.0`: `free_ram=760 B`, `.bin=50,356 B`, `aeabi_d=0`; expect `<= 4 B` RAM delta and `< 121,856 B` DFU ceiling.)*
* **Debug Build Check (then restore release):**
  `cd firmware && ./docker-build.sh debug && ./docker-build.sh clean && ./docker-build.sh`
* **Static / Scope / Version Checks (repo root):**
  `grep -nE "SW_REVISION_(MAJ|MIN|BLD)" firmware/emotion/Makefile` (must remain `2 / 5 / 0`), plus `git status --short` (no edits under `firmware/nrf51sdk_7.2/`, `pwa/`, `cli/`, or pre-existing dirty/untracked files) and diff audit of `main.c` call sites (`battery_read_start`, `set_front_led_override`, `on_power_down`, `LED_ID_BLINK`, barriers).
* **Optional Hardware Smoke Test (post-build, if `#5680` available):** Not a slice gate (`backlog.md`, `answers.md` Q5); full smoke test runs in the final `2.5.1` release step.

## Requirements Traceability Matrix (RTM)
| Requirement ID | Verification (exact test files & test names or checks) |
| :--- | :--- |
| INV-01 | `test_battery.c::test_battery_status_thresholds_and_hysteresis` (explicit `prior_warning`, order-independent purity) |
| INV-02 | `test_battery.c::test_battery_status_thresholds_and_hysteresis` |
| INV-03 | `test_battery.c::test_battery_status_adc_boundaries_and_wire_encoding` (`* 255`, `resolution == 0`, `operating_time`) |
| INV-04 | `test_battery.c::test_battery_warning_led_critical_boundaries`, `main.c` diff check (`on_resistance_off`, `3000 ms`, `on_power_down(false)`, `peripheral_low_power_set()`) |
| INV-05 | `test_battery.c::test_battery_warning_led_latch_recovery_and_deadband`, `test_battery.c::test_battery_warning_led_critical_boundaries` |
| INV-06 | `test_battery.c::test_battery_warning_led_override_clear_and_plugged_in`, `main.c` diff check (`set_front_led_override` at 8 sites + `on_power_down()`; `LED_ID_BLINK` & back-LEDs excluded) |
| INV-07 | `main.c` diff check (`volatile bool m_battery_warning_active`, `__asm__ volatile("" ::: "memory")` before `battery_status()`, before `battery_warning_led_step()`, and inside `set_front_led_override()` / `on_power_down()`) |
| INV-08 | `main.c` diff check (`battery_read_start()` immediately before `resistance_init()` at `1855`, after `s310_init()` at `1839`; removed from `1881`) + ARM release/debug builds |
| INV-09 | `test_battery.c::test_battery_defer_idle_and_delayed_flush`, `main.c` diff check (`sensor_read_timeout_handler()`) |
| INV-10 | `test_battery.c::test_battery_defer_idle_and_delayed_flush`, `test_battery.c::test_battery_defer_starvation_cap_tick_40_and_retrigger`, `main.c` diff check (outside calibration `else`) |
| INV-11 | `main.c` diff check (`m_battery_start_ticks` and `temperature_read()` remain unconditional in `sensor_read_timeout_handler()`) |
| INV-12 | `./docker-build.sh test` running all 10 tests in `cu_getsuite_battery()` against compiled `battery.c` |
| AC-01 | `test_battery.c::test_battery_status_adc_boundaries_and_wire_encoding`, `test_battery.c::test_battery_warning_led_latch_recovery_and_deadband`, `main.c` boot-order diff check (`power_meter_ant_id == 0xFFFF` noted) |
| AC-02 | `test_battery.c::test_battery_warning_led_latch_recovery_and_deadband` (`ADC 206` → `BAT_LOW`, flag `true`, `BATT_LOW`) |
| AC-03 | `test_battery.c::test_battery_warning_led_latch_recovery_and_deadband` (`ADC 209` w/ flag `true` → `BAT_OK`, flag `false`, `POWER_ON`) |
| AC-04 | `test_battery.c::test_battery_warning_led_latch_recovery_and_deadband` (`ADC 207, 208` w/ flag `true` → stays `BAT_LOW`, flag `true`) |
| AC-05 | `test_battery.c::test_battery_warning_led_latch_recovery_and_deadband` (second `ADC 209` w/ flag `false` → `NONE`) |
| AC-06 | `test_battery.c::test_battery_warning_led_override_clear_and_plugged_in`, `main.c` diff check (`on_charge_status` + 5 PM sites) |
| AC-07 | `test_battery.c::test_battery_defer_idle_and_delayed_flush` |
| AC-08 | `test_battery.c::test_battery_defer_starvation_cap_tick_40_and_retrigger` (calls `#1..#40` defer, call `#41` / 0-indexed tick `40` fires) |
| AC-09 | `test_battery.c::test_battery_warning_led_critical_boundaries` (`ADC 169`, `coarse_volt == 5`) |
| AC-10 | All `Verification Commands` (`test`, clean release, `.Map`/RAM/`.bin`, debug + restore release, version `2.5.0`) |
| EC-01 | `test_battery.c::test_battery_status_adc_boundaries_and_wire_encoding` (ADCs `191, 192, 193, 206, 207, 208, 209`) |
| EC-02 | `test_battery.c::test_battery_status_thresholds_and_hysteresis` (`6800/6801`, `7300/7301`, `7349/7350`, `7600/7601`, `7900/7901`) |
| EC-03 | `main.c` diff check (8 repeating front-LED overrides cleared; `LED_ID_BLINK` and back-LED states excluded; `on_resistance_off()` only drives `LED_MODE_STANDARD`) |
| EC-04 | `test_battery.c::test_battery_warning_led_override_clear_and_plugged_in`, `main.c` diff check (`on_charge_status` barrier + re-read in `on_battery_result()`) |
| EC-05 | `test_battery.c::test_battery_warning_led_override_clear_and_plugged_in` (`plugged_in == true` leaves flag untouched, returns `NONE`) |
| EC-06 | `test_battery.c::test_battery_warning_led_critical_boundaries` (`ADC 169` shutdown vs `ADC 170..192` low-power warn; recovery LED boundary documented) |
| EC-07 | `main.c` boot-order diff check + design margin note (`~20–68 µs` ADC vs `>= 699 µs` `PWM_PULSE_MIN` first edge + 3 SVCs) |
| EC-08 | `test_battery.c::test_battery_defer_starvation_cap_tick_40_and_retrigger` (call `#41` / 0-indexed tick `40`) |
| EC-09 | `test_battery.c::test_battery_defer_starvation_cap_tick_40_and_retrigger` (re-trigger resets `ticks` to `0`, keeps `pending == true`) |
| EC-10 | `test_battery.c::test_battery_defer_idle_and_delayed_flush` + `test_battery_warning_led_override_clear_and_plugged_in` (deferral independent of `plugged_in`; LED suppressed while plugged in) |
| EC-11 | `test_battery.c::test_battery_defer_idle_and_delayed_flush` (zero-init state) + `main.c` diff check (`m_battery_warning_active = false`, `m_battery_defer = { false, 0u }`, cleared in `on_power_down()`) |
| C-01 | Release `.Map` RAM check (`__StackLimit - __HeapLimit`, baseline `760 B`) & `.bin < 121,856 B` (baseline `50,356 B`) |
| C-02 | Release `.Map` `__aeabi_d*` count `== 0` check |
| C-03 | `main.c` diff check (`volatile`, compiler barriers) |
| C-04 | `main.c` / `battery.c` diff check (no new `APP_ERROR_CHECK()` on transient/client paths) |
| C-05 | `main.c` diff check (no blocking loops, `nrf_delay_ms()`, or extra timers added; 40-tick cap preserved) |
| C-06 | `grep` check on `firmware/emotion/Makefile:93-95` (`2.5.0`) |
| C-07 | Docker `./docker-build.sh` verification commands + `git status --short` confirming protected paths untouched |

## TDD Tasks (Red -> Green -> Refactor)
- [x] **Task 1 (RED - Failing Tests & Host Seam):**
  * *Makefile seam:* In `firmware/emotion_test/makefile`, append `-DUNIT_TEST` to `CFLAGS` and `../emotion/libraries/battery.c` to `SOURCES`.
  * *Unit tests:* In `firmware/emotion_test/libraries/test_battery.c`, keep the 3 existing `ADC_RESULT_IN_MILLI_VOLTS` tests intact and add the 7 new tests named in the RTM (`test_battery_status_thresholds_and_hysteresis`, `test_battery_status_adc_boundaries_and_wire_encoding`, `test_battery_warning_led_latch_recovery_and_deadband`, `test_battery_warning_led_override_clear_and_plugged_in`, `test_battery_warning_led_critical_boundaries`, `test_battery_defer_idle_and_delayed_flush`, `test_battery_defer_starvation_cap_tick_40_and_retrigger`), registering all 7 in `cu_getsuite_battery()`.
  * *Red Gate:* Run `cd firmware && ./docker-build.sh test` and confirm failure (missing declarations/link errors for new APIs and changed `battery_status()` arity) before editing production code.
- [x] **Task 2 (GREEN - End-to-End Implementation):**
  * **`firmware/emotion/libraries/battery.h`:** Add `#include <stdbool.h>` and `#include <stdint.h>`; define `BATTERY_NEW_MV` (`7900u`), `BATTERY_GOOD_MV` (`7600u`), `BATTERY_OK_MV` (`7300u`), `BATTERY_OK_RECOVERY_MV` (`7350u`), `BATTERY_CRITICAL_MV` (`6800u`), `BATTERY_DEFER_MAX_TICKS` (`40u`); update `battery_status(uint16_t millivolts, uint32_t operating_time, bool prior_warning)`; declare `battery_led_action_t` (`NONE`, `POWER_ON`, `BATT_LOW`, `BATT_CRITICAL_SHUTDOWN`, `BATT_WARN_LOW_POWER`), `battery_warning_led_step(uint8_t status, uint8_t coarse_volt, uint8_t shutdown_volts, bool plugged_in, volatile bool *p_warning_active)`, `static inline void battery_warning_clear(volatile bool *p_warning_active)`, `battery_defer_state_t` (`bool pending; uint8_t ticks;`), `battery_defer_on_sensor_tick(battery_defer_state_t *p_state, bool servo_moving)`, and `battery_defer_on_4hz_tick(battery_defer_state_t *p_state, bool servo_moving)`.
  * **`firmware/emotion/libraries/battery.c`:** Wrap hardware headers (`9-19`), driver globals/ISR/`battery_read_start()` (`21-118`), and `battery_charge_*()`/`battery_init()` (`166-224`) in `#ifndef UNIT_TEST`. Update `battery_status()` with `prior_warning` hysteresis while leaving `float volts = millivolts / 1000.0f;` and `* 255` untouched. Implement `battery_warning_led_step()` (reads `*p_warning_active` directly; returns `NONE` without mutating flag if `plugged_in`; sets flag `true` on `BAT_LOW`/`BAT_CRITICAL`; clears flag and returns `POWER_ON` iff flag was `true` on `BAT_NEW`/`BAT_GOOD`/`BAT_OK`; leaves flag alone on `BAT_INVALID`/default), `battery_defer_on_sensor_tick()`, and `battery_defer_on_4hz_tick()` (0-indexed tick `40`: `ticks >= BATTERY_DEFER_MAX_TICKS`).
  * **`firmware/emotion/main.c`:**
    1. Add `static volatile bool m_battery_warning_active = false;` and `static battery_defer_state_t m_battery_defer = { false, 0u };`.
    2. Add `static void set_front_led_override(led_state_e state)` (`battery_warning_clear` + `__asm__ volatile("" ::: "memory")` + `led_set(state)`).
    3. Replace `led_set(...)` with `set_front_led_override(...)` at `bike_power_init()` (`697`, `716`), `on_button_pbsw()` (`853`), `on_bp_power_data()` (`1284`, `1289`), and `on_charge_status()` (`1486`, `1490`, `1494`). Leave `LED_ID_BLINK` (`1343`), `LED_ERROR` (`188`, `196`), and back-LED calls untouched.
    4. In `on_power_down()` (`734-739`), call `battery_warning_clear(&m_battery_warning_active); __asm__ volatile("" ::: "memory");` before `peripheral_powerdown(accelerometer_wake_disable)`.
    5. In `ant_4hz_timeout_handler()`, immediately **after** the `if (calibration_is_active()) { ... } else { ... }` block (`~567`), call `if (battery_defer_on_4hz_tick(&m_battery_defer, pwm_is_moving())) { battery_read_start(); }`.
    6. In `sensor_read_timeout_handler()` (`586-598`), keep `m_battery_start_ticks` and `temperature_read()` unconditional; gate `battery_read_start()` on `battery_defer_on_sensor_tick(&m_battery_defer, pwm_is_moving())`.
    7. In `on_battery_result()` (`1502-1555`), read `prior_warning = m_battery_warning_active`, barrier, call `battery_status(battery_level, m_battery_start_ticks, prior_warning)`, barrier, call `battery_warning_led_step(..., SHUTDOWN_VOLTS, peripheral_plugged_in(), &m_battery_warning_active)`, and switch on the returned action (`BATT_LOW`, `BATT_CRITICAL_SHUTDOWN` with `on_resistance_off()` + `LED_BATT_CRITICAL` + `nrf_delay_ms(3000)` + `on_power_down(false)`, `BATT_WARN_LOW_POWER` with `on_resistance_off()` + `LED_BATT_WARN` + `peripheral_low_power_set()`, `POWER_ON`, `NONE`).
    8. Move `battery_read_start()` from `main.c:1881` to immediately before `resistance_init()` (`main.c:1855`).
    9. Keep `firmware/emotion/Makefile` at `2.5.0`.
- [x] **Task 3 (REFACTOR & VERIFY):**
  * Confirm `-Wall` produces zero new warnings in host `gcc` and ARM builds; confirm diff stays strictly within the 5 affected files.
  * Run every command in `Verification Commands` (`test`, clean release, `.Map`/`__aeabi_d*`/free RAM/`.bin`, debug + restore release, version/status/diff audits) and confirm 100% pass (`162/162` CuTest tests).

## Blockers
*None.*
