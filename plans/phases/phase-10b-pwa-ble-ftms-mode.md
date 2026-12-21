# Phase 10B — PWA Dual-Transport Mode (Web Bluetooth FTMS `0x1826` & ANT+ WebUSB)

**Status:** ✅ Complete (Audited `PASS` — [Phase 10B Audit Report](../audits/phase-10b-audit.md))  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Prerequisite:** Firmware `v2.2.0` (Phase 10A — BLE FTMS `0x1826` shipped & released)  
**Target Component:** `pwa/` (`irt_pwa` — zero firmware changes required)  

**In Scope:**
- `pwa/src/ble/` (new pure, zero-import FTMS/CPS/DIS codec `bleFtmsProtocol.ts` + Web Bluetooth GATT client `webBluetoothFtms.ts` + Vitest suites)
- `pwa/src/hooks/` (`useBleFtmsDevice.ts`, shared transport adapter/facade `useTrainerDevice.ts` or unified transport mode selector, extracted shared `rideStats.ts` accumulator)
- `pwa/src/ant/antRecorder.ts` (backward-compatible BLE event logging into existing `.jsonl` recorder)
- `pwa/src/App.tsx`, `pwa/src/components/RideView.tsx`, `pwa/src/components/CalibrationLabView.tsx` (transport switcher, transport-aware capability gating, `ergTargetW` decoupling from `extraInfo`, BLE DFU handoff)

**Strictly Out of Scope:**
- Firmware changes (zero edits under `firmware/`; works directly against shipped `v2.2.0`)
- Exposing IRT-proprietary calibration/settings/diagnostics/sleep/charger/DFU-trigger pages (`0xF0`–`0xF5`) over BLE (those remain ANT+ FE-C only on `v2.2.0`)
- Simultaneous ANT+ WebUSB + BLE FTMS active control of the same roller (single active transport at a time avoids last-writer-wins fights)
- Firmware BLE FTMS Spin Down Control (`0x2AD9` Op `0x13` / `0x2ADA` Op `0x14`, deferred to optional **Phase 10C**)
- External BLE Cycling Power Meter (`0x1818`) secondary pairing in initial Phase 10B *(optional follow-up once roller BLE FTMS mode is validated)*

---

## 10B.1 Problem Summary & Transport Capability Matrix

With **Phase 10A (`v2.2.0`)**, the e-Motion roller now speaks standard Bluetooth SIG **FTMS (`0x1826`)**, **CPS (`0x1818`)**, and **DIS (`0x180A`)** alongside ANT+ FE-C. However, the PWA currently uses Web Bluetooth **only** for Nordic Legacy OTA DFU flashing (`pwa/src/dfu/nordicLegacyDfu.ts:93`), while all live telemetry, riding, workouts, and trainer controls require an **ANT+ USB stick over WebUSB** (`pwa/src/ant/webusbAnt.ts`, `pwa/src/hooks/useAntDevice.ts`), and `App.tsx:1216` hard-blocks browsers where `navigator.usb` is unavailable (Android Chrome, Bluefy on iOS/iPadOS, or laptops without an ANT+ dongle).

Adding a **BLE FTMS mode** alongside ANT+ WebUSB lets riders:
1. Verify and bench-test `v2.2.0` BLE FTMS directly from the PWA with zero third-party apps.
2. Ride live sessions, control ERG / Simulation / Basic Resistance, and run structured workouts (`.zwo`, `.mrc`, `.erg`, custom ERG/SIM/Basic `.json`) from any Web Bluetooth browser without an ANT+ dongle.
3. Switch seamlessly between **ANT+ USB** (full calibration/settings/diagnostics) and **BLE FTMS** (dongle-free riding & workouts) from one unified UI.

### Feature & Capability Matrix (`ANT+ WebUSB` vs. `BLE FTMS`)

