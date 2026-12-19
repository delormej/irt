# Phase 6 — Settled User Decisions (`answers.md`)

1. **Calibration Modes & Parameter Fitting (Q1):**
   - **Standard ANT+ FE-C Page `0x01` (`Byte 1 = 0x80`):** Runs **Mag-OFF (`servo = 2000`) spin-down calibration** fitting **`F_rr` (`ca_rr`) only**, keeping `K_drag` (`ca_drag`) locked for numerical stability on a single `25 → 5 mph` coastdown (using multi-band `F_rr` consistency as a re-pedaling/wobble rejection check). Compatible with Zwift, Garmin, and `irt_pwa`.
   - **Device-Specific Mag-ON `k_gap` Calibration:** Triggered explicitly via an IRT vendor command on Page `0xF0` (initiated from `irt_pwa`, not standard FE-C `0x01`). Commands `servo = 1100` (with mechanical `servo_offset` assumed already zeroed), applies live virtual drum thermal compensation (`m_drum_delta_t` via `eddy_speed_factor(v, drum_delta_t)`), runs through the same tick-exact energy-balance engine, and fits & persists `ca_mag_factors.gap_offset` (`k_gap`, avoiding the `-1` uninitialized sentinel).

2. **`irt_pwa` Client Scope (Q2):**
   - **In scope for Phase 6:** Enhance `irt_pwa` with ANT+ FE-C Page `0x01` (Calibration Request / Response) and Page `0x02` (Calibration In Progress) encoding/decoding, an IRT vendor `k_gap` spin-down trigger command, a guided Spin-Down Calibration UI card (supporting both standard Mag-OFF `F_rr` and custom Mag-ON `k_gap` modes, live speed/warmup/status/result readout), and Vitest unit tests.

3. **Tire Warmup Gate & FE-C Page `0x02` `Temperature Condition` (Q3):**
   - **Flywheel-tick warmup gate:** Continuously accumulate a saturating warmup counter from boot in the 4 Hz loop (`CALIBRATION_WARMUP_TICKS = 35000u` ≈ `2,012 m` ≈ `5.0 min` at `15 mph` / `4.4 min` at `17 mph`).
   - **Idle cool-down decay:** When stopped (`v == 0`), decay the warmup counter linearly over `300 s` (`~117 ticks/s`, i.e., `~29 ticks` per 4 Hz tick) so tires left cooling for ~5 min (`~3 × τ_tire`) require re-warming.
   - **Strict gate on standard FE-C `0x01`:** While `warmup_ticks < 35000u`, Page `0x02` reports `Temperature Condition = Too Low (0b01)` and holds off coastdown capture until warmed up; once `warmup_ticks >= 35000u`, Page `0x02` reports `Temperature Condition = OK (0b10)` and guides the rider to `TargetSpeed` for coastdown.
   - **Live ambient temperature:** Populate Page `0x02` & Page `0x01` `CurrentTemp` (`Byte 3`) from the NCT75 sensor (`m_current_state.temp`, encoded as `0.5 °C/LSB`, offset `-25 °C`, `0xFF` if invalid).
   - **Optional bench/vendor override:** Allow an explicit `skip_warmup` flag ONLY in the IRT Page `0xF0` vendor trigger (never on standard FE-C Page `0x01`) for bench verification or immediate `k_gap` run.
