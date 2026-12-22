# Spec Audit: phase-15-battery-led-and-page52-sync - slice-01-battery-led-and-servo-sampling

**Overall: PASS** *(0 blocking defects; 5 non-blocking `SPEC` notes + 2 non-blocking `BACKLOG` staleness notes)*  
**Audited Baseline:** `v2.5.0` (`firmware/emotion/Makefile:93-95`, `.bin` `50,356 B`, free RAM `760 B` [`0x20003780 - 0x20003488`], `0` `__aeabi_d*` symbols)  
**Target Spec:** [spec.md](../active/phase-15-battery-led-and-page52-sync/slice-01-battery-led-and-servo-sampling/spec.md) (`87` lines; `<= 300` limit)  
**Inputs Cross-Checked:** [backlog.md](../active/phase-15-battery-led-and-page52-sync/backlog.md), [answers.md](../active/phase-15-battery-led-and-page52-sync/answers.md), [phase-15-battery-led-and-page52-sync.md](../phases/phase-15-battery-led-and-page52-sync.md), live `v2.5.0` sources under `firmware/emotion/`, `firmware/emotion_test/`, and `firmware/nrf51sdk_7.2/` (read-only verification).

---

## Audit Check Table

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | **Line Count & Structure** | PASS | `spec.md` is `87` lines (`<= 300`); `backlog.md` `54` lines; `answers.md` `29` lines. |
| 2 | **Backlog Coverage & Vertical Slice Split** | PASS | Full Phase 15 scope maps across 2 single-capability vertical slices (`slice-01-battery-led-and-servo-sampling`, `slice-02-ant-page52-sync`). No orphans, no horizontal splits, no `pwa/`/`cli/`/`nrf51sdk_7.2/` edits. (No `okf/` directory exists in this repo.) |
| 3 | **Settled Decisions (`answers.md` Q1–Q5)** | PASS | Q1 (`≥ 7350 mV`, `ADC ≥ 209`): `INV-02`, `AC-03`, `AC-04`, `EC-01`, `EC-02`. Q2 (inside `battery_status()` with prior-warning bool): `INV-01`, `INV-02`. Q3 (`* 255` unchanged, `slice-02` out of scope): Scope Boundaries, `INV-03`. Q4 (no 2-sample `BAT_CRITICAL` confirmation): `INV-04`, `AC-09`. Q5 (keep `2.5.0` until after both slices): Scope Boundaries, `AC-10`, `C-06`. |
| 4 | **ID Uniqueness, Provenance & Testability** | PASS | 40 unique sequential IDs: `INV-01`..`INV-12`, `AC-01`..`AC-10`, `EC-01`..`EC-11`, `C-01`..`C-07`. Every `INV-` cites live sources, `answers.md`, `backlog.md`, or the Phase 15 source plan. Host testability (`INV-12`) cleanly targets pure hysteresis, LED-transition, and deferral logic. |
| 5 | **Call-Site Audit & Front-LED Ownership** | PASS | Verified all `battery_status()` matches (declaration `battery.h:71`, definition `battery.c:122-158`, sole runtime caller `main.c:1507`), both `battery_read_start()` callers (`main.c:592`, `main.c:1881`), and all `27` `led_set(` call sites across `firmware/emotion/`. Every repeating front-LED override is accounted for (`INV-06`, `EC-03`); `LED_ID_BLINK` (`irt_led.c:306-309`) is correctly excluded. |
| 6 | **Hysteresis Deadband & ADC Quantization Math** | PASS | Verified `ADC_RESULT_IN_MILLI_VOLTS(adc)` (`battery.h:27-28`) in Python for all cited counts: `169 → 5962 mV (coarse=5)`, `170 → 6000 mV (coarse=6)`, `191 → 6735 mV`, `192 → 6772 mV`, `193 → 6810 mV`, `206 → 7267 mV`, `207 → 7305 mV`, `208 → 7335 mV`, `209 → 7372 mV`. All `EC-01` / `EC-02` thresholds and outcomes are exact. |
| 7 | **ISR / Scheduler Concurrency (`-Os -flto`)** | PASS *(with `[SPEC-2]` note)* | Confirmed `Makefile.common:73` uses `-Os -flto`; `APP_TIMER_INIT(..., true)` (`main.c:646`) serializes `ant_4hz_timeout_handler()` and `sensor_read_timeout_handler()` in `app_sched_execute()` thread context; `app_gpiote_init()` sets `GPIOTE_IRQn` to `APP_IRQ_PRIORITY_HIGH` (`app_gpiote.c:183`), so `on_charge_status()` preempts `on_battery_result()`; `nrf_pwm.c:57-64` fields read by `pwm_is_moving()` (`296-299`) are already `volatile`. |
| 8 | **Cited Line Numbers (`spec.md` vs `v2.5.0`)** | PASS *(with minor notes)* | All `spec.md` citations verified exact except `irt_peripheral.c:60-67` (starts at `59`) and `main.c:586-597` (closing brace at `598`). `backlog.md` has broader line-map drift (`[BACKLOG-1]`). |
| 9 | **Scope Isolation & Version Gate** | PASS | Zero scope creep into `slice-02` (`fec_req_queue.c`, `ant_fec.c`), `* 255` encoding, `pwa/`, `cli/`, `nrf51sdk_7.2/`, or premature version bump (`firmware/emotion/Makefile:93-95` remains `2.5.0`). Protected dirty/untracked files verified untouched. |

