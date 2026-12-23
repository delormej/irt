# Phase 13B Pre-Sweep — Small-Magnet (17×10 mm) Ride Analysis (`v2.4.0`)

**Date:** 2026-12-22  
**Log:** `data/bench_2026/irt-ant-log-2026-12-22_08-26-07.jsonl` *(gitignored; 9.7 MB, 36,130 packets, 83.95 min)*  
**Firmware:** `v2.4.0` (`magnetType: "small"`, `servoOffset: 0` — **confirmed mechanically true 0 / jig-reference unit**, `ca_drag: 0.015728`)  
**Reference Power Meter:** ANT+ ID `40894` (Page 18 torque-derived power used for low-noise steady-state analysis)  
**Analysis Script:** [analyze_small_mag_ride.py](../../cli/scripts/analyze_small_mag_ride.py)  
**Related Plans:** [phase-13-small-magnet-support.md](../phases/phase-13-small-magnet-support.md), [small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json)

---

## Executive Summary

This 84-minute ERG ride on provisional `v2.4.0` small-magnet support (`MAG_LUT_SMALL_A10`, `v_pk0 = 8.458 m/s`, `x_peak = 900`) **validates** the middle/outer transition (`1075..1600`), the virtual drum thermal ODE, `v_pk0` across `18.6–22.7 mph`, on-device Mag-ON spin-down calibration, and closed-loop ERG tracking — achieving **`+2.10 W` bias / `6.60 W` RMSE** after Mag-ON spin-down (`k_gap = 0.661`).

However, it **does not close Phase 13B / 13C** on its own because it never settled in the inner-rim peak/droop zone (`800..1050`) or outside `15.3–23.6 mph`. Run [small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json) next to lock the final LUT, `x_peak`, `v_pk0`, and `MAG_SMALL_TARGET_TIME_MAG_ON_MS`.

---

## 1. Ride Setup, Spin-Downs & Tracking Quality

### Session Notes
- One clean `OFF` reboot occurred at `t = 102.5 s` before calibration (`bootCount: 2 → 1`).
- Initial flash state had stale `gapOffset = -492` (`k_gap = 0.508`), producing `-15.07 W` bias (`18.91 W` RMSE) prior to re-calibration.
- `fecMagCal.drumDeltaTC` in log `meta` snapshots remained frozen at `1.0 °C` because Page `0xF5` was only polled 3 times right after each spin-down. The analysis script re-simulates the firmware 1-state thermal ODE (`C_DRUM = 2383`, `H0 = 1.14`, `H1 = 0.504`, `α_Al = 0.0040`) directly from the packet stream.

### Spin-Down Calibrations (3× Mag-OFF, 3× Mag-ON)

| Mode | Time (s) | Reported (ms) | Result | Notes |
|---|---:|---:|---|---|
| Mag-OFF (`2000`) | `435.0` | `5724` | `rr = 15.962 N` | Target `5720 ms`, `23.5 °C` |
| Mag-OFF (`2000`) | `460.0` | `5738` | `rr = 15.273 N` | 21 ms repeatability spread |
| Mag-OFF (`2000`) | `480.5` | `5745` | `rr = 15.486 N` | Implied `M_eff ≈ 11.56 kg` (FW `ROLLER_INERTIA_KG = 11.2 kg`) |
| Mag-ON (`1100`) | `520.0` | `2489` | `gapOffset = -330` (**`k_gap = 0.670`**) | Peak `26.1 mph` |
| Mag-ON (`1100`) | `533.5` | `2482` | `gapOffset = -340` (**`k_gap = 0.660`**) | Peak `35.7 mph` |
| Mag-ON (`1100`) | `547.5` | `2741` | `gapOffset = -339` (**`k_gap = 0.661`**) | Peak `37.4 mph`; ~2 s p16 dropout mid-coast |

- **Why Run 3 reported `2741 ms` yet computed `k_gap = 0.661`:** `spindown_ms` uses discrete 4 Hz crossing ticks, whereas `kgap_hat` in `calibration.c` uses exact flywheel-event timestamps (`event_time_2048`) and interpolated band edges. Polyfitting the raw Page 16 traces gives `2557 / 2602 / 2645 ms` (`8→2 m/s`), matching the physics-predicted **`2619 ms`** at `k_gap = 0.661` (vs. `2230 ms` nominal in `magnet.h`).
- **Spin-down vs. reference PM cross-check:** On-device Mag-ON spin-down at `servo = 1100` (`k_gap = 0.661`) agrees closely with the actual PM during the ride at `servo = 1100` (**`0.660`** baseline-corrected, `0.677` raw).

