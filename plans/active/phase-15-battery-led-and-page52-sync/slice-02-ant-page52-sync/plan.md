# Technical Plan: phase-15-battery-led-and-page52-sync - slice-02-ant-page52-sync

## Context & Seams
* **References:** [spec.md](spec.md), [backlog.md](../backlog.md), [answers.md](../answers.md) (Q3, Q5), [SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md](../../../audits/SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md) (non-blocking `SPEC-1`..`SPEC-3`). No `okf/` directory exists in this repo.
* **Affected Files (strict 4-file change):**
  * `firmware/emotion/libraries/fec_req_queue.c` — `fec_req_page_is_supported()` (`24-42`): add `case 82u:`.
  * `firmware/emotion/services/ant_fec.c` — `dequeue_request()` (`943-1018`) & `ant_fec_tx_send()` (`1131-1140`).
  * `firmware/emotion_test/libraries/test_fec_req_queue.c` — `test_supported_pages_and_rejection()` (`25-63`), `test_burst_overflow_no_crash()` (`145-179`), new `test_page52_dedup_rotation_and_yield()`.
  * `firmware/emotion_test/ant_fec/test_ant_fec.c` — stub controls in `sd_ant_broadcast_message_tx()` (`106-119`) & `ant_common_page_transmit()` (`121-125`), plus new Page `0x52` tests (no production files beyond the 2 above).
* **Reused Seams & Key Decisions:**
  * **Minimal signature change (`INV-04`, `EC-07`, `SPEC-3`):** Change `static bool dequeue_request(void)` (`ant_fec.c:943`) to `static bool dequeue_request(const irt_context_t * p_power_meas)` and pass `p_power_meas` from `ant_fec_tx_send()` (`ant_fec.c:1139`). In `case ANT_PAGE_BATTERY_STATUS:`, if `p_power_meas == NULL`, set `err_code = NRF_ERROR_NULL` (never dereference `NULL`); otherwise call `err_code = BatteryStatusSend(p_power_meas->battery_status)` (`ant_fec.c:513-518`). Both fall through to existing `err_code != NRF_SUCCESS` logging, `fec_req_queue_complete(&m_request_queue, err_code == NRF_SUCCESS)`, and `return true;` (`ant_fec.c:1010-1017`), preventing `ant_fec_tx_send(NULL)` from falling through to passive telemetry and dereferencing `NULL`.
  * **Pure-domain / integration split:** `test.exe` links `fec_req_queue.c` (`test_fec_req_queue.c`) and `ble_irt_admin_codec.c` (`test_ble_irt_admin.c`); `test_ant_fec.exe` links real `ant_fec.c` + `fec_req_queue.c` + `magnet.c` (`test_ant_fec.c`) as the host integration seam (see `firmware/emotion_test/makefile:42-92`).
  * **Stub control matching existing `s_coex_ret` pattern (`SPEC-3`):** Add `static uint32_t s_tx_ret = NRF_SUCCESS;` (returned by `sd_ant_broadcast_message_tx()`, reset in `setup_fixture()` AND explicitly restored to `NRF_SUCCESS` at the end of TX-error tests so existing tests are unaffected), reset `s_app_error_calls = 0u` in `setup_fixture()`, and add `static uint32_t s_common_tx_calls = 0u;` + `static const uint8_t *s_last_common_page = NULL;` in `ant_common_page_transmit()` (`test_ant_fec.c:121-125`) to assert `0x50`/`0x51` dispatch cleanly.
  * **Function-static `count` handling (`ant_fec.c:1131`, `SPEC-3`):** `ant_fec_tx_init()` does not reset `count`; keep production `ant_fec.c` clean by synchronizing test phase via observable outputs:
    * Off-passive sync: advance ticks after `drain_boot_diag(&ctx)` until `s_last_tx[0] == SPECIFIC_TRAINER_PAGE` (`25`, `count % 4 == 2`); the next tick is always `17` or `0xF1` (never `0x52`, `64`/`65`, or `128`/`129`).
    * Full 130-tick passive window (`AC-05`): clear `s_last_tx[0] = 0` before each tick, assert exactly `3` passive `0x52` hits, and verify the cyclic gaps between hit indices modulo `130` are a rotation of `{61, 61, 8}` (`0 -> 61 -> 122 -> 0`).
    * Collision sync (`EC-06`): after the 130-tick scan, let `idx_after_gap8 = hits[(k + 1) % 3]` where `gap[k] == 8` (`count == 0`); advance `idx_after_gap8 + 61` ticks to land cleanly on `count == 61` (since `count` wraps mod `130`, `idx_after_gap8` hits `0`, increments to `1`, then `+60` ticks reaches `61`). Enqueue `0x52` and confirm consecutive ticks emit on-demand `0x52` (`count` paused) followed by passive `0x52`.
  * **Audit line corrections folded in (`SPEC-1`, `SPEC-2`):** `ANT_ERROR_AS_WARN` assertions live at `test_ant_fec.c:1014-1018`; `dequeue_request()` is `ant_fec.c:943-1018`; `if (dequeue_request()) return;` is `ant_fec.c:1139-1140`; `case ANT_PAGE_REQUEST_DATA:` is `ant_fec.c:1236-1247` (`fec_req_queue_enqueue_page70()` at `1241`); `test_supported_pages_and_rejection()` asserts `q.count == 11` at `test_fec_req_queue.c:38,45`; `test_burst_overflow_no_crash()` is `145-179` (`supported[]` line `147`, `i % 11u` line `155`, `q.count == 11` line `158`); `sd_ant_broadcast_message_tx()` stub is `test_ant_fec.c:106-119`.
  * **Scope & version gate:** Keep `firmware/emotion/Makefile:93-95` at `2.5.0`, `battery.c:131` (`* 255`) untouched, and no edits to `ble_irt_admin_codec.c`, `pwa/`, `cli/`, `firmware/nrf51sdk_7.2/`, or pre-existing dirty/untracked files.
  * **E2E note:** No live ANT+ radio harness exists in Docker; host `test_ant_fec.exe` covers real `ant_fec.c` + `fec_req_queue.c` RX-to-TX dispatch. Optional on-bike `#5680` verification stays post-Slice per `backlog.md`.

