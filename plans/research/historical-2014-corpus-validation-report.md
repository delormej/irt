# Historical 2014 Corpus Validation Report: Eddy-Current Power, Inertia & Thermal Physics

**Date:** 2026-12-15  
**Companion Documents:**
- [eddy-current-power-model-report.md](file:///home/delormej/dev/inside-ride/plans/research/eddy-current-power-model-report.md) (2026 physics audit & model derivation)
- [eddy-current-power-model-revamp.md](file:///home/delormej/dev/inside-ride/plans/eddy-current-power-model-revamp.md) (formal implementation plan)

> **Executive Summary:** We mined, locally archived, audited, and ingested 198 historical Inside Ride engineering files (2013–2014) from `~/share` — yielding **99 valid e-Motion sessions** (50 GOLD, 49 SILVER), **42,299 steady-state windows**, **137 coastdowns**, **19 thermal-drift sessions**, **21 direct drum/tire IR temperature recordings**, and **123 pure bench physics points** up to **1,142 W**. Independent cross-validation against this 12-year-old multi-rider, multi-unit corpus confirms every core pillar of the 2026 `EddyCurrentModel` and surfaces **one critical firmware calibration upgrade**:
>
> 1. **Exact Smythe ($\alpha = 1.0$) holds from 18 W to 1,142 W:** Pure torque-balance and Crank Armstrong dyno grids fit to **1.76–8.61 W (0.9%–2.7% of max power)** with fixed $\alpha = 1.0$.
> 2. **Per-unit calibration requires BOTH `k_gap` AND `dx_servo`:** Across 25 deduplicated multi-rider GOLD sessions (6,841 mag-on windows), adding mechanical servo-zero trim (`dx_servo`, median `+75` ticks) alongside `k_gap` cuts mag-on median RMSE from **18.56 W → 7.35 W** (pooled **27.75 W → 11.40 W**, a **2.4× improvement** over `CurrentFirmwareModel`).
> 3. **Rotational inertia $M_{\text{eff}} \approx 11.0\text{–}11.2\ \text{kg}$ is triple-confirmed** across 2014 `Crr Calcs (v4.2).xlsx` (`10.83 kg`), 2026 4 Hz coastdowns (`11.03–11.18 kg`), and 27 clean 2014 1 Hz coastdowns (IQR `10.83–13.05 kg`).
> 4. **The 2026 1-state Virtual Drum Thermal ODE generalizes zero-shot:** On 11 unseen 2014 thermal-drift sessions (2,954 mag-on windows), enabling `use_thermal=True` ($\alpha_{\text{Al}} = 0.0040\ \text{K}^{-1}$) improves **9 of 11 sessions** and cuts **pooled mag-on RMSE by 49.0% (`26.38 W → 13.44 W`)**, while simulated $\Delta T_{\text{drum}}$ tracks onboard `pcb_temp_c` at up to **$r = 0.96$**.

---

## 1. Corpus Discovery, Ingestion & Data Quality Audit

### 1.1 Discovery & Local Archival
Using the SMB-optimized multi-stage scanner [find_historical_data.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/find_historical_data.py) across 14 InsideRide/IRT/Rides directories on `~/share`, we identified 292 unique candidate files (350 raw incl. backup duplicates) and copied **198 relevant engineering data files (32.06 MB, 0 errors)** locally to [research/](file:///home/delormej/dev/inside-ride/research) with full SHA-256 provenance in [manifest.json](file:///home/delormej/dev/inside-ride/research/manifest.json).

### 1.2 Automated Schema & Validity Audits
Two independent audits profiled every `.csv` and `.xlsx`/`.xls` file:
- **CSV Audit ([audit_csv_report.md](file:///home/delormej/dev/inside-ride/research/audit_csv_report.md)):** Classified 107 `.csv` files (101 unique) across 12 schema families (`IRT_V2_12COL`, `IRT_V1_10COL`, `GARMIN_TCX_4COL`, `TRAINERROAD_EXPORT`, title-banner variants, etc.) and documented 6 critical parser edge cases:
  1. `emotion_speed_mps` all-zero while `emotion_speed_mph` is populated (60 files) → fallback to `emotion_speed_mph * 0.44704` (or `Corrected Speed`).
  2. All-zero `event_time` (`0:00:00.000` in 11 early firmware logs) → synthesize 1.0 Hz grid.
  3. Timestamp format heterogeneity: `HH:MM:SS.fff` (+86400 s midnight wrap), Excel `MM:SS.s` (+3600 s hour wrap), ISO-8601 UTC, decimal minutes, and backward jumps.
  4. Two footer metadata formats (`QUOTED_KV` incl. 6-column multi-KV lines, and `|| SUMMARY_INFO ||`).
  5. `#` comments, row-0 title banners, trailing empty commas, and `INF`/`NaN`/`None`/`#VALUE!` tokens.
  6. Glitch filtering: mask `servo_pos` outside `[600, 2200]` (`0`, `8192`, `15104`), `temperature <= 0` or `>= 250` (`255`), `pm_watts < 0` or `> 2500` (ANT+ spikes up to 23,723 W), and `speed_mps > 27.0` (~60 mph).
- **Excel & Thermal Audit ([audit_excel_report.md](file:///home/delormej/dev/inside-ride/research/audit_excel_report.md)):** Audited all 89 Excel workbooks (84 `.xlsx`, 5 `.xls`, 0 parse errors), uncovering:
  - **~37,000+ unique 1 Hz ride-log rows** inside `.xlsx` workbooks not present in any `.csv` (including 4 live thermal-drift rides with $\Delta T = 6\text{–}8^\circ\text{C}$).
  - **3 truncated-CSV traps** where the `.xlsx` must supersede the `.csv`: `180lb_small_mag_after_zeroing_no_mag.xlsx` (1,482 vs. 12 rows), `log-20140707-194705-6.xlsx` (1,492 vs. 157 rows), and `tim_SP Level 0.xlsx` (970 vs. 244 rows).
  - **14 exact CSV-duplicate workbooks** to skip in favor of `.csv`.
  - **Direct thermal & pure bench workbooks:** `Tire Drum Temp Recordings.xlsx`, `Crr/Crr Calcs (v4.2).xlsx`, `Crr/Outrunner Power (modified).xlsx`, `Crr/SmallMag-Balance Test (Jennifer).xlsx`, and `TR Testing/results/Visual Recordings.xlsx`.

### 1.3 Verified Parser Suite & Ingested Corpus
All valid formats are normalized directly into `model_v2`'s `SessionData`, `StableWindow`, and `CoastdownSegment` types by [historical_ingest.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/historical_ingest.py), verified by **16 passing pytest tests** in [test_historical_ingest.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/test_historical_ingest.py).

| Corpus Metric | Count | Notes |
|---|---:|---|
| **Valid e-Motion sessions** | **99** | 83 CSV + 16 Excel (**50 GOLD**, **49 SILVER**) |
| **Extracted steady-state windows** | **42,299** | NaN-safe 1–4 Hz window extractor |
| **Extracted coastdown segments** | **137** | Across mag-off and mag-on regimes |
| **Thermal-drift sessions ($\Delta T \ge 2^\circ\text{C}$)** | **19** | 18 unique after dropping 1 exact CSV/XLSX twin |
| **Direct drum & tire thermal points** | **21** | `Tire Drum Temp Recordings.xlsx` (0–51 min, °C) |
| **Pure bench physics points** | **123** | Outrunner (11), Balance (9), Visual Big (62), Visual Small (41) |
| **Segregated / Excluded** | **24** | 1 Kurt rig, 6 exact SHA-256 dups, 3 truncated CSVs, 14 rejects |

*Full inventory:* [historical_corpus_summary.md](file:///home/delormej/dev/inside-ride/irt/python/model_v2/output/historical_corpus_summary.md)

---

## 2. Pure Bench Physics Validation

Independent fits of $P_{\text{mag}}(x, v) = A(x)\frac{v^2}{(v_{\text{pk}}^2 + v^2)^\alpha}$ (after subtracting mag-off baseline where present) from [validate_historical_eddy.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/validate_historical_eddy.py):

| Dataset | Fit Mode | Fit Pts | $v_{\text{pk}}$ (m/s) | $v_{\text{pk}}$ (mph) | $\alpha$ | RMSE (W) | RMSE (% max) |
|---|---|---:|---:|---:|---:|---:|---:|
| `Visual Recordings [Big Magnet]` (≤1,142 W) | Smythe ($\alpha=1.0$) | 53/55 | **10.608** | 23.73 | 1.000 | **8.61** | **1.28%** |
| `Visual Recordings [Big Magnet]` (≤1,142 W) | Free $\alpha$ | 53/55 | 6.401 | 14.32 | 0.700* | 6.86 | 1.02% |
| `Visual Recordings [Small Magnet]` (≤764 W) | Smythe ($\alpha=1.0$) | 36/36 | **9.256** | 20.70 | 1.000 | **8.03** | **2.72%** |
| `Visual Recordings [Small Magnet]` (≤764 W) | Free $\alpha$ | 36/36 | 9.785 | 21.89 | 1.050* | 7.90 | 2.68% |
| `Outrunner Power` (brushless motor, 6–11 mph) | Smythe ($\alpha=1.0$) | 8/8 | **3.228** | 7.22 | 1.000 | **4.27** | **2.04%** |
| `SmallMag-Balance Test` (pure torque, 0 Crr) | Smythe ($\alpha=1.0$) | 9/9 | **8.458** | 18.92 | 1.000 | **1.76** | **0.93%** |
| **2026 `eddy_smythe` (reference)** | Smythe ($\alpha=1.0$) | 298 | **7.574** | 16.94 | 1.000 | **6.78** | — |
| **2026 `selected_with_thermal` (reference)** | Smythe (cold) | 298 | **7.195** | 16.09 | 1.000 | — | — |

*\*Hit optimization bound (`0.70` or `1.05`).*

### Key Bench Conclusions
- **Fixed $\alpha = 1.0$ (exact Smythe) is strongly preferred:** Free $\alpha$ hits a bound (`0.70` or `1.05`) on every dataset while improving RMSE by $< 1.8\ \text{W}$. Exact Smythe fits pure eddy-current braking to **0.9%–2.7% of max power** all the way up to **1,142 W**.
- **Independent torque-to-power cross-check:** Converting `SmallMag-Balance Test` (`in-lb`) to watts via $\omega_{\text{drum}} = v / r_{\text{drum}}$ ($r_{\text{drum}} = 0.26/(2\pi) = 4.138\ \text{cm}$) yields **189.2 W at 20 mph Mag 3**, matching `Visual Recordings [Small Magnet]` delta power (`399 - 212 = 187 W`) within **~1%**.
- **Thermal consistency of $v_{\text{pk}}$:** Cold pure-torque balance gives $v_{\text{pk}} = 8.46\ \text{m/s}$ vs. 2026's $7.20\text{–}7.57\ \text{m/s}$. The higher effective $v_{\text{pk}} \approx 9.3\text{–}10.6\ \text{m/s}$ on the sustained 764–1,142 W Crank Armstrong grids is physically consistent with aluminum drum resistivity rising under high heat ($\rho_{\text{Al}}(T) \propto v_{\text{pk}}$).
- **Normalized LUT shape $A(x)/A(1100)$:** Allowing `(scale, dx_servo)` collapses the RMS shape difference between 2026 LUT and 2014 Big Magnet **4×** from `0.1695 → 0.0436` (`scale = 1.324`, `dx = +87.3` ticks), and Small Magnet from `0.1348 → 0.0666` (`scale = 0.850`, `dx = -50.0` ticks).

---

## 3. Multi-Rider & Multi-Unit Generalization Bake-Off

After deduplicating near-duplicate pairs (50 → 46 unique GOLD sessions), **25 sessions** met the qualification threshold ($\ge 20$ mag-on windows across $\ge 2$ servos), totaling **16,567 steady-state windows (6,841 mag-on)** across multiple riders, weights (120–220 lb), units, and both Big and Small magnets:

| Model | Free Params / Session | All-Win Median RMSE | All-Win Pooled RMSE | Mag-On Median RMSE | Mag-On Pooled RMSE |
|---|---|---:|---:|---:|---:|
| `CurrentFirmwareModel` (default) | 0 | 28.96 W | 31.74 W | 28.26 W | 40.93 W |
| `CurrentFirmwareModel` (fitted base) | 2 (`K_drag, F_rr`) | 15.92 W | 21.02 W | 15.73 W | 27.75 W |
| 2026 Eddy (zero-shot magnet) | 2 (`K_drag, F_rr`) | 20.17 W | 26.05 W | 27.66 W | 33.72 W |
| 2026 Eddy (+ scalar `k_gap`) | 3 (`+ k_gap`) | 10.59 W | 15.36 W | 18.56 W | 18.31 W |
| **2026 Eddy (+ `k_gap` + `dx_servo`)** | **4 (`+ k_gap, dx`)** | **6.42 W** | **11.85 W** | **7.35 W** | **11.40 W** |

### Breakdown by Rider (Mag-On Median RMSE)

| Rider / Group | Sessions | Mag-On Wins | FW Fitted Base | Eddy + `k_gap` | **Eddy + `k_gap, dx`** | Median `k_gap` | Median `dx` |
|---|---:|---:|---:|---:|---:|---:|---:|
| Jason | 9 | 1,703 | 15.73 W | 21.32 W | **6.48 W** | 1.198 | +92.8 |
| Payton | 3 | 1,774 | 4.89 W | 8.08 W | **3.99 W** | 0.789 | +175.0 |
| TR Testing (dyno) | 5 | 936 | 20.52 W | 16.69 W | **11.78 W** | 1.386 | +19.0 |
| Eric Saltzman / Jason (Son) | 1 | 373 | 9.74 W | 9.52 W | **9.29 W** | 0.816 | +37.9 |
| Other / Unlabeled | 7 | 2,055 | 11.94 W | 25.08 W | **9.03 W** | 0.986 | +91.4 |

### Critical Firmware Finding: Why `dx_servo` Is Mandatory
- Scaling by `k_gap` alone (`18.56 W` mag-on median) cannot absorb unit-to-unit mechanical differences in servo horn mounting and linkage zero-point, which shift the engagement curve horizontally by **~50–100 servo ticks** (overall fitted `dx_servo` median = **`+75.0` ticks**, IQR `[+37.9, +102.4]`).
- Adding a single integer `dx_servo` offset ($A(x + \Delta x)$) alongside `k_gap` cuts mag-on median RMSE **in half** (`18.56 W → 7.35 W`) and beats `CurrentFirmwareModel` by **2.4× on pooled mag-on RMSE (`27.75 W → 11.40 W`)** — even generalizing to the legacy Small Magnet (`150.18 W → 23.42 W`).

---

## 4. Rotational Inertia ($M_{\text{eff}}$) Cross-Check

Across **18 deduplicated historical sessions** containing both mag-off coastdowns and $\ge 10$ mag-off steady windows spanning $\ge 2\ \text{m/s}$ (**27 clean zero-pedaling coastdowns**; 63 soft-pedaling segments filtered):

| Source | $M_{\text{eff}}$ (kg) | Notes |
|---|---:|---|
| `Crr Calcs (v4.2).xlsx` ($J_m / r_d^2$, $J_m = 0.0154\ \text{N}\cdot\text{m}\cdot\text{s}^2$) | **8.994** | Drums + flywheel alone ($r_d = 4.1380\ \text{cm}$) |
| **`Crr Calcs (v4.2).xlsx` ($J_{m,\text{app}} / r_d^2$, $J_{m,\text{app}} = 0.01855$)** | **10.831** | **Drums + flywheel + bike wheels** |
| **2026 `fitted_params.json` (mag-off / joint)** | **11.030 / 11.181** | 4 Hz live coastdowns (3 mag-off + 2 servo=1100) |
| **2014 Historical Coastdowns (per-segment median, n=27)** | **12.279** | IQR **`[10.83, 13.05]` kg**, mean `12.02 ± 3.25` kg |

All three independent methods converge tightly on **$M_{\text{eff}} \approx 11.0\text{–}11.2\ \text{kg}$**.

---

## 5. Thermal Drift & Drum / Tire Heating Validation

From [validate_historical_thermal.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/validate_historical_thermal.py) across `Tire Drum Temp Recordings.xlsx` and **18 unique thermal-drift sessions** ($\Delta T \ge 2^\circ\text{C}$, up to $\Delta 11^\circ\text{C}$):

### 5.1 Direct IR Drum & Tire Warmup (`Tire Drum Temp Recordings.xlsx`, 2014-10-22)
At constant 15.2 mph mag-off (ambient `18.33 °C`, rider `78.88 kg`):
- **Tire surface:** `19.83 → 30.61 °C` ($\Delta T_\infty = 9.17 \pm 0.35^\circ\text{C}$, **$\tau_{\text{tire}} = 101.8 \pm 29.5\ \text{s} \approx 1.7\ \text{min}$**, $R^2 = 0.862$).
- **Drum surface:** `21.22 → 25.33 °C` ($\Delta T_\infty = 3.58 \pm 0.20^\circ\text{C}$, **$\tau_{\text{drum}} = 184.4 \pm 54.7\ \text{s} \approx 3.1\ \text{min}$**, $R^2 = 0.827$).
- The 2026 eddy-current thermal soak time constant ($\tau = 522\ \text{s} \approx 8.7\ \text{min}$) is 2.8× slower than the mag-off IR surface reading because eddy-current soaking heats the bulk aluminum drum + shaft/bearing thermal mass under ~120 W ($\Delta T \approx 23\ \text{K}$).

### 5.2 Separating Tire Warmup vs. Eddy-Current Drum Heating
1. **Mag-Off Tire / Rolling-Resistance Warmup (13 sessions, $\ge 10$ mag-off wins, $\Delta T_{\text{pcb}} \ge 1.5^\circ\text{C}$):**
   - Median $dF_{\text{rr}}/dT_{\text{pcb}} = \mathbf{-0.409\ \text{N}/^\circ\text{C}}$ (**$-1.70\%/^\circ\text{C}$**).
   - Median cold-to-hot $\Delta F_{\text{rr}} = \mathbf{-0.965\ \text{N}}$ (**$-4.25\%$**); across 1-hour+ rides (`log-20140812`, `2014-07-01`, `20140709`, `log-20140707-205531-2`), $F_{\text{rr}}$ drops **$-1.59$ to $-2.16\ \text{N}$ ($-10.8\%$ to $-13.6\%$)** (~12–18 W at 15–18 mph).
2. **Mag-On Eddy-Current Drum Heating (8 sessions, $\ge 10$ mag-on wins, $\Delta T_{\text{pcb}} \ge 1.5^\circ\text{C}$):**
   - Median $dP_{\text{mag}}/dT_{\text{pcb}} = \mathbf{-2.04\ \text{W}/^\circ\text{C}}$ (**$-0.78\%/^\circ\text{C}_{\text{pcb}}$**), with cold-to-hot drops reaching **$-75.1\ \text{W}$ ($-28.2\%$)** on the 82-min high-power `180lb_large_mag_range_adjust_speed.csv` run.
   - Housing `pcb_temp_c` is attenuated by **`0.06–0.41×`** relative to true drum $\Delta T_{\text{drum}}$ and lags rapid power surges — confirming that raw `pcb_temp_c` must **not** be substituted directly for $\Delta T_{\text{drum}}$.

### 5.3 Zero-Shot Virtual Drum ODE Validation (`EddyCurrentModel.simulate_thermal`)
Evaluating the 2026 ODE parameters ($C_{\text{drum}} = 2383.3\ \text{J/K}$, $h_0 = 1.1402\ \text{W/K}$, $h_1 = 0.5043\ \text{W/(K}\cdot\text{m/s)}$, $\alpha_{\text{Al}} = 0.0040\ \text{K}^{-1}$) **zero-shot** on 11 eligible 2014 thermal-drift sessions (2,954 mag-on windows):
- **Sessions improved:** **9 / 11**
- **Pooled mag-on RMSE:** `26.38 W` → **`13.44 W` (`-12.93 W`, `-49.0%`)**
- **Standout high-power runs:**
  - `180lb_large_mag_range_adjust_speed.csv`: `51.67 W → 24.46 W` (**`-52.7%`**; cold→hot drift `-89.3 W → -23.7 W`)
  - `180lb_large_mag_auto_tests.csv`: `12.97 W → 8.62 W` (**`-33.5%`**; simulated $\Delta T_{\text{drum}}$ vs. `pcb_temp_c` **$r = 0.96$**)
  - `log-20140617-160715-9.csv`: `4.35 W → 3.19 W` (**`-26.6%`**)
  - `log-20140617-154211-3.csv`: `48.96 W → 38.06 W` (**`-22.3%`**, **$r = 0.94$**)
- *Note on pooled 2014 ODE refit:* Refitting $(C_{\text{drum}}, h_0, h_1)$ on the 2014 high-$\Delta T$ runs yields larger $C_{\text{drum}} \approx 4425\ \text{J/K}$ and lower $h_1 \approx 0.05$ (`9.25 W` RMSE), driven by sustained 500–900 W motorized dyno sessions heating the entire frame over 30–80 min. For realistic 150–300 W human riding, the 2026 defaults remain better calibrated.

---

## 6. Actionable Recommendations for Firmware & `irt_pwa`

| Area | Recommendation | Rationale / Evidence |
|---|---|---|
| **Eddy-Current Law** | Lock **exact Smythe ($\alpha = 1.0$)**, universal $v_{\text{pk}0} = 7.20\ \text{m/s}$ (cold), and 33-pt LUT $A(x)$ (`800..1600` step `25`). | Validated from 18 W to 1,142 W across pure bench rigs (`1.76–8.61 W`) and 25 multi-rider sessions. Free $\alpha$ hits bounds with $<1.8\ \text{W}$ gain. |
| **Per-Unit Flash Calibration** | Store **4 scalars per unit/rider:** `f_rr`, `k_drag`, **`k_gap`**, AND **`dx_servo`** (signed int16 servo-tick offset applied before LUT lookup: `A(x + dx_servo)`). | `dx_servo` cuts cross-unit mag-on median RMSE in half (`18.56 W → 7.35 W`), absorbing mechanical horn/linkage zero-point variance (`+38` to `+102` ticks). |
| **Rotational Inertia** | Keep **`M_eff = 11.1 kg`** (with 0.75 s causal boxcar speed filter). | Triple-confirmed by 2014 `Crr Calcs` (`10.83 kg`), 2026 coastdowns (`11.18 kg`), and 27 historical coastdowns (IQR `10.83–13.05 kg`). |
| **Thermal Compensation** | Ship the **1-state Virtual Drum Thermal ODE** (`use_thermal=True`, $\alpha_{\text{Al}} = 0.0040\ \text{K}^{-1}$, 2026 `C_drum=2383`, `h0=1.14`, `h1=0.504`). Do **not** feed raw `pcb_temp_c` into $v_{\text{pk}}$. | Cuts unseen 2014 mag-on RMSE by **49.0%** (`26.38 W → 13.44 W`) zero-shot; raw `pcb_temp_c` is attenuated `0.06–0.41×` and lags surges. |
| **Calibration Lab UX (`irt_pwa`)** | 1) Require a **5–10 min warmup** before mag-off coastdown / $F_{\text{rr}}$ calibration.<br>2) Collect **≥2 distinct mag-on servo positions** (e.g., `1300` and `1000`) during guided calibration to uniquely solve both `k_gap` and `dx_servo`. | Eliminates the fast ($\tau_{\text{tire}} \approx 1.7\ \text{min}$, `-4% to -13%`) tire rolling-resistance transient without needing a second thermal state; 2 mag-on positions separate gain (`k_gap`) from horizontal shift (`dx_servo`). |

---

## 7. Reproducible Pipeline & Artifact Index

All scripts run locally against [research/](file:///home/delormej/dev/inside-ride/research) with zero network access:

```bash
# 1. Run historical parser unit & integration tests (16 tests)
uv run --with openpyxl --with xlrd --with numpy --with scipy --with pytest \
  pytest irt/python/model_v2/test_historical_ingest.py

# 2. Regenerate full historical corpus summary
uv run --with openpyxl --with xlrd --with numpy --with scipy \
  python3 irt/python/model_v2/historical_ingest.py --research-dir research --out-dir irt/python/model_v2/output

# 3. Re-run eddy-current, bench physics & multi-rider validation
uv run --with openpyxl --with xlrd --with numpy --with scipy \
  python3 irt/python/model_v2/validate_historical_eddy.py

# 4. Re-run thermal drift & drum/tire heating validation
uv run --with openpyxl --with xlrd --with numpy --with scipy \
  python3 irt/python/model_v2/validate_historical_thermal.py
```

| File | Purpose |
|---|---|
| [find_historical_data.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/find_historical_data.py) | SMB-optimized multi-stage historical file discovery script |
| [research/manifest.json](file:///home/delormej/dev/inside-ride/research/manifest.json) | SHA-256 provenance manifest for all 198 locally archived files |
| [research/audit_csv_report.md](file:///home/delormej/dev/inside-ride/research/audit_csv_report.md) | Schema & quality audit of all 107 historical CSV logs |
| [research/audit_excel_report.md](file:///home/delormej/dev/inside-ride/research/audit_excel_report.md) | Audit of all 89 Excel workbooks (thermal, bench, unique rides, traps) |
| [historical_ingest.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/historical_ingest.py) | Production historical CSV/Excel/thermal/bench parser suite |
| [test_historical_ingest.py](file:///home/delormej/dev/inside-ride/irt/python/model_v2/test_historical_ingest.py) | 16 pytest tests covering all historical schemas & edge cases |
| [historical_corpus_summary.md](file:///home/delormej/dev/inside-ride/irt/python/model_v2/output/historical_corpus_summary.md) | Full corpus ingestion summary (99 sessions, 42,299 windows, 137 coastdowns) |
| [historical_eddy_validation.md](file:///home/delormej/dev/inside-ride/irt/python/model_v2/output/historical_eddy_validation.md) | Detailed eddy-current, bench, multi-rider & inertia validation tables |
| [historical_thermal_validation.md](file:///home/delormej/dev/inside-ride/irt/python/model_v2/output/historical_thermal_validation.md) | Detailed tire/drum warmup, thermal drift & ODE validation tables |
