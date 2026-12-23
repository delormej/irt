# Phase 13B — Small-Magnet (17×10 mm) Calibration Sweep Analysis (`v2.6.0`)

**Dates:** 2026-12-22 (Sweep 1: `900..1600`, `10–30 mph`) & 2026-12-23 (Sweep 2: Unclamped `800..1100`, `10–25 mph`)  
**Logs:**
- **Sweep 1 (Dec 22 evening, full `900..1600` + spin-downs):**
  - BLE GATT JSONL (full session, strict superset): `data/bench_2026/irt-ble-log-2026-12-22_19-13-44.jsonl` *(gitignored; 26.35 min, 5,603 BLE frames)*
  - Calibration Lab 4 Hz CSV (Run 2 only): `data/bench_2026/irt-cal-small_mag_sweep-2026-12-22_19-40-00.csv` *(gitignored; 14.13 min, 3,393 rows)*
- **Sweep 2 (Dec 23 morning, unclamped `small_mag_inner_peak` `800..1100` in `LARGE_30MM` mode):**
  - BLE GATT JSONL (phone, native workout markers): `data/irt-ble-log-2026-12-23_09-06-42.jsonl` *(gitignored; 18.82 min, 4,066 BLE frames, 57 markers)*
  - ANT+ Packet JSONL (laptop, simultaneous `4 Hz` trainer + `4 Hz` Quarq Page `0x12`): `data/irt-ant-log-2026-12-23_08-55-52.jsonl` *(gitignored; 31.84 min, 14,309 packets; `irt-ant-log-2026-12-23_08-55-07.jsonl` is 0 B)*
  - Calibration Lab 4 Hz CSV: `data/irt-cal-small_mag_inner_peak-2026-12-23_09-25-22.csv` *(gitignored; 17.92 min, 4,302 rows)*
- **Out-of-Sample Cross-Validation Log (Dec 22 morning, same roller & PM):**
  - `data/bench_2026/irt-ant-log-2026-12-22_08-26-07.jsonl` ([Pre-Sweep Ride Analysis](phase-13b-small-mag-ride-analysis.md))

**Hardware & Firmware:** `v2.6.0` (`servoOffset: 0` — jig-reference unit, `ca_drag: 0.015728`, `userWeight: 77.1 kg`, `bikeWeight: 9.95 kg`, `wheelSize: 2098 mm`; `magnetType: "small"` during Sweep 1, temporarily `"large"` during Sweep 2 so `800..875` were unclamped), Quarq `AGZ40894` external reference power meter (`BLE CPS 0x1818 / 0x2A63` + `ANT+ Page 0x12`)  
**Analysis Script:** [analyze_small_mag_sweep.py](../../cli/scripts/analyze_small_mag_sweep.py)  
**Related Plans:** [phase-13-small-magnet-support.md](../phases/phase-13-small-magnet-support.md), [phase-16-spindown-freewheel-and-window.md](../phases/phase-16-spindown-freewheel-and-window.md), [small_mag_sweep.json](../../pwa/public/workouts/small_mag_sweep.json), [small_mag_inner_peak.json](../../pwa/public/workouts/small_mag_inner_peak.json)

---

## Executive Summary

1. **Phase 13B Complete — Unclamped `800..1100` Sweep Proves `x_peak = 800u` (Zero Inner-Rim Droop):**
   - Sweep 2 (`small_mag_inner_peak`, `43/43` clean holds, zero clamping across `{800, 825, 850, 875, 900, 950, 1000, 1100, 2000}`) measured strictly increasing magnetic braking all the way to **`servo = 800`** at every speed (`10, 15, 20, 25 mph`), adding **`+28.3 W` (`+6.1%`)** in eddy-current asymptote from `900 → 800` (`461.7 → 490.0 W`) with a gentle flat-top approach (`850: 98.5%`, `825: 99.5%`, `800: 100.0%`).
   - Because the modern jig-reference unit sits `~105` ticks further inward (`x0 ≈ 1105`) than the 2014 test arm (`x0 ≈ 1210`), inner-rim droop does not occur inside `800..1600`. The locked small-magnet LUT therefore spans the full **33-point range (`800..1600`, step `25`)** with `MAG_SMALL_MAX_RES_POS = 800u`.
