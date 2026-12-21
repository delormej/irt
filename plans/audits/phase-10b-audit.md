# Phase 10B Audit Report — PWA Dual-Transport Mode (BLE FTMS `0x1826` & ANT+ WebUSB)

**Status:** `PASS` (verified after adversarial review & full remediation of all 5 `MAJOR` and 5 `MINOR` findings)  
**Plan:** [phase-10b-pwa-ble-ftms-mode.md](../phases/phase-10b-pwa-ble-ftms-mode.md)  
**Target Component:** `pwa/` (`irt_pwa`; zero changes under `firmware/`)  

---

## Automated Verification Gates

| Gate | Status | Details |
| :--- | :---: | :--- |
| **`cd pwa && npm test`** | ✅ PASS | 21 test files, **303 / 303** tests passed (`0` skipped): `bleFtmsProtocol.test.ts` (20, all `GV-1..GV-19` firmware vectors), `webBluetoothFtms.test.ts` (14), `rideStats.test.ts` (6), `useTrainerDevice.test.ts` (19), `antRecorder.test.ts` (17), `rideViewHelpers.test.ts` (27), `useAntDevice.test.ts` (29, zero regressions) |
| **`cd pwa && npm run build`** | ✅ PASS | `tsc -b && vite build` clean (`0` TypeScript/bundler errors, PWA service worker generated) |
| **Zero-import codec check** | ✅ PASS | `grep -n '^import ' pwa/src/ble/bleFtmsProtocol.ts` returns `0` lines |
| **Zero firmware changes** | ✅ PASS | `git status --porcelain firmware/` empty |
| **Headless Chromium E2E** | ✅ PASS | 26 / 26 assertions passed (WebUSB-absent BLE auto-default, DIS binary LE decode, `GV-5` live telemetry, `GV-13a` wheel circumference `12 E0 51`, `0x2ADA Op 0xFF` control loss & re-request, BLE -> ANT+ clean disconnect, all 5 tabs, 0 JS exceptions, 0 console errors) |

---

## Adversarial Findings Remediated Before Ship

All findings from the initial adversarial audit were resolved and verified with unit tests before `PASS`:

1. **`MAJOR-1` (Zwift `.zwo` `<FreeRide>` unblocked in BLE mode):** Updated `protocolUsesServo()` in `CalibrationLabView.tsx` to permit `SERVO_LIMITS.PARKED_OFF` (`2000`), which maps cleanly to `setTargetPower(0)` (magnet park) in BLE mode while keeping all raw-servo calibration suites gated to ANT+ USB.
2. **`MAJOR-2` (`RideView` CPS-only fallback UX):** Wired `bleFtmsSupported` through `getRideBleControlBannerState()` so pre-`v2.2.0` CPS-only rollers show a calm upgrade info banner instead of a broken Request Control warning button.
3. **`MAJOR-3` (Unhandled promise rejections & clamping in `RideView`):** Wrapped all async `RideView` resistance/session command call sites with `.catch(() => {})` and clamped grade (`[-200, 200]`), ERG (`[0, 2000]`), and Basic (`[0, 100]`) inputs before dispatch.
4. **`MAJOR-4` (`CalibrationLabView` BLE control & CPS-only gating):** Added `getCalibrationBleReadiness()` so readiness chips, inline banners (with one-click Request Control), and Start gating accurately reflect CPS-only and `Control Lost` (`0x2ADA` Op `0xFF`) states.
5. **`MAJOR-5` (S310 single-link GATT leak prevention during `connect()`):** Added monotonic `connectEpoch` guard across every async step in `WebBluetoothFtmsClient.connect()`, cleanly removing listeners and calling `device.gatt?.disconnect()` if `disconnect()` or unmount occurs mid-handshake.
6. **`MINOR-1..5`:** Deferred ride stats reset until `client.connect()` succeeds (preserving stats across same-device reconnects & cancelled choosers), flushed active BLE/ANT recordings on `switchTransportMode()` even when disconnected, replaced boolean `busy` with `inFlightCommandsRef` counter + `setTargetPower(0)` pause clear + Bluefy `NotFoundError` resilience, auto-selected `sint16` for third-party `0x2AD6` ranges outside `0..255` with rounded `resistancePct` display, and updated `CalibrationLabView` BLE logging tip copy.
