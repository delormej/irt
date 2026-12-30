# Phase 13D — Small-Magnet (17×10 mm) Dec 29 Validation, Stale `v_pk0` Bug & `v2.9.2` Refit

**Date:** 2026-12-29  
**Release:** `v2.9.2`  
**Logs (gitignored under `data/`):**
- `data/irt-ant-log-2026-12-29_10-11-24.jsonl` (100.4 min, 15:11–16:51 UTC, `584` steady 6 s windows)
- `data/irt-ant-log-2026-12-29_10-25-04.jsonl` (26.0 min, 15:25–15:51 UTC — concurrent duplicate of `10-11-24`, deduplicated)
- `data/irt-ant-log-2026-12-29_11-54-28.jsonl` + `data/irt-cal-erg_pm_paired_check-2026-12-29_11-58-47.csv` (5.0 min, `33` steady windows)
- `data/irt-ant-log-2026-12-29_11-58-05.jsonl` (64.3 min, 16:58–18:02 UTC, `100` steady windows)

**Prior Validation Corpus (included in cross-dataset refit):** `sw1` (Dec 22 Sweep 1), `sw2` (Dec 23 Sweep 2), `dec22_ride` (Dec 22 84-min ride) — see [Phase 13B Small-Magnet Sweep Analysis](phase-13b-small-mag-sweep-analysis.md) and [Pre-Sweep Ride Analysis](phase-13b-small-mag-ride-analysis.md).  
**Related Plans:** [phase-13-small-magnet-support.md](../phases/phase-13-small-magnet-support.md), [phase-20-erg-pm-convergence.md](../phases/phase-20-erg-pm-convergence.md)

---

## Executive Summary

1. **Stale Flash `v_pk0 = 8.458` Bug Caused Live `v2.9.1` Bias (`-11.31 W`):**
   - All four Dec 29 logs reported `fecMagCal: { version: 2, magnetType: 'small', vPk0Mps: 8.458 }` despite `v2.6.1+` compiling `MAG_SMALL_V_PK0_MPS = 9.377f`.
   - During the `t = 3349 s` Mag-ON spin-down (`8 → 4 m/s`), the stale speed factor at `6 m/s` was **`+15.3%` higher**, flashing `k_gap = 0.804` instead of `0.927` (`0.984` under `C1`) and creating **`-11.31 W` bias (`12.94 W` RMSE)** on the unpaired post-cal Zwift SIM ride.
   - Fixed in `v2.9.2`: `eddy_speed_factor()` always uses `spec->v_pk0`, `user_profile_init()` heals stale flash `v_pk0` on every boot while preserving `magnet_type` and `gap_offset`, `calibration_finalize_coast()` writes `v_pk0`, and PWA warns on `v_pk0` mismatch.
2. **Warm Mag-OFF Sweep (`11.1–34.5 mph`) Confirms Firmware `ca_drag = 0.015728`:**
   - Across `64` 10 s windows (`t = 2580–3320 s`), the free fit (`K_drag = 0.015524`, `F_rr = 13.583 N`) and fixed firmware `ca_drag = 0.015728` (`F_rr = 13.556 N`) both hit **`2.02 W` RMSE**. The cold Dec 22 4-point fit (`K_drag = 0.0251`) diverged to **`+14.7 W` at `34 mph` (`5.76 W` RMSE)**.
   - Tire warm-up dropped `F_rr` by **`-0.6 N` (`-4.5%`)** over ~60 min (`14.00 N → 13.33–13.41 N`), motivating raising `CALIBRATION_WARMUP_TICKS` from `35000u → 70000u` (`~10 min` @ `15 mph`, `CAL_WARMUP_TOTAL_TICKS_MAX` `2400u → 4800u`) and Calibration Lab `tire_warmup` from `300 → 600 s`.
