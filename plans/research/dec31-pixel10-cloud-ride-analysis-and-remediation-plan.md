# Dec 31 Ride Analysis (`E-Motion 14927` Pixel 10 BLE + Zwift ANT+) & Remediation Plan

**Date:** 2026-12-31  
**Source:** `gs://irt-emotion-cloud-rides/rides/2026/12/31/` + `data/25557441492_ACTIVITY.fit`  
**Setup:** `E-Motion 14927` (FW `v2.10.1`, `small` magnets, `kGap=0.976`, `gapOffset=-24`) driven by Zwift over ANT+ FE-C, recorded via BLE on Pixel 10 (`IRT PWA (Android)`), plus two later desktop Linux sessions on `E-Motion 5680`.

> **Note:** The morning workout started at **13:43:26 UTC (08:43:26 EST)**, 23 minutes before commit `754fd4bf` (14:06:27 UTC) added `d2vTimeoutMs` / `fwFlagTimeoutMs` expiration to `StandingValidator`. The Pixel 10 was therefore running the pre-`754fd4bf` PWA build.

---

## Part 1: Complete Findings

### 1.1 Ride Inventory (2026-12-31)

| Ride ID (EST) | Client / Roller | Duration | Status | Lines / `0xF9` pkts | Notes |
| --- | --- | --- | --- | --- | --- |
| `697d7773` (08:43:27–09:33:03) | Android / `14927` | 49.6 min | `finalized` | 22,285 / **411** | Main workout. Normal boot (`OFF`, `uptimeS: 46`). `0xF9` auto-stopped at **08:45:10.445** before pedaling started (~08:45:51). |
| `c5cd51e8` (09:34:52) | Android / `14927` | 0 s | **deleted** | **0** / 0 | Empty duplicate created in the **same second** as `d7352839`. Deleted from GCS + `_rides/`. |
| `d7352839` (09:34:53–09:34:56) | Android / `14927` | 2.8 s | **deleted** | 39 / 12 | Unfinalized reconnect (`chunks/` only, no `raw.jsonl`). Deleted from GCS + `_rides/`. |
| `20dfb010` (09:35:06–09:36:03) | Android / `14927` | 57.3 s | `finalized` | 659 / 213 | First time today `0xF9` ran while riding. **Roller crashed at ~09:36:00.** |
| `59c84222` (09:36:26–09:49:01) | Android / `14927` | 12.6 min | `finalized` | 8,711 / 3,019 | Post-crash reconnect (`bootCount: 2`, `SREQ + APP_ERROR`, `0xBEEF`, line `1014`, `uptimeS: 25`). |
| `c9d02273` (12:00:34–12:02:57) | Linux / `5680` | 2.4 min | `finalized` | 1,152 / 574 | Later desktop session (no PM). |
| `fa1f9b24` (12:00:34) | Linux / `5680` | 0 s | **deleted** | **0** / 0 | Empty duplicate created **1 s after** `c9d02273`. Deleted from GCS + `_rides/`. |

### 1.2 SoftDevice / SDK Assertion Crash (`E-Motion 14927`)

- **Pre-crash tail (`20dfb010`):** Last `0xF9` and roller notification arrived at **`09:35:59.913`** (`seq=0xD4`). Only the BLE power meter (`0x2A63`, `crank=35904..35910`) continued from `09:36:00.071` to `09:36:03.977`.
- **Post-crash boot diagnostics (`59c84222`):**
  - Raw `0xF4`: `F4 02 84 EF BE F6 03 1A`
  - Decoded: `bootCount: 2`, `resetReasonMask: 132` (`SREQ | APP_ERROR`), `lastErrorCode: 48879 (0xBEEF)`, `lastLine: 1014 (0x03F6)`, `uptimeS: 26` (~09:36:00 EST reboot).
- **Code attribution:**
  - `0xBEEF` is `DEAD_BEEF` truncated to `uint16_t` from `assert_nrf_callback()` (`firmware/emotion/ble_ant.c:170-172`) → `app_error_handler()` (`firmware/emotion/main.c:213-250`).
  - Zero `ASSERT()` macros exist at line `1014` in `firmware/emotion/` or `firmware/nrf51sdk_7.2/`, strongly indicating an **internal SoftDevice S310 v2.0.1 assertion**.
  - `boot_diag_latch_error()` (`firmware/emotion/libraries/boot_diag.c:78-96`) records `last_file_hash` in `.NoInit` RAM, but `boot_diag_encode_page_f4()` (`boot_diag.c:105-128`) does not serialize it over the wire.