## Verification Commands
* **Unit & Integration Tests (Docker CuTest):**
  `cd firmware && ./docker-build.sh test`
* **Build (clean release, debug, then restore clean release):**
  `cd firmware && ./docker-build.sh clean && ./docker-build.sh && ./docker-build.sh debug && ./docker-build.sh clean && ./docker-build.sh`
* **End-to-End / Binary, Map, Budget & Scope Checks:**
  ```bash
  BIN=firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.bin
  MAP=firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.Map
  test "$(stat -c%s "$BIN")" -lt 121856 && echo "DFU_BIN=$(stat -c%s "$BIN") B"
  ! grep -q '__aeabi_d' "$MAP" && echo "AEABI_D=0"
  python3 -c "import re, pathlib; t=pathlib.Path('$MAP').read_text(); h=int(re.search(r'(0x[0-9a-fA-F]+)\s+__HeapLimit\s*=', t).group(1),16); s=int(re.search(r'(0x[0-9a-fA-F]+)\s+__StackLimit\s*=', t).group(1),16); print(f'FREE_RAM={s-h} B')"
  grep -nE '^SW_REVISION_(MAJ|MIN|BLD) :=' firmware/emotion/Makefile
  git diff --name-only -- firmware/emotion/ firmware/emotion_test/ pwa/ cli/ firmware/nrf51sdk_7.2/
  ```
  *(Also verify `git diff firmware/emotion/libraries/battery.c` is empty.)*

