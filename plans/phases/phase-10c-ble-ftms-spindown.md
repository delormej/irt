# Phase 10C — BLE FTMS Spin-Down Calibration (`0x2AD9` Op `0x13` / `0x2ADA` Op `0x14`)

**Status:** 📝 Planned *(optional standards-compliant follow-up to Phase 10A/10B)*  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Prerequisites:** Firmware `v2.2.0` (Phase 10A) & PWA Dual-Transport Mode (Phase 10B)  
**Target Components:** `firmware/emotion/`, `firmware/emotion_test/`, `pwa/`  
**Target Firmware Version:** Next minor release after `v2.2.0` (e.g., `v2.3.0`, or bundled with Phase 10D if released together)

**In Scope:**
- Standard Bluetooth SIG FTMS **Spin Down Control** (`0x2AD9` Op `0x13`) and **Spin Down Status** (`0x2ADA` Op `0x14`) mapped directly onto the existing `calibration.c` **Mag-OFF (`F_rr`)** state machine
- Advertising `Spin Down Control Supported` bit (`bit 15`) in FTMS Target Setting Features (`0x2ACC`)
- Extending `ble_ftms_ind_queue_t` to support variable-length Control Point response indications (`3 B` normal, `7 B` for Op `0x13` Start returning target speed window)
- Keeping BLE `0x2AD2` (Indoor Bike Data) live speed notifications active at 1 Hz while `calibration_is_active()` is true
- PWA encoder/decoder, capability flag (`canSpinDown`), and `SpinDownCalibrationCard` support for standard Mag-OFF spin-down over BLE FTMS (with explicit gating of Mag-ON `k_gap` and `skip_warmup` to ANT+ USB or Phase 10D)
- Unit tests on both firmware (CuTest) and PWA (Vitest)

**Strictly Out of Scope:**
- Mag-ON (`k_gap`) calibration or bench `skip_warmup` override over standard FTMS (no standard FTMS opcode exists; handled by **Phase 10D**)
- IRT-proprietary settings (`0xF0–0xF5`), direct servo positioning, boot diagnostics, or sleep/charger/DFU triggers (handled by **Phase 10D**)
- External BLE Cycling Power Meter (`0x1818`) pairing (handled by **Phase 10E**)
- Any changes under `firmware/nrf51sdk_7.2/` or `user_profile_t` 108-byte flash ABI

---

## 10C.1 Problem Summary & Goals

With Phase 10A (`v2.2.0`) and Phase 10B, riders can ride and control ERG / Simulation / Basic Resistance over BLE FTMS, but **spin-down calibration** still requires ANT+ USB:
- In firmware, `ble_ftms_codec.c` omits Target Setting Feature bit 15, rejects Op `0x13` with `0x02` (`Op Code Not Supported`), and rejects all Control Point commands (except `0x00`) with `0x04` while ANT+ calibration is active.
- In `firmware/emotion/main.c:539-553`, `cycling_power_send()` is skipped inside `if (calibration_is_active())`, which silently freezes BLE `0x2AD2` (Indoor Bike Data) during calibration.
- In the PWA, `deriveTrainerCapabilities()` hardcodes `canSpinDown: false` in BLE mode, and `bleFtmsProtocol.ts` only decodes the `spinDownSupported` bit from `0x2ACC`.

Implementing standard FTMS Spin Down Control unlocks **Mag-OFF (`F_rr`) rolling-resistance calibration** in **both the PWA and third-party apps** (Zwift, TrainerRoad, MyWhoosh) over BLE with zero custom protocols.

---

## 10C.2 Wire Contract (FTMS v1.0 `0x2ACC` / `0x2AD9` / `0x2ADA`)

> **Pre-implementation spec check:** Verify exact byte offsets, units, and enum values against Bluetooth SIG *Fitness Machine Service v1.0* (Tables 4.3, 4.16.2.19, 4.16.2.20, and 4.21) before locking Golden Vectors.