| PWA Feature / View | ANT+ WebUSB | BLE FTMS (`0x1826`) | Notes in BLE Mode |
| :--- | :---: | :---: | :--- |
| **Live Telemetry** (Power, Speed, Resistance %) | ✅ 4 Hz | ✅ 1 Hz (`0x2AD2`) | Cadence shows `—` (v2.2.0 has no cadence sensor) |
| **Ride Stats & Live Chart** (3s/10s/30s avg, max, distance, elapsed, ERG adherence) | ✅ | ✅ | Elapsed/distance integrated from wall-clock + speed (or CPS wheel revs); Servo chart trace hidden |
| **ERG Mode** (`0..2000 W`) | ✅ Page `0x31` | ✅ `0x2AD9` Op `0x05` | `0 W` parks magnet (`resistance_level_set(0)`) |
| **Simulation Mode** (Grade, Crr, Wind Speed, Cw) | ✅ Pages `0x32`/`0x33` | ✅ `0x2AD9` Op `0x11` | Firmware locks `drafting = 1.0`; hide/disable Drafting input with brief tooltip |
| **Basic Resistance (%)** | ✅ Page `0x30` (`0.5%` steps) | ✅ `0x2AD9` Op `0x04` (`1%` steps) | Scaled `0..100` matching `0x2AD6` (`0..100, inc 1`) |
| **Start / Resume / Stop / Pause** | ⚠️ Remote button only | ✅ `0x2AD9` Op `0x07`/`0x08` + `0x2ADA` | New Pause / Resume / Reset controls surfaced cleanly in Bench & Ride |
| **Wheel Circumference** (`1801..2540 mm`) | ✅ Page `0x37` | ✅ `0x2AD9` Op `0x12` | Persists to flash on roller |
| **Structured Workouts** (`.zwo`, `.mrc`, `.erg`, ERG/SIM/Basic `.json`) | ✅ | ✅ | Servo-step calibration suites badged/gated as ANT-only |
| **Device Identity** (FW rev, HW rev, Serial, Model, Manufacturer) | ✅ Pages `0x50`/`0x51` | ✅ DIS `0x180A` | Raw LE binary decode for Model (`u16`), Serial (`u32`), HW (`u8`) |
| **Session Recording & Export** (`.jsonl` + Calibration CSV) | ✅ | ✅ | BLE GATT TX/RX/Notify/Indicate events logged into same `.jsonl` stream |
| **Raw Servo Position (`0xF0:0x61`), PCB Temp, Flywheel Ticks (`0xF1`)** | ✅ | ❌ ANT+ only | Quick Servo Stops & Servo/Temp readouts hidden/badged in BLE mode |
| **Device Settings (`0xF2`, `0xF3`, `0xF5`, Weight `0x37`, Backup/Restore)** | ✅ | ❌ ANT+ only | Card shows clear "Switch to ANT+ USB for full roller settings & calibration" notice (except Wheel Circumference `0x12`) |
| **Spin-Down Calibration (`0x01`/`0x02`), Boot Diagnostics (`0xF4`), Power Controls (Sleep/Charger), PM Pairing** | ✅ | ❌ ANT+ only | Gracefully disabled/explained in BLE mode |
| **Firmware Update (BLE OTA DFU)** | ✅ ANT reboot + BLE flash | ✅ BLE flash (manual 8 s button) | Active BLE FTMS link auto-disconnects before DFU flash starts |
| **Model Explorer** | ✅ Offline | ✅ Offline | Transport-independent |

---

## 10B.2 Shipped `v2.2.0` BLE Wire Contract & Browser Quirks

Grounded directly in `firmware/emotion/services/ble_ftms_codec.h/.c`, `ble_ftms.c`, `ble_cps.c`, and `ble_ant.c`:

### 1. Discovery & GATT Services
- **Device selection (`navigator.bluetooth.requestDevice`):**
  - `filters: [{ services: [0x1826] }]` (with optional fallback `{ namePrefix: 'E-Motion' }` if testing older CPS-only firmware — see §10B.5 D-2)
  - `optionalServices: [0x1826, 0x1818, 0x180A]`
- **Advertising payload (`v2.2.0`):** Complete Local Name `"E-Motion"`, UUIDs `[0x1818, 0x1826]` + Service Data `0x16` (`0x1826`, `[0x01, 0x20, 0x00]`), ScanRsp `[0x1818, 0x1826, 0x180A]`.

