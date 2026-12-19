# Phase 8 Implementation — Independent Cross-Stack QA Audit Report

**Scope:** Magnet Calibration Readback (Page `0xF5`, Firmware `v2.1.4`) across `firmware/`, `pwa/`, and `cli/`  
**Audited Against:**
- `phase-8-execution-plan.md` (locked decisions, wire contract, golden vectors `GV-1..GV-4`, RTM `FW-01..06`, `PWA-01..07`, `CLI-01..02`, `EDGE-01..05`)
- `plans/phases/phase-8-magnet-calibration-readback.md`
- `AGENTS.md` and `firmware/AGENTS.md`

**Audit Date:** 2026-12-19  
**Verdict:** **PASS** (0 Blocker, 0 Major, 2 Minor non-blocking observations)

---

## 1. Independent Canonical Verification Results

All canonical commands were executed independently against the working tree (including clean recompiles of firmware host tests, debug firmware, and release firmware):

| Workstream | Command | Result | Key Metrics |
| :--- | :--- | :---: | :--- |
| **Firmware (Tests)** | `make clean && make` in `emotion_test/` + `./docker-build.sh test` | **PASS** | **108/108** CuTest assertions (`test.exe`: 64, `test_power_speed.exe`: 8, `test_ant_bp.exe`: 12, `test_calibration.exe`: 18, `test_ant_fec.exe`: 4, `test_ctf_offset.exe`: 1, `overflow`: 1); 0 warnings in modified files |
| **Firmware (Debug)** | `./docker-build.sh clean && ./docker-build.sh debug` | **PASS** | Clean compile with `ENABLE_DEBUG_LOG`, `ENABLE_DEBUG_ASSERT`, `SIMPLE_UART`; 0 warnings in modified C files |
| **Firmware (Release)** | `./docker-build.sh clean && ./docker-build.sh` | **PASS** | `IRT_V2_REV_A1_C_2_1_4.bin`: **41,960 B** (`+320 B` vs v2.1.3; **79,896 B** free under `121,856 B` DFU ceiling); `.zip`: **42,463 B** (`+320 B`) |
| **Firmware (Map / ABI)** | Inspect `emotion/_build/IRT_V2_REV_A1_C_2_1_4.Map` | **PASS** | `arm-none-eabi-size`: `text=41,648`, `data=312`, `bss=3,380` (`dec=45,340`); **`__aeabi_d*`: 0 matches**; Free RAM `__StackLimit (0x20003780) - __HeapLimit (0x20003458)` = **808 B** (`0 B` delta vs v2.1.3); all numbers match `firmware/CHANGELOG.txt` byte-for-byte |
| **PWA** | `cd pwa && npm test && npm run build` | **PASS** | **16/16** Vitest files, **195/195** tests passing; `tsc -b && vite build` succeeded cleanly (PWA SW generated) |
| **CLI** | `cd cli && uv run pytest -v` | **PASS** | **35/35** pytest tests passing (`15.70s`) |
| **CLI (Smoke)** | `uv run irt mag-cal --help` & `uv run irt mag-cal --set -1` | **PASS** | Help flags match spec; `--set -1` exits immediately with code **2** (`Invalid argument: gap_offset -1 is reserved (uninitialized flash sentinel)`) without touching USB |

### `firmware/CHANGELOG.txt` Byte-for-Byte Verification
Every metric published in `firmware/CHANGELOG.txt` (`Version 2.1.4`, lines 8–50) was verified against live build outputs:
- `.bin`: `41,960 B` (`41,640 + 320`) — **EXACT MATCH**
- `.zip`: `42,463 B` (`42,143 + 320`) — **EXACT MATCH**
- `arm-none-eabi-size`: `text 41,648 B, data 312 B, bss 3,380 B` — **EXACT MATCH**
- Flash headroom: `121,856 - 41,960 = 79,896 B` — **EXACT MATCH**
- `__aeabi_d*` symbols: `0` — **EXACT MATCH**
- Free RAM (`__StackLimit - __HeapLimit`): `808 B` (`0 B` delta) — **EXACT MATCH**
- Host unit tests: `108/108` (`64 + 8 + 12 + 18 + 4 + 1 + 1`) — **EXACT MATCH**

---

## 2. Requirements Traceability Matrix (RTM) Verification

