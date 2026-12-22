# Plan Audit: phase-15-battery-led-and-page52-sync - slice-02-ant-page52-sync

**Overall: PASS** *(0 blocking defects; 3 non-blocking `PLAN` findings for Task 1 hardening)*  
**Audited Baseline:** `v2.5.0` post-`slice-01` (`firmware/emotion/Makefile:93-95` = `2.5.0`, `.bin` `50,560 B`, free RAM `760 B`, `0` `__aeabi_d*` symbols)  
**Target Plan:** [plan.md](../active/phase-15-battery-led-and-page52-sync/slice-02-ant-page52-sync/plan.md) (`97` lines; `<= 200` limit)  
**Inputs Cross-Checked:** [spec.md](../active/phase-15-battery-led-and-page52-sync/slice-02-ant-page52-sync/spec.md), [SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md](SPEC_AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md), [backlog.md](../active/phase-15-battery-led-and-page52-sync/backlog.md), [answers.md](../active/phase-15-battery-led-and-page52-sync/answers.md), [firmware/AGENTS.md](../../firmware/AGENTS.md), and live code: `firmware/emotion/libraries/fec_req_queue.{h,c}`, `firmware/emotion/services/ant_fec.{h,c}`, `firmware/emotion/services/ble_irt_admin_codec.c`, `firmware/emotion/libraries/battery.{h,c}`, `firmware/emotion/ble_ant.h`, `firmware/emotion/Makefile`, `firmware/emotion/main.c`, `firmware/emotion_test/makefile`, `firmware/emotion_test/libraries/test_fec_req_queue.c`, `firmware/emotion_test/ant_fec/test_ant_fec.c`, and `firmware/emotion_test/services/test_ble_irt_admin.c`.

*(Note: Repo stores audit reports under `plans/audits/` plural; no stray `plans/audit/` directory was created. No `okf/` directory exists in this repo.)*

---

## Audit Check Table

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | **Line Count & Single Vertical Slice** | PASS | `plan.md` is `97` lines (`<= 200`). Single capability end-to-end across `fec_req_queue.c`, `ant_fec.c`, `test_fec_req_queue.c`, and `test_ant_fec.c` with `Red -> Green -> Refactor` Tasks 1–3 and zero blockers. |
| 2 | **Strict 4-File Scope & Guardrails** | PASS | Only 4 files modified (`fec_req_queue.c`, `ant_fec.c`, `test_fec_req_queue.c`, `test_ant_fec.c`). `battery.c:131` (`* 255`), `ble_irt_admin_codec.c`, `pwa/`, `cli/`, `firmware/nrf51sdk_7.2/`, `firmware/emotion/Makefile:93-95` (`2.5.0`), and pre-existing dirty/untracked files remain untouched (`git status --short` verified). |
| 3 | **`dequeue_request()` Signature & `NULL` Guard** | PASS | `static bool dequeue_request(const irt_context_t * p_power_meas)` replaces `ant_fec.c:943` (sole caller `ant_fec.c:1139`). `p_power_meas == NULL` sets `err_code = NRF_ERROR_NULL` (`nrf_error.h:42`), skips dereferencing `p_power_meas`, passes `tx_ok = false` to `fec_req_queue_complete()`, and returns `true` so `ant_fec_tx_send(NULL)` never falls through to passive telemetry. |
| 4 | **`BatteryStatusSend()` Error Handling** | PASS | `ant_fec.c:513-518` returns raw `sd_ant_broadcast_message_tx()` status with zero `APP_ERROR_CHECK()`. Non-`NRF_SUCCESS` errors log via `FE_LOG`, pass `false` to `fec_req_queue_complete()`, retry up to `FEC_REQ_MAX_TX_ERRORS` (`3u`), and evict cleanly. `ant_fec_rx_handle()` (`1241-1246`) logs and drops without asserting. |
| 5 | **`EC-06` Collision Math (`hits[(k + 1) % 3] + 61`)** | PASS *(phrasing note `[PLAN-2]`)* | Exhaustively simulated across all `130` starting values `c0 ∈ 0..129` of `static uint8_t count` (`ant_fec.c:1131`): `hits[(k + 1) % 3] + 61` (where `gap[k] == 8`) lands on **`count == 61` in 130/130 cases** (never `0` or `122`). |
| 6 | **RTM Completeness (31/31 IDs)** | PASS | Every ID maps to concrete tests or commands: `INV-01..07` (7/7), `AC-01..07` (7/7), `EC-01..10` (10/10), `C-01..07` (7/7) = **31/31**. All referenced existing test names verified present (`test_struct_size_52_bytes`, `test_page70_command_type_and_tx_decode`, `test_admin_page46_allowlist`, `test_encode_page_and_apply_set_servo`, `test_ant_channels_mask_and_settings`, plus all 6 neighbor tests in `test_ant_fec.c`). |
| 7 | **Test Seam & Stub Fidelity** | PASS *(notes `[PLAN-1]`, `[PLAN-3]`)* | `test.exe` covers pure `fec_req_queue.c` + `ble_irt_admin_codec.c`; `test_ant_fec.exe` links real `ant_fec.c` + `fec_req_queue.c` + `magnet.c` (`emotion_test/makefile:76-82`). `boards.h` stub exists in `emotion_test/include/boards.h`, `-fcommon` supports `ant_manufacturer_page` / `ant_product_page`, and `s_tx_ret` mirrors existing `s_coex_ret` (`test_ant_fec.c:36`). |
| 8 | **Verification Commands & Line Citations** | PASS | Dry-ran non-build Verification Commands against live `v2.5.0` baseline: `DFU_BIN=50560 B`, `AEABI_D=0`, `FREE_RAM=760 B`, `SW_REVISION_MAJ=2 / MIN=5 / BLD=0`, `git diff --name-only` empty. Folded-in `SPEC-1`/`SPEC-2`/`SPEC-3` line numbers verified exact (`fec_req_queue.c:24-42`, `ant_fec.c:943-1018`, `1139-1140`, `1236-1247`, `test_fec_req_queue.c:38,45,147,155,158`, `test_ant_fec.c:106-119,121-125,1014-1018`). |
| 9 | **Stack, RAM & Budget Fidelity** | PASS | Exact target stack (nRF51422 / S310 v2.0.1 / SDK 7.2 / CuTest via `docker-build.sh`). No new static RAM (`sizeof(fec_req_queue_t) == 52 B`), no ISR-shared state, no blocking calls or timers, `-Os -flto` clean build + debug build + release restore included. |