2. **Stitched 102-Hold Final Fit (`Dec 22` + `Dec 23`) Cuts RMSE `44.5 W → 2.65 W`:**
   - Simultaneous BLE (`1 Hz`) and ANT+ (`4 Hz`) captures of Sweep 2 agreed to **`-0.12 ± 1.47 W`** across all `43` holds, and inter-day repeatability between Sweep 1 and Sweep 2 was **`k_dec23 / k_dec22 = 1.011`** (`1.1%`).
   - Stitching all **102 clean holds** (`59` from Sweep 1 `900..1500` @ `10–30 mph` + `43` from Sweep 2 `800..1100` @ `10–25 mph`) locks **`MAG_SMALL_V_PK0_MPS = 9.377f`** (`20.98 mph`), **`MAG_SMALL_MAX_RES_POS = 800u`**, **`MAG_SMALL_TARGET_TIME_MAG_ON_MS = 1630u`**, and a strictly decreasing C²-smooth 33-point **`MAG_LUT_SMALL_A10`** (`4902..0`, min span `10`).
   - Validation across every dataset:
     - **102 stitched holds (physical `K_drag = 0.02625`):** **`2.65 W` RMSE** (`7.8 W` max across `71–570 W`; `2.91 W` RMSE on `4 Hz` ANT+ Sweep 2).
     - **102 stitched holds (existing flash `ca_drag = 0.015728` untouched):** **`5.14 W` RMSE** (`5.27 W` on `4 Hz` ANT+ — nearly 2× below the `< 10 W` Phase 13C gate).
     - **Sweep 2 4 Hz CSV settled rows (`n = 1,334`):** **`8.43 W` RMSE** (`-0.63 W` bias).
     - **Out-of-sample 84-min ANT+ ride (`n = 1,426`, `1075..1594`, `ΔT = 0..16.5 °C`, flash `ca_drag = 0.015728`):** **`4.86 W` RMSE** at `k_gap = 1.000` (`4.27 W` at `k_opt = 0.972`).
3. **Phase 16 (`v2.6.0`) Live Spin-Down Gate & `k_gap ≈ 1.00` Recovery — `PASS`:**
   - Pre-sweep BLE Admin Mag-OFF (`4000 ms`, `F_rr = 15.520 N`) and 2× freewheel-triggered Mag-ON spin-downs (`1504 ms` / `k_prov = 0.695` and `1501 ms` / `k_prov = 0.675`, `3 ms` repeatability) executed cleanly on hardware.
   - Re-evaluating those exact two hardware spin-downs with the locked Phase 13C LUT (`A(1100) = 252.0 W`, `v_pk0 = 9.377 m/s`) yields **`k_gap = 0.977`** (cold) and **`0.949`** (warm), and simulated `v2.6.0` 2-band `{8.0, 6.0, 4.0}` recovery centers at **`k_gap = 1.007`** with **`1.98%` band spread** (vs `15%` firmware limit).
4. **Phase 13C Released (`v2.6.1`) & Hardware Smoke-Tested:**
   - Locked constants propagated in lockstep across firmware (`magnet.h`/`.c`, removing the `900` servo clamp so small-magnet mode spans the full `800..1600` range), PWA (`magnetServoModel.ts`, `SpinDownCalibrationCard.tsx` `<= 1725 ms` v2 Mag-ON threshold, `SettingsReferenceCard.tsx`, `App.tsx`), and CLI (`fitted_params.json`, `models.py`).
   - Shipped in **`v2.6.1`** (`51,056 B` `.bin` `+0 B`, `760 B` free RAM `+0 B`, `0` `__aeabi_d*`, `173/173` CuTest, `379/379` Vitest, `73/73` pytest), flashed and E2E ANT+/BLE smoke-tested (`PASS`, including `--test-dfu-trigger`) on `CE:77:86:CE:D0:FD`.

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

