# Code Audit: phase-15-battery-led-and-page52-sync - slice-02-ant-page52-sync

**Overall: PASS** *(0 blocking defects; 4 non-blocking notes)*  
**Audited Working Tree:** `v2.5.0` post-`slice-01` (`HEAD` = `8bcc4bc3`, `firmware/emotion/Makefile:93-95` = `2 / 5 / 0`; strictly 4 slice-02 files modified: `fec_req_queue.c` `+1`, `ant_fec.c` `+8/-2`, `test_fec_req_queue.c` `+108/-9`, `test_ant_fec.c` `+335/-2`)  
**Audited Against:** [spec.md](../active/phase-15-battery-led-and-page52-sync/slice-02-ant-page52-sync/spec.md), [plan.md](../active/phase-15-battery-led-and-page52-sync/slice-02-ant-page52-sync/plan.md), [backlog.md](../active/phase-15-battery-led-and-page52-sync/backlog.md), [answers.md](../active/phase-15-battery-led-and-page52-sync/answers.md), [PLAN_AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md](PLAN_AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md), and [firmware/AGENTS.md](../../firmware/AGENTS.md).

*(Note: Repo tracks audit reports under `plans/audits/` plural; no stray `plans/audit/` directory or `.gitignore` was created. No `okf/` directory exists in this repo.)*

---

## Live Verification Summary

