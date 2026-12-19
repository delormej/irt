# Historical Eddy-Current & Bench Physics Validation (2014 vs. 2026)

Rigorous quantitative validation of the separable eddy-current model $P_{\text{mag}}(x, v) = A(x)\frac{v^2}{(v_{\text{pk}}^2 + v^2)^\alpha}$ against the 2014 `research/` corpus (`BenchPhysicsBundle`, deduplicated GOLD sessions, and mag-off coastdowns).

---

## 1. Pure Bench Physics Validation (`BenchPhysicsBundle`)

### 1a. Independent Fits of $(v_{\text{pk}}, \alpha)$ vs. 2026 `fitted_params.json`

| Dataset | Fit Mode | Pts (Fit/Tot) | $v_{\text{pk}}$ (m/s) | $v_{\text{pk}}$ (mph) | $\alpha$ | RMSE (W) | RMSE (% mean) | RMSE (% max) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Visual Recordings [Big Magnet] (≤1,142 W) | Smythe ($\alpha=1.0$) | 53/55 | 10.608 | 23.73 | 1.000 | **8.61** | 3.61% | 1.28% |
| Visual Recordings [Big Magnet] (≤1,142 W) | Free $\alpha \in [0.7, 1.05]$ | 53/55 | 6.401 | 14.32 | 0.700 * | **6.86** | 2.88% | 1.02% |
| Visual Recordings [Small Magnet] (≤764 W) | Smythe ($\alpha=1.0$) | 36/36 | 9.256 | 20.70 | 1.000 | **8.03** | 5.40% | 2.72% |
| Visual Recordings [Small Magnet] (≤764 W) | Free $\alpha \in [0.7, 1.05]$ | 36/36 | 9.785 | 21.89 | 1.050 * | **7.90** | 5.32% | 2.68% |
| Outrunner Power (brushless motor) | Smythe ($\alpha=1.0$) | 8/8 | 3.228 | 7.22 | 1.000 | **4.27** | 4.55% | 2.04% |
| Outrunner Power (brushless motor) | Free $\alpha \in [0.7, 1.05]$ | 8/8 | 1.901 | 4.25 | 0.700 * | **3.87** | 4.13% | 1.85% |
| SmallMag-Balance Test (pure torque) | Smythe ($\alpha=1.0$) | 9/9 | 8.458 | 18.92 | 1.000 | **1.76** | 2.15% | 0.93% |
| SmallMag-Balance Test (pure torque) | Free $\alpha \in [0.7, 1.05]$ | 9/9 | 6.042 | 13.52 | 0.700 * | **1.47** | 1.80% | 0.78% |
| **2026 `eddy_smythe` (reference)** | Smythe ($\alpha=1.0$) | 298 | 7.574 | 16.94 | 1.000 | **6.78** | — | — |
| **2026 `eddy_free` (reference)** | Free $\alpha$ | 298 | 5.042 | 11.28 | 0.700 * | **6.10** | — | — |
| **2026 `selected_with_thermal`** | Smythe ($\alpha=1.0$, cold) | 298 | 7.195 | 16.09 | 1.000 | — | — | — |

*`*` indicates $\alpha$ hit the optimization bound (`0.70` or `1.05`).*

### 1b. Normalized LUT Shape $A(x)/A(1100)$: 2026 vs. 2014 Big Mag vs. 2014 Small Mag

| Servo | 2026 LUT $A/A_{1100}$ | 2026 Meas $A/A_{1100}$ | 2014 Big Mag $A/A_{1100}$ | 2014 Small Mag $A/A_{1100}$ |
|---:|---:|---:|---:|---:|
| 1500 | 0.067 | — | 0.038 | 0.027 |
| 1450 | 0.121 | 0.118 | 0.055 | — |
| 1400 | 0.193 | — | 0.088 | 0.164 |
| 1300 | 0.401 | 0.393 | 0.223 | 0.389 |
| 1200 | 0.686 | — | 0.548 | 0.689 |
| 1150 | 0.843 | 0.806 | 0.710 | 0.943 |
| 1100 | 1.000 | 1.000 | 1.000 | 1.000 |
| 1050 | 1.148 | — | 1.166 | — |
| 1000 | 1.281 | — | 1.447 | 1.275 |
| 900 | 1.492 | 1.447 | 1.776 | 1.309 |
| 800 | 1.630 | — | 1.936 | 1.315 |
| 700 | — | — | 1.974 | 1.318 |

- **Shape RMS diff vs. 2026 LUT (unshifted):** Big Mag = `0.1695`, Small Mag = `0.1348`.
- **After allowing `(scale, dx_servo)` shift:** Big Mag RMS drops to `0.0436` (`scale=1.324`, `dx=+87.3`), Small Mag RMS drops to `0.0666` (`scale=0.850`, `dx=-50.0`).

---

## 2. Multi-Rider / Multi-Unit Generalization across GOLD Historical Sessions

