# Master Plan: Inside Ride e-Motion

**Target Components:** `pwa/` (Data Collection & Calibration Lab), `cli/` (`irt_cli` + `irt_cli.model`), nRF51 Firmware (`firmware/emotion/`, `firmware/bootloader/`)  
**nRF51 SoftDevice:** S310 v2.0.1 (FWID `0x005D`, nRF51 SDK 7.2) — staying pinned; only S310 v3.0.0 (EOL) exists newer with no critical fixes justifying the OTA/SDK-migration risk ([SoftDevice Update Assessment](research/nrf51-softdevice-s310-update-assessment.md))

---

## Phase Progress Tracker

> Completed and irrelevant phases are periodically swept into [archived_plans.md](archived_plans.md).
>
> **Why Phase 19 & Phase 20 are interleaved:** Phase 19B (`0xF8` RTC1 flywheel tick ring + `0xF9` MMA8652FC Y-axis FIFO) and Phase 19D (standing/surge gate & conditional `P_surge`) are tightly coupled to Phase 20 (ERG ↔ PM convergence, diagnostics, digital twin, RLS `θ`, fast flywheel inner loop). Building `0xF8`/`0xF9` and `0xF6`/`0xF7` once feeds both standing-loss gating and fast ERG control without duplicate work.

### Critical Path — Power Accuracy & Ride Feel

| Done | Phase | Target | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[ ]` | **Phase 20.0 + 20.4a** — Baseline Rides & Offline Replay | Rider · `irt_cli` | 🚀 **Start now (no FW code)** | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Log `v2.9.6` baseline rides (ANT mode + PM recorded) and run offline model replay / A0 baseline metrics in `irt_cli` |
| `[ ]` | **Phase 20.1 + 20.2 + 19D-Fast** — ERG Diagnostics (`0xF6`/`0xF7`), EMA Standing Freeze Gate & PWA Logging | `irt_firmware` · `irt_pwa` | 🚀 **Next build (low risk)** | [phase-20](phases/phase-20-erg-pm-convergence.md) · [phase-19](phases/phase-19-cycling-dynamics-and-standing-loss.md) | Diag pages `0xF6`/`0xF7` (`~16 B` RAM, `~300–500 B` flash, `0` `__aeabi_d*`), bundled zero-hardware `16 B` EMA `(d2v)^2` standing freeze gate (`0xF7` byte 6 `bit4 = standing_freeze`) eliminating the 16–25 s post-standing ERG undershoot with live observability, PWA metadata/quick-markers (`Seated`/`Standing`/`Seated Grind`/`Shift`/`Cadence`/`Sprint`/`Note`), and `erg_characterization` workout |
| `[ ]` | **Phase 20.4b (A2–A9)** — Correction Model & Lag Gates (H2–H9) | `irt_cli` | 📝 Planned *(after 20.2)* | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Run A2–A9 (`τ`, BIC model selection, `θ` stability, RLS replay, thermal, hysteresis, `v_now`) — **unblocks Phase 20.6 (`RLS θ`) without waiting for `0xF8`/`0xF9`** |
| `[ ]` | **Phase 19B + 20.3** — Opt-In Raw Capture (`0xF8`/`0xF9`) | `irt_firmware` · `irt_pwa` | 📝 Planned *(after 20.2; parallel w/ 20.4b A2–A9)* | [phase-19](phases/phase-19-cycling-dynamics-and-standing-loss.md) · [phase-20](phases/phase-20-erg-pm-convergence.md) | Opt-in BLE Admin (`0xF0:0x67:0x25`, `max_len = 20`) raw streams: `0xF8` 48–64 entry RTC1 tick ring (drained in `main()`, saturating 24-bit delta) + `0xF9` MMA8652FC **50 Hz `F_READ=1`** (`CTRL_REG1 = 0xA3`, `F_SETUP = 0x50`, X-axis on `IRT_REV_2A1_H`, stack-allocated I2C/TX buffer, `CTRL_REG4 = 0x00`, non-fatal TWI). Cumulative RAM through `19B + 20.3`: `~142–174 B` (`~562–594 B` free); `~21–24 notify/s` drop-on-full. *(19A PWA gear estimator already shipped.)* |
| `[ ]` | **Phase 19D + 20.4b (A1/A10/A11)** — Standing Accel Separator, `P_surge` & Ripple PSD (H1) | `irt_cli` | 📝 Planned *(after 19B + 20.3)* | [phase-19](phases/phase-19-cycling-dynamics-and-standing-loss.md) · [phase-20](phases/phase-20-erg-pm-convergence.md) | Offline CLI standing/grind separator (`a_surge,rms` + `rms(d2v)`), conditional `P_surge(a_surge,rms)` validation ([Dec 30 Report](research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md)), plus A1/A10/A11 (decides H1 stroke-sync vs fixed window for Phase 20.7) |
| `[ ]` | **Phase 20.5** — Digital Twin / Controller Simulator | `irt_cli` | 📝 Planned *(parallel after 20.4a)* | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Offline controller tuning and regression simulation before risking on-bike rides (depends only on `20.4a`, runs in parallel with `20.1–20.4b` and `19B`) |
| `[ ]` | **Phase 20.6 (+ 19D Accel Upgrade)** — Structured RLS `θ` & Persistence | `irt_firmware` | 📝 Planned *(after 20.4b H3/H5 pass)* | [phase-20](phases/phase-20-erg-pm-convergence.md) · [phase-19](phases/phase-19-cycling-dynamics-and-standing-loss.md) | Replace RAM-only scalar `m_pm_offset_watts` with persisted per-PM `θ` (stack-buffered multi-PM flash I/O + `~40 B` active `θ`/`P[6]`, `+ v_now` fix, gated by `19D-Fast` EMA standing gate; optionally upgrade gate with `19D` accel / `P_surge` after `19D` offline validation). Post-`20.6`/`20.7` RAM gate: `≥ 500 B` free |
| `[ ]` | **Phase 20.7 + 20.8** — Fast 4 Hz Flywheel Inner Loop & Release Verification | `irt_firmware` · `irt_pwa` · `irt_cli` | 📝 Planned *(after 20.4b H1 + 20.5 + 20.6)* | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Fast flywheel inner loop (stroke-sync averaging gated on H1), acceptance verification (T5 settle ≤ 3 s, 3 s RMSE ≤ 4 W, ≥ 80% within ±5 W), and PWA ERG-quality view ([Research](research/erg-pm-model-convergence.md)) |

### Supporting / Parallel Tracks

| Done | Phase | Target Version | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[ ]` | **Phase 12 (In progress)** — Hosted Calibration Analysis API | TBD | 🚧 In progress | [phase-12-hosted-calibration-api.md](phases/phase-12-hosted-calibration-api.md) | Wrap `irt-cli[analysis]` (`irt_cli.model`, formerly `python/model_v2/`) as a REST API (e.g., Cloud Run) callable from the PWA |
| `[ ]` | **Phase 14** — Single-Source Docs, Deep-Linking & Mono-Repo CI | Post-`v2.1.4` | 📝 Planned | [phase-14-single-source-docs-and-ci.md](phases/phase-14-single-source-docs-and-ci.md) | Extract `docs/reference/{settings,model_params}.json`, `scripts/gen-docs.mjs` → `docs/settings-reference.md`, PWA `#settings`/`#model` deep links, doc links, `.github/workflows/ci.yml`, and web-sized hardware photos *(promoted from Phase 7)* |
| `[ ]` | **Phase 21** — Raspberry Pi 1 Model B HIL Ride-Replay Rig (Optical Ticks + Synced ANT+ PM) | `irt_cli` (`hil`) · Bench Pi 1B | 📝 Planned | [phase-21-pi1b-hil-ride-replay.md](phases/phase-21-pi1b-hil-ride-replay.md) | Headless Pi 1B (`armhf`, rev-independent 26-pin `GPIO 17`/`18`) running **Python 3 + `pigpiod` DMA + `openant`**. Replays `.jsonl` (ANT/BLE) & `.csv` logs in sync: open-drain `PIN_FLYWHEEL` ticks + single-stick dual-channel ANT+ (Ch 0 TX Bike Power `0x0B` @ `4.00 Hz` + optional Ch 1 RX FE-C `0x11`) + optional `PIN_SERVO_SIGNAL` PWM capture; zero firmware changes ([Assessment](research/flywheel-tick-hil-simulator-assessment.md)) |

