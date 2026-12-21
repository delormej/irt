# Phase 10E — PWA Secondary BLE Power Meter Pairing (CPS `0x1818`)

**Status:** 📝 Planned *(PWA only — zero firmware changes; can be implemented immediately in parallel with or ahead of 10C/10D)*  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Prerequisites:** Phase 10B (PWA Dual-Transport Mode)  
**Target Component:** `pwa/` (`irt_pwa` — **zero changes under `firmware/` or `cli/`**)

**In Scope:**
- Extending `bleFtmsProtocol.ts` `decodeCyclingPowerMeasurement()` (`0x2A63`) to parse **Pedal Power Balance** (bit 0), skip **Accumulated Torque** (bit 2), preserve **Wheel Revolution Data** (bit 4), and parse **Crank Revolution Data** (bit 5) for rollover-safe **cadence RPM**
- Adding a standalone BLE Cycling Power Service client (`pwa/src/ble/webBluetoothCps.ts`) + React hook (`pwa/src/hooks/useBlePowerMeter.ts`) managing an **independent second `BluetoothDevice` GATT connection** (e.g., 2025 SRAM RED / Quarq AXS, Favero Assioma, Garmin Rally, Stages, Wahoo)
- Optional read of Battery Service (`0x180F` / `0x2A19`) and Device Information Service (`0x180A`) on the paired BLE power meter
- Wiring BLE PM telemetry into **`RideView`** and **`CalibrationLabView`** in BLE mode (`powerMeterDevice`, `powerMeterConnectionState`, `powerMeterTelemetry` — currently hardcoded `null` / `'disconnected'` at `App.tsx:2432-2434`)
- Logging BLE PM `0x2A63` notifications and step markers into `antRecorder.ts` (`recordBleEvent`)
- Clean disconnect lifecycle (transport switch `BLE -> ANT+`, unmount, `gattserverdisconnected`, `connectEpoch` guard)
- Vitest unit tests covering Quarq / SRAM RED representative `0x2A63` byte payloads, uint16 rollover cadence math, coast/zero timeout, and dual-device mock GATT lifecycle