## 5. Sweep 2 (2026-12-23) — Unclamped `800..1100` Inner-Rim Peak & Final Stitched Fit

### 5.1 Transport Integrity & BLE vs. 4 Hz ANT+ Cross-Check

On 2026-12-23, [small_mag_inner_peak.json](../../pwa/public/workouts/small_mag_inner_peak.json) was ridden with `magnetType = "large"` (`servoOffset = 0`, `v2.6.0`) and recorded simultaneously on phone BLE (`irt-ble-log-2026-12-23_09-06-42.jsonl`, native markers + `~2 Hz` Quarq `0x2A63`) and laptop ANT+ (`irt-ant-log-2026-12-23_08-55-52.jsonl`, `4 Hz` trainer + `4 Hz` Quarq `Page 0x12`, clock offset `ant_wall - ble_wall = +1.640 s`, speed RMSE `0.0503 m/s`).

- **Zero clamping:** All `43/43` extracted holds met `|dv/dt| <= 0.15 m/s²` (`0` rushed holds thanks to dedicated Mag-OFF `spinup` steps) and `actual_servo == target_servo` across `{800, 825, 850, 875, 900, 950, 1000, 1100, 2000}`.
- **BLE vs. 4 Hz ANT+ agreement (`n = 43` holds):**
  - Speed difference (`ANT − BLE`): `+0.0018 ± 0.0198 m/s`
  - Crank-torque PM difference (`ANT − BLE`): `-0.21 ± 1.24 W`
  - Inertia-corrected steady power difference (`ANT − BLE`): **`-0.12 ± 1.47 W`**
- **Inner-rim power monotonicity (zero droop down to `800`):**

| Servo | 10 mph (`P_ss` ANT / BLE) | 15 mph (`P_ss` ANT / BLE) | 20 mph (`P_ss` ANT / BLE) | 25 mph (`P_ss` ANT / BLE) | Stitched $A(x)$ | % of Peak |
|---:|---:|---:|---:|---:|---:|---:|
| **800** | `162.1 / 161.9 W` | `269.3 / 269.5 W` | `365.5 / 367.0 W` | `469.4 / 466.3 W` | **490.0 W** | **100.0%** |
| **825** | `161.4 / 161.2 W` | `266.9 / 266.6 W` | `352.9 / 357.0 W` | — | **487.3 W** | **99.5%** |
| **850** | `160.6 / 161.4 W` | `266.5 / 265.4 W` | `363.7 / 363.2 W` | `461.4 / 458.3 W` | **482.5 W** | **98.5%** |
| **875** | `158.1 / 158.2 W` | `264.0 / 262.9 W` | `357.8 / 358.8 W` | — | **471.8 W** | **96.3%** |
| **900** | `154.7 / 154.6 W` | `259.4 / 259.0 W` | `357.4 / 354.4 W` | `449.3 / 449.6 W` | **461.7 W** | **94.2%** |
| **950** | `146.2 / 147.1 W` | `248.6 / 248.8 W` | `344.1 / 342.9 W` | — | **425.6 W** | **86.9%** |
| **1000** | — | — | — | — | **377.9 W** | **77.1%** |
| **1100** | — | — | — | — | **251.7 W** | **51.4%** |
| **1200** | — | — | — | — | **143.9 W** | **29.4%** |
| **1300** | — | — | — | — | **52.2 W** | **10.7%** |
| **1400** | — | — | — | — | **15.6 W** | **3.2%** |
| **1500** | — | — | — | — | **4.8 W** | **1.0%** |

### 5.2 Stitched 102-Hold Joint Fit & LUT Parameterization Bake-Off

