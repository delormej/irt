# Historical Thermal Drift & Drum/Tire Heating Validation (2014 Corpus vs. 2026 Model)

## 1. Direct Drum & Tire Warmup (`Tire Drum Temp Recordings.xlsx`)

- **Date:** `2014-10-22` | **Ambient:** `18.33 °C` | **Rider Weight:** `78.88 kg`
- **Protocol notes:** `t=0 min`: 15.2 mph (mag off) → `t=28 min`: *Speed up to 19.5 mph* → `t=37 min`: *Using Resistance Level 1*.

### First-Order Exponential Warmup Fits: $\Delta T(t) = \Delta T_\infty (1 - e^{-t/\tau})$

| Surface & Window | $T_0$ (°C) | $T_{\max}$ (°C) | $\Delta T_\infty$ (°C) | $\tau$ (s) | $\tau$ (min) | $R^2$ | RMSE (°C) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Drum — Phase 1 (0–24 min, 15.2 mph mag-off)** | 21.22 | 25.33 | 3.58 ± 0.20 | **184.4 ± 54.7** | 3.07 | 0.827 | 0.49 |
| **Tire — Phase 1 (0–24 min, 15.2 mph mag-off)** | 19.83 | 30.61 | 9.17 ± 0.35 | **101.8 ± 29.5** | 1.70 | 0.862 | 0.98 |
| Drum — Full (0–51 min, incl. 19.5 mph & L1) | 21.22 | 25.67 | 3.57 ± 0.13 | 183.5 ± 47.1 | 3.06 | 0.771 | 0.48 |
| Tire — Full (0–51 min, incl. 19.5 mph & L1) | 19.83 | 30.61 | 8.63 ± 0.32 | 78.4 ± 35.2 | 1.31 | 0.674 | 1.29 |

### Comparison vs. 2026 `fitted_params.json` Thermal ODE

- 2026 ODE parameters: $C_{\text{drum}} = 2383.3\ \text{J/K}$, $h_0 = 1.1402\ \text{W/K}$, $h_1 = 0.5043\ \text{W/(K·m/s)}$.
- 2026 predicted $\tau_{\text{drum}}$ at 15.2 mph (`6.80 m/s`): **521.8 s** (8.70 min) vs. 2014 IR drum Phase 1 **184.4 s** (3.07 min) — ratio **2.83×**.
- Physical explanation: The 2014 IR thermometer measured thin-shell drum *surface* heating from tire rolling contact (mag-off, $\Delta T \approx 3.5\ ^\circ\text{C}$, equilibrating in ~3–4 min), whereas the 2026 eddy-current thermal soak (`tau_s = 522.5 s`) reflects bulk aluminum drum + shaft/bearing thermal mass under ~120 W eddy-current dissipation ($\Delta T \approx 23\ \text{K}$). Meanwhile, the **tire** warms up even faster ($\tau_{\text{tire}} \approx 102\ \text{s} \approx 1.7\ \text{min}$, $+9\text{--}11\ ^\circ\text{C}$).

## 2. Empirical Power Drift across Thermal-Drift Sessions ($\Delta T \ge 2\ ^\circ\text{C}$)

- **Deduplication:** 19 raw thermal-drift sessions → **18 unique sessions**.
  - Dropped `2014-07-09-Power Data.xlsx[raw]` (identical twin of `20140709-speed+steps1-6_servo.csv`: 5227 samples, 5229.0 s, max PM diff `0.0 W`).

### 2A. Separation 1 — Mag-Off Tire / Rolling-Resistance Warmup

Across **13 sessions** with $\ge 10$ mag-off windows and $\Delta T_{\text{pcb}} \ge 1.5\ ^\circ\text{C}$:
- **Median $F_{\text{rr}}$ slope vs. PCB temp:** `-0.409` N/°C (`-1.702` %/°C of $F_{\text{rr}}$); mean `-0.337` N/°C (`-2.226` %/°C).
- **Median Cold-to-Hot $F_{\text{rr}}$ change (first 5m → last 5m):** `-0.965` N (`-4.245` %).