- **Trigger context:** `20dfb010` was the **first time today** that 50 Hz `0xF9` TWI1/PPI polling + 4 Hz raw `sd_ble_gatts_hvx` ran simultaneously with active pedaling, `0xF6`/`0xF7` Admin notifications, `0x2AD2`/`0x2A63`/`0xF1` BLE notifications, and Zwift ANT+ FE-C ERG control. (`697d7773` never ran `0xF9` while pedaling; `59c84222` later ran ~9 min active without crashing.)

### 1.3 Cloud Gaps vs. Android App Switching & Burst Poisoning

- **No cloud drops occurred during active streaming.** Every multi-minute gap had **contiguous Admin sequence numbers (`+1` mod 256)** across the gap, followed by a massive notification flush burst when returning to Chrome:
  - `697d7773` (6 gaps, **8.1 min total**): `08:48:47→08:51:23` (156.5 s, 1,124 lines in 1.3 s), `08:55:52→08:58:09` (136.4 s, 973 lines in 1.3 s), `09:05:10→09:05:22` (12.0 s), `09:12:31→09:12:58` (27.1 s), `09:19:34→09:21:39` (125.3 s, 929 lines in 1.3 s), `09:23:19→09:23:45` (26.6 s).
  - `59c84222` (1 gap, **3.5 min**): `09:44:05→09:47:36` (211.3 s, Admin `seq 8→9`, **2,586 lines flushed in 0.8 s**).
- Android Chrome suspended the PWA JS thread while backgrounded/locked (even though `useWakeLock` keeps the screen awake while the Ride tab is visible in the foreground).
- **Side effect on backend summary:** In `59c84222`, `summary.json` reported **`raw_model` RMSE = `72.94 W`** and **`pm_lag_a2_corr = 0.363`** because the `09:47:37` flush burst paired ~25 buffered `215–234 W` `0x2AD2` packets against a single `154 W` PM reading. Filtering to `v > 5 m/s, P > 80 W` gives RMSE `32.2 W` (mean `-10.8 W`).

### 1.4 Duplicate / Orphaned Cloud Rides

- `c5cd51e8` + `d7352839` were created in the exact same second (`14:34:52Z`); `c9d02273` + `fa1f9b24` were created 1 second apart (`17:00:33Z` vs `17:00:34Z`).
- **Root cause:** In `pwa/src/cloud/useCloudStream.ts:350-363`, the auto-start `useEffect` checks `!managerRef.current?.isActive`, which stays `false` while `await manager.start()` awaits `POST /api/v1/rides` (`cloudStreamManager.ts:140-165`). A re-render during that HTTP round-trip launches a second ride and orphans the first in `streaming` status.

### 1.5 Standing vs. Seated Detection Failure (Four Stacked Causes)

1. **`0xF9` auto-stopped before pedaling (`697d7773`):**
   - `firmware/emotion/main.c:631-638` and `raw_stream.c:262-280` stop `0xF9` after `RAW_STREAM_IDLE_TIMEOUT_TICKS = 480` (120 s at 4 Hz) of zero speed.
   - `pwa/src/App.tsx:882-907` auto-starts `0xF9` once on connect (`autoStreamAttemptedKeyRef`) while speed is `0.0 m/s`, never resets when `0xF9` stops, and never restarts when pedaling starts. Result: `0xF9` stopped at **08:45:10.445** (0 seq gaps, 0 overruns), leaving all 48 riding minutes blind (`source: "fw_0xf7"`, `peakSurgeG: 0`).
2. **Stale `d2v` kept the pill stuck on screen 13–18 s after `fwF=0`:**
   - Pre-`754fd4bf` `pwa/src/model/standingValidator.ts` had no `d2vTimeoutMs` or `fwFlagTimeoutMs`. With 1 Hz `0x2AD2` (> `D2V_MAX_STEP_MS = 600`), `d2vRmsMps` froze above `0.15 m/s`.
   - Observed tap deltas after last `fwF=1`: `08:53:37` (**+16.88 s**), `09:02:47` (**+0.91 s**), `09:06:22` (**+0.73 s**), `09:17:36` (**+13.44 s**, 27 consecutive `fwF=0` packets in between), `09:31:36` (**+18.13 s**).
   - `releaseHoldMs = 2000` also added 2 s of tail latency after short spikes.