| Req ID | Status | Implementation Evidence (`file:lines`) | Test / Verification Evidence |
| :--- | :---: | :--- | :--- |
| **FW-01** | **PASS** | `firmware/emotion/ble_ant.h:34` (`#define ANT_IRT_PAGE_MAG_CAL 0xF5`) | `firmware/emotion_test/ant_fec/test_ant_fec.c::test_page_46_requests_page_f5` |
| **FW-02** | **PASS** | `firmware/emotion/libraries/magnet.h:84-90`, `magnet.c:283-351` (`magnet_encode_page_f5`, `magnet_fill_page_f5`, single-precision `f` constants, `isfinite()`, `lroundf()`, Byte 6 `drum_delta_t`) | `firmware/emotion_test/libraries/test_magnet.c::test_magnet_encode_page_f5` (GV-1..GV-4 + `magnet_fill_page_f5`) |
| **FW-03** | **PASS** | `firmware/emotion/libraries/fec_req_queue.c:37` (`case 0xF5u:`, 11 supported pages) | `firmware/emotion_test/libraries/test_fec_req_queue.c::test_supported_pages_and_rejection`, `test_burst_overflow_no_crash` |
| **FW-04** | **PASS** | `firmware/emotion/services/ant_fec.c:23,465-470,877-879` (`IRTMagCalPage_Send()` invoked solely from `dequeue_request()`, absent from `ant_fec_tx_send()` lines 977–1057; no `APP_ERROR_CHECK` on TX) | `firmware/emotion_test/ant_fec/test_ant_fec.c::test_page_46_requests_page_f5` (130-msg superframe = 0 `0xF5` TX + Page `0x46` triggers exact GV-2 once) |
| **FW-05** | **PASS** | `firmware/emotion/main.c:1260-1275` (`on_set_parameter` copies via `memcpy`, remaps `MAG_GAP_OFFSET_UNINIT (-1)` → `0`, stamps `version = MAG_CAL_VERSION`, calls `magnet_init()` + `user_profile_store()`) | Code inspection + clean release & debug Docker builds |
| **FW-06** | **PASS** | `firmware/emotion/Makefile:95` (`SW_REVISION_BLD := 4`), `firmware/CHANGELOG.txt:4-50` | Clean release build + `.Map` grep (`0` `__aeabi_d*`, `808 B` free RAM, `41,960 B` `.bin`) |
| **PWA-01** | **PASS** | `pwa/src/ant/irtProtocol.ts:44,170-177,346-372,758-760` (`AntPage.IRT_MAG_CAL`, `FecMagCal`, `decodeFecMagCal`, `encodeFecWriteGapOffset(-1)` throws `RangeError`; zero imports) | `pwa/src/ant/protocol.test.ts` (GV-1..GV-4, extreme `[0.25, 2.50]` clamp, short/wrong page throws, `-1` `RangeError`) |
| **PWA-02** | **PASS** | `pwa/src/ant/settingsValidation.ts:65-76` (`min: -500, max: 1000, integer: true`; `-1` → `'-1 is reserved; use -2 or 0'`) | `pwa/src/ant/settingsValidation.test.ts:42-52` |
| **PWA-03** | **PASS** | `pwa/src/hooks/useAntDevice.ts:118-139,514-547,905-920,953-984,1027-1035,1076-1093,1679-1681,1762,1883-1886,2135,2144` (`getPostSpinDownRefreshPage`, `fecMagCal`, `spinDownPreviousKGap`, `readAllCalibration` req `0xF5`, `writeFecGapOffset` 400 ms verify, Mag-ON `0xF5` refresh) | `pwa/src/hooks/useAntDevice.test.ts` (`getPostSpinDownRefreshPage` 8 cases) |
| **PWA-04** | **PASS** | `pwa/src/App.tsx:538-544,703,2689-2752` (live summary + `Write-only on FW <= 2.1.3`, `min={-500} max={1000}` input, `-200..200` slider skipping `-1` up & down, `Write Gap Offset` stays enabled when `fecMagCal === null`, `visibleLogs` `'irt'` includes `0xF5`) | `npm run build` + code inspection (see `[MIN-1]` polish note) |
| **PWA-05** | **PASS** | `pwa/src/components/SpinDownCalibrationCard.tsx:36-37,184-185,322-325,405-410,677-734`, `pwa/src/App.tsx:1784-1785` (all 4 states verified: refreshing, before→after + delta chip, post-only `k_gap`, legacy fallback) | `pwa/src/components/spinDownHelpers.test.ts:31-38` + `npm run build` |
| **PWA-06** | **PASS** | `pwa/src/components/ServoModelExplorerView.tsx:4,103,1669,1685-1687,1706-1708,2282` (`fecMagCal` prop, `hasConnectedSettings`, loads `uninitialized ? 0 : gapOffset`, slider visually clamped `clamp(settings.gapOffset, -200, 200)` with unclamped `op.kGap`); `pwa/src/components/SettingsReferenceCard.tsx:50-55` | `npm run build` + code inspection |
| **PWA-07** | **PASS** | `pwa/src/ant/settingsBackup.ts:7,27,38,53,86,121-129`, `pwa/src/ant/antRecorder.ts:20,31,59,76,93,231-233,276`, `pwa/src/hooks/useAntDevice.ts:155-218,2054-2080`, `pwa/src/App.tsx:547-560` | `pwa/src/ant/protocol.test.ts`, `pwa/src/ant/antRecorder.test.ts`, `pwa/src/hooks/useAntDevice.test.ts::planSettingsBackupRestore` |
| **CLI-01** | **PASS** | `cli/src/irt_cli/protocol.py:39,112-121,193-216,258-259` (`PAGE_IRT_MAG_CAL`, `IrtMagCal`, `decode_irt_mag_cal`, `-1` and `bool` rejection in `encode_set_gap_offset`) | `cli/tests/test_protocol.py::test_decode_irt_mag_cal_golden_vectors`, `test_decode_irt_mag_cal_clamping_and_errors`, `test_encode_set_gap_offset_rejects_minus_one` |
| **CLI-02** | **PASS** | `cli/src/irt_cli/cli.py:76-86,218-297,329-345,428-429` (`mag-cal` read/write/verify, 0.4 s wait, `--no-verify`, pre-USB validation returning exit `2`, `<= 2.1.3` timeout messages) | `cli/tests/test_protocol.py::test_format_mag_cal`, `test_cli_mag_cal_parser`, `test_cli_mag_cal_read_and_write_flows` + live `uv run irt mag-cal --help` / `--set -1` |
| **EDGE-01** | **PASS** | `firmware/emotion/libraries/magnet.c:287-345` (NULL `out_page` / `p_factors`, non-finite / out-of-range `v_pk0` & `drum_delta_t`, no float-to-int UB) | `firmware/emotion_test/libraries/test_magnet.c::test_magnet_encode_page_f5` |
| **EDGE-02** | **PASS** | `irtProtocol.ts:356-360`, `App.tsx:540`, `ServoModelExplorerView.tsx:1707`, `useAntDevice.ts:161-166`, `protocol.py:198-202` (erased flash `-1` / `0xFFFF` → `uninitialized=true, kGap=1.0`, Bench pre-fills `'0'`, restore skips `-1`) | `protocol.test.ts` (GV-4), `useAntDevice.test.ts`, `test_protocol.py` (GV-4) |
| **EDGE-03** | **PASS** | `useAntDevice.ts:970-984,1745-1762`, `App.tsx:2685,2747`, `SpinDownCalibrationCard.tsx:706-710`, `cli.py:264-271,286-293` (legacy `<= 2.1.3` degrades cleanly without connect errors, stuck spinners, or disabled writes) | `useAntDevice.test.ts`, `test_protocol.py::test_cli_mag_cal_read_and_write_flows` |
| **EDGE-04** | **PASS** | `pwa/src/hooks/useAntDevice.ts:155-218,2054-2080` (`planSettingsBackupRestore` pre-validates `magCal` before step 1; `persist === false` skips `magCal` cleanly with status note including magCal-only backups) | `pwa/src/hooks/useAntDevice.test.ts::planSettingsBackupRestore` (4 tests) |
| **EDGE-05** | **PASS** | `useAntDevice.ts:727-728,984,1200-1201,1458,1466` (disconnect/switch clears `fecMagCal` & `spinDownPreviousKGap`; `850 ms` post-spindown burst delay preserved); `irtProtocol.ts` has 0 imports (no circular dependency with `magnetServoModel.ts`) | `npm test && npm run build` + import scan |