Because Sweep 2 only covered `800..1100` (`10–25 mph`), fitting Sweep 2 alone leaves the `1200..1500` tail unanchored and couples `(A, v_pk0)`. Jointly stitching **Sweep 1 (`59` holds, `900..1500`, `10–30 mph`) + Sweep 2 (`43` holds, `800..1100`, `10–25 mph`) = `102` clean holds** with per-session `F_rr(t)` and thermal ODEs and shared `(K_drag, v_pk0, A(x))` yields:
- **Inter-day repeatability:** Free relative session scale `k_dec23 / k_dec22 = 1.0113` (BLE) / `1.0182` (ANT+); locking `k_sess = 1.0` changes RMSE by only `0.02–0.04 W`.
- **Stitched physical parameters:** `K_drag = 0.026253 N·s²/m²` (`0.026427` on ANT+), **`v_pk0 = 9.377 m/s`** (`20.98 mph`; `9.338 m/s` on ANT+, `0.4%` delta), raw knot RMSE **`2.64 W`** (`2.85 W` ANT+).
- **Why C²-smooth monotone LUT beats 4-parameter generalized logistic:** On the full 12-knot `800..1500` curve, a 4-parameter logistic slightly overshoots `1100` (`+6.0 W`) and undershoots `1200` (`-9.1 W`), raising Sweep RMSE from `2.65 → 3.00 W` and out-of-sample 84-min ride RMSE (`1075..1594`) from `4.86 → 5.38 W`. A C²-regularized strictly decreasing 33-point LUT (`λ₂ = 0.35, λ₃ = 0.20`) preserves a **strictly unimodal first derivative** (`d1` smoothly peaks at `-32.5 W / 25 ticks` around `1050..1075` and tapers cleanly to `-1.0 W / 25 ticks` at `1575..1600`) while matching every measured knot within `0.8 W`:

| LUT Parameterization (`800..1600`, 33 pts) | Stitched 102 Holds (Phys `K`) | Stitched 102 Holds (Flash `K=.0157`) | Dec 23 CSV (`n=1,334`, FwK) | 84-Min Ride (`n=1,426`, FwK `k=1 / k_opt`) | Mag-ON `1100` RK4 / 2-Band `k_gap` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| 4-param Generalized Logistic | `3.00 W` (max `10.1 W`) | `5.45 W` | `8.60 W` | `5.38 W` / `5.00 W` (`k=0.976`) | `1613 ms` · `k=0.984` (`2.0%` spread) |
| **Locked C² Smooth Monotone (`v_pk0 = 9.377`)** | **`2.65 W` (max `7.8 W`)** *(ANT: `2.91 W`)* | **`5.14 W`** *(ANT: `5.27 W`)* | **`8.43 W`** *(`-0.63 W` bias)* | **`4.86 W` / `4.27 W`** (`k=0.972`) | **`1629 ms → 1630 ms` · `k=1.007` (`1.98%` spread)** |

### 5.3 Stitched Residual Matrix (`Pred − Obs`, W — Locked LUT, Physical `K = 0.02625`, `n = 102`)

| Servo | 10 mph | 15 mph | 20 mph | 25 mph | 30 mph |
|---:|---:|---:|---:|---:|---:|
| **800** | `-5.3` | `+1.6` | `+1.7` | `-0.4` | — |
| **825** | `-5.3` | `-0.7` | `+2.6` | — | — |
| **850** | `-5.4` | `+0.8` | `+2.2` | `-1.3` | — |
| **875** | `-3.8` | `+1.0` | `+1.4` | — | — |
| **900** | `-2.7` | `+0.8` | `+3.0` | `-0.2` | `-3.2` |
| **950** | `-2.2` | `+1.0` | `+0.0` | `+0.8` | — |
| **1000** | `-0.9` | `-0.4` | `+2.5` | `-3.7` | — |
| **1100** | `-1.1` | `+2.1` | `+0.7` | `-2.1` | — |
| **1200** | `+0.8` | `+2.8` | `+3.5` | `-4.9` | — |
| **1300** | `-1.3` | `-1.5` | `-2.6` | `+4.5` | `-0.4` |
| **1400** | — | `-3.1` | `-1.0` | `+3.8` | — |
| **1500** | — | `-0.6` | `-2.9` | `+2.9` | — |
| **2000** | `+1.0` | `-0.0` | `-1.6` | `+2.6` | — |

