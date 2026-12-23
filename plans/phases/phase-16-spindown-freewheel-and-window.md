# Phase 16 — Spin-Down Freewheel-Triggered Mag-ON, Split Target Speeds & Stability Floor

**Status:** ✅ Complete (`v2.6.0` released; Audited `PASS`)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Version:** `v2.6.0` *(shipped)*  
**Target Components:** `firmware/emotion/` (`libraries/calibration.c/.h`, `libraries/magnet.h`, `ble_ant.c`), `firmware/emotion_test/` (`calibration/test_calibration.c`, `libraries/test_magnet.c`), `pwa/` (`src/ant/irtProtocol.ts`, `src/App.tsx`, `src/components/SpinDownCalibrationCard.tsx`, `src/components/SettingsReferenceCard.tsx`, `src/hooks/useAntDevice.ts`, `src/hooks/useBleFtmsDevice.ts`, `src/model/magnetServoModel.ts`, tests), `cli/` (`src/irt_cli/model/models.py`, `fitted_params.json`, `cli/tests/test_magnet_specs.py`)

---

## Top-Level Goals & Protocol Boundary

1. **User-friendly & accurate spin-down calibration** on free rollers: eliminate the wobbly `< 9 mph` coast tail, eliminate surprise magnet engagement while still pedaling, and release the magnet immediately upon finish or abort.
2. **100% standard-profile compatibility for Mag-OFF (`F_rr`):** Keep BLE FTMS (`0x1826`, `0x2AD9` Op `0x13` / `0x2ADA` Op `0x14`) and ANT+ FE-C (`Page 0x01` / `Page 0x02`) completely compliant and zero-breaking-change for Zwift, TrainerRoad, Wahoo, Garmin, and existing PWA deployments.
3. **Proprietary Mag-ON (`k_gap`) in the PWA:** Keep Mag-ON (`0xF0:0x68` Mode `0x02` over ANT+ USB or BLE Admin `e8990001`) tailored to this device with its own higher target speed (`27.0 mph`) and freewheel-triggered servo engagement.

---

## Problem Statement & Rider Observations

Two real-world usability and data-quality issues were observed during on-roller spin-down calibration (Phase 6 `v2.1.0`/`v2.1.1` & Phase 10C/10D `v2.3.0`):

1. **Unstable low-speed tail (`< 8–9 mph`):**
   - Today's coastdown stops at `2.0 m/s` (`4.47 mph`), even though the PWA preview copy says *"Coast to a stop"*.
   - Below ~`8–9 mph` (`3.6–4.0 m/s`), riding free rollers becomes unstable and riders instinctively grab a wall, doorframe, or trainer stand. Shifting body weight fore/aft or leaning alters normal load and tire contact patch on the rear drum right inside the smallest-energy final band (`4.0 → 2.0 m/s` = `67 J` / `12.5%` of Mag-OFF `ΔE`, `3.5 → 2.0 m/s` = `46 J` / `13.8%` of Mag-ON `ΔE`), biasing `F_rr`/`k_gap` or tripping `bands_are_consistent()` (`25%` relative check).
