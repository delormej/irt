# Research: Cycling Dynamics, Gear Detection & Shift Signals on e-Motion Rollers

**Date:** 2026-12-28  
**Baseline:** Firmware `v2.8.0` (`.bin` `50,976 B`, `70,880 B` DFU headroom, `896 B` free RAM), PWA `irt_pwa` (BLE FTMS + secondary BLE CPS power meter)  
**Status:** 💡 Research only — no code changes. Actionable work is staged in [Phase 19 — Optional Cycling Dynamics & Gear Insights](../phases/phase-19-optional-cycling-dynamics-enhancements.md).

---

## 1. Question

Can the e-Motion rollers + PWA provide "cycling dynamics" style insight — seated/standing, sprinting, pedal smoothness, real gear ratio / shift detection — using signals we already have (external cadence, the on-board accelerometer, flywheel tick timing)? Is any of it useful for Zwift, and how fast could gear shifts be detected?

**Short answer:** Yes, several features are feasible. The most useful *and* easiest is **real gear ratio / shift statistics computed entirely in the PWA** (no firmware change). The best pedal-stroke signal is **flywheel tick timing**, not the accelerometer; the accelerometer is better suited to **seated/standing** and a roller-unique **stability (fore-aft surge) score**. Zwift exposes **no** trainer→app gear message, so firmware-side shift detection has no Zwift consumer.

---

## 2. Signals Available Today

### 2.1 Flywheel tick timing (strongest pedal-stroke signal)

- Source: [`speed.c`](../../firmware/emotion/libraries/speed.c) — `FLYWHEEL_TICK_PER_REV = 2`, `FLYWHEEL_ROAD_DISTANCE = 0.115 m` → `17.39 ticks/m`.
- At 30 km/h (`8.33 m/s`) ≈ **145 ticks/s**; at 90 rpm that is **~48 ticks per pedal stroke** (pedal strokes occur at 2× cadence).
- Tick timestamps use RTC1 `>> 4` (2048 Hz, ~0.49 ms). Per-tick interval at 145 ticks/s is ~6.9 ms → ~7% quantization per tick, which averages out across a stroke (or could use raw 32,768 Hz RTC counts).
- Today speed is computed at 4 Hz with a 6-sample (1.5 s) boxcar (`SPEED_BOXCAR_LEN`), which intentionally smooths away intra-stroke ripple.
- **Why rollers amplify the signal:** effective rotating mass is only `M_eff = 11.2 kg` ([hardware-reference.md](../../docs/hardware-reference.md)) vs. ~80+ kg rider+bike on the road. Rough estimate for a 200 W rider at 90 rpm, 8.33 m/s, treating the torque pulse as a sinusoid at 2× cadence with amplitude ≈ mean power:
  - Energy swing per stroke `ΔE ≈ 2A/ω = 2·200 / (2π·3 Hz) ≈ 21 J`
  - `Δv/v ≈ ΔE / (M_eff·v²) = 21 / (11.2·69.4) ≈ 2.7%` peak-to-peak (vs. ~0.4% on the road)
  - Tire compliance/slip on the drum will attenuate this; treat as an order-of-magnitude estimate to be validated with a capture.

### 2.2 Accelerometer (fore-aft surge, rocking)

