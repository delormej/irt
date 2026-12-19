# Technical Plan: `robust_fec_queue` — Crash-Proof ANT+ FE-C Request Queue & Scheduler Coalescing

## Context & Seams
* **References:** [spec.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active_milestones/robust_fec_queue/spec.md), [AGENTS.md](file:///home/delormej/dev/inside-ride/irt/firmware/AGENTS.md)
* **Created Files:**
  * `emotion/libraries/fec_req_queue.h` — Pure-C deduplicating ring-buffer queue API (zero SoftDevice dependencies).
  * `emotion/libraries/fec_req_queue.c` — Queue implementation (auto-discovered by `emotion/Makefile` via `wildcard ./**/*.c`).
  * `emotion_test/libraries/test_fec_req_queue.c` — CuTest host unit-test suite (auto-discovered by `emotion_test/makefile` via `./libraries/*.c`).
* **Modified Files:**
  * `emotion_test/makefile` — Add `../emotion/libraries/fec_req_queue.c` to `SOURCES`.
  * `emotion_test/test.c` — Register `cu_getsuite_fec_req_queue()` in `RunAllTests()`.
  * `emotion/main.c` — Coalesced SoftDevice scheduler callback (`coalesced_sd_evt_schedule` / `coalesced_sd_evt_get`), direct `softdevice_handler_init()` in `s310_init()`, release `SCHED_QUEUE_SIZE` `8 -> 16`.
  * `emotion/ble_ant.h`, `emotion/ble_ant.c` — Change `ant_common_page_transmit()` return type from `void` to `uint32_t` returning `sd_ant_broadcast_message_tx(...)` directly with no `APP_ERROR_CHECK()`.
  * `emotion/services/ant_fec.c` — Replace 4-byte `app_fifo_t` with `fec_req_queue_t`; wire init, RX Page 70 decode, power-adjust enqueue, and TX dequeue/complete across all 9 supported pages.
* **Key Decisions & Constraints:**
  * Do **not** modify any file under `nrf51sdk_7.2/` (INV-1) and do **not** bump `SW_REVISION_BLD` in `emotion/Makefile`.
  * Keep `fec_req_queue` strictly pure C (`<stdbool.h>`, `<stdint.h>`) so it links cleanly into both ARM firmware and native `gcc` CuTest harness.

## Exact C API (`emotion/libraries/fec_req_queue.h`)
```c
#ifndef FEC_REQ_QUEUE_H__
#define FEC_REQ_QUEUE_H__

#include <stdbool.h>
#include <stdint.h>

#define FEC_REQ_QUEUE_SIZE      16u                         /* Power-of-2 ring size */
#define FEC_REQ_QUEUE_MASK      (FEC_REQ_QUEUE_SIZE - 1u)   /* & 15 index mask */
#define FEC_REQ_MAX_TX_COUNT    3u                          /* Clamped Page 70 tx_count */
#define FEC_REQ_MAX_CONSECUTIVE 3u                          /* Yield after 3 responses */
#define FEC_REQ_MAX_TX_ERRORS   3u                          /* Evict after 3 TX errors */
#define FEC_REQ_CMD_DATA_PAGE   0x01u                       /* Page 70 command_type */

typedef struct {
    uint8_t page_number;
    uint8_t tx_remaining;
    uint8_t tx_errors;
} fec_req_entry_t; /* 3 B */

typedef struct {
    fec_req_entry_t entries[FEC_REQ_QUEUE_SIZE]; /* 48 B */
    uint8_t head;        /* Index of oldest entry (0..15) */
    uint8_t count;       /* Active entries (0..16) */
    uint8_t consecutive; /* Consecutive request responses sent (0..3) */
    uint8_t dropped;     /* Overflow counter (no assert on full) */
} fec_req_queue_t; /* 52 B total */

void fec_req_queue_init(fec_req_queue_t *q);
bool fec_req_page_is_supported(uint8_t page_number);
bool fec_req_queue_enqueue(fec_req_queue_t *q, uint8_t page_number, uint8_t tx_count);
bool fec_req_queue_enqueue_page70(fec_req_queue_t *q, const uint8_t payload[8]);
bool fec_req_queue_peek(fec_req_queue_t *q, uint8_t *out_page);
void fec_req_queue_complete(fec_req_queue_t *q, bool tx_ok);

#endif /* FEC_REQ_QUEUE_H__ */
```
**Contract details:**
* `fec_req_page_is_supported`: returns `true` iff `page_number` is in `{80, 81, 54, 55, 50, 51, 71, 0xF2, 0xF3}`.
* `fec_req_queue_enqueue`: rejects unsupported page (`false`); maps `tx_count == 0 -> 1`, clamps `> 3 -> 3`; if `page_number` is already queued, sets `tx_remaining = MAX(existing, tx_count)` without resetting `tx_errors` or consuming a slot (`true`); if `count == 16`, increments `q->dropped` and returns `false`; otherwise appends `{page_number, tx_count, 0}` at `(head + count) & 15` (`true`).
* `fec_req_queue_enqueue_page70`: if `payload == NULL` or `payload[7] != 0x01`, returns `false`; decodes `raw = payload[5] & 0x7Fu`, maps `0 -> 1`, clamps to `1..3`, and delegates to `fec_req_queue_enqueue(q, payload[6], tx_count)`.
* `fec_req_queue_peek`: if `count == 0` or `consecutive >= 3`, resets `consecutive = 0` and returns `false` (empty or 1-tick telemetry yield); else sets `*out_page = entries[head].page_number` and returns `true`.
* `fec_req_queue_complete`: no-op if `count == 0`; increments `consecutive++`. If `tx_ok`: if `tx_remaining > 1`, decrements `tx_remaining`, resets `tx_errors = 0`, and rotates entry to tail `(head + count - 1) & 15` (when `count > 1`, advancing `head = (head + 1) & 15`); else pops entry (`head = (head + 1) & 15`, `count--`). If `!tx_ok`: keeps entry at `head`, increments `tx_errors++`, and pops entry once `tx_errors >= 3`.

## Verification Commands
* **Host Unit Tests (CuTest):** `./docker-build.sh test`
* **Release Firmware Build + DFU `.zip`:** `./docker-build.sh`
* **Debug Firmware Build:** `./docker-build.sh debug`
* **RAM Headroom & SDK Guard Checks:**
  * `git status --short nrf51sdk_7.2/` (must be empty)
  * Inspect `__StackLimit` and `__HeapLimit` in `emotion/_build/*.Map` (confirm `__StackLimit - __HeapLimit` delta ~+161 B, well within 1,144 B headroom)

## Requirements Traceability Matrix (RTM)
| Requirement ID | Affected Files | Verification (Tests & Checks) |
| :--- | :--- | :--- |
| INV-1 | `nrf51sdk_7.2/` (untouched) | `git status --short nrf51sdk_7.2/` is empty |
| INV-2 | `emotion/libraries/fec_req_queue.c`, `emotion/services/ant_fec.c`, `emotion/ble_ant.c` | `test_fec_req_queue.c::test_burst_overflow_no_crash`, `test_tx_error_retry_and_eviction`; code inspection confirming zero `APP_ERROR_CHECK()` on queue full or ANT TX errors |
| INV-3 | `emotion/main.c`, `emotion/services/ant_fec.c`, `emotion/libraries/fec_req_queue.h/.c` | `emotion/_build/*.Map` check: `sizeof(fec_req_queue_t) == 52` (`test_struct_size_52_bytes`), total RAM delta ~+161 B within 1,144 B free headroom |
| INV-4 | `emotion/main.c` | Inspection of `m_sd_evt_scheduled` (`static volatile bool`) cleared + `__asm__ volatile("" ::: "memory")` before `intern_softdevice_events_execute()`, release `-Os -flto` build |
| AC-1 | `emotion/main.c` | Direct `softdevice_handler_init()` with 4-byte-aligned `ble_evt_buffer`, `coalesced_sd_evt_schedule` / `coalesced_sd_evt_get`, release `SCHED_QUEUE_SIZE == 16`; `./docker-build.sh` & `./docker-build.sh debug` |
| AC-2 | `emotion/libraries/fec_req_queue.h/.c` | `test_fec_req_queue.c::test_struct_size_52_bytes`, `test_supported_pages_and_rejection`, `test_page70_command_type_and_tx_decode`, `test_dedup_max_preserves_tx_errors`, `test_burst_overflow_no_crash` |
| AC-3 | `emotion/libraries/fec_req_queue.c`, `emotion/services/ant_fec.c` | `test_fec_req_queue.c::test_multi_tx_tail_rotation`, `test_tx_error_retry_and_eviction`, `test_fairness_yield_after_three_responses`, `test_empty_queue_resets_consecutive`; `ant_fec.c` 9-case `err_code` wiring |
| AC-4 | `emotion/ble_ant.h`, `emotion/ble_ant.c` | `uint32_t ant_common_page_transmit(...)` returning `sd_ant_broadcast_message_tx(...)` directly; `./docker-build.sh` & `./docker-build.sh debug` |
| AC-5 | `emotion_test/makefile`, `emotion_test/test.c`, `emotion_test/libraries/test_fec_req_queue.c` | `./docker-build.sh test` passes all existing + new CuTest cases |
| AC-6 | `emotion/` | `./docker-build.sh` and `./docker-build.sh debug` succeed with zero errors and verified `.Map` RAM headroom |
| EC-1 | `emotion/main.c` | `coalesced_sd_evt_get()` clears `m_sd_evt_scheduled = false` + compiler barrier *before* `intern_softdevice_events_execute()` so mid-drain `SWI2` IRQ schedules 1 follow-up slot |
| EC-2 | `emotion/libraries/fec_req_queue.c`, `emotion/services/ant_fec.c` | `test_fec_req_queue.c::test_calibration_coalesce_and_drain` (burst enqueue without dequeue, then drain) |
| EC-3 | `emotion/services/ant_ctrl.c`, `emotion/ble_ant.h` | `./docker-build.sh` and `./docker-build.sh debug` compile `ant_ctrl.c` cleanly ignoring `uint32_t` return |

## Execution Groups & Tasks

### Group 1: Pure-C `fec_req_queue` Module & CuTest Unit Tests
- [x] **Task 1.1 (RED — Failing CuTest Suite):**
  * Create `emotion_test/libraries/test_fec_req_queue.c` implementing `cu_getsuite_fec_req_queue()` with tests:
    1. `test_struct_size_52_bytes` (`sizeof(fec_req_queue_t) == 52`)
    2. `test_supported_pages_and_rejection` (all 9 valid pages accepted; invalid pages rejected)
    3. `test_page70_command_type_and_tx_decode` (`payload[7] != 0x01` rejected; `payload[5]` values `0x80 -> 1`, `0x00 -> 1`, `0x81 -> 1`, `0x82 -> 2`, `0xFF -> 3`)
    4. `test_dedup_max_preserves_tx_errors` (duplicate enqueue computes `MAX(existing, new_count)`, does not consume slot, preserves `tx_errors > 0`)
    5. `test_burst_overflow_no_crash` (>16 Page 70 burst coalesces cleanly without crash; also seed `q.count = FEC_REQ_QUEUE_SIZE` with non-matching entries to verify defensive overflow returns `false` and increments `dropped`)
    6. `test_multi_tx_tail_rotation` (multi-TX entry decrements `tx_remaining` and rotates to tail on `tx_ok = true`, pops when `tx_remaining == 1`)
    7. `test_tx_error_retry_and_eviction` (`tx_ok = false` retains entry at head and increments `tx_errors`, evicts on 3rd error)
    8. `test_fairness_yield_after_three_responses` (3 consecutive responses -> 4th `peek` returns `false` and resets `consecutive = 0` -> 5th `peek` resumes)
    9. `test_empty_queue_resets_consecutive` (1–2 responses then empty queue resets `consecutive = 0`)
    10. `test_calibration_coalesce_and_drain` (repeated requests while TX paused coalesce cleanly and drain in order once TX resumes)
  * Update `emotion_test/makefile` (`SOURCES += ../emotion/libraries/fec_req_queue.c`) and `emotion_test/test.c` (declare and add `cu_getsuite_fec_req_queue()`).
- [x] **Task 1.2 (GREEN — Implement `fec_req_queue.h/.c`):**
  * Create `emotion/libraries/fec_req_queue.h` and `emotion/libraries/fec_req_queue.c` matching the exact C API and contract above.
  * Run `./docker-build.sh test` and confirm 100% pass across all existing and new CuTest suites.

### Group 2: Firmware Integration & Release/Debug Verification
- [x] **Task 2.1 (Non-Fatal Common Page TX — `emotion/ble_ant.h`, `emotion/ble_ant.c`):**
  * Change `ant_common_page_transmit()` signature to `uint32_t ant_common_page_transmit(uint8_t ant_channel, uint8_t* common_page)` and return `sd_ant_broadcast_message_tx(ant_channel, TX_BUFFER_SIZE, common_page)` directly without `APP_ERROR_CHECK()`.
- [x] **Task 2.2 (FE-C Queue Integration — `emotion/services/ant_fec.c`):**
  * Replace `#include "app_fifo.h"`, `FIFO_BUFFER_SIZE`, `request_queue`, `m_fifo_buffer`, and `queue_request()` with `#include "fec_req_queue.h"` and `static fec_req_queue_t m_request_queue;`.
  * Update `ant_fec_tx_init()` to call `fec_req_queue_init(&m_request_queue)`.
  * Update `ant_fec_rx_handle()` (`ANT_PAGE_REQUEST_DATA`) to call `fec_req_queue_enqueue_page70(&m_request_queue, p_mesg->ANT_MESSAGE_aucPayload)`.
  * Update `ant_fec_power_adjust_send()` to call `fec_req_queue_enqueue(&m_request_queue, ANT_IRT_PAGE_POWER_ADJUST, 1)`.
  * Update `dequeue_request()` to `fec_req_queue_peek()`, capture `err_code` across all 9 page cases, and call `fec_req_queue_complete(&m_request_queue, err_code == NRF_SUCCESS)`.
- [x] **Task 2.3 (SoftDevice Scheduler Coalescing — `emotion/main.c`):**
  * Raise release `SCHED_QUEUE_SIZE` from `8` to `16`.
  * Add `static volatile bool m_sd_evt_scheduled = false;`, `coalesced_sd_evt_get()` (clears flag + `__asm__ volatile("" ::: "memory")` before `intern_softdevice_events_execute()`), and `coalesced_sd_evt_schedule()` (returns `NRF_SUCCESS` if already scheduled; only sets `m_sd_evt_scheduled = true` if `app_sched_event_put()` returns `NRF_SUCCESS`).
  * In `s310_init()`, replace `SOFTDEVICE_HANDLER_INIT(...)` with a 4-byte-aligned `static uint32_t ble_evt_buffer[CEIL_DIV(BLE_STACK_EVT_MSG_BUF_SIZE, sizeof(uint32_t))]` and direct `softdevice_handler_init(..., coalesced_sd_evt_schedule)` + `APP_ERROR_CHECK(err_code)`.
- [x] **Task 2.4 (Full Build, Test & RAM Verification):**
  * Run `./docker-build.sh test`, `./docker-build.sh`, and `./docker-build.sh debug`.
  * Verify zero compiler/linker errors or new warnings (including `ant_ctrl.c`), zero changes under `nrf51sdk_7.2/`, `SW_REVISION_BLD` unchanged, and `__StackLimit - __HeapLimit` in `emotion/_build/*.Map` within budget.

## Blockers
*None.*
