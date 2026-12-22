# Phase 16 (Future) — Spin-Down Freewheel-Triggered Mag-ON, 27 mph Headroom & Stability Floor

**Status:** 📝 Planned (Future)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Version:** TBD *(post-`v2.4.0`)*  
**Target Components:** `firmware/emotion/` (`libraries/calibration.c/.h`, `libraries/magnet.h`, `services/ble_ftms.c`), `firmware/emotion_test/` (`calibration/test_calibration.c`), `pwa/` (`src/components/SpinDownCalibrationCard.tsx`, `src/model/magnetServoModel.ts`, tests)

---

## Problem Statement & Rider Observations

Two real-world usability and data-quality issues were observed during on-roller spin-down calibration (Phase 6 `v2.1.0`/`v2.1.1` & Phase 10C/10D `v2.3.0`):

1. **Unstable low-speed tail (`< 8–9 mph`):**
   - Today's coastdown stops at `2.0 m/s` (`4.47 mph`), even though the PWA copy says *"Coast to a stop"*.
   - Below ~`8–9 mph` (`3.6–4.0 m/s`), riding free rollers becomes unstable and riders instinctively grab a wall, doorframe, or trainer stand. Grabbing support doesn't directly apply a brake to the rear drum, **but** shifting body weight fore/aft or leaning alters normal load and tire contact patch on the rear drum — right inside the smallest-energy final band (`4.0 → 2.0 m/s` = `67 J` / `12.5%` of Mag-OFF `ΔE`, `3.5 → 2.0 m/s` = `46 J` / `13.8%` of Mag-ON `ΔE`), which can bias `F_rr`/`k_gap` or trip `bands_are_consistent()` (`25%` relative check).
