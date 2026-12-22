# Spec Audit: phase-15-battery-led-and-page52-sync - slice-02-ant-page52-sync

**Overall: PASS** *(0 blocking defects; 3 non-blocking `SPEC` findings + 1 non-blocking `BACKLOG` staleness finding)*  
**Audited Baseline:** `v2.5.0` post-`slice-01` (`HEAD` = `8bcc4bc3`; `firmware/emotion/Makefile:93-95` = `2.5.0`, `.bin` `50,560 B` [`+204 B` vs `v2.5.0` `50,356 B`], free RAM `760 B`, `0` `__aeabi_d*` symbols)  
**Target Spec:** [spec.md](../active/phase-15-battery-led-and-page52-sync/slice-02-ant-page52-sync/spec.md) (`61` lines; `<= 300` limit)  
**Inputs Cross-Checked:** [backlog.md](../active/phase-15-battery-led-and-page52-sync/backlog.md), [answers.md](../active/phase-15-battery-led-and-page52-sync/answers.md), [phase-15-battery-led-and-page52-sync.md](../phases/phase-15-battery-led-and-page52-sync.md), [firmware/AGENTS.md](../../firmware/AGENTS.md), and live files: `firmware/emotion/libraries/fec_req_queue.{h,c}`, `firmware/emotion/services/ant_fec.{h,c}`, `firmware/emotion/services/ble_irt_admin_codec.c`, `firmware/emotion/services/ble_irt_admin.c`, `firmware/emotion/ble_ant.{h,c}`, `firmware/emotion/libraries/battery.{h,c}`, `firmware/emotion/libraries/irt_common.h`, `firmware/emotion/main.c`, `firmware/emotion/Makefile`, `firmware/emotion_test/libraries/test_fec_req_queue.c`, `firmware/emotion_test/ant_fec/test_ant_fec.c`, `pwa/src/hooks/useAntDevice.ts`, and `pwa/src/ant/irtProtocol.ts`.

*(Note: Repo stores audit reports under `plans/audits/` plural; no stray `plans/audit/` directory was created. No `okf/` directory exists in this repo.)*

---