## Requirements Traceability Matrix (RTM)
| Requirement ID | Verification (exact test files & test names or checks) |
| :--- | :--- |
| INV-01 | `test_fec_req_queue.c::test_struct_size_52_bytes`, `test_fec_req_queue.c::test_supported_pages_and_rejection`, `test_ble_irt_admin.c::test_admin_page46_allowlist` |
| INV-02 | `test_fec_req_queue.c::test_page70_command_type_and_tx_decode`, `test_fec_req_queue.c::test_supported_pages_and_rejection` (`0x52` PWA frame `[0x46,0xFF,0xFF,0xFF,0xFF,0x80,0x52,0x01]` -> `tx_remaining == 1u`) |
| INV-03 | `test_ant_fec.c::test_page_46_requests_page_52_live_and_parity`, `git diff firmware/emotion/libraries/battery.c` (empty; line `131` `* 255` untouched) |
| INV-04 | `test_ant_fec.c::test_page_46_requests_page_52_live_and_parity` (two requests with mutated `ctx.battery_status`) |
| INV-05 | `test_ant_fec.c::test_page_46_battery_status_passive_and_neighbors`, plus existing `test_ant_fec.c::test_page_46_uninitialized_sim_and_capabilities`, `test_page_32_wind_resistance_rx_and_tx`, `test_page_33_track_resistance_rx_and_tx`, `test_page_f2_negative_servo_offset_rx_and_tx`, `test_page_46_requests_page_f5`, `test_page_71_sequence_skips_0xff_on_wrap` |
| INV-06 | `test_ant_fec.c::test_page_52_tx_error_retry_eviction_and_null_ctx`, `test_fec_req_queue.c::test_burst_overflow_no_crash` |
| INV-07 | `git diff --name-only` (only 4 scoped files; `ble_irt_admin_codec.c`, `battery.c`, `pwa/`, `cli/`, `firmware/nrf51sdk_7.2/`, `Makefile` `2.5.0` untouched) |
| AC-01 | `test_ant_fec.c::test_page_46_requests_page_52_live_and_parity` (`[0x52,0xFF,0x11,0x03,0x02,0x01,0x80,0xA8]` immediately off-passive, no duplicate next tick) |
| AC-02 | `test_ant_fec.c::test_page_46_requests_page_52_live_and_parity` (status updated from `BAT_LOW` to `BAT_OK` reflected on 2nd `Req 0x52`) |
| AC-03 | `test_ant_fec.c::test_page_46_requests_page_52_live_and_parity` (byte-identical to `ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, out)`), `test_ble_irt_admin.c::test_admin_page46_allowlist` |
| AC-04 | `test_fec_req_queue.c::test_supported_pages_and_rejection` (`12` supported incl. `82u`, `0u,16u,25u,48u,49u,70u,83u,0xF0u,0xFFu` rejected) |
| AC-05 | `test_ant_fec.c::test_page_46_battery_status_passive_and_neighbors` (3 passive `0x52` hits in 130 ticks with cyclic gaps `{61,61,8}`, plus `0x37`,`0x50`,`0x51`,`0xF3`,`0xF4` dispatch) + existing `0x32`,`0x33`,`0x36`,`0x47`,`0xF2`,`0xF5` tests |
| AC-06 | `test_ant_fec.c::test_page_52_tx_error_retry_eviction_and_null_ctx` (transient `NRF_ANT_ERROR_TRANSFER_BUSY`: no `APP_ERROR_CHECK`, no fallthrough, retry succeeds on 3rd attempt; 3 consecutive failures evict) |
| AC-07 | Verification Commands: `./docker-build.sh test`, clean release + debug + restore release, `$BIN < 121856`, `AEABI_D=0`, `FREE_RAM` vs `760 B` baseline |
| EC-01 | `test_fec_req_queue.c::test_burst_overflow_no_crash` (seeded `count == 16` + `0x52u` -> `false`, `dropped` increments, no assert) |
| EC-02 | `test_fec_req_queue.c::test_page52_dedup_rotation_and_yield` (duplicate `0x52` keeps `count`, takes `MAX(tx_remaining)`, preserves `tx_errors`) |
| EC-03 | `test_fec_req_queue.c::test_supported_pages_and_rejection` (`0x80`/`0x00`/`0x81`->`1u`, `0x82`->`2u`, `0x03`/`0x83`/`0xFF`->`3u` per `SPEC-3`), `test_fec_req_queue.c::test_page52_dedup_rotation_and_yield` (tail rotation on `tx_remaining > 1u`) |
| EC-04 | `test_fec_req_queue.c::test_supported_pages_and_rejection` (`0x52u` with `NULL` payload and `cmd_type` `0x00u`/`0x02u`/`0xFFu` rejected without incrementing `dropped`), `test_fec_req_queue.c::test_page70_command_type_and_tx_decode` |
| EC-05 | `test_fec_req_queue.c::test_supported_pages_and_rejection` (`80u`/`81u` accepted; `83u`/`0x53u` and other unsupported pages rejected) |
| EC-06 | `test_fec_req_queue.c::test_page52_dedup_rotation_and_yield` (yield after `3` consecutive, reset `consecutive = 0u`), `test_ant_fec.c::test_page_46_battery_status_passive_and_neighbors` (on-demand `0x52` at `count == 61` pauses `count`, passive `0x52` follows next tick) |
| EC-07 | `test_ant_fec.c::test_page_52_tx_error_retry_eviction_and_null_ctx` (`ant_fec_tx_send(NULL)` 3× -> no crash, `s_tx_calls == 0`, evicted on 3rd attempt), `test_ant_fec.c::test_encode_page_and_apply_set_servo` (`ant_fec_encode_page(..., NULL, out) == false`) |
| EC-08 | `test_ant_fec.c::test_page_46_requests_page_52_live_and_parity` (zero-init state -> byte 7 `0x00`; `BAT_INVALID` with `coarse=0,res=0` -> `0x70`; `BAT_INVALID` with `coarse=8,res=1` -> `0xF8`, byte-identical to `ant_fec_encode_page()`) |
| EC-09 | `test_ant_fec.c::test_ant_channels_mask_and_settings` (`1014-1018`: `ANT_ERROR_AS_WARN` unchanged), `test_ant_fec.c::test_page_52_tx_error_retry_eviction_and_null_ctx` |
| EC-10 | `test_fec_req_queue.c::test_supported_pages_and_rejection` (`38,45`: `q.count == 12`) & `test_fec_req_queue.c::test_burst_overflow_no_crash` (`147,155,158`: 12 pages, burst `48u`, `q.count == 12`) |
| C-01 | `$MAP` `FREE_RAM` check (`== 760 B`, `+0 B` delta) & `$BIN < 121856 B` (baseline `50,560 B` post-`slice-01`) |
| C-02 | `! grep -q '__aeabi_d' "$MAP"` (`0` matches) |
| C-03 | Code review: no new ISR-shared state added in `fec_req_queue.c` or `ant_fec.c`; `-Os -flto` clean build passes |
| C-04 | Code review + `test_ant_fec.c::test_page_52_tx_error_retry_eviction_and_null_ctx` (no `APP_ERROR_CHECK()` in `BatteryStatusSend()` or `dequeue_request()`; `ant_fec_rx_handle()` logs/drops) |
| C-05 | Code review: inline dispatch on existing 4 Hz `ant_fec_tx_send()` tick; zero blocking loops, `nrf_delay_ms()`, or timers |
| C-06 | `grep` `firmware/emotion/Makefile:93-95` remains `SW_REVISION_MAJ=2`, `MIN=5`, `BLD=0` |
| C-07 | All builds/tests run via `firmware/docker-build.sh` (clean release restored after debug); `git diff --name-only` confirms protected paths untouched |