---

## 3. Cross-Stack Security, Parity & Anti-Shortcut Checks

- **Wire-Contract Parity (`GV-1..GV-4`):** Verified byte-for-byte identical encoding/decoding across `magnet.c`, `irtProtocol.ts`, and `protocol.py`, including two's-complement signed `int16_t` LE `gap_offset`, `k_gap` clamping (`[0.25, 2.50]`, `0` and `-1` → `1.0`), `version > 0xFE → 0xFF`, `v_pk0` `<= 0` / `>= 65.535` / rounded `>= 65535` / non-finite → `0xFFFF`, `drum_delta_t` `< 0 → 0` / `>= 127 → 254` / non-finite → `0xFF`, and Byte 7 = `0xFF`.
- **nRF51 Embedded Safety:**
  - Zero `__aeabi_d*` symbols in `IRT_V2_REV_A1_C_2_1_4.Map` (all float constants carry `f` suffixes).
  - Zero float-to-int UB: both `lroundf()` calls in `magnet_encode_page_f5()` are guarded by `isfinite()` and tight range checks (`(0, 65.535)` and `(0, 127)`).
  - Zero flash ABI drift: `sizeof(mag_calibration_factors_t) == 40` (compile-time check in `magnet.h:46`), `sizeof(user_profile_t) == 108` (`test_ant_fec.c::test_user_profile_abi_108_bytes`).
  - No `APP_ERROR_CHECK` on transient ANT TX errors (`IRTMagCalPage_Send` returns error to `dequeue_request`, which retries cleanly).
  - Unaligned Cortex-M0 safety preserved in `main.c:1263` via `memcpy(&raw_offset, &buffer[...], sizeof(raw_offset))`.
