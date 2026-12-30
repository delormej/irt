# Master Plan: Inside Ride e-Motion Eddy-Current Power & Resistance Model Revamp

**Current Milestone:** **Phase 13 (13A / 13B / 13C, `v2.6.1`)** complete — next up: **Phase 18** / **Phase 14**  
**Target Components:** `pwa/` (Data Collection & Calibration Lab), `cli/` (`irt_cli` + `irt_cli.model`), nRF51 Firmware (`firmware/emotion/`, `firmware/bootloader/`)  
**nRF51 SoftDevice:** S310 v2.0.1 (FWID `0x005D`, nRF51 SDK 7.2) — staying pinned; only S310 v3.0.0 (EOL) exists newer with no critical fixes justifying the OTA/SDK-migration risk ([SoftDevice Update Assessment](research/nrf51-softdevice-s310-update-assessment.md))

---

## Objective

Replace the legacy Inside Ride e-Motion firmware power/resistance model (linear-in-speed with negative y-intercept, two interpolated 3rd-order polynomials in servo position, Cardano cubic root solver, additive gap offset bug, no rotational inertia, and no thermal compensation) with a **simpler, physically grounded, and empirically validated model**:

$$\begin{aligned}
P_{\text{base}}(v) &= \bigl(K_{\text{drag}}\, v^2 + F_{\text{rr}}\bigr)\, v \\
P_{\text{mag}}(x, v, T) &= k_{\text{gap}} \cdot A(x) \cdot \frac{v^2}{\bigl(v_{\text{pk}}(T)^2 + v^2\bigr)^\alpha} \\
P_{\text{accel}}(v_k, v_{k-1}, \Delta t) &= \frac{1}{2}\, M_{\text{eff}}\, \frac{v_k^2 - v_{k-1}^2}{\Delta t} \\
P_{\text{total}} &= \max\!\Bigl(0,\; P_{\text{base}}(v_k) + P_{\text{mag}}(x, v_k, T) + P_{\text{accel}}\Bigr)
\end{aligned}$$

With 1-state virtual drum thermal tracking (validated in Phase 2 & 2B):

$$\frac{d(\Delta T)}{dt} = \frac{P_{\text{mag}} - (h_0 + h_1 v)\,\Delta T}{C_{\text{drum}}}, \qquad v_{\text{pk}}(T) = v_{\text{pk},0}\,\bigl(1 + \alpha_{\text{Al}}\,\Delta T\bigr)$$

---

## Phase Progress Tracker

> Completed and irrelevant phases are periodically swept into [archived_plans.md](archived_plans.md).

