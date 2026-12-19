# Code Audit: battery-no-double - slice-01-battery-integer-mv

**Overall: PASS** (0 `CODE` or `PLAN` defects; physical nRF51422 runtime E2E not applicable—no target attached, as disclosed in `plan.md`)

* **Audited artifacts & diffs:**
  * [backlog.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/backlog.md)
  * [spec.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md)
  * [plan.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/plan.md) (all 3 tasks `[x]`, matching disk state)
  * [battery.h](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/battery.h#L14-L28)
  * [battery.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/battery.c)
  * [Makefile](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/Makefile#L95-L97)
  * [test_battery.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion_test/libraries/test_battery.c)
  * [test.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion_test/test.c#L13-L30)
  * [IRT_V2_REV_A1_C_2_1_1.Map](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map) vs [IRT_V2_REV_A1_C_2_1_2.Map](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_2.Map)

## Live Verification Summary

| Command | Result |
|---|---|
| `cd firmware && ./docker-build.sh test` | **PASS** (exit `0`): `OK (62 tests)`, `OK (8 tests)`, `OK (12 tests)`, `OK (18 tests)`. Verified all 3 `test_adc_mv_*` symbols linked in `test.exe` and zero `-Wall` warnings on `test_battery.c`. |
| `cd firmware && ./docker-build.sh` | **PASS** (exit `0`): `SUCCESS! Created archive at _build/IRT_V2_REV_A1_C_2_1_2.zip.` ZIP contents: `application.bin` (`42,072 B`), `application.dat` (`20 B`), `manifest.json` (`147 B`). |
| `.bin` / `.Map` / RAM diff (`2.1.1` vs `2.1.2`) | **PASS**: `.bin` `46,276 B` -> `42,072 B` (**`-4,204 B`**; free flash `79,784 B` under `121,856 B` ceiling); `.text` `0xB378` (`45,944 B`) -> `0xA30C` (`41,740 B`); `.ARM.exidx` (`8 B`), `.data` (`324 B`), `.bss` (`3,360 B`), `.heap` (`512 B`), `.stack_dummy` (`2,048 B`), `.NoInit` (`20 B`) unchanged; free RAM `__StackLimit - __HeapLimit` = `0x20003780 - 0x20003468` = **`792 B`** (`0 B` delta). |
| 9 `libgcc.a` double-precision objects | **PASS**: **`4,196 B` -> `0 B`** (`-4,196 B`; `refs=0` for every object: `_fixunsdfsi.o`, `divdf3.o`, `subdf3.o`, `fixdfsi.o`, `floatunsidf.o`, `_arm_cmpdf2.o`, `eqdf2.o`, `gedf2.o`, `ledf2.o`). `OTHER libgcc df* objs: []`. Zero `__aeabi_d*`/`cdcmp`/`cdrcmp`/`df2`/`df3` hits in `2.1.2.Map` or `arm-none-eabi-nm` on `IRT_V2_REV_A1_C_2_1_2.elf`. |
| Non-LTO `battery.o` `nm -u` & `battery_result_handler` disassembly | **PASS**: Zero double helpers in `battery_nolto.o` (`__aeabi_f2uiz`, `__aeabi_fdiv`, `__aeabi_fmul`, `__aeabi_fsub`, `__aeabi_i2f`, `__aeabi_uidiv`, `app_error_handler`, `app_sched_event_put` only). `battery_result_handler` (`0x24ac0..0x24ae8`) compiles to `150<<3 (1200) -> muls -> __udivsi3(255) -> muls(15) -> lsrs #1 -> uxth`. |
| Embedded `SW_REVISION_BLD = 2` in ELF | **PASS**: `ble_ant.o`, `main.o`, `ant_bike_speed.o`, `battery.o` all recompiled at `2026-12-19 13:43:59..13:44:00` before `2.1.2` link (`13:44:03`). Disassembly at `0x1d762..0x1d77e` confirms `ant_product_page[2]` stores `0x51 - 0x4f = 2` (vs `r7 = 1` in `2.1.1`) and `ant_product_page[3]` stores `0x21` (`MAJ=2, MIN=1`). |

## Before / After Metrics (`2.1.1` vs `2.1.2`)

| Metric | `2.1.1` Baseline | `2.1.2` Built | Delta |
|---|---:|---:|---:|
| `.bin` size (ceiling `121,856 B`) | `46,276 B` | `42,072 B` | **`-4,204 B`** |
| Free app flash | `75,580 B` | `79,784 B` | **`+4,204 B`** |
| 9 `libgcc.a` double-precision objects | `4,196 B` | `0 B` | **`-4,196 B`** |
| Other `libgcc.a` `df*` objects | `0 B` | `0 B` | `0 B` |
| Free RAM (`__StackLimit - __HeapLimit`) | `792 B` | `792 B` | `0 B` |

Per-object `libgcc.a` breakdown (`2.1.1 -> 2.1.2`, all `refs=0` in `2.1.2.Map`): `_fixunsdfsi.o` `60->0`, `divdf3.o` `1704->0`, `subdf3.o` `1580->0`, `fixdfsi.o` `104->0`, `floatunsidf.o` `112->0`, `_arm_cmpdf2.o` `124->0`, `eqdf2.o` `116->0`, `gedf2.o` `200->0`, `ledf2.o` `196->0`.

## RTM Evidence

| ID | Status | Code / Artifact `path:lines` | Test / Check `path::name` |
|---|---|---|---|
| INV-01 | Pass | `firmware/emotion/libraries/battery.h:14-28` (exact balanced 7-pair `uint32_t` macro; no double literal) | `test_battery.c::test_adc_mv_exhaustive_8bit_types`, `test_adc_mv_precedence_and_single_eval` |
| INV-02 | Pass | `firmware/emotion/libraries/battery.h:27-28` | `test_battery.c::test_adc_mv_exhaustive_8bit_types`, `test_adc_mv_boundary_and_rounding` |
| INV-03 | Pass | `firmware/emotion/libraries/battery.h:27-28` | `test_battery.c::test_adc_mv_exhaustive_8bit_types`, `test_adc_mv_boundary_and_rounding` |
| INV-04 | Pass | `firmware/emotion/libraries/battery.c` (only lines `21-22`, `34-48` deleted; `battery_result_handler` and `battery_status` untouched) | `git diff -- firmware/emotion/libraries/battery.c` |
| INV-05 | Pass | `IRT_V2_REV_A1_C_2_1_2.Map`, `IRT_V2_REV_A1_C_2_1_2.elf` | `.Map` script (`0 B`, `refs=0`), `arm-none-eabi-nm` (`NONE`), non-LTO `battery.o` `nm -u` (no double helpers) |
| INV-06 | Pass | `firmware/emotion/Makefile:95-97` (`MAJ:=2`, `MIN:=1`, `BLD:=2`); `IRT_V2_REV_A1_C_2_1_2.{bin,elf,hex,Map,zip}`; ELF `0x1d76c..0x1d77c` | `git diff -- firmware/emotion/Makefile`; artifact + objdump check |
| INV-07 | Pass | `IRT_V2_REV_A1_C_2_1_1.{bin,Map}` vs `IRT_V2_REV_A1_C_2_1_2.{bin,Map}` | Before / After Metrics table above |
| AC-01 | Pass | `firmware/emotion/libraries/battery.h:27-28`, `firmware/emotion_test/test.c:13,30` | `./docker-build.sh test` (`OK (62 tests)` incl. all 3 `test_battery.c` tests) |
| AC-02 | Pass | `firmware/emotion/libraries/battery.h:27-28`, `battery.c` diff | `git diff`, `.Map` script (`0 B`), non-LTO `battery.o` `nm -u` |
| AC-03 | Pass | `firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_2.{bin,Map,zip}` | `./docker-build.sh` (exit `0`; `42,072 B < 121,856 B`) |
| AC-04 | Pass | `IRT_V2_REV_A1_C_2_1_2.{bin,Map}` | `.Map`/`.bin` script (`-4,204 B`, `-4,196 B`, `792 B` free RAM) |
| AC-05 | Pass | `IRT_V2_REV_A1_C_2_1_2.Map` | Zero residual `libgcc.a` double-precision objects (`0 B`, `OTHER: []`); `ctf_offset.c` untouched |
| EC-01 | Pass | `firmware/emotion/libraries/battery.h:28` (`uint32_t` cast, `255u`, `5u`, `2u`) | `test_battery.c::test_adc_mv_exhaustive_8bit_types` (`uint8_t`, `uint16_t`, `int`, `uint32_t`), `test_adc_mv_boundary_and_rounding` (`55u -> 1935u`) |
| EC-02 | Pass | `firmware/emotion/libraries/battery.h:28` | `test_battery.c::test_adc_mv_boundary_and_rounding` (`1u -> 30u`), `test_adc_mv_exhaustive_8bit_types` (`(double)t / 0.4`, `(float)t / 0.4f`) |
| EC-03 | Pass | `firmware/emotion/libraries/battery.h:28` | `test_battery.c::test_adc_mv_boundary_and_rounding` (`2u -> 67u`), `test_adc_mv_exhaustive_8bit_types` |
| EC-04 | Pass | `IRT_V2_REV_A1_C_2_1_2.Map`; `ctf_offset.c` untouched | `.Map` script (`OTHER: []`, 9 objs `0 B`); `git status --short` |
| EC-05 | Pass | `firmware/emotion/libraries/battery.h:27-28` | `test_battery.c::test_adc_mv_precedence_and_single_eval` (`134u`, `14u`, `1 + 1 -> 67u`, `x++` `238 -> 239`) |
| EC-06 | Pass | `firmware/emotion/libraries/battery.h:28` | `test_battery.c::test_adc_mv_boundary_and_rounding` (`0u -> 0u`, `255u -> 9000u`) |
| C-01 | Pass | Zero changes under `firmware/nrf51sdk_7.2/` | `git status --short` |
| C-02 | Pass | Zero changes to `ble_cps.c`, `ctf_offset.c`, or FTMS | `git status --short` |
| C-03 | Pass | `firmware/emotion/libraries/battery.c` (`battery_status()`, `battery_result_handler()` untouched) | `git diff -- firmware/emotion/libraries/battery.c` |
| C-04 | Pass | `firmware/emotion/Makefile:95-97` (only `SW_REVISION_BLD := 1 -> 2`) | `git diff -- firmware/emotion/Makefile` |
| C-05 | Pass | Verified via `./docker-build.sh test` and `./docker-build.sh` from `firmware/` | Live command output above |
| C-06 | Pass | `IRT_V2_REV_A1_C_2_1_2.Map` (`__StackLimit - __HeapLimit = 792 B`) | `.Map` script (`>= 792 B`) |
| C-07 | Pass | Zero changes to `APP_ERROR_CHECK()` | `git diff -- firmware/emotion/libraries/battery.c` |

## Anti-Shortcut & Hygiene Scan
* **Modified tracked files:** `firmware/emotion/Makefile`, `firmware/emotion/libraries/battery.c`, `firmware/emotion/libraries/battery.h`, `firmware/emotion_test/test.c`.
* **Added slice file:** `firmware/emotion_test/libraries/test_battery.c`.
* **Pre-existing untracked paths (not introduced by this slice):** `BLE_FTMS_IMPLEMENTATION_PLAN.md`, `firmware/plans/`, `python/model_v2/`. No scratch files left behind.
* **`TODO`/`FIXME`/`HACK`/`XXX`/`PLACEHOLDER`:** Zero new entries in modified/created files (only pre-existing `battery.h:74` comment `// TODO: Connect this with PPI to one of the LEDs.`).
* **Test integrity:** `test_battery.c` includes `"battery.h"` directly and tests the real production macro against independent integer and IEEE-754 references; zero skipped/tautological/mocked-unit tests; zero compiler warnings.
* **Plan tracking:** `plan.md` marks `Task 1`, `Task 2`, and `Task 3` as `[x]`, matching disk state. *(Informational: `backlog.md:30` remains `[ ]` for closeout after audit pass.)*

## Findings
*None.* (`0` `CODE` defects, `0` `PLAN` defects.)

## Conclusion
`slice-01-battery-integer-mv` passes all `audit_code` checks: exact integer macro implementation, exhaustive host CuTest suite passing (`OK (62 tests)` + companion suites), clean `2.1.2` release build and DFU `.zip` (`-4,204 B` `.bin`, `-4,196 B` / `0 B` remaining across all 9 `libgcc.a` double-precision objects, `0 B` RAM regression at `792 B` free, `SW_REVISION_BLD = 2` verified in ELF), and strict scope compliance.
