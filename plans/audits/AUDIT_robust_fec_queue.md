# Code Audit: `robust_fec_queue`

- **Mode:** `audit_code`
- **Overall:** `PASS`
- **Target Repo:** `/home/delormej/dev/inside-ride/irt/firmware`
- **Spec:** `plans/active_milestones/robust_fec_queue/spec.md`
- **Plan:** `plans/active_milestones/robust_fec_queue/plan.md`

---

## Live Verification Command Outputs

1. **Host Unit Tests (`./docker-build.sh test`):**
   - Exit code: `0`
   - Output: `OK (19 tests)` (all existing suites + 10 new `cu_getsuite_fec_req_queue` tests)
2. **Release Firmware Build (`./docker-build.sh clean && ./docker-build.sh`):**
   - Exit code: `0`
   - Output: `SUCCESS! Created archive at _build/IRT_V2_REV_A1_C_1_15_4.zip.`
   - Size (`arm-none-eabi-size`): `text=50112, data=332, bss=3168, dec=53612 (0xd16c)`
   - RAM Map (`emotion/_build/IRT_V2_REV_A1_C_1_15_4.Map`):
     - `__HeapBase  = 0x200031a8`, `__HeapLimit = 0x200033a8`
     - `__StackLimit = 0x20003780`, `__StackTop = 0x20003f80`
     - Free RAM headroom (`__StackLimit - __HeapLimit`): **`0x3d8` = 984 B** (delta vs. 1,144 B baseline = **+160 B**, matching target ~+161 B).
   - Zero new warnings/errors in `main.c`, `ble_ant.c/.h`, `ant_fec.c`, `fec_req_queue.c/.h`, or `ant_ctrl.c`.
3. **Debug Firmware Build (`./docker-build.sh clean && ./docker-build.sh debug`):**
   - Exit code: `0`
   - Size (`arm-none-eabi-size`): `text=71248, data=696, bss=3424, dec=75368 (0x12668)`
   - RAM Map (`emotion/_build/IRT_V2_REV_A1_C_1_15_4.Map`):
     - `__HeapBase  = 0x20003418`, `__HeapLimit = 0x20003618`
     - `__StackLimit = 0x20003780`, `__StackTop = 0x20003f80`
     - Free RAM headroom (`__StackLimit - __HeapLimit`): **`0x168` = 360 B** (linker `ASSERT (__StackLimit >= __HeapLimit)` passes).
   - Zero new warnings/errors in touched files or `ant_ctrl.c`.
4. **SDK & Version Guard Checks:**
   - `git status --short nrf51sdk_7.2/`: empty (0 files modified).
   - `git diff emotion/Makefile`: empty (`SW_REVISION_BLD` remains `4`, version `1.15.4` unchanged).

---

## Row-by-Row RTM Evidence

