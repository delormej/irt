# Phase 5 On-Bike Verification Ride Report (`v2.0.2`)

**Date:** 2026-12-18  
**Firmware Verified:** `v2.0.2` (`IRT_V2_REV_A1_C_2_0_2.zip`, commit `01988ad1`)  
**Companion Documents:**
- [master_plan.md](../master_plan.md)
- [phase-5-ota-and-verification-ride.md](../phases/phase-5-ota-and-verification-ride.md)
- [eddy-current-power-model-report.md](eddy-current-power-model-report.md)
- [historical-2014-corpus-validation-report.md](historical-2014-corpus-validation-report.md)

**Raw Datasets:**
- CSV (`v2_0_2_quick_verify`, 15.00 min, 3,600 samples @ 4 Hz): [irt-cal-v2_0_2_quick_verify-2026-12-18_10-13-08.csv](../../data/bench_2026/irt-cal-v2_0_2_quick_verify-2026-12-18_10-13-08.csv)
- ANT+ Log (6,801 packets, 16 markers): [irt-ant-log-2026-12-18_09-57-51.jsonl](../../data/bench_2026/irt-ant-log-2026-12-18_09-57-51.jsonl)
- Prior `v2.0.1` 40-min baseline ride (for comparison): [irt-cal-verification_ride-2026-12-17_17-38-42.csv](../../data/bench_2026/irt-cal-verification_ride-2026-12-17_17-38-42.csv)

> **Executive Summary:** On-bike standalone verification of firmware `v2.0.2` using the 15-minute `v2_0_2_quick_verify` protocol passed all core Phase 5 gates:
>
> 1. **Standalone Steady-State Accuracy (`roller_watts` vs. `pm_watts`):** Across all 6 settled warm intervals (`N = 1,560` 4 Hz samples / 78 5 s windows, `t ≥ 315 s`), standalone `roller_watts` tracked the reference power meter with **Bias `+2.69 W (+1.41%)`**, **MAE `5.94 W`**, **4 Hz RMSE `8.00 W`**, and **5 s-window RMSE `5.03 W`**. Exact firmware math replay matches logged `roller_watts` within `±0.1–0.9 W` on every steady interval.
> 2. **ERG Stability & Step Response (Standalone):** Zero servo hunting. Step-down `232 → 160 W` settled in **2.75 s**, step-up `160 → 230 W` ramped monotonically in **8.75 s** (`-0.1 W` error vs. target, servo span 16), and step-down `230 → 140 W` dropped cleanly in **3.25 s** (servo span 14).
> 3. **Sprints & Abrupt Coastdown Drop:** Peak speeds hit **33.44 mph** (`571 W`) and **36.18 mph** (`533 W`). Both abrupt coastdowns dropped `roller_watts` to **`0 W` in ~1.0 s** — beating the power meter's cadence-timeout zeroing by 2–3 s.
> 4. **Zero-Fault Telemetry (`0xF4`):** All 28 Page `0xF4` diagnostic broadcasts confirmed `bootCount = 2`, `resetReason = SREQ` (normal post-OTA reset), `lastErrorCode = 0`, `lastLine = 0`, and **0 mid-ride reboots**.
> 5. **Key Findings & Optional Follow-Ups:**
>    - **High-speed (`32–36 mph`) under-prediction (`-45 to -60 W`, `-9% to -12%`):** Corroborated independently by pure coastdown deceleration physics (`-M_eff · v · dv/dt`), which rises to `+15 to +18 W` above the model at `27–30 mph` even with zero drivetrain load.
>    - **PCB Temperature (`pcb_temp_c`):** Boot conversion fix worked (`20 °C` live at `t = 0 s` vs. `0 °C` for 88 s in `v2.0.1`), but `pcb_temp_c` stayed flat at `20 °C` for all 15 min — dynamic `≥ +1 °C` increment still merits confirmation on a longer ride or warm-enclosure bench check.
>    - **PM-Paired ERG Check:** Because `v2_0_2_quick_verify` ran standalone (`PM = 0xFFFF`), running `erg_pm_paired_check.json` is recommended as a follow-up to confirm the `v2.0.2` time-windowed PM averaging fix with PM `40894` paired on-device.

---

## 1. Session Configuration & Telemetry Health

