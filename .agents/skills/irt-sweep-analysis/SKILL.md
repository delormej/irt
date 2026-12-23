---
name: irt-sweep-analysis
description: >-
  Analyzes Inside Ride e-Motion calibration sweep logs (BLE GATT JSONL, ANT+
  packet JSONL, and paired Calibration Lab CSVs) to validate spin-downs, detect
  servo clamping or inner-rim droop, fit K_drag, F_rr, cold v_pk0, x_peak, a
  strictly decreasing 25-tick eddy-current LUT, and v2.6.0 Mag-ON spin-down
  target timing, and guide cross-repo constant updates across firmware, PWA, and
  CLI. Use whenever analyzing a calibration sweep, small-magnet or large-magnet
  refit, or Phase 13B/13C sweep dataset.
---

# Inside Ride Calibration Sweep Analysis

End-to-end runbook for analyzing Inside Ride e-Motion Calibration Lab sweep recordings (BLE or ANT+ `.jsonl`, optionally paired with `.csv`) and locking Eddy v2 model constants (`x_peak`, `MAG_LUT_*_A10`, `v_pk0`, and `target_time_mag_on_ms`).

## Prerequisites

- Python environment synced in `cli/`: `cd cli && uv sync` (uses `cli/.venv/bin/python` with `numpy` and `scipy`).
- Always start from the **`.jsonl` log** (`irt-ble-log-*.jsonl` or `irt-ant-log-*.jsonl`), not only the `.csv`:
  - `.jsonl` contains raw crank-torque frames (`BLE 0x2A63` / `ANT+ Page 0x12`), pre-sweep spin-downs (`Page 0x01`/`0x02`), and all runs if a workout was restarted mid-session.
  - `.csv` is a 4 Hz zero-order-hold export of the final completed run only.

## Procedure

### 1. Run the Sweep Analyzer

Run from the repository root (auto-detects BLE vs ANT+ transport):

```bash
./cli/.venv/bin/python \
  cli/scripts/analyze_small_mag_sweep.py \
  <path/to/sweep-log.jsonl>
```

Optional flags:
- `--m-eff <kg>` — override effective rotational inertia (default `11.2` kg)
- `--dvdt-max <m/s^2>` — max `|dv/dt|` steady-state filter for holds (default `0.15` m/s²)

### 2. Audit Data Integrity & Hardware State

Verify each of the following in the script output before trusting any fit:

1. **Servo clamping check (`WARNING: ... actual_servo != target_servo`):**
   - For small-magnet (`17×10 mm`) unclamped sweeps (`small_mag_sweep.json`), `magnet_type` must have been temporarily set to `LARGE_30MM` so firmware permits `800, 825, 850, 875`.
   - If `800..875` clamped to `900`, **do not extrapolate `x_peak < 900`**—flag the clamping gap and either keep `max_res_pos = 900u` or collect unclamped `800..875` holds first.
2. **CSV vs. JSONL coverage (when both files are supplied):**
   - Confirm whether the `.csv` covers the full workout or only a resumed run after a restart; use `.jsonl` as the primary source and optionally verify 4 Hz CSV settled-row RMSE against `roller_watts` vs `pm_watts`.
3. **Pre-sweep `v2.6.0` spin-downs (Page `0x01` / `0x02`):**
   - Check Mag-OFF (`10→4 m/s`, `25 mph` target) `F_rr` and Mag-ON (`8→4 m/s` @ `1100`, `27 mph` target) `k_gap` + repeatability.
   - Remember Page `0x01` `spinDownTimeMs` is 4 Hz tick-quantized (`±125 ms`), while `calibration.c` computes `F_rr`/`k_gap` from exact edge-interpolated `event_time_2048` timestamps.
4. **Ramping / rushed holds:**
   - Check how many holds failed `|dv/dt| <= 0.15 m/s^2`. High-speed holds without a preceding Mag-OFF `spinup` transition often ramp through half the hold and should stay excluded from steady-state fitting.
5. **BLE `1 Hz` coastdown exclusion (do NOT use BLE coastdown traces in math):**
   - BLE `0x2AD2` and Admin `0xF1` notify at `1 Hz` (subsampling one 0.25 s `v_raw` tick per second with `~60 ms` connection-interval jitter and no `1/2048 s` edge timestamps).
   - **Never** fit `K_drag`, `F_rr`, `M_eff`, polyfit coastdown durations, or thermal deceleration forces from host-captured BLE coastdown traces—especially `1.1–1.7 s` Mag-ON coasts (~1–2 BLE samples).
   - For BLE logs, rely strictly on steady-state holds (`analyze_small_mag_sweep.py` skips `phase in ("spinup", "coastdown")`) and on-device firmware Page `0x01`/`0xF5` spin-down results (computed on the nRF51 at `1/2048 s` resolution). Use `4 Hz` ANT+ logs whenever offline coastdown curve analysis is needed.