| Characteristic / Field | Value / Encoding | Notes |
| :--- | :--- | :--- |
| `0x2ACC` Target Setting Features | Add `BLE_FTMS_TARGET_SPIN_DOWN_CONTROL` (`1UL << 15`) | Existing bits 2, 3, 13, 14 unchanged (`0x0000E00C` LE: `0C E0 00 00`) |
| `0x2AD9` Op `0x13` (Spin Down Control) | `len == 2`: `[0x13, ctrl]` | `0x01` = **Start** → `calibration_request_start(CAL_MODE_MAG_OFF, false)`<br>`0x02` = **Ignore / Stop** → `calibration_request_abort()`<br>Other param or length → `0x03` (`Invalid Parameter`) |
| `0x2AD9` Response to Op `0x13` (`0x01 Start`) | `[0x80, 0x13, result, spd_low_le(2), spd_high_le(2)]` (`7 B` on `0x01 Success`; `3 B` on error or `0x02 Ignore`) | Target speed window in `0.01 km/h` derived from `CALIBRATION_TARGET_SPEED_MPS` (`11.18 m/s` ≈ `40.25 km/h`; e.g., `low = 39.25 km/h`, `high = 41.25 km/h` — confirm exact tolerance window in §10C.5 D-2) |
| `0x2ADA` Op `0x14` (Spin Down Status) | `len == 2`: `[0x14, status]` | `0x01` = **Spin Down Requested** (on entry to warmup/accel)<br>`0x02` = **Success** (after `CAL_STATE_RESPONDING` with `success == true`)<br>`0x03` = **Error** (timeout, repedal, out-of-range `F_rr`, abort)<br>`0x04` = **Stop Pedaling** (on transition to `CAL_STATE_COAST_READY` / `CAL_STATE_COASTING`) |
| `0x2AD9` Control Guard | Require `has_control == true` (else `0x05`) | Op `0x13` (`0x02` Ignore) MUST remain **allowed while `cal_active == true`** so the user can cancel! Other commands (Op `0x04`, `0x05`, `0x11`, `0x12`, `0x01`, `0x07`, `0x08`) continue returning `0x04` while `cal_active == true`. |

### Critical State-Transition & Telemetry Contract
1. **Emit `0x2ADA` Op `0x14` on edge transitions only** (not every 4 Hz tick!) using a tiny `uint8_t last_ftms_cal_state` tracker (~1 B RAM) so BLE notifications aren't flooded.
2. **State mapping from `calibration_state_e` (`calibration.h:42-50`):**
   - `CAL_STATE_WARMUP` / `CAL_STATE_ACCEL` (entry) → `0x14, 0x01` (*Spin Down Requested*)
   - `CAL_STATE_COAST_READY` / `CAL_STATE_COASTING` (entry) → `0x14, 0x04` (*Stop Pedaling*)
   - `CAL_STATE_RESPONDING` (`success == true`) → `0x14, 0x02` (*Success*)
   - `CAL_STATE_RESPONDING` (`success == false`) → `0x14, 0x03` (*Error*)
   - Abort via `0x13, 0x02` or ANT+ abort → `0x14, 0x03` (*Error*) if active
3. **Live speed during calibration (`main.c:539-553`):**
   - Call `ble_ant_ftms_ibd_send_1hz(&m_current_state)` (or split `ble_ftms_indoor_bike_data_send` out of `cycling_power_send` without enabling CPS power spikes) during `calibration_is_active()` so the PWA and Zwift/TrainerRoad see real-time speed during warmup, acceleration, and coasting.
   - Keep `instant_power = 0` or current value clearly defined; verify no third-party app aborts calibration on `0 W` IBD frames.
4. **Concurrent ANT+ / BLE calibration safety:**
   - If calibration was started over **ANT+**, a BLE client writing `0x13, 0x01` receives `0x04` (`Operation Failed`).
   - Whether a BLE client that owns `has_control` may abort an ANT+-initiated calibration via `0x13, 0x02` is decided in §10C.5 D-3.
   - On BLE disconnect during calibration: **do NOT abort** an in-progress calibration if rider is coasting? Actually, if started via BLE and disconnected, either let firmware finish safely (saves `F_rr` if valid or times out cleanly via existing `calibration.c` stage caps + WDT reload) — document choice in §10C.5 D-4.

---

## 10C.3 Architecture & Concrete File-by-File Plan

### Firmware (`firmware/emotion/` & `firmware/emotion_test/`)
1. **`services/ble_ftms_codec.h/.c`:**
   - Add `BLE_FTMS_TARGET_SPIN_DOWN_CONTROL` (`1UL << 15`), `BLE_FTMS_OP_SPIN_DOWN_CONTROL` (`0x13`), `BLE_FTMS_STATUS_SPIN_DOWN` (`0x14`), spin-down control/status constants, and target speed low/high constants.
   - Expand `ble_ftms_ind_queue_t` from fixed `3 B` to `len + buf[7]` (`BLE_FTMS_CTRL_RSP_MAX_LEN = 7u`, **+5 B RAM**, keeping total `m_ftms` well under budget).
   - Update `ble_ftms_decode_ctrl_pt()` to accept Op `0x13` (`0x01` Start rejected with `0x04` if `cal_active`; `0x02` Ignore **permitted** even when `cal_active == true`).
   - Add `ble_ftms_encode_ctrl_rsp_spindown()` (7 B) and `ble_ftms_encode_status_spindown(uint8_t status, uint8_t out[8])`.
   - Keep zero `APP_ERROR_CHECK`, zero `double` (`__aeabi_d*`), and `VLOC_STACK`.
