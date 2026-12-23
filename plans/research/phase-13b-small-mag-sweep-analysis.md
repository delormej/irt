# Phase 13B — Small-Magnet (17×10 mm) Calibration Sweep Analysis (`v2.6.0`)

**Date:** 2026-12-22  
**Logs:**
- BLE GATT JSONL (full session, strict superset): `data/bench_2026/irt-ble-log-2026-12-22_19-13-44.jsonl` *(gitignored; 26.35 min, 5,603 BLE frames)*
- Calibration Lab 4 Hz CSV (Run 2 only): `data/bench_2026/irt-cal-small_mag_sweep-2026-12-22_19-40-00.csv` *(gitignored; 14.13 min, 3,393 rows)*
- Morning Cross-Validation Log (same roller & PM): `data/bench_2026/irt-ant-log-2026-12-22_08-26-07.jsonl` ([Pre-Sweep Ride Analysis](phase-13b-small-mag-ride-analysis.md))

**Hardware & Firmware:** `v2.6.0` (`magnetType: "small"`, `servoOffset: 0` — jig-reference unit, `ca_drag: 0.015728`, `userWeight: 77.1 kg`, `bikeWeight: 9.95 kg`, `wheelSize: 2098 mm`), Quarq `AGZ40894` external reference power meter (`BLE CPS 0x1818 / 0x2A63`)  
**Analysis Script:** [analyze_small_mag_sweep.py](../../cli/scripts/analyze_small_mag_sweep.py)  
**Related Plans:** [phase-13-small-magnet-support.md](../phases/phase-13-small-magnet-support.md), [phase-16-spindown-freewheel-and-window.md](../phases/phase-16-spindown-freewheel-and-window.md), [small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json)

---

## Executive Summary