---

## Verified Call-Site & Artifact Spot-Checks

* **`battery_status()` / `battery_read_start()`:** Sole runtime call to `battery_status()` is `main.c:1507`. `battery_read_start()` is called only at `main.c:592` (`sensor_read_timeout_handler()`) and `main.c:1881` (`main()`). Other hits (`irt_common.h:100,107,166`, `main.c:1512,1526,1533,1544`, `ant_fec.c:497,513,537,1169`, `emotion_test/ant_fec/test_ant_fec.c:793-797`, and string literal `"battery_status"` in `emotion_test/services/test_ant_fec.c:24`) are the struct/field or string, not function calls.
* **All `27` `led_set(` calls across `firmware/emotion/`:**
  * *Sets warning (`INV-05`):* `main.c:1516` (`LED_BATT_LOW`), `1529` (`LED_BATT_CRITICAL`), `1540` (`LED_BATT_WARN`).
  * *Clears warning (`INV-06`):* `main.c:1486,1490,1494` (`on_charge_status`), `main.c:697` (`LED_POWER_METER_SEARCH`), `main.c:853,1284` (`LED_POWER_METER_FOUND`), `main.c:716,1289` (`LED_POWER_METER_SEARCH_TIMEOUT`), `irt_peripheral.c:255` (`LED_POWER_OFF` via `on_power_down()` at `main.c:738`, sole caller).
  * *Boot only (flag starts `false`):* `irt_peripheral.c:324` (`LED_POWER_ON`).
  * *Fatal halt/reset:* `main.c:188,196` (`LED_ERROR`).
  * *Non-repeating front/back (must NOT clear):* `main.c:1343` (`LED_ID_BLINK`, `irt_led.c:306-309`).
  * *Back LED only (must NOT clear):* `irt_led.c:266,270`; `main.c:441,752,768,773,925,932,958,963,1559`.
* **ADC table verification (`ADC_RESULT_IN_MILLI_VOLTS(adc)`):**
  * `169 → 5962 mV` (`coarse=5`, `frac=245`), `170 → 6000 mV` (`coarse=6`, `frac=0`), `191 → 6735 mV`, `192 → 6772 mV`, `193 → 6810 mV`, `206 → 7267 mV`, `207 → 7305 mV`, `208 → 7335 mV`, `209 → 7372 mV` (`coarse=7`, `frac=94`, PWA `7.3672 V` → `7.37V`).
* **Boot ordering sanity (`main.c:1817-1888`):** Moving `battery_read_start()` before `resistance_init()` (`main.c:1854`) leaves `scheduler_init()`, `peripheral_init()` (`battery_init()`), and `s310_init()` (`sd_nvic_*`) completed first; `ble_ant_start()` and `application_timers_start()` have not started yet, so `SCHED_QUEUE_SIZE = 16` (`main.c:82`) has ample headroom during the `60 ms` NCT75 wait (`main.c:1868`), and `mp_resistance_state` is initialized before `app_sched_execute()` (`main.c:1888`) drains `on_battery_result()`.
* **Live `v2.5.0` artifacts:** `firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.bin` = `50,356 B`; `IRT_V2_REV_A1_C_2_5_0.Map` `__StackLimit (0x20003780) - __HeapLimit (0x20003488) = 760 B`; `grep -c "__aeabi_d"` = `0`.
* **Host-test harness observation:** `firmware/emotion_test/makefile` does not currently compile `firmware/emotion/libraries/battery.c` (`test_battery.c` only includes `battery.h` for `ADC_RESULT_IN_MILLI_VOLTS`). Architect should choose the cleanest host-testable seam in `plan.md` (consistent with `INV-12`).
* **Pre-existing `git status --short`:** Only `data/README.md`, `docs/case-cad/irt-case-v2-behind-plate.scad`, `cli/scripts/analyze_small_mag_ride.py`, `plans/research/phase-13b-small-mag-ride-analysis.md`, and untracked `plans/active/` — zero unintended edits.

