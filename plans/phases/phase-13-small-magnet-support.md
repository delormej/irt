# Phase 13 (Future) — Legacy Small Magnet (17×10 mm) Support in Single Firmware

**Status:** 💡 Idea / Research Complete — Pending 17×10 mm Bench Sweep before Locking LUT  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware Version:** Future release post-`v2.1.2` (coordinates cleanly with [Phase 8 — Page `0xF5`](phase-8-magnet-calibration-readback.md) and [Phase 11 — Negative `servo_offset`](phase-11-negative-servo-offset.md))  
**In Scope:**
- `irt/python/model_v2/` (17×10 mm speed-sweep ingestion, Smythe fit, 33-pt LUT generation)
- `irt/firmware/emotion/` & `irt/firmware/emotion_test/` (dual LUT + 1-byte `magnet_type` selector in `mag_calibration_factors_t`)
- `irt_pwa/` (`magnetServoModel.ts`, `ServoModelExplorerView.tsx`, Bench UI, `irtProtocol.ts`, `settingsBackup.ts`, `SettingsReferenceCard.tsx`, Vitest suite)
- `irt_pwa/cli/` **and** `irt_cli/` (both Python CLI packages & pytest suites)

**Strictly Out of Scope:**
- Maintaining separate firmware binaries (`-DSMALL_MAG` compile-time builds) — single firmware binary only
- Legacy `irt_client/`, `ANT_IRT_GUI/`, and `DEMO_NET/`
- One-time-programmable UICR feature bits (`FEATURE_BIG_MAG` in `irt_common.h:46`) — `magnet_type` must be field-configurable in `user_profile_t` flash

---

## 13.1 Problem Statement & Hardware Context

Current Inside Ride e-Motion resistance units use a **large cylindrical neodymium (NdFeB) magnet** (~30 mm diameter × 13–15 mm thick). Older legacy e-Motion units shipped with a **smaller cylindrical NdFeB magnet** (**17 mm diameter × 10 mm thick**) mounted on the same pivoting armature over the same machined aluminum flywheel.

Historical firmware attempted to handle this via compile-time flags (`irt/firmware/emotion/Makefile:112`: `#CFLAGS += -DSMALL_MAG`) or factory OTP UICR bits (`irt/firmware/emotion/libraries/irt_common.h:46`: `//#define FEATURE_BIG_MAG 2UL`). Neither works well for field upgrades or mixed-fleet support: separate builds fragment OTA releases, and UICR bits cannot be toggled over ANT+ without erasing flash.

This document captures:
1. **First-principles electromagnetic & eddy-current analysis** of 17×10 mm vs. 30×13–15 mm cylindrical magnets over the e-Motion flywheel rim.
2. **2D sweep geometry analysis** explaining why small-magnet power is **not** a simple linear multiplier of the large-magnet curve.
3. **Empirical validation** against Inside Ride's own 2014 Big vs. Small Magnet dyno corpus (`Visual Recordings.xlsx`, `180lb_small_mag_zeroing_mag_range.csv`, `SmallMag-Balance Test (Jennifer).xlsx`).
4. **A clean single-firmware implementation plan** adding full small-magnet support with **66 bytes of flash, 0 bytes of RAM, zero flash ABI breakage, and full compatibility with Phase 6 Mag-ON spin-down calibration**.

---

## 13.2 First-Principles Electromagnetic & Eddy-Current Physics Analysis

### Why Naive Scaling Misleads

Comparing a **17×10 mm** cylinder ($R = 8.5\text{ mm}, L = 10\text{ mm}$) to a **30×14 mm** cylinder ($R = 15\text{ mm}, L = 13\text{–}15\text{ mm}$) of the same NdFeB grade ($B_r \approx 1.32\text{ T}$):
- **Naive volume ratio:** $(17^2 \times 10) / (30^2 \times 14) = \mathbf{22.9\%}$ *(way too pessimistic)*.
- **Naive pole-face area ratio:** $(17 / 30)^2 = \mathbf{32.1\%}$ *(still misses three major real-world effects on this flywheel)*.

### Effect 1 — Axial Surface Field $B_z(\rho, z)$, Penetration Depth, and Air-Gap Sensitivity

Computing the exact magnetic surface-charge Biot-Savart integral for uniformly magnetized cylinders ($B_r = 1.32\text{ T}$) across air gaps $z = 1.5\text{–}5.0\text{ mm}$:

