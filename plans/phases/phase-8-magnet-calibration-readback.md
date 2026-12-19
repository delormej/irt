# Phase 8 — Magnet Calibration Readback (Page `0xF5`)

**Status:** ✅ Complete (Audited `PASS` — [Audit Report](../audits/phase-8-audit.md))  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware Version:** `v2.1.4` (bumped in `firmware/emotion/Makefile` & documented in `firmware/CHANGELOG.txt`; `.bin` `41,960 B` / `+320 B`, `0 B` RAM delta, `808 B` free RAM, zero `__aeabi_d*`)  
**Locked §8.3 Decisions:** Byte 6 = Option A (live `drum_delta_t` in `0.5 °C` steps), Directionality = Option A (read-only `0xF5`, writes remain `0xF0/0x67/0x20`), PWA `validateGapOffset()` = `[-500, +1000]` rejecting `-1` (slider visually clamped to `-200..200`).  
**In Scope (post-Phase 7 mono-repo layout):**
- `firmware/emotion/` & `firmware/emotion_test/`
- `pwa/` (protocol codec, `useAntDevice`, Bench UI, `SpinDownCalibrationCard`, `ServoModelExplorerView`, `SettingsReferenceCard`, JSON backup/restore, `antRecorder` session metadata, Vitest suite)
- `cli/` (`irt_cli` protocol codec, `irt mag-cal` subcommand & pytest suite)

**Strictly Out of Scope:**
- `irt_client/` (legacy Electron app)
- `irt/ant/ANT_IRT_GUI/` & `irt/ant/DEMO_NET/` (legacy Windows/.NET tools)
- Re-enabling legacy Bike Power (`0x0B`) Page `0x02` `on_get_parameter()` (`main.c:806-872`) — Page `0x02` collides with ANT+ FE-C Calibration Progress (`ant_fec.h:19`) and is scheduled for removal in Phase 7 Step 7.2

---

## 8.1 Problem Summary

The firmware stores multiplicative magnet strength scaling as `user_profile.ca_mag_factors.gap_offset` (`int16_t` in signed `0.1%` steps; runtime `k_gap = 1.0f + gap_offset / 1000.0f` clamped to `[0.25, 2.50]` in `magnet.c:69-93`), alongside `version` (`2` = Eddy v2) and `v_pk0` (`7.195f` m/s). **Today, `gap_offset` / `k_gap` is write-only over ANT+**:

1. **No FE-C broadcast or requestable page carries it:** `0xF1` (Extra Info), `0xF2` (IRT Settings), and `0xF3` (Power Adjust) are all full 8-byte payloads (`0xF2` byte 7 is only 1 byte even if unused `Settings` flags were retired), `0xF4` carries boot/error diagnostics, and spin-down Page `0x01`/`0x02` carry timing/status only.
2. **Legacy getter is dead and incompatible with FE-C:** `on_get_parameter()` (`main.c:806-872`) is commented out and replied on Bike Power Page `0x02` (`IRT_MSG_SUBPAGE_GAP_OFFSET = 32`), which collides with FE-C Calibration Progress Page `0x02`.
3. **Downstream PWA & CLI gaps:**
   - The Bench tab (`App.tsx:2670-2720`) cannot display the currently saved `gap_offset` / `k_gap` or verify writes after `writeFecGapOffset()`.
   - `SpinDownCalibrationCard.tsx:656-675` cannot display a before → after `k_gap` delta after Mag-ON spin-down calibration.
   - `settingsBackup.ts` / `restoreSettingsBackup()` cannot back up or restore `gap_offset`.
   - `ServoModelExplorerView.tsx:1684-1706` ("Load from connected roller") cannot load live `gap_offset`.
   - `antRecorder.ts` (`SessionMetadata`) cannot record active `k_gap` into JSONL calibration logs.
   - `on_set_parameter()` (`main.c:1495-1501`) does not guard against manually writing `-1` (`MAG_GAP_OFFSET_UNINIT`) or ensure `ca_mag_factors.version = MAG_CAL_VERSION`.

## 8.2 Wire Contract (Manufacturer-Specific Page `0xF5`, `ANT_IRT_PAGE_MAG_CAL`)