| Parameter | Recorded Value |
| :--- | :--- |
| **Trainer / Firmware** | Device ID `14466` (Type `17`, FE-C), HW rev `3`, SW `2.0.2`, S/N `4036049026` |
| **Reference Power Meter** | Device ID `40894` (Type `11`, Page `0x10` + Page `0x12` Crank Torque) |
| **Standalone Roller PM Override** | RAM-only Page `0xF3` `powerMeterId = 65535` (`0xFFFF`); `powerMeterConnected = false` on all 432 Page `0xF1` packets; cleanly restored to `40894` at `t = 900.01 s` |
| **Calibration Parameters** | `K_drag = 0.015728`, `F_rr = 15.018`, `servoOffset = 40`, `k_gap = 1.00`, `M_eff = 11.2 kg`, `userWeight = 77.1 kg`, `bikeWeight = 9.95 kg`, `wheelSize = 2098 mm` |
| **Boot Diagnostics (`0xF4`)** | 28 packets (every 32.5 s): `bootCount = 2`, `resetReasonMask = 0x04 (SREQ)`, `hasErrorReset = false`, `lastErrorCode = 0`, `lastLine = 0`, `uptimeS = 255` (saturated), **0 `device_reboot` markers** |
| **Battery (`0x52`)** | 79 packets: `8.04 V → 8.01 V` (`New`), `operatingHours`: `0.071 h → 0.320 h` (`sensor_read_timeout_handler` fired 7× on ~128 s cadence) |
| **CSV Logger Continuity** | 3,600 rows, `dt` min `245 ms` / median `250.0 ms` / max `255 ms`, **0 gaps > 350 ms** |

### ANT+ RF Coexistence Note (Periodic 27.4 s Trainer RX Gap)
The `.jsonl` capture showed 45 trainer RX gaps of `750 ms` (2 missed 4 Hz frames) spaced almost identically every **27.43 s** (`5.25, 32.99, 60.24, 87.74, 115.24, 142.49 s, ...`), plus one brief cluster near `t = 96 s`. This is expected ANT+ channel beat coexistence rather than firmware stalling:
- **27.43 s beat:** Exact beat period between the trainer's own **ANT+ FE-C** channel (`8192` ticks = `4.000 Hz`) and **ANT+ Speed** channel (`8118` ticks = `4.036 Hz`): $T_{\text{beat}} = \frac{8192 \times 8118}{32768 \times (8192 - 8118)} = 27.425\text{ s}$.
- **204 s beat (`t ≈ 96 s`):** Beat period between trainer FE-C (`8192`) and external PM (`8182`).
- Zero impact on control, servo smoothness, or CSV telemetry.

---

## 2. Standalone Steady-State Accuracy & Model Replay

Trimming the first 15 s of each step for servo/speed settling and comparing firmware-reported `roller_watts` against the reference PM (and cross-checking PM Page `0x10` instant/accumulated vs. Page `0x12` crank torque, which agreed within `~1 W`):

| Step | Window (s) | Speed (mph) | Actual Servo | Sim `dT` (°C) | Sim Steady (W) | Roller (W) | PM CSV (W) | PM P18 Trq (W) | Bias (Rol − PM) | 4 Hz RMSE | 5 s RMSE |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `tire_warmup` (min 0–1) | 15–60 | 15.06 | 2000 | 0.0 | 106.0 | 105.8 | 120.4 | — | `-14.6 W (-12.1%)` | — | — |
| `tire_warmup` (min 1–2) | 60–120 | 15.16 | 2000 | 0.0 | 106.5 | 106.4 | 117.3 | — | `-11.0 W (-9.3%)` | — | — |
| `tire_warmup` (min 2–3) | 120–180 | 15.10 | 2000 | 0.0 | 106.1 | 106.1 | 116.0 | — | `-9.9 W (-8.6%)` | — | — |
| `tire_warmup` (min 3–4) | 180–240 | 15.01 | 2000 | 0.0 | 105.5 | 105.6 | 114.8 | — | `-9.2 W (-8.0%)` | — | — |
| `tire_warmup` (min 4–5) | 240–300 | 14.96 | 2000 | 0.0 | 105.1 | 105.0 | 112.4 | 113.7 | `-7.4 W (-6.6%)` | — | — |
| `quick_steady_start` | 315–420 | 16.05 ± 0.13 | 1200 | 3.0 | 232.8 | 232.5 | 231.7 | 232.5 | **`+0.85 W (+0.37%)`** | 6.3 W | 2.8 W |
| `quick_erg_160w` | 435–510 | 16.39 ± 0.51 | 1359–1411 | 5.7 | 160.9 | 161.3 | 155.7 | 157.9 | `+5.64 W (+3.62%)` | 9.4 W | 6.2 W |
| `quick_erg_230w` | 525–600 | 16.65 ± 0.14 | 1213–1229 | 7.5 | 229.8 | 229.9 | 225.0 | 225.2 | `+4.89 W (+2.17%)` | 8.4 W | 5.3 W |
| `quick_erg_140w` | 615–660 | 17.02 ± 0.51 | 1452–1466 | 8.4 | 141.2 | 143.3 | 142.6 | 144.2 | **`+0.69 W (+0.48%)`** | 9.7 W | 5.2 W |
| `quick_steady_late` | 795–840 | 15.87 ± 0.14 | 1200 | 10.6 | 226.4 | 227.3 | 220.9 | 221.8 | `+6.35 W (+2.87%)` | 9.3 W | 7.1 W |
| `quick_cooldown` | 855–900 | 16.01 ± 0.13 | 2000 | 10.5 | 113.2 | 113.3 | 116.6 | 117.3 | `-3.29 W (-2.83%)` | 4.4 W | 3.5 W |
| **All Settled Warm** | **6 steps** | **15.9–17.0** | **1200–2000** | **3.0–10.6** | — | **193.67** | **190.98** | — | **`+2.69 W (+1.41%)`** | **8.00 W** | **5.03 W** |

