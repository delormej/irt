# Milestone Spec: `robust_fec_queue` — Crash-Proof ANT+ FE-C Request Queue & Scheduler Coalescing

**Source:** Approved consensus design doc ([robust_queue_design.md](file:///home/delormej/.gemini/antigravity-cli/brain/af1e27ad-0160-4802-a2e5-ec14915999b2/robust_queue_design.md))  
**Target Release:** Pre-1.15.5 verification (do **not** bump `SW_REVISION_BLD` yet; version bump happens only after full verification & user sign-off).

## Invariants (INV)
- **INV-1 (No SDK Edits):** Zero files under `nrf51sdk_7.2/` are modified.
- **INV-2 (No Crash on Bursts/TX Errors):** Neither rapid Page 70 (`0x46`) bursts nor transient ANT TX errors trigger `APP_ERROR_CHECK()` / `app_error_handler()`.
- **INV-3 (RAM Budget):** Total RAM delta stays well within the 1,144 B free headroom (`__StackLimit - __HeapLimit` in `emotion/_build/*.Map`, target ~+161 B).
- **INV-4 (LTO Concurrency Safety):** `m_sd_evt_scheduled` is `static volatile bool`, cleared with `__asm__ volatile("" ::: "memory")` **before** calling `intern_softdevice_events_execute()`.

## Acceptance Criteria (AC)
- **AC-1 (SoftDevice Coalescing — `emotion/main.c`):**
  - Replace `SOFTDEVICE_HANDLER_INIT(...)` in `s310_init()` with a direct `softdevice_handler_init()` call using a 4-byte-aligned `static uint32_t ble_evt_buffer[CEIL_DIV(BLE_STACK_EVT_MSG_BUF_SIZE, sizeof(uint32_t))]` and a custom `coalesced_sd_evt_schedule` callback (followed by `APP_ERROR_CHECK(err_code)`).
  - Cap SoftDevice `app_scheduler` occupancy to 1 slot (`m_sd_evt_scheduled`); if `app_sched_event_put()` fails (e.g., `NRF_ERROR_NO_MEM`), leave `m_sd_evt_scheduled = false` and return `err_code` unchanged.
  - Raise release `SCHED_QUEUE_SIZE` from `8` to `16`.
- **AC-2 (Standalone Pure-C Deduplicating Queue — `emotion/libraries/fec_req_queue.h/.c`):**
  - Fixed-size 16-entry ring buffer (`FEC_REQ_QUEUE_SIZE = 16`, power-of-2 `& 15` masking) with `fec_req_entry_t { uint8_t page_number; uint8_t tx_remaining; uint8_t tx_errors; }` and metadata (`head`, `count`, `consecutive`, `dropped`) = 52 B total, zero SoftDevice dependencies so it links directly into `emotion_test/`.
  - Validate page against the 9 supported FE-C pages (`80, 81, 54, 55, 50, 51, 71, 0xF2, 0xF3`) before enqueuing.
  - Decode Page 70 `payload[7] == 0x01` (ignore `!= 0x01`); decode `raw = payload[5] & 0x7F`, map `0 -> 1`, clamp to `1..3` (`FEC_REQ_MAX_TX_COUNT = 3`).
  - Deduplicate on enqueue: if `page_number` is already queued, set `tx_remaining = MAX(existing, new_count)` without resetting `tx_errors` or consuming a new slot.
  - Safe overflow: if `count == 16`, increment `dropped` and return without asserting.
- **AC-3 (Dequeue Fairness, Rotation & TX Error Eviction — `emotion/libraries/fec_req_queue.c` & `emotion/services/ant_fec.c`):**
  - After `FEC_REQ_MAX_CONSECUTIVE` (3) consecutive request responses, yield one 250 ms tick to normal FE-C telemetry and reset `consecutive = 0`. Also reset `consecutive = 0` whenever normal telemetry runs on an empty queue.
  - On successful TX (`err_code == NRF_SUCCESS`): if `tx_remaining > 1`, decrement `tx_remaining` and **rotate entry to tail**; if `tx_remaining == 1`, pop entry.
  - On TX error (`err_code != NRF_SUCCESS`, e.g., `NRF_ANT_ERROR_TRANSFER_BUSY` / `NRF_ANT_ERROR_TRANSFER_IN_PROGRESS`): keep entry at `head` and increment `tx_errors`; evict (pop) once `tx_errors == 3`.
  - Wire `ant_fec.c` (`ant_fec_tx_init`, `ant_fec_rx_handle`, `ant_fec_tx_send`, `ant_fec_power_adjust_send` with count `1`) to use `fec_req_queue` and capture `err_code` across all 9 `dequeue_request()` cases.
- **AC-4 (Non-Fatal Common Page TX — `emotion/ble_ant.h` & `emotion/ble_ant.c`):**
  - Change `ant_common_page_transmit()` signature from `void` to `uint32_t`, returning `sd_ant_broadcast_message_tx(...)` directly with no `APP_ERROR_CHECK()`.
- **AC-5 (Host Unit Tests — `emotion_test/`):**
  - Link `emotion/libraries/fec_req_queue.c` into `emotion_test/makefile` and add a comprehensive CuTest suite covering: >16 burst, duplicate `MAX()` refresh without resetting `tx_errors`, `payload[7] != 0x01` and unsupported page rejection, `0x80`/`0x00`/`0x81`/`0xFF` decoding, multi-TX tail rotation, transient TX error retry & eviction at 3, 3-response telemetry yield, and empty-queue `consecutive = 0` reset.
  - All existing + new tests pass via `./docker-build.sh test`.
- **AC-6 (Firmware Builds):**
  - Both release (`./docker-build.sh`) and debug (`./docker-build.sh debug`) builds succeed cleanly with zero errors and verified RAM headroom.

## Edge Cases (EC)
- **EC-1:** `SWI2` IRQ arriving mid-drain in `coalesced_sd_evt_get()` must schedule 1 follow-up slot.
- **EC-2:** Calibration mode (`calibration_in_progress == true`) skips `ant_fec_tx_send()` while `ant_fec_rx_handle()` still runs; requests must coalesce safely and drain post-calibration.
- **EC-3:** `ant_ctrl.c` calls `ant_common_page_transmit()` and ignores its return value — must continue compiling cleanly with zero warnings/errors.