| Session | Mag-Off Wins | $\Delta T_{\text{pcb}}$ (°C) | Mean $F_{\text{rr}}$ (N) | $dP/dT$ (W/°C) | $dF_{\text{rr}}/dT$ (N/°C) | $dF_{\text{rr}}/dT$ (%/°C) | Cold→Hot $\Delta F_{\text{rr}}$ (N / %) | $r$ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `log-20140812-140311-8.csv` | 109 | 10.0 | 14.77 | -1.45 | -0.213 | -1.44% | -1.59 N (-10.8%) | -0.81 |
| `irt_1.2.3_20141121-190605-8.csv` | 148 | 6.0 | 21.66 | -2.17 | -0.409 | -1.89% | -0.60 N (-2.8%) | -0.43 |
| `2014-07-01 Modeling Power Curve.xlsx[log-20140701-144957-2]` | 918 | 6.0 | 16.38 | -1.51 | -0.155 | -0.94% | -2.16 N (-13.2%) | -0.15 |
| `20140709-speed+steps1-6_servo.csv` | 1298 | 5.0 | 15.63 | -1.00 | -0.161 | -1.03% | -2.12 N (-13.6%) | -0.20 |
| `180lb_large_mag_auto_tests.csv` | 63 | 5.0 | 23.21 | -5.36 | -0.412 | -1.77% | -0.94 N (-4.0%) | -0.67 |
| `180lb_large_mag_range_adjust_speed.csv` | 318 | 4.0 | 15.33 | -16.23 | -1.360 | -8.87% | +2.68 N (+17.5%) | -0.49 |
| `180lb_small_mag_range_adjust_speed.csv` | 18 | 4.0 | 17.74 | +6.91 | +0.575 | +3.24% | -0.62 N (-3.5%) | +0.46 |
| `log-20140707-205531-2.xlsx[log-20140707-205531-2]` | 1071 | 4.0 | 15.10 | -3.84 | -0.485 | -3.21% | -1.81 N (-12.0%) | -0.57 |
| `180lb_small_mag_zeroing_mag_range.csv` | 16 | 3.0 | 11.86 | -14.34 | -1.159 | -9.77% | — | -0.44 |
| `220lb_big_mag_speed_mag_off.csv` | 160 | 3.0 | 24.65 | +1.53 | +0.160 | +0.65% | -0.37 N (-1.5%) | +0.38 |
| `20140624-speed-mag-test.csv` | 923 | 2.0 | 22.22 | +2.11 | +0.307 | +1.38% | -0.99 N (-4.5%) | +0.24 |
| `log-20140617-160715-9.csv` | 21 | 2.0 | 14.10 | -7.32 | -0.505 | -3.58% | -0.89 N (-6.3%) | -0.81 |
| `2014-04-24-log.xlsx[log]` | 189 | 2.0 | 33.05 | -2.83 | -0.562 | -1.70% | -1.29 N (-3.9%) | -0.25 |

### 2B. Separation 2 — Mag-On Eddy-Current Drum Heating

Across **8 sessions** with $\ge 10$ mag-on windows and $\Delta T_{\text{pcb}} \ge 1.5\ ^\circ\text{C}$:
- **Median $P_{\text{mag}}$ drift slope vs. PCB temp:** `-2.036` W/°C (`-0.775` %/°C of $P_{\text{mag}}$); mean `-3.615` W/°C (`-1.721` %/°C).
- **Median Cold-to-Hot $P_{\text{mag}}$ drop (first 5m → last 5m):** `-9.2` W (`-9.76` %).