2. **Surprise Mag-ON engagement while still pedaling:**
   - In [`calibration.c:541-553`](../../firmware/emotion/libraries/calibration.c#L541-L553), when `CAL_STATE_ACCEL` crosses `CALIBRATION_TARGET_SPEED_MPS` (`11.180f` m/s / `25.0 mph`), firmware **immediately** calls `hold_servo(CALIBRATION_SERVO_MAG_ON)` (`1100u`).
   - Riders often keep pedaling for `0.5–1.0 s` before noticing the prompt, feel the magnet suddenly engage, and then stop pedaling mid-transition — risking corrupted transition data or an awkward jolt on free rollers.
   - Simply raising the trigger speed to `27 mph` *without* delaying magnet engagement would not solve this: under Mag-ON, decelerating `27 → 25 mph` takes only **`0.26 s`**.

*(Note: A complementary **PWA-only** hands-free 3-run average mode + spoken `"Stop pedaling and coast"` cue was implemented independently without firmware changes — see `pwa/src/calibration/multiRunSpinDown.ts` and `SpinDownCalibrationCard.tsx`. Optionally adding a firmware `no_persist` / dry-run bit to `0xF0:0x60` is captured below as a follow-up option.)*

---

## Backing Research & Physics Calculations

All simulations use the locked repository constants (`ROLLER_INERTIA_KG = 11.2 kg`, `k_drag = 0.015728 N·s²/m²`, `F_rr = 15.018 N`, Large magnet `pos = 1100`: `a = 356.3 W`, `v_pk0 = 7.195 m/s`; Small magnet `pos = 1100`: `a = 308.4 W`, `v_pk0 = 8.458 m/s`). Current firmware targets match to the millisecond (`5.72 s` Mag-OFF, `1.83 s` Mag-ON Large, `2.23 s` Mag-ON Small).

### 1. Current Firmware Band Configuration

- **Spin-up target:** `CALIBRATION_TARGET_SPEED_MPS = 11.180f` (`25.01 mph` / `40.25 kph`)
- **Mag-OFF (`BAND_EDGES_MAG_OFF`):** `{10.0, 8.0, 6.0, 4.0, 2.0}` m/s (`22.4 → 4.5 mph`), `5.72 s`, `537.6 J`
  - `10.0 → 8.0 m/s` (`22.4 → 17.9 mph`): `1.37 s`, `12.4 m`, `201.6 J`, drag share `7.9%`
  - `8.0 → 6.0 m/s` (`17.9 → 13.4 mph`): `1.42 s`, `9.9 m`, `156.8 J`, drag share `5.0%`
  - `6.0 → 4.0 m/s` (`13.4 → 8.9 mph`): `1.45 s`, `7.3 m`, `112.0 J`, drag share `2.6%`
  - `4.0 → 2.0 m/s` (`8.9 → 4.5 mph`): `1.48 s`, `4.4 m`, `67.2 J`, drag share `1.0%` *(unstable zone)*
- **Mag-ON (`BAND_EDGES_MAG_ON`):** `{8.0, 6.5, 5.0, 3.5, 2.0}` m/s (`17.9 → 4.5 mph`), `1.83 s` Large / `2.23 s` Small, `336 J`
  - `8.0 → 6.5 m/s`: `0.41 s` (`1.7` ticks @ 4 Hz), `122 J`, mag `60.9%`
  - `6.5 → 5.0 m/s`: `0.42 s` (`1.7` ticks @ 4 Hz), `97 J`, mag `60.8%`
  - `5.0 → 3.5 m/s`: `0.46 s` (`1.8` ticks @ 4 Hz), `71 J`, mag `58.6%`
  - `3.5 → 2.0 m/s`: `0.53 s` (`2.1` ticks @ 4 Hz), `46 J`, mag `52.2%` *(unstable zone)*
- **Servo settle:** `resistance_calibration_hold()` calls `resistance_position_set(servo_pos, 0u)` (`smooth_steps = 0`, instant command), and `calibration.c` checks `!is_servo_moving() && stage_ticks >= CALIBRATION_COAST_MIN_SETTLE_TICKS` (`2u` = `0.5 s` @ 4 Hz).

### 2. Candidate Speed Windows — Mag-OFF (`F_rr`)

| Window (`m/s` / `mph`) | Coast Time | Distance | `ΔE` (J) | Drag Share | `F_rr` Error for `±20%` `k_drag` Error |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `10.0 → 2.0` (`22.4 → 4.5 mph`, current) | 5.72 s | 34.0 m | 537.6 J | 5.1% | ±0.16 N (1.1%) |
| `10.0 → 4.0` (`22.4 → 8.9 mph`) | 4.25 s | 29.5 m | 470.4 J | 5.7% | ±0.18 N (1.2%) |
| **`10.0 → 4.5` (`22.4 → 10.1 mph`)** | **3.88 s** | **28.0 m** | **446.6 J** | **5.9%** | **±0.19 N (1.2%)** |
| **`11.0 → 4.5` (`24.6 → 10.1 mph`)** | **4.55 s** | **35.0 m** | **564.2 J** | **6.8%** | **±0.22 N (1.5%)** |
| `12.0 → 4.5` (`26.8 → 10.1 mph`) | 5.20 s | 42.5 m | 693.0 J | 7.8% | ±0.25 N (1.7%) |
| `13.41 → 4.47` (`30.0 → 10.0 mph`) | 6.13 s | 54.1 m | 895.3 J | 9.3% | ±0.31 N (2.1%) |

**Key insights (Mag-OFF):**
- Dropping the `4.0 → 2.0 m/s` (`8.9 → 4.5 mph`) tail costs virtually **nothing** in `k_drag` sensitivity (`5.1% → 5.9%` drag share; `±0.16 N → ±0.19 N`).
- Pushing the top edge all the way to **`30 mph` (`13.4 m/s`)** nearly **doubles** `k_drag` coupling (`5.1% → 9.3%`) because aerodynamic/bearing drag power scales as \(v^3\), and asks every rider to spin past `31 mph` on free rollers.
- `10.0 → 4.5 m/s` (4 equal bands `{10.0, 8.625, 7.25, 5.875, 4.5}` → `0.94–1.00 s` / `3.8–4.0` ticks each @ 4 Hz) or `11.0 → 4.5 m/s` matches/beats today's accuracy while staying well clear of both `30 mph` and `< 10 mph`.

### 3. Candidate Speed Windows — Mag-ON (`k_gap`) & 4 Hz Sampling Hazard

| Magnet | Window (`m/s` / `mph`) | Coast Time | Ticks @ 4 Hz | `ΔE` (J) | `rr` / `drag` / `mag` Share |
| :--- | :--- | :---: | :---: | :---: | :---: |
| Large (`356.3 W`, `v_pk=7.195`) | `8.0 → 2.0` (current) | 1.83 s | 7.3 | 336 J | 39.5% / 1.4% / 59.2% |
| Large | `8.0 → 4.0` (`17.9 → 8.9`) | 1.14 s | 4.5 | 269 J | 37.9% / 1.6% / 60.5% |
| Large | `8.0 → 4.5` (`17.9 → 10.1`) | 0.99 s | 3.9 | 245 J | 37.6% / 1.6% / 60.7% |
| Large | `8.5 → 4.5` (`19.0 → 10.1`) | 1.12 s | 4.5 | 291 J | 37.5% / 1.8% / 60.7% |
| Large | `9.0 → 4.5` (`20.1 → 10.1`) | 1.26 s | 5.0 | 340 J | 37.4% / 2.0% / 60.6% |
| Small (`308.4 W`, `v_pk=8.458`) | `8.0 → 2.0` (current) | 2.23 s | 8.9 | 336 J | 48.0% / 1.6% / 50.4% |
| Small | `8.0 → 4.0` (`17.9 → 8.9`) | 1.38 s | 5.5 | 269 J | 46.0% / 1.9% / 52.1% |
| Small | `8.0 → 4.5` (`17.9 → 10.1`) | 1.20 s | 4.8 | 245 J | 45.6% / 2.0% / 52.4% |
| Small | `8.5 → 4.5` (`19.0 → 10.1`) | 1.36 s | 5.4 | 291 J | 45.3% / 2.2% / 52.5% |

> **⚠️ Critical 4 Hz Sampling Finding:** Keeping `CALIBRATION_BAND_COUNT = 4u` over `8.0 → 4.5 m/s` on Large magnet shrinks each band to **`0.24–0.25 s` (`1.0 tick` @ 4 Hz)** — meaning a single tick can cross an entire band and fail `calibration_fit_band()`. Even `{8.0, 7.0, 6.0, 5.0, 4.0}` is only `1.1–1.2 ticks/band`.

**Three clean mitigations to pick from when implementing Phase 16:**
1. **Use 2–3 bands for Mag-ON** (e.g., 2 bands `{8.0, 6.25, 4.5}` → `~2.0 ticks/band`, or 3 bands `{8.0, 6.83, 5.67, 4.5}` → `~1.3 ticks/band` — simplest firmware change, keeps `CALIBRATION_SERVO_MAG_ON = 1100u`).
2. **Use a slightly lighter Mag-ON servo position** (e.g., `1200u–1250u` instead of `1100u`) — slows deceleration, yields more 4 Hz ticks per band, and feels gentler when engaging.
3. **Sample `calibration_progress()` faster** (e.g., per speed event or 8–10 Hz) — higher RAM/CPU cost on nRF51; probably unnecessary if (1) or (2) suffices.

*(Note: `eddy_speed_factor()` only needs to evaluate `v_pk` — which is already fixed when fitting scalar `k_gap` — so magnetic energy share actually improves slightly at higher speeds, `59.2% → 60.7%`.)*

### 4. Freewheel-Triggered Mag-ON Timing (`27 mph` → `~25 mph` Engage → `8.0 m/s` Band 0)

Natural Mag-OFF deceleration rates:
- At `25 mph` (`11.18 m/s`): `-1.52 m/s²` (`-3.39 mph/s`)
- At `10 mph` (`4.47 m/s`): `-1.37 m/s²` (`-3.06 mph/s`)

Reaction / coast headroom comparison (no servo engagement until freewheel confirmed):

| Trigger Speed | Rider Action | Mag-OFF Freewheel Confirmed (0.5 s @ `dv/dt ≤ -0.8 m/s²`) | After `0.5 s` Mag-ON Settle | After `0.75 s` Mag-ON Settle | Margin vs `8.0 m/s` (`17.9 mph`) Edge |
| :---: | :--- | :---: | :---: | :---: | :---: |
| `27.0 mph` (`12.07 m/s`) | Instant stop | `25.3 mph` (`11.30 m/s`) | `21.3 mph` (`9.52 m/s`) | `19.3 mph` (`8.62 m/s`) | **`+1.52` / `+0.62 m/s`** |
| `27.0 mph` (`12.07 m/s`) | 0.75 s late stop (holds 27 mph) | `25.3 mph` (`11.30 m/s`) | `21.3 mph` (`9.52 m/s`) | `19.3 mph` (`8.62 m/s`) | **`+1.52` / `+0.62 m/s`** |
| `27.0 mph` (`12.07 m/s`) | 0.75 s slow soft-coast to `24.4 mph` | `22.8 mph` (`10.19 m/s`) | `18.7 mph` (`8.38 m/s`) | — | **`+0.38 m/s`** |
| `25.0 mph` (`11.18 m/s`) | Instant stop | `23.3 mph` (`10.43 m/s`) | `19.3 mph` (`8.63 m/s`) | `17.3 mph` (`7.72 m/s`) | **`-0.28 m/s` (fails!)** |

**Key takeaway:** Triggering `"STOP PEDALING"` at **`27.0 mph` (`12.07 m/s`)** while keeping the magnet **OFF** until 2 consecutive 4 Hz ticks confirm freewheel deceleration lands servo engagement naturally at **`~25.3 mph`** — matching rider intuition — and preserves positive margin above `8.0 m/s` even with a `0.75 s` servo settle or slow reaction! By contrast, starting from `25.0 mph` fails under a `0.75 s` settle (`7.72 m/s < 8.0 m/s`).

*(For Mag-OFF too, triggering `"STOP PEDALING"` at `27.0 mph` gives `1.37 s` of reaction time down to `10.0 m/s` vs `0.78 s` from `25.0 mph`.)*

---

## Proposed Firmware & Cross-Component Changes

1. **`firmware/emotion/libraries/calibration.h`:**
   - Bump `CALIBRATION_TARGET_SPEED_MPS` from `11.180f` (`25.0 mph`) to `12.070f` (`27.0 mph`) and `CALIBRATION_TARGET_SPEED_MMPS` to `12070u`.
   - Add freewheel detection threshold constant (e.g., `CALIBRATION_FREEWHEEL_DECEL_MPS2 -0.8f`, `CALIBRATION_FREEWHEEL_CONFIRM_TICKS 2u`).
   - Update `CALIBRATION_TARGET_TIME_MAG_OFF_MS` and `CALIBRATION_TARGET_TIME_MAG_ON_MS` (plus `MAG_SMALL_TARGET_TIME_MAG_ON_MS` in `magnet.h`) to match the chosen final windows.
2. **`firmware/emotion/libraries/calibration.c`:**
   - Add 1-byte substate / counter inside `cal_ctx_t` (`freewheel_ticks`, `servo_cmd_sent` — verify `cal_ctx_size_check <= 112u` static assert still holds, preserving zero/minimal RAM delta against the `768 B` free RAM budget).
   - In `CAL_STATE_ACCEL`: on `v_curr >= CALIBRATION_TARGET_SPEED_MPS`, transition to `CAL_STATE_COAST_READY` **without** commanding `CALIBRATION_SERVO_MAG_ON`. (Page `0x02` immediately switches to Speed OK / `STOP PEDALING`.)
   - In `CAL_STATE_COAST_READY` (for `CAL_MODE_MAG_ON` only):
     - While `!servo_cmd_sent`: check `(v_curr - prev_v_raw) / dt_curr <= CALIBRATION_FREEWHEEL_DECEL_MPS2`. Count consecutive ticks; once `>= 2u`, call `hold_servo(CALIBRATION_SERVO_MAG_ON)`, set `servo_cmd_sent = 1u`, reset `stage_ticks = 0u` for the settle timer.
     - Abort with fail response if `v_curr <= edges[0]` before `servo_cmd_sent` or before `!is_servo_moving() && stage_ticks >= CALIBRATION_COAST_MIN_SETTLE_TICKS`.
   - Update `BAND_EDGES_MAG_OFF` and `BAND_EDGES_MAG_ON` (and per-mode band count if Mag-ON uses 2–3 bands, or lighter Mag-ON servo position `1200u–1250u` — verify with RK4 simulation).
   - Keep `CAL_COAST_READY_TICKS_MAX` generous (`120u` = `30 s`) in case a rider coasts slowly before releasing the pedals.
3. **`firmware/emotion/services/ble_ftms.c`:**
   - Update the `0x2AD9` Op `0x13` target speed window (`3845..4205` in `0.01 km/h`, centered on `40.25 km/h` / `25 mph`) to match `27.0 mph` (`43.45 km/h`, e.g., `4165..4525`).
4. **Optional Follow-Up — `no_persist` / Dry-Run Flag on `0xF0:0x60`:**
   - Reserve `buf[3] & 0x02u` in `calibration_decode_irt_command()` so the PWA 3-run average mode can avoid 3 temporary flash writes during multi-run averaging (requires deciding how the non-persisted estimate is read back — e.g., RAM-only update to `ca_rr` / `gap_offset` read via `0xF2`/`0xF5`, with baseline saved in flash if aborted).
5. **Host Tests (`firmware/emotion_test/calibration/test_calibration.c`):**
   - Verify Mag-ON does **not** move the servo while pedaling at `27.0 mph`.
   - Verify servo engages only after 2 consecutive freewheel decel ticks (`dv/dt ≤ -0.8 m/s²`), then settles before band 0.
   - Verify late stop (`0.75 s` hold at `27 mph`) and soft-coast (`0.75 s` ramp-down) both pass cleanly.
   - Verify Mag-OFF & Mag-ON accuracy over the new `4.0–4.5 m/s` floor windows (Large & Small magnets).
   - Verify zero `__aeabi_d*` symbols, `.bin` size, and `free RAM` headroom per `AGENTS.md`.
6. **PWA Sync (`pwa/`):**
   - Update `DEFAULT_TARGET_SPEED_MPS` (`12.07`), `COAST_STOP_SPEED_MPS` (`4.0` or `4.5`), `DEFAULT_MAG_OFF_TARGET_MS`, `MAG_LARGE_TARGET_TIME_MAG_ON_MS`, `MAG_SMALL_TARGET_TIME_MAG_ON_MS`, and UI copy (*"Coast to ~10 mph"* instead of *"Coast to a stop"*).
   - Gate the new behavior on firmware version check (`>= 2.5.0` or whatever version ships Phase 16) if backwards compatibility with `v2.4.0` rollers is needed.

---

## Open Decisions Before Implementing

1. **Coast floor:** `4.5 m/s` (`10.1 mph`) vs `4.0 m/s` (`8.9 mph`).
2. **Mag-OFF top edge:** `10.0 m/s` (`22.4 mph`, `3.88 s`, `5.9%` drag) vs `11.0 m/s` (`24.6 mph`, `4.55 s`, `6.8%` drag).
3. **Mag-ON 4 Hz sampling mitigation:** 2–3 bands at `1100u` vs lighter servo position (`1200u–1250u`) with 4 bands.
4. **Optional `no_persist` bit (`0xF0:0x60` `buf[3] & 0x02u`):** Include in Phase 16 or keep PWA-only baseline restore.

---

## Acceptance Criteria

- [ ] Rider pedaling past `27.0 mph` in Mag-ON sees/hears *"Stop pedaling"* immediately with **zero** magnet engagement until freewheel deceleration is confirmed.
- [ ] Both Mag-OFF and Mag-ON finish cleanly at `~9–10 mph` (`4.0–4.5 m/s`) without entering the unstable `< 8–9 mph` tail.
- [ ] All CuTest suites pass (including new freewheel-trigger, delayed-stop, soft-coast, Large & Small magnet tests).
- [ ] Zero `__aeabi_d*` symbols, debug build clean, free RAM documented (target `0 B` delta or within `cal_ctx_size_check`).
- [ ] Live hardware verification: Mag-OFF & Mag-ON spin-downs (single & 3-run average) pass consistently with no surprise torque jolt.