3. **Virtual Drum Thermal ODE Confirmed:**
   - Across `dec22_ride`, `dec29_1011`, and `dec29_1158`, disabling thermal (`ΔT = 0`) raised mean Mag-ON RMSE from **`6.41 W → 10.31 W`** (`+7.1 to +9.3 W` bias). Re-fitting `(C_drum, h_scale)` gained only **`~0.2 W`** (`6.41 → 6.19 W`), so existing constants (`C_drum = 2383`, `h0 = 1.14`, `h1 = 0.504`) stay locked.
4. **Cross-Dataset `K_drag = 0.015728` Refit (`C1`, Shipped in `v2.9.2`):**
   - Refit across `1,272` steady holds/windows from 6 sessions (`sw1`, `sw2`, `dec22_ride`, `dec29_1011`, `dec29_1154`, `dec29_1158`) with `α = 1.0` Pure Smythe locks **`v_pk0 = 9.790 m/s` (`21.90 mph`)**, **`A(800) = 524.5 W`**, **`A(1100) = 252.6 W`**, and Mag-ON `1100` target **`1670 ms`**.
   - Cuts mean ALL RMSE **`4.82 → 4.23 W`**, mean Mag-ON RMSE **`5.12 → 4.46 W`**, and `dec22_ride` Mag-ON RMSE **`6.76 → 3.95 W` (`-42%`)**, centering Dec 29 spin-down recovery at **`k_gap = 0.984`** (vs `0.927` under `C0`).
   - Future candidate `C3` (`v^1.5` skin-effect, `α = 0.75`, `sqrtf`) reaches **`3.91 W` ALL / `3.96 W` Mag-ON** and flattens the `7–11 mph` climb residual from `-6.5 W` to `±0.5 W`.
5. **Spin-Down vs Crank-PM Offset Identified:**
   - The `4988 ms` Mag-OFF spin-down matches `F_rr = 12.687 N` via exact RK4 (`4980 ms` @ `M_eff = 11.2`), sitting **`-6.4%`** below the steady crank sweep (`13.556 N`) and **`-4.8% to -5.4%`** below later steady riding (`13.33–13.41 N`) — consistent with wheel-side coast vs crank-side PM (~2.5–3% drivetrain loss + wheelset `M_eff` variance).

---

## 1. Session Inventory, Deduplication & Instrumentation Checks

| Log / Artifact | UTC Window | Duration | Steady Windows | Status & Key Contents |
| :--- | :--- | ---: | ---: | :--- |
| `data/irt-ant-log-2026-12-29_10-11-24.jsonl` | 15:11–16:51 | `100.4 min` | `584` (6 s) | Primary session: PM-paired ERG (`240–660 s`, `1680–2190 s`), Mag-OFF cruise, PM unpaired at `2583 s`, warm Mag-OFF speed sweep `11.1–34.5 mph` (`2580–3320 s`), Mag-OFF (`4988 ms`, `F_rr = 12.687 N`) & Mag-ON (`1749 ms`, `k_gap = 0.804`) spin-downs (`3324–3354 s`), 28 min unpaired Zwift SIM (`3360–5030 s`), idle `SYSTEMOFF` reboot (`5444 s`). |
| `data/irt-ant-log-2026-12-29_10-25-04.jsonl` | 15:25–15:51 | `26.0 min` | — | **Deduplicated:** concurrent duplicate overlapping entirely inside `10-11-24`. |
| `data/irt-ant-log-2026-12-29_11-54-28.jsonl` + `data/irt-cal-erg_pm_paired_check-2026-12-29_11-58-47.csv` | ~16:54–16:59 | `5.0 min` | `33` | Unpaired ERG warmup `110 → 128 W` @ `15.4 mph`, aborted at `275 s`, PM re-paired at `295 s`. |
| `data/irt-ant-log-2026-12-29_11-58-05.jsonl` | 16:58–18:02 | `64.3 min` | `100` | Start coastdown (`235–262 s`), 60 min PM-paired Zwift SIM (`servo 800–2000`, `4–30 mph`). |

