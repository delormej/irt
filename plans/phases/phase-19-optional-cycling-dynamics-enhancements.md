# Phase 19 (Optional) — Cycling Dynamics & Gear Insights

**Status:** 💡 Idea / Optional *(nice-to-have; not scheduled)*  
**Target:** `irt_pwa` first; firmware only for later sub-phases  
**Research:** [Cycling Dynamics, Gear Detection & Shift Signals](../research/cycling-dynamics-and-gear-detection.md) · [Dec 30 Standing Loss (`+24 W`) & 4-Hz Ripple Validation](../research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md)

---

## 1. Goal

Add optional rider-insight features on top of existing e-Motion telemetry: real **gear ratio / shift statistics**, and later **roller stability**, **seated/standing**, and **pedal smoothness**. Sub-phases are independent and ordered by **usefulness × ease**. Only **19A** is currently desired; the rest are parked options.

**Non-goals:** Zwift virtual shifting (proprietary protocol / licensing), broadcasting real gear to Zwift (no FE-C/FTMS field and no consumer), left/right balance (no crank-phase reference).

---

## 2. Recommended Order

| Order | Sub-phase | Scope | Usefulness | Ease | Firmware change? | Recommendation |
|:---:|---|---|:---:|:---:|:---:|---|
| 1 | **19A — Gear Ratio & Shift Stats** | PWA | Medium-High | **High** | No | ✅ **Do first** (user priority) |
| 2 | 19B — Raw Dynamics Capture Stream | FW + PWA | Enabler | Medium | Yes (opt-in) | Only if 19C–19E are pursued |
| 3 | 19C — Roller Stability Score | PWA (→ FW) | High (roller-unique) | Medium | Via 19B | PCB floats with roller frame ✅ (confirmed) |
| 4 | 19D — Seated vs Standing | PWA (→ FW) | High | Medium-Low | Via 19B | Needs labeled rides |
| 5 | 19E — Pedal Smoothness | PWA (→ FW) | Medium | Medium-Low | Via 19B | Validate ripple amplitude first |
| — | ~~19F — ERG Shift Feed-Forward~~ | — | — | — | — | ❌ Dropped (see §8) |

```mermaid
flowchart LR
    A["19A Gear and Shift Stats (PWA only)"]
    B["19B Raw Capture Stream (FW + PWA)"]
    C["19C Roller Stability Score"]
    D["19D Seated vs Standing"]
    E["19E Pedal Smoothness"]
    B --> C
    B --> D
    B --> E
```

---

## 3. Sub-Phase 19A — Gear Ratio & Shift Statistics (PWA only) ✅ Recommended

### 3.1 Inputs & Prerequisite

> **Prerequisite — external cadence source paired to the PWA.** 19A uses **no accelerometer data** and **no new firmware messages**. The roller itself does **not** report cadence: FTMS `0x2AD2` flags are `0x0060` (speed + resistance + power only, `ble_ftms_codec.h`) and FE-C sends `InstantCadence = 0xFF`. Without a paired cadence source, gear stats are hidden.