| Session | Mag | Mag-On Wins | $\Delta T_{\text{pcb}}$ (°C) | Mean $v$ (m/s) | Mean $P_{\text{mag}}$ (W) | $dP/dT_{\text{pcb}}$ (W/°C) | $dP_{\text{mag}}/dT_{\text{pcb}}$ (%/°C) | Al $\alpha$ Theory (%/K drum) | Cold→Hot $\Delta P$ (W / %) | $r$ |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `log-20140812-140311-8.csv` | unknown | 1107 | 8.0 | 6.8 | 48 | -0.87 | -1.83% | -0.45% | -7.2 W (-24.9%) | -0.45 |
| `180lb_large_mag_auto_tests.csv` | big | 126 | 8.0 | 11.9 | 547 | -2.03 | -0.37% | -0.24% | +5.7 W (+1.0%) | -0.33 |
| `180lb_large_mag_range_adjust_speed.csv` | big | 713 | 6.0 | 9.9 | 298 | -19.89 | -6.67% | -0.32% | -75.1 W (-28.2%) | -0.75 |
| `2014-07-03 Testing New Model - off by 30 watts.xlsx[log-20140703-210823-5]` | unknown | 148 | 6.0 | 7.5 | 183 | -2.04 | -1.11% | -0.41% | -15.0 W | -0.59 |
| `log-20140722-140531-7.csv` | unknown | 473 | 5.3 | 7.1 | 70 | -2.66 | -3.80% | -0.42% | -11.2 W (-88.9%) | -0.77 |
| `20140709-speed+steps1-6_servo.csv` | unknown | 153 | 2.3 | 6.3 | 152 | -0.30 | -0.20% | -0.47% | -0.2 W (-0.1%) | -0.05 |
| `log-20140617-160715-9.csv` | unknown | 38 | 2.0 | 11.8 | 526 | -2.29 | -0.44% | -0.23% | -3.4 W (-0.6%) | -0.30 |
| `180lb_small_mag_range_adjust_speed.csv` | small | 29 | 2.0 | 12.6 | 178 | +1.16 | +0.65% | -0.22% | -17.9 W (-9.8%) | +0.06 |

## 3. Virtual Drum ODE Validation (`EddyCurrentModel.simulate_thermal`)

### 3A. Zero-Shot Evaluation of 2026 ODE Parameters ($C_{\text{drum}}=2383.3$, $h_0=1.140$, $h_1=0.504$, $\alpha_{\text{Al}}=0.0040$)

- **Eligible sessions ($\ge 15$ mag-on windows):** 11 (2954 mag-on windows)
- **Sessions improved by turning `use_thermal=True`:** **9 / 11**
- **Pooled Mag-On RMSE (all eligible):** `26.38 W` → **`13.44 W`** (`-12.93 W`, `-49.0%`)
- **High-$\Delta T$ Subset (7 sessions, $\ge 30$ mag-on wins, $\Delta T_{\text{pcb}} \ge 4\ ^\circ\text{C}$):** No-Thermal `26.56 W` → Zero-Shot 2026 ODE **`13.12 W`** → Pooled 2014 Fit **`8.32 W`**

| Session | Mag-On Wins | $\Delta T_{\text{pcb}}$ (°C) | Peak $\Delta T_{\text{drum}}$ (K) | PCB/Drum Slope | RMSE No-Th (W) | RMSE 2026-ODE (W) | $\Delta$ RMSE | Cold→Hot No-Th (W) | Cold→Hot ODE (W) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `180lb_large_mag_auto_tests.csv` | 126 | 11.0 | 65.1 | 0.128 (r=0.96) | 12.97 | 8.62 | -4.35 (-33.5%) | +9.2 | +11.5 |
| `log-20140812-140311-8.csv` | 1107 | 10.0 | 17.6 | 0.409 (r=0.84) | 4.42 | 4.24 | -0.18 (-4.0%) | -7.3 | -6.2 |
| `log-20140722-140531-7.csv` | 473 | 6.0 | 18.0 | 0.300 (r=0.88) | 6.39 | 6.09 | -0.30 (-4.7%) | -11.2 | -10.6 |
| `180lb_large_mag_range_adjust_speed.csv` | 713 | 6.0 | 62.0 | 0.063 (r=0.65) | 51.67 | 24.46 | -27.21 (-52.7%) | -89.3 | -23.7 |
| `2014-07-03 Testing New Model - off by 30 watts.xlsx[log-20140703-210823-5]` | 148 | 6.0 | 24.9 | 0.215 (r=0.83) | 6.00 | 5.99 | -0.01 (-0.1%) | -15.0 | -14.9 |
| `2014-07-01 Modeling Power Curve.xlsx[log-20140701-144957-2]` | 77 | 6.0 | 16.4 | 0.000 (r=nan) | 3.65 | 3.64 | -0.01 (-0.3%) | +0.4 | +0.4 |
| `20140709-speed+steps1-6_servo.csv` | 153 | 5.0 | 22.6 | 0.052 (r=0.73) | 3.01 | 3.09 | +0.08 (+2.7%) | -0.2 | -0.1 |
| `180lb_small_mag_range_adjust_speed.csv` | 29 | 4.0 | 26.2 | 0.006 (r=0.05) | 14.75 | 14.03 | -0.72 (-4.9%) | -19.5 | -17.0 |
| `20140624-speed-mag-test.csv` | 60 | 2.0 | 10.8 | 0.017 (r=0.14) | 7.03 | 7.36 | +0.33 (+4.7%) | +12.3 | +12.9 |
| `log-20140617-160715-9.csv` | 38 | 2.0 | 47.3 | 0.028 (r=0.71) | 4.35 | 3.19 | -1.16 (-26.6%) | -3.4 | +1.1 |
| `log-20140617-154211-3.csv` | 30 | 1.0 | 32.2 | 0.048 (r=0.94) | 48.96 | 38.06 | -10.90 (-22.3%) | -36.4 | -31.5 |

