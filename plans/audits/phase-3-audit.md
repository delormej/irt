# Phase 3 Implementation Plan — Adversarial Audit Report

**Target Plan:** `plans/phase-3-firmware-implementation.md`  
**Audited Against:** `plans/eddy-current-power-model-revamp.md`, `irt/python/model_v2/{analyze.py,models.py,output/fitted_params.json}`, `irt/firmware/emotion/`, `irt/firmware/emotion_test/`, and `irt_pwa/`  
**Verdict:** **REVISE** (3 Critical, 3 Major, 4 Minor findings must be addressed in the plan before coding)

---

## 1. CRITICAL (Must Fix Before Coding)

### [CRIT-1] 20-bit RTC1 Rollover Bug in `speed.c` (`512 s` Wrap) Is Acknowledged But Not Fixed
- **Where:** `plans/phase-3-firmware-implementation.md` Section 3.3 (`lines 249–253`); `irt/firmware/emotion/libraries/speed.c` (`lines 132–148`, `208`); `irt/firmware/emotion/irt_peripheral.c` (`lines 311–321`).
- **Problem:** `NRF_RTC1->COUNTER` is 24-bit (`0..0xFFFFFF`, wrapping at `512.0 s`), and `timestamp_get()` returns `ROUNDED_DIV(ticks, 16)`, which spans only **20 bits** (`0..0x100000`, i.e., `1,048,576` ticks of `1/2048 s`), **not** 32 bits.
  - `speed_calc_mps()` (`speed.c:136`), `speed_accel_mps2()` (`speed.c:208`), and the plan's proposed `dt_s` (`now_2048 - m_prev_calc_time_2048` on `line 253`) all perform unmasked 32-bit unsigned subtraction (`last - first`).
  - Whenever `NRF_RTC1->COUNTER` wraps every **`512 s` (`8 min 32 s`)**, `last - first` underflows to **`~0xFFF00200` (`4.294e9` ≈ 24 days)** instead of `~512` (`0.25 s`).
  - Consequence every 8.5 minutes during a ride: `v_raw` collapses to `~0.0 m/s` (causing a `0 W` dropout followed by a massive `P_accel` spike), `speed_average_mps(3)` collapses near `0 m/s` for 3 seconds (triggering `TARGET_SPEED_TOO_LOW` and dropping the magnet to `1600`), and `speed_accel_mps2()` collapses to `0`.
  - Also note `ROUNDED_DIV(ticks, 16)` in `irt_peripheral.c:318` produces `0x100000` (`1,048,576`) for the last 8 RTC ticks (`16777208..16777215`), whereas `(NRF_RTC1->COUNTER >> 4)` stays strictly in `0..0xFFFFF` (`2^20 - 1`).
- **Required Fix:**
  1. Normalize `timestamp_get()` to `NRF_RTC1->COUNTER >> 4` (strict 20-bit `[0, 0xFFFFF]`), or handle the `1048576` boundary explicitly.
  2. Mask every `1/2048 s` difference in `speed.c` with `& 0xFFFFFu` (`((last - first) & 0xFFFFFu)`) in `speed_calc_mps()`, `speed_accel_mps2()`, and `speed_calc()`'s `dt_s` calculation. Keep the `m_zero_tick_streak >= 8` guard as well for `> 512 s` idle stops.

---