- **Speed (roller, existing messages):** FTMS `0x2AD2` instantaneous speed (BLE) or FE-C page `0x10` speed (ANT+).
- **Cadence (rider's device, existing PWA link):** secondary BLE power meter CPS `0x2A63` cumulative crank revs + `lastCrankEventTime1024` (Phase 10E, `useBlePowerMeter.ts`); `resolveRideCadence()` in `RideView.tsx` arbitrates sources.
- **Wheel circumference:** user entry / profile (`wheel_size_mm`, FTMS Op `0x12`), refined by self-calibration.

**19A.1 (optional, still PWA-only) — BLE Cycling Speed & Cadence (`0x1816`) sensor support:** add a Web Bluetooth CSC client (CSC Measurement `0x2A5B`, crank-revolution data flag) so riders with a standalone cadence sensor (no power meter) can use gear stats. Reuses the existing crank-event cadence math from `bleFtmsProtocol.ts`.

### 3.2 Algorithm
1. **Development:** `dev_m = v × 60 / cadence_rpm` using per-crank-event cadence (not averaged rpm).
2. **Gating (valid drivetrain-engaged samples only):** power > ~50 W, cadence 40–150 rpm, speed > ~3 m/s, cadence stable (e.g., CV < 5% over last 2 revs), no coasting (`dv/dt` not strongly negative).
3. **Ratio:** `ratio = dev_m / C_wheel`.
4. **Gear ID:** nearest combo in log-ratio space from user's chainrings × cassette, with hysteresis; front shifts (≈30% jump) tracked as a state so overlapping big/small-ring combos resolve by continuity.
5. **Self-calibration:** rolling median of `measured / nearest_ideal` → single scale factor `s` (absorbs tire slip/compression and `C_wheel` error). Surface `s × C_wheel` as "measured rolling circumference."
6. **Shift events:** cadence step ≥ ~5% with near-continuous speed, confirmed over 1–2 crank revs (~0.7–1.3 s latency — fine for stats).

### 3.3 UI / Outputs
- **Gear setup card:** chainring + cassette presets (e.g., `50/34`, `52/36`, `53/39`, 1× `40–44`; `11-28`, `11-30`, `11-32`, `11-34`, `10-33`, `10-36`) plus custom entry; persisted in local storage and included in settings backup.
- **Live ride chip:** `50×17 · 2.94 · 6.2 m/rev` (falls back to ratio/development when no gearing configured; hidden when no cadence source).
- **Post-ride / live charts:** time-in-gear histogram, shift count (front/rear), cross-chain time (big-big / small-small) warning.
- **Logging:** add `development_m`, `gear_ratio`, `gear_front`, `gear_rear`, `shift_event` to CSV/JSONL ride logs; map to FIT `front_gear_change` / `rear_gear_change` events if/when FIT export exists.

### 3.4 Implementation sketch
- `pwa/src/model/gearEstimator.ts` — pure, zero-import estimator (gating, ratio, snapping, hysteresis, self-calibration, shift detection).
- `pwa/src/model/gearEstimator.test.ts` — Vitest with synthetic traces (steady gears, rear/front shifts, overlapping combos, coasting, cadence dropouts, scale-factor recovery).
- Gear setup UI component + RideView chip + chart hookup.

### 3.5 Acceptance
- Correct gear ID on a scripted ride ladder (e.g., every rear cog in both rings, 30 s each) with ≥ 95% of gated samples matching after self-calibration converges.
- Shift detected within ≤ 2 crank revs for ≥ 90% of scripted shifts; zero false shifts while coasting.
- `npm test && npm run build` pass; zero firmware changes.

**Effort:** Small–Medium (PWA only).

---

## 4. Sub-Phase 19B — Raw Dynamics Capture Stream (enabler)

- **Firmware (opt-in mode via IRT Admin Service `e8990001`):** configure MMA8652FC for continuous Y-axis ODR (e.g., 100 Hz, ±2 g) with FIFO watermark reads; capture per-flywheel-tick intervals; stream compact notifications (8-bit accel + tick deltas, ~100–300 B/s). Restore wake/sleep motion config on exit/disconnect.
- **PWA:** live plot + labeled recording (seated / standing / sprint / one-leg / choppy) for offline analysis (CLI or notebook).
- **Budget:** `≤ 64 B` RAM (32-sample 1-axis buffer + counters), `< 1.5 KB` flash, `0` `__aeabi_d*`; never `APP_ERROR_CHECK()` on notification TX-full.
- **Mounting (confirmed 2026-12-28):** the PCB floats with the roller frame, so the accelerometer observes fore-aft surge directly — 19C/19D accel features are physically feasible.
- **Shared with Phase 20:** the per-tick flywheel interval capture is built once as [Phase 20.3](phase-20-erg-pm-convergence.md#5-sub-phase-203--per-tick-flywheel-capture-stream-p1-medium-shared-with-19b) (higher priority there); 19B adds the accelerometer FIFO to the same opt-in stream.

---

## 5. Sub-Phase 19C — Roller Stability Score

- Band-limited fore-aft surge RMS (e.g., 0.5–6 Hz) normalized by power/speed → 0–100 "smoothness on the rollers" score; trend per ride.
- Unique to floating rollers; strong coaching value for roller skill.
- PWA first (from 19B data); optional integer on-device version exposed on an Admin characteristic.

## 6. Sub-Phase 19D — Seated vs Standing

- Features: low-frequency surge/rock energy (`a_y,rms`), cadence drop, 4-Hz speed jitter (`rms(d2v)`), power-per-stroke ripple change.
- **Power-modeling & ERG payoff (validated Dec 30):** Standing at `58–69 rpm` (`36–45 Nm`) adds **`+24.0 W` (`+9.6%`)** physical loss upstream of the flywheel (floating-sled damping + lateral tire scrub + forward weight shift) at matched `(speed, servo)` where seated error is `-0.60 W`, and poisons `m_pm_offset_watts` (causing `-13 to -34 W` ERG undershoot for 16–25 s after sitting). Existing 4-Hz `rms(d2v) > 0.20 m/s` already flags standing with `92%` recall / `1.8%` FPR; `19B` Y-axis accel adds direct sled-surge separation from seated low-cadence grinding, Phase 20 RLS `θ` gating, and potential `P_surge(a_y,rms)` modeling ([Dec 30 report](../research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md)).
- Outputs: live position indicator, time standing, stand count; FIT `rider_position_change` / `time_standing` / `stand_count` mapping.
- Requires labeled rides from 19B to set thresholds (and validate across riders).

## 7. Sub-Phase 19E — Pedal Smoothness

- Reconstruct intra-stroke power from per-tick intervals: `P(t) ≈ M_eff·a·v + drag(v) + eddy(v, pos)`; smoothness = mean / peak over each half-revolution.
- Expected ripple ~2–3% of speed (vs ~0.4% on road) — validate with 19B before committing.
- Standard broadcast home would be ANT+ Bike Power page `0x13` (combined smoothness), but BP **TX** was removed in Phase 7; FE-C/FTMS lack a field → keep PWA-only unless a BP TX channel returns.

## 8. ~~Sub-Phase 19F — ERG Shift Feed-Forward~~ ❌ Dropped

**Rationale:** In ERG mode the roller physics depend only on **flywheel speed + magnet position**; the rider's gear never enters the power equation. A shift affects ERG only *through* the speed change it causes, which the flywheel measures directly and sooner. Detecting the shift via cadence adds an indirect, slower (~1 s) path for no gain.

**Better approach (future, outside Phase 19 — firmware control work, not cycling dynamics): flywheel-only fast ERG inner loop.**
- Most ERG lag today is the `power_adjust_seconds` adjustment timer (default 5 s, `resistance.c`) plus power averaging, more than the 1.5 s speed boxcar.
- Proposed: a ~250 ms feed-forward inner loop that inverts the locked power model (`target W`, current `v`) → servo position, using a **stroke-synchronous speed average** (integer pedal-stroke periods derived from flywheel ripple) to suppress 2×-cadence surge without long smoothing; keep the slow PM closed loop as an offset trim.
- Risks to evaluate: servo churn/battery, low-cadence ERG "death spiral," model/LUT re-validation if the locked `SPEED_BOXCAR_LEN` changes.

---

## 9. Explicitly Out of Scope

| Item | Reason |
|---|---|
| Zwift virtual shifting (`00000001-19ca-4651-86e5-fa29dcdd09d1`) | Proprietary/licensed protocol, ToS/breakage risk, RAM pressure; rollers already shift physically |
| Real-gear broadcast to Zwift / training apps | No FE-C/FTMS gear field; Zwift does not consume real gear |
| Left/right balance | No crank-phase reference |
| Sprint detection as a feature | Already derivable from power + cadence |
