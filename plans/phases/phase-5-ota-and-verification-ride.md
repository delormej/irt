# Phase 5 — OTA Flash & On-Bike Verification Ride (`v2.0.1` → `v2.0.2`)

**Status:** ✅ Complete  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware:** `v2.0.2` (`IRT_V2_REV_A1_C_2_0_2.zip`) & `irt_pwa`  
**Verification Report:** [v2-0-2-verification-ride-report.md](../research/v2-0-2-verification-ride-report.md)

---

**Goal:** Confirm real-world accuracy, ERG-mode feel, live PCB temperature telemetry, and zero unexpected resets/errors on the bike.

## Step 5.1 — OTA Flash (`v2.0.1` ✅ / `v2.0.2` ✅)
- [x] Packaged & flashed `v2.0.1` (`IRT_V2_REV_A1_C_2_0_1.zip`) and encoded the guided Phase 5.2 **Verification Ride** (`verification_ride`) with ERG steps, automatic RAM-only standalone roller PM disable (`0xFFFF`), auto-recorded `.jsonl`, and 5-min Mag-OFF tire warm-up in `irt_pwa`.
- [x] Built, tested (`78/78` host unit tests), audited (`PASS`), released (`v2.0.2` / `IRT_V2_REV_A1_C_2_0_2.zip`), and synced to `irt_pwa` GitHub Pages.
- [x] Flashed `v2.0.2` (`IRT_V2_REV_A1_C_2_0_2.zip`) over BLE using `irt_pwa`'s Nordic Legacy DFU uploader.

## Step 5.2 — Mixed Verification Ride
### Run 1 (`2026-12-17` on `v2.0.1` — `irt-cal-verification_ride-2026-12-17_17-38-42.csv`)
- Recorded 40.0 min (9,608 samples @ 4 Hz, 0 gaps > 0.6 s) with external PM (`ID 40894`) connected.
- **Model replay validation:** Replaying the exact `v2.0.1` firmware math against `pm_watts` across 6,753 warm steady-state samples confirmed **Bias `-1.24 W` (`-0.65%`), MAE `6.86 W`, RMSE `9.59 W`**; thermal ODE cut hot-drum drift from `+6–10 W` down to `-2 to -3 W` (`~1%`); sprints reached `35.6–36.4 mph` and coastdowns dropped to `0 W` in `0.50–0.74 s`.
- **Issues caught & resolved in `v2.0.2` + `irt_pwa`:**
  1. **PM-paired ERG servo hunting (~30 s limit cycle & 4 s post-ramp dead time):** `ant_bp_avg_power()` assumed 4 Hz Page `0x10` arrival (`seconds * 4`), causing ~9.6 s lag on interleaved `1.25 Hz` PMs. Fixed via time-windowed `ant_bp_avg_power_window()` + matched sub-second `speed_window_stats()` in `v2.0.2`.
  2. **Frozen `pcb_temp_c` (`0 °C` for 129 s, then stuck at `19 °C`):** `temperature.c` sent a 1-byte I2C pointer write instead of the NCT75 2-byte one-shot trigger `{ 0x04, 0x00 }`. Fixed with 60 ms boot conversion read and non-blocking read-then-arm in `v2.0.2`.
  3. **Roller PM pass-through & cold-tire start:** Updated `irt_pwa` Calibration Lab to auto-disable roller PM pass-through (RAM-only Page `0xF3` `0xFFFF`), auto-record `.jsonl` for Page `0xF4` checks, and prepend a configurable 5-min Mag-OFF tire warm-up (warms tires while keeping drum cold) to all protocols.

### Run 2 (`2026-12-18` on `v2.0.2` — `irt-cal-v2_0_2_quick_verify-2026-12-18_10-13-08.csv` & `irt-ant-log-2026-12-18_09-57-51.jsonl`) ✅
- [x] Recorded the 15.0-min **Standalone `v2.0.2` Quick Verify** (`v2_0_2_quick_verify`) in `irt_pwa` (3,600 samples @ 4 Hz, 0 gaps `> 350 ms`, 6,801 ANT+ packets, standalone `PM = 0xFFFF`).
- Verified (full analysis in [v2-0-2-verification-ride-report.md](../research/v2-0-2-verification-ride-report.md)):
  - [x] **Standalone `roller_watts` steady-state agreement:** Across all 6 warm settled intervals (`N = 1,560`), **Bias `+2.69 W (+1.41%)`**, **MAE `5.94 W`**, **4 Hz RMSE `8.00 W`**, **5 s-window RMSE `5.03 W`**; exact firmware replay matched on-device `roller_watts` within `±0.1–0.9 W`.
  - [x] **Sprints & abrupt coastdowns:** Reached `33.44 mph` (`571 W`) and `36.18 mph` (`533 W`); both abrupt coastdowns dropped `roller_watts` to `0 W` in **~1.0 s** (2–3 s faster than PM zeroing). *(Noted `-45 to -60 W` under-prediction at `32–36 mph` corroborated by coastdown deceleration physics.)*
  - [x] **Standalone ERG stability:** Step-down `232 → 160 W` settled in **2.75 s**, step-up `160 → 230 W` ramped smoothly in **8.75 s** (`-0.1 W` err, servo span 16), step-down `230 → 140 W` dropped cleanly in **3.25 s** (servo span 14) with zero oscillation.
  - [x] **`pcb_temp_c` at `t = 0` & thermal tracking:** Boot conversion fix confirmed (`20 °C` live at `t = 0 s`); virtual drum ODE (`dT: 0 → 10.6 °C`) + measured tire warm-up accounted for the `-10.8 W` `quick_steady_start → quick_steady_late` drop exactly.
  - [x] **Page `0xF4` diagnostics:** 28 packets confirmed zero mid-ride reboots or `APP_ERROR` faults (`bootCount = 2`, `SREQ`, `lastErrorCode = 0`, `lastLine = 0`, no `device_reboot` markers).

> [!NOTE]
> **Suggested Optional Follow-Up Tests (Non-Blocking for Phase 6):**
> 1. **PM-Paired ERG Check (`erg_pm_paired_check.json`):** Because Run 2 ran standalone (`PM = 0xFFFF`), running `erg_pm_paired_check.json` with external PM `40894` paired to the roller is recommended to verify on-bike that `v2.0.2`'s time-windowed PM averaging eliminates the `v2.0.1` ~30 s ERG limit cycle.
> 2. **Live `pcb_temp_c` Rise Check:** `pcb_temp_c` reported `20 °C` at `t = 0` and stayed flat at `20 °C` across the short 15-min run (~8.5 min mag-on); confirm a `≥ +1 °C` increment on a longer ride (or 3-min warm-enclosure bench check) to prove periodic NCT75 one-shot re-triggering updates dynamically.