3. **Firmware `0xF7` `standing_freeze` false-positives on low cadence & shifts:**
   - In `697d7773`, grinding at **64–67 rpm, 185–195 W** (`08:53:37→08:54:25`) latched `erg_standing_gate_update()` (`firmware/emotion/libraries/erg_diag.c:25-79`) `True` for **45.5 s**, clearing as soon as cadence climbed to 77–89 rpm. (2× cadence at 65 rpm = 2.17 Hz, aliasing right next to the 4 Hz Nyquist frequency of `2.0 Hz`.)
   - Three additional `fw_0xf7` triggers (`09:06:07`, `09:06:22`, `09:31:36`) coincided directly with `shift_event` markers.
4. **Wideband `0xF9` RMS thresholds (`0.12 g / 0.08 g`) sit far below seated vibration:**
   - Moving `surgeRmsG` (X-axis, 50 Hz, DC-removed 2 s RMS):
     - `20dfb010` (n=213): **100.0% > 0.12 g**, p10 `0.184 g`, median **`0.234 g`**, p90 `0.369 g`, max `0.463 g`.
     - `59c84222` (n=2,947): **94.1% > 0.12 g**, p10 `0.135 g`, median **`0.202 g`**, p90 `0.246 g`, max `0.517 g` (98.1% overall > `0.08 g`; stationary median `0.050 g`).
   - Result: triggered **0.5 s** into `20dfb010` and **0.1 s** into `59c84222`; after tapping "Not Standing" (`09:35:20`, `09:36:29`), `StandingValidator` stayed **permanently `suppressed`** for the rest of both rides.
   - **5 s Hann-windowed FFT breakdown (`59c84222` & `20dfb010`):**

| Regime | Total RMS | 0.5–2.0 Hz (1× cad) | 2.0–4.0 Hz (2× cad) | 4–10 Hz (wheel/frame) | 10–25 Hz (drum/vib) | Top Peaks |
| --- | --- | --- | --- | --- | --- | --- |
| Stationary (`59c84222`, decel) | `0.083 g` | `0.026 g` | `0.026 g` | `0.057 g` | `0.049 g` | 7.8 Hz |
| Typical seated (91 rpm, 160–200 W) | `0.205 g` | `0.030–0.056 g` | `0.055–0.087 g` | `0.120–0.171 g` | `0.112–0.154 g` | 7.4–8.2 Hz, 4.0–4.2 Hz |
| Big surge (`20dfb010` @ `09:35:27`, 80 rpm) | `0.407 g` | `0.079 g` | **`0.166 g`** | **`0.295 g`** | `0.170 g` | **5.2 Hz (0.238 g)**, **2.6 Hz (0.175 g)** |
| Big surge (`59c84222` @ `09:36:48`, 86 rpm) | `0.460 g` | `0.037 g` | **`0.223 g`** | **`0.381 g`** | `0.170 g` | **5.4 Hz (0.334 g)**, **2.8 Hz (0.233 g)** |

   - Over 65–75% of typical seated RMS is vibration above 4 Hz (`7.4–8.4 Hz` and `10–25 Hz`), whereas standing/surge events triple the **2× cadence (`2.0–4.0 Hz`)** and **4× cadence (`4.0–6.0 Hz`)** components.

### 1.6 Additional Findings & Quarq FIT Verification