- **Firmware-to-Model Fidelity:** Offline replay of the exact `v2.0.2` equations (`MAG_LUT_A10`, Smythe $\alpha = 1.0$, $v_{\text{pk},0} = 7.195\text{ m/s}$, $C_{\text{drum}} = 2383\text{ J/K}$, $h_0 = 1.14$, $h_1 = 0.504$) matches on-device `roller_watts` within `±0.1–0.9 W` across all steady-state holds.

---

## 3. Tire Warm-Up vs. Virtual Drum Thermal Drift Decomposition

Mag-OFF implied rolling resistance $F_{\text{rr}} = P_{\text{pm}}/v - K_{\text{drag}} v^2$ decreased monotonically across the entire 15 minutes:
- **Min 0–1:** `17.16 N` (`+2.14 N` above configured `15.02 N`, `-14.6 W`)
- **Min 4–5 (end of 5-min warm-up):** `16.11 N` (`-7.4 W`)
- **Min 14–15 (`quick_cooldown`):** `15.49 N` (`-3.3 W`)

This cleanly explains the observed **`-10.8 W`** PM drop between `quick_steady_start` (`231.7 W` at `t = 315–420 s`) and `quick_steady_late` (`220.9 W` at `t = 795–840 s`), both at servo `1200`:
- Slightly lower speed (`16.05 → 15.87 mph`): **`-2.9 W`**
- Residual tire warm-up between min 5 and min 15 (`16.11 → 15.49 N` × `7.1 m/s`): **`-4.4 W`**
- Virtual drum thermal fade (`dT: 3.0 → 10.6 °C`): **`-3.5 W`**
- **Total accounted drop:** `-2.9 - 4.4 - 3.5 = -10.8 W` (matching observed `-10.8 W` exactly).

Inside `quick_steady_late` (starting 35 s after two 500 W sprints), the residual error decayed from `+8.1 W` (`795–810 s`) → `+7.3 W` (`810–825 s`) → **`+3.7 W (+1.6%)`** (`825–840 s`) as the drum surface equilibrated back toward bulk virtual `dT`.

---

## 4. ERG Mode Step Response & Servo Stability (Standalone)

| ERG Step | Target (W) | Settling Time | Settled `Rol` (W) | Settled `PM` (W) | Settled Servo Range (Span / $\sigma$) | Behavior Notes |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `quick_erg_160w` | 160 | **2.75 s** | `161.3 ± 9.1` (`+1.3 W`) | `155.7 ± 9.2` | `1359..1411` (52 / 10.2) | Immediate drop `1200 → 1365`; single `+47` move at `t=507 s` tracked rider spinning up `82 → 93 RPM` (`16.2 → 18.5 mph`) before the 230 W step. |
| `quick_erg_230w` | 230 | **8.75 s** | `229.9 ± 6.0` (`-0.1 W`) | `225.0 ± 7.1` | `1213..1229` (16 / 3.4) | Monotonic ramp `1411 → 1291 → 1253 → 1238 → 1229 → 1224`, zero overshoot, zero hunting. |
| `quick_erg_140w` | 140 | **3.25 s** | `143.3 ± 13.8` (`+3.3 W`) | `142.6 ± 11.5` | `1452..1466` (14 / 3.8) | Instant unsmoothed drop `1216 → 1446` (`smooth_steps = 0` on ERG release), rock-solid hold. |