### 2. Device Information Service (`0x180A`) — Raw Binary LE Quirk (`ble_ant.c:241-271`)
Unlike standard UTF-8 DIS strings, `v2.2.0` stores 3 fields as raw little-endian integers:
- `0x2A29` Manufacturer Name: UTF-8 string (`"Inside Ride"`)
- `0x2A26` Firmware Revision: UTF-8 string (`"2.2.0"`)
- `0x2A24` Model Number: **2-byte raw `uint16` LE** (`0x5248`) — decode via `DataView.getUint16(0, true)` when `byteLength === 2`
- `0x2A25` Serial Number: **4-byte raw `uint32` LE** (`NRF_FICR->DEVICEID[1]`, matching ANT+ Page `0x51` serial; low 16 bits = ANT device ID) — decode via `DataView.getUint32(0, true)` when `byteLength === 4` (fallback to ASCII decimal if a non-IRT trainer returns a longer printable string)
- `0x2A27` Hardware Revision: **1-byte raw `uint8`** (e.g., `3` for `IRT_V2_REV_A1`) — decode via `DataView.getUint8(0)` when `byteLength === 1`

### 3. FTMS (`0x1826`) Characteristics & Handshake
1. Read `0x2ACC` (Features, 8 B LE: `0x00004080`, `0x0000600C`), `0x2AD6` (Resistance Range, 6 B LE: `0..100, inc 1`), `0x2AD8` (Power Range, 6 B LE: `0..2000, inc 1`).
2. Subscribe to Indications on `0x2AD9` (Control Point) **before** sending any command.
3. Subscribe to Notifications on `0x2ADA` (Status) and `0x2AD2` (Indoor Bike Data, 1 Hz).
4. Send Op `0x00` (`[0x00]`, Request Control) via `writeValueWithResponse()` and await `[0x80, 0x00, 0x01]` indication before unlocking trainer controls.
5. **Serialized Control Point Queue (Critical):** Firmware uses a 1-deep indication queue (`ble_ftms_ind_queue_t`). `webBluetoothFtms.ts` MUST serialize all `0x2AD9` writes through an async FIFO queue, awaiting each matching `[0x80, reqOp, resultCode]` indication (with a ~3 s timeout) before dispatching the next write.
6. **Indoor Bike Data (`0x2AD2`, 8 B LE, generic flag parser):**
   - Implement full Bluetooth SIG FTMS Table 4.9 flag-driven field walking (not hardcoded offsets!) so the PWA works with both e-Motion `v2.2.0` (`flags = 0x0060`: Speed `u16` `0.01 km/h`, Resistance `s16`, Power `s16`) and any other FTMS trainer (which may also include Cadence, Distance, Elapsed Time, HR, etc.).
   - Decode speed: `rawSpeed / 360` m/s (`rawSpeed * 0.01` km/h); resistance normalized against `0x2AD6` `[min..max]` (`0..100%` on e-Motion).
7. **Status Notifications (`0x2ADA`):**
   - Decode `0x01` Reset (also re-requests control if needed or marks control released), `0x02` Stop/Pause (`0x01`/`0x02`), `0x04` Start/Resume, `0x07` Target Resistance Changed (`uint8` 1 B or `sint16` 2 B defensive parse), `0x08` Target Power Changed (`sint16` LE), `0x12` Sim Params Changed (6 B), `0x13` Wheel Circumference Changed (`uint16` LE `0.1 mm`), `0xFF` Control Permission Lost (update UI & offer one-click Re-Request Control).
   - Keep PWA UI mode/target badges in sync even when ANT+ remote buttons or an ANT+ head unit changes resistance while BLE is connected!

---

## 10B.3 Architecture & Unified Transport Seam

Keep the existing `useAntDevice.ts` cleanly intact (zero regressions to its 29+ Vitest tests and battle-tested ANT+ WebUSB state machine) and introduce a parallel BLE FTMS stack beneath a thin unified facade:

