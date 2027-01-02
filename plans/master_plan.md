# Master Plan: Inside Ride e-Motion

**Target Components:** `pwa/` (Data Collection & Calibration Lab), `cli/` (`irt_cli` + `irt_cli.model`), nRF51 Firmware (`firmware/emotion/`, `firmware/bootloader/`)  
**nRF51 SoftDevice:** S310 v2.0.1 (FWID `0x005D`, nRF51 SDK 7.2) — staying pinned; only S310 v3.0.0 (EOL) exists newer with no critical fixes justifying the OTA/SDK-migration risk ([SoftDevice Update Assessment](research/nrf51-softdevice-s310-update-assessment.md))

---

## Phase Progress Tracker

> Completed and irrelevant phases are periodically swept into [archived_plans.md](archived_plans.md).
>
> **Order of work (Observe First → Validate → Simulate → Control):** Phase 19 (standing/surge dynamics) and Phase 20 (ERG ↔ PM convergence) share the same raw telemetry (`0xF6`–`0xF9`). We ship observe-only telemetry and live PWA standing validation first with **zero firmware control changes**, validate on real rides, simulate offline, and only then enable firmware control updates.

### Critical Path — Power Accuracy & Ride Feel

| Done | Phase | Target | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[ ]` | **Phase 19B + 20.1–20.3 + 20.4a** — Observe-Only Telemetry, Live Standing Pill & Offline Replay | `irt_firmware` · `irt_pwa` · `irt_cli` | 🚧 In progress | [phase-19](phases/phase-19-cycling-dynamics-and-standing-loss.md) · [phase-20](phases/phase-20-erg-pm-convergence.md) | Zero control changes: stream ERG diag (`0xF6`/`0xF7`), ticks (`0xF8`), and accel (`0xF9`); validate standing live in PWA + CLI baseline. |
| `[ ]` | **Phase 20.0 + 19D + 20.4b** — Live Validation Rides & Offline Model/Standing Analysis | Rider · `irt_cli` | 📝 Next after build | [phase-19](phases/phase-19-cycling-dynamics-and-standing-loss.md) · [phase-20](phases/phase-20-erg-pm-convergence.md) · [Dec 31 Analysis](research/dec31-pixel10-cloud-ride-analysis-and-remediation-plan.md) | Collect labeled rides using the tap-if-not-standing pill; prove standing/grind separation (`19D`) and model/lag/ripple gates (`A1–A11`). |
| `[ ]` | **Dec 31 Cloud Ride Remediation (Phases A–D)** — Cloud Race, `0xF9` Band-Pass & `v2.10.2` Hardening | `irt_pwa` · `irt_cloud` · `irt_firmware` | 🧪 Deployed & `#62350` ridden *(crash reproduced)* | [Dec 31 Plan](research/dec31-pixel10-cloud-ride-analysis-and-remediation-plan.md) | Phases A–C live on `irt-emotion.cloud.run`; `v2.10.2` released (`244/244` CuTest, `57,464 B`, `576 B` free RAM). `#62350` Jan 01 ride reproduced the same `src\rem.c:1014` (`0xBEEF`) crash with `0xF9` active — follow-ups tracked in `v2.10.3` below. |
| `[ ]` | **`v2.10.3` Stability & Telemetry Reliability** — `src\rem.c:1014` Crash, `0xFA` + `pc`, Distance/Temp Fixes & HPF Sleep | `irt_firmware` · `irt_pwa` | 📝 Planned *(not implemented)* | [Jan 01 Analysis](research/jan01-62350-rem-c-1014-crash-analysis-and-plan.md) · [Dec 31 Plan](research/dec31-pixel10-cloud-ride-analysis-and-remediation-plan.md) | Verified `v2.10.3` is not yet implemented (latest tag `2.10.2`, `a8a072ea`). Scope: (1) audit/decouple `0xF9` TWI1/PPI polling & soak `src\rem.c:1014`; (2) capture `pc` in `.NoInit` `RAM2` + auto-request `0xFA` on `hasErrorReset` (BLE & ANT+); (3) fix `speed_distance_get()` `+72 m` rollover & boot `temperature_read()` retry; (4) switch normal/restore wake-on-motion to HPF `TRANSIENT`. |
| `[ ]` | **Phase 20.5** — Digital Twin / Controller Simulator | `irt_cli` | 📝 Planned | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Simulate controller and standing-gate changes offline against recorded rides before touching firmware control. |
| `[ ]` | **Phase 20.6 + 19D (FW)** — Validated Standing Gate & Persisted RLS `θ` | `irt_firmware` | 📝 Planned | [phase-20](phases/phase-20-erg-pm-convergence.md) · [phase-19](phases/phase-19-cycling-dynamics-and-standing-loss.md) | Enable proven standing freeze gate (and conditional `P_surge`), persisted per-PM `θ`, and `v_now` fix (`≥ 500 B` free RAM). |
| `[ ]` | **Phase 20.7 + 20.8** — Fast 4 Hz Flywheel Inner Loop & Release | `irt_firmware` · `irt_pwa` · `irt_cli` | 📝 Planned | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Add 4 Hz inner loop, verify A/B ride targets (settle ≤ 3 s, RMSE ≤ 4 W, ≥ 80% in ±5 W), and release. |