- **Anti-Shortcut & Hygiene Scan:**
  - Zero `TODO`, `FIXME`, `HACK`, or `XXX` markers introduced in `git diff`.
  - Zero stale `<= 2.1.1` or `v2.0.x` references introduced in Phase 8 code (all user-facing fallback text consistently cites `<= 2.1.3` / `>= 2.1.4`).
  - Zero untracked / leftover scratch files in `git status --porcelain`.
  - Zero skipped or tautological tests; `test_ant_fec.c` links real `magnet.c` and exercises the live `Page 0x46 → ant_fec_rx_handle → dequeue_request → IRTMagCalPage_Send → magnet_fill_page_f5` pipeline.

---

## 4. Findings

### BLOCKER
*None.*

### MAJOR
*None.*

### MINOR (Non-Blocking Observations)

#### `[MIN-1]` (`PWA`) — Bench `gapOffset` Text Input Not Reset on Direct Roller-to-Roller Switch Without Disconnect
- **Where:** `pwa/src/App.tsx:538-544` (`useEffect` syncing `gapOffset`), `pwa/src/App.tsx:1641,1714` (direct `ant.connectDevice(...)` callers).
- **Observation:** `useAntDevice.ts` properly clears `fecMagCal` and `spinDownPreviousKGap` inside `connectDevice()` (`lines 1458, 1466`), and `App.tsx:538-544` resets the Bench `gapOffset` input to `'0'` when `!ant.activeDevice`. However, if a user switches directly from Roller A (`v2.1.4`, `gapOffset = 120`) to a legacy Roller B (`<= v2.1.3`, no `0xF5` response) via a nearby-device Connect button without clicking Disconnect first, `ant.activeDevice` transitions directly from Roller A to Roller B (never `null`). Consequently `ant.fecMagCal` clears to `null` and the Bench summary switches to `"Write-only on FW <= 2.1.3 (persists to flash)"`, but the editable `gapOffset` input retains `'120'` from Roller A.
- **Suggested Polish:** Add a lightweight `useEffect(() => { setGapOffset('0'); }, [ant.activeDevice?.deviceId]);` so switching device IDs resets the Bench input cleanly without clearing user edits during `Read All` on the same roller.
- **Post-Audit Resolution:** Resolved in `pwa/src/App.tsx` by splitting `gapOffset` sync into two ordered `useEffect` hooks (`[ant.activeDevice]` reset → `[ant.fecMagCal]` sync) and re-verified (`16/16` Vitest files, `195/195` tests, clean `tsc -b && vite build`).

#### `[MIN-2]` (`DOCS/SCOPE`) — Roadmap Version-Column Edits in `plans/master_plan.md`
- **Where:** `plans/master_plan.md:37-39`.
- **Observation:** The working tree includes a 3-line edit updating the Target Version column for Phases 8, 9, and 10 (`Post-v2.1.2` → `v2.1.4`, `v2.1.5`, `v2.2.0`), while leaving Phase 8 status as `[ ] 📝 Planned`. Benign housekeeping; confirm whether to include or update Phase 8 status when cutting the `v2.1.4` release commit.

---

## 5. Conclusion

**Final Verdict: `PASS`**

All 20 RTM requirements (`FW-01..06`, `PWA-01..07`, `CLI-01..02`, `EDGE-01..05`) are implemented with byte-for-byte cross-stack wire parity, verified against live Docker firmware builds (`v2.1.4`), host CuTest (`108/108`), Vitest (`195/195`), Vite production build, and Python pytest (`35/35`). Zero blocker or major defects were found; Phase 8 is ready for release/bench verification.