## Audit Check Table

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | **Line Count & Structure** | PASS | `spec.md` is `61` lines (`<= 300`); `backlog.md` `54` lines; `answers.md` `29` lines. |
| 2 | **Backlog Coverage & Vertical Slice Split** | PASS | `slice-02` cleanly covers the remaining single capability from Phase 15 (`ANT+ FE-C` on-demand Page `0x52` sync across `fec_req_queue.c`, `ant_fec.c`, `test_fec_req_queue.c`, and `test_ant_fec.c`). `slice-01` already passed; no orphan requirements or horizontal layer splits. |
| 3 | **Settled Decisions (`answers.md` Q3 & Q5)** | PASS | Q3 (include ANT+ on-demand Page `0x52` sync; keep `battery.c` `* 255` unchanged): `INV-01`, `INV-03`, `INV-07`. Q5 (keep `Makefile` at `2.5.0` until final release after both slices): `INV-07`, `C-06`. |
| 4 | **ID Uniqueness, Completeness & Testability** | PASS | 31 unique sequential IDs: `INV-01..07`, `AC-01..07`, `EC-01..10`, `C-01..07`. Every `INV-` cites live sources, `backlog.md`, or `answers.md`. All `AC-01..07` are concrete, falsifiable, and host-testable (with `AC-07` verified via Docker). |
| 5 | **`fec_req_queue` Semantics & Sizing** | PASS | Verified exact match against `fec_req_queue.{h,c}`: `sizeof(fec_req_entry_t) == 3`, `sizeof(fec_req_queue_t) == 52`, `FEC_REQ_QUEUE_SIZE == 16u`, `FEC_REQ_MAX_TX_COUNT == 3u`, `FEC_REQ_MAX_CONSECUTIVE == 3u`, `FEC_REQ_MAX_TX_ERRORS == 3u`, `FEC_REQ_CMD_DATA_PAGE == 0x01u`, `clamp_tx_count()`, dedup-MAX preserving `tx_errors`, `dropped++` on full without assert, multi-TX tail rotation, and fairness yield. `ble_irt_admin.c:12` includes `fec_req_queue.h` with zero `fec_req_*` calls (no side effect). |
| 6 | **`BatteryStatusSend()` & Error Handling** | PASS | `ant_fec.c:513-518` returns raw `sd_ant_broadcast_message_tx()` status with zero `APP_ERROR_CHECK()`. `dequeue_request()` (`ant_fec.c:1010-1018`) logs via `FE_LOG` on `err_code != NRF_SUCCESS`, passes `err_code == NRF_SUCCESS` to `fec_req_queue_complete()`, and returns `true`. `ant_fec_rx_handle()` (`ant_fec.c:1241-1246`) logs and drops rejected/full requests without asserting. |
| 7 | **`0x51u` (`ANT_COMMON_PAGE_81`) vs `0x53u`** | PASS | `ble_ant.h:37-38` defines `ANT_COMMON_PAGE_80 = 0x50u` (`80u`) and `ANT_COMMON_PAGE_81 = 0x51u` (`81u`, Product Info). Both are already in `fec_req_queue.c:27-28`. `0x52u` (`82u`, `ANT_PAGE_BATTERY_STATUS`) is missing from `fec_req_queue.c:24-40` and sits in `unsupported[]` at `test_fec_req_queue.c:28`. `0x53u` (`83u`) is unsupported in both `fec_req_queue.c` and `ble_irt_admin_codec.c`. `EC-05` explicitly guards against mistakenly rejecting `0x51u`. |
| 8 | **Wire Format & BLE IRT Admin Parity** | PASS | `encode_battery_status_page()` (`ant_fec.c:497-509`) packs `[0x52, 0xFF, 0x11, op_lsb, op_mid, op_msb, frac, coarse | (status << 4) | (res << 7)]`. `AC-01` vector `[0x52, 0xFF, 0x11, 0x03, 0x02, 0x01, 0x80, 0xA8]` matches `test_ant_fec.c:806` bit-for-bit. `ble_irt_admin_page46_is_allowed(0x52u)` returns `true` (`ble_irt_admin_codec.c:12`), and `admin_encode_page()` (`ble_ant.c:362-365`) calls `ant_fec_encode_page(ANT_PAGE_BATTERY_STATUS, mp_ctx, out)` (`ant_fec.c:532-538`). |
| 9 | **Cited Line Numbers vs Live Code** | PASS *(with `[SPEC-1]`, `[SPEC-2]`)* | Semantic claims are accurate, but `EC-09` mis-cites `test_ant_fec.c:1032-1037` (actual `1014-1018`), `EC-06` cites `ant_fec.c:1143-1144` (actual `1139-1140`), `EC-10` cites line `143` (actual `147`/`155`/`158`), plus minor 1–6 line boundary slips. |
| 10 | **Scope Guardrails & Version Gate** | PASS | `battery.c:131` (`* 255`) untouched; `firmware/emotion/Makefile:93-95` remains `2.5.0`; `git status --short` shows only pre-existing dirty/untracked files (`data/README.md`, `docs/case-cad/irt-case-v2-behind-plate.scad`, `cli/scripts/analyze_small_mag_ride.py`, `plans/research/phase-13b-small-mag-ride-analysis.md`) plus untracked `plans/active/phase-15-battery-led-and-page52-sync/slice-02-ant-page52-sync/`. Zero `pwa/`, `cli/`, or `firmware/nrf51sdk_7.2/` edits. |

---

## Verified Live Details Spot-Check