2. **Surprise Mag-ON engagement while still pedaling:**
   - In [`calibration.c:541-553`](../../firmware/emotion/libraries/calibration.c#L541-L553), when `CAL_STATE_ACCEL` crosses `CALIBRATION_TARGET_SPEED_MPS` (`11.180f` m/s / `25.0 mph`), firmware **immediately** calls `hold_servo(CALIBRATION_SERVO_MAG_ON)` (`1100u`).
   - Riders often keep pedaling for `0.5–1.0 s` before noticing the prompt, feel the magnet suddenly engage, and then stop pedaling mid-transition — risking corrupted transition data or an awkward jolt on free rollers.
   - Simply raising the trigger speed to `27 mph` *without* delaying magnet engagement would not solve this: under Mag-ON, decelerating `27 → 25 mph` takes only **`0.25 s`**.

*(Note: A complementary **PWA-only** hands-free 3-run average mode + spoken `"Stop pedaling and coast"` cue + `multiRunBaseline` cancel restore already ships without firmware changes — see `pwa/src/calibration/multiRunSpinDown.ts` and `SpinDownCalibrationCard.tsx`. A firmware `no_persist` / dry-run flag was evaluated and **explicitly rejected**: nRF51 flash endurance is a non-issue for ~3 writes per session, and updating `m_user_profile` in RAM without flashing risks silent RAM/flash divergence if the user disconnects or saves another setting mid-sequence.)*

---

## Key Architectural Decisions (Locked)

| Decision | Choice | Rationale |
| :--- | :--- | :--- |
| **Target Speed** | **Split by mode:**<br>• Mag-OFF: **`25.0 mph` (`11.180 m/s` / `11180 mm/s`)** *(unchanged)*<br>• Mag-ON: **`27.0 mph` (`12.070 m/s` / `12070 mm/s`)** | Standard BLE FTMS (`0x2AD9` `3845..4205`, `ble_ant.c:48` `STATIC_ASSERT`) and ANT+ FE-C Mag-OFF remain **100% unchanged** and accessible to lower-power riders / gravel-MTB gearing. Mag-OFF has no servo move (`0.79 s` coast `11.18 → 10.0 m/s` at nominal `F_rr`, `0.36 s` at `35 N` — always ≥1 full freewheel tick before Band 0). Mag-ON dynamically advertises `12070 mm/s` in Page `0x02` bytes `4..5`, which the PWA already reads live (`progress?.targetSpeedMps`). |
| **Coast Floor** | **`4.0 m/s` (`8.9 mph` / `14.4 km/h`)** for both Mag-OFF & Mag-ON | Cuts the unstable `< 9 mph` tail, keeps Mag-OFF target time at **`4250 ms` (`>= 4000 ms`)** so un-updated PWAs (`inferSpinDownModeFromProgress` `< 4000 ms` heuristic in `useAntDevice.ts:138`) still classify Mag-OFF accurately, and finishes cleanly **below** `multiRunSpinDown.ts`'s `MULTI_RUN_PEDAL_MIN_SPEED_MPS = 4.5 m/s` auto-start floor. |
| **Mag-OFF Bands & Consistency** | **4 equal bands:** `{10.0, 8.5, 7.0, 5.5, 4.0}` m/s (`4250 ms` nominal), `25%` max relative consistency | `~1.0–1.1 s` (`4+` ticks @ 4 Hz) per band; `ΔE = 470.4 J`; drag share `5.67%` (`±20% k_drag` → `±0.18 N` vs `±0.16 N` today); `0/50` failures across `F_rr ∈ [5..35] N` (`≤ 0.11%` error). |
| **Mag-ON Bands, Servo & Consistency** | **2 equal bands at `1100u`:** `{8.0, 6.0, 4.0}` m/s (`1140 ms` Large / `1380 ms` Small), tightened **`15%`** max relative consistency (`CALIBRATION_CONSISTENCY_MAX_REL_MAG_ON = 0.15f`) | Keeps strong `1100u` magnetic signal (`60.5%` Large / `52.1%` Small) and avoids the severe `F_rr`-coupling and LUT-slope penalties of `1200u–1250u`. `2.0 m/s` per band prevents single-tick band skipping (`dt_i == 0` fail). Tightening 2-band consistency from `25%` → `15%` caps band-to-band ratio at `~1.33×` instead of `1.80×` (catching biased/dragging coasts that 2-band `25%` would otherwise accept). |
| **Mag-ON Servo Settle Gate** | **`CALIBRATION_COAST_MIN_SETTLE_TICKS = 3u`** (`0.75 s`) + `!is_servo_moving()` | Because `calibration.c:575-579` anchors `band_start_t2048 = prev_event` (`t - 0.25 s`), `2u` (`0.50 s`) anchors Band 0 at `t = 0.25 s` — **before** servo travel (`300–450 ms`) completes, silently flashing `-5.9%` to `-12.4%` biased `k_gap` on soft-releases! Raising to `3u` guarantees `band_start` is at `t ≥ 0.50 s` (strictly post-transit) while still passing `tick2_avg > 8.0 m/s` even at heavy+strong (`F_rr = 25, k_gap = 1.5`, worst 4 Hz phase: `tick2_avg = 8.85 m/s`, `v@0.50s = 8.20 m/s`). |
| **Freewheel Trigger** | **`dv/dt ≤ -0.55 m/s²`** for **`2` consecutive 4 Hz ticks** (midpoint `dt = 0.5*(prev_dt_s + dt_curr)`) | Covers the **entire** valid `F_rr` domain `[5.0, 35.0] N` (at `F_rr = 5.0 N`, natural decel is `-0.651 m/s²` at `12.07 m/s` and `-0.587 m/s²` at `10.0 m/s` — `-0.8 m/s²` would permanently fail for `F_rr < 6.7 N`!). Well above edge-timestamp quantization (`~0.094 m/s²`) and cadence ripple (`~0.17 s` half-period). |
| **Post-Engage Re-Pedal Guard** | Check **`dv_dt > -0.25f` m/s²** in `CAL_STATE_COAST_READY` once `servo_cmd_sent == 1u` | Reusing `CALIBRATION_REPEDAL_DELTA_MPS` (`+0.25 m/s` = `+1.0 m/s²`) would require `513–604 W` against `1100u` and fail to protect normal riders (`250–450 W`). Even the weakest valid freewheel case (`Small, F_rr = 5 N, k_gap = 0.5`) decelerates at `-1.35 m/s²` (and `-0.65 m/s²` on tick 1 before magnet arrives), so `dv_dt > -0.25f` catches steady pedaling immediately with zero false trips. |
| **Immediate Servo Park** | Call `hold_servo(MAGNET_POSITION_OFF)` immediately inside `enter_fail_response()` and `calibration_finalize_coast()` | Eliminates the `0.50 s` `CAL_STATE_RESPONDING` delay before `calibration_stop()` parks the servo — releasing `1100u` immediately on abort **and** when finishing Mag-ON at `4.0 m/s` (`8.9 mph`) so the rider can resume pedaling upright without hitting magnet resistance. |
| **BLE Admin Transition Notify** | Emit BLE Admin Page `0x02` immediately on `tx_state.state` transitions in `ble_ant.c` (in addition to 1 Hz periodic updates) | `ble_ant.c:858-871` currently throttles Admin Page `0x02` to 1 Hz while `useBleFtmsDevice.ts:880` ignores `0x2ADA` Op `0x14` when Admin BLE is active — causing up to `~0.9 s` delay before the PWA shows/speaks `"Stop pedaling"`. Edge-triggering removes that lag. |
| **`cal_ctx_t` Zero-RAM Packing** | Replace dead write-only `skip_warmup` (`calibration.c:38`) with packed bitfields (`freewheel_ticks:2`, `servo_cmd_sent:1`, `settle_ticks:3`) | Preserves **`sizeof(cal_ctx_t) == 104 B` (ARM32) / `112 B` (x86_64 host tests)** — passes `cal_ctx_size_check <= 112u` on **both** ARM and 64-bit host `gcc` (adding 3 `uint8_t` fields would reach `120 B` on x86_64 and fail to compile `./docker-build.sh test`!) with **`0 B` RAM delta** on `cal_ctx_t`. |
| **Dry-Run / `no_persist` Bit** | **Rejected (out of scope)** | Not worth wire-protocol / version-gating / RAM-vs-flash divergence complexity to save 3 flash writes. |

---

## Backing Research & Physics Calculations

All simulations use the locked repository constants (`ROLLER_INERTIA_KG = 11.2 kg`, `k_drag = 0.015728 N·s²/m²`, `F_rr = 15.018 N`, Large magnet `pos = 1100`: `A = 356.3 W`, `v_pk0 = 7.195 m/s`; Small magnet `pos = 1100`: `A = 308.4 W`, `v_pk0 = 8.458 m/s`, `17.391304` ticks/m edge-timestamped to `1/2048 s`).

### 1. Mag-OFF (`F_rr`) Window Comparison (`25.0 mph` = `11.18 m/s` Target)

| Window (`m/s` / `mph`) | Coast Time | Headroom (`11.18 → v_0`) | `ΔE` (J) | Drag Share | `F_rr` Error (`±20% k_drag`) | Old PWA `< 4000 ms` Safe? |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `10.0 → 2.0` (`22.4 → 4.5`, current) | 5,723 ms | 0.79 s | 537.6 J | 5.09% | ±0.16 N (1.1%) | ✅ |
| **`10.0 → 4.0` (`22.4 → 8.9`, selected)** | **4,246 ms** | **0.79 s** | **470.4 J** | **5.67%** | **±0.18 N (1.2%)** | **✅ (`4250 >= 4000`)** |
| `10.0 → 4.5` (`22.4 → 10.1`) | 3,880 ms | 0.79 s | 446.6 J | 5.88% | ±0.19 N (1.2%) | ❌ *(misclassified as `mag_on`)* |
| `9.5 → 4.0` (`21.3 → 8.9`) | 3,907 ms | 1.13 s | 415.8 J | 5.23% | ±0.17 N (1.1%) | ❌ *(misclassified as `mag_on`)* |

- Across `F_rr ∈ [5.0, 35.0] N`, `10.0 → 4.0 m/s` (`{10.0, 8.5, 7.0, 5.5, 4.0}`) passes `50/50` phase-swept exact-ISR simulations with `≤ 0.11%` error once `have_prev == 2` (guaranteed after `CAL_STATE_ACCEL`; even at `F_rr = 35.0 N`, `11.18 → 10.0 m/s` takes `0.36 s` > 1 full 4 Hz tick).

### 2. Mag-ON (`k_gap`) Window & Servo Choice (`27.0 mph` = `12.07 m/s` Target)

| Magnet & Servo | Window (`m/s`) | Coast Time | Ticks @ 4 Hz | Mag Energy Share | `k_gap` Error per `±10% F_rr` Error | LUT Slope `\|dA/dx\|/A` per `10 µs` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Large `1100` (current) | `8.0 → 2.0` | 1,829 ms | 7.3 | 59.2% | 6.7% | 3.18% |
| **Large `1100` (selected, 2-band)** | **`8.0 → 4.0`** | **1,137 ms** | **4.5** | **60.5%** | **6.2%** | **3.18%** |
| Large `1200` (rejected) | `8.0 → 4.5` | 1,223 ms | 4.9 | 51.2% | **9.1%** | **4.60%** |
| Large `1250` (rejected) | `8.0 → 4.5` | 1,379 ms | 5.5 | 45.0% | **11.7%** | **5.39%** |
| Small `1100` (current) | `8.0 → 2.0` | 2,231 ms | 8.9 | 50.4% | 9.5% | 2.62% |
| **Small `1100` (selected, 2-band)** | **`8.0 → 4.0`** | **1,383 ms** | **5.5** | **52.1%** | **8.7%** | **2.62%** |
| Small `1200` (rejected) | `8.0 → 4.5` | 1,428 ms | 5.7 | 43.2% | **12.6%** | **4.92%** |
| Small `1250` (rejected) | `8.0 → 4.5` | 1,596 ms | 6.4 | 36.5% | **16.7%** | **6.23%** |

**Why 2 bands (`{8.0, 6.0, 4.0}`) at `1100u` instead of 4 bands or `1200u–1250u`:**
- Moving to `1200u–1250u` nearly doubles `F_rr` error coupling and LUT slope sensitivity (especially on Small magnet: `8.7% → 16.7%` and `2.62% → 6.23%`).
- Keeping 4 bands on `8.0 → 4.0 m/s` (`1.0 m/s` bands) risks a single 0.25 s tick crossing two edges under heavy `F_rr` + high `k_gap` (e.g., at `F_rr = 30 N, k_gap = 2.0`, a single tick drops `1.79 m/s`), causing `calibration_fit_band()` to fail with `dt_i == 0` because `calibration.c:588` advances one band per tick.
- 2 bands `{8.0, 6.0, 4.0}` (`2.0 m/s` each) passes phase-swept exact-ISR simulations across `F_rr ∈ [8, 35] N × k_gap ∈ [0.55, 2.0]` (`≤ 1.0%` error at nominal and `~1.8–2.1%` at extreme `F_rr = 35 N, k_gap = 2.0`; note exact boundary `k_gap = 0.50` can land at `0.494–0.499` from `-0.2..-0.8%` discrete bias). Tightening Mag-ON consistency to `0.15f` preserves meaningful cross-band outlier rejection with 2 bands.

### 3. Freewheel-Triggered Mag-ON Headroom (`27.0 mph` = `12.07 m/s`, `settle_ticks = 3u`)

Natural Mag-OFF deceleration at `12.07 m/s` (`27.0 mph`):
- `F_rr = 5.0 N`: `-0.651 m/s²` (`<= -0.55` ✅; `-0.587 m/s²` at `10.0 m/s` ✅)
- `F_rr = 15.0 N`: `-1.545 m/s²`
- `F_rr = 25.0 N`: `-2.437 m/s²`
- `F_rr = 35.0 N`: `-3.330 m/s²`

Physical servo timing in `nrf_pwm.c`: `resistance_calibration_hold(1100u)` uses `smooth_steps = 0` (`m_step_us == 0`), so `pwm_is_moving()` clears at `m_period_count >= 15` (`300 ms`), and `2000 → 1600` (`44%` of travel) is dead-zone (`0 W` magnet drag) before ramping `1600 → 1100`. Requiring `settle_ticks >= 3u` means `v_curr` on tick 2 (`[0.25, 0.50 s]`) must remain **`> 8.0 m/s`** so Band 0 does not anchor early at `t = 0.25 s`, and Band 0 entry on tick 3+ (`[0.50, 0.75 s]`) anchors `band_start` at `t ≥ 0.50 s` (strictly post-transit):

| Rider / Roller Profile (Large Magnet, Realistic Travel Ramp) | Confirm Latency (4 Hz phase) | Speed at Freewheel Confirm | Tick-2 Avg (`[0.25, 0.50 s]`, must be `> 8.0`) | `v` at `t = 0.50 s` (Band-0 Start) | Tick-3 Avg (`[0.50, 0.75 s]`) | Result |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| Nominal (`F_rr = 15, k_gap = 1.0`) | `0.50 s` (typical) | `11.30 m/s` | `10.40 m/s` | `9.98 m/s` | `9.54 m/s` | ✅ (`+2.40 m/s` margin) |
| Nominal (`F_rr = 15, k_gap = 1.0`) | `0.75 s` (worst) | `10.93 m/s` | `10.03 m/s` | `9.60 m/s` | `9.15 m/s` | ✅ (`+2.03 m/s` margin) |
| Heavy tire (`F_rr = 25, k_gap = 1.0`) | `0.75 s` (worst) | `10.26 m/s` | `9.03 m/s` | `8.49 m/s` | `7.93 m/s` | ✅ (`+1.03 m/s` margin) |
| Strong mag (`F_rr = 15, k_gap = 1.5`) | `0.75 s` (worst) | `10.93 m/s` | `9.85 m/s` | `9.31 m/s` | `8.73 m/s` | ✅ (`+1.85 m/s` margin) |
| Heavy + Strong (`F_rr = 25, k_gap = 1.5`) | `0.75 s` (worst) | `10.26 m/s` | `8.85 m/s` | `8.20 m/s` | `7.49 m/s` | ✅ (`+0.85 m/s` margin) |
| Soft-release (`12.1 → 9.3 m/s` before stopping) | `0.50 s` | `8.53 m/s` | `≤ 8.0 m/s` | `< 7.5 m/s` | — | ✅ **Clean fail** *(blocks `-5.9%..-12.4%` biased flash)* |

*(Note: Virtual drum thermal drift `drum_delta_t` over a `~2 s` Mag-ON coast is negligible — `~0.17 °C`, `< 0.07%` `v_pk` shift.)*

### 4. Known Edge Cases & Trade-Offs (Accepted & Mitigated)

1. **Derailleur shift / brief unloaded pause (`≥ 0.5 s`) at `≥ 27 mph`:** Can produce `dv/dt ≤ -0.55 m/s²` for 2 ticks and engage the magnet early. **Mitigated** by both the post-engage re-pedal guard (`dv_dt > -0.25f` catches steady pedaling immediately, not just `500+ W` sprints) and immediate servo park inside `enter_fail_response()` (no `0.50 s` `CAL_STATE_RESPONDING` drag).
2. **Ultra-slow soft-coast (`dv/dt > -0.55 m/s²` all the way down to `8.0 m/s`):** Never trips freewheel detection and aborts cleanly at `edges[0]` with Fail response (`0x01`), prompting a retry.
3. **Phase 13B/13C sequencing:** Phase 13B/13C swaps the Small magnet LUT/constants (`MAG_LUT_SMALL_A10`, `v_pk0`, `MAG_SMALL_TARGET_TIME_MAG_ON_MS`). Run Phase 13B/13C either completely before or completely after Phase 16 so `MAG_SMALL_TARGET_TIME_MAG_ON_MS` is updated once cleanly.
4. **Offline CLI `irt coastdown` note (`cli/src/irt_cli/model/ingest.py:299, 326, 345`):** `extract_coastdowns()` splits on servo change, requires `min_drop_mph = 12.0`, and rejects segments ending `> 5.5 mph` if PM cadence stays `> 20 rpm`. Recorded Phase 16 Mag-ON JSONL logs (`~21 → 8.9 mph`) sit near that heuristic boundary; note as an optional offline-analysis follow-up if Phase 16 Mag-ON logs are ever fed into `irt coastdown`.

---

## Proposed Firmware & Cross-Component Changes

### 1. Firmware (`firmware/emotion/`)

1. **`libraries/calibration.h`:**
   - Keep `CALIBRATION_TARGET_SPEED_MPS` (`11.180f`) and `CALIBRATION_TARGET_SPEED_MMPS` (`11180u`) for Mag-OFF (preserving `ble_ant.c:48` `STATIC_ASSERT(BLE_FTMS_SPIN_DOWN_TARGET_MMPS == CALIBRATION_TARGET_SPEED_MMPS)` and `ble_ftms_codec.h` `3845..4205` unchanged!).
   - Add Mag-ON target speed constants:
     - `CALIBRATION_TARGET_SPEED_MAG_ON_MPS    12.070f` (`27.0 mph`)
     - `CALIBRATION_TARGET_SPEED_MAG_ON_MMPS   12070u`
   - Update servo settle & add freewheel / post-engage re-pedal / Mag-ON consistency constants:
     - `CALIBRATION_COAST_MIN_SETTLE_TICKS     3u` *(up from `2u` — guarantees Band-0 `prev_event` anchor is at `t ≥ 0.50 s`, strictly after `300–450 ms` servo transit)*
     - `CALIBRATION_FREEWHEEL_DECEL_MPS2       (-0.55f)`
     - `CALIBRATION_FREEWHEEL_CONFIRM_TICKS    2u`
     - `CALIBRATION_ENGAGED_REPEDAL_DECEL_MPS2 (-0.25f)`
     - `CALIBRATION_CONSISTENCY_MAX_REL_MAG_ON 0.15f` *(keeps `CALIBRATION_CONSISTENCY_MAX_REL 0.25f` for 4-band Mag-OFF)*
   - Update target time & band count constants:
     - `CALIBRATION_TARGET_TIME_MAG_OFF_MS     4250u` (`10.0 → 4.0 m/s`)
     - `CALIBRATION_TARGET_TIME_MAG_ON_MS      1140u` (`8.0 → 4.0 m/s`, Large)
     - Keep `CALIBRATION_BAND_COUNT 4u` as array capacity (`band_x[4]`), and add `CALIBRATION_BAND_COUNT_MAG_OFF 4u` / `CALIBRATION_BAND_COUNT_MAG_ON 2u`.
2. **`libraries/magnet.h`:**
   - Update `MAG_LARGE_TARGET_TIME_MAG_ON_MS` from `1830u` → **`1140u`**.
   - Update `MAG_SMALL_TARGET_TIME_MAG_ON_MS` from `2230u` → **`1380u`**.
3. **`libraries/calibration.c`:**
   - Update band edge tables:
     - `BAND_EDGES_MAG_OFF[5] = { 10.0f, 8.5f, 7.0f, 5.5f, 4.0f }`
     - `BAND_EDGES_MAG_ON[3]  = { 8.0f, 6.0f, 4.0f }`
   - Add helpers `active_band_count()` (`2u` Mag-ON / `4u` Mag-OFF), `active_consistency_max_rel()` (`0.15f` Mag-ON / `0.25f` Mag-OFF), and `active_target_speed_mps()` / `active_target_speed_mmps()` (`12.070f` / `12070u` Mag-ON, `11.180f` / `11180u` Mag-OFF). Use `active_band_count()` in `calibration_fit_band()`, `bands_are_consistent()`, and `calibration_progress()`, and `active_consistency_max_rel()` in `bands_are_consistent()`.
   - Update `calibration_encode_page2()` to emit `target_speed` based on `p_tx->mode` (`12070u` for `CAL_MODE_MAG_ON`, `11180u` for `CAL_MODE_MAG_OFF`).
   - **Zero-RAM `cal_ctx_t` layout:** Remove write-only dead field `uint8_t skip_warmup;` (`calibration.c:38`) and replace it in-place with 1 byte of packed bitfields:
     ```c
     uint8_t freewheel_ticks : 2; // 0..3 (saturate at 3)
     uint8_t servo_cmd_sent  : 1; // 0..1
     uint8_t settle_ticks    : 3; // 0..7 (saturate at 7, checked >= 3u)
     ```
     Keeps `sizeof(cal_ctx_t)` at **`104 B` on ARM32** (`0 B` delta) and **`112 B` on x86_64 host tests**, passing `cal_ctx_size_check <= 112u` on both targets! Reset all three in `calibration_request_start()` and on entry to `CAL_STATE_COAST_READY`.
   - **Immediate servo park:** Inside `enter_fail_response()` and `calibration_finalize_coast()`, if `m_cal.servo_engaged != 0u && m_cal.p_ops != NULL && m_cal.p_ops->hold_servo != NULL`, immediately call `m_cal.p_ops->hold_servo(MAGNET_POSITION_OFF)` (keeping `m_cal.servo_engaged = 1u` so `calibration_stop()` still clears the LED and remains idempotent).
   - In `CAL_STATE_ACCEL`: on `!servo_moving && v_curr >= active_target_speed_mps()`, transition to `CAL_STATE_COAST_READY` **without** calling `hold_servo(CALIBRATION_SERVO_MAG_ON)`.
   - In `CAL_STATE_COAST_READY` (for `CAL_MODE_MAG_ON` only; Mag-OFF path unchanged):
     - Keep `stage_ticks` monotonic for `CAL_COAST_READY_TICKS_MAX` (`120u` = `30 s`) — **do not reset `stage_ticks`** when sending the servo command.
     - Compute midpoint finite-difference acceleration `dv_dt = (v_curr - m_cal.prev_v_raw) / (0.5f * (m_cal.prev_dt_s + dt_curr))` (when `m_cal.have_prev >= 2u` and denominator `> 0.0f`).
     - While `!servo_cmd_sent`:
       - If `dv_dt <= CALIBRATION_FREEWHEEL_DECEL_MPS2`, increment `freewheel_ticks` (saturating at `3u`); else reset `freewheel_ticks = 0u`.
       - When `freewheel_ticks >= CALIBRATION_FREEWHEEL_CONFIRM_TICKS`, call `hold_servo(CALIBRATION_SERVO_MAG_ON)`, set `servo_cmd_sent = 1u`, `settle_ticks = 0u`.
     - Else (`servo_cmd_sent == 1u`):
       - Increment `settle_ticks` (saturating at `7u`).
       - Post-engage re-pedal guard: if `m_cal.have_prev >= 2u && dv_dt > CALIBRATION_ENGAGED_REPEDAL_DECEL_MPS2`, call `enter_fail_response(); return;`.
     - On `v_curr <= edges[0]`:
       - If `!servo_cmd_sent || servo_moving || settle_ticks < CALIBRATION_COAST_MIN_SETTLE_TICKS`, call `enter_fail_response(); return;`.
       - Otherwise enter `CAL_STATE_COASTING` as before.
4. **`ble_ant.c` (`ble_ant_calibration_ble_send()`, `L830-873`):**
   - Track `static uint8_t m_admin_cal_state = (uint8_t)CAL_STATE_IDLE;` (`1 B` RAM; reset to `CAL_STATE_IDLE` in `ble_ant_ftms_spindown_idle_sync()` and on BLE connect/disconnect).
   - Send Admin Page `0x02` immediately whenever `tx_state.state != m_admin_cal_state` (for active non-IDLE/non-RESPONDING states) **or** on `tick_1hz()`, updating `m_admin_cal_state` on non-transient TX. Eliminates the up to `~0.9 s` BLE Admin prompt lag when crossing `27.0 mph`!
5. **BLE FTMS (`services/ble_ftms_codec.h/.c`):**
   - **Zero wire changes required!** FTMS `0x2AD9` Op `0x13` only starts `CAL_MODE_MAG_OFF`, whose target speed remains `11180 mm/s` (`3845..4205` in `0.01 km/h`), keeping `ble_ant.c:48` `STATIC_ASSERT` intact.

### 2. Host Tests (`firmware/emotion_test/`)

1. **`libraries/test_magnet.c` (`L29, 452, 464, 478`):**
   - Update hardcoded `magnet_target_time_mag_on_ms()` assertions from `1830` → **`1140`** (Large) and `2230` → **`1380`** (Small).
2. **`calibration/test_calibration.c`:**
   - Update the 7 existing Mag-ON tests (which currently spin to `11.5f` and assert immediate `1100` engagement + `1830`/`2230` targets) for `12.07f` (`12070 mm/s`) target, freewheel confirmation, `3u` settle ticks, immediate servo park on finish/fail, and `1140`/`1380` targets.
   - Update Mag-OFF assertions (`4250 ms`, `10.0 → 4.0 m/s`, `11180 mm/s` unchanged).
   - Add targeted Phase 16 tests:
     - Mag-ON does **not** call `hold_servo(1100u)` while pedaling at/above `27.0 mph`, while Page `0x02` immediately reports `target_speed = 12070` and `Speed OK (0xA0)`.
     - Servo engages only after `2` consecutive freewheel decel ticks (`dv/dt ≤ -0.55 m/s²`), settles for `>= 3` ticks + `!is_servo_moving()`, and passes for Large & Small magnets.
     - Soft-release hitting `8.0 m/s` on `settle_ticks == 2` is **rejected** (preventing `-5.9%..-12.4%` biased flash).
     - Low-`F_rr` (`5.0 N`, decel `-0.65 m/s²`) triggers freewheel cleanly; heavy+strong (`F_rr = 25 N, k_gap = 1.5`, realistic ramp) passes cleanly; 2-band `15%` consistency rejects skewed bands (`~20%` split) that `25%` would have passed.
     - Post-engage re-pedal (`dv/dt > -0.25 m/s²`, e.g. steady `350 W` pedaling after a derailleur shift pause) aborts immediately and parks servo to `2000` on the same tick (not `0.50 s` later).
     - Successful Mag-ON completion at `4.0 m/s` immediately parks servo to `2000` inside `calibration_finalize_coast()`.
     - Slow soft-coast (`-0.4 m/s²` down past `8.0 m/s`) fails cleanly.
   - Verify `./docker-build.sh test` compiles and passes on x86_64 (`cal_ctx_size_check <= 112u`), zero `__aeabi_d*` symbols, debug build clean, `.bin` size, and free RAM (`~759 B` from `760 B` baseline).

### 3. PWA & CLI Sync (`pwa/`, `cli/`)

1. **`pwa/src/ant/irtProtocol.ts`:**
   - Add `MIN_SPINDOWN_V2_FW = '2.6.0'` (matching actual release version) and `supportsSpinDownV2(fwVersion?: string): boolean` helper.
2. **`pwa/src/hooks/useAntDevice.ts` (`inferSpinDownModeFromProgress`):**
   - Tighten heuristic threshold from `< 4000` → **`< 3000`** (separates all Mag-ON firmware targets `1140 / 1380 / 1830 / 2230 / 2360 ms` from all Mag-OFF targets `4250 / 5720 ms` with `≥ 640 ms` margin on both sides) + update `useAntDevice.test.ts`.
3. **`pwa/src/hooks/useBleFtmsDevice.ts` (`L282`):**
   - Change `'Stop pedaling and coast to a stop.'` → `'Stop pedaling and coast.'` (still satisfies `/stop pedaling/i` in `useTrainerDevice.test.ts:426`).
4. **`pwa/src/App.tsx` (`L2607-2645`) & `pwa/src/components/SpinDownCalibrationCard.tsx`:**
   - Pass `firmwareVersion={trainer.productInfo?.swRevision}` into `SpinDownCalibrationCardProps`.
   - Define explicit version/fallback precedence:
     - **Live `progress` present:** use live `progress.targetSpeedMps` & `progress.targetSpinDownTimeMs`, and infer `4.0` vs `2.0 m/s` stop floor from `targetSpinDownTimeMs` (`<= 4500` Mag-OFF / `<= 1600` Mag-ON ⇒ `4.0 m/s`, else `2.0 m/s`).
     - **Connected with known `firmwareVersion`:** gate defaults on `supportsSpinDownV2(firmwareVersion)` (`12.07 m/s` Mag-ON, `4.0 m/s` floor, `4250 / 1140 / 1380 ms` vs legacy `11.18 m/s`, `2.0 m/s`, `5720 / 1830 / 2230 ms`).
     - **Disconnected or `firmwareVersion === undefined` (idle preview):** default to Phase 16 UX (`25.0 mph` Mag-OFF, `27.0 mph` Mag-ON, `4.0 m/s` floor) rather than legacy `<= v2.5.1`.
   - Update UI copy:
     - Preview step title ([L885](../../pwa/src/components/SpinDownCalibrationCard.tsx#L885)): `Coast to ${stopSpeedLabel}` (supports both `mph` and `kph`, and legacy rollers!).
     - Coasting Mag-ON description ([L1344](../../pwa/src/components/SpinDownCalibrationCard.tsx#L1344)): version-gated — *"Stop pedaling — the magnet engages once you coast. Hold your feet still and let the rollers slow down on their own."* for v2 rollers, preserving legacy *"The magnet is engaging automatically..."* for `<= v2.5.1`.
   - Verify `multiRunSpinDown.ts` (`MULTI_RUN_PEDAL_MIN_SPEED_MPS = 4.5`) with the `4.0 m/s` stop floor.
5. **`pwa/src/model/magnetServoModel.ts`, `pwa/src/components/SettingsReferenceCard.tsx` (`L65`), `cli/src/irt_cli/model/models.py`, `fitted_params.json`:**
   - Sync `MAG_LARGE_TARGET_TIME_MAG_ON_MS` (`1140`) and `MAG_SMALL_TARGET_TIME_MAG_ON_MS` (`1380`), update `SettingsReferenceCard.tsx:65` hint text, and update tests (`pwa/src/ant/spindown.test.ts`, `pwa/src/components/spinDownHelpers.test.ts`, `pwa/src/model/magnetServoModel.test.ts`, `cli/tests/test_magnet_specs.py`).

---

## Resource Budget Estimate (vs `v2.5.1` Baseline)

| Resource | `v2.5.1` Baseline | Estimated Phase 16 Delta | Remaining Headroom |
| :--- | :---: | :---: | :---: |
| **Flash (`.bin`)** | `50,600 B` | **`+300 to +500 B`** | `~70,700 B` under `121,856 B` DFU ceiling |
| **App RAM (free)** | `760 B` (`__StackLimit - __HeapLimit`) | **`-1 B`** (`cal_ctx_t` **`0 B`** via replacing dead `skip_warmup`; `m_admin_cal_state` `1 B`, aligned `0–4 B`) | **`~756–759 B` free** |
| **Flash ABI (`user_profile_t`)** | `108 B` | **`0 B`** | Unchanged |
| **BLE FTMS / Advdata / GATT** | `45` attrs, `30/31 B` adv | **`0`** | Completely unchanged |

---

## Acceptance Criteria

- [x] **Standard FTMS & ANT+ FE-C Mag-OFF unchanged in UX/protocol:** Mag-OFF triggers at `25.0 mph` (`11.18 m/s`, FTMS `3845..4205`), finishes cleanly at `4.0 m/s` (`8.9 mph`, `~4.25 s`), and remains compatible with third-party FTMS/FE-C apps and un-updated PWAs.
- [x] **Proprietary Mag-ON freewheel-triggered & responsive over both ANT+ and BLE Admin:** Rider crossing `27.0 mph` (`12.07 m/s`) gets an immediate *"Stop pedaling"* prompt (zero 1 Hz Admin BLE lag) with **zero** magnet engagement until `2` consecutive 4 Hz ticks confirm freewheel decel (`dv/dt ≤ -0.55 m/s²`), settles for `≥ 3` ticks (`band_start` strictly post-transit), and finishes cleanly at `4.0 m/s` (`8.9 mph`, `~1.14 s` Large / `~1.38 s` Small, `15%` 2-band consistency).
- [x] **Immediate magnet release & re-pedal protection:** Resuming normal pedaling (`dv/dt > -0.25 m/s²`) after an early shift/pause engagement aborts and parks the servo to `2000` immediately; finishing at `4.0 m/s` also parks the servo to `2000` immediately (no `0.50 s` responding-state drag).
- [x] **Tests & build gates:** `./docker-build.sh test` passes on x86_64 (`173/173`, `cal_ctx_size_check <= 112u`), Vitest (`367/367` + `vite build`) & pytest (`73/73`) pass, zero `__aeabi_d*` symbols, debug build clean, `.bin` (`51,056 B`) and free RAM (`760 B`, `+0 B` delta) verified.
- [ ] **Live hardware verification:** Pending awake roller — run `smoke_test_roller.py --flash firmware/emotion/_build/IRT_V2_REV_A1_C_2_6_0.zip --expect-fw 2.6.0 --test-dfu-trigger` + on-roller Mag-OFF & Mag-ON spin-down verification.