## TDD Tasks (Red -> Green -> Refactor)
- [x] **Task 1 (RED — Failing Host Unit & Integration Tests):**
  * *Unit (`firmware/emotion_test/libraries/test_fec_req_queue.c`):*
    * Update `test_supported_pages_and_rejection()` (`25-63`): add `82u` to `supported[]` (`12` entries, keeping `80u`/`81u`), replace `82u` with `83u` in `unsupported[]`, update `q.count` assertions on lines `38` and `45` from `11` to `12`, add Page `0x46` checks for `0x52u` (`0x80` PWA frame -> `1u`, `0x00`/`0x81` -> `1u`, `0x82` -> `2u`, `0x03`/`0x83`/`0xFF` -> `3u`, `NULL` payload and `cmd_type` `0x00u`/`0x02u`/`0xFFu` rejected with `dropped == 0`).
    * Update `test_burst_overflow_no_crash()` (`145-179`): add `82u` to `supported[]` (line `147`), run burst `48u` with `supported[i % 12u]` (line `155`), assert `q.count == 12` (line `158`), and append a `0x52u` enqueue attempt on the seeded 16-entry full queue (returns `false`, `q.count == 16`, `q.dropped == 3`).
    * Add `test_page52_dedup_rotation_and_yield()` and register it in `cu_getsuite_fec_req_queue()`: duplicate `0x52` coalesces via `MAX` preserving `tx_errors`; `tx_remaining = 2u` rotates `0x52` to tail after 1st success with `tx_errors = 0u`; 3 consecutive completions force a 1-tick yield (`consecutive = 0u`) before resuming `0x52`.
  * *Integration (`firmware/emotion_test/ant_fec/test_ant_fec.c`):*
    * Include `"battery.h"` (for `BAT_INVALID`, `BAT_LOW`, `BAT_OK`). Add `s_tx_ret = NRF_SUCCESS`, `s_common_tx_calls = 0u`, `s_last_common_page = NULL`; reset all plus `s_app_error_calls = 0u` in `setup_fixture()`. Return `s_tx_ret` from `sd_ant_broadcast_message_tx()` (`106-119`); record call count and pointer in `ant_common_page_transmit()` (`121-125`). Add helper `sync_off_passive_slot(irt_context_t *p_ctx)` (loops after `drain_boot_diag()` until `s_last_tx[0] == SPECIFIC_TRAINER_PAGE`).
    * Add & register `test_page_46_requests_page_52_live_and_parity()`: off-passive, send PWA `Req 0x52` (`[0x46,0xFF,0xFF,0xFF,0xFF,0x80,0x52,0x01]`), verify immediate `[0x52,0xFF,0x11,0x03,0x02,0x01,0x80,0xA8]` matching `ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, &ctx, out)` and next tick != `0x52`; mutate `ctx.battery_status` from `BAT_LOW` to `BAT_OK` and confirm 2nd `Req 0x52` emits updated bytes; verify zero-init (`byte7 == 0x00`), `BAT_INVALID` with `coarse=0,res=0` (`byte7 == 0x70`), and `BAT_INVALID` with `coarse=8,res=1` (`byte7 == 0xF8`), each byte-identical to `ant_fec_encode_page()`.
    * Add & register `test_page_46_battery_status_passive_and_neighbors()`: drain boot diag, run `130` ticks clearing `s_last_tx[0] = 0` each tick, assert `3` passive `0x52` hits with cyclic gaps matching `{61, 61, 8}`; advance `hits[(k + 1) % 3] + 61` ticks (where `gap[k] == 8`) to land on `count == 61`, enqueue `0x52`, verify tick emits on-demand `0x52` (`count` paused) and next tick emits passive `0x52`; verify `0x37`, `0x50` (`s_last_common_page == ant_manufacturer_page`), `0x51` (`s_last_common_page == ant_product_page`), `0xF3`, and `0xF4` dispatch via `Req 0x46` (existing tests already cover `0x32`,`0x33`,`0x36`,`0x47`,`0xF2`,`0xF5`).
    * Add & register `test_page_52_tx_error_retry_eviction_and_null_ctx()`: (a) `s_tx_ret = NRF_ANT_ERROR_TRANSFER_BUSY` with queued `0x52` (`tx_remaining = 1u`): 2 failed ticks keep retrying `0x52` with no passive fallthrough and `s_app_error_calls == 0`; restore `s_tx_ret = NRF_SUCCESS` on 3rd tick -> `0x52` succeeds and pops; verify 4th & 5th ticks != `0x52` (past yield tick); (b) 3 consecutive `NRF_ANT_ERROR_TRANSFER_BUSY` failures evict `0x52` (`s_app_error_calls == 0`); restore `s_tx_ret = NRF_SUCCESS`, verify 4th & 5th ticks != `0x52`; (c) enqueue `0x52`, set `s_tx_calls = 0`, call `ant_fec_tx_send(NULL)` 3× (assert no crash, `s_tx_calls == 0`, `s_app_error_calls == 0`), then call `ant_fec_tx_send(&ctx)` twice (never a 4th `NULL` call, since tick 4 yields!) to confirm eviction and normal non-`0x52` telemetry. Always restore `s_tx_ret = NRF_SUCCESS` before return.
  * *Red Gate:* Run `cd firmware && ./docker-build.sh test` and confirm new tests fail (unsupported `82u` in `fec_req_queue.c`, unhandled `0x52u` in `ant_fec.c`).