- **No `PROFILE_VERSION` bump and no flash ABI change:** `mag_calibration_factors_t` remains `40` bytes and `user_profile_t` remains `108` bytes (`magnet.h:46`, `user_profile.h:77`).
- **Transport:** ANT+ Manufacturer-Specific Data Page **`0xF5`** (`0xF5`–`0xFF` leaves 10 unused vendor page IDs), transmitted **on-demand only** in response to **Common Data Page 70 (`0x46`, Request Data Page)** via `fec_req_queue` (zero added 4 Hz superframe traffic, matching `0xF2` and `0xF3`).
- **8-byte TX payload layout:**

| Byte | Type | Field | Encoding & Invalid Sentinel |
| :---: | :--- | :--- | :--- |
| `0` | `uint8_t` | `DataPageNumber` | `0xF5` (`ANT_IRT_PAGE_MAG_CAL`) |
| `1–2` | `int16_t` LE | `gap_offset` | Signed `0.1%` steps (`k_gap = 1 + gap_offset / 1000`). `0xFFFF` (`-1` = `MAG_GAP_OFFSET_UNINIT`) preserves erased/uncalibrated state and naturally aligns with ANT+ `0xFFFF` invalid; both `0` and `-1` evaluate to `k_gap = 1.000`. |
| `3` | `uint8_t` | `version` | `ca_mag_factors.version` (`2` = Eddy v2). Values `> 0xFE` (including `0xFFFF` erased) encode as `0xFF` (invalid/uninit). |
| `4–5` | `uint16_t` LE | `v_pk0_mmps` | `lroundf(v_pk0 * 1000.0f)` in mm/s (nominal `7195` = `7.195 m/s`). Non-finite, `<= 0`, or `>= 65535` encodes as `0xFFFF` (invalid). |
| `6` | `uint8_t` | `drum_delta_t_half_c` | Live virtual drum ΔT above ambient in `0.5 °C` steps (`0..254` = `0.0..127.0 °C`, matching FE-C `0.5 °C` temp convention; `NaN` → `0xFF` invalid). *(Or `0xFF` reserved per §8.3.)* |
| `7` | `uint8_t` | `reserved` | `0xFF` on TX (reserved for future `flags` / `persist` bit if `0xF5` RX writes are ever added). |

- **Writes (unchanged for backward compatibility):** Keep `0xF0 / 0x67 / 0x20` (`SET_PARAMETER_COMMAND` / `IRT_MSG_SUBPAGE_GAP_OFFSET`) as the write path across old and new firmware so clients need no firmware-version write branching.
- **Golden wire vectors (shared across C, TypeScript, and Python tests):**
  - Default nominal (`gap_offset=0, version=2, v_pk0=7.195, drum_delta_t=0.0`):
    `[0xF5, 0x00, 0x00, 0x02, 0x1B, 0x1C, 0x00, 0xFF]`
  - Positive calibrated + warm drum (`gap_offset=+120` → `k_gap=1.120`, `version=2`, `v_pk0=7.195`, `drum_delta_t=15.0 °C`):
    `[0xF5, 0x78, 0x00, 0x02, 0x1B, 0x1C, 0x1E, 0xFF]`
  - Negative calibrated (`gap_offset=-50` → `k_gap=0.950`, `version=2`, `v_pk0=7.195`, `drum_delta_t=0.0`):
    `[0xF5, 0xCE, 0xFF, 0x02, 0x1B, 0x1C, 0x00, 0xFF]`
  - Uninitialized / invalid (`gap_offset=-1`, `version=0xFFFF`, `v_pk0=NaN`, `drum_delta_t=NaN`):
    `[0xF5, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]`

## 8.3 Decisions to Lock Before Coding

1. **Byte 6 (`drum_delta_t` vs. `0xFF` reserved):**
   - **Option A (Recommended):** Populate Byte 6 with live `magnet_get_drum_delta_t()` in `0.5 °C` steps (`0..254`, `0xFF` = invalid) for zero-cost thermal model visibility on bench/rides.
   - **Option B:** Leave Byte 6 as `0xFF` reserved so `0xF5` contains strictly static flash calibration parameters.
