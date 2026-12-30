# Dec 30 Ride Analysis — `v2.9.2` Validation, `2s` vs `3s` ERG, Crash Forensics & Out-of-the-Saddle Power Loss

**Date:** 2026-12-30  
**Firmware Tested:** `v2.9.2` (roller `#14927`, small 17×10 mm magnet, Quarq PM `#40894`); crashes addressed in `v2.9.3` (current release `v2.9.6`)  
**Logs (gitignored under `data/`):**
- `data/CRASH-irt-ant-log-2026-12-30_09-16-45.jsonl` (`6.0 min`, `1,882` packets — Crash #1 at `t = 211.5 s`)
- `data/irt-ant-log-2026-12-30_09-27-59.jsonl` (`104.0 min`, `44,704` packets — spin-downs, `18.2 min` unpaired `3s/3s` ERG, silent re-pair & `2s/2s` switch at `31.0 min`, Crash #2 at `47.2 min`, `47.1 min` post-reboot `2s/2s` PM-paired ERG, two long out-of-the-saddle blocks)
- **Cross-day comparison baselines:** `data/irt-ant-log-2026-12-29_10-11-24.jsonl`, `data/irt-ant-log-2026-12-29_11-58-05.jsonl`, `data/irt-ant-log-2026-12-22_08-26-07.jsonl`

**Related Plans & Research:**
- [Phase 13D Small-Magnet Dec 29 Validation & Refit](phase-13d-small-mag-dec29-validation-and-refit.md)
- [Phase 19 — Cycling Dynamics, Raw Capture Stream & Standing Loss Gating](../phases/phase-19-cycling-dynamics-and-standing-loss.md) ([Research](cycling-dynamics-and-gear-detection.md))
- [Phase 20 — ERG ↔ Power-Meter Model Convergence](../phases/phase-20-erg-pm-convergence.md) ([Research](erg-pm-model-convergence.md))

---

## Executive Summary

1. **No Model / LUT / Constant Changes Needed (`v2.9.2` Validated Out-of-the-Box):**
   - After fresh spin-downs (`Mag-OFF 4740 ms → F_rr = 13.493 N`; `Mag-ON 1746 ms → k_gap = 0.976`), raw `v2.9.2` (`C1` 33-pt LUT, `v_pk0 = 9.790 m/s`, `K_drag = 0.015728`, thermal ODE) achieved **`+1.01 W` bias / `5.02 W` RMSE** across `114` steady 5 s seated windows (`137–250 W` over 90 min), and **`-3.42 W` bias / `6.33 W` RMSE (`94.7%` within `±10 W`)** during the `18.2 min` live unpaired ERG segment.
   - Disabling the virtual drum thermal ODE (`ΔT = 0`) degraded seated 1 s bias/RMSE from **`+0.64 W / 8.25 W` → `-4.18 W / 10.19 W`**.
   - Tire `F_rr` warm-up/cool-down hysteresis was directly observed across the 7.4-min Crash #2 stop (`14.04 → 13.47 N` pre-stop, rebounding to `13.92 N` on restart, then re-warming to `13.0–13.3 N`).
2. **Both Hard Crashes Independently Confirmed (`v2.9.3` Fix Validated):**
   - **Crash #1 (`09-16-45`, `t = 211.54 s`):** Instant trainer radio silence while Quarq continued smoothly; main log’s initial `0xF4` (`uptimeS = 163 s`) back-calculates reboot at **`+303.8 s` (`5.06 min`)** after death — matching the **300 s hardware WDT → `SYSTEMOFF`**.
   - **Crash #2 (`09-27-59`, `t = 2830.29 s`):** Instant radio silence mid-ERG (`145 W`, `sv = 1313` frozen), `445.8 s` (`7.43 min`) gap, then reboot at `t = 3276.1 s` with **`bootCount` reset `3 → 1`** (`.NoInit` wiped by `SYSTEMOFF`), `resetReasons = ["OFF"]`, `lastErrorCode = 0`, `uptimeS = 0`.
3. **Silent PM Re-Pair Trap Identified (Fixed in PWA):**
   - At `t = 1858.1 s` (`30.97 min`), writing Page `0xF3` to change `adjustSeconds`/`averageSeconds` from `3 → 2` sent `powerMeterId = 40894` (still cached in the PWA form / flash after the earlier RAM-only unpair), immediately re-opening ANT+ Ch 1 (`pmConn: False → True` `1.25 s` later at `t = 1859.3 s`).
4. **`3s / 3s` Beats `2s / 2s` for ERG Averaging & Adjusting:**
   - Across `4,143 s` of strict constant-gear seated ERG plateaus (`Dec 22`, `Dec 29`, `Dec 30`), switching from `3s/3s` to `2s/2s` gave **zero accuracy gain** (`≥220 W` 3 s RMSE `6.83 → 7.28 W`, 5 s RMSE `5.74 → 6.51 W`; hunting-band RMS `5.5 → 6.4–8.9 W`) while raising servo moves **`+46%`** (`14.5 → 21.1 /min`), churn **`+32%`** (`192 → 253 µs/min`), and `≥220 W` servo SD **`+52%`** (`15.1 → 22.9 µs`).
   - Open-loop `v2.9.2` (`3s/3s`, `≥220 W`) hit **`4.15 W` 5 s RMSE** and `9.0 moves/min` — strongly validating [Phase 20](../phases/phase-20-erg-pm-convergence.md)’s slow-`θ` + fast-model architecture.
5. **Out-of-the-Saddle Standing Adds `+24 W` (`+9.6%`) Physical Loss & Poisons PM-Paired ERG:**
   - On a tight matched `(speed, servo)` slice (`15.5–18.5 mph`, `sv 980–1065`), seated residual was **`-0.60 ± 6.2 W`** (`n = 81 s`) while standing (`58–69 rpm`, `36–45 Nm`) jumped to **`+24.00 ± 11.7 W`** (`n = 84 s`, corroborated on Dec 29 `10-11-24` at `+8.5 to +15.4 W` at `168–185 W`), with zero optical tick loss, zero macroscopic tire slip, and full Quarq `0x10`/`0x12` agreement.
   - Because PM-paired firmware absorbed `+25 W` into `m_pm_offset_watts`, sitting back down caused **`-13 to -34 W` ERG undershoot for 16–25 s** (and would corrupt persisted Phase 20 RLS `θ` if ungated).
   - Existing 4-Hz `speedMps` high-pass jitter (`rms(d2v)`) jumped **4.9×** when standing (`0.079 → 0.384 m/s`, `92.0%` recall / `1.81%` FPR at `> 0.20 m/s`), and the on-board **MMA8652FC Y-axis accelerometer (Phase 19B)** directly measures floating-frame fore-aft surge energy to separate standing loss from seated low-cadence grinding, gate RLS `θ`, and potentially model `P_surge(a_y,rms)`.
6. **Phase 19A Gear Estimator Tuning Opportunity Identified (Fixed in PWA):**
   - `shift_event` markers showed false chainring overlap flips (`34×11 ↔ 50×16`, `34×12 ↔ 50×18`) and same-gear cadence-wobble shift triggers because `frontSwitchLogPenalty` (`0.025`) and `frontJumpLogThreshold` (`0.18`) were too permissive for 2-cog rear shifts and `baselineCadenceRpm` wasn't cleared across dropouts.

---

## 1. Complete Session Timeline & Crash Forensics

### 1.1 Crash #1 (`CRASH-irt-ant-log-2026-12-30_09-16-45.jsonl`)
- Started `14:16:45.838 UTC` on `v2.9.2` (`powerMeterId = 40894`, `3s/3s`, `v_pk0 = 9.79` auto-healed, stale Dec 29 `rr = 12.687`, `k_gap = 0.804`, `bootCount = 1`).
- Last trainer packet arrived at `t = 211.539 s` (`ERG 158 W`, `sv = 2000`, `pmConn = True`, `speed = 6.58 m/s`, `feState = 4`). Trainer then went 100% radio silent for the remaining `148.0 s` while Quarq kept transmitting `90–108 W` at `89–91 rpm`.
- Main log `09-27-59` started `461.7 s` after Crash #1 death and reported `0xF4: bootCount = 3, resetReasons = ["OFF"], uptimeS = 163 s` at `t = +5.1 s`, placing the reboot at **`+303.8 s` (`5.06 min`)** after Crash #1 death — matching the exact **300 s `NRF_WDT` → `SYSTEMOFF`** hang fixed in `v2.9.3`.

### 1.2 Main Ride Segmentation (`irt-ant-log-2026-12-30_09-27-59.jsonl`, `103.98 min`)

| Elapsed | Mode & Targets | `pmConn` (`0xF1`) | `adj / avg` | Notes |
| :--- | :--- | :---: | :---: | :--- |
| `0.0–2.7 min` (`0–159 s`) | `STD 0` warm-up | `True` | `3s / 3s` | Pre-cal (`rr = 12.687`, `k_gap = 0.804`). |
| `2.7–12.8 min` (`159–768 s`) | `STD 0` + Spin-downs | **`False`** | `3s / 3s` | Unpaired at `159.1 s`. **Mag-OFF** (`t = 527 s`, `4740 ms` → `F_rr = 13.493 N`); **Mag-ON** (`t = 687 s`, `1746 ms` → `k_gap = 0.976`, `gapOffset = -24`). |
| **`12.8–31.0 min` (`768–1858 s`)** | **ERG `153 / 238 / 236 / 250 W`** | **`False`** | **`3s / 3s`** | **18.2 min clean unpaired `v2.9.2` ERG** (roller and PM fully independent). |
| **`30.97 min` (`1858.1 s`)** | **Page `0xF3` write** | **`False → True`** | **`2s / 2s`** | Writing `2s/2s` sent cached `powerMeterId = 40894`, re-opening ANT+ Ch 1 (`pmConn: True` at `1859.3 s`). |
| `31.0–47.2 min` (`1859–2830 s`) | ERG `250 W`, `145 W` | `True` | `2s / 2s` | PM-paired ERG + **Standing Block A** (`31.2–32.4 min`). Brief 2.3 s PM dropout at `2366.8 s`. |
| **`47.2–54.6 min` (`2830–3276 s`)** | **Crash #2 (`445.8 s` gap)** | — | — | Instant radio death at `t = 2830.29 s` (`ERG 145 W`, `sv = 1313` frozen, Quarq steady `~145 W`). Reboots at `t = 3276.1 s` with **`bootCount` reset `3 → 1`** (`.NoInit` wiped by WDT `SYSTEMOFF`), `resetReasons = ["OFF"]`, `lastErrorCode = 0`, `uptimeS = 0`. |
| `54.6–101.7 min` (`3276–6103 s`) | ERG `238→248 / 151 / 179 / 137 W` | `True` | `2s / 2s` | Flash preserved `2s/2s` + `PM = 40894` (`0xF3` readback at `3277.1 s`; `med_dt = 2.00 s`). Includes **Standing Block B** (`66.4–68.1 min`). |

---

## 2. `v2.9.2` Model Validation, Spin-Downs & Tire Warm-Up Hysteresis

### 2.1 Instrumentation & Replay Fidelity
- **Quarq cross-check (`0x10` vs `0x12` crank torque, `n = 3,707 s`):** bias **`-0.57 W`**.
- **Python replay vs live trainer (`780–1855 s` unpaired, `n = 642 s` steady):** bias **`+0.15 W`**, confirming exact model replay parity.
- **Spin-down RK4 cross-check:**
  - Mag-OFF `4740 ms` → firmware flashed `F_rr = 13.493 N` (exact RK4 `10 → 4 m/s` @ `M_eff = 11.2 kg`: `4699 ms`).
  - Mag-ON `1746 ms` → firmware flashed `k_gap = 0.976` (`gapOffset = -24`; RK4 @ `k_gap = 0.976`: `1790 ms`; target `1670 ms` @ `k_gap = 1.000` with `F_rr = 15.02`).

### 2.2 Segment-by-Segment Steady Seated Accuracy (`|dv/dt| < 0.15 m/s²`, `cad ≥ 78 rpm`)

| Segment | `n` (s) | `v` (mph) | Servo | `ΔT_phys` (°C) | Target | PM (W) | `Mod_phys` (W) | **`PM − Mod_phys`** |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Unpaired ERG `153 W` (`3s/3s`) | `290` | `21.90` | `1446` | `0.5` | `153` | `158.6` | `153.4` | `+5.21 W` |
| Unpaired ERG `238 W` (`3s/3s`) | `149` | `21.63` | `1147` | `4.9` | `238` | `242.0` | `237.7` | `+4.27 W` |
| Unpaired ERG `236 W` (`3s/3s`) | `124` | `22.85` | `1176` | `9.2` | `236` | `238.4` | `235.7` | `+2.73 W` |
| Unpaired ERG `250 W` (`3s/3s`) | `39` | `22.44` | `1139` | `11.1` | `250` | `253.0` | `250.1` | `+2.95 W` |
| PM-Paired ERG `250 W` (`2s/2s`) | `538` | `18.68` | `1036` | `18.6` | `250` | `250.3` | `247.7` | `+2.62 W` |
| PM-Paired ERG `145 W` (`2s/2s`) | `53` | `20.24` | `1360` | `18.6` | `145` | `142.1` | `145.8` | `-3.78 W` |
| Post-Boot ERG `238 W` (`2s/2s`) | `90` | `21.77` | `1157` | `8.7` | `238` | `237.8` | `232.8` | `+5.03 W` |
| Post-Boot ERG `248 W` (`2s/2s`) | `725` | `21.01` | `1108` | `15.6` | `248` | `247.4` | `245.2` | `+2.29 W` |
| Post-Boot ERG `151 W` (`2s/2s`) | `168` | `19.32` | `1284` | `14.5` | `151` | `149.9` | `154.0` | `-4.04 W` |
| Post-Boot ERG `179 W` (`2s/2s`) | `331` | `18.46` | `1177` | `11.8` | `179` | `178.4` | `183.0` | `-4.64 W` |
| Post-Boot ERG `137 W` (`2s/2s`) | `161` | `19.19` | `1373` | `9.3` | `137` | `134.7` | `137.2` | `-2.51 W` |

- **5 s steady seated windows (`137–250 W`):**
  - **Live unpaired (`780–1855 s`, `n = 57`):** Live trainer vs Quarq = **`-3.42 W` bias, `6.33 W` RMSE, `94.7%` within `±10 W`**.
  - **Full post-cal ride (`780–6095 s`, `n = 114`):** Raw `v2.9.2` = **`+1.01 W` bias, `5.02 W` RMSE** (Phase 20 `[dF = +0.224 N, κ = -1.21%]` reduces RMSE marginally to `4.84 W`).
- **Thermal ODE ablation (`n = 2,810 s` seated):** Thermal ON = **`+0.64 W` bias / `8.25 W` (1 s RMSE)** vs Thermal OFF (`ΔT = 0`) = **`-4.18 W` bias / `10.19 W`**.

### 2.3 Tire `F_rr` Warm-Up & Crash #2 Cool-Down Hysteresis

Holding `k_gap = 0.976` fixed, implied `F_rr` across 8-minute buckets tracks physical tire temperature cleanly across both warm-up cycles:

| Window | `n` (s) | `v` (mph) | `ΔT_phys` (°C) | `PM − Mod_phys` | Implied `F_rr` (N) | Interpretation |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| `12–20 min` | `265` | `21.94` | `0.5` | `+5.35 W` | `14.035` | Early post-spin-down tire still warming |
| `20–28 min` | `279` | `22.04` | `5.9` | `+3.87 W` | `13.887` | Warming down |
| `28–36 min` | `248` | `19.33` | `14.1` | `+1.55 W` | `13.660` | Warming down |
| `36–44 min` | `295` | `19.51` | `19.9` | `+1.13 W` | `13.621` | Near steady state |
| `44–52 min` | `117` | `19.94` | `19.8` | `-0.27 W` | `13.465` | Pre-crash warm equilibrium |
| **`52–60 min`** | `193` | `21.80` | `8.8` | **`+4.16 W`** | **`13.916`** | **Rebound after 7.4-min Crash #2 stop (tires cooled!)** |
| `60–68 min` | `221` | `21.64` | `12.2` | `+2.57 W` | `13.751` | Re-warming |
| `68–76 min` | `283` | `21.61` | `16.2` | `-0.11 W` | `13.474` | Back to warm equilibrium |
| `76–84 min` | `280` | `20.29` | `17.2` | `-1.19 W` | `13.351` | Continued gradual warm-down |
| `84–108 min` | `629` | `18.65` | `11.1` | `-3.81 W` | `13.026` | Fully hot tire + lower drum speed |

**Conclusion on model constants:** Do **not** alter `MAG_LUT_SMALL_A10`, `v_pk0 = 9.790`, `K_drag = 0.015728`, or the thermal ODE constants. The seated steady physics are well-centered (`+1.01 W` / `5.02 W` RMSE over 90 min); slow `±0.5 N` tire-temperature drift belongs to Phase 20’s online `θ` learner rather than fixed ROM constants.

---

## 3. `2s / 2s` vs `3s / 3s` ERG Averaging & Adjusting Validation

Strict constant-gear, constant-cadence (`cad ≥ 78 rpm`, `|dv/dt| < 0.15`, speed within `±0.8 m/s` of plateau median) weighted averages across **`4,143 s`** from Dec 22, Dec 29, and Dec 30:

| Regime | Blocks (`n`) | Bias | 1 s SD | **3 s RMSE** | **5 s RMSE** | 3 s `±5W` / `±10W` | Servo SD | **Moves/min** | **Churn (µs/min)** |
| :--- | :---: | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: |
| **Unpaired `3s/3s`** (Dec 30, all) | 3 (`486 s`) | `+4.43 W` | `7.98 W` | `6.97 W` | `5.81 W` | `57.8%` / `86.8%` | `35.9 µs` | `11.9` | `196` |
| **Unpaired `3s/3s`** (Dec 30, `≥220 W`) | 2 (`257 s`) | `+3.01 W` | `7.71 W` | **`5.36 W`** | **`4.15 W`** | `66.6%` / **`95.1%`** | **`9.6 µs`** | **`9.0`** | **`47`** |
| **PM-Paired `3s/3s`** (Dec 22+29, all) | 12 (`1,948 s`) | `+0.35 W` | `9.44 W` | **`6.50 W`** | **`5.66 W`** | `58.8%` / **`87.9%`** | `23.4 µs` | **`14.5`** | **`192`** |
| **PM-Paired `3s/3s`** (Dec 22+29, `≥220 W`) | 8 (`1,531 s`) | `+0.20 W` | `9.69 W` | **`6.83 W`** | **`5.74 W`** | `54.4%` / `86.7%` | **`15.1 µs`** | **`15.2`** | **`174`** |
| **PM-Paired `2s/2s`** (Dec 30, all) | 12 (`1,709 s`) | `-0.80 W` | `9.44 W` | `6.86 W` | `5.87 W` | `59.9%` / `87.6%` | `25.4 µs` | `21.1` (`+46%`) | `253` (`+32%`) |
| **PM-Paired `2s/2s`** (Dec 30, `≥220 W`) | 6 (`1,043 s`) | `-0.54 W` | `9.62 W` | `7.28 W` | `6.51 W` | `59.7%` / `86.2%` | `22.9 µs` (`+52%`) | `20.5` (`+35%`) | `189` |

### Why `2s / 2s` Underperforms `3s / 3s`
1. **Ramp-reset starvation (`resistance.c` + `nrf_pwm.c`):** Any move `> 12 µs` sets `m_servo_ramping = true`; `nrf_pwm.c` holds `pwm_is_moving()` active for at least `PWM_DURATION_US = 500 ms` plus ramp duration (`-200 µs/s` harder at `smooth_steps = 4`) before `resistance_poll()` resets the PM buffer (`ant_bp_avg_power_reset()`). Inside a `2.0 s` adjust timer, only `~1.0–1.5 s` (`1–2` crank revs; barely `1` rev at `60 rpm` standing) remain before the next adjust tick — starving `MIN_PM_AVG_SPAN_S = 1.0 s` or amplifying single-stroke noise.
2. **Closed-loop hunting:** Welch PSD hunting-band (`4–20 s` period) RMS rose from `4.6–5.5 W` (`3s/3s`) to `6.4–8.9 W` (`2s/2s`), with servo hunting RMS rising `1.6–5.3 µs → 6.8–9.5 µs`.
3. **Zero step-response gain:** Target changes invoke immediate model feed-forward (`resistance_erg_set()` → `resistance_adjust(false)`) independent of `adjustSeconds`; today’s `153 → 238 W` `3s/3s` step settled within `±10 W` in `2 s`, matching `2s/2s` (`1–3 s`).
4. **Recommendation:** Keep **`adjustSeconds = 3, averageSeconds = 3`** until Phase 20 decouples fast flywheel/model control from slow PM `θ` updates.

---

## 4. Out-of-the-Saddle (Standing) Analysis — `+24 W` (`+9.6%`) Physical Loss

### 4.1 Matched `(Speed, Servo)` Seated vs. Standing Control

Two sustained standing blocks occurred during PM-paired ERG:
- **Block A (`31.2–32.4 min`, `t = 1872–1942 s`, `70 s`):** `64–69 rpm`, `35–39 Nm`, `50×16`, `250 W` target.
- **Block B (`66.4–68.1 min`, `t = 3985–4082 s`, `97 s`):** `58–62 rpm`, `38–45 Nm`, `50×14`, `248 W` target.

Tight matched slice (`sv ∈ [980, 1065]`, `v ∈ [15.5, 18.5] mph`, `|dv/dt| < 0.20 m/s²`):

| Posture | `n` (s) | Speed | Servo | Cadence | Torque | L/R % | Quarq PM | `v2.9.2` Model | **`PM − Model`** |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Seated (`≥78 rpm`)** | `81` | `17.53 mph` | `1000` | `88.8 rpm` | `26.9 Nm` | `47.2%` | `248.9 W` | `249.5 W` | **`-0.60 ± 6.2 W`** |
| **Standing (`<75 rpm`)** | `84` | `16.63 mph` | `1022` | `62.1 rpm` | `39.0 Nm` | `51.5%` | `250.2 W` | `226.2 W` | **`+24.00 ± 11.7 W` (`+9.6%`)** |

- **Cross-day check (Dec 29 `10-11-24` Zwift SIM):** `10–15 mph` seated (`83.6 rpm`, `21.5 Nm`, `n = 340 s`) = `+1.45 W` vs standing (`61.7 rpm`, `28.7 Nm`, `n = 172 s`) = **`+9.97 W`** (`+8.5 W` delta at `185 W`); `15–18 mph` jumped `-3.43 W → +11.98 W` (`+15.4 W` delta at `168 W`). By contrast, Dec 29 `11-58-05` low-cadence *seated* climbing (`67.2 rpm`, `24.5 Nm`) stayed flat at **`+0.83 W`** vs `+1.91 W` seated.
- **Measurement artifacts ruled out:**
  - **Optical ticks / speed calculation:** `d(flywheelRevs)/dt / speedMps` = `17.385` (Stand A) and `17.357` (Stand B) vs `17.380–17.393` seated (nominal `17.3913 ticks/m`).
  - **Macroscopic tire slip:** Apparent gear ratio remained locked at `3.12` (`50×16 = 3.125`) and `3.60` (`50×14 = 3.571`) throughout standing (tire slip would *lower* apparent gear ratio).
  - **Quarq PM:** Page `0x10` (`+23.7 W`) and Page `0x12` crank torque (`+26.0 W`) agree; L/R shifts cleanly `47.3% → 51.5%`.

### 4.2 Post-Standing ERG Undershoot (`m_pm_offset_watts` / Phase 20 RLS Poisoning)

During standing, the PM-paired loop absorbed the `+24 to +26 W` standing loss into `m_pm_offset_watts` and opened the servo (`1057–1074`). The instant the rider sat down, `PM − Model` snapped back to `~0 W`, causing sustained ERG undershoot while `m_pm_offset_watts` decayed:
- **After Block A (`t = 1944–1960 s`):** `-13 to -17 W` undershoot (`~234 W` vs `250 W`) for **`~16 s`**.
- **After Block B (`t = 4090–4115 s`):** **`-14 to -34 W` undershoot** (`222–234 W` vs `248 W`) for **`~25 s`**.

### 4.3 Physical Mechanism & Value of Accelerometer (`Phase 19B`) + 4-Hz Speed Ripple

1. **Physical dissipation upstream of the flywheel:** High-torque standing strokes (`36–45 Nm` at `~2 Hz`) surge the ~85 kg bike+rider+floating-frame fore-aft against the elastomer bungees and rail carriage rollers (elastomeric damping + carriage friction), scrub both tires laterally across the crowned drums, and shift CG forward onto the single front drum (higher contact hysteresis) — all real mechanical watts measured at the crank that never enter the rear flywheel.
2. **Existing 4-Hz `speedMps` ripple already flags standing:** Across `687` 5 s windows (`25` standing, `662` seated), high-pass 4-Hz speed jitter (`rms(d2v)`) jumped **4.9×**: `0.079 m/s` seated (`p95 = 0.138`) → **`0.384 m/s`** standing (`min = 0.182`). A single threshold (`rms(d2v) > 0.20 m/s`, zero cadence/accel) gives **`92.0%` recall (`23/25`) and `1.81%` FPR (`12/662`)**.
3. **Why the MMA8652FC accelerometer (`Phase 19B`) adds high power-modeling & ERG value:**
   - **Separates standing surge from seated low-cadence grinding:** Floating-frame Y-axis acceleration (`a_y,rms`) directly observes fore-aft sled surge (the loss channel present in `+24 W` standing but absent in `+0.8 W` seated low-cadence climbing).
   - **Gates `m_pm_offset_watts` / Phase 20 RLS `θ`:** Freezing `θ` updates during standing/high-surge prevents 20–25 s post-standing ERG undershoot and keeps persisted per-PM `θ` clean.
   - **Standing power model (`P_surge(a_y,rms)`):** Even a binary standing term cut all-windows 5 s RMSE from `6.49 W → 5.07 W` (`-22%`). Capturing `a_y,rms` via `19B` alongside PM data will let us test continuous `P_surge(a_y,rms)` modeling for unpaired standing accuracy as well.

---

## 5. Phase 19A Gear Estimator Audit

Inspection of the 12 `shift_event` markers recorded in `09-27-59` surfaced two estimator bugs (fixed in the follow-up PWA patch):
1. **Chainring-overlap flips (`34×11 ↔ 50×16` and `34×12 ↔ 50×18`):** `frontSwitchLogPenalty` (`0.025`) and `frontJumpLogThreshold` (`0.18`) allowed normal 2-cog rear shifts (`Δlog = 0.22–0.25`) to turn off front-ring continuity and snap onto overlapping ratios (`1.1–2.0%` apart) on the opposite ring, including cross-chained `34×11`.
2. **Same-gear / post-dropout false `shift_event` markers:** `pendingShift` could confirm a shift without checking that `candidateCombo.label !== currentCombo.label`, and `baselineCadenceRpm` / `baselineSpeedMps` were not cleared on dropouts, coasting, or time gaps.