### Supporting / Parallel Tracks

| Done | Phase | Target Version | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[ ]` | **Phase 12 (In progress)** — Hosted Calibration Analysis API | TBD | 🚧 In progress | [phase-12-hosted-calibration-api.md](phases/phase-12-hosted-calibration-api.md) | Expose `irt_cli.model` calibration analysis as a hosted REST API callable from the PWA. |
| `[ ]` | **Phase 14** — Single-Source Docs, Deep-Linking & Mono-Repo CI | Post-`v2.1.4` | 📝 Planned | [phase-14-single-source-docs-and-ci.md](phases/phase-14-single-source-docs-and-ci.md) | Generate docs from single-source JSON specs, add PWA deep links, and enable mono-repo CI. |
| `[ ]` | **Phase 21** — Raspberry Pi 1 Model B HIL Ride-Replay Rig | `irt_cli` (`hil`) · Bench Pi 1B | 📝 Planned | [phase-21-pi1b-hil-ride-replay.md](phases/phase-21-pi1b-hil-ride-replay.md) | Replay recorded rides via synced optical ticks and ANT+ PM on a bench Pi 1B with zero firmware changes ([Assessment](research/flywheel-tick-hil-simulator-assessment.md)). |

### Optional / Deferred Research

| Done | Phase | Target | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[ ]` | **Phase 19C / 19E (Optional)** — Roller Stability Score & Pedal Smoothness | `irt_pwa` (→ FW) | 💡 Future *(via 19B data)* | [phase-19-cycling-dynamics-and-standing-loss.md](phases/phase-19-cycling-dynamics-and-standing-loss.md) | Compute fore-aft roller stability (`19C`) and intra-stroke pedal smoothness (`19E`) from `19B` streams. *(19F dropped; superseded by 20.7.)* |
| `[ ]` | **Phase 23 (Deferred Research)** — `C3` Skin-Effect Eddy-Current Kernel (`α = 0.75`) | `irt_firmware` · `irt_pwa` · `irt_cli` | 💡 Deferred *(evaluate with Phase 20)* | [Phase 13D §5](research/phase-13d-small-mag-dec29-validation-and-refit.md#5-cross-dataset-k_drag--0015728-refit-c1-shipped-in-v292-vs-future-c3) | Optional `α = 0.75` eddy-current kernel lowering small-magnet RMSE to `3.91 W`; evaluate alongside Phase 20 and large magnets. |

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
  - [Dec 31 Ride Analysis — Pixel 10 BLE + Zwift ANT+, Cloud Streaming, `0xF9` FFT & Remediation Plan](research/dec31-pixel10-cloud-ride-analysis-and-remediation-plan.md)
  - [Jan 01 Ride Analysis — `#62350` `v2.10.2` `src\rem.c:1014` Crash, Distance/Temp Bugs & `v2.10.3` Fix Plan](research/jan01-62350-rem-c-1014-crash-analysis-and-plan.md)
  - [Cycling Dynamics, Gear Detection & Shift Signals (Phase 19 research)](research/cycling-dynamics-and-gear-detection.md)
  - [ERG ↔ Power-Meter Model Convergence (Phase 20 research)](research/erg-pm-model-convergence.md)
  - [Flywheel Tick HIL Simulator Assessment (Phase 21 research)](research/flywheel-tick-hil-simulator-assessment.md)
  - [Phase 22 — S310 RF Link Budget, ANT+ TX Power & RSSI Telemetry](research/phase-22-s310-rf-link-budget-and-ant-tx-power.md)