1. **Provisional 13A LUT replaced with `3.10 W` RMSE across `900..1600` (`10–30 mph`, `71–570 W`):**
   - Provisional `v2.6.0` (`MAG_LUT_SMALL_A10`, `v_pk0 = 8.458 m/s`, `k_gap = 0.675`) had **`44.46 W` RMSE** (`52.02 W` Mag-ON; up to **`-131.2 W`** underprediction at `servo = 900, 30 mph`).
   - Fitting this sweep cuts steady-state error across all 59 clean holds to **`3.10 W` RMSE (`8.6 W` max)** with true `K_drag = 0.0251` (`v_pk0 = 9.588 m/s`), and **`6.86 W` RMSE** even with existing flash `ca_drag = 0.015728` untouched (**`4.58 W` RMSE** out-of-sample on the morning's 84-min ride).
2. **Remaining Phase 13B Blocker — `800` & `850` Were Clamped to `900`, and `x_peak < 900`:**
   - Because `magnetType` remained `"small"` throughout the session (zero `0xF0:0x67:0x21` writes), firmware clamped every `target_servo = 850` and `800` step to `actual_servo = 900`.
   - Crucially, **`A(x)` is NOT saturated at `900`**: it climbs **`+36.7 W` (`+8.4%`)** from `950 → 900` (nearly 3× steeper than the provisional LUT's `+3.0%`). The true physical peak `x_peak` lies **inward of `900`** (likely `800–850`).
   - **Next step:** Run one updated unclamped sweep ([small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json)) with `magnet_type = LARGE_30MM` temporarily selected so the servo reaches `875, 850, 825, 800`, lock `x_peak` empirically, and then cut Phase 13C.
3. **Bonus Phase 16 (`v2.6.0`) Live Spin-Down Gate — `PASS`:**
   - Pre-sweep BLE Admin Mag-OFF (`4000 ms`, `F_rr = 15.520 N`) and 2× freewheel-triggered Mag-ON spin-downs (`1504 ms` / `k_gap = 0.695` and `1501 ms` / `k_gap = 0.675`, `3 ms` repeatability) executed cleanly: edge-triggered Page `0x02` `Speed OK` fired at `27.0 mph`, servo stayed parked at `2000` through `29.5 mph`, engaged `1100` only after freewheel deceleration confirmed, and parked back to `2000` immediately at `4.0 m/s`.

---

## 1. Session Timeline & File Integrity

### File Comparison (Why the BLE JSONL Is Strictly Richer Than the CSV)

| Artifact | Time Span | Contents | Telemetry Fidelity |
| :--- | :--- | :--- | :--- |
| `irt-ble-log-2026-12-22_19-13-44.jsonl` | `0.0..1580.8 s` (`26.35 min`) | Pre-sweep `v2.6.0` spin-downs (`0..286 s`), **Run 1** (`315.9..686.6 s`: warmup, Mag-OFF 10–25 mph holds, 3× Mag-OFF coasts, full 10 mph sweep `1500..900`), **Run 2** (`721.0..1569.3 s`: 15–30 mph sweep, 2× Mag-ON `1100` coasts, cooldown) | `1,579` FTMS `0x2AD2` (`mean dt = 1.000037 s`), `1,579` Admin `0xF1` (exact servo + `flywheelRevs`), `1,969` Quarq `0x2A63` (`~2 Hz`, flags `0x82F` with `1/32 N·m` accumulated crank torque + `1/1024 s` crank timestamps) |
| `irt-cal-small_mag_sweep-2026-12-22_19-40-00.csv` | `721.2..1569.2 s` (`14.13 min`) | **Run 2 only** (`3,393` 4 Hz ZOH rows; steps `0–20` skipped through in ~20 s, full steps `21–73`) | 4 Hz zero-order-hold snapshot of the same BLE streams during Run 2 |

- **Quarq CPS torque validation:** Exact crank-torque power $P_{\text{tq}} = \frac{2\pi (\Delta \tau / 32)}{\Delta t_{\text{crank}} / 1024}$ agreed with `instantPowerW` to **`+0.51 ± 0.32 W`** (`ratio = 1.0028`, `n = 1,926`).
- **Flywheel tick calibration:** Over `t = 320..515 s` (`194.05 s`), cumulative `flywheelRevs / 17.391304` = `1458.37 m` vs integrated `0x2AD2` speed = `1447.51 m` (`ratio = 1.0075`). Note that BLE host notification intervals alternate `0.96 / 0.96 / 1.08 s` (`60 ms` connection-interval quantization around the firmware's exact `1.000 s` `tick_1hz()` cadence).
- **BLE 1 Hz coastdown exclusion (data-hygiene boundary):** BLE FTMS `0x2AD2` and Admin `0xF1` are throttled to `1 Hz` (`0.96 / 0.96 / 1.08 s` host intervals sampling one 0.25 s `v_raw` window per second, with no `1/2048 s` hardware edge timestamps). That is high-fidelity for `10–20 s` steady-state holds (paired with `~2 Hz` Quarq `0x2A63` crank-torque frames) and for reading back **on-device** `calibration.c` spin-down results (`Page 0x01` / `0xF5`), **but severely undersamples rapid coastdowns** (only ~1–2 samples across a `1.5 s` Mag-ON coast). Accordingly, all host-logged BLE coastdown traces (`3×` Mag-OFF + `2×` Mag-ON + pre-sweep coast curves) are **excluded from all physics fits and quantitative claims** below; [analyze_small_mag_sweep.py](../../cli/scripts/analyze_small_mag_sweep.py) strictly skips `phase in ("spinup", "coastdown")`, so zero BLE coastdown samples enter any fitted `K_drag`, `F_rr`, `v_pk0`, `A(x)`, or `MAG_SMALL_TARGET_TIME_MAG_ON_MS` constant.
- **Physical `900` clamping proof:** Actual servo positions observed across all `1,579` Page `0xF1` packets were strictly `{900, 950, 1000, 1100, 1200, 1300, 1400, 1500, 2000}`. Across every speed block, `target = 900 / 850 / 800` delivered identical steady-state power:
  - **10 mph:** `177.4 W` (`900`), `178.4 W` (`850`)
  - **15 mph:** `236.0 W` (`900`), `233.9 W` (`850`), `237.2 W` (`800`)
  - **20 mph:** `353.8 W` (`900`), `353.5 W` (`850`), `354.5 W` (`800`)
  - **25 mph:** `453.9 W` (`900` @ `24.4 mph`), `443.6 W` (`850` @ `24.0 mph`)
  - **30 mph:** `549.7 W` (`900` @ `29.3 mph`), `566.9 W` (`850` @ `29.8 mph`), `564.3 W` (`800` @ `29.5 mph`)
- **Transition-rushing artifacts observed in Run 2:** Holds immediately following a `14–15 mph` Mag-OFF rest spent 4–6 s ramping up to speed inside an 8–10 s hold timer (`servo_800_mph_25`: `dv/dt = +0.363 m/s²`; `servo_1100_mph_30`: `dv/dt = +0.242 m/s²`), motivating dedicated Mag-OFF `spinup` transition steps in [small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json).

---

## 2. Phase 16 (`v2.6.0`) Pre-Sweep Spin-Down Verification

| Run | Mode | Time (s) | Target Speed | On-Device Reported (ms) | Flashed Result | Behavior Verified |
|---|---|---:|---:|---:|---|---|
| #1 | Mag-OFF (`2000`) | `174.5` | `11.180 m/s` (`25.0 mph`) | `4000` | `F_rr = 15.520 N` (`23.5 °C`) | Exact `16 × 250 ms` quantized duration; clean pass |
| #2 | Mag-ON (`1100`) | `195.5` | `12.070 m/s` (`27.0 mph`) | `1504` | `gapOffset = -305` (**`k_gap = 0.695`**) | Edge-triggered `0x02` `cond=0xA0` at `190.3 s`; stayed `2000` at `29.0 mph`; engaged `1100` on freewheel (`24.3 mph`); parked `2000` immediately on finish |
| #3 | Mag-ON (`1100`) | `229.4` | `12.070 m/s` (`27.0 mph`) | `1501` | `gapOffset = -325` (**`k_gap = 0.675`**) | Identical freewheel behavior (`29.5 mph` peak, `3 ms` repeatability), immediate park |

*(Note: All reported durations and flashed `F_rr` / `k_gap` values above were computed **on-device** inside `calibration.c` from hardware `1/2048 s` GPIOTE flywheel edge timestamps—zero BLE fidelity loss. Host-side polyfits of the `1 Hz` BLE `0x2AD2` coast trace are intentionally omitted because `1 Hz` BLE captures only ~1–2 samples across a `1.5 s` Mag-ON coast.)*

---

## 3. Physics Findings

### 3.1 Base Drag (`K_drag ≈ 0.025–0.026`) & Tire Warm-Up

- **Consecutive 80 s Run-1 Mag-OFF steady-hold block (`t = 449..508 s`, `10.9, 14.6, 19.8, 25.7 mph`):**
  - Free fit: **`K_drag = 0.025092 N·s²/m²`, `F_rr = 15.226 N`, RMSE = `1.09 W`** (`+1.7, -0.7, -1.0, +0.5 W` across `11–26 mph`).
  - Under firmware's `ca_drag = 0.015728` (`F_rr = 15.520 N`), Mag-OFF underpredicts by `-4.9 W` at `20 mph` and **`-10.4 W` at `25.7 mph`**.
- **BLE Mag-OFF coastdowns excluded from `K_drag` / `F_rr` / `M_eff` math:** Because BLE `0x2AD2` is `1 Hz` with `60 ms` connection-interval jitter and no hardware edge timestamps, the Run-1 BLE Mag-OFF coastdowns are excluded from deceleration-based `K_drag`, `F_rr`, and `M_eff` fitting. All inertia corrections in this report use firmware's established **`ROLLER_INERTIA_KG = 11.2 kg`** (from Phase 2 ANT+ coastdowns); any independent coastdown-based `K_drag` or `M_eff` cross-check requires `4 Hz` ANT+ captures.
- **Why Phase 2 got `K_drag = 0.015728` (Simpson's Paradox):** Re-fitting the three Dec 15 Large-Magnet ANT+ logs individually also yields **`K_drag = 0.025860` (`07-34-17`), `0.028487` (`07-17-19`), and `0.030790` (`06-51-24`)** (consistent with legacy firmware's `0.024406`). Pooling cold low-speed holds (`F_rr = 14.35 N`) with hot high-speed holds (`F_rr = 14.01 N`) pulled the pooled slope down to `0.015728`. On this evening sweep, tire warm-up likewise lowered steady-hold `F_rr` by ~`0.7 N` between `t = 468 s` (`15.74 N`) and `t = 1250 s` (`14.91 N`).

### 3.2 Eddy-Current Curve (`900..1500`), Separability & Unmeasured `< 900` Peak

Jointly fitting all **59 clean steady holds** (`16` Mag-OFF + `43` Mag-ON, `|dv/dt| ≤ 0.15 m/s²`, **zero coastdown samples**, with self-consistent 1-state virtual drum thermal ODE `C_drum = 2383 J/K`, `h0 = 1.14`, `h1 = 0.504`, `α_Al = 0.0040 /K`) yields:
- **Joint physical fit:** `K_drag = 0.026312`, `F_rr(700 s) = 15.136 N` (`-0.21 N/1000 s`), **`v_pk0 = 9.588 m/s` (`21.45 mph`)**, overall **RMSE = `2.86 W`**, max error **`6.9 W`** across `71–570 W`.
- **Separability confirmed:** Independent per-servo `v_pk0` fits give `9.59 m/s` (`900`, `n=14`), `9.28 m/s` (`950`, `n=4`), `9.73 m/s` (`1000`, `n=4`), and `9.83 m/s` (`1100`, `n=4`).
- **Pure Smythe (`α = 1.0`) confirmed:** Freeing `α` only lowers Mag-ON RMSE from `2.91 → 2.57 W` (`0.34 W`).
- **Thermal ODE basis (steady-state only — BLE hot coastdowns excluded):** The Run-2 BLE Mag-ON `1100` coastdown traces are excluded due to `1 Hz` BLE undersampling (`~1–2` points per coast). Virtual drum thermal ODE validation rests on steady-state hold fits (this 59-hold sweep plus the 84-min ANT+ ride in [Pre-Sweep Ride Analysis](phase-13b-small-mag-ride-analysis.md), where thermal-compensated `k_eff(ΔT_sim)` stayed flat within `±0.5%` across `ΔT = 0 → 15.6 °C`). *(Note: integrating the slow thermal ODE `C_drum = 2383 J/K` across the full `26 min` session at `1 Hz` is unaffected by brief coastdown intervals, which shift `ΔT` by `< 0.2 °C`.)*

| Servo | Fitted $A(x)$ (`v_pk0 = 9.588`, Physical) | Norm ($A/A_{900}$) | Slope per 50 ticks | Provisional `v2.6.0` $A_{\text{prov}}$ | Provisional Norm |
|---:|---:|---:|---:|---:|---:|
| **900** | **471.0 W** | **1.000** | — | 400.0 W | 1.000 |
| **950** | **434.4 W** | **0.922** | **-36.7 W (-7.8%)** | 388.1 W | 0.970 (-3.0%) |
| **1000** | **385.5 W** | **0.818** | -48.9 W (-10.4%) | 370.1 W | 0.925 |
| **1100** | **255.8 W** | **0.543** | **-64.9 W (-13.8%)** | 308.4 W | 0.771 |
| **1200** | **146.6 W** | **0.311** | -54.6 W (-11.6%) | 212.4 W | 0.531 |
| **1300** | **52.7 W** | **0.112** | -46.9 W (-10.0%) | 113.6 W | 0.284 |
| **1400** | **15.2 W** | **0.032** | -18.8 W (-4.0%) | 47.1 W | 0.118 |
| **1500** | **3.9 W** | **0.008** | -5.6 W (-1.2%) | 14.0 W | 0.035 |

- **Why `x_peak < 900`:** The empirical inflection point sits at **`x0 ≈ 1090`** (vs provisional `1206` — **~115 ticks further inward**). Although the second difference is concave-down (`-48.9 → -36.7 W / 50 ticks`), the curve is still rising `+36.7 W` (`+8.4%`) over `950 → 900`. A 3-parameter logistic projects `A(850) ≈ 495 W (+5.0%)` and `A(800) ≈ 511 W (+8.5%)` before inner-rim droop occurs—making an unclamped `800..950` sweep essential to locate `x_peak` empirically.

---

## 4. Model Bake-Off & Out-of-Sample Cross-Validation

Comparing smooth 29-pt generalized-logistic LUT candidates (`900..1600`, step `25`) across the **evening sweep** (`59` holds + `915` 4 Hz CSV rows) and the **morning 84-min ride** (`1,426` steady points, `1075..1594`, `ΔT = 0..15.6 °C`, out-of-sample):

| Model Candidate | Sweep ALL (`n=59`) RMSE / Max | Sweep Mag-ON (`n=43`) RMSE | CSV 4 Hz (`n=915`) RMSE | 84-Min Ride (`n=1,426`) RMSE / Bias | Simulated `v2.6.0` Spin-Down (`8→4 m/s` @ `1100`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **0. Current `v2.6.0` provisional** (`v_pk0=8.458`, `k=0.675/0.661`, `K=.0157`) | `44.46 W` / `135.5 W` | `52.02 W` | `54.32 W` *(live FW)* | `6.44 W` / `+2.08 W` | `1380 ms` target (`k=0.675–0.695`) |
| **A1. Physical LUT (`v_pk0=9.588`) + `K=0.0251`** (`k=1.00 / 0.96`) | **`3.10 W` / `8.6 W`** | **`3.16 W`** | **`11.80 W`** | `4.78 W` / `+2.28 W` | `1596 ms` · `k=0.975` (`0.0%` band spread) |
| **A3. Physical LUT (`v_pk0=9.588`) + flash `K=0.015728`** (`k=1.00 / 0.96`) | **`6.86 W` / `22.3 W`** | `7.59 W` | `12.22 W` | **`4.58 W` / `-1.48 W`** | **`1623 ms`** (nominal `15.018 N`) · `k=0.97–1.01` (`1.3–2.0%` spread) |
| **B1. `K=0.015728`-constrained LUT (`v_pk0=10.511`) + `K=0.015728`** | `3.98 W` / `10.4 W` | `3.85 W` | `11.89 W` | `4.78 W` / `+2.67 W` (`4.04 W` @ `k=0.93`) | `1624 ms` · `k=0.97–1.02` (`0.3–1.0%` spread) |

### Residual Matrix (`Pred − Obs`, W) — Candidate A1 (`Physical LUT`, `v_pk0 = 9.588`, `K = 0.0251`, `k = 1.0`)

| Servo | 10 mph | 15 mph | 20 mph | 25 mph | 30 mph | *(Provisional `v2.6.0` @ 20 / 25 / 30 mph)* |
|---:|---:|---:|---:|---:|---:|---|
| **900** | `-3.1` | `+0.2` | `+3.8` | `+2.7` | `-1.2` | `(-71.0 / -97.4 / -131.2 W)` |
| **950** | `-3.2` | `-1.4` | `-0.9` | `-0.7` | — | `(-62.1 / -86.4 / —)` |
| **1000** | `-2.0` | `-1.9` | `+3.8` | `-5.5` | — | `(-40.9 / -67.0 / —)` |
| **1100** | `-1.7` | `+3.6` | `+6.0` | `+0.5` | — | `(-8.3 / -26.0 / —)` |
| **1200** | `-0.6` | `+0.9` | `+0.7` | `-8.6` | — | `(+7.7 / -8.3 / —)` |
| **1300** | `-0.8` | `-0.8` | `-1.7` | `+5.2` | `-0.4` | `(+9.2 / +12.2 / -1.0 W)` |
| **1400** | — | `-3.0` | `-1.1` | `+3.1` | — | `(+4.5 / +4.0 / —)` |
| **1500** | — | `-0.9` | `-3.7` | `+1.2` | — | `(-3.5 / -4.6 / —)` |
| **2000** | `+2.0` | `+0.2` | `-2.7` | `-0.5` | — | `(-5.2 / -10.4 / —)` |

### Interim `900..1600` Physical LUT (`Candidate A` — Pre-Unclamped Refit Reference)

- **`MAG_SMALL_V_PK0_MPS`:** `9.588f` m/s (`21.45 mph`)
- **`MAG_SMALL_TARGET_TIME_MAG_ON_MS`:** `1625u` ms *(nominal RK4 `8.0 → 4.0 m/s` @ `1100`, `k_gap = 1.0`, `F_rr = 15.018 N`, `K_drag = 0.015728`)*
- **`MAG_LUT_SMALL_A10[29]` (`900..1600`, step `25`, `×10`):**
  ```c
  4733u, 4539u, 4322u, 4084u, 3824u, 3544u, 3248u, 2939u, 2622u, 2304u,
  1991u, 1690u, 1408u, 1150u,  921u,  722u,  555u,  417u,  307u,  221u,
   156u,  108u,   73u,   47u,   30u,   18u,    9u,    4u,    0u
  ```
- **Why Candidate A (`v_pk0 = 9.588`) is preferred over Candidate B (`v_pk0 = 10.511`):** Candidate B distorts `v_pk0` upward by `+0.92 m/s` and inflates `A(1500)` from `3.0 → 16.9 W` solely to absorb missing base drag `(0.0251 - 0.0157) * v^3` at `25–30 mph`. Candidate A preserves true eddy-current physics, clears Phase 13C's `< 10 W` gate even with `ca_drag = 0.015728` untouched (`6.86 W` sweep / `4.58 W` 84-min ride), and drops to `3.10 W` when `ca_drag ≈ 0.025` is configured.

---

## 5. Next Steps to Close Phase 13B → Phase 13C

1. **Run updated [small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json) unclamped (`magnet_type = LARGE_30MM`):**
   - Temporarily switch `magnet_type` to `LARGE_30MM` before starting so firmware allows `servo = 875, 850, 825, 800` without clamping to `900`.
   - Updated workout adds speed-triggered Mag-OFF `spinup` transitions before each `20 / 25 / 30 mph` block (no more accelerating during timed holds), slightly longer steady holds (`15 s` at 10–20 mph, `12 s` at 25 mph, `10 s` at 30 mph starting at speed), and 25-tick resolution across `800..900` (`875` & `825` at 15 and 20 mph).
   - **Transport note:** BLE is fully valid for locking the steady-state `800..1500` LUT / `x_peak` / `v_pk0` fit (and for running on-device `v2.6.0` spin-downs via BLE Admin), since [analyze_small_mag_sweep.py](../../cli/scripts/analyze_small_mag_sweep.py) strictly excludes `coastdown` steps. Record over **ANT+ USB (`4 Hz`)** instead if you also want to analyze offline coastdown deceleration curves (`K_drag`, `M_eff`, or hot-vs-cold coastdown timing).
   - Switch `magnet_type` back to `SMALL_17MM` afterward.
2. **Re-run [analyze_small_mag_sweep.py](../../cli/scripts/analyze_small_mag_sweep.py)** on the unclamped `.jsonl` log to lock final `x_peak` (`800..900`), `MAG_LUT_SMALL_A10`, `MAG_SMALL_V_PK0_MPS`, and `MAG_SMALL_TARGET_TIME_MAG_ON_MS`.
3. **Execute Phase 13C (data-only swap)** across `magnet.c/.h`, `pwa/src/model/magnetServoModel.ts`, and `cli/src/irt_cli/model/`, followed by Mag-OFF + Mag-ON spin-down (`k_gap ≈ 1.00`) and a 10–15 min PM-paired verification ride (`RMSE < 10 W`).