```text
                    ┌──────────────────────────────┐
                    │  App.tsx / RideView / Lab    │
                    │  (TransportMode: 'ant'|'ble')│
                    └──────────────┬───────────────┘
                                   │
                    ┌──────────────▼───────────────┐
                    │   useTrainerDevice.ts        │  ← Thin transport multiplexer +
                    │   (active transport state,   │    capability flags + auto-disconnect
                    │    unified telemetry/cmds)   │    on mode switch & DFU handoff
                    └───────┬──────────────┬───────┘
                            │              │
              ┌─────────────▼────┐    ┌────▼──────────────────┐
              │ useAntDevice.ts  │    │ useBleFtmsDevice.ts   │
              │ (WebUSB ANT+)    │    │ (Web Bluetooth FTMS)  │
              └─────────┬────────┘    └────┬──────────────────┘
                        │                  │
              ┌─────────▼────────┐    ┌────▼──────────────────┐
              │ webusbAnt.ts     │    │ webBluetoothFtms.ts   │  ← GATT lifecycle,
              │ irtProtocol.ts   │    │ bleFtmsProtocol.ts    │    serialized 0x2AD9 queue
              └─────────┬────────┘    └────┬──────────────────┘
                        └────────┬─────────┘
                                 ▼
                    ┌──────────────────────────┐
                    │ Shared Pure Utilities:   │
                    │ • rideStats.ts           │  ← 3s/10s/30s power avg, max,
                    │ • antRecorder.ts (+BLE)  │    elapsed, distance, ERG adherence
                    └──────────────────────────┘
```

### Key Decoupling Refactors
1. **Pure `pwa/src/ble/bleFtmsProtocol.ts` (zero `import`s, mirroring `irtProtocol.ts`):**
   - Constants for FTMS/CPS/DIS UUIDs, Control Point opcodes, result codes, status opcodes.
   - Pure decoders: `decodeFtmsFeatures`, `decodeResistanceRange`, `decodePowerRange`, `decodeIndoorBikeData` (flag-driven), `decodeFtmsControlResponse`, `decodeFtmsStatus`, `decodeDisCharacteristic`, `decodeCyclingPowerMeasurement` (CPS fallback).
   - Pure encoders: `encodeRequestControl`, `encodeReset`, `encodeTargetResistance(pct, range)`, `encodeTargetPower(watts, range)`, `encodeStartResume`, `encodeStopPause(action)`, `encodeSimulationParams({ windSpeedMps, gradePct, crr, cw })`, `encodeWheelCircumference(mm)` (validates `1801..2540` mm).
2. **Transport Capability Descriptor (`TrainerCapabilities`):**
   - Explicit boolean flags derived from active transport (`mode === 'ant'` vs `mode === 'ble'`):
     - `canControlErg`, `canControlSim`, `canControlWind` (`true` on BLE and ANT `>= 2.1.5`), `canControlDrafting` (`ant` only), `canControlBasicResistance`, `canControlPauseResume` (`ble` only), `canSetWheelCircumference`, `canMoveServo` (`ant` only), `hasExtraInfo` (`ant` only), `canSpinDown` (`ant` only), `canReadWriteSettings` (`ant` only), `canReadBootDiag` (`ant` only), `canPowerControl` (`ant` only), `canTriggerDfuOverTransport` (`ant` only).
   - Components check capability flags instead of inferring from `!ant.activeDevice` or `extraInfo !== null`.
3. **Decouple `RideView.tsx` ERG Target (`L271`):**
   - Pass explicit `ergTargetW: number | null` prop (populated from `extraInfo.target` in ANT+ mode, and from FTMS Status `0x2ADA` Op `0x08` / last acknowledged Op `0x05` in BLE mode) so ERG target tracking, deviation bar, and adherence % work identically on both transports.
4. **Extract Shared `rideStats.ts` Accumulator:**
   - Extract the rolling 3s/10s/30s power average, max power, ERG adherence (`ergSamplesTotal`/`ergSamplesOnTarget`), and `RideSample` ring buffer logic from `useAntDevice.ts:890-954` so both `useAntDevice.ts` and `useBleFtmsDevice.ts` compute identical `RideStats` (BLE integrates `elapsedSeconds` while moving `speed > 0.25 m/s` and `distanceMeters += speedMps * dtSec`).
5. **Reuse `antRecorder.ts` for BLE Logging:**
   - Add optional `transport?: 'ant' | 'ble'` to `SessionStartRecord` and a `recordBleEvent({ dir, serviceUuid, charUuid, hex, decoded, note? })` method emitting `type: 'ble'` NDJSON lines alongside existing `session`, `marker`, and `session_end` records. Keep ANT+ `v: 1` output 100% unchanged.

---

## 10B.4 UX & Feature Gating Across All 5 PWA Tabs

