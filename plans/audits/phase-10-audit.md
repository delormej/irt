# Phase 10A Implementation — Independent QA Audit Report

**Scope:** BLE FTMS (`0x1826`) Support (Phase 10A, Firmware `v2.2.0`) across `firmware/emotion/` and `firmware/emotion_test/`  
**Audited Against:**
- `phase-10-execution-plan.md` (locked decisions `D-1..D-9`, wire contract §3, Golden Vectors `GV-1..GV-20`, RTM `FTMS-01..10`, `EDGE-01..06`)
- `plans/phases/phase-10-ble-ftms-support.md`
- `AGENTS.md` and `firmware/AGENTS.md`

**Audit Date:** 2026-12-20  
**Verdict:** **PASS** (0 Blocker, 0 Major, 1 Minor doc-comment polish resolved post-audit)

---

## 1. Independent Canonical Verification Results

All canonical Docker build and test commands were executed independently from `firmware/` (leaving the clean release build in place):

| Workstream | Command | Result | Key Metrics |
| :--- | :--- | :---: | :--- |
| **Firmware (Host Tests)** | Clean build + `./docker-build.sh test` | **PASS** | **138/138** CuTest assertions (`test.exe`: 88 incl. 13 new `ble_ftms` + 3 new `resistance`, `test_power_speed.exe`: 8, `test_ant_bp.exe`: 12, `test_calibration.exe`: 18, `test_ant_fec.exe`: 10, `test_ctf_offset.exe`: 1+1); 0 `-Wall` warnings in new/modified files |
| **Firmware (Debug)** | `./docker-build.sh clean && ./docker-build.sh debug` | **PASS** | Clean compile (`text=72,184`, `data=696`, `bss=3,616`); 0 warnings in new/modified C/H files |
| **Firmware (Release)** | `./docker-build.sh clean && ./docker-build.sh` | **PASS** | `IRT_V2_REV_A1_C_2_2_0.bin`: **45,360 B** (`+3,096 B` vs `42,264 B` `v2.1.6` baseline; **76,496 B / 62.8% free** under `121,856 B` DFU ceiling; **14,544 B free** under `59,904 B` dual-bank ceiling); `.zip`: **45,863 B** |
| **Firmware (Map / ABI / RAM)** | Inspect `emotion/_build/IRT_V2_REV_A1_C_2_2_0.Map` & `arm-none-eabi-size` | **PASS** | `text=45,028`, `data=332`, `bss=3,368` (`dec=48,728`); **`__aeabi_d*`: 0 matches**; **`wahoo*` dead symbols: 0** (LTO-stripped); Free RAM `__StackLimit (0x20003780) - __HeapLimit (0x20003460)` = **800 B** (`-8 B` vs `808 B` baseline; `m_ftms` = `48 B`, `m_cps` = `120 B` vs `132 B` before, `bp_response_queue` = `-33 B`) |
| **Static Guardrails** | `grep` & `git status` checks | **PASS** | `0` `APP_ERROR_CHECK` in `ble_ftms*.c`; `0` `VLOC_USER` in `ble_ftms*.c`; `0` edits in `firmware/nrf51sdk_7.2/`, `pwa/`, `cli/`; `SW_REVISION` bumped to `2.2.0`; `bp_response_queue.c/.h` deleted |

---

## 2. Requirements Traceability Matrix (RTM) & Golden Vectors (`GV-1..GV-20`)