---

## 5. Sprints, Abrupt Coastdowns & High-Speed (`> 30 mph`) Physics Finding

### 5.1 Sprint Peaks & Coastdown Drop Latency
- **Sprint 1 (`680–705 s`, servo `1248`):** Peak speed **`33.44 mph`**, peak `Rol = 571 W` / `PM = 625 W`. Stopping pedaling at `t ≈ 692.5 s` dropped `roller_watts` `397 → 275 → 0 W` by `t = 693.75 s` (**~1.0 s**, while still at `25.9 mph`). The PM remained frozen at `475 W` / `106 RPM` until `t = 696.25 s` (~3 s cadence timeout).
- **Sprint 2 (`740–765 s`, servo `1250`):** Peak speed **`36.18 mph`**, peak `Rol = 533 W` / `PM = 651 W`. After pedaling 6 s into the coast step (`t = 751–756 s`), stopping pedaling at `t ≈ 757.0 s` dropped `roller_watts` `440 → 57 → 0 W` by `t = 758.75 s` (**~1.0 s**, at `23.5 mph`), ~2 s ahead of the PM (`527 W → 0 W` at `t = 760.75 s`).

### 5.2 High-Speed (`32–36 mph`) Under-Prediction & Coastdown Deceleration Check
During the steady high-speed plateaus of both sprints (`dv/dt ≈ 0`), `roller_watts` under-predicted `pm_watts` by **45–60 W (`-9% to -12%`)**:
- **Sprint 1 (`686–692 s`, `32.9 mph`, servo `1248`):** `Rol = 441.9 W` vs. `P18 = 486.6 W` (`-44.7 W`, `-9.2%`)
- **Sprint 2 (`747–757 s`, `35.0 mph`, servo `1250`):** `Rol = 453.7 W` vs. `P18 = 513.3 W` (`-59.6 W`, `-11.6%`)
- *(Consistent with the Dec 17 `v2.0.1` ride, where `v2.0.2` model replay also read low at `33–37 mph`.)*

Evaluating pure coastdown deceleration power $P_{\text{decel}} = -M_{\text{eff}} v \frac{dv}{dt}$ ($M_{\text{eff}} = 11.2\text{ kg}$, zero pedaling and zero drivetrain load) directly from Page `0x10` speed timestamps in Coastdown 2 (`servo = 1250`, `dT = 9.7 °C`):

| Speed Band (mph) | $P_{\text{decel}}$ (W) | $P_{\text{model}}$ (W) | Diff (W) | Ratio ($P_{\text{decel}} / P_{\text{model}}$) |
| :---: | :---: | :---: | :---: | :---: |
| `30.2` | 403.2 | 385.5 | **`+17.7 W`** | `1.046` |
| `27.2` | 363.0 | 347.7 | **`+15.3 W`** | `1.044` |
| `24.2` | 312.9 | 310.5 | `+2.4 W` | `1.008` |
| `21.4` | 270.3 | 274.5 | `-4.2 W` | `0.985` |
| `18.6` | 235.8 | 237.9 | `-2.2 W` | `0.991` |
| `15.9` | 187.7 | 201.9 | `-14.1 W` | `0.930` |
| `13.3` | 151.5 | 165.3 | `-13.8 W` | `0.916` |
| `8.5` | 85.3 | 95.9 | `-10.6 W` | `0.889` |

**Interpretation:** Even with *zero drivetrain loss*, $P_{\text{decel}} / P_{\text{model}}$ tilts upward with speed — from `0.89–0.93` at `8–16 mph` to `1.045` (`+15 to +18 W`) at `27–30 mph`. Adding ~3% drivetrain loss (`~15 W` at 500 W) and warm tire `F_rr` delta (`+0.47 N × 15.6 m/s ≈ +7 W` at 35 mph) points to slightly higher real cubic windage ($K_{\text{drag}}$ from spinning wheels/spokes/drums) and/or flatter high-speed eddy roll-off above `25 mph`. Accuracy across normal `12–24 mph` riding remains unaffected; worth revisiting only if high-speed sprint precision becomes a priority.

