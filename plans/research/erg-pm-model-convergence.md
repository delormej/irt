# ERG ↔ Power-Meter Model Convergence — Research Report (Phase 20)

**Status:** Research complete; nothing built yet · **Baseline firmware:** `v2.9.0` · **Date:** 2026-12-28
**Plan:** [Phase 20 — ERG/PM Model Convergence & Fast Flywheel ERG](../phases/phase-20-erg-pm-convergence.md)
**Related:** [Phase 19 cycling dynamics research](cycling-dynamics-and-gear-detection.md) · [Phase 5 verification ride report](v2-0-2-verification-ride-report.md) · [Phase 13B small-magnet ride analysis](phase-13b-small-mag-ride-analysis.md) · [Flywheel tick HIL simulator assessment](flywheel-tick-hil-simulator-assessment.md) · [Eddy-current power model report](eddy-current-power-model-report.md)

> [!IMPORTANT]
> **Long-term goal.** When the rider's power meter (PM) is paired, the e-Motion magnet should make the **PM reading match the ERG target** as closely and quickly as possible. Pedaling is stochastic, so "perfect" isn't possible. The goal is the smallest achievable error and settle time.
>
> **Main conclusion.** Use the **flywheel as the fast sensor** and the **PM as slow ground truth** that only tunes the model's parameters. Today the PM sits directly in the control loop, so its 2–5 s of lag sets how fast ERG can respond. The first step is to **log rides now** with what we already have. Then add a few diagnostic bytes and a per-tick capture so we can *measure* (not assume) how far the flywheel approach can go.

---

## Table of Contents