| Done | Phase | Target Version | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[ ]` | **Phase 12 (Future)** — Hosted Calibration Analysis API | TBD | 💡 Idea | [phase-12-hosted-calibration-api.md](phases/phase-12-hosted-calibration-api.md) | Wrap `irt-cli[analysis]` (`irt_cli.model`, formerly `python/model_v2/`) as a REST API (e.g., Cloud Run) callable from the PWA |
| `[ ]` | **Phase 14** — Single-Source Docs, Deep-Linking & Mono-Repo CI | Post-`v2.1.4` | 📝 Planned | [phase-14-single-source-docs-and-ci.md](phases/phase-14-single-source-docs-and-ci.md) | Extract `docs/reference/{settings,model_params}.json`, `scripts/gen-docs.mjs` → `docs/settings-reference.md`, PWA `#settings`/`#model` deep links, doc links, `.github/workflows/ci.yml`, and web-sized hardware photos *(promoted from Phase 7)* |
| `[ ]` | **Phase 19 (Optional)** — Cycling Dynamics & Gear Insights | `irt_pwa` (19A); FW later | 💡 Idea *(nice-to-have)* | [phase-19-optional-cycling-dynamics-enhancements.md](phases/phase-19-optional-cycling-dynamics-enhancements.md) | Ranked by usefulness × ease: **19A** PWA-only real gear ratio / gear ID / shift & time-in-gear stats (speed × crank cadence, self-calibrated `C_wheel`, ~1 s shift latency) recommended first; later 19B opt-in accel + flywheel-tick capture stream → 19C roller stability score, 19D seated/standing, 19E pedal smoothness (PCB floats with frame ✅); 19F shift feed-forward dropped in favor of a future flywheel-only fast-ERG loop; prerequisite: external cadence source (BLE PM; optional CSC `0x1816`); Zwift virtual shifting out of scope ([Research](research/cycling-dynamics-and-gear-detection.md)) |
| `[ ]` | **Phase 20** — ERG ↔ Power-Meter Model Convergence & Fast Flywheel ERG | `irt_firmware` · `irt_pwa` · `irt_cli` | 📝 Planned *(20.0 ride logging starts now — no code)* | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Bold goal: PM reading on the ERG target as fast/close as rider stochasticity allows. Flywheel = fast sensor, PM = slow truth tuning a persisted per-PM θ (replaces the RAM-only scalar `m_pm_offset_watts`, which can't fit the zone-dependent bias). P0: log `v2.9.0` baseline rides (ANT mode + PM recorded) + offline replay/baseline (`irt_cli`); P1: PWA metadata + `erg_characterization` workout, FW diag pages `0xF6`/`0xF7`, per-tick flywheel capture (shared with 19B), hypothesis analyses H1–H11; P2: digital twin + structured RLS θ; P3: fast 4 Hz flywheel inner loop (stroke-sync averaging gated on H1). Targets: T5 settle ≤ 3 s, 3 s RMSE ≤ 4 W, ≥ 80% within ±5 W ([Research](research/erg-pm-model-convergence.md)) |
| `[ ]` | **Phase 21** — Raspberry Pi 1 Model B HIL Ride-Replay Rig (Optical Ticks + Synced ANT+ PM) | `irt_cli` (`hil`) · Bench Pi 1B | 📝 Planned | [phase-21-pi1b-hil-ride-replay.md](phases/phase-21-pi1b-hil-ride-replay.md) | Headless Pi 1B (`armhf`, rev-independent 26-pin `GPIO 17`/`18`) running **Python 3 + `pigpiod` DMA + `openant`** (chosen over Go: DMA & ANT+ stick crystal already handle real-time pacing, reuses `irt_cli` & `openant`). Replays `.jsonl` (ANT/BLE) & `.csv` logs in sync: open-drain `PIN_FLYWHEEL` ticks (`Schottky` diode, double-buffered `wave_chain`) + single-stick dual-channel ANT+ (Ch 0 TX Bike Power `0x0B` @ `4.00 Hz` + optional Ch 1 RX FE-C `0x11`) + optional `PIN_SERVO_SIGNAL` PWM capture (`±1–5 µs`); zero firmware changes ([Assessment](research/flywheel-tick-hil-simulator-assessment.md)) |
| `[ ]` | **Phase 23 (Deferred Research)** — `C3` Skin-Effect Eddy-Current Kernel (`α = 0.75`, `sqrtf`) | `irt_firmware` · `irt_pwa` · `irt_cli` | 💡 Deferred *(evaluate with Phase 20)* | [Phase 13D §5](research/phase-13d-small-mag-dec29-validation-and-refit.md#5-cross-dataset-k_drag--0015728-refit-c1-shipped-in-v292-vs-future-c3) | Optional future upgrade from Pure Smythe `α = 1.0` (`C1`) to `v^1.5` skin-effect `α = 0.75` (`sqrtf`): lowered 6-session small-magnet RMSE `4.23 → 3.91 W` (`4.46 → 3.96 W` Mag-ON) and flattened the `7–11 mph` low-speed climb residual from `-6.5 W` to `±0.5 W`; deferred to keep `v2.9.2+` low-risk until evaluated alongside Phase 20 and cross-checked on large magnets |

---

## Locked Physics Parameters (Reference)

- **Base drag:** `K_drag = 0.015728` N·s²/m², `F_rr = 15.018` N (field-calibrated per tire/bike in Phase 6)
- **Effective rotational inertia:** `ROLLER_INERTIA_KG = 11.2f` kg (fixed hardware constant)
- **Eddy-current curve (Pure Smythe `α = 1.0`; `v_pk0` is ROM-only in `v2.9.4+`, no longer stored in flash or Page `0xF5`):**
  - **Large (30 mm):** `v_pk0 = 7.195` m/s (`16.09 mph`), 33-point monotonic `uint16_t` LUT `MAG_LUT_A10[33]` (`800..1600`, step `25`, `5997..0` ×10), Mag-ON `1100` target `1140 ms`
  - **Small (17×10 mm, `v2.9.2`):** `v_pk0 = 9.790` m/s (`21.90 mph`), 33-point monotonic `uint16_t` LUT `MAG_LUT_SMALL_A10[33]` (`800..1600`, step `25`, `5245..0` ×10, zero inner-rim droop to `800`), Mag-ON `1100` target `1670 ms`
- **Per-unit calibration:** Multiplicative `k_gap` (default `1.00`) paired with mechanical `servo_offset` (`ACTUAL_SERVO_POS`)
- **Virtual drum thermal ODE:** `C_drum = 2383.0f` J/K, `h0 = 1.14f` W/K, `h1 = 0.504f` W/(K·m/s), `alpha_Al = 0.0040f` /K

---

## Interactive Guides & Reference (PWA — Single Source of Truth)

To avoid duplicating calibration/settings documentation and interactive model logic across Markdown and code, the canonical interactive references live in the PWA (usable in any browser with no hardware attached):

- **Live PWA:** [https://delormej.github.io/irt/](https://delormej.github.io/irt/) *(enable GitHub Pages on `delormej/irt` once pushed; previously `delormej.github.io/irt-pwa/`)*
  - **Settings Reference** (calibration fields, FE-C pages, flash/ABI semantics, tuning guidance) — source: `pwa/src/components/SettingsReferenceCard.tsx`
  - **Model Explorer** (interactive servo-position, speed, eddy-current, inertia & thermal curves) — source: `pwa/src/components/ServoModelExplorerView.tsx` & `pwa/src/model/magnetServoModel.ts` (design notes: [magnet-servo-model-explorer.md](research/magnet-servo-model-explorer.md))

---

## Audits & Research Reports

- **Audits:**
  - [Phase 3 Audit Report](audits/phase-3-audit.md)
  - [Phase 8 Audit Report](audits/phase-8-audit.md)
  - [Phase 9 Audit Report](audits/phase-9-audit.md)
  - [Phase 10A Audit Report](audits/phase-10-audit.md)
  - [Phase 10B Audit Report](audits/phase-10b-audit.md)
- **Research & Explorations:**
  - [Eddy-Current Power Model Report](research/eddy-current-power-model-report.md)
  - [Historical 2014 Corpus Validation Report](research/historical-2014-corpus-validation-report.md)
  - [Magnet Servo Model Explorer](research/magnet-servo-model-explorer.md)
  - [nRF51 SoftDevice (S310) Update Assessment](research/nrf51-softdevice-s310-update-assessment.md)
  - [PWA JSON & Standard Workout Player Plan](research/pwa-workout-player.md)
  - [Phase 5 On-Bike Verification Ride Report (`v2.0.2`)](research/v2-0-2-verification-ride-report.md)
  - [Phase 13B Pre-Sweep Small-Magnet Ride Analysis (`v2.4.0`)](research/phase-13b-small-mag-ride-analysis.md)
  - [Phase 13B Small-Magnet Sweep Analysis (`v2.6.0`)](research/phase-13b-small-mag-sweep-analysis.md)
  - [Phase 13D Small-Magnet Dec 29 Validation & Refit (`v2.9.2`)](research/phase-13d-small-mag-dec29-validation-and-refit.md)
  - [Dec 30 Ride Analysis — `v2.9.2` Validation, `2s` vs `3s` ERG, Crash Forensics & Standing Loss](research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md)
  - [Cycling Dynamics, Gear Detection & Shift Signals (Phase 19 research)](research/cycling-dynamics-and-gear-detection.md)
  - [ERG ↔ Power-Meter Model Convergence (Phase 20 research)](research/erg-pm-model-convergence.md)
  - [Flywheel Tick HIL Simulator Assessment (Phase 21 research)](research/flywheel-tick-hil-simulator-assessment.md)
  - [Phase 22 — S310 RF Link Budget, ANT+ TX Power & RSSI Telemetry](research/phase-22-s310-rf-link-budget-and-ant-tx-power.md)