### 5.4 Final Locked Phase 13C Constants (Firmware, PWA & CLI Parity)

- **`MAG_SMALL_MAX_RES_POS`:** `800u` *(33-point full range `800..1600`, step `25`, matching Large 30 mm)*
- **`MAG_SMALL_V_PK0_MPS`:** `9.377f` m/s (`20.98 mph`)
- **`MAG_SMALL_TARGET_TIME_MAG_ON_MS`:** `1630u` ms *(nominal RK4 `8.0 → 4.0 m/s` @ `1100`, `k_gap = 1.0`, `F_rr = 15.018 N`, `K_drag = 0.015728`, `M_eff = 11.2 kg`)*
  - *PWA note:* `SpinDownCalibrationCard.tsx` `inferSpinDownV2FromTargetTimeMs()` threshold updated from `<= 1600` to `<= 1725` ms so Phase 16 v2 Mag-ON targets (`1140 / 1380 / 1630 ms`) remain cleanly separated from legacy `2.0 m/s`-floor targets (`1830 / 2230 / 2360 ms`).
- **`MAG_LUT_SMALL_A10[33]` (`800..1600`, step `25`, `×10`, strictly decreasing, min span `10`):**
  ```c
  4902u, 4873u, 4818u, 4726u, 4611u, 4453u, 4258u, 4034u, 3775u, 3480u, 3161u,
  2836u, 2520u, 2227u, 1954u, 1692u, 1436u, 1180u,  935u,  712u,  525u,  382u,
   279u,  207u,  155u,  117u,   88u,   65u,   48u,   34u,   21u,   10u,    0u
  ```
- **Standard resistance levels:** Because `x_peak = 800u` and `A(1300) = 52.5 W (10.7%)`, `A(1200) = 143.6 W (29.3%)`, `A(1100) = 252.0 W (51.4%)`, `A(1000) = 377.5 W (77.0%)`, `A(900) = 461.1 W (94.1%)`, `A(800) = 490.2 W (100.0%)`, the factory 7-level preset `[2000, 1300, 1200, 1100, 1000, 900, 800]` spans the small magnet's useful range cleanly without needing a separate `900`-clamped preset.

### 5.5 Net Change vs. Provisional Phase 13A Curve (`v2.6.0` → `v2.6.1`)

Compared to the provisional 2014-corpus fit shipped in `v2.4.0`–`v2.6.0`:
1. **`900` servo clamp removed:** `MAG_SMALL_MAX_RES_POS` lowered from `900u` → `800u` and `MAG_SMALL_LUT_LEN` expanded from `29u` → `33u` (`800..1600`, step `25`). Because `resistance.c` (`resistance_position_set()`, `resistance_pct_get()`, `resistance_pct_set()`) and `magnet.c` (`eddy_a_of_x()`, `magnet_position_thermal()`, `magnet_position_adjust()`) all read `magnet_max_resistance_pos()` / `active_spec()->max_res_pos`, ERG, Simulation, Basic Resistance `0–100%`, Standard levels, and direct servo control (`0xF0:0x61`) now use the full `800..1600` range cleanly.
2. **Midpoint shifted `~100` ticks inward (`x0 ≈ 1206 → 1105`):** Strongly reduced overprediction across `1100..1500` (eliminating the systematic bias that forced `v2.6.0` Mag-ON spin-downs down to `k_gap ≈ 0.675`).
3. **Higher peak asymptote & rollover speed:** `A(x)` climbed from a flat `400.0 W` cap at `900` to `461.1 W` at `900` and **`490.2 W` at `800`** (`+90.2 W` / `+22.6%`), while cold `v_pk0` rose from `8.458` → **`9.377 m/s`** (`18.9 → 21.0 mph`), eliminating the `-131 W` high-speed underprediction at `900 @ 30 mph`.