### [CRIT-2] `resistance.c` Closed-Loop `magnet_position_adjust()` Integration Lacks Gating, `adjust_pct` Handling, and Speed Consistency
- **Where:** `plans/phase-3-firmware-implementation.md` Section 3.5 (`line 309`) & Section 3.2 (`lines 226–235`); `irt/firmware/emotion/libraries/resistance.c` (`lines 343–387`, `389–478`); `irt/firmware/emotion_test/libraries/test_resistance.c` (`lines 263–464`).
- **Problem:** Section 3.5 (`line 309`) instructs:
  > *"When `fabsf(m_pm_offset_watts) < PM_OFFSET_CLAMP_WATTS` and `(base + m_pm_offset_watts) > 0.0f`, solve directly via `magnet_position_adjust(avg_pm, target_watts, pm_speed, resistance_servo_position(), magnet_get_drum_delta_t(), accel, &m_resistance_state.power_limit)` in `adjust_to_target()`"*
  - **Missing PM-validity gate:** `adjust_to_target()` currently has no knowledge of whether `calc_avg_magoff_watts()` actually passed the PM update guard (`allow_pm_update && !m_servo_ramping && !pwm_is_moving() && n >= MIN_PM_AVG_SAMPLES && pm_speed >= min_speed && avg_pm >= MIN_PM_UPDATE_WATTS && abs_accel <= MAX_PM_UPDATE_ACCEL_MPS2`). Without gating `magnet_position_adjust()` on that exact guard, it will fire when:
    - Rider is **coasting at 0 W** (`avg_pm < 20 W`, breaking `test_erg_coasting_zero_watts_rejection` at `test_resistance.c:325` and driving resistance harder during coasting!),
    - An **immediate target/grade change** occurs (`allow_pm_update == false`, breaking `test_sim_mode_pm_convergence_and_grade_change` at `test_resistance.c:456`),
    - Servo is still moving (`pwm_is_moving()`, breaking `test_post_ramp_reset_and_skip_pm_while_moving` at `test_resistance.c:354`),
    - Rider is **hard-sprinting** (`|accel| > 0.6`, breaking `test_erg_inertia_rejection_accel_and_decel` at `test_resistance.c:290`), or
    - `n == 0` on PM reconnect (`test_pm_disconnect_resets_offset` at `test_resistance.c:402`).
  - **Dropped `adjust_pct` in ERG mode:** `resistance_erg_position()` (`resistance.c:348-353`) applies `m_resistance_state.adjust_pct / 100.0f` to `unadjusted_erg_watts` before computing `mag_watts`. Calling `magnet_position_adjust(..., target_watts, ...)` directly in `adjust_to_target()` using `m_resistance_state.erg_watts` skips `adjust_pct` when ANT+ remote `+/-` steps are active unless `adjust_pct` is applied first.
  - **Speed window mismatch:** `calc_avg_magoff_watts()` uses `pm_speed = speed_average_mps(eff_sec)` (where `eff_sec = clamp(n/4, 1, seconds)`), while `adjust_to_target()` uses `speed_mps = speed_average_mps(power_average_seconds)`. In SIM mode, `simulation_watts()` must evaluate at a consistent speed (`pm_speed` when using `magnet_position_adjust` with `avg_pm`, or `speed_mps`).
- **Required Fix:** Pass an explicit `pm_valid` flag (along with `avg_pm`, `pm_speed`, `accel`, `base`) from `calc_avg_magoff_watts()` (or inline the PM state cleanly) so `magnet_position_adjust()` runs **only** when `pm_valid && fabsf(m_pm_offset_watts) < PM_OFFSET_CLAMP_WATTS && (base + m_pm_offset_watts) > 0.0f`; apply `adjust_pct` before forming `target_watts` in ERG mode; and evaluate `simulation_watts(pm_speed, ...)` in SIM mode (or retain feedforward `resistance_erg_position` / `resistance_sim_position` as the single servo control law while exposing/testing `magnet_position_adjust()` cleanly).

---

### [CRIT-3] `emotion_test` Linker Collision & Missing SDK Stubs for `speed.c` + `power.c`
- **Where:** `plans/phase-3-firmware-implementation.md` Section 4.2 (`lines 319–338`); `irt/firmware/emotion_test/makefile` (`lines 6–34`); `irt/firmware/emotion_test/libraries/test_resistance.c` (`lines 99–109`); `irt/firmware/emotion_test/include/{nrf.h,nrf_gpio.h,nrf_gpiote.h}`.
- **Problem:**
  1. `power.c` will call `speed_filtered_mps(&v_curr, &v_prev, &dt_s)` (defined in `speed.c`).
  2. `emotion_test/makefile` links `./libraries/*.c` and `../emotion/libraries/power.c` into one `test.exe`, and `test_resistance.c:99-109` defines strong symbols `speed_average_mps()` and `speed_accel_mps2()`.
     - Adding `speed.c` to `emotion_test/makefile` causes **multiple-definition linker errors** against `test_resistance.c:99,105`.
     - Omitting `speed.c` from `emotion_test/makefile` leaves `speed_filtered_mps()` undefined for `power.c` (and prevents `test_power_speed.c` from testing `speed.c`).
  3. `speed.c` includes `nrf_gpiote.h`, `nrf_gpio.h`, `nrf_sdm.h`, `app_gpiote.h`, `irt_peripheral.h` and calls `nrf_gpio_cfg_input`, `app_gpiote_user_register`, `app_gpiote_user_enable`, `timestamp_get`, and `APP_ERROR_CHECK`. Currently `emotion_test/include/{nrf.h,nrf_gpio.h,nrf_gpiote.h}` are empty 1-line stub files and `../nrf51sdk_7.2/libraries/gpiote` is not in `emotion_test/makefile`'s `INCLUDES`.