---

## Non-Blocking Findings

### `SPEC` Findings (Non-Blocking Polish / Notes for `plan.md`)

* **`[SPEC-1]` Minor enum name typo in `INV-05`**
  * **Where:** `spec.md:27` (`INV-05`)
  * **Problem:** First sentence writes ``(`BAT_LOW`, `BAT_WARN`, or `BAT_CRITICAL`)``; `BAT_WARN` does not exist in `irt_battery_level_t` (`firmware/emotion/libraries/battery.h:56-64`).
  * **Evidence:** The next bullet in `INV-05` correctly writes ``(`LED_BATT_LOW` / `LED_BATT_WARN` / `LED_BATT_CRITICAL`)``.
  * **Fix:** Replace `BAT_LOW`, `BAT_WARN`, `BAT_CRITICAL` in line 27's parenthetical with `LED_BATT_LOW`, `LED_BATT_WARN`, `LED_BATT_CRITICAL` (optional polish).

* **`[SPEC-2]` `on_battery_result()` volatile re-read & `APP_IRQ_PRIORITY_HIGH` TOCTOU detail**
  * **Where:** `spec.md:27-30,37` (`INV-05`, `INV-07`)
  * **Problem:** Because `GPIOTE_IRQn` runs at `APP_IRQ_PRIORITY_HIGH` (`app_gpiote.c:183`), `on_charge_status()` can preempt `on_battery_result()` between reading `prior_warning` (passed to `battery_status()`) and evaluating the healthy-recovery branch. If `on_battery_result()` reused the cached `prior_warning` local instead of re-reading the `volatile` warning flag after `battery_status()`, a concurrent `on_charge_status()` clearing the flag could be overwritten by `led_set(LED_POWER_ON)`. A narrower pre-existing check-then-act window also remains between checking the flag (or `!peripheral_plugged_in()`) and calling `led_set()`, because `led_set()` itself is invoked from `APP_IRQ_PRIORITY_HIGH` `on_charge_status()`.
  * **Evidence:** `app_gpiote.c:183`, `irt_peripheral.c:66,77`, `main.c:1479-1497,1507-1554`.
  * **Fix:** In `plan.md`, explicitly re-read the `volatile` warning flag (with compiler barrier) in the healthy-recovery guard rather than reusing `prior_warning`, and keep `led_set()` scope unchanged (do not pull `app_gpiote` refactoring into Phase 15).

* **`[SPEC-3]` `AC-08` / `EC-08` 0-indexed tick-40 wording**
  * **Where:** `spec.md:52,75` (`AC-08`, `EC-08`)
  * **Problem:** Under `INV-10` (check `count >= 40`, else `count++`), starting from `count == 0` (`INV-09`), calls #1..#40 (1-indexed) increment `count` from `0` to `40`, and call **#41** (0-indexed tick `40`, `10.0–10.25 s` after `sensor_read_timeout_handler()`) triggers `battery_read_start()`. `AC-08`'s phrase "remains `true` for 40 consecutive 4 Hz ticks ... When tick `40` executes" could be read either as call #40 or call #41.
  * **Evidence:** `spec.md:39-40,52,75`.
  * **Fix:** Clarify in `AC-08` / `plan.md` unit tests that tick `40` is 0-indexed (the 41st `ant_4hz_timeout_handler()` invocation; calls 1..40 defer and increment `0 → 40`, call 41 forces `battery_read_start()`).

* **`[SPEC-4]` `AC-01` implicit no-power-meter precondition**
  * **Where:** `spec.md:45` (`AC-01`)
  * **Problem:** If `mp_user_profile->power_meter_ant_id != 0xFFFF`, `bike_power_init()` (`main.c:1878`, calling line `697`) sets `LED_POWER_METER_SEARCH` (2 fast green blinks) before the `for (;;)` loop, so the front LED is not solid green (`LED_POWER_ON`) even at `ADC 209`.
  * **Evidence:** `main.c:687-700,1878`.
  * **Fix:** State `power_meter_ant_id == 0xFFFF` (no external PM configured) in `AC-01`'s `Given` clause (optional polish).

