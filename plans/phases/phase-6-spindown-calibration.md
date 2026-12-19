# Phase 6 — On-Device ANT+ FE-C Spin-Down Calibration (`v2.1.0`)

**Status:** ⏳ Pending (Deferred post-Phase 5 verification ride)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware:** `irt/firmware/emotion/libraries/calibration.c`, `irt/firmware/emotion/services/ant_fec.c`

---

**Goal:** Enable per-unit field calibration of base rolling resistance and/or magnetic gap scale (`k_gap`) without an external power meter, triggered from any standard ANT+ FE-C app or head unit (Zwift, Garmin, `irt_pwa`) via Pages `0x01` and `0x02`, once `v2.0.1` core power/ERG behavior is confirmed on the bike.

## Step 6.1 — On-Device Spin-Down State Machine (`irt/firmware/emotion/libraries/calibration.c`)
- Replace the stubbed `calibration_progress()` with a deterministic spin-down state machine driven by exact `1/2048 s` flywheel tick timestamps (`17.39 ticks/m` from `speed.c`):
  - Require/prompt a **5–10 min tire warmup** (or minimum warm status) before mag-OFF $F_{\text{rr}}$ calibration so the fast $\tau_{\text{tire}} \approx 1.7\ \text{min}$ rolling-resistance drop (`4–13%`) has stabilized; confirm mechanical `servo_offset` is already zeroed for the unit before fitting `k_gap`.
  - Command servo to calibration position (magnet OFF `2000` for base/tire drag, and/or reference position e.g. `1100` for `k_gap`) and guide rider to `Target Speed` (`~25 mph` / `11.2 m/s`).
  - Detect coast onset and record exact elapsed times $\Delta t$ across speed windows (e.g. `25→20`, `20→15`, `15→10`, `10→5 mph`) down to the stop threshold.
  - Compute per-band power via energy balance $\bar{P} = \frac{\frac{1}{2} M_{\text{eff}} (v_1^2 - v_2^2)}{\Delta t}$ (avoiding noisy numerical $dv/dt$).
  - Fit and persist updated calibration parameters (`F_rr` / `k_gap`) to flash with sanity bounds; reject and preserve prior calibration if the rider resumes pedaling or aborts mid-coast.

## Step 6.2 — Complete ANT+ FE-C Page `0x01` & `0x02` Handling (`irt/firmware/emotion/services/ant_fec.c`)
- Wire up `case CALIBRATION_REQUEST_PAGE` (`0x01`) in `ant_fec_rx_handle()` to invoke `HandleCalibrationRequestPage()`, parse the spin-down request flag, and enter calibration mode.
- Populate `CalibrationInProgress_Send()` (Page `0x02`) with live `CalibrationStatus` (Spin-Down Pending), `CalibrationConditions` (temperature & speed status), `CurrentTemperature`, `TargetSpeed`, and `TargetSpinDownTime`.
- Transmit Page `0x01` Calibration Response (3×) on completion or failure with `SpinDownSuccess`, temperature, and measured `SpinDownTime` (ms), and clear `resistance_calibration_required` in Page 25.

## Step 6.3 — Firmware Tests & End-to-End FE-C Verification
- Add unit tests in `irt/firmware/emotion_test/` covering spin-down state transitions, energy-balance parameter extraction, abort on re-pedaling, bounds checking, and FE-C Page `0x01`/`0x02` packet encoding.
- Verify end-to-end spin-down calibration from a standard FE-C controller (Zwift / Garmin / `irt_pwa`) and confirm post-calibration power accuracy against a reference PM.