| Air Gap $z$ (mm) | Big $L$ (mm) | $B_0$ Big (T) | $B_0$ Small (T) | $(B_{0,s}/B_{0,b})^2$ | $\iint_{\text{pole}} B_z^2\, dA$ Ratio | $\iint_{\infty} B_z^2\, dA$ Ratio |
|---:|---:|---:|---:|---:|---:|---:|
| 1.5 | 13.0 | 0.395 | 0.417 | 1.114 | 0.297 | 0.297 |
| 2.0 | 13.0 | 0.380 | 0.388 | 1.039 | 0.277 | 0.279 |
| 3.0 | 13.0 | 0.352 | 0.333 | 0.892 | 0.241 | 0.247 |
| 4.0 | 13.0 | 0.325 | 0.283 | 0.759 | 0.211 | 0.221 |
| 5.0 | 13.0 | 0.298 | 0.240 | 0.645 | 0.187 | 0.200 |
| 1.5 | 14.0 | 0.410 | 0.417 | 1.031 | 0.279 | 0.280 |
| **2.0** | **14.0** | **0.395** | **0.388** | **0.962** | **0.260** | **0.262** |
| 3.0 | 14.0 | 0.366 | 0.333 | 0.828 | 0.226 | 0.232 |
| 4.0 | 14.0 | 0.337 | 0.283 | 0.705 | 0.198 | 0.207 |
| 5.0 | 14.0 | 0.309 | 0.240 | 0.600 | 0.174 | 0.186 |
| 1.5 | 15.0 | 0.424 | 0.417 | 0.964 | 0.265 | 0.266 |
| 2.0 | 15.0 | 0.409 | 0.388 | 0.900 | 0.246 | 0.249 |
| 3.0 | 15.0 | 0.378 | 0.333 | 0.775 | 0.213 | 0.219 |
| 4.0 | 15.0 | 0.348 | 0.283 | 0.662 | 0.186 | 0.195 |
| 5.0 | 15.0 | 0.319 | 0.240 | 0.563 | 0.164 | 0.175 |

**Key findings from the field integral:**
1. **Nearly identical surface $B_0$ at 2 mm gap:** Because the 17×10 mm magnet has a *slightly taller* aspect ratio ($L/D = 0.59$ vs. $0.43\text{–}0.50$), its center field right at the flywheel surface (`0.388 T` at $z = 2\text{ mm}$) is virtually identical to the 30×14 mm magnet (`0.395 T`).
2. **Higher air-gap sensitivity & shallower depth penetration:** Because the 17 mm field decays over characteristic length $\sim R = 8.5\text{ mm}$ instead of $15\text{ mm}$, every extra `+1 mm` of air gap costs **~20–25%** in $B^2$ (vs. ~14–16% for 30 mm).
   - **Depth-integrated $\iiint B_z^2\, dV$ in thick aluminum ($z_{\text{gap}} = 2\text{ mm}$):** drops from `22.3%` ($h_{\text{Al}} = 3\text{ mm}$) to `18.1%` ($h_{\text{Al}} = 20\text{ mm}$), or **`20.8%–23.1%`** when weighted by realistic spinning-drum skin depth $\delta \approx 4\text{–}12\text{ mm}$.
   - **Mechanical pocket-depth warning:** If a 10 mm thick magnet is ever mounted recessed 3–4 mm deeper inside a 14 mm Delrin arm pocket without shimming it flush, the extra air gap alone slashes $B^2$ by another **~45–55%**, pushing peak braking down to ~15–22% of the large magnet.

### Effect 2 — Finite-Width Flywheel Rim Squeezing Rescues the Small Magnet (Critical!)

On an infinite aluminum sheet, a radially symmetric pole has exact Ohmic eddy-current return-path efficiency $C_{\text{ret}} = P / (\sigma v^2 \iint B_z^2\, dA) = 0.500$. However, the machined e-Motion flywheel's thick outer aluminum rim (`0.62R` to `1.00R`) is only **~26–30 mm wide** (matching the 30 mm big magnet diameter).

Solving the exact 2D finite-volume steady-state eddy-current PDE ($\nabla \cdot \mathbf{J} = 0$, $\mathbf{J} = \sigma(-\nabla\phi + \mathbf{v} \times \mathbf{B}_z)$, zero-normal-current Neumann boundaries at the rim edges $y = \pm W_{\text{rim}}/2$, at $z = 2.5\text{ mm}$):

| Rim Width $W_{\text{rim}}$ | Big (30×14 mm) $C_{\text{ret}}$ | Small (17×10 mm) $C_{\text{ret}}$ | Low-Speed Ohmic $P_{\text{small}} / P_{\text{big}}$ |
|---:|---:|---:|---:|
| 160 mm *(infinite-sheet check)* | `0.499` | `0.500` | **24.8%** |
| 40 mm | `0.415` | `0.480` | **28.8%** |
| **30 mm** | **`0.307`** | **`0.447`** | **36.4%** |
| **26 mm** | **`0.249`** | **`0.417`** | **43.0%** |

**Physical insight:** The 30 mm magnet spans almost the entire rim width, severely pinching its own eddy-current return loops against the flywheel's outer edge and inner recess wall (**40–50% return-path penalty**). The 17 mm magnet sits comfortably inside the rim with generous surrounding aluminum for return currents—**boosting its relative power from ~25% up to ~36–43%**.