1. **Transport Switcher & Progressive Connection Slot (`App.tsx:1035-1918`):**
   - Add a Material 3 segmented toggle **`ANT+ USB` | `BLE FTMS`** in the Connection Card (and show active transport badge `ANT+` / `BLE` inside the Top App Bar connection pill).
   - **Smart default:** If `localStorage` has a saved preference and the browser supports it, restore it; otherwise if `!webUsbSupported && webBleSupported`, default directly to **`BLE FTMS`** instead of showing the red WebUSB unsupported error card! Show a browser-unsupported card only when *neither* WebUSB nor Web Bluetooth is available.
   - **BLE Connection Card:** Clean one-click **"Connect Roller (BLE FTMS)"** button opening the browser Bluetooth chooser filtered to `0x1826`, displaying connected device name (`E-Motion`), FW/HW/Serial from DIS `0x180A`, FTMS Control badge (`Control Granted` / `Control Lost — Re-Request`), and **Disconnect** button.
   - **Transport switch safety:** Switching `ANT+` <-> `BLE` while connected automatically disconnects the active session cleanly (with a brief status toast).
2. **Live Ride (`RideView.tsx`):**
   - Works end-to-end in BLE mode (Live metrics, 3s/10s/30s power, ERG tracking card, ERG / Simulation / Basic Resistance controls, live chart, Reset Ride, Wake Lock).
   - In BLE mode: hide `Quick Servo Stops`, hide `Servo` chart series toggle, hide/note `Drafting` input (`1.00 fixed on BLE FTMS`), show Resistance `%` + FTMS Mode in place of raw Servo/Temp, and surface Pause / Resume buttons (`0x08` / `0x07`).
3. **Calibration & Workouts (`CalibrationLabView.tsx`, `SpinDownCalibrationCard.tsx`):**
   - In BLE mode: show a compact info banner on `SpinDownCalibrationCard` explaining spin-down calibration requires ANT+ USB (until optional Phase 10C).
   - In the Workout Player (`CalibrationLabView`): allow running any ERG / Simulation / Basic Resistance workout (`.zwo`, `.mrc`, `.erg`, `.json`) over BLE FTMS; disable/badge `targetServo` calibration protocols (`full_suite`, `speed_sweep`, `coastdown`, etc.) as requiring ANT+ USB, and disable `Standalone Roller` (`0xF3`) override in BLE mode.
4. **Bench & Settings (`App.tsx:2432-3890`):**
   - Card 1 (**Resistance Mode**): ERG, Simulation (Grade/Crr/Wind Speed/Cw), Basic Resistance (`0..100%`), plus BLE **Pause / Resume / Reset** buttons active; Direct Servo slider hidden/disabled in BLE mode.
   - Card 3 (**Device Settings**): In BLE mode, keep **Wheel Circumference** (`1801..2540 mm` -> FTMS Op `0x12`) active and show a single clean notice for ANT-only settings (`0xF2` Servo Offset/Drag/RR, `0xF5` Mag Cal, `0xF3` Power Adjust, Backup/Restore).
   - Cards 2, 4, 5 (**Boot Diagnostics**, **Power Controls**, **Advanced Debug**): collapsed/badged *"Requires ANT+ USB"* in BLE mode.
   - Card 6 (**Packet / GATT Log**): displays decoded BLE FTMS/DIS events in BLE mode and raw ANT+ pages in ANT+ mode.