2. **Read-only `0xF5` vs. Bidirectional `0xF5`:**
   - **Option A (Recommended):** Keep `0xF5` **read-only** and retain `0xF0 / 0x67 / 0x20` for writes (smallest nRF51 flash delta, zero firmware-version write branching in PWA/CLI; Byte 7 stays `0xFF` reserved for future writable flags).
   - **Option B:** Also handle RX `0xF5` in `ant_fec_rx_handle()` (bit 7 of Byte 7 = `persist`, mirroring `0xF2`/`0xF3`) to enable volatile (`persist=0`) `gap_offset` / `v_pk0` tuning, while keeping `0xF0 / 0x67 / 0x20` for backward compatibility.
3. **PWA manual `gap_offset` validation bounds (`settingsValidation.ts:65-71`):**
   - Currently `[-200, +200]`, whereas firmware Mag-ON spin-down (`calibration.c`) fits `k_gap ∈ [0.50, 2.00]` (`gap_offset ∈ [-500, +1000]`) and `encodeFecWriteGapOffset()` allows `[-750, +1500]`.
   - **Recommended:** Widen `validateGapOffset()` to **`[-500, +1000]`** (matching on-device spin-down bounds) and explicitly reject `-1` (`'-1 is reserved; use -2 or 0'`), keeping the Bench slider centered on `-200..200` (with visual clamp only) so a calibrated unit outside `±200` never triggers a false validation error when `0xF5` populates the input.

## 8.4 Firmware Implementation Plan (`irt/firmware/emotion/` & `emotion_test/`)

1. **Define page ID (`ble_ant.h:30-34`):** Add `#define ANT_IRT_PAGE_MAG_CAL 0xF5 // Manufacturer specific page sending magnet calibration factors.`
2. **Add pure host-testable encoder (`libraries/magnet.h` & `libraries/magnet.c`):** Mirror `boot_diag_encode_page_f4()` / `boot_diag_fill_page_f4()` (`boot_diag.c:90-143`):
   - `void magnet_encode_page_f5(const mag_calibration_factors_t *p_factors, float drum_delta_t, uint8_t out_page[8]);`
     - Returns immediately if `out_page == NULL`.
     - If `p_factors == NULL`, fills bytes `1..7` with `0xFF` (`out_page[0] = 0xF5u`).
     - Encodes `gap_offset` as signed 16-bit LE (`(uint16_t)p_factors->gap_offset`), `version` as `uint8_t` (`> 0xFEu` → `0xFFu`), `v_pk0` via `lroundf(v_pk0 * 1000.0f)` (non-finite / `<= 0` / `>= 65535` → `0xFFFFu`), `drum_delta_t` via `lroundf(drum_delta_t * 2.0f)` (`isnan` → `0xFFu`, `< 0` → `0`, `> 254` → `254`), and `out_page[7] = 0xFFu`.
   - `void magnet_fill_page_f5(uint8_t out_page[8]);` calling `magnet_encode_page_f5(mp_mag_calibration_factors, m_drum_delta_t, out_page)`.
3. **Allow Page `0x46` requests (`libraries/fec_req_queue.c:24-40`):** Add `case 0xF5u:` to `fec_req_page_is_supported()` (11 supported pages total).
4. **Serve `0xF5` on demand (`services/ant_fec.c`):**
   - Add `static uint32_t IRTMagCalPage_Send(void)` calling `magnet_fill_page_f5(tx_buffer)` and `sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer)`.
   - Add `case ANT_IRT_PAGE_MAG_CAL: err_code = IRTMagCalPage_Send(); break;` in `dequeue_request()` (`ant_fec.c:859-871`).
   - Do **not** add `0xF5` to the periodic `ant_fec_tx_send()` superframe.
5. **Harden existing write path (`main.c:1495-1501`):** In `on_set_parameter()` (`case IRT_MSG_SUBPAGE_GAP_OFFSET:`):
   - Copy into `int16_t raw_offset`; if `raw_offset == (int16_t)MAG_GAP_OFFSET_UNINIT`, remap to `0` (matching `calibration_encode_gap_offset()` in `calibration.c:837-840`).
   - Set `mp_user_profile->ca_mag_factors.gap_offset = raw_offset;` and `mp_user_profile->ca_mag_factors.version = MAG_CAL_VERSION;` before calling `magnet_init()` and `user_profile_store()`.