- GOLD sessions before dedup: **50** → dropped **4** near-duplicates → **46** unique GOLD sessions.
- Qualifying sessions (≥20 mag-on windows across ≥2 mag-on servos): **25** (16567 total windows, 6841 mag-on windows).

### 2a. Overall Bake-Off Across All Qualifying GOLD Sessions

| Model | Per-Session Free Params | All-Win Median RMSE (W) | All-Win Mean RMSE (W) | All-Win Pooled RMSE (W) | Mag-On Median RMSE (W) | Mag-On Mean RMSE (W) | Mag-On Pooled RMSE (W) |
|---|---|---:|---:|---:|---:|---:|---:|
| CurrentFirmwareModel (default) | 0 | **28.96** | 35.89 | 31.74 | **28.26** | 39.39 | 40.93 |
| CurrentFirmwareModel (fitted base) | 2 (`K_drag, F_rr`) | **15.92** | 20.94 | 21.02 | **15.73** | 24.07 | 27.75 |
| 2026 Eddy (zero-shot magnet) | 2 (`K_drag, F_rr`) | **20.17** | 26.90 | 26.05 | **27.66** | 32.10 | 33.72 |
| 2026 Eddy (+ scalar `k_gap`) | 3 (`K_drag, F_rr, k_gap`) | **10.59** | 13.60 | 15.36 | **18.56** | 18.17 | 18.31 |
| 2026 Eddy (+ `k_gap` + `dx_servo`) | 4 (`K_drag, F_rr, k_gap, dx`) | **6.42** | 9.56 | 11.85 | **7.35** | 9.22 | 11.40 |

- **Fitted `k_gap` distribution (Model c):** median = `1.135`, IQR = `[0.975, 1.228]`, range = `[0.617, 1.428]`.
- **Fitted `dx_servo` distribution (Model d):** median = `+75.0`, IQR = `[+37.9, +102.4]`, range = `[-87.2, +206.7]` (with median `k_gap = 1.388`).

### 2b. Breakdown by Rider (Mag-On Median RMSE, W)

| Rider | Sessions | Mag-On Wins | FW Default | FW Fitted Base | 2026 Eddy Zero-Shot | 2026 Eddy + `k_gap` | 2026 Eddy + `k_gap, dx` | Median `k_gap` | Median `dx` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Eric Saltzman/Jason (Son) | 1 | 373 | 45.32 | 9.74 | 12.39 | **9.52** | **9.29** | 0.816 | +37.9 |
| Jason | 9 | 1703 | 22.35 | 15.73 | 27.66 | **21.32** | **6.48** | 1.198 | +92.8 |
| Payton | 3 | 1774 | 38.14 | 4.89 | 6.72 | **8.08** | **3.99** | 0.789 | +175.0 |
| TR Testing | 5 | 936 | 58.88 | 20.52 | 65.03 | **16.69** | **11.78** | 1.386 | +19.0 |
| unknown | 7 | 2055 | 28.14 | 11.94 | 33.28 | **25.08** | **9.03** | 0.986 | +91.4 |

### 2c. Breakdown by Magnet Type (Mag-On Median RMSE, W)

| Magnet Type | Sessions | Mag-On Wins | FW Default | FW Fitted Base | 2026 Eddy Zero-Shot | 2026 Eddy + `k_gap` | 2026 Eddy + `k_gap, dx` | Median `k_gap` | Median `dx` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| big | 3 | 1465 | 48.73 | 20.93 | 64.30 | **16.69** | **11.78** | 1.386 | +54.0 |
| small | 1 | 29 | 213.98 | 150.18 | 65.03 | **25.76** | **23.42** | 0.617 | -57.6 |
| unknown | 21 | 5347 | 28.14 | 12.61 | 26.80 | **18.56** | **7.31** | 1.135 | +91.4 |

### 2d. Per-Session Results (All Qualifying GOLD Sessions)