* **`[SPEC-5]` Minor line/boundary clarifications (`EC-05`, `INV-06`, `main.c:586-598`)**
  * **Where:** `spec.md:34,39,72` (`INV-06`, `INV-09`, `EC-05`)
  * **Problem:**
    1. `EC-05` cites `irt_peripheral.c:60-67` for `PIN_PG_N` unplug (the `else if` opens at line `59`). Also, in the `EC-05` suspend/fault corner case (`STAT1=1, STAT2=1` with no falling edge after plug-in while `LED_BATT_LOW` is active), if voltage rises to `>= 7350 mV`, Page `0x52` reports `BAT_OK` while `LED_BATT_LOW` stays blinking because `peripheral_plugged_in()` skips the LED switch (`main.c:1510`) — pre-existing `PIN_PG_N` edge limitation, consistent with `EC-05`.
    2. `INV-09` cites `main.c:586-597` (`sensor_read_timeout_handler()` closes on line `598`).
    3. `INV-06` cites `irt_peripheral.c:255` (`LED_POWER_OFF`); clearing the warning flag inside `on_power_down()` (`main.c:730-742`, sole caller of `peripheral_powerdown()`) avoids cross-module coupling between `irt_peripheral.c` and `main.c`.
  * **Fix:** Optional minor doc cleanup; note (3) for `plan.md` placement (and place the `INV-10` pending-read flush outside the `else` branch of `if (calibration_is_active())` in `ant_4hz_timeout_handler()` so battery monitoring cannot starve during calibration).

### `BACKLOG` Findings (Non-Blocking Staleness — Clean Up Before `slice-02`)

* **`[BACKLOG-1]` Stale line-number citations in `backlog.md` live line map**
  * **Where:** `backlog.md:11,16,21,48-49`
  * **Problem:** Several `v2.5.0` line numbers in `backlog.md` are off (already corrected inside `slice-01/spec.md`):
    * `main.c`: `SENSOR_READ_INTERVAL` `75` → **`74`**; `SHUTDOWN_VOLTS` `91` → **`89`**; `ant_4hz_timeout_handler()` `471` → **`475`**; `sensor_read_timeout_handler()` `568-580` → **`586-598`** (18 lines off); `on_charge_status()` `1478-1496` → **`1479-1497`**; `nrf_delay_ms(60)` `1867` → **`1868`**; `bike_power_init()` `1877` → **`1878`**; `battery_read_start()` `1880` → **`1881`**.
    * `ant_fec.c`: `dequeue_request()` `949-1022` → definition at **`943-1022`**; `fec_req_queue_enqueue_page70()` `1242` → **`1241`**.
    * `irt_peripheral.c:175-220` covers both `peripheral_aux_pwr_set()` (`175-188`) and `peripheral_low_power_set()` (**`193-220`**).
    * `LED_POWER_METER_SEARCH (main.c:697,1877)` — `1878` calls `bike_power_init()`, not `LED_POWER_METER_SEARCH` directly.
  * **Fix:** Refresh `backlog.md` line citations before drafting `slice-02/spec.md`.

* **`[BACKLOG-2]` Stale "Pending `answers.md`" notes in `backlog.md`**
  * **Where:** `backlog.md:40,43`
  * **Problem:** Line 40 still reads `*(Pending answers.md for open decisions in questions.md: ...)*` and line 43 still marks `slice-02` optional / conditional on `* 255` -> `* 256`, even though `answers.md` settled Q1–Q5 (including shipping `slice-02` for ANT+ on-demand Page `0x52` while keeping `* 255` unchanged, and cutting a `2.5.1` release after both slices).
  * **Fix:** Sync `backlog.md` lines 40–43 with `answers.md` when updating `backlog.md` (does not affect `slice-01/spec.md`, which already honors `answers.md` Q1–Q5).

---

## Conclusion

**PASS.** `slice-01/spec.md` is concise (`87` lines), complete, unambiguous, strictly aligned with `answers.md` Q1–Q5 and live `v2.5.0` code, free of scope creep or premature version bump, and ready to advance to **Architect (`plan.md`)**. The non-blocking `[SPEC-1]`–`[SPEC-5]` notes (especially `[SPEC-2]` volatile re-read in `on_battery_result()` and `[SPEC-3]` 0-indexed tick-40 clarity) should be honored in `plan.md`, and `[BACKLOG-1]`/`[BACKLOG-2]` can be tidied before `slice-02/spec.md`.