- **Required Fix:** Explicitly specify the `emotion_test/makefile` & test-seam design in Section 4.2:
  - Either split `test_power_speed.exe` as a second target in `emotion_test/makefile` (run by `./docker-build.sh test`) and stub `speed_filtered_mps()` in `test_resistance.c`, **or** add `speed.c` to `test.exe` and give `test_resistance.c` a clean test-override / simulated-tick seam instead of colliding `speed_average_mps` / `speed_accel_mps2` definitions.
  - Specify the exact host stub declarations needed in `emotion_test/include/` (`NRF_GPIO_PIN_NOPULL`, `nrf_gpio_cfg_input`, `app_gpiote_user_id_t`, `app_gpiote_user_register`, `app_gpiote_user_enable`, `timestamp_get`) and include paths.

---

## 2. MAJOR (High-Value Fixes & Ambiguities)

### [MAJ-1] `dt_s` in `speed_calc()` Uses Jittery Tick-to-Tick `d_time_2048` Instead of 4 Hz Sample Period
- **Where:** `plans/phase-3-firmware-implementation.md` Section 3.3 (`line 253`); `irt/python/model_v2/models.py` (`line 97`).
- **Problem:** Section 3.3 (`line 253`) computes `dt_s` from `d_time_2048 / 2048.0f` whenever `d_ticks > 0 && d_time_2048 > 0 && m_zero_tick_streak == 0`, falling back to `now_2048 - m_prev_calc_time_2048` otherwise.
  - `v_filt_curr` and `v_filt_prev` are consecutive outputs of the **4 Hz periodic boxcar**, so the true time step between them is the **4 Hz sample interval** `((now_2048 - m_prev_calc_time_2048) & 0xFFFFFu) / 2048.0f` (`~0.25 s`), **not** the time between the last flywheel ticks in adjacent polling bins (`d_time_2048`).
  - During abrupt deceleration or low-tick-rate edge alignment (e.g., tick arrives at `0.24 s`, next tick at `0.36 s`, next at `0.74 s`), `d_time_2048` shrinks to `0.12 s` then jumps to `0.38 s`, amplifying `P_accel` by **`~2.1×`** on the short interval and mismatching `dt_s` in the thermal ODE (`power_thermal_update_from_pmag`). In `models.py:97`, `dt = np.diff(t)` is the 4 Hz sample period.
- **Required Fix:** Use `d_time_2048` solely inside `speed_calc_mps()` for accurate `v_raw`, and **always** compute `dt_s` for both `P_accel` and the thermal ODE from `((now_2048 - m_prev_calc_time_2048) & 0xFFFFFu) / 2048.0f` clamped to `[0.10f, 1.00f]`. Initialize `m_prev_calc_time_2048 = timestamp_get()` in `speed_init()`.

---

### [MAJ-2] Velocity Boxcar Window Mismatch (`0.75 s` 3-Sample vs. `1.5 s` 6-Sample in `fitted_params.json`)
- **Where:** `plans/phase-3-firmware-implementation.md` Section 1.1 (`line 29`), Section 1.2 (`line 56`), Section 3.3 (`line 248`); `irt/python/model_v2/output/fitted_params.json` (`lines 265, 501–532`).
- **Problem:** Plan line 56 states *"matching the Phase 2 `vel_filter_s = 0.75 s` (`3` samples at 4 Hz) bake-off"*, whereas `fitted_params.json` (`selected_with_thermal` line 265) actually locked **`vel_filter_s = 1.5`** (`6` samples at 4 Hz). Per `fitted_params.json:501–532`:
  - `0.75 s`: `surge_rmse = 52.02 W`, `surge_bias = +10.95 W`, `steady_rmse = 8.39 W`
  - `1.50 s`: `surge_rmse = 37.85 W`, `surge_bias = +1.16 W`, `steady_rmse = 8.60 W` (`14.2 W` lower surge RMSE).
- **Required Fix:** Either change `m_v_hist` to `6` samples (`1.5 s` @ 4 Hz, only `+12 B` RAM, still leaving `> 920 B` RAM headroom) to match `fitted_params.json`, or explicitly document why `0.75 s` (`3` samples) is chosen intentionally for lower sprint display lag despite `+14 W` surge RMSE vs. `fitted_params.json`.

---