6. **Host unit tests (`emotion_test/` — zero Makefile changes required since `magnet.c` and `fec_req_queue.c` are already linked):**
   - `libraries/test_magnet.c`: add `test_magnet_encode_page_f5()` asserting all 4 golden wire vectors, `NULL` pointer safety, `drum_delta_t` clamping (`< 0 → 0`, `> 127.0 °C → 254`, `NaN → 0xFF`), `v_pk0` invalid handling (`0`, negative, `>= 65.535`, `NaN` → `0xFFFF`), and `magnet_fill_page_f5()` integration with `magnet_init()` / `magnet_set_drum_delta_t()`.
   - `libraries/test_fec_req_queue.c`: update `test_supported_pages_and_rejection` and `test_burst_overflow_no_crash` to include `0xF5u` (`11` supported pages) and confirm Page `0x46` request for `0xF5` enqueues cleanly.

## 8.5 PWA Implementation Plan & Edge Scenarios (`irt_pwa/`)

1. **Protocol codec (`src/ant/irtProtocol.ts`):**
   - Add `IRT_MAG_CAL: 0xf5` to `AntPage` (`lines 38-43`).
   - Add `FecMagCal` interface (`gapOffset: number`, `kGap: number`, `uninitialized: boolean`, `version?: number`, `vPk0Mps?: number`, `drumDeltaTC?: number`) and `decodeFecMagCal(data: ArrayLike<number>): FecMagCal` (validates `data.length >= 8` and `data[0] === AntPage.IRT_MAG_CAL`; reads signed `int16_t` LE `gapOffset`, sets `uninitialized = (gapOffset === -1)`, computes `kGap` via `kGapFromOffset(gapOffset)`, decodes optional `version`, `vPk0Mps`, `drumDeltaTC`).
   - In `encodeFecWriteGapOffset()` (`lines 716-731`): reject `-1` with `RangeError` (reserved erased-flash sentinel).
2. **Validation (`src/ant/settingsValidation.ts:65-71`):**
   - Widen `validateGapOffset()` per §8.3 (`-500..1000` recommended) and reject `-1` explicitly with `'-1 is reserved; use -2 or 0'`.
3. **ANT+ hook (`src/hooks/useAntDevice.ts`):**
   - Add `fecMagCal` state + `fecMagCalRef` (cleared to `null` on disconnect or device switch, mirroring `fecSettings`).
   - Handle `page === AntPage.IRT_MAG_CAL` in RX dispatch (`lines 904-950`): decode, update state/ref, clear spin-down refresh timers when waiting on a Mag-ON refresh, and call `recorderRef.current.recordMeta(getSessionMetadata())`.
   - Request `AntPage.IRT_MAG_CAL` in `readAllCalibration()` (`lines 1601-1604`) via `tryReq(...)`.
   - In `writeFecGapOffset()` (`lines 1720-1730`): wait `400 ms` after ACK and send `encodeRequestDataPage(AntPage.IRT_MAG_CAL)` to read back & verify the saved value (mirroring `writeFecIrtSettings` at `line 1711` and `writeFecPowerAdjust` at `line 1746`).
   - **Mag-ON Spin-Down before → after snapshot & refresh:**
     - Add `spinDownPreviousKGap` state + ref (mirroring `spinDownPreviousRr` at `lines 426, 444, 803-806, 1495-1561`), snapshotted from `fecMagCalRef.current?.kGap ?? null` when Mag-ON spin-down starts or when Page `0x02` infers `mag_on`.
     - Generalize `shouldRefreshSettingsAfterSpinDown()` (`lines 113-124`) into `getPostSpinDownRefreshPage(response, mode, lastProgress): number | null` returning `AntPage.IRT_SETTINGS` (`0xF2`) on Mag-OFF pass, `AntPage.IRT_MAG_CAL` (`0xF5`) on Mag-ON pass, and `null` on fail — reusing the existing `850 ms` post-burst delay + `3000 ms` fallback timeout (`lines 839-869`).
   - Include `fecMagCal` in `getSessionMetadata()` (`lines 449-463`) and `antRecorder.ts` `SessionMetadata` (`lines 48-90, 258-270`).