| Session | Rider | Mag | Wins (On/Tot) | FW Base (W) | Eddy 0-shot (W) | Eddy +`k_gap` (W) | Eddy +`k_gap,dx` (W) | `k_gap` | `dx` |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| `irt_1.2.3_20141119_fixed.csv` | Eric Saltzman/Jason (Son) | unknown | 373/875 | 9.7 | 12.4 | 9.5 | 9.3 | 0.816 | +38 |
| `black_arm_level_1-4_15mph_newdev.csv` | Jason | unknown | 72/90 | 23.7 | 27.7 | 23.4 | 20.1 | 1.228 | +98 |
| `black_arm_level_1-4_15mph_olddev.csv` | Jason | unknown | 65/107 | 21.8 | 30.0 | 19.8 | 3.6 | 1.238 | +116 |
| `irt_1.0.0_20141022-194415-2.csv` | Jason | unknown | 181/1376 | 75.6 | 66.1 | 33.8 | 9.9 | 1.428 | -87 |
| `irt_1.2.1_20141102-110343-6.csv` | Jason | unknown | 666/761 | 7.2 | 15.7 | 12.7 | 7.4 | 1.169 | +93 |
| `irt_1.2.3_20141113-163058-8.csv` | Jason | unknown | 337/1504 | 8.3 | 26.3 | 18.6 | 6.5 | 1.136 | +68 |
| `irt_1.2.3_20141118-161457-7.csv` | Jason | unknown | 188/1436 | 15.7 | 24.0 | 21.7 | 5.4 | 1.055 | +68 |
| `servo_calibration-20140817-194518-7.csv` | Jason | unknown | 87/293 | 12.6 | 32.5 | 28.9 | 10.2 | 1.094 | +102 |
| `silver_arm_level_1-4_15mph_newdev.csv` | Jason | unknown | 57/81 | 14.1 | 18.8 | 10.1 | 6.1 | 1.198 | +58 |
| `silver_arm_level_1-5_15mph_olddev.csv` | Jason | unknown | 50/78 | 21.0 | 31.4 | 21.3 | 4.0 | 1.225 | +132 |
| `log-20140722-140531-7.csv` | Payton | unknown | 473/479 | 6.9 | 8.1 | 8.1 | 6.4 | 1.010 | +207 |
| `log-20140805-214613-6.csv` | Payton | unknown | 194/210 | 3.1 | 5.1 | 2.5 | 2.5 | 0.629 | +48 |
| `log-20140812-140311-8.csv` | Payton | unknown | 1107/1216 | 4.9 | 6.7 | 8.6 | 4.0 | 0.789 | +175 |
| `180lb_large_mag_auto_tests.csv` | TR Testing | big | 126/189 | 20.5 | 64.3 | 16.7 | 11.8 | 1.386 | +84 |
| `180lb_large_mag_range_adjust_speed.csv` | TR Testing | big | 713/1031 | 20.9 | 74.0 | 35.0 | 26.0 | 1.416 | +54 |
| `180lb_small_mag_range_adjust_speed.csv` | TR Testing | small | 29/47 | 150.2 | 65.0 | 25.8 | 23.4 | 0.617 | -58 |
| `log-20140617-154211-3.csv` | TR Testing | unknown | 30/39 | 19.8 | 26.8 | 7.0 | 6.3 | 1.281 | +19 |
| `log-20140617-160715-9.csv` | TR Testing | unknown | 38/59 | 19.4 | 78.0 | 7.3 | 7.3 | 1.390 | +0 |
| `2014-07-01 Modeling Power Curve.xlsx[log-20140701-144957-2]` | unknown | unknown | 77/995 | 11.9 | 33.9 | 31.1 | 9.1 | 1.086 | +109 |
| `2014-07-03 Testing New Model - off by 30 watts.xlsx[log-20140703-210823-5]` | unknown | unknown | 148/212 | 6.0 | 7.7 | 7.7 | 5.9 | 0.986 | +91 |
| `20140106-ridelog.xlsx[20140106-ridelog]` | unknown | unknown | 794/1281 | 41.0 | 21.7 | 11.8 | 11.8 | 0.759 | +1 |
| `20140108-new-servo-123pos-ridelog.xlsx[20140108_log]` | unknown | big | 626/1073 | 48.0 | 20.5 | 7.1 | 6.9 | 0.780 | +11 |
| `20140319-ridelog.xlsx[20140319-ridelog]` | unknown | unknown | 197/701 | 17.3 | 38.0 | 25.1 | 10.2 | 1.217 | +75 |
| `20140624-speed-mag-test.csv` | unknown | unknown | 60/983 | 11.1 | 33.3 | 33.2 | 9.0 | 0.975 | +127 |
| `20140709-speed+steps1-6_servo.csv` | unknown | unknown | 153/1451 | 11.0 | 34.3 | 27.5 | 7.4 | 1.135 | +101 |

---

## 3. Coastdown Inertia ($M_{\text{eff}}$) Cross-Check

- Qualifying historical sessions (mag-off coastdowns + ≥10 mag-off steady windows spanning ≥2 m/s): **18** sessions, **27** clean zero-pedaling coastdowns (`63` soft-pedaling segments excluded).

| Source | $M_{\text{eff}}$ (kg) | Notes |
|---|---:|---|
| **2014 Historical Coastdowns (per-segment median)** | **12.279** | IQR `[10.83, 13.05]` kg, mean `12.02 ± 3.25` kg (n=27) |
| **2014 Historical Coastdowns (per-session median)** | **12.362** | IQR `[10.54, 13.11]` kg, mean `12.10 ± 3.17` kg (n=18) |
| `Crr Calcs (v4.2).xlsx`: $J_m / r_d^2$ ($J_m = 0.0154$) | **8.994** | Roller drums + flywheel alone ($r_d = 4.1380$ cm) |
| `Crr Calcs (v4.2).xlsx`: $J_{m,\text{app}} / r_d^2$ ($J_{m,\text{app}} = 0.01855$) | **10.831** | Roller drums + flywheel + bike wheels |
| **2026 `fitted_params.json` (mag-off)** | **11.030** | 3 mag-off coastdowns |
| **2026 `fitted_params.json` (joint)** | **11.181** | 3 mag-off + 2 servo=1100 coastdowns |