- **Trainer power accuracy (`697d7773`):** `Trainer − PM` mean **`-5.3 W`**, median `-5.0 W`, RMSE **`11.8 W`** (n=2,823, `v > 5 m/s`, `P > 80 W`); PM L/R balance mean `51.6%`. Thermal `drumDeltaTC` climbed smoothly `0.0→6.0 °C`. Battery `7.96 V`.
- **Quarq PM ID confirmed via `data/25557441492_ACTIVITY.fit` (Dec 30 Garmin recording):**
  - `dev_type=11`, `mfg=7` (Quarq), `serial=40894`, `prod=38151`, `sw=100`, `batt_v=711`, `source_type=1` (ANT+) → **Quarq ANT+ ID is confirmed `40894`.**
  - `dev_type=17`, `mfg=93` (Inside Ride), `serial=1442658895`, `prod=21064`, `sw=410`, `source_type=1` (ANT+) → e-Motion FE-C.
  - **Root cause of `23780` in cloud logs:** `formatPowerMeterDeviceId()` in `pwa/src/ble/bleFtmsProtocol.ts:706-718` computes an **FNV-1a 16-bit hash of the Web Bluetooth `device.id`** whenever DIS `serialNumber` is absent. That synthetic BLE hash (`23780`) leaked into `session_meta.powerMeter.deviceId` / `rideMetadata.pmAntId` / `summary.json`, making it look like an ANT+ ID mismatch against `40894`.
- **Internal ANT+ PM pairing cleared mid-ride (`697d7773`):** At `08:59:41.645`, PWA sent `TX Power Adjust (0xF3): F3 FF FF 02 02 04 24 7F` (`persist: false`, matching "Unpair temporarily" in `pwa/src/App.tsx:5493-5511` right after writing `0x37` at `08:59:15`). `0xF6` switched from `pm=valid` (294 pkts, `off=+6..+10 W`) to `pm=inv` / `off=+0W` immediately afterward.
- **Magnet type metadata mismatch:** All manifests say `mag=large` because `pwa/src/cloud/cloudConfigStorage.ts:10-15` defaults `rideMetadata.magnetType` to `'large'`, which shadows the live `magnetType` prop in `pwa/src/cloud/useCloudStream.ts:310-312`. `backend/src/irt_cloud/analysis/live_erg.py` then overrides to `'small'` from `0xF5`/`session_meta`, so `manifest.json` and `summary.json` disagree.

---

## Part 2: Prioritized Step-by-Step Remediation Plan

### Phase A — Cloud Integrity, Metadata & Burst Resilience *(No Firmware Changes)*

1. **Fix duplicate-ride race (`CloudStreamManager` + `useCloudStream.ts`):**
   - Guard `start()` with an in-flight promise / `starting` state so concurrent React effects reuse the active start promise instead of calling `POST /api/v1/rides` twice.
   - Add unit tests proving concurrent `start()` calls create exactly one ride.
2. **Fix `magnet_type` and synthetic BLE `pmAntId` metadata mismatches:**
   - Stop `cloudConfigStorage.ts`'s default `'large'` placeholder from shadowing live `fecMagCal.magnetType` in `useCloudStream.ts`.
   - Do not populate `pmAntId` with a synthetic FNV-1a BLE hash (`23780`) when the power meter is connected over BLE without a true ANT+/serial ID (preserve `40894` from `fecPowerAdjust.powerMeterId` / user config).
   - Surface a subtle indicator when `fecPowerAdjust.powerMeterId === 0xFFFF` (RAM temporarily unpaired).
3. **Make `live_erg.py` immune to Chrome background-flush bursts:**
   - Detect notification flush bursts (dense arrival spikes after gaps, e.g. >5 `0x2AD2` packets within 250 ms or inter-arrival gaps >3 s) and exclude them from steady-state Trainer-vs-PM pairing, RMSE, and `pm_lag_a2_s` correlation.
   - Add a regression test replicating the `59c84222` `09:47:36` burst.
4. **Emit `visibilitychange` markers for Android backgrounding:**
   - Record `app_backgrounded` / `app_resumed` markers with `hiddenDurationS` so multi-minute JS-suspension holes are explicitly explained in raw logs.
5. **Orphaned GCS cleanup (done):**
   - Deleted `c5cd51e8` and `fa1f9b24` (0-line empty duplicates) and their `_rides/` index entries from `gs://irt-emotion-cloud-rides`. (`d7352839` kept for now as it holds 39 telemetry lines.)

### Phase B — `0xF9` Lifecycle & `StandingValidator` Resilience *(No Firmware Changes)*