| ID | Status | Code Evidence (`path:lines`) | Test / Check Evidence (`path::name` or command) |
| :--- | :--- | :--- | :--- |
| **INV-1** | PASS | `nrf51sdk_7.2/` completely untouched | `git status --short nrf51sdk_7.2/` returned empty |
| **INV-2** | PASS | `emotion/libraries/fec_req_queue.c:60-63` (overflow increments `dropped`, no assert); `emotion/ble_ant.c:596-601` (no `APP_ERROR_CHECK`); `emotion/services/ant_fec.c:786-853, 895-898, 1031-1042` (zero `APP_ERROR_CHECK` on queue full or ANT TX errors) | `emotion_test/libraries/test_fec_req_queue.c::test_burst_overflow_no_crash`, `test_tx_error_retry_and_eviction`; `grep APP_ERROR_CHECK` confirmed only init/channel-open calls remain in `ant_fec.c` |
| **INV-3** | PASS | `emotion/libraries/fec_req_queue.h:14-26` (3 B entry, 52 B queue); `emotion/main.c:80` (`SCHED_QUEUE_SIZE 16`) | `test_fec_req_queue.c::test_struct_size_52_bytes`; release `.Map` shows 984 B free (+160 B delta within 1,144 B headroom); debug `.Map` shows 360 B free |
| **INV-4** | PASS | `emotion/main.c:1729-1738` (`static volatile bool m_sd_evt_scheduled = false;`, cleared + `__asm__ volatile("" ::: "memory")` before `intern_softdevice_events_execute()`) | Inspected single-core Cortex-M0 preemption safety under `-Os -flto`; release & debug builds succeed cleanly |
| **AC-1** | PASS | `emotion/main.c:80` (`SCHED_QUEUE_SIZE 16`), `emotion/main.c:1729-1768` (`coalesced_sd_evt_get`, `coalesced_sd_evt_schedule` leaves `m_sd_evt_scheduled = false` and returns `err_code` on `app_sched_event_put` failure; `s310_init` uses 4-byte-aligned `static uint32_t ble_evt_buffer[CEIL_DIV(BLE_STACK_EVT_MSG_BUF_SIZE, sizeof(uint32_t))]` and direct `softdevice_handler_init(...)` + `APP_ERROR_CHECK(err_code)`) | Matches `SOFTDEVICE_HANDLER_INIT` macro in `nrf51sdk_7.2/softdevice/common/softdevice_handler/softdevice_handler.h:70-81`; `./docker-build.sh` & `./docker-build.sh debug` pass |
| **AC-2** | PASS | `emotion/libraries/fec_req_queue.h:7-33`, `emotion/libraries/fec_req_queue.c:5-82` (16-entry power-of-2 ring with `& 15`, 52 B struct, zero SoftDevice deps, 9 supported pages `{80,81,54,55,50,51,71,0xF2,0xF3}`, Page 70 `payload[7] == 0x01`, `raw = payload[5] & 0x7Fu`, `0 -> 1`, clamp `1..3`, dedup `MAX()` preserving `tx_errors`, overflow increments `dropped`) | `test_fec_req_queue.c::test_struct_size_52_bytes`, `test_supported_pages_and_rejection`, `test_page70_command_type_and_tx_decode`, `test_dedup_max_preserves_tx_errors`, `test_burst_overflow_no_crash` |
| **AC-3** | PASS | `emotion/libraries/fec_req_queue.c:84-132` (`peek` yields & resets `consecutive = 0` on empty or `>= 3`; `complete` decrements `tx_remaining`, resets `tx_errors = 0`, rotates to tail when `> 1`, pops on `== 1`; on `!tx_ok` retains at head, increments `tx_errors`, evicts at `>= 3`); `emotion/services/ant_fec.c:786-853, 865, 897, 1036` (all 9 cases capture `err_code` and call `fec_req_queue_complete`) | `test_fec_req_queue.c::test_multi_tx_tail_rotation`, `test_tx_error_retry_and_eviction`, `test_fairness_yield_after_three_responses`, `test_empty_queue_resets_consecutive`; verified ring wraparound arithmetic for `count == 1`, `count > 1`, and `count == 16` |
| **AC-4** | PASS | `emotion/ble_ant.h:143`, `emotion/ble_ant.c:596-601` (`uint32_t ant_common_page_transmit(...)` returns `sd_ant_broadcast_message_tx(...)` directly with no `APP_ERROR_CHECK()`) | `./docker-build.sh` & `./docker-build.sh debug` pass with zero warnings |
| **AC-5** | PASS | `emotion_test/makefile:29`, `emotion_test/test.c:8,21`, `emotion_test/libraries/test_fec_req_queue.c:1-369` | `./docker-build.sh test` passes `OK (19 tests)` covering all required scenarios |
| **AC-6** | PASS | `emotion/` | Clean `./docker-build.sh` (984 B free RAM) and `./docker-build.sh debug` (360 B free RAM) both succeed with exit code `0` |
| **EC-1** | PASS | `emotion/main.c:1735-1737` (clears `m_sd_evt_scheduled = false` + compiler barrier *before* `intern_softdevice_events_execute()`, allowing mid-drain `SWI2` IRQ to schedule 1 follow-up slot without lost wakeup) | Concurrency trace verified against single-core Cortex-M0 `SWI2_IRQHandler` preemption |
| **EC-2** | PASS | `emotion/libraries/fec_req_queue.c:42-82`, `emotion/services/ant_fec.c:1036` (RX enqueues coalesce in `m_request_queue` while calibration skips `ant_fec_tx_send()`, then drain once TX resumes) | `test_fec_req_queue.c::test_calibration_coalesce_and_drain` |
| **EC-3** | PASS | `emotion/services/ant_ctrl.c:154,158,284,288`, `emotion/ble_ant.h:143` | Clean release and debug builds compile `ant_ctrl.c` with zero warnings or errors |

---

## Anti-Shortcut Scan

- **TODO/FIXME/HACK:** Zero occurrences in all new/modified code (`emotion/libraries/fec_req_queue.h/.c`, `emotion_test/libraries/test_fec_req_queue.c`, and all diff hunks).
- **Test Integrity:** All 10 new CuTest cases exercise the real `emotion/libraries/fec_req_queue.c` implementation with zero mocks, zero skipped tests, and explicit state assertions.
- **Working Tree Hygiene (`git status --porcelain`):** Only milestone-scoped files modified/created (plus pre-existing untracked repo docs `AGENTS.md`, `README.md`, `plans/`). Zero leftover scratch files, zero SDK edits, zero version bumps.

---

## Findings

*None.*

## Conclusion

All invariants (`INV-1..4`), acceptance criteria (`AC-1..6`), and edge cases (`EC-1..3`) are satisfied and live-verified.

**VERDICT: PASS**