5. **Firmware Update (`App.tsx:2156-2430`):**
   - Show current roller FW revision from DIS `0x2A26` even in BLE mode!
   - When clicking **"Connect BLE & Flash"**, automatically disconnect any active BLE FTMS connection first (frees S310's single BLE link), and in BLE mode guide the user to put the roller into DFU mode via the 8-second button hold (since ANT+ `0xF0:0x64` reboot is unavailable over BLE).

---

## 10B.5 Decisions to Lock Before Coding

1. **Transport Switching Model:**
   - **Option A (Recommended):** Single active transport (`'ant' | 'ble'`), mutually exclusive with automatic clean disconnect on switch. Zero risk of conflicting ANT+ & BLE resistance commands.
   - **Option B:** Allow simultaneous ANT+ read-only monitoring + BLE control. *(Unnecessary complexity; ANT+ already has full control.)*
2. **BLE Device Picker Filter (`requestDevice`):**
   - **Option A (Recommended):** `filters: [{ services: [0x1826] }]` with `optionalServices: [0x1818, 0x180A]`. Cleanly shows FTMS trainers (`E-Motion` `v2.2.0+` and any standard FTMS smart trainer) without cluttering the chooser with unrelated BLE peripherals.
   - **Option B:** Add `{ namePrefix: 'E-Motion' }` to also connect read-only to pre-`v2.2.0` CPS-only rollers and display an "Upgrade to v2.2.0 for BLE FTMS control" banner. *(Nice UX polish — zero downside since `E-Motion` is specific; confirm during implementation.)*
3. **Control Permission Loss (`0x2ADA` Op `0xFF`) & Reconnect:**
   - **Option A (Recommended):** Do not auto-steal control silently; display `Control Lost` chip with one-click **Request Control** button, and surface clear status message if a write returns `0x05` (Control Not Permitted) or `0x04` (Operation Failed — e.g., calibration active via ANT+).
4. **BLE Telemetry Chart Cadence:**
   - `v2.2.0` notifies `0x2AD2` at **1 Hz**. Feed `RideSample` directly on each `0x2AD2` notification (1 Hz) so charts and rolling 3s/10s/30s power averages reflect real received samples without synthetic interpolation.

---

## 10B.6 Concrete File-by-File Implementation Plan

1. **`pwa/src/ble/bleFtmsProtocol.ts` (New, zero imports):**
   - UUIDs (`FTMS_SERVICE = 0x1826`, `CPS_SERVICE = 0x1818`, `DIS_SERVICE = 0x180A`, all characteristic UUIDs).
   - Decoders for `0x2ACC`, `0x2AD6`, `0x2AD8`, `0x2AD2` (generic flag walker), `0x2AD9` response (`0x80`), `0x2ADA` status (`0x01..0xFF`), `0x2A63` CPS measurement, and `0x180A` DIS (handling raw LE binary `u16`/`u32`/`u8` + ASCII strings).
   - Encoders for `0x00`, `0x01`, `0x04` (`uint8` or `sint16`), `0x05`, `0x07`, `0x08`, `0x11`, `0x12` with strict range checks (`RangeError` on invalid inputs, matching `irtProtocol.ts`).
2. **`pwa/src/ble/webBluetoothFtms.ts` (New):**
   - `WebBluetoothFtmsClient` managing `BluetoothDevice`, `gattserverdisconnected`, DIS reads, FTMS capability reads, notification/indication subscriptions, serialized `0x2AD9` command queue with response matching & timeout, and clean `disconnect()`.
3. **`pwa/src/hooks/rideStats.ts` (New, extracted from `useAntDevice.ts`):**
   - Pure rolling power average (`3s`/`10s`/`30s`), max power, ERG adherence, and `RideSample` buffer helpers shared by ANT+ and BLE hooks.
4. **`pwa/src/hooks/useBleFtmsDevice.ts` (New):**
   - React hook wrapping `WebBluetoothFtmsClient`, maintaining `telemetry`, `productInfo`, `manufacturerInfo`, `ftmsFeatures`, `resistanceRange`, `powerRange`, `hasControl`, `trainerMode`, `ergTargetW`, `rideSamples`, `rideStats`, `packetLogs`, and recorder integration.
5. **`pwa/src/hooks/useTrainerDevice.ts` (New):**
   - Transport mode state (`'ant' | 'ble'`, persisted to `localStorage`, smart browser fallback), capability descriptor (`TrainerCapabilities`), unified trainer interface, and clean disconnect on mode switch or DFU handoff.
6. **`pwa/src/ant/antRecorder.ts` (Modified):**
   - Add `transport?: 'ant' | 'ble'` and `recordBleEvent()` while preserving 100% backward compatibility for ANT+ `.jsonl` logs.
7. **`pwa/src/components/RideView.tsx`, `CalibrationLabView.tsx`, `App.tsx` (Modified):**
   - Wire `useTrainerDevice()`, transport segmented toggle, capability-gated controls, `ergTargetW` prop decoupling, BLE GATT log rendering, and BLE FTMS auto-disconnect before `flashNordicLegacyDfu()`.
8. **Vitest Unit Tests (New & Updated):**
   - `pwa/src/ble/bleFtmsProtocol.test.ts` — golden byte vectors matching firmware `GV-1..GV-19` (`0x2ACC`, `0x2AD2`, `0x2AD6`, `0x2AD8`, `0x2AD9`, `0x2ADA`, DIS raw LE binary vs ASCII, CPS `0x2A63`).
   - `pwa/src/ble/webBluetoothFtms.test.ts` — mocked `BluetoothDevice`/`GATT` tests for connect handshake (`Indications -> Request Control`), serialized queue ordering, `0x04`/`0x05` error surfacing, `0x2ADA` remote updates, and unexpected disconnect cleanup.
   - `pwa/src/hooks/rideStats.test.ts` & `pwa/src/ant/antRecorder.test.ts` — BLE ride stats accumulation and BLE `.jsonl` export tests.

---

## 10B.7 Edge Scenarios & Browser / S310 Hazards

1. **S310 Single BLE Peripheral Connection Limit:** nRF51 S310 v2.0.1 accepts only **1** BLE central at a time. If Zwift/TrainerRoad or the user's phone is already connected, the roller stops advertising BLE; surface a clear hint in the BLE connection card (*"Roller not appearing? Make sure no other BLE app is connected, and wake the roller by spinning or pressing a button."*).
2. **BLE Advertising 180 s Timeout (`ble_ant.c:52`):** If the roller sat idle > 180 s after boot, BLE advertising times out until reset/disconnect. Mention waking/power-cycling if not discovered.
3. **`writeValueWithResponse` vs `writeValue` Compatibility:** Use `writeValueWithResponse()` on `0x2AD9` (with fallback to deprecated `writeValue()` only if absent) and cast `Uint8Array` `as BufferSource` for TS 5.8 strictness (matching `nordicLegacyDfu.ts:65-72`).
4. **Control Point Serialization Under Rapid UI Input:** Debounce or coalesce rapid slider drags / +/- clicks in the UI and serialize every `0x2AD9` write in `WebBluetoothFtmsClient` so S310's 1-deep indication queue never drops a response.
5. **BLE FTMS -> BLE DFU Handoff:** Always `await ble.disconnect()` (and wait briefly for `gattserverdisconnected`) before calling `flashNordicLegacyDfu()` so the OS Bluetooth stack releases the handle cleanly.
6. **Zero-Import Guarantee:** Keep `bleFtmsProtocol.ts` strictly zero-import (matching `irtProtocol.ts`) for fast, isolated testing and potential CLI reuse.

---

## 10B.8 Verification & Rollout Checklist

1. **Automated PWA Verification (from `pwa/`):**
   - `npm test` — all existing Vitest suites + new `bleFtmsProtocol.test.ts`, `webBluetoothFtms.test.ts`, `rideStats.test.ts` passing (zero skipped tests).
   - `npm run build` — clean `tsc -b && vite build` with zero TypeScript or bundler errors.
   - Confirm `grep -n '^import ' src/ble/bleFtmsProtocol.ts` returns `0` lines.
2. **Hardware Bench Verification (against e-Motion `v2.2.0`):**
   - **Desktop Chrome (no ANT+ dongle):** verify PWA defaults/switches to BLE FTMS, connects to `"E-Motion"`, reads DIS (`Inside Ride`, `2.2.0`, model `0x5248`, serial, HW rev), grants control (`0x00`), streams 1 Hz speed/power/resistance (`0x2AD2`), and executes ERG (`0 W`, `150 W`, `250 W`), Simulation (positive/negative grade + wind), Basic Resistance (`0%`/`50%`/`100%`), Pause/Resume, and Wheel Circumference (`2096 mm`).
   - **Structured Workout over BLE:** run a short `.zwo` / `.mrc` ERG interval workout in `CalibrationLabView` over BLE and export CSV + `.jsonl`.
   - **Coexistence & Remote Buttons:** press ANT+ remote up/down/menu buttons while connected via BLE FTMS and verify `0x2ADA` updates the PWA's live mode/target display.
   - **Transport Switching & DFU Handoff:** switch `BLE FTMS -> ANT+ USB -> BLE FTMS` cleanly, and verify Firmware Update disconnects BLE FTMS cleanly before BLE DFU flash.
   - **ANT+ Regression Check:** verify all ANT+ WebUSB flows (Calibration, Spin-Down, Settings `0xF2`/`0xF3`/`0xF5`, Boot Diagnostics `0xF4`, PM pairing) remain 100% unaffected.