6. **Smart `0xF9` lifecycle (solve the 120 s idle auto-stop):**
   - In `pwa/src/App.tsx`, track manual user disablement (`autoStreamDisabledByUserRef`) and automatically start/restart `0xF9` when moving (`speedMps > 2.0`) if `ble.rawStreamConfig.accel` is `false` (e.g., after the firmware's 120 s zero-speed timeout fired), with a cooldown guard so commands are never spammed.
7. **Fix `StandingValidator` suppression latch & release tail latency:**
   - Add a bounded `maxSuppressedMs` timeout (e.g., 25 s) so a single tap cannot permanently blind detection for an entire ride when baseline vibration stays above the release threshold.
   - Shorten `releaseHoldMs` from `2000 ms` to `800 ms` so the pill clears promptly once you sit back down.
   - Enrich `standing_validation` marker details with `signalClearedTsMs`, `peakD2vMps`, and `fwStandingFlag` context for clean latency measurement.

### Phase C — Redesign `0xF9` Standing Detector Using Real Data *(No Firmware Changes)*

8. **Offline replay over `20dfb010` + `59c84222` (42,482 samples):**
   - Compare current wideband RMS (`0.12 g / 0.08 g`) against a zero-allocation **2nd-order IIR band-pass (`0.7–3.8 Hz`) RMS** filter (and cadence-band energy) to verify seated false positives drop sharply while surge windows (`09:35:27`, `09:36:48`) remain clearly separated.
9. **Implement winning band-pass detector in `StandingValidator`:**
   - Replace wideband RMS gating for `0xF9` with the validated band-pass RMS filter, keeping zero per-sample allocations and existing fallback compatibility.
   - Add unit tests replaying representative quiet seated, high-cadence, and surge waveforms captured from today's logs.

### Phase D — Firmware Stability & `erg_standing_gate` Hardening *(HOLD — Pending Review Before Any `firmware/` Edits)*

What Phase D actually changes (and why):
10. **Expose `last_file_hash` in crash diagnostics:**
    - Right now, when the roller asserts (`0xBEEF`), `boot_diag.c` saves a 16-bit hash of the crashing filename in `.NoInit` RAM, but Page `0xF4` is full (8 bytes) and drops it. Adding a lightweight way to read `last_file_hash` lets future crashes pinpoint the exact source file without hooking up a J-Link debugger.
11. **Stagger raw stream BLE notifications across 4 Hz sub-ticks:**
    - Currently `ant_4hz_timeout_handler()` (`main.c`) runs `cycling_power_send()` (`0x2AD2`/`0x2A63`/`0xF1` on sub-tick `0`, `0xF6`/`0xF7` on sub-tick `2`) and then calls `raw_stream_drain_ticks()` + `raw_stream_drain_accel()` on **every** 4 Hz tick. Staggering `0xF9`/`0xF8` drains onto sub-ticks `1` and `3` reduces peak SoftDevice S310 TX buffer & radio contention when Zwift ANT+ FE-C is active.
12. **Audit `accelerometer_stream_poll()` TWI1/PPI & S310 concurrency:**
    - Inspect the exact `sd_ppi_*` / `sd_ble_gatts_hvx` / TWI1 interactions that only run when `0xF9` is active during riding, since `20dfb010` was the first ride today with `0xF9` active under Zwift ANT+ load and crashed with S310 `DEAD_BEEF` line `1014`.
13. **Harden `erg_standing_gate_update()` (`erg_diag.c`) against low-cadence grinding & shifts:**
    - Add a shift/step blanking window and tune thresholds/filtering so steady 65 rpm grinding doesn't latch `standingFreeze` for 45 s (and keep `0xF7` consistent with Phase 19D offline findings).
14. **Bench soak test & firmware release checklist:**
    - Run a 15-min simultaneous BLE Admin (`0xF9` + `0xF6`/`0xF7` + `0x2AD2` + `0x2A63`) + simulated Zwift ANT+ FE-C stress soak checking `0xF4` `bootCount` / `hasErrorReset`, then run the full `irt-firmware-release` checklist (Docker CuTest, release/debug builds, zero `__aeabi_d*`, RAM/DFU ceiling checks, hardware smoke test).

---

## Verification Matrix

| Phase | Scope | Status | Verification Gate |
| --- | --- | --- | --- |
| **Phase A** | `useCloudStream`, `cloudStreamManager`, `cloudConfigStorage`, `live_erg.py`, `app.py` | ✅ Done & audited (0 blockers) | `pwa`: 555/555 + build; `backend`: 89/89; `59c84222` RMSE `73.13 → 15.41 W` |
| **Phase B** | `App.tsx` + `rawStreamPolicy.ts` `0xF9` lifecycle, `standingValidator.ts` suppression/release | ✅ Done & audited (0 blockers) | `pwa`: 555/555 + build (calibration `ERR_BUSY_CAL` gate verified) |
| **Phase C** | Offline replay + `0.7–3.8 Hz` RBJ Butterworth band-pass in `standingValidator.ts` | ✅ Done & audited (0 blockers) | TS replay: `59c84222` `100.0% → 2.3%`, `20dfb010` `100.0% → 28.6%` |
| **Phase D** | `boot_diag` `0xFA`, quiet sub-tick `1`/`3` raw drain, `sd_twi_hw_master.c` hardening, `erg_standing_gate` `12 B` streak/blanking (`v2.10.2`) | ✅ Released & `#62350` smoke-tested; **`#14927` soak pending** | CuTest `244/244`; `.bin` `57,464 B` (`64,392 B` margin); `576 B` free RAM; `0` `__aeabi_d*`; `irt-emotion.cloud.run` live (`cddaf3b2`); `#62350` passed `37/37` ANT+/BLE/DFU/`0xFA` + level `SYSTEMOFF` (`372.6 s` → `120 s` silent) |

### `#62350` `v2.10.2` Hardware Smoke & A/B Tilt-Sleep Results

- **DFU & Cold Boot (`D3-W1` verified):** Flashed `IRT_V2_REV_A1_C_2_10_2.zip` (`57,464 B`, CRC16 `0x9096`) cleanly; cold boot (`reason=0x10` `OFF`, `boot=1`, `err=0x0000`), buttonless Admin DFU (`0xF0:0x64` `ACK_OK` at `dt=537 ms`), and clean re-flash passed.
- **Full ANT+ & BLE Coexistence + `0xFA`:** `37/37` passed (`0xF9` zero overruns / zero leaked packets on stop and BLE disconnect); Page `0xFA` verified live (`00 06 FA 02 00 00 00 00 00 00`).
- **A/B Tilt vs. Level WDT `SYSTEMOFF` Soak:**
  - Tilted (`0xF9` resting X `-0.1968 g`, only `0.055 g` margin to DC-coupled `0.252 g` `FF_MT`): run 1 stayed awake `> 440 s` (`boot=1`); run 2 entered `SYSTEMOFF` at `373.2 s` then woke at `+115.3 s` (`reason=0x10` `OFF`).
  - Level (`0xF9` resting X `-0.0149 g`, `0.237 g` margin): entered `SYSTEMOFF` cleanly at `372.6 s` and stayed completely silent (ANT+ & BLE) across the full `120 s` soak.

### Roadmap Follow-Up Steps

1. **Flash `v2.10.2` onto `#14927` & run 15-min ride/soak:** Update `E-Motion 14927` via `https://irt-emotion.cloud.run/` and run a 15-min Zwift ANT+ FE-C + BLE `0xF9` session — verifying zero `0xBEEF` resets on `0xF4` (and reading `0xFA` `last_file_hash` if any fault occurs), silent `0xF9` auto-restart on motion, and the `0.7–3.8 Hz` band-pass standing pill.
2. **`v2.10.3` — Tilt-immune HPF `TRANSIENT` wake-on-motion:** Switch normal `accelerometer_config()` and `m_wake_restore_seq` (`firmware/emotion/libraries/accelerometer.c:250-415`) from DC-coupled `FF_MT` (`0.252 g`, sensitive to static X-axis tilt) to the HPF-filtered `TRANSIENT` wake config already used in bare-metal WDT restore (`HPF_BYP = 0`, `0.252 g` relative to gravity), so rollers stored tilted sleep and stay asleep reliably.

### Remaining Phase D Audit WARNs Tracked

- `0xF9` 1-time startup `F_OVR` if enabled just before tick 1 (`D2-W1`), popped `0xF9` batch drop on `BLE_ERROR_NO_TX_BUFFERS` (`D2-W2`), superloop full `0xF8` packets on ticks 0/2 at high speed (`D2-W3`), `twi_master_recover()` enable ordering (`D3-W2`), and `erg_standing_gate` single-tick `0.51..1.5 m/s` spike / 65 rpm threshold tuning (`D4-W1`, deferred to Phase 19D observe-first validation).