* **Allowlist hex-to-decimal parity (`AC-04`, `AC-05`):** `0x32=50`, `0x33=51`, `0x36=54`, `0x37=55`, `0x47=71`, `0x50=80`, `0x51=81`, `0x52=82` (new), `0xF2=242`, `0xF3=243`, `0xF4=244`, `0xF5=245` → `11` existing + `1` new = `12` supported pages.
* **Passive `0x52` interleave (`AC-05`):** `ant_fec.c:1158-1170` checks `count == 128 || 129`, then `count == 64 || 65`, then `count % 61 == 0` → `0`, `61`, `122` inside `0..129`.
* **PWA frame (`INV-02`, `AC-01`):** `useAntDevice.ts:2151` calls `encodeRequestDataPage(AntPage.BATTERY_STATUS)`, and `irtProtocol.ts:1058-1069` emits `[0x46, 0xFF, 0xFF, 0xFF, 0xFF, 0x80, 0x52, 0x01]`.
* **`irt_battery_status_t` layout (`EC-08`):** `firmware/emotion/libraries/irt_common.h:101-107` has `coarse_volt : 4`, `status : 3`, `resolution : 1`, and `battery.h:73` defines `BAT_INVALID = 0x07` (`0x07 << 4 == 0x70`).
* **Version & `battery.c`:** `firmware/emotion/Makefile:93-95` is `SW_REVISION_MAJ := 2`, `MIN := 5`, `BLD := 0`. `firmware/emotion/libraries/battery.c:131` is `status.fractional_volt = (uint8_t)((volts - status.coarse_volt) * 255);`.
* **Constraints `C-01..C-07`:** Aligned with `firmware/AGENTS.md` (7,040 B app RAM, `-Os -flto`, non-fatal transient TX/queue errors, Docker build/test commands, version gate, protected paths).

---

## Non-Blocking Findings

### `SPEC` Findings (Non-Blocking — Clean Up or Honor in `plan.md`)

* **`[SPEC-1]` Wrong line citation in `EC-09` for `ANT_ERROR_AS_WARN` assertions**
  * **Where:** `spec.md:50` (`EC-09`)
  * **Problem:** Cites `test_ant_fec.c:1032-1037` for `ANT_ERROR_AS_WARN` assertions, which is actually inside `test_ant_aux_ch_fsm()`.
  * **Evidence:** Live `firmware/emotion_test/ant_fec/test_ant_fec.c:1014-1018` holds the `ANT_ERROR_AS_WARN` assertions (the end of `test_ant_channels_mask_and_settings()`).
  * **Fix:** Update `EC-09` citation from `test_ant_fec.c:1032-1037` to `test_ant_fec.c:1014-1018`.

* **`[SPEC-2]` Minor line-range drifts in `References`, `INV-04/05/06`, `EC-06`, and `EC-10`**
  * **Where:** `spec.md:10-11,18-19,27-29,47,51`
  * **Problem:** Several citations are off by 2–15 lines (no semantic mismatch):
    * `ant_fec.c:1143-1144` (`EC-06`) points inside a block comment; `if (dequeue_request()) return;` is at **`1139-1140`**.
    * `test_fec_req_queue.c:141-175` / "line 143 ... asserting `q.count == 11`" (`References`, `EC-10`): line `143` is `}` of `test_dedup_max_preserves_tx_errors()`. `test_burst_overflow_no_crash()` is **`145-179`** (`supported[]` on **`147`**, `supported[i % 11u]` on **`155`**, `CuAssertIntEquals(tc, 11, q.count)` on **`158`**). In `test_supported_pages_and_rejection()` (**`25-63`**), `q.count == 11` is asserted on **`38`** and **`45`**.
    * Minor boundary slips: `fec_req_queue.c:42-134` → enqueue starts at **`44`**; `86-96` → `peek()` closes at **`101`** (yield branch `92-95`); `111-123` → `tx_ok` `else` pop ends at **`126`** (tail rotation `113-122`); `ant_fec.c:497-508` → closes **`509`**; `520-561` → closes **`564`** (`532-537` → `return true;` on **`538`**); `943-1022` / `949-1022` (`INV-04`) → `dequeue_request()` is **`943-1018`**; `1129-1200` → closes **`1202`**; `1237-1248` → `case ANT_PAGE_REQUEST_DATA:` is **`1236-1247`** (`ant_fec_rx_handle()` is `1206-1307`); `test_ant_fec.c:107-120` → `sd_ant_broadcast_message_tx()` is **`106-119`**.
  * **Evidence:** Direct line-numbered inspection of `fec_req_queue.c`, `ant_fec.c`, `test_fec_req_queue.c`, and `test_ant_fec.c`.
  * **Fix:** Optional doc refresh; `plan.md` should cite the exact live lines above.