For reference (in case historical 2014 "Small Magnet" units used a 3/4" / 19.05 mm imperial disc instead of metric 17 mm), diameter sensitivity on a 30 mm rim at $z = 2.5\text{ mm}$:

| Small Magnet Size ($D \times L$) | $C_{\text{ret}}$ | Low-Speed Ohmic $P_{\text{small}} / P_{\text{big}}$ |
|---|---:|---:|
| **17.00 × 10.00 mm** | 0.447 | **36.4%** |
| 19.05 × 9.52 mm *(3/4" × 3/8")* | 0.436 | **43.4%** |
| 20.00 × 10.00 mm | 0.427 | **48.8%** |
| 22.00 × 10.00 mm | 0.410 | **56.6%** |
| 25.40 × 12.70 mm *(1" × 1/2")* | 0.365 | **81.0%** |

### Effect 3 — Higher Cold Inductive Rollover ($v_{\text{pk}0}$) & Cooler Drum

- **Smaller loop inductance $L$:** A narrower pole induces smaller eddy-current loops with lower self-inductance $L$ relative to loop resistance $R$, pushing the Smythe peak-force speed $v_{\text{pk}0}$ slightly higher. Empirically confirmed in [SmallMag-Balance Test (Jennifer).xlsx](file:///home/delormej/dev/inside-ride/research/Crr/SmallMag-Balance%20Test%20(Jennifer).xlsx) (**$v_{\text{pk}} = 8.46\text{ m/s}$** / 18.9 mph cold, exact Smythe $\alpha = 1.0$, RMSE **1.76 W** = 0.93% of max) vs. **$7.195\text{ m/s}$** (16.1 mph) cold for the 30 mm magnet in `magnet.h`.
- **Lower thermal fade:** Roughly half the magnetic power dumped into the aluminum flywheel means roughly half the steady-state $\Delta T_{\text{drum}}$, reducing hot-drum resistance fade during sustained intervals. The existing 1-state virtual drum ODE in `power.c` (`THERMAL_C_DRUM = 2383`, `H0 = 1.14`, `H1 = 0.504`) automatically accounts for this because it integrates actual `p_mag`.

**Net peak resistive power expectation:** **~36–48% of the large magnet's magnetic watts** (a **~52–64% loss** in peak magnetic braking), assuming same grade and nominal ~2 mm air gap.

---

## 13.3 2D Flywheel Sweep Geometry — Why Modeling Is NOT Linear in Servo Position

In the Eddy v2 model ([magnetServoModel.ts](file:///home/delormej/dev/inside-ride/irt_pwa/src/model/magnetServoModel.ts), [magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c)):

$$P_{\text{mag}}(x, v, T) = k_{\text{gap}} \cdot A(x) \cdot \frac{v^2}{v_{\text{pk}}(T)^2 + v^2}$$

- **Along speed ($v$): nearly linear.** Both magnets obey exact Smythe $\alpha = 1.0$, with a modest upward shift in $v_{\text{pk}0}$ (already stored in `mag_calibration_factors_t.v_pk0`).
- **Along servo position ($x$): fundamentally NOT a linear multiple of $A_{\text{big}}(x)$.**

Simulating the physical pivot geometry scaled directly from the hardware photos (`800-side.jpg`, `2000-front.jpg`) and `ServoModelExplorerView.tsx` (flywheel OD $\approx 153.8\text{ mm}$, $R_{\text{fw}} \approx 76.9\text{ mm}$; inner hollow recess ID $\approx 95.6\text{ mm}$, $R_{\text{recess}} \approx 47.8\text{ mm}$; thick outer rim width $\approx 29.1\text{ mm}$; pivot arm $L_{\text{arm}} \approx 37.5\text{ mm}$; sweep `8.5° / 100 ticks` from `180°` at `800` to `112°` at `1600`), integrating $B_z^2 \cdot (r / R_{\text{fw}})^2$ (weighted by local tangential velocity squared $v_{\text{local}}^2 = \omega^2 r^2$):

| Servo Pos | Magnet Center $r$ (mm) | Big (30 mm) $A/A_{\max}$ | Small (17 mm) $A/A_{\max}$ | Small/Big Ratio | Geometric Regime |
|---:|---:|---:|---:|---:|---|
| 700 | 62.8 | 0.974 | **0.848** | 0.220 | Small 100% on rim, moving inward (lower $r^2$) |
| 800 | 63.8 | 0.991 | **0.874** | 0.223 | Small already past peak; Big near full overlap |
| 850 | 64.7 | **1.000** | 0.901 | 0.228 | Big peaks; Small already drooping inward |
| 900 | 66.0 | **1.000** | 0.935 | 0.237 | Small fully on rim, lower $r^2$ than 1000 |
| 950 | 67.5 | 0.982 | 0.973 | 0.251 | Small approaching peak |
| **1000** | **69.3** | 0.940 | **1.000** | 0.269 | **Small peaks (100% overlap at max radius!)** |
| 1100 | 73.4 | 0.780 | 0.866 | 0.281 | Both crossing outer edge |
| 1200 | 78.2 | 0.533 | 0.443 | 0.210 | Both crossing outer edge (Small steeper) |
| 1300 | 83.4 | 0.256 | **0.064** | 0.063 | Small almost clear of rim |
| 1350 | 86.1 | 0.136 | **0.012** | 0.022 | **Big still grazes rim; Small completely clear!** |
| 1400 | 88.9 | 0.052 | 0.006 | 0.030 | Big tail still active; Small deadband |
| 1500 | 94.4 | 0.011 | 0.004 | — | Both clear of rim |

**Three non-linear geometric effects that a scalar `k_gap` cannot capture:**
1. **Later outer-edge onset:** The 17 mm magnet has a 6.5 mm smaller radius, so it must swing ~100+ ticks further inward before its edge grazes the rim.
2. **Compressed transition width:** It transitions from 0% → 100% overlap over a noticeably narrower servo band (`390 ticks` empirically vs. `513 ticks` in the 2026 Big LUT) and reaches ~97–100% saturation by `900–1000`.
3. **Early saturation & non-monotonic droop past ~875–900:** Once 100% of the 17 mm face is over the thick outer rim, sweeping further inward toward `800` and `700` adds zero new overlap area while moving to a **smaller radius $r$** ($P \propto r^2$) and approaching the hollowed inner recess—causing braking power to plateau and then **slightly decrease**.
   - **ERG failure mode under linear scaling:** `magnet_position_thermal()` assumes $A(x)$ is strictly decreasing all the way to `800`. The Big Magnet LUT expects `1000 → 800` to deliver **+30% more watts** (`461.9 → 599.7`), whereas the Small Magnet delivers **+6% then 0% (or negative)**—causing large high-load power overprediction and ERG ceiling misbehavior.

---

## 13.4 Empirical Validation from Historical 2014 Small vs. Big Magnet Corpus

### 13.4.1 Same-Day Crank Armstrong Dyno Matrix (`Visual Recordings.xlsx`, 2014-06-17, 220 lb)

Delta magnetic watts $\Delta P_{\text{mag}}(x, v) = P_{\text{total}} - P_{\text{base}}(2107)$ from [Visual Recordings.xlsx](file:///home/delormej/dev/inside-ride/research/TR%20Testing/results/Visual%20Recordings.xlsx) (Big Magnet / Small Magnet and ratio):

| Servo Pos | 15 mph B/S (ratio) | 20 mph B/S (ratio) | 25 mph B/S (ratio) | 30 mph B/S (ratio) | 35 mph B/S (ratio) |
|---:|---:|---:|---:|---:|---:|
| 700 | 294 / — | 414 / 187 *(0.45×)* | 516 / 227 *(0.44×)* | 612 / 292 *(0.48×)* | 673 / 279 *(0.41×)* |
| **800** | **291 / 137 *(0.47×)*** | **405 / 193 *(0.48×)*** | **505 / 231 *(0.46×)*** | 596 / — | 665 / — |
| 850 | — | — | — | — / 294 | — / **295** |
| **900** | 271 / 135 *(0.50×)* | 368 / 192 *(0.52×)* | 458 / **231** *(0.50×)* | 547 / — | 614 / — |
| 1000 | 211 / 125 *(0.59×)* | 296 / 181 *(0.61×)* | 363 / 218 *(0.60×)* | 441 / 277 *(0.63×)* | 519 / 279 *(0.54×)* |
| 1100 | 139 / 101 *(0.73×)* | 201 / 145 *(0.72×)* | 249 / 179 *(0.72×)* | 299 / — | 370 / — |
| 1200 | 80 / 70 *(0.88×)* | 106 / 100 *(0.94×)* | 133 / 123 *(0.92×)* | 165 / — | 205 / — |
| 1300 | 35 / 40 *(1.14×)* | 44 / 59 *(1.34×)* | 53 / 67 *(1.26×)* | 63 / — | 87 / — |
| 1400 | 17 / 15 *(0.88×)* | 17 / 24 *(1.41×)* | 18 / 30 *(1.67×)* | 23 / — | 37 / — |
| 1500 | 7 / 4 *(0.57×)* | 6 / 9 *(1.50×)* | 7 / 0 *(0.00×)* | 9 / — | 18 / — |

*(Note: ratios $> 1.0\times$ at `1300–1400` reflect a ~100-tick mechanical horn offset between the two test arms in addition to the width/saturation shape difference; both are separated cleanly in §13.4.3 below.)*

Independent Smythe ($\alpha = 1.0$) fits on this same-day dataset:
- **2014 Big Magnet:** $v_{\text{pk}} = 10.61\text{ m/s}$ *(23.7 mph, thermally elevated under 673 W mag load)*, $A(800) = 971.5\text{ W}$, RMSE = **8.38 W** (`1.28%` of max).
- **2014 Small Magnet:** $v_{\text{pk}} = 9.26\text{ m/s}$ *(20.7 mph, cooler under 295 W mag load)*, $A(800) = 394.3\text{ W}$, RMSE = **8.03 W** (`2.72%` of max).
- Peak asymptote ratio $A_{\text{small}}(800) / A_{\text{big}}(800) = \mathbf{0.406}$; low-speed Ohmic ratio $(A/v_{\text{pk}}^2)_{\text{small}} / (A/v_{\text{pk}}^2)_{\text{big}} = \mathbf{0.533}$.

### 13.4.2 Fine-Step Sweep Proof of Peak & Inner-Rim Droop (`2014-06-18`)

In [180lb_small_mag_zeroing_mag_range.csv](file:///home/delormej/dev/inside-ride/research/TR%20Testing/results/20140618/180lb_small_mag_zeroing_mag_range.csv) (5–25 tick resolution from `700` to `2100`):
- **Engagement threshold:** `sv = 1700` (35 mph: `456 W`, 25 mph: `262 W`) vs. `sv = 1600` (`456 W` / `265 W`) vs. `sv = 1550` (`462 W` / `266 W`) vs. `sv = 1450` (`484 W`) — zero engagement at `~1550–1600`.
- **Peak resistance & downward rollover:**
  - At **33.2–33.3 mph:** `sv = 925 → 754 W`, **`sv = 875 → 756 W` (PEAK)**, `sv = 825 → 751 W`, `sv = 800 → 746 W`, `sv = 750 → 742 W`, `sv = 700 → 738 W` (**`-18 W` droop** past `875`).
  - At **27.8 mph:** `sv = 1000 → 566 W`, **`sv = 900 → 579 W` (PEAK)**, `sv = 875 → 575 W`, `sv = 790 → 573 W`, `sv = 750 → 568 W`, `sv = 700 → 570 W` (**`-9 to -11 W` droop** past `900`).

### 13.4.3 Normalized Shape & 10%–90% Servo Transition Width Comparison

| Servo Pos | 2026 Big LUT $A/A_{800}$ | 2014 Big Mag $A/A_{800}$ | 2014 Small Mag $A/A_{800}$ |
|---:|---:|---:|---:|
| 800 | 1.000 | 1.000 | **1.000** |
| 900 | 0.907 | 0.917 | **0.996** *(saturated!)* |
| 1000 | 0.770 | 0.747 | **0.970** *(97% saturated!)* |
| 1100 | 0.594 | 0.516 | 0.761 |
| 1200 | 0.404 | 0.283 | 0.524 |
| 1300 | 0.235 | 0.115 | 0.296 |
| 1400 | 0.113 | 0.045 | 0.125 |
| 1500 | 0.039 | 0.019 | 0.021 |
| 1600 | 0.000 | 0.000 | 0.000 |
| **90% / 50% / 10% pos** | `905 / 1149 / 1418` | `910 / 1107 / 1322` | **`1033 / 1210 / 1424`** |
| **10%–90% sweep width** | **513 ticks** | **412 ticks** | **390 ticks** |

### 13.4.4 Candidate Firmware Model Bake-Off on 2014 Small Magnet Data

Fitting the current v2 firmware's `MAG_LUT_A10` (`v_pk0 = 7.195 m/s`) against `Visual Recordings [Small Magnet]` across the firmware operating range (`800..1500`, $n = 32$) and full measured range (`700..1500`, $n = 36$):

| Model Candidate | Fitted Parameters (`800..1500`) | RMSE `800..1500` | Max Err `800..1500` | RMSE `700..1500` | Max Err `700..1500` |
|---|---|---:|---:|---:|---:|
| **A)** Pure linear `k_gap` ONLY (current LUT, `v_pk0 = 7.195`) | `k_gap = 0.642` | **22.77 W** | **52.9 W** | 24.25 W | 57.8 W |
| **A2)** `k_gap` + `v_pk0` (no `servo_offset`) | `k_gap = 0.836, v_pk0 = 10.26` | 18.26 W | 44.4 W | 21.57 W | 52.4 W |
| **B)** `k_gap` + `servo_offset` (`v_pk0 = 7.195` fixed) | `k_gap = 0.589, dx = -56.7` | 17.72 W | 42.9 W | 17.98 W | 44.5 W |
| **C)** `k_gap` + `servo_offset` + `v_pk0` (current LUT) | `k_gap = 0.749, dx = -59.0, v_pk0 = 10.04` | 12.26 W | 30.6 W | 13.38 W | 34.3 W |
| **D)** Affine x-warp `A_big(1200 + c*(x-1200) + dx)` + `k_gap` + `v_pk0` | `k_gap = 0.715, dx = -72.0, c = 1.33, v_pk0 = 9.99` | 7.71 W | 18.7 W | 8.93 W | 21.6 W |
| **E) Dedicated Small Magnet LUT + `v_pk0` (Recommended)** | `MAG_LUT_SMALL_A10[33], v_pk0 = 9.23` | **6.78 W** | **18.1 W** | **8.03 W** | **24.3 W** |