### [MAJ-3] `gap_offset` Wire-Scale Discrepancy (`×100` in `irt_pwa` vs. `×1000` in Firmware) and `user_profile.c` Migration Guards
- **Where:** `plans/phase-3-firmware-implementation.md` Section 2.2 (`lines 96–103`) & Section 2.3 (`lines 118–139`); `irt_pwa/src/ant/irtProtocol.ts` (`lines 317, 589`); `irt/firmware/emotion/main.c` (`line 1466`); `irt/firmware/emotion/libraries/user_profile.c` (`lines 1–11`, `118–224`).
- **Problem:**
  1. `ant_fec.c:1068` (`WF_ANT_RESPONSE_PAGE_ID` -> `SET_PARAMETER_COMMAND`) routes `IRT_MSG_SUBPAGE_GAP_OFFSET` to `main.c:1466`, which writes `int16_t` raw bytes into `ca_mag_factors.gap_offset`. In `irt_pwa/src/ant/irtProtocol.ts:317,589`, `encodeLegacyWriteGapOffset(gapOffset)` encodes `round(gapOffset * 100)`, whereas the plan specifies `/ 1000.0f` (`0.1%` per LSB). While `emotion/` is FE-C (`0x11`) and `irt_pwa` primarily sends `0x02` Subpage `32` to Legacy BP (`0x0B`) devices, any tool calling Subpage `32` on `emotion/` with `×100` scaling will under-scale by `10×`. This wire contract change should be called out explicitly as an out-of-scope follow-up for `irt_pwa` / `irt_cli`.
  2. In `user_profile.c`, the plan adds `isnan(m_user_profile.ca_drag)` and `isnan(m_user_profile.ca_rr)` (`lines 121, 126`), **but `user_profile.c` does not currently `#include <math.h>`** (`user_profile.c:1–11`). Also, add upper sanity bounds (e.g., `ca_drag > 0.2f` or `ca_rr > 100.0f`) alongside `<= 0.0f` so corrupted flash values cannot exceed `uint16_t` range in `IRTSettingsPage_Send()` (`ant_fec.c:396`, `drag * 1e6 <= 65535`).

---

## 3. MINOR (Nice-to-Have / Polish)

1. **`uint8_t` Overflow Risk in `speed_average_mps(seconds)` & `speed_accel_mps2(seconds)` (`speed.c:171,192`):**  
   At `4 Hz`, `uint8_t events = seconds * 4u;` overflows `uint8_t` to `0` if a user/client ever writes `power_average_seconds >= 64` (e.g., `0xFF` or `100` via FE-C Page `0xF3`). Use `uint16_t events = (uint16_t)seconds * 4u;` and clamp to `SPEED_EVENT_CACHE_SIZE - 1u` (`15u`), and note in the plan that `SPEED_EVENT_CACHE_SIZE = 16` caps both speed and PM averaging windows at `3.75 s` for `seconds >= 4`.
2. **NaN & Null-Pointer Guards in `magnet.c` & `power.c`:**  
   - In `eddy_speed_factor(speed_mps, drum_delta_t)`: use `if (!(speed_mps > 0.0f)) return 0.0f;` so `NaN` returns `0.0f` instead of propagating `NaN` (`NaN <= 0.0f` is `false`).  
   - In `magnet_k_gap()`: explicitly guard `if (mp_mag_calibration_factors == NULL) return 1.0f;`.  
   - In `magnet_position_adjust()` deadband return (`line 231`): clamp lower bound `[MAGNET_POSITION_MAX_RESISTANCE, MAGNET_POSITION_MIN_RESISTANCE]` in case `current_x < 800` is passed.  
   - In `power_thermal_update_from_pmag()`: use `if (!(dt_s > 0.0f)) return;` and guard `p_mag` / `v` against `NaN` / `< 0.0f`.
3. **Stale `double` Literals & `math/*.c` Claim (`Section 1.3`):**  
   - Plan line 61 claims removing `math/*.c` (`acosf`/`cosf`/`sinf`) saves `> 1 KB` `.text`, but `IRT_V2_REV_A1_C_1_15_7.Map` shows LTO already strips `acosf`/`cosf`/`sinf` (no live callers exist in `emotion/`).  
   - `power.c:110–112` (the existing `isnan` fallback) and `resistance.c:559` (`grade > 2.0 || grade < -2.0`) contain `double` literals that already pull `__aeabi_d*` into `IRT_V2_REV_A1_C_1_15_7.Map` (`lines 64, 90–100`). Adding `f` suffixes in `power.c:110–112` and `resistance.c:559` eliminates unnecessary double-precision soft-float calls in modified files.