---

## 6. Minor Firmware & Protocol Observations

1. **PCB Temperature (`pcb_temp_c`, NCT75):**
   - **Boot fix verified:** Reported live `20 °C` from `t = 0.00 s` (vs. `0 °C` for 88 s in `v2.0.1`), confirming the 60 ms boot one-shot read in [main.c](../../irt/firmware/emotion/main.c#L1914-L1917).
   - **Dynamic rise still unconfirmed:** All 432 Page `0xF1` frames reported `20 °C` (`0x14`) despite 7 executions of `sensor_read_timeout_handler`. With only ~8.5 min of moderate magnetic power (`dT_drum ≈ 10.6 °C`), the PCB away from the drum may genuinely have warmed `< 1 °C` (below Page `0xF1`'s `1 °C` integer resolution). A longer thermal ride or a 3-min warm-enclosure bench check is needed to prove periodic one-shot re-triggering updates live.
2. **Benign 2-Count Servo Deadband at Step 5 (`1248` vs. `1250`):**
   - Exiting ERG at `t = 660.01 s`, the PWA sent `Page 0x30 Basic 44%` (moving servo to `1248`) followed 220 ms later by `Page 0xF0 Set Servo 1250`. Because `|1250 - 1248| = 2` is not strictly greater than `MIN_THRESHOLD_MOVE (2)` in [resistance.c](../../irt/firmware/emotion/libraries/resistance.c#L29), the firmware skipped the 2-count move for Sprint 1 (`~1 W` impact). Sprint 2 came from `2000` and landed on `1250` cleanly.

---

## 7. Cross-Ride Calibration Sensitivity, ERG Tuning & LUT Resolution Analysis

### 7.1 Cross-Ride Calibration Check (Dec 17 vs. Dec 18)
Pooling settled warm steady-state points (`|dv/dt| < 0.15 m/s²`, constant servo over `±2 s`) across both the Dec 17 40-min ride (`N = 4,672`, `t ≥ 360 s`) and Dec 18 15-min ride (`N = 1,581`, `t ≥ 315 s`) shows that every operating regime is already within **`±1.6% to ±2.9%` (`±2 to ±5 W`)**:

| Resistance Band | Dec 17 (`40 m`) | Dec 18 (`15 m`) |
| :--- | :---: | :---: |
| **Mag OFF (`2000`)** | `-1.75 W (-1.84%)`, `F_rr ≈ 15.30 N` | `-3.36 W (-2.87%)`, `F_rr ≈ 15.49 N` |
| **Light Mag (`1350–1599`)** | `+3.17 W (+2.15%)` | `+2.45 W (+1.63%)` |
| **Med Mag (`1180–1349`)** | `+4.14 W (+2.02%)` | `+3.60 W (+1.58%)` |
| **Heavy Mag (`800–1179`)** | **`-5.16 W (-1.82%)`** | *(not tested)* |

Because `1180–1599` runs slightly high (`+2.5 to +4 W`) while both `Mag OFF` (`-2 to -3 W`) and `Heavy Mag < 1180` (`-5 W`) run slightly low, **any single global scalar tweak (`F_rr`, `k_gap`, or `servo_offset`) trades accuracy across zones**:

| Parameter Set | Dec 17 Bias / RMSE | Dec 18 Bias / RMSE |
| :--- | :---: | :---: |
| **Current (`F_rr=15.02`, `k_gap=1.00`, `srvOff=40`)** | **`-1.80 W` / `9.83 W`** | **`+2.31 W`** *(5 s RMSE `5.03 W`)* |
| `F_rr=15.40`, `k_gap=1.00`, `dx=0` | `+1.05 W` / `9.68 W` | `+5.11 W` / `15.27 W` |
| `F_rr=15.40`, `k_gap=0.95`, `dx=0` | `-4.20 W` / `11.61 W` | `+1.23 W` / `14.34 W` |
| `F_rr=15.40`, `srvOff=28` (`dx=+12`) | `-4.31 W` / `11.23 W` | `+0.39 W` / `14.28 W` |
| `F_rr=15.02`, `k_gap=0.96`, `dx=0` | `-6.01 W` / `12.20 W` | `-0.79 W` / `14.34 W` |

**Conclusion:** Do not hand-tweak flash calibration constants. Day-to-day `F_rr` variance (`15.30–15.49 N` vs. `15.02 N`) is best handled dynamically by **Phase 6 on-device spin-down calibration**.

### 7.2 LUT Resolution vs. Curve Shape (`MAG_LUT_A10`)
Evaluating whether increasing the 33-point LUT (`800..1600`, step `25`) to finer steps (e.g., 65 points) would reduce the `1180–1599` vs. `< 1180` split:
- **Linear-interpolation chord error bound:** From the discrete second differences of `MAG_LUT_A10`, the maximum midpoint interpolation error across all 32 intervals is **`0.263 W` in $A(x)$** (at `x = 1350`), which equals only **`0.131 W` at 16 mph** (`0.210 W` at 35 mph). Adding more LUT knots cannot meaningfully change reported power.
- **Fine servo-bin shape residual (isolating $P_{\text{mag}}$ at warm $F_{\text{rr}} = 15.40\text{ N}$):**

| Servo Bin | Dec 17 Residual (`F_rr=15.40 N`) | Dec 18 Residual (`F_rr=15.40 N`) | Mean $P_{\text{mag}}$ |
| :---: | :---: | :---: | :---: |
| `1125–1175` (`~1150`) | `-2.18 W` (`N=2,517`) | *(not tested)* | `154 W` |
| `1175–1225` (`~1205`) | `+6.34 W` (`N=32`) | `+7.12 W` (`N=855`) | `110–116 W` |
| `1300–1400` (`~1350`) | `+10.86 W` (`N=195`) | `+6.41 W` (`N=251`) | `45–50 W` |
| `1400–1500` (`~1440`) | `+5.87 W` (`N=514`) | `+3.59 W` (`N=169`) | `20–28 W` |
| `1600–2000` (`Mag OFF`) | `+0.54 W` (`N=648`) | `-0.62 W` (`N=222`) | `0 W` |

- **Takeaway:** The residual is a small **`+4 to +7 W` curve-shape bulge** in the `1200–1500` light-to-mid tail (likely linkage cosine geometry / fringe-field drop-off vs. the Phase 2 parametric curve, plus possible approach backlash), not an interpolation-resolution issue. Keep **33 knots**; if standalone open-loop precision below `±2%` is ever desired post-Phase 6, collect a dedicated **warm bidirectional servo sweep** (`900 → 1550 → 900` at fixed speed) and refit the *values* of the existing 33 knots.

### 7.3 Tightening ERG Mode on Target (No Firmware Changes Required)
In standalone ERG mode, `v2.0.2` already held `roller_watts` within **`-0.1 to +3.3 W`** of target. To bring **real crank PM watts** and step transitions even tighter without firmware modifications:
1. **Enable PM-Paired ERG (`powerMeterId = 40894`):** Closed-loop `magnet_position_adjust()` + `m_pm_offset_watts` ([resistance.c](../../irt/firmware/emotion/libraries/resistance.c#L411-L486), [magnet.h](../../irt/firmware/emotion/libraries/magnet.h#L34)) automatically trims out the remaining `3–5 W` tire/thermal/LUT offset down to the **`±2.0 W`** deadband (`MAG_ADJUST_DEADBAND_WATTS`).
2. **Reduce `adjustSeconds` from `5 s → 3 s` (Page `0xF3`):** Keeping `averageSeconds = 3` (for clean multi-stroke windows on the interleaved `1.25 Hz` PM, or `2 s / 2 s` if riding purely standalone) nearly halves the cadence/speed re-solve lag seen during `quick_erg_230w`'s `18.5 → 16.6 mph` settle (`8.75 s → ~4–5 s`) and tightens power tracking during cadence shifts.

---

## 8. Suggested Optional Follow-Up Tests

1. **PM-Paired ERG Verification (`erg_pm_paired_check.json`):** Run with the roller paired to PM `40894` to confirm on-bike that `v2.0.2`'s time-windowed `ant_bp_avg_power_window()` + `speed_window_stats()` eliminate the `v2.0.1` ~30 s servo limit cycle.
2. **Live `pcb_temp_c` Increment Check:** Confirm a `≥ +1 °C` step on Page `0xF1` during a longer ride (or 3-min warm-enclosure bench check) to prove periodic NCT75 one-shot re-triggering updates dynamically.