- [x] **Task 2 (GREEN — Minimal 2-File Firmware Implementation):**
  * `firmware/emotion/libraries/fec_req_queue.c`: add `case 82u:` inside `fec_req_page_is_supported()` (`24-42`).
  * `firmware/emotion/services/ant_fec.c`:
    * Change `static bool dequeue_request(void)` (`943`) to `static bool dequeue_request(const irt_context_t * p_power_meas)` and update call site in `ant_fec_tx_send()` (`1139`) to `if (dequeue_request(p_power_meas))`.
    * Add `case ANT_PAGE_BATTERY_STATUS:` in `dequeue_request()`: set `err_code = (p_power_meas == NULL) ? NRF_ERROR_NULL : BatteryStatusSend(p_power_meas->battery_status); break;`.
  * Verify `cd firmware && ./docker-build.sh test` passes 100%.
- [x] **Task 3 (REFACTOR & VERIFY):**
  * Run all `Verification Commands` (CuTest, clean release build, debug build, restore clean release build, `$BIN` `< 121856 B`, `AEABI_D=0`, `FREE_RAM` `== 760 B`, `Makefile` still `2.5.0`, `git diff --name-only` limited to the 4 scoped files, `battery.c` unchanged).
  * Confirm `test_ant_fec.c` leaves `s_tx_ret = NRF_SUCCESS` and no leftover temporary files or version bumps.

## Blockers
*None.*