4. **`main.c` Call Graph Reminder for `WDT_RELOAD()` (`Section 1.1`):**  
   - Plan lines 32–41 omit `WDT_RELOAD()` from the pseudocode when `v_raw > 0 && pm_paired`. Ensure `main.c:516` keeps `WDT_RELOAD()` gated on `m_current_state.instant_speed_mps > 0.0f` regardless of `power_meter_paired` so PM-paired riders do not hit the 5-minute watchdog reset.

---

## 4. VERIFIED OK (Spot-Checked & Confirmed Sound)

- **`MAG_LUT_A10[33]` & Thermal ODE Constants vs. `fitted_params.json`:** All 33 entries in `MAG_LUT_A10` (`5997..0`) match `selected_with_thermal.lut_a * 10` rounded to nearest integer (`v_pk0 = 7.195f`, `C_drum = 2383.0f`, `h0 = 1.14f`, `h1 = 0.504f`, `alpha_Al = 0.0040f`, `M_eff = 11.2f`). Strictly decreasing (`min step = 45`), zero division-by-zero in LUT inversion, and round-trip error is `<= 0.5 tick` (`<= 0.46 W` at `15 m/s`, well inside `<= 1 tick` / `<= 1.5 W`).
- **2 Hz → 4 Hz Upgrade Side Effects (`main.c`, `ant_fec.c`, `ble_cps.c`, `ant_bike_speed.c`):** `elapsed_time` (`main.c:385`), `ant_fec_tx_send()`, `cycling_power_send()`, `ant_sp_tx_send()`, and `ant_ctrl_available()` already execute at 4 Hz outside the `% 2` gate (`main.c:504`). `distance_m` comes from `accum_flywheel_ticks` directly. Removing `% 2` aligns `speed.c` (`4 Hz`, `16` FIFO slots = `3.75 s`) with `ant_bike_power.c` (`4 Hz`, `16` slots) and `ctf_power.c` (`4 Hz`, `16` slots), and updates `instant_power` / `instant_speed_mps` at 4 Hz without breaking FE-C Page 16/25 or BLE CPS cadence.
- **Struct ABI & Flash Migration (`mag_calibration_factors_t`, `user_profile_t`):** `mag_calibration_factors_t` remains exactly `40 bytes` (4-byte aligned); `user_profile_t` remains `108 bytes` with `servo_offset` at byte `16`, `ca_drag` at `40`, `ca_rr` at `44`, `ca_mag_factors` at `48`. Bumping `PROFILE_VERSION` `19u -> 20u` preserves `servo_offset`, `wheel_size_mm`, `total_weight_kg`, `power_meter_ant_id`, `servo_positions`, and `power_*` settings while resetting stale `v19` `ca_drag`/`ca_rr` and `ca_mag_factors`.
- **FE-C Page 25 Power Clamp (`ant_fec.c:262-275`) & Page `0xF2` Encoding:** Clamping `instant_power` to `[0u, 4094u]` before `accumulated_power += fec_watts` and `InstantPowerLSB/MSB` prevents negative/invalid `0x0FFF` values from external PM dropouts. `DEFAULT_CA_DRAG * 1e6 = 15728` and `DEFAULT_CA_RR * 1e3 = 15018` both fit cleanly in `uint16_t` (`0..65534`) on Page `0xF2`.
- **Thermal Cooling & Freewheel Clamp at `v == 0`:** Calling `power_thermal_step(0.0f, servo_position, dt_s)` cools `m_drum_delta_t` monotonically toward `0.0f` via `h0 = 1.14f` without going negative; `instant_power = 0` when `v <= 0` or `P_total < 0`; manual `STANDARD` / `PERCENT` modes remain independent of `min_adjust_speed_mps`, while `ERG` and `SIM` both park at `1600` (`TARGET_SPEED_TOO_LOW`) below `min_adjust_speed_mps`.
- **RAM / Flash Budget & Baseline Tests:** Verified `IRT_V2_REV_A1_C_1_15_7.Map` (`text=40680, data=328, bss=3168`, `__HeapLimit = 0x200033A8`, `__StackLimit = 0x20003780` → `984 B` RAM headroom; `143,360 B` flash limit) and `./test.exe` (`OK (42 tests)`). Even with `+40–52 B` `.bss`, RAM headroom remains `> 920 B`.

---

## 5. Re-Audit Verification (2026-12-16) — Verdict: **PASS**