### Instrumentation & Mechanical Integrity
- **Quarq power-meter cross-check:** Page `0x12` exact crank torque agreed with Page `0x10` `instantPowerW` to **`+0.50 ± 1.18 W`**.
- **Servo backlash:** Zero measurable servo hysteresis/backlash (**`< 1 W`** difference between closing and opening approaches).

---

## 2. Root Cause of Live `v2.9.1` Bias (`stale v_pk0 = 8.458` Flash Bug)

### Symptom
All four Dec 29 logs reported:

```json
"fecMagCal": { "version": 2, "magnetType": "small", "vPk0Mps": 8.458 }
```

even though firmware `v2.6.1+` compiled **`MAG_SMALL_V_PK0_MPS = 9.377f`** (Phase 13C). The roller was still holding the provisional Phase 13A (`v2.4.0`) cold `v_pk0 = 8.458 m/s` value in flash.

### Root Cause Chain
1. **`user_profile.c`:** Only reset `ca_mag_factors` when `version != MAG_CAL_VERSION`; because `MAG_CAL_VERSION` stayed `2u` across `v2.4.0 → v2.6.1`, existing flash structs kept `v_pk0 = 8.458`.
2. **`magnet.c`:** `eddy_speed_factor()` allowed the flash `v_pk0` value to override the compiled `spec->v_pk0` constant.
3. **`calibration.c`:** Persisted `gap_offset` after a Mag-ON spin-down without syncing `v_pk0` to `spec->v_pk0`.

### Quantitative Impact on `t = 3349 s` Spin-Down
During the Mag-ON spin-down (`8 → 4 m/s`, midpoint `v = 6 m/s`), the Smythe speed factor $s(v, v_{\text{pk},0}) = \frac{v^2}{v_{\text{pk},0}^2 + v^2}$ evaluated with the stale flash value is:

- $s(6,\, 8.458) = 0.3348$
- $s(6,\, 9.377) = 0.2905$
- Ratio: **`+15.3%` higher** with stale `8.458`

Because `calibration.c` divides observed braking energy by the predicted speed factor, the inflated `s_fac` flashed **`k_gap = 0.804`** instead of **`0.927`** (under `C0` with `9.377`) or **`0.984`** (under `C1` with `9.790`). On the subsequent 28-minute unpaired Zwift SIM ride, that depressed `k_gap` caused **`-11.31 W` bias (`12.94 W` RMSE)**.

### Fix Shipped in `v2.9.2`
- **`magnet.c`:** `eddy_speed_factor()` always uses `spec->v_pk0` (never trusts stale flash `v_pk0`).
- **`user_profile.c`:** `user_profile_init()` heals stale flash `v_pk0` on every boot while preserving `magnet_type` and `gap_offset`.
- **`calibration.c`:** `calibration_finalize_coast()` explicitly writes `v_pk0` alongside `gap_offset`.
- **PWA:** Warns when reported `fecMagCal.vPk0Mps` mismatches the expected firmware constant for the active magnet type.

---

## 3. Warm Mag-OFF Speed Sweep (`11.1–34.5 mph`) & Tire Warm-Up

### Mag-OFF Base Drag Fit (`10-11-24`, `t = 2580–3320 s`, `n = 64` 10 s windows)

| Model Variant | `K_drag` (N·s²/m²) | `F_rr` (N) | RMSE (W) | High-Speed Note |
| :--- | ---: | ---: | ---: | :--- |
| Free fit (Dec 29 warm sweep) | `0.015524` | `13.583` | **`2.02`** | Matches firmware `ca_drag` to `1.3%` |
| Fixed firmware `ca_drag` | **`0.015728`** | `13.556` | **`2.02`** | Zero accuracy loss vs free fit |
| Fixed cold Dec 22 4-pt block | `0.025100` | — | `5.76` | **`+14.7 W`** error at `34 mph` |