| Req ID | Status | Implementation Evidence (`file:lines`) | Test / Verification Evidence |
| :--- | :---: | :--- | :--- |
| **FTMS-01** (`GV-1..3`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:98-125`, `ble_ftms.c:324-360` | `test_ble_ftms.c::test_encode_features_and_ranges` (`80 40 00 00 0C 60 00 00`, `00 00 64 00 01 00`, `00 00 D0 07 01 00`; Cadence Bit 1 = `0`, Spin Down Bit 15 = `0`) |
| **FTMS-02** (`GV-4..6`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:127-149`, `ble_ftms.c:423-470`, `ble_ant.c:568-575` | `test_ble_ftms.c::test_encode_indoor_bike_data` (Idle, Riding `10 m/s`/`50%`/`250 W`, float-domain clamps for `200 m/s`/`-1 m/s`/`NAN`/`+Inf`, signed power `-5 W`) |
| **FTMS-03** (`GV-7,8,14`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:151-208,315-323`, `ble_ftms.c:262-279`, `main.c:1064-1071` | `test_ble_ftms.c::test_ctrl_pt_control_gating_and_reset` (`0x05` unauth, `0x00` idempotent & extra-byte `0x03`, `0x01` Reset clearing `has_control`) |
| **FTMS-04** (`GV-9`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:210-231`, `main.c:1073-1075` | `test_ble_ftms.c::test_ctrl_pt_resistance_1b_and_2b` (1 B `uint8` & 2 B `sint16`, `[0..100]`, out-of-range & bad-length `0x03`) |
| **FTMS-05** (`GV-10`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:233-243`, `main.c:1077-1086` (`0 W` -> `resistance_level_set(0)`, `1..2000` -> `resistance_erg_set()`) | `test_ble_ftms.c::test_ctrl_pt_target_power_bounds` (`0 W`, `250 W`, `2000 W`, `2001 W`, `-1 W`) |
| **FTMS-06** (`GV-11,20b`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:205-208,245-256`, `main.c:1088-1104`, `libraries/resistance.c:770-777` (`resistance_resume()`) | `test_ble_ftms.c::test_ctrl_pt_start_stop_pause` + `test_resistance.c::test_resistance_resume_restarts_timer_after_pause` |
| **FTMS-07** (`GV-12,20a`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:258-278`, `main.c:1106-1112`, `libraries/resistance.c:740-766` (atomic `resistance_sim_set(..., 1.0f)`) | `test_ble_ftms.c::test_ctrl_pt_simulation_params` + `test_resistance.c::test_resistance_sim_set_atomic_no_stale_leak` |
| **FTMS-08** (`GV-13`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:280-292`, `main.c:1114-1120` | `test_ble_ftms.c::test_ctrl_pt_wheel_circumference` (`20960`, `18009` -> `0x03`, `18010`, `25400`, `25410` -> `0x03`) |
| **FTMS-09** (`GV-9..14,19`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:325-427`, `main.c:375-445,729,745,779-793,960-1052` | `test_ble_ftms.c::test_encode_status_payloads` (symmetric rounding + float clamps + NaN -> 0) + `toggle_resistance_mode()` `was_paused` guard |
| **FTMS-10** (`GV-18`) | **PASS** | `firmware/emotion/ble_ant.c:43,62-65,198-237,377-429` (`30 B` advdata, `8 B`/`26 B` scanrsp, `30-75 ms`, `BLE_GATT_HANDLE_INVALID`, log-only `conn_params` handlers) | Compile-time `STATIC_ASSERT(sizeof(DEVICE_NAME) - 1u <= 9u)` + `test_ble_ftms.c::test_adv_and_scanrsp_byte_budget` |
| **EDGE-01** (`GV-15`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:161-183`, `ble_ftms.c:252-260` | `test_ble_ftms.c::test_ctrl_pt_unsupported_and_empty` (`0x13`/`0x99` -> `0x02`, `len==0`/`NULL` -> silent ignore) |
| **EDGE-02** (`GV-16`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:299-306`, `ble_ftms.c:249-250`, `main.c:1058` | `test_ble_ftms.c::test_ctrl_pt_calibration_guard` (`0x03` precedes `0x04`; `0x00` allowed during cal) |
| **EDGE-03** (`GV-17`) | **PASS** | `firmware/emotion/services/ble_ftms_codec.c:429-515`, `ble_ftms.c:15-22,193-225,281-288,405-415` | `test_ble_ftms.c::test_ind_queue_pacing_and_reset` (`mark_sent` only on `NRF_SUCCESS`, `stash` on `NRF_ERROR_BUSY`, coalescing, HVC flush, reset) |
| **EDGE-04** | **PASS** | `firmware/emotion/libraries/resistance.c:369-383` (`!(percent > 0.0f)` -> `2000`, `>= 1.0f` -> `800`) | `test_resistance.c::test_resistance_pct_set_clamping` (`-0.5f, 0.0f, 0.5f, 1.0f, 1.5f, 100.0f, NAN`) |
| **EDGE-05** | **PASS** | `firmware/emotion/services/ble_cps.h/.c` (Wahoo `0xE005` removed, `p_sccd_md = NULL`, `memset(&initial_cpm, 0)`), `bp_response_queue.c/.h` deleted, `wahoo.h` & `WF_ANT_RESPONSE_PAGE_ID` preserved | Clean release + debug + all 6 CuTest binaries pass |
| **EDGE-06** | **PASS** | `ble_ftms.c` (`0` `APP_ERROR_CHECK`, all `VLOC_STACK`, `p_sccd_md = NULL`, `vlen=0` valid `init_len`, `len == BLE_CCCD_VALUE_LEN` checks), `ble_ant.c:130` `BLE_ERROR_CHECK(ERR)` fix | `.Map` / ELF symbols / `grep` / `git diff` verified |

---

## 3. Findings & Resolution

- **BLOCKER:** None.
- **MAJOR:** None.
- **MINOR:**
  - **`[MIN-1]` (`firmware/emotion/ble_ant.c`):** Stale Nordic SDK Doxygen `@note` above `on_conn_params_evt()` still stated it disconnected on failure. **Post-Audit Resolution:** Updated comment to accurately describe log-only behavior and re-verified build.

---

## 4. Next Hardware Bring-Up Gate

Code & build audit is **`PASS`** for `v2.2.0` (`IRT_V2_REV_A1_C_2_2_0.zip`). Before tagging & publishing the `2.2.0` GitHub Release, execute §10.7 hardware bring-up on nRF51422:
1. OTA flash via `bootloader_v2` and verify clean boot (`Page 0xF4` `lastErrorCode == 0`, zero S310 `NRF_ERROR_NO_MEM`).
2. Verify in **nRF Connect** (`0x1826` + Service Data `01 20 00`, reads on `0x2ACC`/`0x2AD6`/`0x2AD8`, 1 Hz `0x2AD2` notifies, `0x2AD9` Write + Indication + `0x2ADA` Status).
3. Verify **Zwift** (SIM + ERG), **TrainerRoad** (ERG + Resistance), **ANT+ remote buttons** emitting `0x2ADA`, simultaneous **ANT+ FE-C + BLE FTMS** at `30–75 ms`, and standard **CPS (`0x1818`)** power-only pairing.