| Check | Result | Output / Evidence |
| :--- | :--- | :--- |
| **CuTest Suite** (`cd firmware && ./docker-build.sh test`) | PASS | Exit `0`; **`166/166`** passed (`106 + 8 + 12 + 19 + 19 + 1 + 1`; `+4` vs `slice-01`'s `162`: `+1` in `test_fec_req_queue.c`, `+3` in `test_ant_fec.c`). |
| **Clean Release Build** (`./docker-build.sh clean && ./docker-build.sh`) | PASS | Exit `0`; `arm-none-eabi-size`: `text=50276, data=324, bss=3412, dec=54012` (`text + data = 50,600 B` == `.bin`); zero warnings in `fec_req_queue.c` / `ant_fec.c`. Pre-audit and restored release `.bin` SHA-256 identical: `aa17129d726a0bbcec905724ed2619e7343678c73f65381cfaf7d2a257e3ce46`. |
| **Clean Debug Build** (`./docker-build.sh clean && ./docker-build.sh debug`) | PASS *(see `[PLAN-1]`)* | Exit `0`; `text=78296, data=688, bss=3672, dec=82656` with `-DENABLE_DEBUG_LOG -DSIMPLE_UART -DENABLE_DEBUG_ASSERT -g -Wno-format -u _printf_float`; zero warnings on `fec_req_queue.c` or `ant_fec.c`. Clean release restored afterward. |
| **Release Artifacts** (`firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.{Map,bin,zip}`) | PASS | `readelf -S`: only `[10] .debug_frame` (no `.debug_info`/`.debug_line`). `.Map` has no `_printf_float` / `debug_log` / `ENABLE_DEBUG` symbols → confirmed release build. `.zip` (`51,103 B`) contains `application.bin` (`50,600 B`, CRC32 `0x30a053d1`), `application.dat` (`20 B`, CRC32 `0x938ae7c1`), and `manifest.json` (`147 B`, CRC32 `0xd9f87336`). |
| **RAM / DFU / Soft-Float Budgets** | PASS | `__HeapLimit=0x20003488`, `__StackLimit=0x20003780`, **`FREE_RAM=760 B`** (`+0 B` delta vs `v2.5.0` and `slice-01`). `m_request_queue.lto_priv.329` size = `0x34` (**`52 B`**). **`DFU_BIN=50,600 B`** (`+40 B` vs `slice-01`, `+244 B` vs `v2.5.0`, **`71,256 B`** headroom under `121,856 B` ceiling). **`__aeabi_d*` count = `0`**. |
| **Scope, Version & Protected Paths** | PASS | `firmware/emotion/Makefile:93-95` remains `SW_REVISION_MAJ := 2`, `MIN := 5`, `BLD := 0`. `git diff --name-only -- firmware/emotion/ firmware/emotion_test/ pwa/ cli/ firmware/nrf51sdk_7.2/` lists strictly the 4 scoped files. `git diff -- firmware/emotion/libraries/battery.c firmware/emotion/services/ble_irt_admin_codec.c firmware/emotion/Makefile firmware/nrf51sdk_7.2/ pwa/ cli/` is empty. `git status --short` confirms pre-existing dirty/untracked files (`data/README.md`, `docs/case-cad/irt-case-v2-behind-plate.scad`, `cli/scripts/analyze_small_mag_ride.py`, `plans/research/phase-13b-small-mag-ride-analysis.md`) are untouched. |

---

## Cortex-M0 `-Os -flto` Disassembly Spot-Check

Verified directly on restored release `firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.elf`:

* **`m_request_queue.lto_priv.329` (`0x20003118`):** size `0x34` (`52 B`, `+0 B` static RAM).
* **On-demand `case ANT_PAGE_BATTERY_STATUS:` (inlined into `ant_4hz_timeout_handler.lto_priv.364`):**
  * `1fb06: cmp r3, #82 ; 0x52`
  * `1fb0a..1fb0e`: loads live `m_current_state.battery_status` from `[r3, #44]` and `[r3, #48]` (never cached; LTO constant-folded the `p_power_meas == NULL` branch because `main.c:568` always passes `&m_current_state`, while the source guard remains intact for any `NULL` caller).
  * `1fb10: bl 21cbe <BatteryStatusSend.lto_priv.502>` -> `1fb14: b.n 1fb38` (shared `err_code` log + `fec_req_queue_complete` tail; no `APP_ERROR_CHECK()`).
* **Passive `count % 61 == 0` path (`1fb84..1fb94`):** loads the identical live `[r3, #44]` / `[r3, #48]` fields and calls `BatteryStatusSend.lto_priv.502` -> `1fa04` (unchanged).

---

## `PLAN_AUDIT` Non-Blocking Item Verification

| Item | Status | Evidence |
| :--- | :--- | :--- |
| **`[PLAN-1]`** Re-sync off-passive before each sub-test `(a)`, `(b)`, `(c)` and clear `s_last_tx[0]` before ticks 4/5 | PASS | `sync_off_passive_slot(tc, &ctx)` called before `(a)` (`test_ant_fec.c:1349`), `(b)` (`1375`), and `(c)` (`1395`); `s_last_tx[0] = 0u` cleared before every tick 4/5 assertion (`1367,1370,1387,1390,1404,1407`). |
| **`[PLAN-2]`** Exact `hits[(k_gap8 + 1) % 3] + 61` collision math, clear `s_last_tx[0]` + check `s_tx_calls`, reset `s_common_tx_calls`/`s_last_common_page` | PASS | `test_ant_fec.c:1272-1326` implements exact formula, clears `s_last_tx[0]` and checks `s_tx_calls` on all collision ticks (`1280-1298`), and resets `s_common_tx_calls = 0u; s_last_common_page = NULL;` before both `0x50` (`1307-1308`) and `0x51` (`1314-1315`). |
| **`[PLAN-3]`** Reset queue between sub-checks in `test_page52_dedup_rotation_and_yield()`, re-sync off-passive before each `!= 0x52` check, pair `git diff --name-only` with `git status --short` | PASS | `fec_req_queue_init(&q)` at `test_fec_req_queue.c:437`; `sync_off_passive_slot()` called before each assertion block in `test_page_46_requests_page_52_live_and_parity()` (`test_ant_fec.c:1158,1171,1186,1203,1218,1233`); `git status --short` verified. |

---

## Requirements Traceability Matrix (RTM) — Row-by-Row Evidence

| ID | Status | Code Evidence | Test / Verification Evidence |
| :--- | :--- | :--- | :--- |
| INV-01 | Pass | `fec_req_queue.c:24-42` (`case 82u:` added; 12 pages total), `ble_irt_admin_codec.c:12` (`0x52u` allowed, untouched); ELF `m_request_queue` = `0x34` (`52 B`) | `test_fec_req_queue.c:19::test_struct_size_52_bytes`, `test_fec_req_queue.c:25-98::test_supported_pages_and_rejection`, `test_ble_irt_admin.c:83::test_admin_page46_allowlist` |
| INV-02 | Pass | `fec_req_queue.c:5-14,75-84` (unchanged) | `test_fec_req_queue.c:100::test_page70_command_type_and_tx_decode`, `test_fec_req_queue.c:64-85::test_supported_pages_and_rejection` (`0x80` PWA frame -> `tx_remaining == 1u`) |
| INV-03 | Pass | `ant_fec.c:497-518,532-537,964-968`; `battery.c:131` (`* 255` untouched) | `test_ant_fec.c:1133-1244::test_page_46_requests_page_52_live_and_parity`, `git diff -- firmware/emotion/libraries/battery.c` (empty) |
| INV-04 | Pass | `ant_fec.c:943,964-968,1145` (`dequeue_request(const irt_context_t * p_power_meas)`, live `p_power_meas->battery_status`) + ELF `1fb0c..1fb10` | `test_ant_fec.c:1133-1244::test_page_46_requests_page_52_live_and_parity` (mutated `BAT_LOW` -> `BAT_OK`) |
| INV-05 | Pass | `ant_fec.c:954-1014,1145-1208` (passive `count % 61 == 0`, `count` pause, neighbor cases unchanged) | `test_ant_fec.c:1246-1333::test_page_46_battery_status_passive_and_neighbors` + existing `test_page_46_uninitialized_sim_and_capabilities`, `test_page_32_wind_resistance_rx_and_tx`, `test_page_33_track_resistance_rx_and_tx`, `test_page_f2_negative_servo_offset_rx_and_tx`, `test_page_46_requests_page_f5`, `test_page_71_sequence_skips_0xff_on_wrap` |
| INV-06 | Pass | `ant_fec.c:513-518,964-968,1016-1023,1247-1252` (no `APP_ERROR_CHECK()`, raw `err_code`, `tx_ok = (err_code == NRF_SUCCESS)`, `return true;`) | `test_ant_fec.c:1335-1411::test_page_52_tx_error_retry_eviction_and_null_ctx`, `test_fec_req_queue.c:180-217::test_burst_overflow_no_crash` |
| INV-07 | Pass | Only 4 scoped files modified; `ble_irt_admin_codec.c`, `battery.c`, `pwa/`, `cli/`, `firmware/nrf51sdk_7.2/`, `Makefile:93-95` (`2.5.0`) untouched | `git diff --name-only` + `git status --short` + `grep SW_REVISION_` |
| AC-01 | Pass | `fec_req_queue.c:34`, `ant_fec.c:943,964-968,1145` | `test_ant_fec.c:1158-1168::test_page_46_requests_page_52_live_and_parity` (`[0x52,0xFF,0x11,0x03,0x02,0x01,0x80,0xA8]`, `s_tx_calls` `+1`, next tick `!= 0x52`) |
| AC-02 | Pass | `ant_fec.c:967` (`BatteryStatusSend(p_power_meas->battery_status)`) | `test_ant_fec.c:1170-1198::test_page_46_requests_page_52_live_and_parity` (`BAT_LOW` -> `BAT_OK`) |
| AC-03 | Pass | `ant_fec.c:513-537,964-968`, `ble_irt_admin_codec.c:12` | `test_ant_fec.c:1159-1166::test_page_46_requests_page_52_live_and_parity` (byte-identical to `ant_fec_encode_page()`), `test_ble_irt_admin.c:83::test_admin_page46_allowlist` |
| AC-04 | Pass | `fec_req_queue.c:24-42` | `test_fec_req_queue.c:25-46::test_supported_pages_and_rejection` (`12` supported incl. `82u`, `9` unsupported incl. `83u`) |
| AC-05 | Pass | `ant_fec.c:954-1014,1162-1208` | `test_ant_fec.c:1246-1333::test_page_46_battery_status_passive_and_neighbors` (3 passive hits, cyclic gaps `{61,61,8}`, `0x37`/`0x50`/`0x51`/`0xF3`/`0xF4`) + existing neighbor tests |
| AC-06 | Pass | `ant_fec.c:513-518,964-968,1016-1023`, `fec_req_queue.c:127-134` | `test_ant_fec.c:1348-1392::test_page_52_tx_error_retry_eviction_and_null_ctx` (retry succeeds on 3rd tick; 3 consecutive failures evict; `s_app_error_calls == 0`) |
| AC-07 | Pass | All 4 scoped files | `./docker-build.sh test` (`166/166`), clean release (`50,600 B`), clean debug (`78,296 B` text), restored release (`50,600 B`, same SHA-256), `AEABI_D=0`, `FREE_RAM=760 B` |
| EC-01 | Pass | `fec_req_queue.c:62-65`, `ant_fec.c:1247-1252` | `test_fec_req_queue.c:214-216::test_burst_overflow_no_crash` (`0x52u` on seeded 16-entry queue -> `false`, `count == 16`, `dropped == 3`) |
| EC-02 | Pass | `fec_req_queue.c:52-60` | `test_fec_req_queue.c:416-435::test_page52_dedup_rotation_and_yield` (`count == 1`, `MAX(tx_remaining)`, `tx_errors == 2` preserved) |
| EC-03 | Pass | `fec_req_queue.c:5-14,111-123` | `test_fec_req_queue.c:64-85::test_supported_pages_and_rejection` (`0x80`/`0x00`/`0x81`->`1u`, `0x82`->`2u`, `0x03`/`0x83`/`0xFF`->`3u`), `test_fec_req_queue.c:436-468::test_page52_dedup_rotation_and_yield` |
| EC-04 | Pass | `fec_req_queue.c:75-79` | `test_fec_req_queue.c:87-97::test_supported_pages_and_rejection` (`NULL`, `0x00u`, `0x02u`, `0xFFu` -> `false`, `count == 0`, `dropped == 0`), `test_page70_command_type_and_tx_decode` |
| EC-05 | Pass | `fec_req_queue.c:26-41` (`80u`/`81u`/`82u` accepted; `83u` rejected) | `test_fec_req_queue.c:27-46::test_supported_pages_and_rejection` |
| EC-06 | Pass | `fec_req_queue.c:86-96`, `ant_fec.c:1145-1146,1172-1176` | `test_fec_req_queue.c:457-467::test_page52_dedup_rotation_and_yield` (yield resets `consecutive = 0`), `test_ant_fec.c:1272-1299::test_page_46_battery_status_passive_and_neighbors` (collision at `count == 61`: on-demand then passive `0x52`) |
| EC-07 | Pass | `ant_fec.c:532-537,964-968` (`p_power_meas == NULL ? NRF_ERROR_NULL : ...`, `return true;`) | `test_ant_fec.c:1394-1408::test_page_52_tx_error_retry_eviction_and_null_ctx` (3× `NULL` -> `s_tx_calls == 0`, `s_app_error_calls == 0`, evicted), `test_ant_fec.c:834::test_encode_page_and_apply_set_servo` |
| EC-08 | Pass | `ant_fec.c:497-508` (verbatim `status.status`) | `test_ant_fec.c:1200-1243::test_page_46_requests_page_52_live_and_parity` (`0x00`, `0x70`, `0xF8`, byte-identical to `ant_fec_encode_page()`) |
| EC-09 | Pass | `ant_fec.c:513-518,1016-1023,1109,1121` | `test_ant_fec.c:1038-1042::test_ant_channels_mask_and_settings` *(see `[PLAN-2]`)*, `test_page_52_tx_error_retry_eviction_and_null_ctx` |
| EC-10 | Pass | `test_fec_req_queue.c:27,38,45,182,189-193` | `12` supported pages, burst `48u` (`i % 12u`), `q.count == 12` |
| C-01 | Pass | `firmware/emotion/_build/IRT_V2_REV_A1_C_2_5_0.{Map,bin}` | `FREE_RAM=760 B` (`+0 B`), `DFU_BIN=50,600 B` (`< 121,856 B`) |
| C-02 | Pass | `fec_req_queue.c`, `ant_fec.c` (zero float math added) | `.Map` `__aeabi_d*` count = `0` |
| C-03 | Pass | No new ISR-shared state in `fec_req_queue.c` or `ant_fec.c` | `-Os -flto` clean release & debug builds pass; ELF checked |
| C-04 | Pass | `grep -n 'APP_ERROR_CHECK' ant_fec.c` (none in `BatteryStatusSend`/`dequeue_request`/`ant_fec_rx_handle`) | `test_page_52_tx_error_retry_eviction_and_null_ctx`, `test_burst_overflow_no_crash` |
| C-05 | Pass | Inline dispatch on existing 4 Hz `ant_fec_tx_send()` tick | Diff review: zero loops, `nrf_delay_ms()`, or timers added |
| C-06 | Pass | `firmware/emotion/Makefile:93-95` | `SW_REVISION_MAJ=2`, `MIN=5`, `BLD=0` |
| C-07 | Pass | All builds/tests run through `firmware/docker-build.sh`; release restored | `git diff --name-only` & `git status --short` clean of protected/forbidden paths |

---

## Anti-Shortcut Scan

* **`TODO` / `FIXME` / `HACK` added:** None (diff clean; 4 hits in `ant_fec.c:297,575,658,1221` are pre-existing).
* **Placeholder bodies / unwired code / mock URLs:** None.
* **Skipped or tautological tests:** None (`166/166` ran and passed; `s_tx_ret` restored to `NRF_SUCCESS` both at end of `test_page_52_tx_error_retry_eviction_and_null_ctx()` and in `setup_fixture()`).
* **Swallowed errors / new `APP_ERROR_CHECK()` / blocking calls:** None (`dequeue_request()` logs non-`NRF_SUCCESS` via `FE_LOG` when `ENABLE_DEBUG_LOG` is set and passes `err_code == NRF_SUCCESS` to `fec_req_queue_complete()`).
* **Out-of-slice edits / forbidden paths / scratch files:** None.

---

## Findings

### Blocking Defects (`CODE` / `PLAN` / `SPEC`)
*None.*

### Non-Blocking Findings

* **`[PLAN-1]` Missing `clean` before `debug` in `plan.md` Verification Commands (and pre-existing `Makefile` / `SKILL.md`)**
  * **Where:** `plan.md:32`, `firmware/emotion/Makefile:136` (`debug: all`), `.agents/skills/irt-firmware-release/SKILL.md:57`.
  * **Problem:** Because `debug: all` shares `_build/` with release builds, running `./docker-build.sh debug` immediately after `./docker-build.sh` prints `make: Nothing to be done for 'debug'.` and skips compiling debug flags (`-DENABLE_DEBUG_LOG -DSIMPLE_UART -DENABLE_DEBUG_ASSERT`).
  * **Evidence:** Re-ran `cd firmware && ./docker-build.sh clean && ./docker-build.sh debug` directly during this audit; it compiled cleanly (`text=78296, data=688, bss=3672`, zero warnings in `fec_req_queue.c` / `ant_fec.c`). Clean release was restored afterward with identical `.bin` SHA-256 (`aa17129d726a0bbcec905724ed2619e7343678c73f65381cfaf7d2a257e3ce46`).
  * **Fix (optional / release follow-up):** Insert `clean` before `debug` in `irt-firmware-release/SKILL.md` (and future plans) during the `v2.5.1` release step; do not widen `slice-02`.

* **`[PLAN-2]` Shifted line citation in `plan.md` RTM row `EC-09`**
  * **Where:** `plan.md:56`.
  * **Problem:** Lists `test_ant_fec.c:1014-1018` for `ANT_ERROR_AS_WARN`; after the additions above it in `test_ant_fec.c` (`#include "battery.h"`, 3 stub globals, 4 reset lines, `sync_off_passive_slot()`), those assertions sit at `test_ant_fec.c:1038-1042` (`+24` lines).
  * **Evidence:** `grep -n 'ANT_ERROR_AS_WARN' firmware/emotion_test/ant_fec/test_ant_fec.c` -> lines `1038-1042`.
  * **Fix (informational):** No code change required; all 4 assertions are intact and unchanged.

* **`[CODE-1]` Minor `s_tx_calls` assertion consistency in `test_page_46_requests_page_52_live_and_parity()`**
  * **Where:** `firmware/emotion_test/ant_fec/test_ant_fec.c:1170-1243`.
  * **Problem:** `s_tx_calls == prev_calls + 1` is asserted on AC-01 (`1164`), while AC-02 and EC-08 rely on clearing `s_last_tx[0] = 0u` before `ant_fec_tx_send()` and asserting `encoded` (`encoded[0] == 0x52`).
  * **Evidence:** Functionally sound because `s_last_tx[0]` can only become `0x52` via a fresh `sd_ant_broadcast_message_tx()` call in that tick.
  * **Fix (optional):** No change needed unless touching `test_ant_fec.c` again.

---

## Conclusion

**PASS.** `slice-02-ant-page52-sync` satisfies all **31/31** requirements (`INV-01..07`, `AC-01..07`, `EC-01..10`, `C-01..07`) and all non-blocking `PLAN_AUDIT` precautions (`PLAN-1`..`PLAN-3`), strictly confined to the 4 scoped files with `Makefile` held at `2.5.0`, `battery.c` / `ble_irt_admin_codec.c` / `nrf51sdk_7.2/` / `pwa/` / `cli/` untouched, **`166/166`** CuTest passing, clean debug and release builds verified, **`0`** `__aeabi_d*` symbols, **`760 B`** free RAM (`+0 B`), and **`50,600 B`** release `.bin` (`+40 B` vs `slice-01`, `71,256 B` under DFU ceiling). Ready to commit `slice-02` and proceed to the `v2.5.1` release step (`answers.md` Q5).