This resolves the Phase 13B tension between the cold 4-point block (`K_drag ≈ 0.025–0.026`) and the firmware constant (`0.015728`): when the tire is warm across a broad `11.1–34.5 mph` sweep, **`K_drag = 0.015728` fits to `2.02 W` RMSE** with zero systematic high-speed droop or blow-up.

### Tire Warm-Up Curve (`10-11-24`)

| Elapsed Window | Estimated `F_rr` (N) | Delta vs `3–15 min` |
| :--- | ---: | ---: |
| `3–15 min` | `14.00` | — |
| `15–28 min` | `13.78` | `-0.22 N` (`-1.6%`) |
| `37–55 min` | `13.51` | `-0.49 N` (`-3.5%`) |
| `56–165 min` | `13.33–13.41` | **`-0.6 N` (`-4.5%`)** |

**Changes shipped in `v2.9.2`:**
- Firmware `CALIBRATION_WARMUP_TICKS`: **`35000u → 70000u`** (`~10 min` @ `15 mph`)
- Firmware `CAL_WARMUP_TOTAL_TICKS_MAX`: **`2400u → 4800u`**
- PWA Calibration Lab `tire_warmup` step: **`300 → 600 s`**

---

## 4. Virtual Drum Thermal ODE Validation

Ablation and parameter-refit check across `dec22_ride`, `dec29_1011`, and `dec29_1158`:

| Thermal Configuration | Mean Mag-ON RMSE (W) | Bias Note |
| :--- | ---: | :--- |
| Current firmware (`C_drum = 2383`, `h0 = 1.14`, `h1 = 0.504`) | **`6.41`** | Baseline |
| Thermal disabled (`ΔT = 0`) | `10.31` | **`+7.1 to +9.3 W`** bias |
| Re-fitted `(C_drum, h_scale)` | `6.19` | Only `~0.2 W` improvement |

The existing 1-state virtual drum thermal ODE constants are retained unchanged.

---

## 5. Cross-Dataset `K_drag = 0.015728` Refit (`C1`, Shipped in `v2.9.2`) vs Future `C3`

Refit executed across **`1,272` steady holds/windows** spanning **6 sessions**: `sw1`, `sw2`, `dec22_ride`, `dec29_1011`, `dec29_1154`, and `dec29_1158`.

| Candidate | Physics Form | `v_pk0` (m/s) | `A(800)` (W) | `A(1100)` (W) | Mag-ON Target (ms) | Mean ALL RMSE | Mean Mag-ON RMSE | `dec22_ride` Mag-ON | `dec29_1011` | `dec29_1158` | Dec 29 `k_gap` | Dec 22 `k_gap` |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **`C0`** (Phase 13C / `v2.6.1`) | Pure Smythe `α = 1.0` | `9.377` | `490.2` | `252.0` | `1630` | `4.82 W` | `5.12 W` | `6.76 W` | `6.24 W` | `6.21 W` | `0.927` | `0.952–0.981` |
| **`C1`** (**`v2.9.2`, shipped**) | Pure Smythe `α = 1.0` | **`9.790`** | **`524.5`** | **`252.6`** | **`1670`** | **`4.23 W`** | **`4.46 W`** | **`3.95 W`** (`-42%`) | **`5.75 W`** | **`5.14 W`** | **`0.984`** | **`1.011–1.041`** |
| **`C3`** (future exploration) | `v^1.5` skin-effect `α = 0.75` (`sqrtf`) | — | — | — | — | **`3.91 W`** | **`3.96 W`** | — | — | — | — | — |

- **`C1` vs `C0`:** Zero firmware math change (pure LUT + constant swap), drops `dec22_ride` Mag-ON RMSE by **`42%`** (`6.76 → 3.95 W`), improves every listed session, and centers Dec 29 spin-down recovery at **`k_gap = 0.984`**.
- **`C3` (deferred candidate):** Replacing `α = 1.0` with `α = 0.75` (`sqrtf`) lowers mean ALL RMSE to `3.91 W` (`3.96 W` Mag-ON) and flattens the `7–11 mph` climb residual from **`-6.5 W` to `±0.5 W`**. Deferred to keep `v2.9.2` strictly low-risk and avoid touching the Smythe math kernel until evaluated alongside Phase 20.