- Part: NXP **MMA8652FC** (12-bit, ±2/±4/±8 g, ODR 1.56–800 Hz, 32-sample FIFO) — [`accelerometer.c`](../../firmware/emotion/libraries/accelerometer.c). *(Note: NXP lists it End-of-Life; replacement FXLS8974CF only matters for new hardware.)*
- Current use: **wake/sleep only** — Y-axis freefall/motion interrupt (`FF_MT_THS = 0x04` ≈ 0.25 g), auto-sleep after ~81 s. A Y reading is latched only on the motion interrupt into `m_current_state.accel_y_lsb/msb` ([`irt_common.h`](../../firmware/emotion/libraries/irt_common.h#L174-L175), marked *"TODO: determine if we're going to use"*).
- The FIFO allows batch reads (e.g., 32 samples every 100–300 ms) with low CPU cost; continuous sampling changes the current low-power wake/sleep configuration and costs some battery.
- **Mounting (confirmed 2026-12-28):** the PCB floats with the roller frame, so fore-aft surge is directly observable.
- Possible noise source: servo PWM moves (Phase 15 already defers sampling while `pwm_is_moving()`).

### 2.3 Cadence

- **PWA:** secondary BLE power meter (Phase 10E) decodes CPS `0x2A63` crank revolutions with `lastCrankEventTime1024` ([`bleFtmsProtocol.ts`](../../pwa/src/ble/bleFtmsProtocol.ts), [`useBlePowerMeter.ts`](../../pwa/src/hooks/useBlePowerMeter.ts)); FTMS `0x2AD2` instantaneous cadence when present; `resolveRideCadence()` in [`RideView.tsx`](../../pwa/src/components/RideView.tsx#L172).
- **Firmware:** receives a paired ANT+ power meter (RX only; BP TX was removed in Phase 7), including CTF crank events at 1/2000 s resolution ([`ctf_power.c`](../../firmware/emotion/libraries/ctf_power.c#L55-L61)).
- **Derivable:** cadence ≈ ½ × frequency of the flywheel 2×-cadence ripple (noisier, torque-dependent).

---

## 3. Gear Ratio & Shift Detection

### 3.1 Math

Because the tire rides on the drum, the measured drum surface speed equals tire tread speed:

- **Development (metres per crank rev)** — no wheel size required:  
  `development = v[m/s] × 60 / cadence[rpm]`
- **Gear ratio (chainring / cog):**  
  `ratio = development / C_wheel`  
  `C_wheel` is already stored in firmware (`user_profile_t.wheel_size_mm`, [`user_profile.h`](../../firmware/emotion/libraries/user_profile.h#L52)) and writable from the PWA via FTMS Op `0x12` (1801–2540 mm).
- **Gear identification:** with the user's chainrings + cassette (e.g., `50/34 × 11–34`), snap the measured ratio to the nearest combination (in log space) → "50×17".

### 3.2 Accuracy considerations

| Factor | Effect | Mitigation |
|---|---|---|
| Coasting (freewheel) | Ratio undefined (wheel spins, cadence → 0) | Gate on power > threshold, cadence 40–150 rpm, stable cadence, no strong negative `dv/dt` |
| Tire slip / compression, wrong `C_wheel` | Few-% **common-mode** scale error | **Self-calibrate**: fit one scale factor so ratio clusters land on known cassette ratios (also effectively measures true rolling circumference) |
| Adjacent cogs | 7–15% apart | Separable after 2–3 s averaging |
| Chainring overlap | e.g., `50×17 = 2.94` vs `34×11 = 3.09` (~5%) | Track front shifts (~30% ratio jump) and use sequence/HMM-style continuity with hysteresis |
| Cadence sample rate | Crank events ~1/rev; FTMS/CPS ~1–4 Hz | Use per-event crank timestamps rather than averaged rpm |

### 3.3 Shift signature & latency

**Key physics:** on a shift, drum/flywheel inertia keeps **speed continuous**; the rider's **cadence steps** by the ratio change. Detection latency is therefore bounded by cadence measurement, not speed.

| Cadence source | Detection latency |
|---|---|
| Initial naive estimate (1 Hz cadence + 1.5 s speed boxcar) | 2–3 s |
| Per-revolution crank event timestamps (CPS `0x2A63` in PWA, or ANT+ CTF/standard PM in firmware) | ~1–2 crank revs ≈ **0.7–1.3 s** @ 90 rpm |
| Flywheel 2×-cadence ripple (per-tick timing, firmware) | ~2–3 strokes ≈ 0.7–1 s, noisier, more firmware work |
| Physical floor | A few hundred ms (chain engagement + rider cadence settling) |

**Conclusion:** ~1 s is realistic; sub-500 ms is not. That is fine for statistics (the chosen use case), but not for anything that must feel instantaneous.

---

## 4. Zwift & Shift Messaging

- **ANT+ FE-C** and **BLE FTMS** have **no gear field**. Zwift computes in-game speed from power + rider weight; a real gear is never consumed.
- **Zwift virtual shifting** runs the opposite direction: controller (Zwift Click / Play / Ride) → Zwift → trainer. Zwift sends the virtual gear ratio to the trainer over a **proprietary BLE service** (`00000001-19ca-4651-86e5-fa29dcdd09d1`, control point `…0003`, message `0x04` carrying power target / simulation params / gear ratio), and the trainer adjusts resistance.
  - Reverse-engineered publicly ([Makinolo — Zwift Trainer protocol](https://www.makinolo.com/blog/2024/10/20/zwift-trainer-protocol/)); officially available to manufacturers via Zwift's "Zwift Cog Compatible" program ([Zwift Support](https://support.zwift.com/en_us/zwift-ready-and-zwift-cog-compatible-trainers-r1x1sNas0)).
  - Unlicensed implementation carries licensing/ToS and breakage risk, and would compete for the `896 B` free RAM.
- **Rollers already respond instantly to real shifts** (the bike's own drivetrain), so no trainer action is needed for a real shift to "work."
- **Firmware uses for shift detection** (none Zwift-facing):
  1. ~~ERG/SIM feed-forward on detected shifts~~ — rejected: a shift only affects ERG via the speed change, which the flywheel sees directly. Faster ERG should come from a flywheel-only inner loop (dominant lag is the 5 s `power_adjust_seconds` timer, not shift awareness).
  2. Ride statistics — latency-insensitive; better done in the PWA.

---

## 5. Candidate Features (Ranked)

| Rank | Feature | Signal(s) | Where | Usefulness | Ease | Notes |
|:---:|---|---|---|:---:|:---:|---|
| 1 | **Real gear ratio, gear ID, shift count, time-in-gear, cross-chain warning** | Speed + crank cadence | **PWA only** | Medium-High | **High** | Zero firmware change; user-selected priority |
| 2 | **Raw dynamics capture stream** (research enabler) | Accel Y FIFO + per-tick intervals | FW (Admin service) + PWA | Enabler | Medium | ~100–300 B/s over Admin notifications; opt-in |
| 3 | **Roller stability score** (fore-aft surge RMS) | Accelerometer | PWA first, FW later | High (unique to rollers) | Medium | PCB floats with frame (confirmed) |
| 4 | **Seated vs standing** (time standing, stand count) | Accel low-freq rocking + cadence drop | PWA first | High | Medium-Low | Needs labeled rides |
| 5 | **Pedal smoothness** (avg/peak intra-stroke power) | Tick intervals × `M_eff` × v | PWA first, FW optional | Medium | Medium-Low | Standard home is ANT+ BP page `0x13` (combined smoothness), but BP **TX** no longer exists; FE-C/FTMS have no field |
| ✗ | ~~ERG shift feed-forward~~ | Crank cadence step | Firmware | — | — | **Dropped:** ERG physics depend only on flywheel speed + magnet; a flywheel-only fast ERG inner loop is the better path (see Phase 19 §8) |
| — | Sprint detection | Power + cadence | PWA | Low | Trivial | Already derivable without new sensing |
| — | Left/right balance | Alternate-stroke asymmetry | — | Low | Not feasible | No crank-phase reference to tell legs apart |
| — | Zwift virtual shifting | Proprietary Zwift BLE protocol | Firmware | Niche on rollers | Low | Option (c) — licensing risk; out of scope |

---

## 6. Export & Interop Hooks

- **On-the-wire transport (live):**
  - **Raw capture stream (19B):** BLE-only via the existing proprietary **IRT Admin Service** (`e8990001-efd1-41bf-408c-e54bbbc844c4`) event/TX notify characteristic (`evt_handles`). ANT+ FE-C (~4 Hz, 8 B pages) is too low-bandwidth for 100 Hz accel + per-tick deltas.
  - **Standard trainer protocols lack fields:** neither **ANT+ FE-C** (device type 17) nor **BLE FTMS** (`0x1826` Indoor Bike Data) defines fields for roller stability, seated/standing, or pedal smoothness.
  - **ANT+ Bike Power (device type 11) *does* define standard wire pages:** Page `0x13` (Torque Effectiveness & Pedal Smoothness) and Garmin Cycling Dynamics pages `0xE0–0xE2` (Power Phase, Platform Center Offset, Rider Position — which head units record into FIT `rider_position_change` / `time_standing` / `stand_count`). However, BP **TX** was removed in Phase 7; using them live would require re-enabling an ANT+ BP TX channel (spending an ANT+ channel + RAM/flash on the nRF51422).
  - **Roller stability score (19C):** no standard ANT+ or BLE cycling field exists; stays PWA-only or proprietary IRT Admin.
- **FIT** (if/when the PWA exports FIT): the FIT profile has gear-change events (`front_gear_change` / `rear_gear_change` with `front_gear`, `rear_gear` teeth & indices), `rider_position_change` events, session `time_standing` / `stand_count`, and `combined_pedal_smoothness` fields — so Garmin Connect / Strava-style tools could render them natively without a live ANT+ BP TX channel. *(Verify field names against the FIT SDK profile at implementation time.)*
- **CSV/JSONL:** add `development_m`, `gear_ratio`, `gear_front`, `gear_rear`, `shift_event` columns to existing ride/lab logs.

---

## 7. Constraints Summary

| Constraint | Value (`v2.8.0`) | Implication |
|---|---|---|
| Free RAM (`__StackLimit - __HeapLimit`) | `896 B` | A 32-sample × 1-axis buffer + a few accumulators is fine; full 3-axis on-device DSP is not |
| DFU flash headroom | `70,880 B` | Ample |
| FPU / doubles | None / `0` `__aeabi_d*` allowed | On-device features must be integer (band energy, peak/mean per stroke) |
| BLE notifications | 20 B payloads (S310) | Raw capture must be compact (8-bit Y + tick deltas) |
| Battery | Continuous accel ODR | Opt-in capture mode; keep wake/sleep config otherwise |

---

## 8. References

- MMA8652FC data sheet — https://www.nxp.com/docs/en/data-sheet/MMA8652FC.pdf
- NXP AN4083 (MMA865x data manipulation / ODR) — https://www.nxp.com/assets/documents/data/en/application-notes/AN4083.pdf
- Makinolo, *Zwift Trainer protocol* (2024) — https://www.makinolo.com/blog/2024/10/20/zwift-trainer-protocol/
- Zwift Support, *Zwift Ready and Zwift Cog Compatible Trainers* — https://support.zwift.com/en_us/zwift-ready-and-zwift-cog-compatible-trainers-r1x1sNas0
- Zwift Support, *Virtual Shifting FAQ* — https://support.zwift.com/en_us/virtual-shifting-faq-r16UiRFlT
- Slowtwitch, *Simple is Better: the Upgrade to Virtual Shifting* (Zwift virtual gear table 0.75–5.59) — https://slowtwitch.com/training/simple-is-better-the-upgrade-to-virtual-shifting/