4. **UI updates:**
   - **Bench tab (`src/App.tsx:503-508, 2670-2720`):** Sync `gapOffset` input from `ant.fecMagCal` on arrival (`uninitialized` → `'0'`); display live readback summary (`k_gap = 1.120`, `gap_offset = +120`, `v_pk0 = 7.195 m/s`, `Eddy v2`, or `Uncalibrated (1.000)`) when `ant.fecMagCal !== null`, falling back to `"Write-only on FW <= 2.1.1"` when `null`. Skip `-1` when dragging the slider. **Never disable `Write Gap Offset` when `ant.fecMagCal === null`** so older firmware remains writable.
   - **Spin-Down Calibration Card (`src/components/SpinDownCalibrationCard.tsx:30-45, 313-315, 656-675`):** Pass `fecMagCal` and `previousKGap`; replace the static write-only notice with:
     - `"Refreshing…"` while awaiting `0xF5`,
     - `previousKGap.toFixed(3) → fecMagCal.kGap.toFixed(3)` + delta chip (`+0.045 (+4.2%)`) when both before & after are available,
     - current `fecMagCal.kGap.toFixed(3)` when only post-calibration `0xF5` is present,
     - graceful fallback (`"Saved on roller (update firmware for k_gap readback)"`) if `fecMagCal === null` after the 3 s timeout (`<= v2.1.1` firmware).
   - **Model Explorer (`src/components/ServoModelExplorerView.tsx:1682-1706`):** Pass `fecMagCal`; include it in `hasConnectedSettings` and load `next.gapOffset = fecMagCal.uninitialized ? 0 : fecMagCal.gapOffset` in `handleLoadConnectedSettings()`.
   - **Settings Reference (`src/components/SettingsReferenceCard.tsx:48-58`):** Update `whereFound` to `'FE-C Magnet Cal (Read 0xF5 / Write 0xF0:0x67)'` and note `-1` reserved sentinel.
5. **Settings Backup & Restore (`src/ant/settingsBackup.ts` & `useAntDevice.ts:1874-1945`):**
   - Add optional `magCal?: FecMagCal` to `IrtSettingsBackup.fec` (keeps `schemaVersion: 1` backward-compatible with existing backup JSON files).
   - Update `buildSettingsBackup()`, `parseSettingsBackup()` (`hasFec` includes `backup.fec.magCal !== undefined`), and `formatBackupSummary()` (prints `Mag Cal (0xF5): gap_offset=+120 (k_gap=1.120)`).
   - In `restoreSettingsBackup()`: pre-validate `backup.fec.magCal.gapOffset` before step 1; when `!magCal.uninitialized` (`gapOffset !== -1`) and `persist === true`, send `encodeFecWriteGapOffset(magCal.gapOffset)`. When `persist === false`, skip writing `gap_offset` (with a clear status note) because firmware's `0xF0 / 0x67 / 0x20` handler always persists to flash.
6. **PWA Edge Scenarios to Handle Explicitly:**
   - **Connected firmware `<= v2.1.1` (no `0xF5` support):** `tryReq` swallows dropped `0xF5` requests cleanly; `fecMagCal` stays `null`; Bench `Write Gap Offset` stays enabled; Mag-ON spin-down completes cleanly after the 3 s fallback timer with no stuck spinner.
   - **Erased / uninitialized flash (`gap_offset = -1` / `0xFFFF`):** Decoded with `uninitialized: true, kGap: 1.0`; Bench input pre-fills `'0'` (never `'-1'`); backup restore skips writing `-1` instead of throwing.
   - **Reconnect / device switch:** Clear `fecMagCal` and `spinDownPreviousKGap` on disconnect so Roller A's `k_gap` never leaks onto Roller B.
   - **Post-spindown `0x01` burst timing:** Keep the `850 ms` delay before requesting `0xF5` so the request lands after the firmware's 3× Page `0x01` response burst (`750 ms` at 4 Hz) finishes and transitions back to `CAL_STATE_IDLE`.
   - **Calibrated `gap_offset` outside visual slider range (`±200`):** `validateGapOffset()` accepts `[-500, +1000]`; `clampSliderValue()` clamps only the slider thumb without overwriting the numeric input.