---

## Key Adversarial Checks

* **`EC-06` exhaustive simulation (130 phases):**
  * Inside the 130-tick scan, `c(i) = (c0 + i) % 130` emits passive `0x52` at `c ∈ {0, 61, 122}` (none masked by `64/65/128/129`), giving cyclic gaps `{61, 61, 8}` with `gap[k] == 8` connecting `122 -> 0`, so `idx = hits[(k + 1) % 3]` satisfies `(c0 + idx) % 130 == 0`.
  * At the end of 130 ticks, `count == c0`. Advancing `idx + 61` ticks produces `count == (c0 + idx + 61) % 130 == 61` for every `c0 ∈ 0..129`.
  * Example `c0 = 120`: hits at `[2, 10, 71]`, `gap[0] = 8`, `idx = 10`, advance `10 + 61 = 71` ticks (`10` ticks run `120..129` -> `count = 0`; tick `11` runs `0` -> `count = 1`; `60` more ticks run `1..60` -> `count = 61`).
  * Example `c0 = 0`: hits at `[0, 61, 122]`, `gap[2] = 8`, `idx = 0`, advance `0 + 61 = 61` ticks -> `count = 61`.
* **Neighbor page coverage (`AC-05`, 12/12 supported pages):** `0x32` (`test_page_46_uninitialized_sim_and_capabilities`, `test_page_32_wind_resistance_rx_and_tx`), `0x33` (`test_page_46_uninitialized_sim_and_capabilities`, `test_page_33_track_resistance_rx_and_tx`), `0x36` (`test_page_46_uninitialized_sim_and_capabilities`), `0x37` (new), `0x47` (`test_page_46_uninitialized_sim_and_capabilities`, `test_page_71_sequence_skips_0xff_on_wrap`), `0x50` (new), `0x51` (new), `0x52` (new), `0xF2` (`test_page_f2_negative_servo_offset_rx_and_tx`), `0xF3` (new), `0xF4` (new), `0xF5` (`test_page_46_requests_page_f5`).
* **`EC-08` byte-7 math:** zero-init `0x00`, `BAT_INVALID (0x07)` with `coarse=0, res=0` -> `0x70`, `BAT_INVALID (0x07)` with `coarse=8, res=1` -> `0x08 | 0x70 | 0x80 = 0xF8`. Exact.
* **Overflow seed (`EC-01` / `EC-10`):** `test_fec_req_queue.c:163` seeds `page_number = 100u + i` (`100..115`), which excludes `82u` (`0x52u`), so enqueueing `82u` overflows cleanly (`false`, `count == 16`, `dropped == 3`).
* **Sub-test (c) `NULL` yield guard (`EC-07`):** Plan explicitly avoids a 4th `ant_fec_tx_send(NULL)` call (since tick 4 yields past `dequeue_request()` when `consecutive == 3` and would dereference `NULL` in passive telemetry).

---

## Non-Blocking Findings