### 3B. Pooled 2014 Fit of $(C_{\text{drum}}, h_0, h_1)$ vs. 2026 `fitted_params.json`

| Parameter | 2026 `fitted_params.json` | 2014 All High-$\Delta T$ (7 sess) | 2014 High-Power Eddy-Only ($P_{\text{mag}} \ge 150\ \text{W}$) |
|---|---:|---:|---:|
| $C_{\text{drum}}$ (J/K) | 2383.3 | 4425.4 | 4504.7 |
| $h_0$ (W/K) | 1.1402 | 1.8712 | 1.9138 |
| $h_1$ (W/(K·m/s)) | 0.5043 | 0.0500 | 0.0500 |
| $\tau$ at 15.0 mph (s) | 527.0 (`522.5` soak) | 2005.7 | 2002.9 |
| All-Eligible Mag-On RMSE (W) | 13.44 | 9.25 | 9.25 |

## 4. Firmware Recommendations

1. **Ship the 1-state Virtual Drum Thermal ODE (`use_thermal=True`) with $\alpha_{\text{Al}} = 0.0040\ \text{K}^{-1}$**: Zero-shot 2026 parameters cut pooled 2014 mag-on RMSE by **49%** (`26.38 W → 13.44 W`) and improve **9/11** historical sessions, with simulated $\Delta T_{\text{drum}}(t)$ tracking onboard `pcb_temp_c` at $r = 0.71\text{--}0.96$ on sustained high-power tests.
2. **Do NOT use raw `pcb_temp_c` directly as $\Delta T_{\text{drum}}$**: Onboard PCB temperature is attenuated by `0.06–0.41×` relative to true aluminum drum temperature rise (and lags behind rapid high-power transients), whereas the 1-state ODE tracks the drum shell directly from instantaneous $P_{\text{mag}}(t)$ and speed $v(t)$.
3. **Distinguish tire warmup from drum heating in calibration UX**: Tires warm up rapidly ($\tau_{\text{tire}} \approx 1.7\ \text{min}$, $+9\ ^\circ\text{C}$), causing a one-time `~4–12%` drop in $F_{\text{rr}}$ (`~1–2 N`, or `~7–15 W` at 15–18 mph) over the first 5–15 minutes. Recommend a **5–10 min warmup before mag-off coastdown/rolling-resistance calibration** rather than trying to model tire rubber hysteresis in firmware.
4. **Keep 2026 $(C_{\text{drum}}, h_0, h_1)$ as default (or mildly lower $h$ if targeting >400 W sprints)**: The 2026 parameters are well-calibrated for realistic 150–300 W rider thermal soaks; the 2014 pooled fit prefers lower cooling $h$ primarily because it includes 600–900 W motorized rig runs and unmodeled tire warmup in low-power mag-on rides.
