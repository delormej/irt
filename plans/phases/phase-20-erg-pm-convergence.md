# Phase 20 — ERG ↔ Power-Meter Model Convergence & Fast Flywheel ERG

**Status:** 📝 Planned · **Interleaved with Phase 19B/19D in the [Master Plan Critical Path](../master_plan.md#critical-path--power-accuracy--ride-feel)** · **20.0 logging can start today (no code)** · **Baseline:** `v2.9.6`
**Research:** [ERG ↔ PM Model Convergence — Research Report](../research/erg-pm-model-convergence.md) · [Dec 30 `v2.9.2` Validation, `2s` vs `3s` ERG & Standing Loss (`+24 W`)](../research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md)
**Related:** [Phase 19 Cycling Dynamics & Standing Loss Gating](phase-19-cycling-dynamics-and-standing-loss.md) (`19D-Fast` EMA standing freeze gate bundled with `20.2`; `19B` `0xF8`/`0xF9` built with `20.3`; `19D` offline accel separator/`P_surge` with `20.4b` A1/A10/A11; optional accel/`P_surge` FW upgrade with `20.6`) · [Flywheel tick HIL simulator assessment](../research/flywheel-tick-hil-simulator-assessment.md)

> [!IMPORTANT]
> **Goal:** when a power meter is paired, keep the **PM reading on the ERG target** as closely and quickly as rider stochasticity allows.
> **Strategy:** the **flywheel is the fast sensor**. The **PM is slow ground truth** that tunes a small set of model parameters θ, which are persisted per PM.
> **Order of work:** log rides now → make the firmware observable → measure (hypotheses H1–H11) → simulate → change the controller.

---

## 1. Priority Summary

| Priority | Sub-phase | Owner | Effort | Start | Output |
|---|---|---|---|---|---|
| **P0** | **20.0 Ride-logging protocol (no code)** | Rider | — | **Today** | `v2.9.6` baseline rides (A0) + data for A2–A6/A9 |
| **P0** | **20.4a Offline ingest + model replay + baseline metrics** | `irt_cli` | M | Today, in parallel | Baseline report on existing + new rides |
| P1 | 20.1 PWA logging upgrades + `erg_characterization` workout | `irt_pwa` | S–M | Week 1 | Metadata + excitation protocol |
| P1 | 20.2 Firmware diagnostics pages `0xF6`/`0xF7` | FW + PWA decode | S | Week 1–2 | Firmware's internal view logged |
| P1 | 20.3 Per-tick flywheel capture stream (shared with 19B) | FW + PWA | M | Week 2–3 | H1/H10/H11 data |
| P1 | 20.4b Analyses A1–A11 + hypothesis gates | `irt_cli` | M | As data arrives | Gate decisions |
| P2 | 20.5 Digital twin / controller simulator | `irt_cli` | M–L | After 20.4a | Controller tuning without risking rides |
| P2 | 20.6 Structured RLS θ + persistence (+ `v_now` fix) | FW | M | After H3/H5 pass | Option B |
| P3 | 20.7 Fast flywheel inner loop | FW | L | After H1 + 20.5 | Option C |
| P3 | 20.8 Release, verification rides, PWA ERG-quality view | All | M | After 20.6/20.7 | Acceptance vs §9 |

```mermaid
flowchart TD
    L0["20.0 Log rides now (v2.9.6)"] --> A0["20.4a Ingest + replay + A0 baseline"]
    P1["20.1 PWA metadata + characterization workout"] --> L1["More/better rides"]
    D2["20.2 FW diag pages F6/F7"] --> L1
    T3["20.3 Per-tick capture (19B shared)"] --> L1
    L0 --> L1
    L1 --> AN["20.4b Analyses A1–A11"]
    A0 --> AN
    AN -->|"H3, H4, H5 pass"| RLS["20.6 RLS θ + persistence"]
    A0 --> SIM["20.5 Digital twin"]
    AN --> SIM
    SIM --> RLS
    AN -->|"H1 pass → stroke-sync; fail → fixed window"| FAST["20.7 Fast inner loop"]
    RLS --> FAST
    SIM --> FAST
    RLS --> REL["20.8 Release + verification"]
    FAST --> REL
```

---

## 2. Sub-Phase 20.0 — Ride-Logging Protocol (P0, start today, no code)

Purpose: build a `v2.9.6` **baseline** (A0) and a residual dataset with what the firmware and PWA already record.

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
| **Quick markers** | Ride-view buttons: *Seated*, *Standing*, *Seated Grind*, *Cadence change*, *Shift*, *Sprint*, *Note* (unified with Phase 19 §4). Phase 19A `shift_event` markers are already emitted ([App.tsx](../../pwa/src/App.tsx)). | Vitest: marker records |
| **`erg_characterization.json` workout** | ~45 min, `autoRecordAntLog: true`: warm-up 10 min; **ERG steps at a fixed cadence** 150 → 200 → 250 → 200 → 300 → 150 W (60 s each, ±50/±100 W); **cadence sweep at 200 W** (70/80/90/100 rpm, 60 s); **gear-change block at 200 W** (4 × shifts, 45 s each); **10 min steady 250 W** (thermal); **Mag-OFF 2 × 60 s** at 2 speeds; cool-down | Schema validation test (`workoutSchema.ts`) + manifest entry |
| **Decode `0xF6`/`0xF7`** (after 20.2) | Decoder + live "ERG diagnostics" panel (model W, PM avg used, offset/θ, gate flags) | Vitest decode vectors shared with CuTest |
| **Per-tick stream recording** (after 20.3) | Record Admin tick notifications into the BLE `.jsonl` (raw hex, decoded lazily offline) | Vitest: recorder throughput (~18 notifications/s) |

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
| 6 | Path + limit | bits0–1: 0 = model FF, 1 = PM path, 2 = deadband hold, 3 = paused; bits2–3: `target_power_e`; **bit4: `standing_freeze`** (EMA `(d2v)^2` / accel surge gate active); bits5–7 reserved |
| 7 | Adjust sequence counter (same as `0xF6`) | uint8, for pairing |

### 4.3 Transport

- **BLE Admin (`e8990001`):** notify `0xF6` + `0xF7` at **1 Hz and immediately after each adjust** (event-driven) via `ble_irt_admin_notify_data_page`. Drop the notification silently if the TX buffer is full (no `APP_ERROR_CHECK` on transient TX errors).
- **ANT+ FE-C:** opt-in only. A new settings bit (in `user_profile` feature bits, preserving the 108 B ABI) uses the page-17 slot of the 8-message rotation (`16 26 25 17 16 26 25 F1`; slot = 0.5 Hz). **Variant 1 — replace:** `0xF6`/`0xF7` alternate → **~0.25 Hz each (every 4 s)**. **Variant 2 — share (safer for head units that show resistance % from page 17):** `17, F6, 17, F7` → page 17 every 4 s, `0xF6`/`0xF7` every 8 s each. Either way ANT sees fewer pages than there are 3 s adjusts; the shared adjust sequence counter (byte 7) exposes the gaps, and BLE event-driven notify remains the complete record. **Open decision:** D1 (§11).

### 4.4 Budget & tests

- About +8 B RAM (cached last-adjust snapshot), ~300–500 B flash; `0` `__aeabi_d*`.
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

### 8.1 20.6 — Structured RLS θ + persistence (P2, gate: H3 + H5 pass)

- Replace scalar `m_pm_offset_watts` with θ = `[c0, δF, κ]` (or the φ chosen by A3) in `resistance.c` (new `pm_model.c/.h` module for testability).
- Same update gates as today, plus lag alignment (τ_PM from A2 as a constant or setting), **standing/high-surge gate** (Dec 30 data showed `+24 W` standing loss poisons `m_pm_offset_watts` and causes 16–25 s post-standing ERG undershoot; gate via 4-Hz speed jitter `rms(d2v)` and/or `19B` accel `a_y,rms`), Huber weighting, directional forgetting, trace clamp, θ bounds, freeze on saturation.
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
| D1 | ANT slot for the diagnostic pages | Replace the page-17 slot (F6/F7 every 4 s) / share it (17, F6, 17, F7 → F6/F7 every 8 s) / BLE-only diagnostics *(note: Phase 20.0 rides log in ANT mode; BLE-only requires simultaneous BLE connection during rides)* | 20.2 |
| D2 | Flash location for persisted θ | New pstorage block / reserved bytes in an existing block *(must verify `PSTORAGE_MAX_APPLICATIONS` and bootloader `DFU_APP_DATA_RESERVED` so OTA DFU doesn't wipe `θ`)* | 20.6 |
| D3 | Number of θ parameters | 2 (c0, κ) / 3 (c0, δF, κ) / +ΔT·P_mag | After A3 |
| D4 | Inner-loop window | Stroke-synchronous (H1 pass) / fixed 0.5–0.7 s | After A1 |
| D5 | Keep the 3 s PM trim path after 20.7? | Retire / fallback setting | 20.7 |
| D6 | Per-tick stream format shared with 19B accel | **Decided:** interleaved packet types `0xF8` (ticks) / `0xF9` (accel) | Decided |