Re-audited the updated `plans/phase-3-firmware-implementation.md` (425 lines) against all 10 prior findings (`CRIT-1..3`, `MAJ-1..3`, `MIN-1..4`) and live codebase (`emotion/`, `emotion_test/`, `nrf51sdk_7.2/`, `fitted_params.json`):

| Finding | Resolution Verified in Plan | Status |
|---|---|---|
| **[CRIT-1]** 20-bit RTC1 `512 s` wrap | `irt_peripheral.c:318` `timestamp_get()` changed to `(NRF_RTC1->COUNTER >> 4)` (`[0, 0xFFFFF]`); `SPEED_TS_MASK_20BIT` (`0xFFFFFu`) applied to `speed_calc_mps()`, `speed_accel_mps2()`, and `sample_dt_2048` in `speed.c` (`lines 162–169, 274–292`). Dedicated `test_speed_20bit_rtc1_512s_rollover` test added (`line 410`). | **RESOLVED** |
| **[CRIT-2]** `resistance.c` PM gating, `adjust_pct`, `pm_speed` | Added `pm_feedback_t` (`pm_valid`, `avg_pm`, `pm_speed`, `accel`, `base`) gated on the full validity predicate (`lines 347–359`); `adjust_pct` applied before `magnet_position_adjust()` in ERG (`line 364`); `simulation_watts(p_fb->pm_speed, ...)` used in SIM (`line 370`). Verified compatible with all 10 tests in `test_resistance.c`. | **RESOLVED** |
| **[CRIT-3]** `emotion_test` collision & SDK stubs | Split into `test.exe` (adds 6-line `speed_filtered_mps` stub in `test_resistance.c`) + `test_power_speed.exe` (`emotion_test/power_speed/test_power_speed.c` linking real `speed.c`, `speed_event_fifo.c`, `power.c`, `magnet.c` with `-I../nrf51sdk_7.2/libraries/gpiote/ -DSVCALL_AS_NORMAL_FUNCTION`, `nrf_sdm.h` removed from `speed.c`, and `NRF_GPIO_PIN_NOPULL` / `nrf_gpio_cfg_input` stubbed in `emotion_test/include/nrf_gpio.h`). `docker-build.sh:93` updated to run both binaries (`lines 378–394`). | **RESOLVED** |
| **[MAJ-1]** 4 Hz sample `dt_s` vs tick `d_time_2048` | `dt_s` now computed exclusively from `((now_2048 - m_prev_calc_time_2048) & 0xFFFFFu) / 2048.0f` clamped `[0.10f, 1.00f]`, initialized in `speed_init()` (`lines 283–289`). | **RESOLVED** |
| **[MAJ-2]** Velocity boxcar window (`1.5 s`) | Updated to `SPEED_BOXCAR_LEN = 6u` (`1.5 s @ 4 Hz`), matching `fitted_params.json:265` (`vel_filter_s = 1.5`), with `.bss` delta updated to `+52 B` leaving `> 920 B` RAM headroom (`lines 30, 63, 74, 267`). | **RESOLVED** |
| **[MAJ-3]** `gap_offset` wire scale & `user_profile.c` | Documented `×100` vs `×1000` Subpage `32` wire-scale follow-up (`lines 8, 110`); added `#include <math.h>` and `MAX_CA_DRAG`/`MAX_CA_RR` (`0.065535f`/`65.535f`) bounds in `user_profile.c` (`lines 117–141`). | **RESOLVED** |
| **[MIN-1..4]** Overflow, NaN/NULL, `f` suffixes, `WDT_RELOAD()` | `uint16_t events16` clamp (`lines 278–280`); `!(x > 0.0f)` NaN guards & `NULL` checks (`lines 218–251, 323–337`); `f` suffixes on `power.c:110–112` & `resistance.c:559` (`lines 68, 321, 344`); `WDT_RELOAD()` explicitly retained for `v_raw > 0` even when `pm_paired` (`line 34`). | **RESOLVED** |

### Non-Blocking Implementation Note
- In `speed_calc()`, on the very first sample after `speed_init()` (`m_v_hist_count == 1`), set `m_v_filt_prev = m_v_filt_curr` so `P_accel` is `0.0f` on sample #1 (matching `models.py:99`), and in `resistance.c`, ensure `prev_limit = m_resistance_state.power_limit` is captured before `use_pm_adjust` / `resistance_erg_position()` so `TARGET_SPEED_TOO_LOW` recovery smoothing (`DEFAULT_SMOOTHING_STEPS`) applies identically to both branches.

**Final Verdict: `PASS` — Ready for Phase 3 Firmware Implementation.**