### ERG & Servo Tracking (`mode = 2`, settled `≥ 15 s`, `n = 1,876`)
- **`PM − Target`:** bias **`+1.11 W`**, RMSE **`7.08 W`**, **62.3%** within `±5 W`, **87.8%** within `±10 W`.
- **Servo step jitter** (`|Δx|` between Page 241 packets, ~2.3 s): median **`0` ticks**, p90 **`21`**, p99 **`67`**, max **`148`**.
- **Target power limits (`v > 3 m/s`):** `at_power` = `1,805`, `speed_too_high` = `205` (coasts/drops), `speed_too_low` = **`0`**.

---

## 2. Provisional Model Bake-Off

Steady-state Mag-ON dataset (`n = 1,426`, `t ≥ 559.5 s`, `servo = 1069..1594`, `v = 15.3..23.6 mph`, `|dv/dt| ≤ 0.06 m/s²`, `Δservo ≤ 25` over `±3 s`):

| Model | Fitted Params | Bias | RMSE | Max \|err\| |
|---|---|---:|---:|---:|
| FW nominal (`MAG_LUT_SMALL_A10`, `k = 1.000`) | — | `+40.21 W` | `42.59 W` | `65.9 W` |
| FW initial stale (`k = 0.508`) | — | `-15.07 W` | `18.91 W` | `42.5 W` |
| **FW as-ridden (`k = 0.661`, `v_pk0 = 8.458`, `ΔT_sim`)** | — | **`+2.10 W`** | **`6.60 W`** | **`20.1 W`** |
| Small LUT fit: `k` only (`ΔT_sim`) | `k = 0.654` | — | `6.54 W` | `21.1 W` |
| **Small LUT fit: `k + dx` (`v_pk0 = 8.458`, `ΔT_sim`)** | **`k = 0.870, dx = +65`** | — | **`4.38 W`** | `21.7 W` |
| Small LUT fit: `k + dx + x_scale` (`v_pk0 = 8.458`) | `k = 0.709, dx = +30, scale = 1.20` | — | `4.28 W` | `20.9 W` |
| Large LUT fit: `k` only (`v_pk0 = 7.195`) | `k = 0.495` | — | `7.30 W` | `21.7 W` |
| Large LUT fit: `k + dx` (`v_pk0 = 7.195`) | `k = 0.780, dx = +100` | — | `5.00 W` | `22.2 W` |

Adding `ROLLER_INERTIA_KG = 11.2 kg` gives essentially identical results (`6.78 W` RMSE as-ridden; `4.60 W` for `k = 0.866, dx = +64`).

---

## 3. Physics Findings

### A. Thermal ODE Validated (`ΔT_drum = 0 → 15.6 °C`)
Across the steady `243 W @ ~19.7 mph` ERG blocks (`t = 840..2700 s`):
- Cold-assumed `k_eff(ΔT = 0)` drifted monotonically downward by `3.6%`: `0.660 → 0.646 → 0.644 → 0.636` (Block 1) and `0.641 → 0.645 → 0.639` (Block 2).
- Thermal-compensated **`k_eff(ΔT_sim)` stayed flat to within `±0.5%`**: `0.673 → 0.669 → 0.674 → 0.671 → 0.669 → 0.678 → 0.676`.

### B. `v_pk0 = 8.458 m/s` Validated Across `18.6–22.7 mph`
Holding servo position fixed across different speeds/blocks:
- `servo = 1110..1140` (`n = 584`): `A_obs / A_fw` = `0.684` (`18.6 mph`), `0.673` (`19.7 mph`), `0.674` (`20.1 mph`), **`0.672` (`22.6 mph`)**.
- `servo = 1150`: `0.663` (Seg 2, `19.8 mph`), `0.665` (Seg 5, `20.1 mph`), **`0.664` (Seg 7+8, `22.7 mph`)**.

### C. Position Shift (`dx ≈ +65` ticks) and/or Steeper Outer Transition
Per-servo residuals (`k = 0.661`, `v_pk0 = 8.458`, `ΔT_sim`):