*(Note: When comparing same-day thermally-matched `2014 Big LUT → 2014 Small Mag` over `800..1500`: `k_gap` alone still has **33.32 W RMSE**, while `k_gap + dx` drops to `8.84 W` and `k_gap + dx + x_scale (1.10) + v_pk` reaches `7.97 W`. Against the wider 2026 logistic `MAG_LUT_A10`, `k_gap + dx + v_pk0` stalls at `12.26 W` with systematic S-curve residuals at both ends.)*

**25 mph Per-Position Residuals (`Pred − Actual`, W) — S-Curve Mismatch Visible:**

| Servo Pos | Actual $\Delta P_{\text{mag}}$ (W) | A (`k` only) | B (`k + dx`) | C (`k + dx + v_pk`) | D (`x-warp`) | **E (`Small LUT`)** |
|---:|---:|---:|---:|---:|---:|---:|
| 800 | 231.0 | **+41.3** | +18.9 | +17.7 | +7.2 | **+2.8** |
| 900 | 231.0 | +16.0 | +10.0 | +9.3 | +7.2 | **+1.8** |
| 1000 | 218.0 | -8.2 | -4.9 | -5.2 | +7.4 | +8.8 |
| 1100 | 179.0 | **-17.2** | -4.7 | -4.6 | +6.3 | **-1.2** |
| 1200 | 123.0 | -13.1 | +4.8 | +5.2 | +5.8 | **-0.5** |
| 1300 | 67.0 | -3.1 | +14.5 | +15.0 | +3.6 | **+2.1** |
| 1400 | 30.0 | +0.8 | +14.0 | +14.5 | -1.5 | **-0.9** |
| 1500 | 0.0 | +10.7 | +19.0 | +19.4 | +6.2 | **+4.8** |

