# Phase 13 (Future) — Legacy Small Magnet (17×10 mm) Support in Single Firmware

**Status:** ✅ **Complete — 13A (`v2.4.0`), 13B (`2026-12-23` Stitched 102-Hold Fit), and 13C (`v2.6.1` Released & Smoke-Tested)**  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Shipped Firmware Versions:** `v2.4.0` *(13A provisional release)* → **`v2.6.1`** *(13C final sweep-fitted constants: `x_peak = 800u`, `900` clamp removed, 33-pt LUT `4902..0`, `v_pk0 = 9.377f`, `1630u ms`; [Sweep Analysis](../research/phase-13b-small-mag-sweep-analysis.md))*  
**In Scope:**
- `cli/src/irt_cli/model/` (provisional 2014-corpus LUT fit in 13A; final 17×10 mm bench-sweep refit in 13B)
- `firmware/emotion/` & `firmware/emotion_test/` (`mag_spec_t` dual LUT + 1-byte `magnet_type` in `mag_calibration_factors_t` + `ble_irt_admin_codec`/`ble_irt_admin` subpage `0x21` allowlist)
- `pwa/` (`magnetServoModel.ts`, `ServoModelExplorerView.tsx`, Bench UI in `App.tsx`, `irtProtocol.ts`, `useAntDevice.ts`, `useBleFtmsDevice.ts`, `useTrainerDevice.ts`, `settingsBackup.ts`, `SettingsReferenceCard.tsx`, Vitest suite)
- `cli/` (`irt_cli` `mag-cal` command, `irt_cli.model`, pytest suite)

**Already Shipped Dependencies (No Longer Blocking):**
- Phase 8 — Page `0xF5` magnet calibration readback (`v2.1.4`)
- Phase 9 / 11 — Negative `servo_offset` & `699 µs` PWM clamp (`v2.1.5`)
- Phase 10A — BLE FTMS (`0x1826`) & `resistance_pct_set()` `0..1` threshold clamping fix (`v2.2.0`)
- Phase 10B — PWA dual-transport mode (`useTrainerDevice` facade over ANT+ WebUSB & BLE FTMS)
- Phase 10C — BLE FTMS Mag-OFF spin-down calibration (`v2.3.0`)
- Phase 10D — BLE IRT Admin Service (`e8990001/0002/0003`, `v2.3.0`) tunneling 8 B `0xF0–0xF5` pages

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
4. **A clean single-firmware implementation plan** adding full small-magnet support with **~58–60 bytes of flash (Option A `x_peak..1600` LUT), 0 bytes of RAM, zero flash ABI breakage, and full compatibility with Phase 6 Mag-ON spin-down calibration**.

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