7. **PWA Vitest coverage:**
   - `src/ant/protocol.test.ts`: decode all 4 golden vectors for `decodeFecMagCal()`; verify short-length / wrong-page errors; assert `encodeFecWriteGapOffset(-1)` throws `RangeError`; test backup build/parse/summary with and without `magCal`.
   - `src/ant/settingsValidation.test.ts`: verify `-500`, `-2`, `0`, `+120`, `+1000` pass and `-1`, `-501`, `+1001`, `'12.5'` fail.
   - `src/hooks/useAntDevice.test.ts`: test `getPostSpinDownRefreshPage()` across Mag-OFF pass (`0xF2`), Mag-ON pass (`0xF5`), inferred mode from Page `0x02`, and failure (`null`).
   - `src/components/spinDownHelpers.test.ts`: cover `computeValueDelta()` for `k_gap` before → after deltas.

## 8.6 Python CLI Implementation Plan (`irt_pwa/cli/` & `irt_cli/`)

Both Python CLI packages share identical `protocol.py` modules and are **in scope**:
- In both `irt_pwa/cli/src/irt_cli/protocol.py` and `irt_cli/src/irt_cli/protocol.py`:
  - Add `PAGE_IRT_MAG_CAL = 0xF5`, `IrtMagCal` dataclass (`gap_offset`, `k_gap`, `uninitialized`, `version`, `v_pk0_mps`, `drum_delta_t_c`), and `decode_irt_mag_cal(data)`.
  - Reject `-1` in `encode_set_gap_offset()`.
- In both `irt_pwa/cli/src/irt_cli/cli.py` and `irt_cli/src/irt_cli/cli.py`:
  - Add a `mag-cal` (or `gap-offset`) subcommand that requests `PAGE_IRT_MAG_CAL` via Page `0x46` and prints decoded `gap_offset`, `k_gap`, `version`, `v_pk0`, and `drum_delta_t` (with a clean timeout note on `<= v2.1.1` firmware), plus optional `--set <offset>` write + readback verification.
- Add golden-vector unit tests for `decode_irt_mag_cal()` and `-1` write rejection in both `irt_pwa/cli/tests/test_protocol.py` and `irt_cli/tests/test_protocol.py`.

## 8.7 Verification & Rollout Sequence

1. **Firmware:** From `irt/firmware/`, run `./docker-build.sh test` (all 4 host suites) and `./docker-build.sh`; confirm flash delta and RAM headroom (`__StackLimit - __HeapLimit`) in `emotion/_build/*.Map`.
2. **PWA:** From `irt_pwa/`, run `npm test` and `npm run build`.
3. **Python CLIs:** Run `pytest` in both `irt_pwa/cli/` and `irt_cli/`.
4. **Bench verification (upgraded firmware + `<= v2.1.1` regression check):**
   - Connect to upgraded roller → verify automatic `0xF5` readback populates Bench tab, Model Explorer, and JSONL session metadata with `gap_offset`, `k_gap`, `version=2`, `v_pk0=7.195 m/s`.
   - Write `+120` and `-50` via Bench tab → verify automatic `0xF5` readback confirms `+120` (`1.120`) and `-50` (`0.950`) before and after power cycle.
   - Run Mag-ON `k_gap` spin-down → verify `SpinDownCalibrationCard` automatically refreshes `0xF5` and displays the `before → after k_gap` delta.
   - Export JSON settings backup → change `gap_offset` → restore backup with `persist=true` and verify `0xF5` readback matches; verify `persist=false` restore skips flash `gap_offset` write.
   - Connect a `<= v2.1.1` roller → verify graceful degradation (no error banner on connect, Bench `Write Gap Offset` remains enabled, Mag-ON spin-down exits `Refreshing…` cleanly on timeout).