2. **`services/ble_ftms.h/.c`:**
   - Pass variable-length `rsp_len` through `send_ctrl_pt_indication()` and `ble_ftms_ind_queue_*()`.
   - Track `last_cal_state` / `last_cal_success` (or call from `main.c` via `ble_ant_ftms_notify_spindown(uint8_t status)`).
3. **`ble_ant.h/.c`:**
   - Add `ble_ant_ftms_notify_spindown(uint8_t status)` and a thin 1 Hz IBD helper usable during `calibration_is_active()`.
4. **`main.c`:**
   - Handle `BLE_FTMS_OP_SPIN_DOWN_CONTROL` in `on_ftms_command()`:
     - `0x01` Start → `on_request_calibration((uint8_t)CAL_RX_START_MAG_OFF, false)`
     - `0x02` Ignore → `on_request_calibration((uint8_t)CAL_RX_ABORT, false)`
   - In the 4 Hz tick `if (calibration_is_active())` branch (`main.c:539-545`), emit edge-triggered `0x2ADA` Op `0x14` status notifications and 1 Hz `0x2AD2` live speed notifications.
   - Ensure `calibration_tx_state_get()` transition out of `CAL_STATE_RESPONDING` back to `CAL_STATE_IDLE` doesn't suppress the terminal `0x02`/`0x03` notification!
5. **`emotion_test/services/test_ble_ftms.c`:**
   - Update `0x2ACC` golden vector (`0C E0 00 00`).
   - Add tests for `0x13` Start (`7 B` indication), `0x13` Ignore during `cal_active`, `0x13` bad param/length (`0x03`), `0x13` Start while already calibrating (`0x04`), `0x14` status encodings, and variable-length (`3 B` + `7 B`) indication queue pacing/coalescing.

### PWA (`pwa/src/`)
1. **`ble/bleFtmsProtocol.ts`:**
   - Add `FTMS_CP_OP.SPIN_DOWN_CONTROL = 0x13`, `FTMS_STATUS_OP.SPIN_DOWN_STATUS = 0x14`, `FTMS_SPIN_DOWN_CTRL`, `FTMS_SPIN_DOWN_STATUS`.
   - Extend `decodeFtmsControlResponse()` to parse optional 4-byte target speed range (`targetSpeedLowKmh`, `targetSpeedHighKmh`) when `opCode === 0x13 && result === 0x01 && len >= 7`.
   - Extend `decodeFtmsStatus()` to parse `0x14` Spin Down Status (`requested` / `success` / `error` / `stop_pedaling`).
   - Add `encodeSpinDownControl(action: 'start' | 'ignore')`.
   - Maintain **zero imports** in `bleFtmsProtocol.ts`.
2. **`ble/webBluetoothFtms.ts` & `hooks/useBleFtmsDevice.ts`:**
   - Add `startSpinDown()` / `abortSpinDown()` methods routed through the serialized `0x2AD9` FIFO queue.
   - Track `spinDownStage`, `spinDownTargetSpeedMps`, `spinDownResponse` state from `0x2AD9` response + `0x2ADA` Op `0x14` notifications.
3. **`hooks/useTrainerDevice.ts`:**
   - Gate `canSpinDown` on `ble.ftmsFeatures?.spinDownSupported === true` (and `ble.hasControl`) in BLE mode — **fails closed** cleanly against `v2.2.0` rollers!
   - Add `canSpinDownMagOn` and `canSkipWarmup` flags (false for plain FTMS; true for ANT+ and Phase 10D Admin Service).
4. **`components/SpinDownCalibrationCard.tsx` & `App.tsx`:**
   - Allow **Rolling Resistance (Mag-OFF)** spin-down over BLE when `caps.canSpinDown` is true; keep **Magnet Strength (Mag-ON)** disabled with a clear note (*"Requires ANT+ USB or IRT Admin BLE (Phase 10D)"*).
   - Note that standard FTMS `0x14` does **not** report measured coast time (`ms`), temperature (`°C`), or warmup flywheel tick count — show live speed + stage stepper + pass/fail cleanly, and enhance with full metrics when Phase 10D Admin Service is present!
5. **Tests:**
   - Extend `bleFtmsProtocol.test.ts`, `webBluetoothFtms.test.ts`, `useTrainerDevice.test.ts`, and `spinDownHelpers.test.ts`.

---

## 10C.4 Resource Budget & Risk Assessment