### `PLAN` Findings (Non-Blocking — Honor in Task 1)

* **`[PLAN-1]` Re-sync off-passive before EACH sub-test `(a)`, `(b)`, and `(c)` in `test_page_52_tx_error_retry_eviction_and_null_ctx()`**
  * **Where:** `plan.md:78` (Task 1 — `test_page_52_tx_error_retry_eviction_and_null_ctx()`)
  * **Problem:** `plan.md` does not explicitly state calling `sync_off_passive_slot(&ctx)` before each of sub-tests `(a)`, `(b)`, and `(c)`. Exhaustive simulation across all `130` starting phases shows **16/130 phases (12.3%) fail sub-test `(b)`** if synced only once before `(a)`: e.g., `c0 ∈ 55..58` causes `(a)` ticks 4–5 to advance `count` to `61`, so `(b)` tick 4 emits passive `0x52`; `c0 ∈ 115..118` causes `(b)` tick 5 to hit `count == 122` (`0x52`).
  * **Evidence:** Python phase simulation against `ant_fec.c:1158-1201`: `bad_b count: 16 sample: [(55, 61, 82, 62, 25), (56, 61, 82, 62, 25), (57, 61, 82, 62, 25), (58, 61, 82, 62, 25), (115, 121, 16, 122, 82)]`.
  * **Fix:** Call `sync_off_passive_slot(&ctx)` before each of `(a)`, `(b)`, and `(c)` (and clear `s_last_tx[0] = 0` before asserting `s_last_tx[0] != 0x52` on ticks 4/5 so common pages `80`/`81` cannot leave a stale `0x52`).

* **`[PLAN-2]` Minor parenthetical slip in `EC-06` derivation & buffer/pointer reset hygiene**
  * **Where:** `plan.md:16,77`
  * **Problem:** The formula `idx_after_gap8 + 61` is **exact**, but the parenthetical "`idx_after_gap8` hits `0`, increments to `1`, then `+60` ticks reaches `61`" drops the `+1` tick label (`idx_after_gap8` ticks leave `count == 0`, tick `idx_after_gap8 + 1` runs `0` and increments to `1`, then `60` more ticks reach `61` = `idx_after_gap8 + 61`). In addition, `test_page_46_battery_status_passive_and_neighbors()` should clear `s_last_tx[0] = 0` before each of the two collision ticks (and increment-check `s_tx_calls`) and reset `s_common_tx_calls = 0u; s_last_common_page = NULL;` before the `0x50`/`0x51` neighbor checks so earlier scan ticks cannot mask a missing TX.
  * **Evidence:** `ant_fec.c:1158-1201`, `test_ant_fec.c:106-125`.
  * **Fix:** Follow the exact formula `idx_after_gap8 + 61` and clear `s_last_tx[0]` / `s_common_tx_calls` / `s_last_common_page` in Task 1.

* **`[PLAN-3]` Minor Task 1 isolation & `INV-07` untracked-file hygiene**
  * **Where:** `plan.md:28,72,76`
  * **Problem:**
    1. In `test_fec_req_queue.c::test_page52_dedup_rotation_and_yield()`, call `fec_req_queue_init(&q)` between the dedup-preserving-`tx_errors` check (which leaves `consecutive == 2`) and the rotation-and-yield check so the rotation sub-case does not yield prematurely on its first error (matching `test_multi_tx_tail_rotation()` at `test_fec_req_queue.c:181-220`).
    2. In `test_page_46_requests_page_52_live_and_parity()`, if asserting `next tick != 0x52` after Request #2/zero-init/`BAT_INVALID` (not just Request #1), call `sync_off_passive_slot(&ctx)` before each assertion.
    3. In `Verification Commands`, pair `git diff --name-only` with `git status --short` to catch any stray untracked files created under scoped or protected paths.
  * **Evidence:** `fec_req_queue.c:92-95`, `test_fec_req_queue.c:181-220`, `ant_fec.c:1158-1195`.
  * **Fix:** Apply these three precautions directly during Task 1 / Task 3 execution (no plan rewrite required).

---

## Conclusion

**PASS.** `slice-02/plan.md` is concise (`97` lines), strictly scoped to 4 files with zero forbidden/version/math creep, maps all **31/31** `spec.md` IDs cleanly to concrete host unit/integration tests and runnable Docker verification commands, uses the exact `dequeue_request(const irt_context_t * p_power_meas)` signature with safe `NRF_ERROR_NULL` + `return true` handling, and uses mathematically exact `EC-06` collision math (`hits[(k + 1) % 3] + 61` -> `count == 61` for all 130 phases). Ready to proceed to **Engineer (TDD Tasks 1–3)**, carrying non-blocking `[PLAN-1]`–`[PLAN-3]` into Task 1 and Task 3.