### Locked `v2.9.2` 33-Point `MAG_LUT_SMALL_A10` (`800..1600`, step `25`, `×10 W`)

```c
static const uint16_t MAG_LUT_SMALL_A10[33] = {
    5245, 5139, 5038, 4951, 4849, 4669, 4438, 4183,
    3895, 3570, 3215, 2857, 2526, 2224, 1936, 1664,
    1412, 1170,  938,  731,  564,  426,  302,  203,
     140,  105,   77,   57,   41,   31,   20,   10,
       0
};
```

- `MAG_SMALL_V_PK0_MPS = 9.790f` (`21.90 mph`)
- `MAG_SMALL_MAX_RES_POS = 800u` (index `0`: `524.5 W`)
- `MAG_SMALL_TARGET_TIME_MAG_ON_MS = 1670u` (index `12`, `servo = 1100`: `252.6 W`)

---

## 6. Spin-Down vs Crank-PM Audit

### Mag-OFF Spin-Down Discrepancy
The on-device `4988 ms` Mag-OFF spin-down matches **`F_rr = 12.687 N`** via exact RK4 (`4980 ms` @ `M_eff = 11.2 kg`). Compared against steady crank-PM riding on the same session:
- Warm steady Mag-OFF sweep (`13.556 N`): spin-down is **`-6.4%`** lower
- Subsequent warm steady riding (`13.33–13.41 N`): spin-down is **`-4.8% to -5.4%`** lower

### Post-Cal Unpaired Zwift SIM Replay (`10-11-24`, `t = 3360–5020 s`, `n = 136`)

| # | Scenario | Model & Calibration Parameters | RMSE (W) | Bias (W) |
| ---: | :--- | :--- | ---: | ---: |
| 1 | Live `v2.9.1` (stale flash bug) | `v_pk0 = 8.458`, `k_gap = 0.804`, `F_rr = 12.687 N` | `12.94` | `-11.31` |
| 2 | `C0` + fixed `v_pk0` + raw spin-down | `v_pk0 = 9.377`, `k_gap = 0.927`, `F_rr = 12.687 N` | `13.93` | `-12.21` |
| 3 | `C1` + raw spin-down | `v_pk0 = 9.790`, `k_gap = 0.985`, `F_rr = 12.687 N` | `10.17` | `-8.23` |
| 4 | `C1` + 3% drivetrain compensation | `v_pk0 = 9.790`, `k_gap = 1.015`, `F_rr = 13.08 N` | `6.98` | `-3.27` |
| 5 | `C1` + PM-assisted steady calibration | `v_pk0 = 9.790`, `k_gap = 1.000`, `F_rr = 13.556 N` | **`6.49`** | **`-1.43`** |

### Interpretation & Phase 20 Synergy
Even with `C1` eliminating the stale-`v_pk0` bug and improving the curve fit, a raw **wheel-side** spin-down (`F_rr = 12.687 N`, `k_gap = 0.985`) still measures power **at the roller drum** rather than **at the crank**. The remaining residual (`-8.23 W` bias) decomposes into:
- **~2.5–3% drivetrain loss** between crank-side PM and rear tire/drum contact (applying 3% compensation alone cuts bias from `-8.23 W → -3.27 W` and RMSE from `10.17 W → 6.98 W`)
- **Wheelset `M_eff` variance** relative to the fixed `11.2 kg` hardware constant (accounts for the remaining gap between `12.687 N` and `13.556 N` in free coastdown)

This directly reinforces the **Phase 20** direction: PM-assisted steady-state calibration (row 5: **`6.49 W` RMSE / `-1.43 W` bias**) eliminates both the drivetrain offset and wheelset inertia ambiguity without changing roller hardware.