* **`[SPEC-3]` Implementation & test-seam precision notes for `plan.md`**
  * **Where:** `spec.md:36,38,44,48-49` (`AC-05`, `AC-06`, `EC-03`, `EC-07`, `EC-08`)
  * **Problem:** Four subtle details are worth spelling out explicitly in `plan.md` (already implied by the spec):
    1. **`EC-07` (`p_power_meas == NULL`):** Setting `err_code = NRF_ERROR_NULL` (or equivalent non-`NRF_SUCCESS`) and returning **`true`** from `dequeue_request()` is essential — returning `false` would let `ant_fec_tx_send(NULL)` fall through to passive telemetry and dereference `NULL`.
    2. **`AC-05` / `AC-06` host-test hooks:** `count` inside `ant_fec_tx_send()` (`ant_fec.c:1131`) is function-static and NOT reset by `ant_fec_tx_init()`, and `sd_ant_broadcast_message_tx()` in `test_ant_fec.c:106-119` currently hard-codes `return NRF_SUCCESS;`. `plan.md` will need a configurable TX return code (plus call counter) in the test stub for `AC-06` and phase-aware/130-tick delta assertions for `AC-05` (keeping production `ant_fec.c` clean).
    3. **`EC-08` (`0x70`):** Byte 7 equals `0x70` specifically when `coarse_volt == 0` and `resolution == 0`; in general, `BAT_INVALID` sets bits 4..6 (`coarse_volt | 0x70 | (resolution << 7)`).
    4. **`EC-03` (`0x83..0xFF -> 3u`):** Accurate for the high-bit range; note `payload[5] & 0x7Fu` also maps `0x01 -> 1u`, `0x02 -> 2u`, and `0x03..0x7F -> 3u`.
  * **Evidence:** `ant_fec.c:1131,1139-1195`, `test_ant_fec.c:106-119`, `fec_req_queue.c:5-14,80-83`, `irt_common.h:101-107`.
  * **Fix:** Address directly in `plan.md`'s TDD tasks and test assertions (no spec rewrite required).

### `BACKLOG` Findings (Non-Blocking Staleness)

* **`[BACKLOG-1]` Minor stale line numbers remaining in `backlog.md`**
  * **Where:** `backlog.md:11,16-17,20`
  * **Problem:** Line `11` cites `ant_fec.c:1242` (actual `1241`, contradicting line `21`), line `17` cites `battery.c:129` (now `131` post-`slice-01`; `spec.md` already has `131`), line `16` carries pre-`slice-01` `main.c` line numbers (`75`/`91`/`471`/`1478-1496`/`1867`/`1877`/`1881`), and line `20` cites `dequeue_request() (943-1022)` (closes `1018`).
  * **Evidence:** Verified against live post-`slice-01` `HEAD` (`8bcc4bc3`).
  * **Fix:** Optionally tidy `backlog.md` line citations during Phase 15 closeout.

---

## Conclusion

**PASS.** `slice-02/spec.md` is concise (`61` lines), complete, unambiguous, testable, free of scope creep (keeps `battery.c:131` `* 255`, `Makefile` at `2.5.0`, and zero `pwa/`/`cli/`/`nrf51sdk_7.2/` edits), and faithfully aligned with `answers.md` Q3 & Q5, `backlog.md`, `firmware/AGENTS.md`, and live `v2.5.0` (post-`slice-01`) firmware. Ready to advance to **Architect (`plan.md`)**, carrying `[SPEC-1]`–`[SPEC-3]` (especially `EC-07` returning `true` with `err_code = NRF_ERROR_NULL`, and `test_ant_fec.c` stub/static-`count` handling) into the plan.