### 13.4.5 Why Abusing `k_gap` Alone Fails Current Guardrails Too

Even as a rough workaround on current `v2.1.x` firmware:
1. `irt_pwa/src/ant/settingsValidation.ts:65-71` currently caps manual `gap_offset` at **`[-200, +200]`** (`k_gap ∈ [0.80, 1.20]`) — far above the `~0.40–0.60` a small magnet needs against the big LUT.
2. On-device Mag-ON spin-down (`irt/firmware/emotion/libraries/calibration.h:26-27`) enforces **`CALIBRATION_KGAP_MIN = 0.50f`**, rejecting small-magnet units whose ratio to the big LUT falls below `0.50` (and failing band-consistency checks if `v_pk0` differs substantially).
3. Fitting `dx_servo` to compensate for arm zero-point differences requires **negative `servo_offset`** support ([Phase 11](phase-11-negative-servo-offset.md)).

---

## 13.5 Prerequisite Empirical Step (Before Locking `MAG_LUT_SMALL_A10`)

Before hardcoding the 33-entry small-magnet LUT into firmware, run **one ~10-minute Calibration Lab session** on an actual **17×10 mm** roller with a reference power meter (following the exact Phase 1/2 pipeline):

1. **Mag-OFF baseline (`servo = 2000`):** 20 s steady holds at 10, 15, 20, 25 mph + 2–3 coastdowns (confirming `F_rr`, `K_drag`, `M_eff`).
2. **Mag-ON speed & position sweep:** Lock servo at **`800, 850, 900, 950, 1000, 1100, 1200, 1300, 1400, 1500`** across **10, 15, 20, 25+ mph** (keeping intervals brief or running in interleaved order so the drum stays cool and thermal ODE cleanly isolates cold `v_pk0`).
3. **Fit in `irt/python/model_v2/`:**
   - Verify whether the actual 17×10 mm unit lands at ~38% or ~45% of the 30 mm LUT (resolving whether the 2014 "Small Magnet" was 17 mm or 3/4" / 19 mm).
   - Identify the exact peak servo position ($x_{\text{peak}}$, expected ~875–950) and magnitude of any inner-rim droop below $x_{\text{peak}}$.
   - Fit cold `v_pk0` (expected ~8.0–9.0 m/s) and generate the strictly monotonic 33-point `MAG_LUT_SMALL_A10[33]` (`800..1600`, step `25`, `×10` scale).

---

## 13.6 Single-Firmware Architecture & Wire Contract

### Flash ABI — Zero Break, Zero `PROFILE_VERSION` Bump

`mag_calibration_factors_t` (`irt/firmware/emotion/libraries/magnet.h:36-44`) is already a fixed 40-byte struct inside `user_profile_t` (`108` bytes) with **32 unused reserved bytes**:

```c
typedef enum
{
    MAG_TYPE_LARGE_30MM = 0u,   // Default (also 0xFF erased flash -> LARGE_30MM)
    MAG_TYPE_SMALL_17MM = 1u
} mag_type_e;

typedef struct mag_calibration_factors_s
{
    int16_t     gap_offset;     // Offset 0 (2B): signed 0.1% delta from 1.0 (0 or -1 => k_gap = 1.0f)
    uint16_t    version;        // Offset 2 (2B): 0xFFFF erased, 2 = Eddy v2
    float       v_pk0;          // Offset 4 (4B): cold peak-force speed (m/s), NaN/<=1 -> magnet-type default
    uint8_t     magnet_type;    // Offset 8 (1B): mag_type_e (0 or 0xFF => LARGE_30MM, 1 => SMALL_17MM)
    uint8_t     reserved[31];   // Offset 9..39 (31B): preserves 40-byte ABI in user_profile_t
} mag_calibration_factors_t;
```

- Existing rollers upgrading OTA have `reserved[0] == 0x00` (from `memset` in `magnet_get_default_factors()`) or `0xFF` (erased flash) — **both map safely to `MAG_TYPE_LARGE_30MM`** with zero migration needed.

### Dual LUT & Physics in `magnet.c`

- Add `static const uint16_t MAG_LUT_SMALL_A10[MAG_LUT_LEN]` (**66 bytes of flash, 0 bytes of RAM**).
- Add a tiny helper:
  ```c
  static const uint16_t* active_lut(void)
  {
      if (mp_mag_calibration_factors != NULL &&
          mp_mag_calibration_factors->magnet_type == (uint8_t)MAG_TYPE_SMALL_17MM)
      {
          return MAG_LUT_SMALL_A10;
      }
      return MAG_LUT_A10;
  }
  ```
- Both `eddy_a_of_x()` and `magnet_position_thermal()` index `active_lut()` instead of hardcoded `MAG_LUT_A10`:
  - Preserves the exact 5-step binary search and zero transcendental math calls on Cortex-M0.
  - Because `MAG_LUT_SMALL_A10` is strictly decreasing (monotonically clamped at/above any inner-rim droop), binary search remains exact and guaranteed non-div-by-zero (`span >= 1`).
- **Default `v_pk0` selection:** In `eddy_speed_factor()`, fall back to `MAG_SMALL_V_PK0_MPS` (TBD from §13.5, ~8.5 m/s) when `magnet_type == MAG_TYPE_SMALL_17MM` and `v_pk0` is unset (`NaN` / `<= 1.0f`), or update `v_pk0` to the active magnet's default whenever `magnet_type` is switched.
- **Orthogonal per-unit calibration (`k_gap` stays centered near `1.00`):**
  - Because `MAG_LUT_SMALL_A10` carries the small magnet's true nominal amplitude and shape, **`k_gap` stays near `1.00`** on both large- and small-magnet units.
  - **Phase 6 Mag-ON Spin-Down (`calibration.c`) works automatically** on small-magnet units: `accumulate_step()` calls `eddy_a_of_x(CALIBRATION_SERVO_MAG_ON)` and `eddy_speed_factor()`, which automatically use the active magnet's LUT and `v_pk0`, and fits `k_gap ∈ [0.50, 2.00]` cleanly—compensating for the 17 mm magnet's tighter air-gap sensitivity.

### ANT+ Wire Contract (Coordinated with Phase 8 Page `0xF5`)

- **Readback (Page `0xF5`, `ANT_IRT_PAGE_MAG_CAL`):** Use Byte 7 (currently `0xFF` reserved in [Phase 8 §8.2](phase-8-magnet-calibration-readback.md#L33-L45)) to report `magnet_type` (`0x00` = Large 30 mm, `0x01` = Small 17 mm, `0xFF` = legacy FW / unknown). Zero new ANT+ page IDs needed.
- **Write:** Add `IRT_MSG_SUBPAGE_MAGNET_TYPE = 34u` (`0x22`, next free ID after `IRT_MSG_SUBPAGE_POWER_METER_ID = 33u` in `irt_common.h:102`) handled by `on_set_parameter()` over `0xF0 / 0x67 / 0x22` (payload byte 3 = `magnet_type`), updating `ca_mag_factors.magnet_type`, setting `ca_mag_factors.v_pk0` to the selected magnet's cold default, setting `ca_mag_factors.version = MAG_CAL_VERSION`, calling `magnet_init()`, and persisting via `user_profile_store()`. *(Alternatively, if Phase 8 Option B bidirectional `0xF5` is adopted first, write `magnet_type` directly via `0xF5` RX.)*

### Decisions to Lock Before Coding

1. **Handling the inner-rim peak/droop (`800..900`):**
   - **Option A (Recommended):** Enforce a logical small-magnet max-resistance stop at $x_{\text{peak}}$ (e.g., `875` or `900`, confirmed by §13.5 sweep) in `magnet_position_thermal()` / `MAG_LUT_SMALL_A10` so ERG mode caps cleanly at true peak braking and reports `TARGET_SPEED_TOO_LOW` rather than wasting travel into the inner-rim droop zone.
   - **Option B:** Keep `800..1600` range with a gently monotonic synthetic tail (`span >= 1` per 25-tick step) between `900` and `800` so `resistance_pct_get()` stays `0..100%` over `1600..800`.
2. **Default Standard Resistance Levels (`servo_positions_t`) for Small Magnet:**
   - Decide whether switching `magnet_type` leaves user-configured standard levels untouched (safest) and let `irt_pwa` offer a one-click "Apply Small-Magnet Level Preset" (e.g., evenly spaced over `1400..900` instead of `1300..800`, where Levels 5 and 6 at `900` and `800` would otherwise feel identical).
3. **Mag-ON Spin-Down Calibration (`calibration.c`) target time & servo hold:**
   - Verify during §13.5 whether `CALIBRATION_SERVO_MAG_ON = 1100u` gives clean deceleration SNR on the small magnet (`1100` is ~76% of small-magnet peak, ~145 W @ 20 mph — very strong deceleration, ~2× base drag, so `1100` should work well!) and whether `CALIBRATION_TARGET_TIME_MAG_ON_MS` (`1830 ms` hint in Page `0x02`) should switch to the small-magnet expected spin-down time (~2,500–3,000 ms).
4. **Write transport:** `0xF0 / 0x67 / 0x22` (`IRT_MSG_SUBPAGE_MAGNET_TYPE`, matching `gap_offset` at `0x20`) vs. bidirectional Page `0xF5` RX.

---

## 13.7 Implementation & Verification Plan

### Firmware (`irt/firmware/emotion/` & `emotion_test/`)
1. **`libraries/magnet.h` & `magnet.c`:** Add `mag_type_e`, `magnet_type` field at offset 8 of `mag_calibration_factors_t` (preserving `sizeof == 40u` static assert), `MAG_SMALL_V_PK0_MPS`, `MAG_LUT_SMALL_A10[33]`, `active_lut()`, and `magnet_type_get()`. Update `magnet_encode_page_f5()` (from Phase 8) to encode `magnet_type` in Byte 7.
2. **`libraries/irt_common.h` & `main.c`:** Add `IRT_MSG_SUBPAGE_MAGNET_TYPE = 34u` and `on_set_parameter()` handler validating `<= MAG_TYPE_SMALL_17MM`, updating `magnet_type` + default `v_pk0` + `version = MAG_CAL_VERSION`, calling `magnet_init()`, and persisting.
3. **`libraries/calibration.c`:** Confirm Mag-ON spin-down automatically uses `active_lut()` and `eddy_speed_factor()`; optionally select magnet-appropriate `CALIBRATION_TARGET_TIME_MAG_ON_MS`.
4. **Host tests (`emotion_test/`):**
   - `libraries/test_magnet.c`: verify `0x00` and `0xFF` both select `MAG_LUT_A10`; verify `MAG_TYPE_SMALL_17MM` selects `MAG_LUT_SMALL_A10` and `MAG_SMALL_V_PK0_MPS`; verify forward/inverse round-trip across `800..1600`, `k_gap` scaling, thermal shift, and `0xF5` Byte 7 encoding.
   - `libraries/test_calibration.c`: add Mag-ON spin-down test with `magnet_type = MAG_TYPE_SMALL_17MM` verifying `k_gap ≈ 1.00` recovery on simulated small-magnet coastdowns.

### PWA (`irt_pwa/`)
1. **Model (`src/model/magnetServoModel.ts`):** Add `MagnetType = 'large' | 'small'`, `MAG_LUT_SMALL_A10`, `MAG_SMALL_V_PK0_MPS`, and thread `magnetType` through `ModelSettings`, `eddyAOfX()`, `thermalVPkMps()`, `magnetResistanceWatts()`, `solveServoForMagWatts()`, and `evaluateOperatingPoint()`.
2. **Protocol (`src/ant/irtProtocol.ts`):** Decode `magnetType` from Page `0xF5` Byte 7 in `decodeFecMagCal()` and add `encodeFecWriteMagnetType(type)` (`0xF0 / 0x67 / 0x22`).
3. **UI & Backup:**
   - **Bench tab (`src/App.tsx`):** Add Large (30 mm) / Small (17 mm) selector with automatic `0xF5` readback verification after write.
   - **Model Explorer (`src/components/ServoModelExplorerView.tsx`):** Add Magnet Size toggle (auto-loaded from connected roller's `0xF5`), visually resizing the magnet disc in `MagnetDrumSchematic` (`17 mm` vs `30 mm`) and updating power envelope, LUT curve, and ERG ceiling live!
   - **Settings Backup (`src/ant/settingsBackup.ts`) & Reference (`SettingsReferenceCard.tsx`):** Include `magnetType` in `fec.magCal` backup/restore and document it in Settings Reference.
4. **Vitest suite:** Update `magnetServoModel.test.ts`, `protocol.test.ts`, and backup tests.

### Python CLIs (`irt_pwa/cli/` & `irt_cli/`)
- Update `decode_irt_mag_cal()` and `mag-cal` CLI command in both packages to display and optionally set `--magnet-type large|small`, with golden-vector pytest coverage.

### Verification Sequence
1. Run §13.5 10-minute Calibration Lab sweep on a physical 17×10 mm roller and fit `MAG_LUT_SMALL_A10` + cold `v_pk0` in `irt/python/model_v2/`.
2. Firmware: `./docker-build.sh test` and `./docker-build.sh`; confirm flash delta (~66–200 B) and RAM delta (`0 B`).
3. PWA & CLIs: `npm test`, `npm run build`, and `pytest` in both CLI packages.
4. On-bike verification on a 17×10 mm roller:
   - Set `magnet_type = SMALL_17MM`, confirm `0xF5` readback survives power cycle.
   - Run Phase 6 Mag-OFF + Mag-ON spin-down calibration; verify `k_gap` converges cleanly near `1.00`.
   - Ride a 10–15 min verification ride against a reference power meter across low/mid/max resistance and ERG targets (confirming steady RMSE < 10 W and clean `TARGET_SPEED_TOO_LOW` ceiling behavior without inner-rim droop hunting).