Side-by-side at nominal `k_gap = 1.0`, cold (`ΔT = 0 °C`; 20 mph speed factor `0.5277 → 0.4762`):

| Servo | Old $A(x)$ (`v2.6.0`) | New $A(x)$ (`v2.6.1`) | $\Delta A$ | Old $P_{\text{mag}}$ @ 20 mph | New $P_{\text{mag}}$ @ 20 mph | $\Delta P$ @ 20 mph |
|---:|---:|---:|---:|---:|---:|---:|
| **800** | *400.0 (clamped)* | **490.2 W** | **+90.2 W** | *211.1 W* | **233.4 W** | **+22.3 W** |
| **825** | *400.0 (clamped)* | **487.3 W** | +87.3 W | *211.1 W* | **232.1 W** | +21.0 W |
| **850** | *400.0 (clamped)* | **481.8 W** | +81.8 W | *211.1 W* | **229.4 W** | +18.3 W |
| **875** | *400.0 (clamped)* | **472.6 W** | +72.6 W | *211.1 W* | **225.1 W** | +14.0 W |
| **900** | 400.0 W | **461.1 W** | +61.1 W | 211.1 W | **219.6 W** | +8.5 W |
| **950** | 388.1 W | **425.8 W** | +37.7 W | 204.8 W | **202.8 W** | -2.0 W |
| **1000** | 370.1 W | **377.5 W** | +7.4 W | 195.3 W | **179.8 W** | -15.5 W |
| **1100** | 308.4 W | **252.0 W** | **-56.4 W** | 162.8 W | **120.0 W** | **-42.7 W** |
| **1200** | 212.4 W | **143.6 W** | **-68.8 W** | 112.1 W | **68.4 W** | **-43.7 W** |
| **1300** | 113.6 W | **52.5 W** | **-61.1 W** | 59.9 W | **25.0 W** | **-34.9 W** |
| **1400** | 47.1 W | **15.5 W** | -31.6 W | 24.9 W | **7.4 W** | -17.5 W |
| **1500** | 14.0 W | **4.8 W** | -9.2 W | 7.4 W | **2.3 W** | -5.1 W |
| **1600** | 0.0 W | **0.0 W** | 0.0 W | 0.0 W | **0.0 W** | 0.0 W |

### 5.6 Phase 13C Release (`v2.6.1`) & Hardware Verification Summary

- **Released:** Tag `2.6.1` (`IRT_V2_REV_A1_C_2_6_1.zip`, `51,056 B` `.bin` `+0 B` vs `2.6.0` as LTO folded the now-identical `800u`/`33u` bounds to offset `+8 B` LUT data, `760 B` free RAM `+0 B`, `0` `__aeabi_d*`), mirrored automatically to GitHub Pages PWA.
- **Hardware smoke test (`CE:77:86:CE:D0:FD`):** `PASS` via `smoke_test_roller.py --expect-fw 2.6.1 --test-dfu-trigger` (ANT+ `0x51` & BLE DIS `0x2A26` = `2.6.1`, all 6 GATT services, FTMS `0x13`/`0x14` + live `0x2AD2`, Admin `0x46` allowlist + `ERR_BUSY_CAL`, buttonless `0xF0:0x64` DFU `ACK_OK` + reflash, ANT+ coexistence intact, `0xF4` `last_err == 0x0000`).
- **Upgrade note (from `v2.4.0`–`v2.6.0`):** Rollers that previously saved `magnet_type = SMALL_17MM` keep `v_pk0 = 8.458` in persisted flash until `Small (17 mm)` (`0xF0:0x67:0x21`) is written once under `v2.6.1` (refreshing flash `v_pk0` to `9.377 m/s`), followed by a Mag-ON spin-down to re-center `k_gap ≈ 1.00`.