1. [Questions This Report Answers](#1-questions-this-report-answers)
2. [As-Built v2.9.0 Architecture](#2-as-built-v290-architecture)
3. [Latency Budget of Today's PM Loop](#3-latency-budget-of-todays-pm-loop)
4. [Is Drift Tracked? Is It Linear?](#4-is-drift-tracked-is-it-linear)
5. [Error Sources & Their Functional Shapes](#5-error-sources--their-functional-shapes)
6. [Structured Correction Model (Linear-in-Parameters RLS)](#6-structured-correction-model-linear-in-parameters-rls)
7. [The Flywheel as a Fast Power Sensor](#7-the-flywheel-as-a-fast-power-sensor)
8. [Controller Architecture Options](#8-controller-architecture-options)
9. [Stability, Safety & Rider-Feel Constraints](#9-stability-safety--rider-feel-constraints)
10. [Metrics, Baselines & Targets](#10-metrics-baselines--targets)
11. [Data Inventory & Gaps](#11-data-inventory--gaps)
12. [Hypotheses & Offline Test Matrix](#12-hypotheses--offline-test-matrix)
13. [Offline Analysis Pipeline](#13-offline-analysis-pipeline)
14. [Risks & Open Questions](#14-risks--open-questions)
15. [Appendix — Derivations](#15-appendix--derivations)

---

## 1. Questions This Report Answers

| # | Question (from the user) | Short answer | Section |
|---|---|---|---|
| Q1 | Is the firmware tracking drift between the PM and the modeled watts? | **Partly.** It keeps one additive offset, `m_pm_offset_watts`. The offset is updated by half of each gated residual, lives in RAM only, resets on boot or PM unpair, and is never reported. | [§4](#4-is-drift-tracked-is-it-linear) |
| Q2 | Is that drift linear? | **Not as a constant offset.** Each error term grows differently with speed, magnet power, temperature or total power. Phase 5 found the bias changes sign between magnet zones. A correction that is **linear in a few parameters** (with non-constant regressors) fits that structure and can be learned with RLS. | [§5](#5-error-sources--their-functional-shapes), [§6](#6-structured-correction-model-linear-in-parameters-rls) |
| Q3 | Does the app capture enough to improve the model long-term? | **Partially.** PM packets and the IRT pages are logged losslessly today. But roller-side fields arrive at only about 1 Hz. Model watts, the learned offset, the update gates and the per-tick flywheel timing are never transmitted. | [§11](#11-data-inventory--gaps) |
| Q4 | Can the flywheel make ERG match the PM faster? | **Very likely. This is the strongest lever.** Timing quantization isn't the limit: the M·a·v noise floor is about 1 W over 0.5 s. The real issue is pedal-stroke ripple. Averaging speed over a whole stroke is a *hypothesis* (H1) that per-tick capture must validate first. | [§7](#7-the-flywheel-as-a-fast-power-sensor) |
| Q5 | Is the accelerometer useful here? | **Secondary.** It may help classify rider state (standing, surging) to gate updates. The flywheel carries the power information. | [§7.6](#76-role-of-the-accelerometer) |

---

## 2. As-Built v2.9.0 Architecture

### 2.1 Power model (`power.c`)

```
P_model(v, x, ΔT) = P_base(v) + P_mag(v, x, ΔT) + 0.5·M·(v² − v_prev²)/dt
P_base(v)         = ca_drag·v³ + ca_rr·v                    (power_magoff)
P_mag(v, x, ΔT)   = eddy-current LUT × k_gap × thermal(ΔT)  (magnet_watts / magnet_watts_thermal)
M = ROLLER_INERTIA_KG = 11.2 kg-equivalent at the drum surface
```

- The magnet LUTs come from the Phase 13B/13C refit. Thermal compensation uses the drum ΔT model. See the [eddy-current report](eddy-current-power-model-report.md).
- **When a PM is paired, the roller reports the PM's watts as its own power.** `power_calc()` is skipped and `on_bp_power_data()` writes `instant_power` ([main.c#L471](../../firmware/emotion/main.c#L471), [main.c#L1180](../../firmware/emotion/main.c#L1180)). **Model watts are never broadcast when a PM is paired.** Offline analysis therefore has to recompute the model from speed, servo position and temperature.

### 2.2 Speed pipeline (`speed.c`)

- The ISR [`on_flywheel_tick`](../../firmware/emotion/libraries/speed.c#L82) stores the **last tick timestamp** and a running tick count. Timestamps use RTC1 at 32 768 Hz, shifted `>>4`, so they have 1/2048 s resolution in a 20-bit field.
- 2 ticks per flywheel revolution ≈ **17.39 ticks/m** → about 145 ticks/s at 30 km/h (8.33 m/s), or ~6.9 ms between ticks.
- A 4 Hz sampler pushes (count, last-tick-time) into a FIFO. Speed is smoothed with a 6-sample boxcar = 1.5 s ([`SPEED_BOXCAR_LEN`](../../firmware/emotion/libraries/speed.c#L46), locked by `fitted_params.json`).
- [`speed_average_mps(seconds)`](../../firmware/emotion/libraries/speed.c#L176) and [`speed_window_stats(span_s, age_s, …)`](../../firmware/emotion/libraries/speed.c#L233) return the mean speed and acceleration over a time-aligned window.
- **No per-tick ring buffer exists.** The 4 Hz sampling is below the Nyquist rate for the ~3 Hz pedal-stroke ripple at 90 rpm, so the ripple aliases and can't be studied on today's firmware.

### 2.3 PM pipeline (`ant_bike_power.c`, `ctf_power.c`)

- The roller is an **ANT+ bike-power receiver only** (TX was removed in Phase 7). The PM is identified by its device ID in the user profile.
- [`ant_bp_avg_power_window(seconds, …)`](../../firmware/emotion/services/ant_bike_power.c#L517) builds a FIFO of accumulated power and event counts and returns `avg_watts`, `span_s` and `age_s`. Timestamps are taken **when the packet is received** (128 Hz clock). The PM's own internal latency (how many crank revolutions it averages, and its transmit timing) is **unknown** and has to be measured (H2).
- CTF (crank torque frequency) PMs go through `ctf_power.c`, with crank events at 1/2000 s resolution.

### 2.4 Drift offset (`calc_avg_magoff_watts`)

[resistance.c#L465-L534](../../firmware/emotion/libraries/resistance.c#L465-L534):

```
gates:  PM paired ∧ allow_pm_update ∧ ¬m_servo_ramping ∧ ¬pwm_is_moving()
        ∧ PM window span ≥ 1.0 s (MIN_PM_AVG_SPAN_S)
        ∧ v_pm ≥ min_adjust_speed_mps/10 ∧ avg_pm ≥ 20 W ∧ |a| ≤ 0.6 m/s²
steady_pm   = avg_pm − 11.2·v_pm·a                 (inertia-corrected)
model_watts = P_base(v_pm) + offset + P_mag(v_pm, x)   (note: non-thermal magnet_watts)
err         = steady_pm − model_watts
if |err| > 2 W:  offset += 0.5·err ; clamp ±200 W ; offset ≥ −P_base(v_pm)
Mag-OFF watts used downstream = P_base(v_now) + offset
```

- `v_pm` and `a` come from `speed_window_stats(span_s, age_s)`, so they cover the same time window as the PM average. That alignment is good.
- **The offset is a single scalar.** It is cleared in `resistance_init()` and whenever the PM is unpaired ([L126](../../firmware/emotion/libraries/resistance.c#L126), [L473](../../firmware/emotion/libraries/resistance.c#L473)). It is never persisted and never transmitted.
- The offset check uses the non-thermal `magnet_watts(...)`, while the ERG PM path uses `magnet_watts_thermal(...)`. The offset therefore partly absorbs thermal drift. Analysis A6 should test whether this matters.

### 2.5 ERG control paths (`adjust_to_target`, `magnet_position_adjust`)

[resistance.c#L536-L614](../../firmware/emotion/libraries/resistance.c#L536-L614), [magnet.c#L300-L349](../../firmware/emotion/libraries/magnet.c#L300-L349):

| Condition | Path | Formula |
|---|---|---|
| A PM update passed all gates this tick (`pm_valid`) and the offset isn't clamped | **PM error path** | `err = target − (avg_pm − M·v_pm·a)`; deadband 2 W; `P_mag_new = P_mag_thermal(v_pm, x_now) + 0.5·err`; `x = invert(v_pm, P_mag_new)` |
| Any gate failed (servo ramping or moving, \|a\| > 0.6, PM window < 1 s, no PM), **or** the call came from `resistance_erg_set()` (`allow_pm_update = false`) | **Model feed-forward path** | `x = resistance_erg_position(v_avg(3 s), P_base(v) + offset)` |

Notes:

- **Step response.** [`resistance_erg_set()`](../../firmware/emotion/libraries/resistance.c#L717-L741) calls `resistance_adjust(false)`. A new target is therefore always answered first with a model step that uses the scalar offset. PM trims follow on the adjust timer.
- **Adjust timer.** `power_adjust_seconds` defaults to **3 s** (`DEFAULT_POWER_ADJUST_SECONDS`, [user_profile.h#L40](../../firmware/emotion/libraries/user_profile.h#L40)). The "Defaults to 5 seconds" comment at [resistance.c#L65](../../firmware/emotion/libraries/resistance.c#L65) is stale. The PM averaging window defaults to 3 s.
- **Gain.** `MAG_ADJUST_GAIN = 0.5` on the magnet-power error. Ignoring lag, the residual error halves on each trim. Getting within 10% of a step therefore takes ~3–4 trims, or **9–12 s** at 3 s per trim. Ideally the feed-forward step has already removed most of the error.
- **The PM path inverts at `v_pm`.** `v_pm` is the speed averaged over the PM window, which is 1.5 s older on average. If the rider shifted or changed cadence during that window, the inversion is made at a stale operating point. Analysis A8 quantifies this.
- **Average reset.** A servo move of more than 12 µs relative to the reference position resets the PM average ([`should_reset_power_avg`](../../firmware/emotion/libraries/resistance.c#L98)). So does the end of a ramp in [`resistance_poll`](../../firmware/emotion/libraries/resistance.c#L690-L699). The next trim then needs at least 1 s of fresh PM data.

### 2.6 Servo actuation (`nrf_pwm.c`)

- Each 20 ms step moves `smooth_steps × factor` µs. The factor is −1 toward more resistance and +2 toward less. With `DEFAULT_SMOOTHING_STEPS = 4`, **resistance increases at about 200 µs/s**, so an 800 µs move (2000 → 1200) takes **about 4 s**.
- ERG **decreases are applied unsmoothed**.
- `pwm_is_moving()` stays true for about 300 ms after the last step, and it blocks PM updates during that time.

### 2.7 Telemetry today

| Transport | What is sent | Rate |
|---|---|---|
| ANT+ FE-C | Pattern `16 26 25 17 16 26 25 F1` at 4 Hz: page 16 (speed) ~1 Hz, page 25 (power = PM watts when paired, cadence `0xFF`) ~1 Hz, page 26 (`0x1A` trainer torque, wheel period at 1/2048 s) ~1 Hz, `0xF1` ~0.5 Hz; battery every 61 messages; `0xF4` at count 125 | 4 Hz total |
| `0xF1` extra info | actual servo, target (ERG watts when in ERG), mode, flywheel revolutions (u16), temperature, PM-paired bit | ~0.5 Hz (ANT), 1 Hz (BLE Admin) |
| BLE | FTMS `0x2AD2` + Admin `0xF1` | 1 Hz |
| Free IRT page IDs | `0xF6`+ (in use: `F0` cmd, `F1` extra, `F2` settings, `F3` power adjust, `F4` diag, `F5` magcal) | — |

---

## 3. Latency Budget of Today's PM Loop

This is the time from a real change in rider power (e.g., a cadence surge or a shift) to the moment the magnet has corrected for it **through the PM path**.

| Stage | Typical delay | Basis / confidence |
|---|---|---|
| PM internal measurement (per crank revolution, plus internal averaging) | **0.4–1.0 s** (unknown) | Manufacturer-dependent; **measure via H2** |
| ANT+ PM broadcast (~4 Hz, period 8182) + receive | 0–0.25 s | Protocol |
| 3 s PM averaging window (group delay ≈ half the window) | **~1.5 s** | `DEFAULT_POWER_AVERAGE_SECONDS 3` |
| Adjust-timer phase (3 s period) | 0–3 s (mean 1.5 s) | `DEFAULT_POWER_ADJUST_SECONDS 3` |
| Gain 0.5 → number of iterations | ×2–4 trims | `MAG_ADJUST_GAIN` |
| Servo slew toward more resistance | 0.1–4 s | 200 µs/s |
| Post-move dead time (`pwm_is_moving` + average reset + 1 s minimum span) | ~1.3 s+ | `nrf_pwm.c`, `MIN_PM_AVG_SPAN_S` |
| **Total, single trim** | **~3.5–7 s** | Estimate |
| **Total, to within ±5 W of a ±50 W disturbance** | **~6–12 s** | Estimate; to be baselined (A0) |

Compare the **flywheel-only path** (§7):

| Stage | Delay |
|---|---|
| Per-tick timing (ISR) | ~0 |
| One pedal-stroke average at 90 rpm (half a crank revolution) | 0.33 s window → ~0.17 s group delay |
| Inner-loop tick (4 Hz) | 0–0.25 s |
| Servo slew | unchanged (0.1–4 s); rate limit by design |
| **Sense-to-command total** | **~0.3–0.5 s** |

> [!NOTE]
> Moving to the flywheel path does not remove servo slew. For large increases in resistance, slew becomes the main delay. Whether the slew rate can safely be raised (servo current, wear, rider feel) is a separate, optional question (§9).

---

## 4. Is Drift Tracked? Is It Linear?

**Tracked:** yes, but crudely. `m_pm_offset_watts` is a leaky-integrator estimate of `PM − model`, added to the Mag-OFF base. Its limitations:

1. **Wrong shape.** It is a constant in watts. Error terms that scale with v, v³, P_mag or P_total (§5) cannot all be fit by one number. Phase 5 §7 saw this directly: runs at 1180–1599 µs read +2.5 to +4 W, Mag-OFF read −2 to −3 W, and heavy magnet (<1180) read −5 W. In that report's words, *"any single global scalar trades accuracy across zones."* A scalar learned at 150 W/90 rpm is wrong at 300 W/100 rpm. **This is why ERG steps overshoot or undershoot before the PM trims catch up.**
2. **Forgets on every boot.** Every ride starts with offset = 0, even with the same bike and the same PM.
3. **Learns only when steady.** The gates (|a| ≤ 0.6, no servo motion, ≥ 1 s window) are correct, but they mean learning only happens during cruise. A one-parameter estimate learned during cruise can't extrapolate to a different operating point.
4. **Invisible.** We cannot log it, so we cannot study it.

**Linear:** the *combined* error is not constant, but it is **well described by a model that is linear in a few physically meaningful parameters**, each multiplying a known function of the operating point (§6). That is exactly the structure recursive least squares (RLS) handles cheaply and robustly in float32 on an nRF51 (no FPU, but only ~1 update per second).

---

## 5. Error Sources & Their Functional Shapes

| Source | Physical cause | How it scales | Regressor | Evidence / expected size |
|---|---|---|---|---|
| Rolling-resistance error `ΔF_rr` | tire pressure, tire model, rider weight on the rear wheel, drum contact | ∝ v | `v` | Coastdown variation between setups; a few W |
| Aero/bearing drag error `ΔK_drag` | flywheel windage, bearing temperature/viscosity | ∝ v³ | `v³` | 13B: +7.9 W at 2000 (Mag-OFF) vs +2.4 W at 1600, consistent with drivetrain loss or a `ca_drag` term |
| Eddy-current gain error `κ` | `k_gap` (magnet gap), LUT shape, magnet batch | ∝ P_mag(v, x) | `P_mag` | Phase 5 zone-dependent bias; `k_gap = 1.007` 2-band recovery in 13B |
| Thermal residual | drum/magnet temperature beyond the ΔT model; PCB sensor lag | ∝ ΔT·P_mag | `ΔT·P_mag` | Thermal model exists; residual unknown (A6) |
| PM scale & drivetrain loss | PM calibration (±1–2%), chain/drivetrain efficiency (crank PM vs drum) | ∝ P_total | `P_model` | Crank vs hub: 2–4% typical (literature; to verify) |
| PM zero offset | PM zero offset not performed | constant | `1` | 0–5 W |
| Inertia error `ΔM` | effective mass of tire, wheel and drum differs from 11.2 kg | ∝ v·a | `v·a` | Only shows during transients; gated out today |
| Servo position error | linkage backlash, servo deadband, offset (`servo_offset`) | ∝ ∂P_mag/∂x · Δx | `∂P_mag/∂x` | Possibly hysteresis between up and down moves (A7) |
| Time misalignment | PM lag τ_PM, receipt timestamps | — (not a parameter; fixed by alignment) | — | H2 |

Collinearity warning: over a typical ride, `v` and `v³` are strongly correlated because the speed range is narrow. `P_model` is a sum of other regressors. `1` and `v` are correlated at near-constant speed. **The parameter set must be chosen by offline analysis (A3) using cross-validated error, not by physics alone.**

---

## 6. Structured Correction Model (Linear-in-Parameters RLS)

### 6.1 Measurement equation

At each accepted PM update k (PM window aligned to the speed window, lag τ compensated):

```
y_k   = PM_k − M·v_k·a_k                     (inertia-corrected PM, "PM-referenced truth")
ŷ_k   = P_base(v_k) + P_mag(v_k, x_k, ΔT_k) + φ_kᵀ·θ
e_k   = y_k − ŷ_k
```

**Candidate minimal model (3 parameters), to be confirmed by A3:**

```
φ_k = [ 1,  v_k,  P_mag(v_k, x_k, ΔT_k) ]ᵀ
θ   = [ c0 (W), δF (N), κ (unitless) ]ᵀ
```

- `c0` absorbs PM zero offset plus the average of the higher-order terms.
- `δF·v` absorbs rolling-resistance and drivetrain-loss terms that scale with speed.
- `κ·P_mag` absorbs `k_gap`, LUT gain and (most) PM scale error, since most ERG power above Mag-OFF is magnet power.

Optional 4th/5th regressors, kept only if A3 shows a cross-validated gain: `v³`, `ΔT·P_mag`, `P_model`.

**Why "PM-referenced":** the goal is for the roller to match *this rider's PM*, not some absolute truth. θ is therefore keyed to the **PM device ID**. A different PM (different scale) gets a different θ.

### 6.2 Estimator

Standard RLS with exponential forgetting and regularization:

```
K_k = P_{k−1} φ_k / (λ + φ_kᵀ P_{k−1} φ_k)
θ_k = θ_{k−1} + K_k e_k
P_k = (P_{k−1} − K_k φ_kᵀ P_{k−1}) / λ
```

- **λ:** e.g. 0.99–0.998 per accepted update (~1 update/s). Memory is ≈ 1/(1−λ) = 100–500 s, tuned by A5.
- **Regressor scaling:** normalize φ (e.g. `v/10`, `P_mag/100`) so the 3×3 P matrix is well-conditioned in float32.
- **Covariance safeguards:** clamp trace(P), add a minimum diagonal floor, and apply directional forgetting (only forget along directions excited by the current φ) to avoid wind-up during long steady cruises (§6.4).
- **Robustness:** Huber-weight `e_k` (e.g. |e| > 25 W counts linearly) so sprints, PM dropouts or packet glitches don't corrupt θ.
- **Bounds:** clamp each θ to physical limits (e.g. |c0| ≤ 30 W, |δF| ≤ 5 N, |κ| ≤ 0.3). If a bound is hit, freeze the estimator and flag it on the diagnostics page.

**Cost on nRF51:** 3×3 symmetric RLS ≈ 40 float multiply-adds plus one divide per update, at ≤ 1 Hz → negligible CPU. **RAM ≈ 12 B (θ) + 24 B (P, upper triangle) + ~8 B state ≈ 44 B** of the 880 B currently free. No doubles: all literals `f`-suffixed, verified by checking the map file for `__aeabi_d*`.

### 6.3 Using θ

The corrected model is used **everywhere the model is used**:
1. **ERG feed-forward** on target changes (`resistance_erg_set`): invert `target = P_base(v) + c0 + δF·v + (1+κ)·P_mag(v, x)` to get x. This is the biggest win: the first step lands near the target at a *new* operating point.
2. **Speed tracking** between PM updates (the model path, and the fast inner loop of option C).
3. **Standalone estimate** reported when the PM drops out mid-ride, so the reported power doesn't jump.

### 6.4 Identifiability (what excites which parameter)

| Rider situation | What varies | Parameters identified |
|---|---|---|
| ERG at a fixed target; rider changes cadence or gear | v ↑ ⇒ ERG moves x to keep P constant (P_mag ↓, P_base ↑) | separates `δF·v` from `κ·P_mag` |
| ERG target steps at constant cadence | x and P_mag change at ~constant v | `κ` vs `c0` |
| Mag-OFF / coast segments | P_mag ≈ 0 | `c0`, `δF` alone |
| Long steady cruise | nothing varies | **nothing new**: forgetting must not inflate P here (directional forgetting) |

In ERG, x and v are coupled by the controller (x follows v), so `v` and `P_mag` can become collinear. The **`erg_characterization` workout** (Phase 20.1) deliberately decouples them: cadence sweeps at a fixed target, target steps at a fixed cadence, and Mag-OFF blocks.

**Priors:** initialize θ from (a) the value persisted for this PM ID, else (b) the fleet prior from offline analysis (≈ 0), with P₀ set to reflect prior uncertainty.

---

## 7. The Flywheel as a Fast Power Sensor

### 7.1 Why the flywheel

The roller always knows its own speed with negligible lag. Given θ (from the PM) and the magnet position, rider power at the drum is:

```
P̂_rider(t) = P_base(v̄) + (1+κ)·P_mag(v̄, x, ΔT) + c0 + δF·v̄ + M·v̄·ā
```

The PM only needs to correct θ slowly (minutes), not the servo quickly (seconds). This is a **complementary filter**: the flywheel provides the high-frequency path and the PM the low-frequency path (bias). It separates control speed from PM lag.

### 7.2 Is the timing resolution good enough? (Quantization)

Using today's tick timestamp resolution of 1/2048 s (σ_t = 0.488 ms / √12 ≈ **0.14 ms**):

| Quantity | Window | 1-σ noise | Power equivalent (M·v·σ_a at 8.33 m/s) |
|---|---|---|---|
| Mean speed | 0.5 s | σ_v ≈ √2·σ_t/T · v ≈ **3.3 mm/s** | — |
| Acceleration (difference of adjacent 0.5 s means) | 0.5 s | σ_a ≈ √2·σ_v/T ≈ **9.4 mm/s²** | **≈ 0.9 W** |
| Single tick interval (6.9 ms at 30 km/h) | 1 tick | 0.14 ms (2%) at 1/2048 s; **8.8 µs (0.13%) at raw 32 768 Hz** | — |

**Conclusion:** quantization is **not** the limit for 0.3–0.5 s averages. For *per-tick* ripple analysis, capture the raw 32 768 Hz RTC counter in the ISR. A 16-bit interval wraps at 2 s, which is fine above ~0.03 m/s.

### 7.3 The real problem: pedal-stroke ripple (stochastic input)

- Crank torque peaks twice per revolution (once per leg). At cadence C rpm the fundamental is **f = 2C/60 Hz** (3 Hz at 90 rpm), with harmonics.
- Rider instantaneous power swings by roughly **±50–100%** of the mean within a stroke. Pedal-smoothness literature reports ~20–30% smoothness for seated riding.
- That power ripple turns into a drum speed ripple:

  ```
  δv ≈ ΔP / (M · v · 2πf)
  e.g. P̄ = 200 W, ±100% ripple, v = 8.33 m/s, M = 11.2 kg, f = 3 Hz
       δv ≈ 200 / (11.2 · 8.33 · 18.85) ≈ 0.11 m/s  (≈ ±1.4% of v)
  ```

  This matches the Phase 19 estimate of ~1–3%. It is **~30× above the quantization floor**, so it should be clearly visible with per-tick capture. However, tire/roller compliance and rear-wheel inertia may attenuate or phase-shift it (**H1**).
- Today's 4 Hz sampling + 1.5 s boxcar **aliases** the 3 Hz ripple: at 90 rpm, 3 Hz vs a 4 Hz sampler gives a 1 Hz alias. The boxcar attenuates it but doesn't remove it. Some of the ±W "noise" in today's 4 Hz model watts is likely alias (A1).

### 7.4 Stroke-synchronous averaging (hypothesis, gated on H1)

A moving average whose length T equals one stroke period P = 1/f has **zeros at f and all its harmonics**:

```
|H(f')| = |sin(π f' T) / (π f' T)|   → 0 at f' = n/T
Period error ε (T = P(1+ε)): residual fundamental ≈ |sin(πε)/(π(1+ε))|
   ε = 5%  → 4.5% residual (95.5% suppression)
   ε = 10% → 8.9% residual (91% suppression)
   ε = 20% → 15.6% residual
```

**How to know the stroke period without a cadence sensor:**
1. **Detect from the ripple itself**: autocorrelation or zero-crossings of the detrended tick intervals. Requires H1 to pass with a clear peak.
2. **PM crank events**: ANT+ power pages carry an event count and crank ticks (CTF has 1/2000 s crank timestamps). This gives cadence at ~4 Hz with some lag.
3. **Fallback**: a fixed 0.5–0.7 s window (sinc attenuation is still useful at 80–100 rpm), or an integer number of strokes over ~1 s.

**Caveats (why this is a hypothesis):** cadence isn't perfectly constant within a window. Standing and sprinting change the waveform. Tire compliance may filter the ripple so much that a plain 0.5 s window is equally good. The **per-tick data from Phase 20.3 must decide this before any firmware controller work.**

### 7.5 What "per-stroke power" buys

With per-stroke mean power every ~0.33 s (at 90 rpm) and θ from the PM, the controller can detect a cadence or gear change **within 1–2 strokes**. That is ≈ 0.3–0.7 s instead of 3.5–7 s through the PM path. It can then re-invert the model at the new speed immediately. Error remaining after that is model error, which θ is driving toward zero over minutes.

### 7.6 Role of the accelerometer

- The PCB floats with the roller frame (confirmed), so fore-aft surge is observable. See [Phase 19 §3](../phases/phase-19-cycling-dynamics-and-standing-loss.md#3-detailed-architecture--19b-raw-capture-stream-0xf8--0xf9).
- Possible uses in Phase 20: **gating** (don't update θ while standing or sprinting, when the drivetrain loss model may change) and **disturbance labeling** in offline analysis.
- It is not a power sensor. The frame's motion depends on rider mass, technique and roller-stand compliance.

---

## 8. Controller Architecture Options

| Option | Description | Expected gain | Firmware effort | Risk | Recommend |
|---|---|---|---|---|---|
| **A — Retune today's loop** | Tune `power_adjust_seconds`, `power_average_seconds`, gains and deadband per PM lag; fix the `v_pm` vs `v_now` inversion | Small–moderate (maybe 20–30% faster settle) | Tiny (constants/settings) | Low; but a lagged PM loop with higher gain hunts | As part of 20.6 tuning, informed by the 20.5 simulator |
| **B — Structured RLS + persistence** | Replace the scalar offset with 3-param θ (§6), persisted per PM ID, warm start; θ used in all feed-forward paths | **Large for step accuracy** (first step lands close at any operating point); fewer trims | Medium (~1–1.5 KB flash, ~60 B RAM) | Medium (identifiability, bounds) | **Yes, first firmware controller change (20.6)** |
| **C — Fast flywheel inner loop** | 4 Hz inner loop: stroke-averaged v → corrected model inverse → rate-limited servo command; the PM loop only updates θ (outer loop) | **Large for disturbance rejection** (cadence/gear changes) and settle time | Medium–large | Medium–high (ripple, chatter, servo wear) | **Yes, after B and H1 (20.7)** |
| **D — Full state observer (Kalman)** | State `[v, P_rider, θ]` with process noise for rider power; PM as delayed measurement | Theoretically best | Large | High (tuning, RAM, float ops) | Offline benchmark only; for firmware only if C falls short |

**Recommendation:** **B → C**, with A-style tuning done in the simulator and D used offline as the "best achievable" reference.

```mermaid
flowchart LR
    subgraph Fast["Inner loop ~4 Hz (flywheel)"]
        T["Tick ISR (32 kHz timestamps)"] --> SA["Stroke-sync / window average v̄, ā"]
        SA --> INV["Corrected model inverse x* = f⁻¹(target, v̄, θ, ΔT)"]
        INV --> RL["Rate limit · hysteresis · dwell"]
        RL --> SERVO["Servo"]
    end
    subgraph Slow["Outer loop ~1 Hz → minutes (PM)"]
        PM["ANT+ PM events"] --> ALIGN["Lag-aligned window (τ_PM)"]
        ALIGN --> RLS["RLS θ = [c0, δF, κ]"]
        SA --> RLS
        RLS -->|θ| INV
        RLS --> FLASH["Persist θ per PM ID"]
    end
```

---

## 9. Stability, Safety & Rider-Feel Constraints

- **ERG "death spiral":** at low cadence, ERG raises the magnet → the rider slows → ERG raises it further. A faster loop makes this worse. Keep the existing `TARGET_SPEED_TOO_LOW` behavior, add a **minimum-speed / max-x guard** in the inner loop, and use hysteresis.
- **Saturation & anti-windup:** when x hits `max_res_pos` or `MAGNET_POSITION_MIN_RESISTANCE`, freeze θ updates that would push further, and report `TARGET_SPEED_TOO_LOW/HIGH`.
- **Estimator/controller interaction:** the controller changes x based on θ while θ is learned from data the controller produced (closed-loop identification). Keep the outer loop ≥ 10× slower than the inner loop, bound θ, and use the update gates.
- **Servo wear & noise:** a 4 Hz inner loop must not chatter. Apply a minimum move threshold (existing `MIN_THRESHOLD_MOVE = 2`, likely larger), a dwell time, and a rate limit. Count moves per minute as a metric (target ≤ today's count).
- **Slew rate:** the ~200 µs/s increase ramp is a deliberate comfort choice. Changing it is out of scope unless the rider-feel tests in 20.8 say otherwise.
- **PM dropouts:** if no PM data arrives for N s, keep using θ (frozen) and drop back to the standalone feed-forward path with no jump.
- **Sprints/standing:** gate θ updates (|a|, optional accel classifier); keep the inner loop active but rate-limited.
- **Firmware constraints:** float32 only, no `__aeabi_d*`; `volatile` on ISR-shared state (LTO); no `APP_ERROR_CHECK` on transient TX errors; RAM headroom ≥ 600 B after changes. See [firmware/AGENTS.md](../../firmware/AGENTS.md).

---

## 10. Metrics, Baselines & Targets

All metrics are computed **against the rider's PM**, aligned for lag (τ_PM from H2) and segmented by event type.

| Metric | Definition | Baseline (source) | Phase 20 target (aspirational, refine after A0) |
|---|---|---|---|
| Steady bias | mean(PM − target), settled ≥ 15 s | +1.11 W (13B ride); +1.41% (Phase 5 standalone) | \|bias\| ≤ 1 W |
| Steady RMSE (3 s mean) | RMS(PM₃ₛ − target) | 7.08 W (13B, PM-paired, settled) | **≤ 4 W** |
| Within ±5 W | % of 3 s samples, settled | 62.3% (13B) | **≥ 80%** |
| Within ±10 W | % of 3 s samples, settled | 87.8% (13B) | ≥ 97% |
| Step settle T5 | time from target change until \|PM₃ₛ − target\| ≤ 5 W for ≥ 5 s, ±50 W steps at steady cadence | 2.75–8.75 s (Phase 5 standalone); **PM-paired: to baseline (A0)** | **≤ 3 s** |
| Step overshoot | max excursion beyond target after a step | to baseline | ≤ 10 W |
| Disturbance recovery | time to return within ±5 W after a ±10 rpm cadence change or a shift at a fixed target | to baseline | **≤ 2 s** |
| Cross-zone bias spread | max − min of bias across servo zones (Mag-OFF, 1600–1180, < 1180) | ~9 W (Phase 5 §7: −5 to +4 W) | ≤ 3 W |
| Cold-start error | RMSE in the first 5 min of a ride | to baseline | ≈ steady RMSE (warm-started θ) |
| Servo moves/min | count of moves > threshold | to baseline | ≤ baseline + 20% |

> [!NOTE]
> The "within ±5 W" target is bounded from below by the rider's own variability over 3 s (H9). Analysis A9 estimates that floor by measuring PM variability at a fixed magnet in steady segments. Targets are adjusted if the floor turns out higher than expected.

---

## 11. Data Inventory & Gaps

### 11.1 What is captured today

| Signal | ANT mode (USB stick) | BLE mode | Rate in log |
|---|---|---|---|
| PM power/cadence/events (raw pages) | ✅ PM channel recorded, `src: power_meter` ([useAntDevice.ts](../../pwa/src/hooks/useAntDevice.ts)) | ✅ BLE CPS notifications via `useBlePowerMeter` → `recordExternalBleEvent` ([useTrainerDevice.ts#L499-L502](../../pwa/src/hooks/useTrainerDevice.ts#L499-L502)) | 4 Hz (ANT) / per-notification (BLE) |
| Roller speed | page 16 (~1 Hz), page 26 wheel period (~1 Hz) | FTMS `0x2AD2` (1 Hz) | ~1 Hz |
| Roller power (= PM watts when paired) | page 25 (~1 Hz) | FTMS (1 Hz) | ~1 Hz |
| Servo actual/target, mode, temperature, flywheel revs, PM-paired | `0xF1` (~0.5 Hz) | Admin `0xF1` (1 Hz) | 0.5–1 Hz |
| ERG target | `0xF1` target field | Admin `0xF1` | 0.5–1 Hz |
| Markers / session metadata | ✅ ([antRecorder.ts](../../pwa/src/ant/antRecorder.ts)) | ✅ | events |

**Passive logging during Zwift:** when Zwift controls the roller over BLE, the PWA (in ANT mode with a USB stick) can still receive the roller's FE-C broadcast and the PM's ANT broadcast. The ERG target is visible in `0xF1`. This lets everyday rides count as data with no protocol change.

### 11.2 Gaps (ranked by value to Phase 20)

| # | Gap | Impact | Fix |
|---|---|---|---|
| G1 | **Model watts, learned offset, update gates and PM average actually used by the firmware are not transmitted** | We can only *reconstruct* the firmware's internal view and can't verify its decisions | **20.2** diagnostics page `0xF6` |
| G2 | **No per-tick flywheel timing** (4 Hz aliased speed only) | H1 can't be tested; stroke averaging can't be designed | **20.3** per-tick stream (shared with 19B) |
| G3 | Roller-side fields at only ~1 Hz (page interleave) | Coarse step-response timing (±0.5 s) | 20.2 event-driven Admin notify + optional ANT slot |
| G4 | Ride metadata (tire, pressure, PM model, k_gap, room temp, settings) is not recorded in a structured way | Parameter variation between rides can't be explained | **20.1** metadata form in session record |
| G5 | No deliberate excitation protocol | Identifiability (§6.4) | **20.1** `erg_characterization.json` |
| G6 | Commanded target servo and drum ΔT are not visible in time with PM events | Thermal and servo analyses (A6/A7) weakened | 20.2 page `0xF7` |
| G7 | PM receipt timestamps only (no PM-internal timing) | τ_PM must be estimated statistically | H2 cross-correlation; CTF crank timestamps where available |

### 11.3 Existing datasets usable now (backfill)

Local, gitignored `data/bench_2026/` (see [data/README.md](../../data/README.md)):

- Phase 5 PM-paired 40-min ride CSV (2026-12-17) and the 15-min `v2.0.2` standalone run (2026-12-18).
- 84-min `v2.4.0` small-magnet ERG ride, `irt-ant-log-2026-12-22_08-26-07.jsonl` (ANT, PM channel recorded).
- 13B BLE sweep log + 4 Hz ANT CSV.

These support A2–A6 at ~1 Hz resolution immediately. They can't support A1 (needs per-tick data).

---

## 12. Hypotheses & Offline Test Matrix

Each hypothesis has a test, the data it needs, and a pass/fail criterion that decides a plan gate.

| ID | Hypothesis | Analysis | Data needed | Pass criterion | Gates |
|---|---|---|---|---|---|
| **H1** | Pedal-stroke ripple is visible in per-tick flywheel intervals with a clear peak at 2× cadence (and harmonics) | **A1:** detrend tick intervals → PSD/autocorrelation; compare peak frequency to PM cadence; measure amplitude vs power and cadence; seated vs standing | 20.3 per-tick stream + PM cadence | Peak SNR ≥ 10 dB at 2×cadence in ≥ 80% of 10 s steady windows; frequency within ±3% of PM cadence ×2 | Stroke-sync averaging in 20.7 (else fixed window) |
| **H2** | PM lag τ_PM is stable per PM model and estimable from data | **A2:** cross-correlate PM power with flywheel-derived power (M·v·a + model) during transients; fit τ; check stability across rides | Existing JSONL (1 Hz, coarse) → 20.3 data (fine) | τ estimates within ±0.15 s across ≥ 3 rides | Window alignment for RLS (20.6) |
| **H3** | A structured correction (§6) beats a constant offset | **A3:** batch least squares on residuals `y − ŷ`; compare {c0}, {c0, v}, {c0, v, P_mag}, +v³, +ΔT·P_mag, +P_model by k-fold CV (blocked by ride segment) and BIC | Existing rides + 20.1 characterization rides | 3-param CV RMSE ≤ 0.7 × constant-offset CV RMSE; cross-zone spread ≤ 3 W | Choice of φ for 20.6 |
| **H4** | θ is stable within a ride (after warm-up) and repeatable across rides on the same setup | **A4:** rolling-window fits (10 min); between-ride comparison; effect of tire pressure / rider weight | ≥ 5 rides with metadata (20.0/20.1) | Within-setup θ drift explains ≤ 2 W RMS of error; between rides ≤ 3 W | Persistence value and λ choice (20.6) |
| **H5** | RLS with forgetting λ tracks θ without hunting | **A5:** replay RLS on recorded data at several λ values and Huber thresholds; measure convergence time, prediction RMSE and θ variance | Existing + new rides | Converges to within 2 W prediction RMSE in ≤ 5 min from a cold start; ≤ 1 min from a warm start | λ, bounds, P₀ (20.6) |
| **H6** | Thermal residual is small after the ΔT model | **A6:** regress residual on ΔT·P_mag and time-in-ride; thermal_soak workout; compare thermal vs non-thermal `magnet_watts` in the offset path | Long rides + thermal_soak + 20.2 ΔT | Residual slope explains ≤ 1.5 W RMS | Whether the ΔT·P_mag regressor is needed |
| **H7** | Servo/magnet actuation is repeatable (no significant hysteresis or delay) | **A7:** step tests up vs down at fixed speed; compare commanded vs actual servo vs PM response | 20.1 workout + 20.2 commanded servo | Up/down power difference at the same x ≤ 2 W; servo settle predictable from slew | Inverse-model compensation; dwell rules (20.7) |
| **H8** | Inverting at the current speed (instead of lagged `v_pm`) reduces the post-shift error | **A8:** for shift/cadence events at a fixed target, simulate the PM path with `v_pm` vs `v_now` vs stroke-averaged v; measure error trajectory | Rides with cadence/gear changes; 20.5 simulator | ≥ 30% reduction in integrated \|error\| over 10 s | Quick-win fix in 20.6 |
| **H9** | Rider variability sets a floor on achievable 3 s error | **A9:** PM 3 s variance at a fixed magnet position during steady segments; per-rider/cadence | Existing + new rides | Floor estimate with CI; targets in §10 adjusted | Acceptance targets (20.8) |
| **H10** | Tick integrity: no missed/double ticks at high speed or during BLE activity | **A10:** check tick intervals for outliers vs speed and radio events; compare tick counts with `0xF1` flywheel revs | 20.3 stream | Outlier rate < 0.1%; counts match | Trust in per-tick data (20.3/20.7) |
| **H11** | The effective inertia M = 11.2 kg is correct for this rider/bike setup | **A11:** during transients, regress (PM − model) on v·a with τ alignment | Sprint segments + 20.3 | Fitted M within ±10% of 11.2 (else add a ΔM regressor) | Inertia term in inner loop (20.7) |
| **A0** | (Baseline, not a hypothesis) Today's PM-paired step settle, overshoot, disturbance recovery and RMSE | Event detection on target changes and cadence changes; metrics of §10 | 20.0 rides on `v2.9.0` | Baseline numbers recorded in the analysis report | All targets |

---

## 13. Offline Analysis Pipeline

Lives in `cli/src/irt_cli/erg/` (new), following the `irt_cli/model/*` conventions (uv, optional numpy/scipy/matplotlib extras, pytest).

```mermaid
flowchart TD
    J["ANT/BLE .jsonl + Calibration Lab CSV"] --> ING["ingest: unified event table (t_rx, src, page, fields)"]
    ING --> PMR["PM reconstruction: power from accumulated power/event deltas, cadence, CTF crank times"]
    ING --> RR["Roller reconstruction: speed (p16/p26/FTMS), servo, target, temp, mode, F6/F7 diag, ticks"]
    PMR --> AL["Time alignment + τ_PM estimation (A2)"]
    RR --> AL
    AL --> REP["Firmware model replay (power.c / magnet.c parity: LUT, thermal, k_gap, offset logic)"]
    REP --> RES["Residual dataset y − ŷ with regressors φ, gates, segments"]
    RES --> AN["Analyses A0–A11"]
    AN --> RPT["Markdown/HTML report + plots per ride + fleet summary"]
    RES --> SIM["20.5 digital twin: controller replay & what-if"]
```

Key components:

1. **Unified ingest.** Parse `session_start`/`meta`/`packet`/`ble_event`/`marker` records from [antRecorder.ts](../../pwa/src/ant/antRecorder.ts) JSONL, plus the Calibration Lab CSV. Decode FE-C pages 16/25/26, IRT `0xF1`/`0xF4`/`0xF5`/(future `0xF6`/`0xF7`), ANT+ power pages `0x10`/`0x12`/`0x20`, and BLE CPS/FTMS/Admin.
2. **PM reconstruction.** Compute event-level power from accumulated-power deltas (the same algorithm as the firmware's [`ant_bp_avg_power_window`](../../firmware/emotion/services/ant_bike_power.c#L517)), handle rollovers and dropouts, and reconstruct cadence and crank timing.
3. **Firmware model replay.** A Python port of `power_magoff`, `magnet_watts(_thermal)`, the LUTs and the thermal model, with **parity tests against CuTest golden vectors** (same inputs → same outputs within 0.1 W). This reproduces "what the firmware thought" even on rides where nothing was transmitted.
4. **Residual dataset.** Per accepted window: y, ŷ, φ, gates (replicating firmware gates), segment labels (steady, step, cadence change, coast, sprint), metadata.
5. **Analyses A0–A11** (§12) produce numbers, plots and pass/fail per hypothesis.
6. **Report generator.** Per ride, plus a "fleet" roll-up across rides, written to `plans/research/` as markdown when a milestone is reached.

**Test strategy (pytest):** decoder round-trips, PM reconstruction against hand-calculated sequences (including rollover), model parity vs CuTest values, the RLS implementation vs a closed-form batch LS solution on synthetic data, event detection on synthetic step traces, and an end-to-end smoke test on a small fixture JSONL committed under `cli/tests/fixtures/`.

---

## 14. Risks & Open Questions

| Risk / question | Mitigation |
|---|---|
| H1 fails (ripple filtered by tire compliance) | Use a fixed 0.5–0.7 s window; the gains from B (RLS feed-forward) don't depend on H1 |
| Identifiability: θ wanders with collinear regressors | Directional forgetting, bounds, characterization workout, fall back to 2 params |
| Closed-loop bias in RLS | Use only gated steady windows; slow outer loop; validate in the simulator |
| BLE throughput for the per-tick stream (~145 ticks/s) | Opt-in only; pack up to 8 × u16 intervals per 20 B notification (~18 notifications/s at 30 km/h); disable FTMS extras during capture if needed |
| Flash for persisted θ (user_profile is a fixed 108 B ABI) | New pstorage block or a reserved area; **open decision** for 20.6 |
| ANT bandwidth for a diag page | Opt-in settings bit replacing one slot (e.g. a page-17 slot) only while logging; BLE Admin is primary |
| PM differences between riders/PMs (dual-sided vs single-sided; left-only doubling) | θ keyed per PM ID; single-sided PM asymmetry shows up as κ/c0 and extra stochastic error |
| Rider feel of a faster loop (ERG feels "twitchy") | Rate limiting, dwell, settings toggle (fast ERG on/off), on-bike A/B tests |
| RAM (880 B free) | RLS ~60 B, tick ring ~64 B, diag ~8 B → ~130 B total; verify each build |

---

## 15. Appendix — Derivations

### 15.1 Speed noise from timestamp quantization

With N ticks over a window measured from the first to the last tick time, `v = (N−1)/(17.39·(t_N − t_1))`. Each timestamp has an independent uniform quantization error of standard deviation σ_t = Δ/√12, with Δ = 1/2048 s. Then σ_T = √2·σ_t and σ_v/v = σ_T/T. At T = 0.5 s: σ_v/v = 0.199 ms / 0.5 s = 4.0e-4 → **3.3 mm/s at 8.33 m/s**.

### 15.2 Acceleration noise

`a = (v₂ − v₁)/T` with adjacent windows (they share one timestamp; treating them as independent gives a conservative bound): σ_a ≈ √2·σ_v/T = 9.4 mm/s². Power equivalent `M·v·σ_a = 11.2 × 8.33 × 0.0094 ≈ 0.88 W`.

### 15.3 Stroke ripple amplitude

Power balance at the drum: `M·v·dv/dt = P_rider(t) − P_load(v, x)`. With `P_rider = P̄(1 + r·sin(2πft))`, the sinusoidal part is `M·v·dv/dt = r·P̄·sin(2πft)` → `δv = r·P̄/(M·v·2πf)`. With r = 1, P̄ = 200 W, v = 8.33 m/s, f = 3 Hz: δv = 0.114 m/s. The load's own speed dependence (∂P_load/∂v ≈ 50–80 W/(m/s)) adds damping with a time constant `M·v/(∂P/∂v)` ≈ 1.2–1.9 s ≫ 1/(2πf). It therefore barely attenuates a 3 Hz ripple, but it **does** matter for slow disturbances. Tire compliance between the rear wheel and the drum is **not** modeled here (H1).

### 15.4 Sinc suppression

A boxcar of length T has `H(f) = sin(πfT)/(πfT)`. For T = (1+ε)/f₀: `|H(f₀)| = |sin(π(1+ε))|/(π(1+ε)) = sin(πε)/(π(1+ε))`. Values: ε = 0.05 → 0.045; ε = 0.10 → 0.089; ε = 0.20 → 0.156.

### 15.5 Gain-0.5 iteration count

Error after n trims (no lag, perfect inverse) = 0.5ⁿ · e₀. Within 10%: n = 4 (6.25%); within 20%: n = 3. At 3 s per trim → 9–12 s. With lag the effective gain per trim may differ (the simulator in 20.5 will quantify).
