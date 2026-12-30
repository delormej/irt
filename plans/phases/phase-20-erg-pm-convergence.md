# Phase 20 — ERG ↔ Power-Meter Model Convergence & Fast Flywheel ERG

**Status:** 🚧 **In Progress (Observe-First: Step 1 = `19B + 20.1–20.3 + 20.4a`)** · Aligned with the [Master Plan Critical Path](../master_plan.md#critical-path--power-accuracy--ride-feel) · **Baseline:** `v2.9.6`
**Research:** [ERG ↔ PM Model Convergence — Research Report](../research/erg-pm-model-convergence.md) · [Dec 30 `v2.9.2` Validation, `2s` vs `3s` ERG & Standing Loss (`+24 W`)](../research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md)
**Related:** [Phase 19 Cycling Dynamics & Standing Loss Gating](phase-19-cycling-dynamics-and-standing-loss.md) (**Step 1 Observe-Only:** `19B` `0xF8`/`0xF9` + PWA Live Standing Validation Pill + observe-only `0xF7` byte 6 `bit4` ship FIRST with `20.1–20.3`; **Step 2:** live validation rides + `19D` offline CLI separator/`P_surge` with `20.0 + 20.4b`; **Step 4:** validated `19D` FW standing freeze gate & conditional `P_surge` enabled with `20.6`) · [Flywheel tick HIL simulator assessment](../research/flywheel-tick-hil-simulator-assessment.md)

> [!IMPORTANT]
> **Goal:** when a power meter is paired, keep the **PM reading on the ERG target** as closely and quickly as rider stochasticity allows.
> **Strategy:** the **flywheel is the fast sensor**. The **PM is slow ground truth** that tunes a small set of model parameters θ, which are persisted per PM.
> **Order of work (Observe First → Validate → Simulate → Control):** ship observe-only telemetry + live PWA standing pill + CLI baseline replay (`19B + 20.1–20.3 + 20.4a`, **zero firmware control changes**) → ride & validate (`20.0 + 19D + 20.4b`) → simulate (`20.5`) → enable validated standing gate & persisted RLS `θ` (`20.6 + 19D FW`) → fast 4 Hz inner loop & release (`20.7 + 20.8`).

---

## 1. Priority Summary

| Stage | Sub-phase | Owner | Status | Output |
|---|---|---|---|---|
| **1 — Observe-Only Build** | **20.2 Firmware diagnostics (`0xF6`/`0xF7`, observe-only `bit4`)** | FW + PWA | 🚧 In progress | Internal ERG view + observe-only standing flag (zero control change) |
| **1 — Observe-Only Build** | **20.3 + 19B Raw capture stream (`0xF8` ticks + `0xF9` accel)** | FW + PWA | 🚧 In progress | Shared opt-in `0xF8` tick ring + `0xF9` 50 Hz accel FIFO over BLE Admin |
| **1 — Observe-Only Build** | **20.1 PWA logging, Live Standing Pill & `erg_characterization`** | `irt_pwa` | 🚧 In progress | Metadata, `"Standing? — Tap if NOT standing"` pill, quick markers, workout |
| **1 — Observe-Only Build** | **20.4a Offline ingest + model replay + A0 baseline** | `irt_cli` | 🚧 In progress | Baseline report on existing `v2.9.6` + new rides |
| **2 — Live Rides & Analysis** | **20.0 Live validation rides** | Rider | 📝 Next after build | Labeled rides with `0xF6`–`0xF9` + tap-if-not-standing pill *(can also log baseline rides on `v2.9.6` anytime)* |
| **2 — Live Rides & Analysis** | **20.4b + 19D Offline analyses (`A1–A11` + standing/grind)** | `irt_cli` | 📝 Next after build | Hypothesis gates (`H1–H11`), standing/grind separator & `P_surge` gate |
| **3 — Simulate** | **20.5 Digital twin / controller simulator** | `irt_cli` | 📝 Planned | Simulate controller & standing-gate changes offline before editing FW control |
| **4 — Control Update** | **20.6 + 19D (FW) Validated standing gate & persisted RLS `θ`** | `irt_firmware` | 📝 Planned | Enable proven standing freeze gate (+ conditional `P_surge`), persisted per-PM `θ`, `v_now` fix |
| **5 — Fast Loop & Release** | **20.7 + 20.8 Fast 4 Hz flywheel inner loop & release** | All | 📝 Planned | 4 Hz inner loop, A/B ride verification vs §9, PWA ERG-quality view, release |

```mermaid
flowchart TD
    S1["Step 1: Observe-Only Build (Zero Control Changes)\n19B (0xF8/0xF9) + 20.1 (PWA & Standing Pill) + 20.2 (0xF6/0xF7) + 20.3 + 20.4a"] --> S2["Step 2: Live Validation Rides & Offline Analysis\n20.0 (Labeled Rides) + 19D (Standing/Grind) + 20.4b (A1–A11)"]
    S2 --> S3["Step 3: Digital Twin / Controller Simulator\n20.5 (Offline Tuning & Regression vs Recorded Rides)"]
    S2 -->|"H3–H5 + 19D gates pass"| S4["Step 4: Validated Standing Gate & Persisted RLS θ\n20.6 + 19D (FW) + v_now Fix"]
    S3 --> S4
    S2 -->|"H1 decides stroke-sync vs fixed window"| S5["Step 5: Fast 4 Hz Inner Loop & Release\n20.7 + 20.8 (A/B Verification vs §9)"]
    S3 --> S5
    S4 --> S5
```

---

## 2. Sub-Phase 20.0 — Ride-Logging Protocol (Step 2 — after Observe-Only Build; baseline rides optional now)

Purpose: collect labeled validation rides with full `0xF6`–`0xF9` telemetry and the PWA Live Standing Validation Pill right after Step 1 lands (and optionally record `v2.9.6` baseline rides beforehand with what the firmware and PWA already log).

### 2.1 Setup (once)

1. **PWA in ANT mode** with an ANT+ USB stick (Chrome/Edge desktop, WebUSB). ANT mode records the roller's FE-C pages **and** the PM's ANT+ broadcast in the same `.jsonl` (`src: trainer` / `src: power_meter`).
2. **Pair the PM to the roller** using the *Power Meter ANT+ ID* setting, so the firmware runs the closed loop. Check that the `0xF1` PM-paired bit is set and that the roller's displayed power equals the PM.
3. Make sure the PWA also receives the **PM's ANT channel**. This is a separate channel from the roller's: the PM broadcasts and both receivers can listen.
4. Leave `power_adjust_seconds` = 3 and `power_average_seconds` = 3 (defaults) for baseline rides, unless an A/B ride is planned (log the change).
5. **Zero-offset (calibrate) the PM** before each ride and note it in the metadata.

> [!TIP]
> **BLE mode is OK too** when ANT isn't available. The BLE recorder logs the trainer GATT link (FTMS + Admin `0xF1` at 1 Hz) and the **secondary BLE PM's CPS notifications** ([useTrainerDevice.ts](../../pwa/src/hooks/useTrainerDevice.ts#L499-L502)). However, the roller's *closed loop* always uses the PM over ANT+. Make sure the PM is dual-protocol and paired to the roller by ANT ID.

### 2.2 Ride types (in priority order)

| # | Ride | How | Why | Frequency |
|---|---|---|---|---|
| R1 | **ERG PM check** | Workout `erg_pm_paired_check.json` (150 → 220 → 275 → 140 W, 90 s each; auto-records) after a 10 min warm-up | Step settle/overshoot baseline (A0); κ vs c0 (§6.4) | Every session, first |
| R2 | **Cadence sweep at a fixed target** | Free ERG at 200 W: 5 min steady at 85 rpm, then 60 s blocks at 70 / 80 / 90 / 100 / 85 rpm (same gear), then repeat with a gear change instead of a cadence change. **Add a marker** at each change. | Disturbance recovery baseline; separates δF·v from κ·P_mag; H8 | ≥ 2 sessions |
| R3 | **Everyday / Zwift rides (passive)** | Zwift controls the roller over BLE; the PWA in ANT mode on the same PC/another PC with an ANT stick just **records** (no control). ERG target visible in `0xF1`. | Volume and diversity; θ stability (H4); rider floor (H9) | Every ride |
| R4 | **Thermal block** | `thermal_soak.json` or 20 min steady ERG at 250 W | H6 thermal residual | 1–2 sessions |
| R5 | **Mag-OFF / coast segments** | 2 × 60 s in Basic 0% / Mag-OFF at 2 speeds | c0, δF alone | Included at the end of R1/R2 |
| R6 | **Sprints** | `sprints.json` | Inertia M check (H11); gate robustness | Occasionally |

### 2.3 Metadata checklist (until 20.1 adds a form)

Add as a marker at session start (or a sidecar `.md` with the same base filename):

- Bike, tire model, **tire pressure**, rider weight
- **PM model, ANT ID, firmware, single/dual-sided**, zero-offset done (y/n)
- Roller firmware version, magnet type (large/small), `servo_offset`, `k_gap` (from `0xF5`), spin-down result
- Room temperature, ride start drum temperature (from `0xF1`)
- `power_adjust_seconds`, `power_average_seconds`, smoothing steps
- Controller: PWA workout / Zwift (ERG or SIM) / other

### 2.4 Known limits of 20.0 data (fixed later)

- Roller-side fields only arrive at ~1 Hz (page interleave), so step timing is ±0.5 s.
- No model watts, offset or gate visibility. Reconstructed offline by replay (20.4a), fixed by 20.2.
- No per-tick data, so H1 can't be tested yet (20.3).
- File naming: keep the recorder's default `irt-ant-log-<date>_<time>.jsonl` and copy the files to `data/bench_2026/phase20/` (gitignored; add a `data/README.md` entry).

**Done when:** ≥ 3 R1 sessions, ≥ 2 R2 sessions, ≥ 5 R3 rides recorded with metadata, and the A0 baseline report generated.

---

## 3. Sub-Phase 20.1 — PWA Logging Upgrades (P1)

| Item | Detail | Tests |
|---|---|---|
| **Ride metadata form** | Fields from §2.3 saved in the session `meta` record (`SessionMetadata` in [antRecorder.ts](../../pwa/src/ant/antRecorder.ts)); remembered between rides (localStorage) and included in settings backup | Vitest: metadata serialized into `session_start`/`meta` |
| **Auto-record toggle** | "Always record rides" setting: starts the recorder when ERG/SIM starts or the trainer connects; streams to disk (File System Access API) or memory fallback | Vitest: start/stop state machine |
| **Live Standing Validation Pill** | Prominent Live Ride pop-up pill (`"Standing? — Tap if NOT standing"` + live `a_surge,rms`, `d2v`, cadence, duration); **no tap = implicit confirm**, **tap = `rejected_not_standing`** logged as `standing_validation` `.jsonl` marker (see [Phase 19 §4](phase-19-cycling-dynamics-and-standing-loss.md#4-pwa-live-standing-validation-pill--recording-upgrades-slice-2)) | Vitest: pill trigger, implicit confirm, tap-to-reject marker |
| **Quick markers** | Ride-view buttons: *Seated*, *Standing*, *Seated Grind*, *Cadence change*, *Shift*, *Sprint*, *Note* (unified with Phase 19 §4). Phase 19A `shift_event` markers are already emitted ([App.tsx](../../pwa/src/App.tsx)). | Vitest: marker records |
| **`erg_characterization.json` workout** | ~45 min, `autoRecordAntLog: true`: warm-up 10 min; **ERG steps at a fixed cadence** 150 → 200 → 250 → 200 → 300 → 150 W (60 s each, ±50/±100 W); **cadence sweep at 200 W** (70/80/90/100 rpm, 60 s); **gear-change block at 200 W** (4 × shifts, 45 s each); **10 min steady 250 W** (thermal); **Mag-OFF 2 × 60 s** at 2 speeds; cool-down | Schema validation test (`workoutSchema.ts`) + manifest entry |
| **Decode `0xF6`/`0xF7`** | Decoder + live "ERG diagnostics" panel (model W, PM avg used, offset/θ, gate flags, observe-only `bit4` standing flag) | Vitest decode vectors shared with CuTest |
| **Raw `0xF8`/`0xF9` stream recording** | Record Admin tick (`0xF8`) and accel (`0xF9`) notifications into the BLE `.jsonl` (raw hex, decoded lazily offline) | Vitest: recorder throughput (~24 notifications/s) |

---

## 4. Sub-Phase 20.2 — Firmware Diagnostics Pages (P1, small)

Make the firmware's internal ERG view observable. **No control behavior changes.**

### 4.1 Page `0xF6` — ERG/PM loop state (8 bytes)

| Byte | Field | Encoding |
|---|---|---|
| 0 | Page ID | `0xF6` |
| 1–2 | Model steady watts at the last adjust (P_base + offset/θ + P_mag) | int16 LE, W |
| 3–4 | PM average used (`avg_pm`) | uint16 LE, W; `0xFFFF` = invalid |
| 5 | Offset `m_pm_offset_watts` (θ.c0 after 20.6) | int8, 2 W/LSB (±254 W) |
| 6 | Gate flags | bit0 pm_paired, bit1 pm_valid, bit2 offset_updated, bit3 servo_ramping/moving, bit4 accel_reject, bit5 speed_low, bit6 deadband_hold, bit7 power_limit≠AT_POWER |
| 7 | Adjust sequence counter | uint8, increments per `resistance_adjust_internal` |

### 4.2 Page `0xF7` — actuation/thermal context (8 bytes)

| Byte | Field | Encoding |
|---|---|---|
| 0 | Page ID | `0xF7` |
| 1–2 | Commanded target servo position | uint16 LE, µs |
| 3 | Drum ΔT | uint8, 0.5 °C/LSB |
| 4–5 | Speed used for the last adjust (`v_pm` or `v_avg`) | uint16 LE, mm/s |
| 6 | Path + limit | bits0–1: 0 = model FF, 1 = PM path, 2 = deadband hold, 3 = paused; bits2–3: `target_power_e`; **bit4: `standing_detected` (strictly observe-only in 20.2 — zero control change; transitions to active `standing_freeze` gate only after 19D validation in 20.6)**; bits5–7 reserved |
| 7 | Adjust sequence counter (same as `0xF6`) | uint8, for pairing |

### 4.3 Transport

- **BLE Admin (`e8990001`):** notify `0xF6` + `0xF7` at **1 Hz and immediately after each adjust** (event-driven) via `ble_irt_admin_notify_data_page`. Drop the notification silently if the TX buffer is full (no `APP_ERROR_CHECK` on transient TX errors).
- **ANT+ FE-C (Decided — D1):** opt-in via **`SETTING_ANT_ERG_DIAG_ENABLED = 0x0020`** (`bit5` in `0xF2` byte 7, preserving the 108 B `user_profile` ABI) and **`0xF0:0x67:0x26`** OTA write (`IRT_MSG_SUBPAGE_ANT_ERG_DIAG = 0x26u`, leaving `0x25` for `19B` `RAW_STREAM`). When enabled, uses the **shared Page-17 slot** of the 8-message rotation (`16 26 25 17 16 26 25 F1`; slot = 0.5 Hz): **`17, F6, 17, F7`** → page 17 every 4 s (preserving head units that show resistance % from page 17), `0xF6` and `0xF7` every 8 s each. The shared adjust sequence counter (byte 7) exposes gaps between 3 s adjusts, while BLE event-driven notify remains the complete record.

### 4.4 Budget & tests

- About `~32 B` RAM (`~16 B` cached last-adjust snapshot + `~16 B` observe-only EMA `(d2v)^2` detector), `~450 B` flash; `0` `__aeabi_d*` (see [Phase 19 §3.4](phase-19-cycling-dynamics-and-standing-loss.md#34-nrf51422-cumulative-ram--flash-budget)).
- CuTest: encoder vectors (saturation, invalid PM, negative watts, sequence wrap) in the existing codec test style (`ble_irt_admin_codec`). Mirror the vectors in PWA Vitest and CLI pytest.
- Release as a minor version via the [irt-firmware-release](../../.agents/skills/irt-firmware-release/SKILL.md) skill when bundled.

---

## 5. Sub-Phase 20.3 — Per-Tick Flywheel Capture Stream (P1, medium; shared with 19B)

**Build once for both phases.** Phase 19B adds the accelerometer FIFO (`0xF9`) alongside this stream ([Phase 19 §3](phase-19-cycling-dynamics-and-standing-loss.md#3-detailed-architecture--19b-raw-capture-stream-0xf8--0xf9)).

| Item | Detail |
|---|---|
| ISR change | In [`on_flywheel_tick`](../../firmware/emotion/libraries/speed.c#L82), read the **raw RTC1 counter (32 768 Hz, 24-bit)**, guard tick #0 with `have_prev`, saturate 24-bit delta at `0xFFFFu` (`≥ 2.0 s`), and push `u16` intervals into a **48- or 64-entry** ring (`96–128 B`; drained from `main()` so `30–45 km/h` never overflows). Leave the existing `>>4` last-tick-time path untouched. Shared indices are `volatile` + compiler barrier (LTO rules). |
| Streaming | Opt-in via 8-byte Admin command `0xF0:0x67:0x25` (`IRT_MSG_SUBPAGE_RAW_STREAM`, start/stop; auto-stop on disconnect) over `max_len = 20` raw notify path (`ble_irt_admin_notify_raw`). Canonical 4-byte header: `[0xF8][seq u8][flags_count (n=0..8, bit7=ovr)][overflow_count u8][4..19: up to 8 × u16 LE intervals]` (~18 packets/s at 30 km/h). |
| Overflow handling | If the ring overflows or S310 TX pool is full, set `bit7` + saturating `overflow_count` in the next packet (A10 checks it) and never block (`0` `APP_ERROR_CHECK`). |
| RAM/flash | `~106–138 B` ring + state; `~400 B` flash (see [Phase 19 §3.4](phase-19-cycling-dynamics-and-standing-loss.md#34-nrf51422-cumulative-ram--flash-budget)). |
| Tests | CuTest: ring wrap, overflow flag, 24-bit saturation at `≥ 2 s`, first-tick guard, packing. Optional HIL ([assessment](../research/flywheel-tick-hil-simulator-assessment.md)): generate known tick patterns (constant speed, 3 Hz sinusoidal ripple ±1.5%), verify reconstruction error < 0.2%. |
| PWA | Record the stream (20.1); optional live ripple plot (debug). |

---

## 6. Sub-Phase 20.4 — Offline Analysis Models (P0 → P1)

New package `cli/src/irt_cli/erg/`. Pipeline and test strategy: [research §13](../research/erg-pm-model-convergence.md#13-offline-analysis-pipeline).

### 6.1 20.4a — start now (P0)

| Module | Function | Tests (pytest) |
|---|---|---|
| `ingest.py` | Unified event table from ANT/BLE `.jsonl` + Calibration Lab CSV; decoders for FE-C 16/25/26, IRT `0xF1`/`0xF4`/`0xF5` (+`0xF6`/`0xF7`/`0xF8` later), ANT+ power `0x10`/`0x12`/`0x20`, BLE CPS/FTMS/Admin | Decoder vectors; fixture JSONL round-trip |
| `pm.py` | Event-level PM power from accumulated-power deltas (rollover), cadence, CTF crank times; same windowing as `ant_bp_avg_power_window` | Hand-calculated sequences incl. rollover/dropout |
| `replay.py` | Python port of `power_magoff`, `magnet_watts(_thermal)`, LUTs, thermal, k_gap, offset update and gates, ERG path selection | **Parity vs CuTest golden vectors** (≤ 0.1 W) |
| `events.py` | Detect target steps, cadence changes, shifts (markers + speed jumps), coasts, sprints, steady segments | Synthetic traces |
| `metrics.py` | §9 metrics (bias, RMSE, ±5/±10 W, T5 settle, overshoot, recovery, cross-zone spread, servo moves/min) | Synthetic step responses with known answers |
| `report.py` | Per-ride and fleet markdown + plots | Smoke test on fixture |

**First deliverable:** `uv run irt erg baseline <jsonl…>` → A0 baseline report on the existing `data/bench_2026` rides plus the new 20.0 rides.

### 6.2 20.4b — analyses and gates (P1)

Hypotheses and criteria: [research §12](../research/erg-pm-model-convergence.md#12-hypotheses--offline-test-matrix).

| Analysis | Hypothesis | Data available | Decides |
|---|---|---|---|
| A0 Baseline | — | Now | Targets (§9) |
| A2 PM lag τ (cross-correlation) | H2 | Now (coarse) → 20.3 (fine) | RLS window alignment |
| A3 Correction model selection (CV, BIC) | H3 | Now + 20.1 | φ for 20.6 |
| A4 θ stability within/between rides | H4 | 20.0 R3 rides | Persistence, λ |
| A5 RLS replay (λ, Huber, bounds) | H5 | Now | 20.6 constants |
| A6 Thermal residual | H6 | Now + R4 + 20.2 | ΔT·P_mag regressor |
| A7 Servo hysteresis | H7 | 20.1 workout + 20.2 | Inverse compensation, dwell |
| A8 `v_pm` vs `v_now` inversion | H8 | Now (R2) + 20.5 | Quick-win fix in 20.6 |
| A9 Rider variability floor | H9 | Now | Acceptance targets |
| A1 Stroke ripple PSD | **H1** | 20.3 | Stroke-sync vs fixed window (20.7) |
| A10 Tick integrity | H10 | 20.3 | Trust in per-tick data |
| A11 Effective inertia | H11 | R6 + 20.3 | ΔM regressor |

---

## 7. Sub-Phase 20.5 — Digital Twin / Controller Simulator (P2)

| Component | Model |
|---|---|
| Roller plant | `M·v·dv/dt = P_rider − P_base(v) − P_mag_true(v, x, ΔT)`, with "true" parameters = replay model + a θ_true offset |
| Rider | Stochastic torque: mean power by cadence/gear, 2×cadence ripple with harmonics (amplitude from A1 or literature), cadence random walk, scripted shifts/surges |
| PM | Per-revolution averaging + transmit lag τ (from A2), ~4 Hz events, quantization, dropouts |
| Servo | Slew limits (−200 µs/s harder, unsmoothed easier), deadband, `pwm_is_moving` window |
| Controllers | (A) firmware `v2.9.6` port (from `replay.py`), (B) RLS θ + FF, (C) B + fast inner loop, (D) Kalman reference |
| Validation | Replay recorded rides: feed recorded speed/cadence/target as inputs and compare the simulated PM error with the recorded one (the twin must reproduce the A0 metrics within ~20%) |

**Output:** a recommended controller + constants (λ, bounds, inner-loop rate limit, dwell, window strategy) with predicted §9 metrics before any firmware is written.

---

## 8. Sub-Phases 20.6–20.8 — Firmware Controller Changes & Release

### 8.1 20.6 + 19D (FW) — Validated Standing Gate & Structured RLS θ + Persistence (P2, gate: H3 + H5 + 19D pass)

- Replace scalar `m_pm_offset_watts` with θ = `[c0, δF, κ]` (or the φ chosen by A3) in `resistance.c` (new `pm_model.c/.h` module for testability).
- Same update gates as today, plus lag alignment (τ_PM from A2 as a constant or setting), **validated standing/high-surge freeze gate (`19D FW`)** (`0xF7` byte 6 `bit4` transitions from observe-only to active freeze using the threshold/signal proven by `19D` offline validation — EMA `(d2v)^2` and/or `19B` accel `a_surge,rms`, plus conditional `P_surge` only if cross-session R² ≥ 0.4 and RMSE gain ≥ 5 W), Huber weighting, directional forgetting, trace clamp, θ bounds, freeze on saturation.
- **Use θ in all model paths:** ERG step feed-forward, model path, SIM path, standalone fallback on PM dropout.
- **Quick win (if H8 passes):** in the PM error path, invert at the current speed `v_now` (or a shorter window) instead of the lagged `v_pm`.
- **Persistence per PM ID:** keep only the active PM's `θ` + symmetric `P[6]` (`~40 B`) in static RAM; read/write the 2–4 PM flash table `{pm_id, θ, P-diagonal, n_updates, crc}` via a stack buffer to protect the `736 B` RAM budget. **Open decision (D2):** new `pstorage` block vs reserved bytes (verify `PSTORAGE_MAX_APPLICATIONS` and bootloader `DFU_APP_DATA_RESERVED` so OTA DFU never wipes `θ`). Write rate-limited (e.g. on ride end/pause or every ≥ 10 min while changed > threshold).
- Warm start from the persisted θ; reset rules: PM ID change, magnet type change, k_gap/servo_offset change, Admin reset command.
- Report θ on `0xF6` (c0) + new page `0xFA` (δF, κ, trace P).
- **CuTest:** convergence on synthetic data to known θ; forgetting/tracking of a step change in θ; NaN/Inf rejection; bounds/freeze; persistence encode/decode + CRC; float-only (map check: zero `__aeabi_d*`); RAM headroom `≥ 500 B` free (realistic cumulative gate from `736 B` baseline after `0xF6`–`0xF9`).

### 8.2 20.7 — Fast flywheel inner loop (P3, gate: 20.6 shipped + 20.5 recommends + H1 decides window)

- 4 Hz inner loop (piggyback on the existing 4 Hz speed sample): v̄ = stroke-synchronous average (H1 pass) or fixed 0.5–0.7 s window (H1 fail); ā over the same window.
- x* = corrected-model inverse at (target, v̄, θ, ΔT); apply rate limit, minimum move threshold, dwell, hysteresis, anti-windup at servo limits, low-speed guard (death spiral).
- The PM loop only updates θ (outer loop, ≥ 10× slower); the 3 s PM trim path is retired or kept as a fallback setting.
- Settings toggle "Fast ERG" (default off until 20.8 acceptance).
- **Tests:** CuTest with a simulated plant (ported from 20.5) for step and disturbance cases; optional HIL rig (tick generator + servo PWM capture) for timing and chatter; on-bike A/B rides (old vs new) with `erg_characterization.json`.

### 8.3 20.8 — Release & verification (P3)

- Firmware release via the [irt-firmware-release](../../.agents/skills/irt-firmware-release/SKILL.md) skill, plus the [irt-release-smoke-test](../../.agents/skills/irt-release-smoke-test/SKILL.md) skill.
- Verification: ≥ 3 `erg_characterization` rides + ≥ 3 free rides per controller (A/B), analyzed by 20.4 against §9.
- PWA: ERG-quality card (live ±5 W %, settle times, θ, PM lag) and a post-ride ERG report.
- Write `plans/research/phase-20-verification-report.md`.

---

## 9. Acceptance Metrics

Measured against the PM, lag-aligned, on `erg_characterization` + free rides. Targets may be revised after A0/A9 (see [research §10](../research/erg-pm-model-convergence.md#10-metrics-baselines--targets)).

| Metric | Baseline | 20.6 target (RLS) | 20.7 target (fast loop) |
|---|---|---|---|
| Steady bias | +1.11 W (13B) | \|bias\| ≤ 1 W | ≤ 1 W |
| Steady 3 s RMSE | 7.08 W (13B) | ≤ 5 W | **≤ 4 W** |
| Within ±5 W (3 s) | 62.3% (13B) | ≥ 72% | **≥ 80%** |
| Step settle T5 (±50 W, steady cadence) | A0 | ≤ 5 s | **≤ 3 s** |
| Disturbance recovery (±10 rpm / shift) | A0 | ≤ baseline − 30% | **≤ 2 s** |
| Cross-zone bias spread | ~9 W (Phase 5 §7) | ≤ 3 W | ≤ 3 W |
| First 5 min RMSE (warm start) | A0 | ≈ steady RMSE | ≈ steady RMSE |
| Servo moves/min | A0 | ≤ baseline + 10% | ≤ baseline + 20% |
| Build | `52,472 B`, `736 B` free (`v2.9.6`) | ≤ 121,856 B; `≥ 500 B` free; 0 `__aeabi_d*` | same |

---

## 10. Test Matrix Summary

| Layer | Suite | Command |
|---|---|---|
| Firmware unit | CuTest: diag encoders, tick ring, RLS, persistence, inner-loop plant sim | `cd firmware && ./docker-build.sh test` |
| Firmware build | Clean release + debug build; map checks (`__aeabi_d*`, RAM, `.bin` ≤ 121,856 B) | `./docker-build.sh clean && ./docker-build.sh`, `./docker-build.sh debug` |
| PWA | Vitest: metadata, markers, auto-record, workout schema, F6/F7/F8 decoders | `cd pwa && npm test && npm run build` |
| CLI | pytest: decoders, PM reconstruction, replay parity, events, metrics, RLS vs batch LS, simulator | `cd cli && uv run pytest` |
| HIL | Tick generator + servo capture: per-tick accuracy, inner-loop timing/chatter | [HIL assessment](../research/flywheel-tick-hil-simulator-assessment.md) |
| On-bike | R1–R6 (§2.2), `erg_characterization`, A/B controller rides | Analyzed by `irt erg` reports |

---

## 11. Open Decisions

| # | Decision | Options | Needed by |
|---|---|---|---|
| D1 | ANT slot & opt-in for diagnostic pages (`0xF6`/`0xF7`) | **Decided:** Opt-in via `SETTING_ANT_ERG_DIAG_ENABLED = 0x0020` (`bit5` in `0xF2` byte 7) + `0xF0:0x67:0x26` OTA write (leaving `0x25` for `19B` `RAW_STREAM`); shared Page-17 slot (`17, F6, 17, F7` → page 17 every 4 s, `0xF6`/`0xF7` every 8 s each) alongside 1 Hz + event-driven BLE Admin notify | Decided |
| D2 | Flash location for persisted θ | New pstorage block / reserved bytes in an existing block *(must verify `PSTORAGE_MAX_APPLICATIONS` and bootloader `DFU_APP_DATA_RESERVED` so OTA DFU doesn't wipe `θ`)* | 20.6 |
| D3 | Number of θ parameters | 2 (c0, κ) / 3 (c0, δF, κ) / +ΔT·P_mag | After A3 |
| D4 | Inner-loop window | Stroke-synchronous (H1 pass) / fixed 0.5–0.7 s | After A1 |
| D5 | Keep the 3 s PM trim path after 20.7? | Retire / fallback setting | 20.7 |
| D6 | Per-tick stream format shared with 19B accel | **Decided:** interleaved packet types `0xF8` (ticks) / `0xF9` (accel) | Decided |