### Optional / Deferred Research

| Done | Phase | Target | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[ ]` | **Phase 19C / 19E (Optional)** — Roller Stability Score & Pedal Smoothness | `irt_pwa` (→ FW) | 💡 Future *(via 19B data)* | [phase-19-cycling-dynamics-and-standing-loss.md](phases/phase-19-cycling-dynamics-and-standing-loss.md) | Band-limited fore-aft surge RMS smoothness (**19C**) and intra-stroke power smoothness from `0xF8` (**19E**). *19F dropped (superseded by Phase 20.7).* |
| `[ ]` | **Phase 23 (Deferred Research)** — `C3` Skin-Effect Eddy-Current Kernel (`α = 0.75`, `sqrtf`) | `irt_firmware` · `irt_pwa` · `irt_cli` | 💡 Deferred *(evaluate with Phase 20)* | [Phase 13D §5](research/phase-13d-small-mag-dec29-validation-and-refit.md#5-cross-dataset-k_drag--0015728-refit-c1-shipped-in-v292-vs-future-c3) | Optional future upgrade from Pure Smythe `α = 1.0` (`C1`) to `v^1.5` skin-effect `α = 0.75` (`sqrtf`): lowered 6-session small-magnet RMSE `4.23 → 3.91 W` (`4.46 → 3.96 W` Mag-ON) and flattened the `7–11 mph` low-speed climb residual from `-6.5 W` to `±0.5 W`; deferred until evaluated alongside Phase 20 and cross-checked on large magnets |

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