In the Eddy v2 model ([magnetServoModel.ts](file:///home/delormej/dev/inside-ride/irt/pwa/src/model/magnetServoModel.ts), [magnet.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/magnet.c)):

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
1. `pwa/src/ant/settingsValidation.ts:76-86` currently caps manual `gap_offset` at **`[-500, +1000]`** (`k_gap ∈ [0.50, 2.00]`, matching firmware `CALIBRATION_KGAP_MIN`/`MAX`) — still rejecting small-magnet units whose ratio to the big LUT falls below `0.50`.
2. On-device Mag-ON spin-down (`irt/firmware/emotion/libraries/calibration.h:26-27`) enforces **`CALIBRATION_KGAP_MIN = 0.50f`**, rejecting small-magnet units whose ratio to the big LUT falls below `0.50` (and failing band-consistency checks if `v_pk0` differs substantially).
3. Fitting `dx_servo` to compensate for arm zero-point differences requires **negative `servo_offset`** support ([Phase 11](phase-11-negative-servo-offset.md)).

---

## 13.5 Sub-Phase Breakdown (Breaking the Chicken-and-Egg Dependency)

Waiting on a real 17×10 mm roller sweep before shipping small-magnet support creates a chicken-and-egg problem: you cannot cleanly ride, sweep, or run Mag-ON spin-down on a small-magnet unit while the firmware still assumes the 30 mm LUT (`~23 W` RMSE, `k_gap` guardrails rejecting `< 0.50`, and no `magnet_type` selector).

Phase 13 is therefore split into **three sequential sub-phases**:

1. **Phase 13A — Provisional Small-Magnet Support (Ship First, Zero Hardware Wait):**
   - Generate a **provisional** strictly decreasing `MAG_LUT_SMALL_A10` (`x_peak..1600`, step `25`, provisional `x_peak = 900u` from §13.4.2–§13.4.3), provisional cold `MAG_SMALL_V_PK0_MPS` (from §13.4.1 / §13.4.4 2014 small-magnet fits, ~`8.5–9.2 m/s` — `~6.8 W` RMSE vs. `22.8 W` on the 30 mm LUT), and provisional `target_time_mag_on_ms = 2750u` using the 2014 corpus already in the repo (`cli/src/irt_cli/model/`).
   - Ship the **full** `mag_spec_t` firmware architecture, `magnet_type` flash field, Page `0xF5` Byte 7 readback, `0xF0 / 0x67 / 0x21` write command (ANT+ and BLE IRT Admin Service allowlist), Option A peak stop, PWA dual-transport UI/preset/Model Explorer/backup, CLI `mag-cal --magnet-type`, and all CuTest/Vitest/pytest suites. *(Note: the `resistance_pct_set()` `0..1` threshold fix already shipped in `v2.2.0`.)*
   - Exit gate: Clean release build + tests pass; small-magnet roller can be toggled to `SMALL_17MM`, ridden safely, and calibrated with Mag-ON spin-down centered near `k_gap ≈ 1.0`.
2. **Phase 13B — On-Roller 17×10 mm Calibration Sweep & Final LUT Refit:**
   - Flash **Phase 13A** onto a physical **17×10 mm** roller, switch `magnet_type = SMALL_17MM`, and run one **~10-minute Calibration Lab session** with a reference power meter:
     - **Mag-OFF baseline (`servo = 2000`):** 20 s steady holds at 10, 15, 20, 25 mph + 2–3 coastdowns (confirming `F_rr`, `K_drag`, `M_eff`).
     - **Mag-ON speed & position sweep:** Lock servo at **`800, 850, 900, 950, 1000, 1100, 1200, 1300, 1400, 1500`** across **10, 15, 20, 25+ mph** (interleaved/brief holds so drum stays cool and thermal ODE isolates cold `v_pk0`).
   - Fit in `cli/src/irt_cli/model/`:
     - Confirm whether the physical 17×10 mm unit lands at ~38% or ~45% of the 30 mm LUT (resolving whether the 2014 "Small Magnet" was 17 mm or 3/4" / 19 mm).
     - Lock final `x_peak` (expected `~875u–950u`), cold `MAG_SMALL_V_PK0_MPS` (expected `~8.0–9.0 m/s`), and strictly decreasing `MAG_LUT_SMALL_A10` (`x_peak..1600`, step `25`, `×10` scale).
     - Confirm `CALIBRATION_SERVO_MAG_ON = 1100u` deceleration SNR and measure actual Mag-ON spin-down duration to replace provisional `2750u`.
3. **Phase 13C — Finalize Constants, Parity & Verification Ride (Data-Only Patch):**
   - Swap the provisional constants/table in `magnet.c`, `pwa/src/model/magnetServoModel.ts`, and `cli/src/irt_cli/model/` with the locked Phase 13B fit — **zero flash ABI, protocol, or UI changes**.
   - Re-run all test suites + clean release build, OTA flash, run Phase 6 Mag-OFF + Mag-ON spin-down (confirm `k_gap ≈ 1.00`), and ride a **10–15 min PM-paired verification ride** (`RMSE < 10 W`, clean `TARGET_SPEED_TOO_LOW` ceiling without inner-rim droop hunting).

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

### Dual LUT, `mag_spec_t` & Physics in `magnet.c`

Store only the strictly decreasing region from `x_peak` to `1600` (step `25`, `×10` scale). For example, if §13.5 places `x_peak` at `900`, `MAG_LUT_SMALL_A10` holds 29 entries (**`58 B` flash, `0 B` RAM**); at `875`, 30 entries (**`60 B` flash**).

Wrap each magnet's geometry, cold speed parameter, and Mag-ON spin-down hint in a descriptor struct (`mag_spec_t`) and export `magnet_max_resistance_pos()` and `magnet_target_time_mag_on_ms()` in `magnet.h`:

```c
typedef struct
{
    const uint16_t* lut;
    uint8_t         len;
    uint16_t        max_res_pos;          // 800u for 30mm; 900u provisional (13A), refined in 13B
    float           v_pk0;                // 7.195f for 30mm; provisional 2014 fit (13A), refined in 13B
    uint16_t        target_time_mag_on_ms;// 1830u for 30mm; 2750u provisional (13A), measured in 13B
} mag_spec_t;

static const mag_spec_t* active_spec(void)
{
    if (mp_mag_calibration_factors != NULL &&
        mp_mag_calibration_factors->magnet_type == (uint8_t)MAG_TYPE_SMALL_17MM)
    {
        return &MAG_SPEC_SMALL;
    }
    return &MAG_SPEC_LARGE;
}

uint16_t magnet_max_resistance_pos(void)
{
    return active_spec()->max_res_pos;
}

uint16_t magnet_target_time_mag_on_ms(void)
{
    return active_spec()->target_time_mag_on_ms;
}
```

- Four functions in `magnet.c` switch from hardcoded `MAG_LUT_A10` / `MAG_LUT_LEN` / `MAGNET_POSITION_MAX_RESISTANCE` to `active_spec()` (preserving the exact 5-step binary search, `span >= 1`, and zero transcendental math calls on Cortex-M0):
  - **`eddy_a_of_x()`:** Clamp `position <= spec->max_res_pos` to `spec->lut[0] * 0.1f`, and index with `offset = position - spec->max_res_pos`. (User positions in `800..spec->max_res_pos` saturate flat at `spec->lut[0]`.)
  - **`eddy_speed_factor()`:** Fall back to `spec->v_pk0` when `mp_mag_calibration_factors->v_pk0` is unset (`NaN` / `<= 1.0f`).
  - **`magnet_position_thermal()`:** Binary-search `0 .. spec->len - 1u`, add `spec->max_res_pos` when converting index to user servo ticks, and clamp/return `spec->max_res_pos` with `TARGET_SPEED_TOO_LOW` whenever `denom <= 0.0f` or `a_target10 > spec->lut[0]`.
  - **`magnet_position_adjust()`:** Clamp `current_x` to `spec->max_res_pos` and flag `TARGET_SPEED_TOO_LOW` when `clamped_x <= spec->max_res_pos && err > 0.0f`, so closed-loop PM ERG stops cleanly at peak braking instead of hunting into the inner-rim droop zone.
- **`servo_offset` compatibility:** Because `max_res_pos` is a **user** position (before adding `servo_offset`), mechanical horn calibration tracks `max_res_pos + servo_offset` automatically, clamped to `PWM_PULSE_MIN` (`699 µs`) in `resistance_position_set()`.
- **Orthogonal per-unit calibration (`k_gap` stays centered near `1.00`):**
  - Because `MAG_LUT_SMALL_A10` carries the small magnet's true nominal amplitude and shape, **`k_gap` stays near `1.00`** on both large- and small-magnet units.
  - **Phase 6 Mag-ON Spin-Down (`calibration.c`) works automatically** on small-magnet units: `accumulate_step()` calls `eddy_a_of_x(CALIBRATION_SERVO_MAG_ON)` and `eddy_speed_factor()`, which automatically use the active magnet's LUT and `v_pk0`, and fits `k_gap ∈ [0.50, 2.00]` cleanly—compensating for the 17 mm magnet's tighter air-gap sensitivity.

### ANT+ & BLE IRT Admin Wire Contract (Locked — Extends Shipped Page `0xF5`)

- **Readback (Page `0xF5`, `ANT_IRT_PAGE_MAG_CAL`):** Use Byte 7 (currently `0xFF` reserved in `magnet_encode_page_f5()`) to report `magnet_type` (`0x00` = Large 30 mm, `0x01` = Small 17 mm, `0xFF` = legacy FW / unknown). Zero new ANT+ page IDs needed. `0xF5` is already in `ble_irt_admin_page46_is_allowed()` (`services/ble_irt_admin_codec.c:17`), so readback works automatically over both ANT+ and the Phase 10D BLE IRT Admin Service.
- **Write:** Add `IRT_MSG_SUBPAGE_MAGNET_TYPE = 33u` (`0x21`, next free ID immediately after `IRT_MSG_SUBPAGE_GAP_OFFSET = 32u` in `irt_common.h:92`) handled by `on_set_parameter()` over `0xF0 / 0x67 / 0x21` (payload byte 3 = `magnet_type`). Keeps Page `0xF5` cleanly read-only and matches the existing `SET_PARAMETER_COMMAND` pattern. Handler validates `<= MAG_TYPE_SMALL_17MM`, updates `ca_mag_factors.magnet_type`, resets `ca_mag_factors.v_pk0` to `active_spec()->v_pk0`, sets `ca_mag_factors.version = MAG_CAL_VERSION`, calls `magnet_init()`, and persists via `user_profile_store()`.
- **BLE IRT Admin Service Allowlist (`v2.3.0`):** Because `services/ble_irt_admin_codec.c` explicitly allowlists `0xF0:0x67` subpages, `0x21` must also be added to `ble_irt_admin_codec.h`/`.c` and `ble_irt_admin.c` (rejecting with `BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL` when `cal_active`, matching `GAP_OFFSET`). No new GATT characteristic or UUID is needed; `on_set_parameter()` is already shared by ANT+ and BLE (`ble_ant.c:400-402`).

### Locked Design Decisions (All Resolved)

1. **Inner-rim peak/droop (`800..900`) — ✅ Locked: Option A (`mag_spec_t` peak stop):**
   - Enforce a logical small-magnet max-resistance stop at `x_peak` (`900u` provisional in 13A; finalized in 13B) via `mag_spec_t` and `magnet_max_resistance_pos()`.
   - Store only the strictly decreasing `x_peak..1600` region in `MAG_LUT_SMALL_A10` (`58 B` flash at `900u`, `60 B` at `875u`), saturate `eddy_a_of_x()` flat at `lut[0]` for `800..x_peak`, cap ERG / PM-assisted adjustment at `x_peak` with `TARGET_SPEED_TOO_LOW`, clamp runtime servo commands in `resistance_position_set()`, and map `resistance_pct_get()` / `resistance_pct_set()` over `1600..x_peak`.
   - Keep `resistance_positions_validate()` at `MAGNET_POSITION_MAX_RESISTANCE` (`800u`) so switching `magnet_type` does not reject previously saved `servo_positions_t` presets (runtime clamping handles them safely).
   - *(Rejected Option B: synthetic monotonic tail over `900..800`, which would send the servo into a weaker droop zone.)*
2. **Default Standard Resistance Levels (`servo_positions_t`) — ✅ Locked: Leave Saved Levels Untouched + PWA Preset:**
   - Switching `magnet_type` never silently overwrites user-configured `servo_positions_t` (safest, reversible).
   - `pwa/` offers an explicit one-click **"Apply Small-Magnet Level Preset"** (evenly spaced across `1400..x_peak`, e.g., `1400..900`, avoiding duplicate feel at `900`/`800`).
3. **Mag-ON Spin-Down Calibration (`calibration.c`) — ✅ Locked: Keep `1100u` + Per-Magnet Time Hint:**
   - Keep `CALIBRATION_SERVO_MAG_ON = 1100u` as-is (`~76%` of small-magnet peak, ~145 W @ 20 mph — strong deceleration SNR).
   - Replace the hardcoded `CALIBRATION_TARGET_TIME_MAG_ON_MS` ternary at `calibration.c:728` with `magnet_target_time_mag_on_ms()` (`1830u` for large, provisional `2750u` for small in 13A; updated from measured Phase 13B spin-downs in 13C).
4. **Write transport — ✅ Locked: `0xF0 / 0x67 / 0x21` (`IRT_MSG_SUBPAGE_MAGNET_TYPE = 33u`):**
   - Matches `gap_offset` (`0x20`) and keeps Page `0xF5` cleanly read-only with no new bidirectional TX/RX page semantics.

---

## 13.7 Implementation & Verification Plan

### Phase 13A — Firmware (`firmware/emotion/` & `emotion_test/`)
1. **`libraries/magnet.h` & `magnet.c`:** Add `mag_type_e`, `magnet_type` field at offset 8 of `mag_calibration_factors_t` (preserving `sizeof == 40u` static assert), `mag_spec_t` (`MAG_SPEC_LARGE` / `MAG_SPEC_SMALL`), provisional `MAG_SMALL_V_PK0_MPS` and `MAG_LUT_SMALL_A10` (`900..1600`, step `25`, derived from the 2014 corpus in `cli/src/irt_cli/model/`), `active_spec()`, `magnet_max_resistance_pos()`, `magnet_target_time_mag_on_ms()`, and `magnet_type_get()`. Update `eddy_a_of_x()`, `eddy_speed_factor()`, `magnet_position_thermal()`, and `magnet_position_adjust()` to read from `active_spec()`. Update `magnet_encode_page_f5()` to encode `magnet_type` in Byte 7.
2. **`libraries/resistance.c`:**
   - Replace `MAGNET_POSITION_MAX_RESISTANCE` with `magnet_max_resistance_pos()` in `resistance_position_set()` (line 229), `resistance_pct_get()` (lines 338–348), and `resistance_pct_set()` (lines 354–385) so all modes respect the active magnet's peak stop and `0..100%` Basic Resistance maps cleanly over `1600..max_res_pos` (callers in `ble_ant.c:359, 809` and `main.c:386` pick this up automatically).
   - Leave `resistance_positions_validate()` (line 297) validating against `MAGNET_POSITION_MAX_RESISTANCE` (`800u`) so switching `magnet_type` does not invalidate saved `servo_positions_t` presets.
   - *(Already shipped in `v2.2.0`: `resistance_pct_set()` lines 369–376 already clamp `!(percent > 0.0f)` → `MAGNET_POSITION_OFF` and `percent >= 1.0f` → max resistance, verified by `test_resistance_pct_set_clamping()` in `test_resistance.c:1153`.)*
3. **`libraries/irt_common.h` & `main.c`:** Add `IRT_MSG_SUBPAGE_MAGNET_TYPE = 33u` (`0x21`) and `on_set_parameter()` handler validating `<= MAG_TYPE_SMALL_17MM`, updating `magnet_type` + default `v_pk0` + `version = MAG_CAL_VERSION`, calling `magnet_init()`, and persisting. (Shared by both ANT+ and BLE IRT Admin.)
4. **`services/ble_irt_admin_codec.h`, `ble_irt_admin_codec.c` & `ble_irt_admin.c`:** Add `BLE_IRT_ADMIN_SUBPAGE_MAGNET_TYPE = 0x21u` and `BLE_IRT_ADMIN_ACTION_SET_PARAM_MAGNET_TYPE`, allowlist `0x21u` under `BLE_IRT_ADMIN_CMD_SET_PARAMETER` (returning `BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL` when `cal_active`), add `STATIC_ASSERT(BLE_IRT_ADMIN_SUBPAGE_MAGNET_TYPE == IRT_MSG_SUBPAGE_MAGNET_TYPE)`, and route it to `p_ops->on_set_parameter(page_copy)` alongside `CHARGER` and `GAP_OFFSET`.
5. **`libraries/calibration.c`:** Swap `CALIBRATION_TARGET_TIME_MAG_ON_MS` at line 728 to `magnet_target_time_mag_on_ms()`, and confirm Mag-ON spin-down automatically uses `active_spec()` and `eddy_speed_factor()`.
6. **Host tests (`emotion_test/`):**
   - `libraries/test_magnet.c`: verify `0x00` and `0xFF` both select `MAG_SPEC_LARGE` (`max_res_pos = 800`, `1830 ms`); verify `MAG_TYPE_SMALL_17MM` selects `MAG_SPEC_SMALL` (`max_res_pos = 900` provisional, `MAG_SMALL_V_PK0_MPS`, `2750 ms`); verify `eddy_a_of_x()` saturates flat at `lut[0]` across `800..x_peak`; verify forward/inverse round-trip across `x_peak..1600`, `k_gap` scaling, thermal shift, `TARGET_SPEED_TOO_LOW` clamping in both `magnet_position_thermal()` and `magnet_position_adjust()`, and `0xF5` Byte 7 encoding.
   - `libraries/test_resistance.c`: extend existing tests (including `test_resistance_pct_set_clamping()`) to verify `resistance_position_set()`, `resistance_pct_get()`, and `resistance_pct_set()` use `magnet_max_resistance_pos()`, and verify `resistance_positions_validate()` still accepts `800u` when `MAG_TYPE_SMALL_17MM` is active.
   - `services/test_ble_irt_admin.c`: verify `0xF0:0x67:0x21` decodes to `BLE_IRT_ADMIN_ACTION_SET_PARAM_MAGNET_TYPE` when idle and returns `BLE_IRT_ADMIN_STATUS_ERR_BUSY_CAL` when `cal_active`.
   - `libraries/test_calibration.c`: add Mag-ON spin-down test with `magnet_type = MAG_TYPE_SMALL_17MM` verifying `k_gap ≈ 1.00` recovery on simulated small-magnet coastdowns and `magnet_target_time_mag_on_ms()` Page `0x02` output.

### Phase 13A — PWA (`pwa/`)
1. **Model (`src/model/magnetServoModel.ts`):** Add `MagnetType = 'large' | 'small'`, magnet spec table mirroring firmware (`{ lut, maxResistancePos, vPk0, targetTimeMagOnMs }`), `MAG_LUT_SMALL_A10`, and `MAG_SMALL_V_PK0_MPS`. Thread `magnetType` through `ModelSettings`, `eddyAOfX()`, `thermalVPkMps()`, `magnetResistanceWatts()`, `solveServoForMagWatts()`, `userPosFromBasicPercent()`, and `evaluateOperatingPoint()`.
2. **Protocol (`src/ant/irtProtocol.ts`):** Add `IrtSetParameterSubpage.MAGNET_TYPE = 33`, add optional `magnetType?: 'large' | 'small'` to `FecMagCal` (omitted when Byte 7 is `0xFF` / legacy FW), decode Byte 7 in `decodeFecMagCal()`, and add `encodeFecWriteMagnetType(type)` (`0xF0 / 0x67 / 0x21`). *(No change needed in `src/ble/bleIrtAdminProtocol.ts`: it already tunnels exact 8 B frames and recognizes `0xF0`/`0xF5`.)*
3. **Dual-Transport Hooks (`src/hooks/`):**
   - `useAntDevice.ts`: add `writeFecMagnetType(type)` (mirroring `writeFecGapOffset()` with 400 ms settle + `0xF5` readback verification), and update the shared `planSettingsBackupRestore()` to pre-validate and emit `encodeFecWriteMagnetType()` when `backup.fec.magCal?.magnetType` is present (skipping with a status note when `persist === false`, matching `gapOffset`).
   - `useBleFtmsDevice.ts`: add `writeFecMagnetType(type)` via `client.sendAdminPage(payload)` + `client.requestAdminPage(AntPage.IRT_MAG_CAL)` verification; `restoreSettingsBackup()` already reuses `planSettingsBackupRestore()` and sends steps via `client.sendAdminPage()`.
   - `useTrainerDevice.ts`: expose `writeFecMagnetType` on the unified facade alongside `writeFecGapOffset` (automatically gated by `capabilities.canReadWriteSettings` — enabled on ANT+ and on BLE when `bleAdminSupported` is true).
4. **UI & Backup:**
   - **Bench tab (`src/App.tsx`, near line 4361):** Add Large (30 mm) / Small (17 mm) selector calling `trainer.writeFecMagnetType(...)` (works over both ANT+ and BLE IRT Admin; gated by existing settings capability), display decoded `magnetType` in the `0xF5` readout, and add an explicit one-click **"Apply Small-Magnet Level Preset"** (`1400..x_peak`).
   - **Model Explorer (`src/components/ServoModelExplorerView.tsx`):** Add Magnet Size toggle (auto-loaded from connected roller's `fecMagCal.magnetType` alongside `gapOffset` at line 1712), visually resizing the magnet disc in `MagnetDrumSchematic` (`17 mm` vs `30 mm`) and updating power envelope, LUT curve, and ERG ceiling live!
   - **Settings Backup (`src/ant/settingsBackup.ts`) & Reference (`src/components/SettingsReferenceCard.tsx`):** Include `magnetType` in `fec.magCal` backup/restore summary and document it in Settings Reference.
5. **Vitest suite:** Update `src/model/magnetServoModel.test.ts`, `src/ant/protocol.test.ts`, `src/hooks/useAntDevice.test.ts` (backup/restore `magnetType` cases), `src/hooks/useTrainerDevice.test.ts` (`writeFecMagnetType` forwarding), and `src/ble/webBluetoothFtms.test.ts` (BLE Admin `0xF0:0x67:0x21` + `0xF5` Byte 7 round-trip).

### Phase 13A — Python CLI (`cli/`)
- Mirror the `{ lut, max_res_pos, v_pk0, target_time_mag_on_ms }` spec in `cli/src/irt_cli/model/`.
- Update `decode_irt_mag_cal()` and `mag-cal` CLI command to display and optionally set `--magnet-type large|small` (`0xF0 / 0x67 / 0x21`), with golden-vector pytest coverage.

### Verification Sequence (Across 13A → 13B → 13C)
1. **13A (Software & Provisional Release):**
   - Fit provisional `MAG_LUT_SMALL_A10` (`900..1600`) & `MAG_SMALL_V_PK0_MPS` from the 2014 corpus in `cli/src/irt_cli/model/`.
   - Firmware: `./docker-build.sh test`, clean release build, debug build (restore release); confirm flash delta (~100–250 B), RAM delta (`0 B`), zero `__aeabi_d*`.
   - PWA & CLI: `cd pwa && npm test && npm run build` and `cd cli && uv run pytest`.
2. **13B (Hardware Sweep on 17×10 mm Roller):**
   - OTA flash 13A release, set `magnet_type = SMALL_17MM`, confirm `0xF5` readback survives power cycle.
   - Run the ~10-min Calibration Lab sweep (§13.5) with a reference power meter + Mag-OFF / Mag-ON spin-down; fit final `MAG_LUT_SMALL_A10`, `x_peak`, `MAG_SMALL_V_PK0_MPS`, and `target_time_mag_on_ms` in `cli/src/irt_cli/model/`.
3. **13C (Data-Only Finalization & Verification Ride):**
   - Replace provisional constants in `magnet.c`, `magnetServoModel.ts`, and `cli/src/irt_cli/model/` with 13B fit; re-run all tests + clean release build + OTA flash.
   - Run Phase 6 Mag-OFF + Mag-ON spin-down calibration; verify `k_gap` converges cleanly near `1.00`.
   - Ride a 10–15 min verification ride against a reference power meter across low/mid/max resistance and ERG targets (confirming steady RMSE < 10 W and clean `TARGET_SPEED_TOO_LOW` ceiling behavior without inner-rim droop hunting).