### 3. Evaluate Physics Fit & `x_peak`

Review the script's `JOINT PHYSICAL FIT`, `FITTED MONOTONIC LUT`, and `SMOOTH LUT RESIDUAL MATRIX`:

1. **Base drag (`K_drag`) vs. existing flash `ca_drag = 0.015728`:**
   - Fit `(K_drag, F_rr)` on the consecutive Mag-OFF hold block (`10–25 mph`) to avoid tire-warmup Simpson's paradox.
   - **Always prefer the physical `K_drag` eddy fit** (`v_pk0` & `A(x)` with true `K_drag`) over a `0.015728`-constrained eddy fit—forcing `0.015728` during fitting artificially inflates `v_pk0` and `A(1500)` to absorb missing `v^3` base drag at `25–30 mph`.
   - Still cross-check the physical LUT's RMSE when evaluated **with `ca_drag = 0.015728` unchanged** (must clear the `< 10 W` verification gate on rollers whose flash still holds `0.015728`).
2. **Inner-rim peak & droop (`800..1000`):**
   - Inspect per-servo `A(x)` across `800, 825, 850, 875, 900, 950, 1000`.
   - Lock `x_peak` (`max_res_pos`) at the 25-tick grid point where `A(x)` peaks (before any inner-rim droop), so `MAG_LUT_*_A10` remains **strictly decreasing** from `x_peak` to `1600` (`lut[last] == 0u`, `span >= 1` everywhere for firmware binary search).
3. **Mag-ON `1100` spin-down target & 2-band consistency:**
   - Confirm nominal cold RK4 `8.0 → 4.0 m/s` duration (`target_time_mag_on_ms`, rounded to nearest `5 ms`) at `F_rr = 15.018 N`, `K_drag = 0.015728`, `M_eff = 11.2 kg`.
   - Confirm simulated `calibration.c` 2-band `{8.0, 6.0, 4.0}` recovery centers near `k_gap ≈ 1.00` with band spread well below the `15%` per-band consistency limit.
4. **Out-of-sample cross-validation (when another ride log on the same unit exists):**
   - Run `cli/scripts/analyze_small_mag_ride.py` or evaluate the candidate LUT with `k_gap = 1.0` (and session-calibrated `k_gap`) against an independent ride log (e.g., `data/bench_2026/irt-ant-log-2026-12-22_08-26-07.jsonl`).

### 4. Document Findings & Propagate Locked Constants (When Ready)

1. Save or update the session report under `plans/research/` (e.g., `plans/research/phase-13b-small-mag-sweep-analysis.md`) and link it in `plans/master_plan.md`.
2. When locking final constants (e.g., Phase 13C data-only swap), update all three components in lockstep so firmware, PWA, and CLI stay bit-for-bit identical:
   - **Firmware:**
     - `firmware/emotion/libraries/magnet.h` (`MAG_SMALL_MAX_RES_POS`, `MAG_SMALL_V_PK0_MPS`, `MAG_SMALL_TARGET_TIME_MAG_ON_MS`)
     - `firmware/emotion/libraries/magnet.c` (`MAG_SMALL_LUT_LEN`, `MAG_LUT_SMALL_A10`)
     - `firmware/emotion_test/libraries/test_magnet.c` & `firmware/emotion_test/calibration/test_calibration.c`
   - **PWA:**
     - `pwa/src/model/magnetServoModel.ts` & `pwa/src/model/magnetServoModel.test.ts`
     - `pwa/src/components/SettingsReferenceCard.tsx` (if spin-down target time copy references the value)
   - **CLI:**
     - `cli/src/irt_cli/model/fitted_params.json` (`small_magnet_provisional` or final small-magnet block) & `cli/tests/test_magnet_specs.py`

### 5. Verification Gates (After Any Constant Swap)

```bash
# Firmware (Docker)
cd firmware && ./docker-build.sh test && ./docker-build.sh clean && ./docker-build.sh

# CLI
cd cli && uv run pytest

# PWA
cd pwa && npm test && npm run build
```

Pass criteria:
- Zero `__aeabi_d*` symbols in `firmware/emotion/_build/*.Map` and `0 B` RAM regression.
- All CuTest, pytest, and Vitest suites pass with exact LUT/spec parity across firmware, PWA, and CLI.
- On-roller verification: Mag-OFF + Mag-ON spin-down recovers `k_gap ≈ 1.00`, and a 10–15 min PM-paired ride achieves steady RMSE `< 10 W` with clean `TARGET_SPEED_TOO_LOW` clamping at `x_peak`.