**Strictly Out of Scope:**
- Firmware changes (the nRF51 roller's on-device PM pass-through ERG loop remains ANT+-only; BLE PM is **app-side display, ΔW comparison, cadence, and CSV/JSONL logging**)
- Modifying the roller's paired ANT+ PM ID (`0xF3`) over BLE *(unlocked when Phase 10D lands; until then, Calibration Lab displays a reminder if comparing standalone roller vs. PM)*
- BLE Heart Rate (`0x180D`) or CSC (`0x1816`) sensor pairing (can follow the same pattern later)
- Automatic silent reconnect across page reloads (`navigator.bluetooth.getDevices()` is still uneven across browsers)

---

## 10E.1 Problem Summary & Real-World Device Facts

In Phase 10B BLE mode, the PWA passes no external power meter data (`App.tsx:2432-2434`):
- `RideView` cannot display **PM vs. Roller ΔW** or **true crank cadence RPM** (e-Motion `v2.2.0` has no cadence sensor).
- `CalibrationLabView` cannot capture synchronized **dual-power (`rollerWatts` vs `pmWatts`)** verification CSV/JSONL logs on dongle-free devices (macOS/Windows/Android Chrome).

Modern power meters such as the **2025 SRAM RED AXS (Quarq DZero-based)** transmit **ANT+ and BLE CPS (`0x1818`) continuously and simultaneously**. Web Bluetooth supports **multiple concurrent GATT connections in the same browser tab** — each `navigator.bluetooth.requestDevice()` prompt creates an independent `BluetoothDevice` session.

### Practical Limitations to Surface in UI Copy
1. **BLE 1:1 Connection on Power Meter:** Many power meters (including SRAM RED / Quarq) accept only **one BLE central at a time**. While the PWA is connected over BLE, a phone app (e.g., SRAM AXS) cannot connect over BLE simultaneously (though an **ANT+ bike computer** continues receiving data normally).
2. **Sequential User-Gesture Prompts:** Web Bluetooth requires one user click per `requestDevice()` chooser (connect roller first, then click **"Connect Power Meter (BLE)"**).
3. **App-Side Only (No On-Roller Pass-Through):** Pairing a BLE power meter in the PWA does **not** send PM watts to the e-Motion roller's internal ERG controller. During Calibration Lab accuracy sweeps, remind the user that if the roller is also paired to the same PM over ANT+, it will pass through PM watts instead of measuring standalone roller accuracy (once **Phase 10D** ships, the PWA can automatically write RAM-only `0xFFFF` to `0xF3` over BLE!).
4. **Browser/OS Compatibility:** Supported in Chrome/Edge on macOS, Windows 10+, ChromeOS, and Android. Not supported in iOS Safari.

---

## 10E.2 CPS (`0x1818` / `0x2A63`) Wire Contract & Cadence Math

Bluetooth SIG *Cycling Power Service v1.1*, Characteristic **`0x2A63` (Cycling Power Measurement)**:

| Byte Offset / Condition | Field | Type | Notes |
| :--- | :--- | :--- | :--- |
| `0..1` (always) | Flags | `uint16` LE | Bitfield driving optional field presence |
| `2..3` (always) | Instantaneous Power | `sint16` LE | Watts (may be signed) |
| `flags & 0x0001` | Pedal Power Balance | `uint8` (`0.5%`) | Optional; Bit 1 (`0x0002`) indicates reference (`0` = unknown, `1` = left) |
| `flags & 0x0004` | Accumulated Torque | `uint16` LE | Must skip `2 B` accurately when set (Bit 3 = torque source) |
| `flags & 0x0010` | Wheel Revolution Data | `uint32` + `uint16` (`6 B`) | Already parsed by `bleFtmsProtocol.ts:527-530` |
| `flags & 0x0020` | **Crank Revolution Data** | `uint16` revs + `uint16` last event time (`1/1024 s`) (`4 B`) | **New in 10E!** Required for Quarq / SRAM RED cadence RPM |

### Rollover-Safe Cadence Derivation (Pure Helper)
Given previous `(prevRevs, prevTime1024, prevSeenAtMs)` and current `(currRevs, currTime1024, nowMs)`:
- `dRevs = (currRevs - prevRevs) & 0xFFFF`
- `dTime1024 = (currTime1024 - prevTime1024) & 0xFFFF`
- If `dRevs === 0 || dTime1024 === 0`:
  - If `nowMs - prevSeenAtMs >= CADENCE_STALE_MS` (e.g., `3000 ms`): emit `cadenceRpm = 0` (rider coasting/stopped).
  - Else retain last valid `cadenceRpm` (prevents flicker between pedal strokes at low cadence).
- Else compute `rpm = (dRevs * 60 * 1024) / dTime1024`.
- Guard outliers: ignore/clamp implausible spikes (e.g., `rpm > 250` on initial packet or packet gap).
- First packet initializes baseline without producing a bogus RPM spike.

---

## 10E.3 Architecture & Concrete File-by-File Plan

1. **`pwa/src/ble/bleFtmsProtocol.ts` (Modified — keep ZERO imports!):**
   - Add `BATTERY_SERVICE_UUID = 0x180f` and `BATTERY_LEVEL_CHAR_UUID = 0x2a19`.
   - Extend `CyclingPowerMeasurement` with optional fields:
     - `pedalPowerBalancePct?: number`
     - `pedalPowerBalanceRef?: 'unknown' | 'left'`
     - `cumulativeCrankRevs?: number`
     - `lastCrankEventTime1024?: number`
   - Update `decodeCyclingPowerMeasurement()` to decode bit 0 (`pedalPowerBalance`), skip bit 2 (`accumulatedTorque`), decode bit 4 (`wheel`), and decode bit 5 (`crank`), guarding buffer bounds at every step.
   - Add pure `computeCadenceFromCrankRevs()` helper (matching `rollover` semantics).
   - Export `formatPowerMeterDeviceId()` helper (deriving a deterministic short display ID from `device.id` / DIS serial if present, matching `ActiveDevice` shape).
2. **`pwa/src/ble/webBluetoothCps.ts` (New):**
   - `WebBluetoothCpsClient` mirroring the battle-tested `WebBluetoothFtmsClient` lifecycle patterns:
     - `requestDevice({ filters: [{ services: [CPS_SERVICE_UUID] }], optionalServices: [DIS_SERVICE_UUID, BATTERY_SERVICE_UUID] })`
     - Monotonic `connectEpoch` cancellation guard across every `await` (prevents leaked GATT connections if user cancels or disconnects mid-handshake)
     - Subscribe to `0x2A63` notifications
     - Optional best-effort reads of `0x180F/0x2A19` (battery %) and `0x180A` (manufacturer / FW rev / serial — using existing `decodeDisCharacteristic()`)
     - Clean `disconnect()` removing event listeners and closing `gatt`
     - Never touches the trainer's `BluetoothDevice`!
3. **`pwa/src/hooks/useBlePowerMeter.ts` (New):**
   - React hook wrapping `WebBluetoothCpsClient`:
     - State: `connectionState` (`'disconnected' | 'searching' | 'connected' | 'lost'`), `deviceName`, `activeDevice` (`ActiveDevice | null` with `deviceType: DeviceType.BIKE_POWER`), `telemetry` (`BikePowerTelemetry | null` with `instantPowerW`, `cadenceRpm`, optional `pedalBalance`), `batteryPct`, `disInfo`, `busy`, `error`
     - Stale/coast timer (`3 s`) dropping `cadenceRpm` and/or power smoothly when rider stops pedaling or packets pause
     - Optional callback/ref to emit `recordBleEvent()` lines into the active `antRecorder` session
4. **`pwa/src/hooks/useTrainerDevice.ts` (Modified):**
   - Instantiate `useBlePowerMeter()` alongside `useBleFtmsDevice()` (or expose via `blePm` object).
   - In `teardownActiveTransportForSwitch()`, cleanly disconnect the BLE power meter when switching `BLE -> ANT+` (and keep `useAntDevice` PM channel untouched!).
   - Expose unified `powerMeterDevice`, `powerMeterConnectionState`, `powerMeterTelemetry` across both transports (`isBle ? blePm.* : ant.powerMeter*`).
   - Do **not** couple PM connection failures to trainer FTMS state — losing the PM must never drop or block FTMS trainer control!
5. **`pwa/src/App.tsx` (Modified):**
   - Add a compact **"External Power Meter (BLE CPS)"** row/button inside the BLE Connection Card (mirroring the ANT+ PM pairing card), showing device name, live watts, cadence RPM, battery %, and **Connect / Disconnect** button.
   - Replace the hardcoded `null` / `'disconnected'` PM props on `RideView` and `CalibrationLabView` (`App.tsx:2432-2434`) with the unified BLE PM props!
   - Include a concise inline note if the user runs Calibration Lab with a BLE PM connected and `canReadWriteSettings === false` (*"App-side comparison only — ensure roller isn't also paired to this PM via ANT+ for standalone accuracy"*).
6. **Vitest Unit Tests (New & Updated):**
   - `bleFtmsProtocol.test.ts`: `0x2A63` payloads with all flag combinations (power-only, balance+power, torque+wheel+crank, Quarq-style power+crank, truncated buffers), `uint16` rollover cadence math, coast timeout, initial-packet suppression, spike rejection.
   - `webBluetoothCps.test.ts`: mocked `BluetoothDevice`/GATT connect, battery & DIS optional-read failure tolerance, `connectEpoch` mid-connect disconnect cleanup, `gattserverdisconnected` transition to `'lost'`.
   - `useTrainerDevice.test.ts`: verify BLE PM disconnects cleanly on `BLE -> ANT+` switch, verify BLE PM error/loss does **not** affect FTMS trainer `isConnected` or `hasControl`.

---

## 10E.4 Edge Scenarios & Hazards

1. **Same Device Listed Twice in Picker:** Because the e-Motion roller *also* advertises `0x1818` (`CPS`), it will appear in the BLE PM chooser alongside the Quarq/Assioma. Show a clear hint (*"Pick your bike power meter, e.g., SRAM/Quarq — not E-Motion"*) and optionally exclude `device.id === bleRollerDeviceId` with a friendly error message if the user accidentally picks the connected roller!
2. **Simultaneous BLE Scheduling Jitter:** Two low-rate sensors (`1 Hz` FTMS `0x2AD2` + `1–4 Hz` CPS `0x2A63`) have minimal radio load and work reliably on macOS/Windows/Android Chrome; log receive timestamps cleanly so any OS jitter is visible in `.jsonl`.
3. **1:1 BLE Peripheral Lock:** Surface a clear troubleshooting tip if the power meter doesn't appear or fails to connect (*"Wake by spinning the cranks; close SRAM AXS or other BLE apps connected to the PM"*).
4. **Calibrating PM Zero Offset:** Not needed in this phase — SRAM RED / Quarq supports **MagicZero** automatically while riding, and manual zero-offset remains available over ANT+ bike computer or SRAM AXS app.
5. **Dual-Power `.jsonl` & CSV Alignment:** Feed `blePm.telemetry` into the existing 4 Hz `CalibrationLabView` sampler (`calibrationSession.ts`) so `pmWatts`, `pmCadence`, and `rollerWatts` export cleanly into the existing CSV columns with zero schema changes!

---

## 10E.5 Verification & Rollout Checklist

1. **Automated PWA Verification (from `pwa/`):**
   - `npm test` — all existing tests + new `0x2A63` crank-rev/balance/rollover tests + `webBluetoothCps.test.ts` + `useTrainerDevice.test.ts` passing (`0` skipped).
   - `npm run build` — clean `tsc -b && vite build`.
   - Verify `grep -n '^import ' src/ble/bleFtmsProtocol.ts` returns `0` lines.
   - Verify `git status --porcelain firmware/` is empty (zero firmware changes).
2. **Hardware Bench Verification (e-Motion `v2.2.0` + 2025 SRAM RED Quarq):**
   - Connect e-Motion via **BLE FTMS** + SRAM RED Quarq via **BLE CPS** in the same desktop Chrome tab.
   - Verify live **Power (Roller)**, **Power (PM)**, **ΔW**, **Cadence RPM**, and **Battery %** in `RideView`.
   - Verify **coast-to-zero** cadence timeout (~3 s) when stopping pedaling.
   - Run `erg_pm_paired_check.json` in `CalibrationLabView` over BLE and verify exported CSV + `.jsonl` contain synchronized roller + PM watts and cadence.
   - Verify accidentally selecting `E-Motion` in the PM picker shows a clear error rather than corrupting the FTMS link.
   - Switch `BLE -> ANT+ USB` and confirm **both** BLE connections disconnect cleanly.
   - Verify ANT+ bike computer can still read the Quarq over ANT+ simultaneously!