| Resource | Phase 10A (`v2.2.0`) Baseline | Estimated Phase 10C Delta | Remaining Headroom |
| :--- | :---: | :---: | :--- |
| **Flash (`.bin`)** | `45,360 B` | **`+350 to +650 B`** | ~`75,800 B` under `121,856 B` DFU ceiling (~`13,900 B` under dual-bank `59,904 B`) |
| **App RAM (free)** | `800 B` (`__StackLimit - __HeapLimit`) | **`-6 to -12 B`** (`ind_queue` +5 B, `last_cal_state` 1–2 B) | ~`788 B` free |
| **S310 GATT Attr Table** | 4 services (`GAP/GATT/DIS/CPS/FTMS`) | **`0` new attributes** | Unchanged! |
| **Advertising Payload** | `30 B / 31 B` | **`0 B`** | Unchanged! |
| **Flash ABI (`user_profile_t`)** | `108 B` | **`0 B`** | Unchanged! |

### Key Hazards & Mitigations
1. **Stuck `0x2AD2` speed during calibration:** Fixed explicitly by keeping 1 Hz IBD speed notifications running inside `if (calibration_is_active())`.
2. **Third-party app compatibility (`0x13` Start while already moving / warmup gate):** e-Motion's `calibration.c` runs a 35,000-tick (~5 min) warmup before `CAL_STATE_ACCEL`. Confirm in §10C.5 D-1 whether Zwift/TrainerRoad time out during a 5-minute FTMS spin-down!
3. **`0x2ADA` `0x14` timing vs `0x2AD9` `0x80` indication ordering:** Send the `0x2AD9` Control Point indication (`[0x80, 0x13, 0x01, ...]`) **before** emitting the first `0x2ADA` `[0x14, 0x01]` notification (matching `ble_ftms.c:300-317`).
4. **Zero `APP_ERROR_CHECK` / zero `double`:** Maintain all Phase 10A guardrails (`0` `__aeabi_d*` symbols).

---

## 10C.5 Decisions to Lock Before Implementation

1. **D-1 — Warmup Gate on Standard FTMS Op `0x13` Start:**
   - **Option A (Recommended):** Keep full `calibration.c` warmup (`skip_warmup = false`) on standard FTMS `0x13` Start for thermal accuracy (consistent with ANT+ Page `0x01`), and document the ~5 min warmup in UI copy. Validate against Zwift/TrainerRoad timeout limits during bench testing.
   - **Option B:** Skip warmup on FTMS `0x13` Start if third-party apps time out after 60–120 s (trade-off: cold-tire `F_rr` bias).
2. **D-2 — Target Speed Window in `0x2AD9` `0x80` Response:**
   - **Option A (Recommended):** Center on `CALIBRATION_TARGET_SPEED_MPS` (`11.18 m/s` = `40.25 km/h`) with ±`0.5 m/s` (`38.45..42.05 km/h`, i.e., `3845..4205` raw `0.01 km/h`).
   - **Option B:** Asymmetric window slightly above threshold (`40.25..42.05 km/h`) to ensure riders reliably cross `11.18 m/s`.
3. **D-3 — `0x13, 0x02` (Ignore) During ANT+-Initiated Calibration:**
   - **Option A (Recommended):** Allow `0x13, 0x02` whenever `has_control == true && cal_active == true` (keeps cancel simple and safe).
   - **Option B:** Track calibration owner (`CAL_SRC_NONE / ANT / BLE`) and reject cross-transport abort.
4. **D-4 — Disconnect During Active BLE Calibration:**
   - **Option A (Recommended):** Let `calibration.c` finish or hit its bounded stage timeout naturally (already WDT-fed, max ~10 min, fails safely without corrupting `F_rr`).
   - **Option B:** Abort immediately on `BLE_GAP_EVT_DISCONNECTED` if started over BLE.

---

## 10C.6 Verification & Rollout Checklist

1. **Firmware (Docker, from `firmware/`):**
   - `./docker-build.sh test` — all CuTest suites pass (including new Op `0x13`/`0x14` and variable-length indication queue tests).
   - `./docker-build.sh clean && ./docker-build.sh` and `./docker-build.sh debug` (restore release).
   - Verify `0` `__aeabi_d*` symbols, `.bin` under `121,856 B` (and `59,904 B` dual-bank), free RAM `>= 750 B`.
2. **PWA (from `pwa/`):**
   - `npm test && npm run build` pass; `bleFtmsProtocol.ts` stays zero-import.
3. **Hardware Bench Bring-Up:**
   - Verify `v2.2.0` roller keeps `canSpinDown: false` (fail-closed) when connected via BLE.
   - Verify updated firmware in **nRF Connect**: `0x2ACC` bit 15 = 1, `0x13 01` returns 7 B indication + `0x14 01`, `0x2AD2` speed stays live, coast emits `0x14 04`, pass emits `0x14 02`, cancel `0x13 02` emits `0x14 03`.
   - Verify full **Mag-OFF spin-down** in the PWA over BLE and compare saved `F_rr` against ANT+ readback.
   - Smoke-test **Zwift / TrainerRoad** spin-down flow (and watch for warmup timeout!).