| Servo | n | Speed (mph) | `ΔT` (°C) | Mag Obs (W) | FW Pred (W) | Err (W) | `A_obs / A_fw` (raw) | `A_obs / A_fw` (`rr + 0.29 N`) |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `1075` | 7 | 18.0 | 9.9 | 104.5 | 96.9 | **`-7.6`** | `0.700` | `0.684` |
| `1100` | 82 | 19.5 | 12.5 | 102.2 | 98.0 | `-4.2` | `0.677` | `0.660` |
| `1125` | 522 | 19.8 | 11.7 | 96.6 | 94.9 | `-1.7` | `0.672` | `0.654` |
| `1150` | 148 | 21.0 | 12.1 | 93.5 | 93.1 | `-0.4` | `0.672` | `0.653` |
| `1175` | 85 | 22.6 | 11.9 | 82.8 | 87.8 | `+5.0` | `0.616` | `0.594` |
| `1200` | 199 | 22.7 | 10.7 | 74.6 | 80.3 | `+5.8` | `0.617` | `0.592` |
| `1225` | 39 | 22.5 | 10.5 | 64.3 | 71.7 | `+7.4` | `0.611` | `0.583` |
| **`1250`** | **48** | **16.2** | **11.9** | **28.8** | **41.6** | **`+12.8`** | **`0.448`** | **`0.415`** |
| `1275` | 57 | 16.3 | 12.0 | 25.4 | 37.2 | `+11.8` | `0.462` | `0.424` |
| `1300` | 15 | 16.2 | 8.9 | 18.5 | 29.7 | `+11.2` | `0.401` | `0.355` |
| `1325` | 43 | 16.1 | 8.1 | 15.8 | 24.8 | `+9.0` | `0.417` | `0.362` |
| `1350` | 38 | 17.0 | 7.5 | 13.6 | 21.9 | `+8.3` | `0.416` | `0.348` |
| `1375` | 14 | 17.8 | 8.7 | 11.0 | 18.5 | `+7.5` | `0.414` | `0.329` |
| `1400` | 19 | 17.9 | 8.1 | 9.3 | 14.4 | `+5.1` | `0.434` | `0.326` |
| `1450` | 29 | 18.2 | 8.8 | 5.4 | 8.0 | `+2.6` | `0.419` | `0.232` |
| `1600` | 173 | 19.0 | 8.9 | 2.4 | 0.0 | `-2.4` | — | — |

Key observations:
1. **`dx ≈ +65` ticks is a REAL curve mismatch, NOT a unit `servo_offset` error:** Confirmed that this roller is the **jig-reference unit with true calibrated `servo_offset = 0`**. Evaluating `MAG_LUT_SMALL_A10(x + 65)` lifts `k_gap` from `0.654 → 0.870` and drops RMSE from `6.54 → 4.38 W` — meaning the physical 17×10 mm magnet drops off **~65 ticks earlier (further inward)** on the outer rim than the provisional 2014 curve predicts (consistent with the 2014 dyno arm having a horn offset or slightly different geometry, and with the Phase 13.3 2D geometry model predicting a much steeper/earlier outer dropoff).
2. **Sharp step at `1225 → 1250`:** `A_obs / A_fw` fell from `0.583` (`22.5 mph`) to `0.415` (`16.2 mph`) in 25 ticks — worth checking closely in the sweep (`1150–1300`) to capture the exact outer rim-edge roll-off.
3. **Minor baseline offset:** At `servo = 1600` (`17–20 mph`, `n = 166`), PM averaged **`+2.4 W`** above `BaseModel` (`RMSE = 4.56 W`). During brief `servo = 2000` pedaling (`17–24.5 mph`, `M_eff = 11.2 kg`), PM averaged **`+7.9 W`** above `BaseModel` (consistent with minor drivetrain loss or slightly low `ca_drag = 0.015728`).

---

## 4. What Remains for Phase 13B / 13C & Action Plan

1. **Expect a real `MAG_LUT_SMALL_A10` refit (not just `k_gap`):** Because `servo_offset = 0` is already calibrated on this reference unit, recentering `MAG_LUT_SMALL_A10` onto the true 17×10 mm curve should shift/steepen the outer transition (~65 ticks inward), fix the `0.661` bias (recentering healthy units near `k_gap ≈ 1.00`, well above `CALIBRATION_KGAP_MIN = 0.50`), and update `MAG_SMALL_TARGET_TIME_MAG_ON_MS`.
2. **Run [small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json):**
   - Temporarily set `magnet_type = LARGE_30MM` before riding so `servo = 800` and `850` are not clamped to `900` (switch back to `SMALL_17MM` afterward).
   - Ensure clean **Mag-OFF holds across `10–25 mph`** to nail down `ca_drag` / drivetrain offset independently of the magnetic curve.
   - Pay special attention to **`800..1050`** (`x_peak` and any inner-rim droop) and **`1150..1300`** (the sharp `1225 → 1250` slope seen here).
   - Capture fresh **Mag-ON `1100` spin-downs** to finalize `MAG_SMALL_TARGET_TIME_MAG_ON_MS` (`~2500–2650 ms` at `k_gap = 0.661`, or scaled to the final refitted `A(1100)`).
3. **Re-run analysis script on the sweep log:**
   ```bash
   python3 cli/scripts/analyze_small_mag_ride.py data/bench_2026/<sweep-log>.jsonl --t-start 0
   ```
   *(Add `--use-inertia` when comparing transient/acceleration points.)*
4. **Update Phase 13C constants** in `magnet.c`, `magnetServoModel.ts`, and `cli/src/irt_cli/model/` once the sweep locks `x_peak`, `MAG_LUT_SMALL_A10`, `MAG_SMALL_V_PK0_MPS`, and `MAG_SMALL_TARGET_TIME_MAG_ON_MS`.
