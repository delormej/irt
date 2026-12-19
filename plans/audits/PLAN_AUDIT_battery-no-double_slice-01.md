# Plan Audit: battery-no-double - slice-01-battery-integer-mv

**Overall: PASS** (0 `PLAN` or `SPEC` defects; 5 non-blocking notes for engineer execution)

* **Audited artifact:** [plan.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/plan.md) (`112` lines, `<= 200`)
* **Verified against:**
  * [backlog.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/backlog.md)
  * [spec.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md)
  * [battery.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/battery.c)
  * [battery.h](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/battery.h)
  * [irt_common.h](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/irt_common.h)
  * [Makefile](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/Makefile)
  * [Makefile.common](file:///home/delormej/dev/inside-ride/irt/firmware/nrf51sdk_7.2/toolchain/gcc/Makefile.common)
  * [Makefile.posix](file:///home/delormej/dev/inside-ride/irt/firmware/nrf51sdk_7.2/toolchain/gcc/Makefile.posix)
  * [emotion_test/makefile](file:///home/delormej/dev/inside-ride/irt/firmware/emotion_test/makefile)
  * [emotion_test/test.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion_test/test.c)
  * [test_temperature.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion_test/libraries/test_temperature.c)
  * [Dockerfile](file:///home/delormej/dev/inside-ride/irt/firmware/Dockerfile)
  * [AGENTS.md](file:///home/delormej/dev/inside-ride/irt/firmware/AGENTS.md)
  * [IRT_V2_REV_A1_C_2_1_1.Map](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map)

## Check Summary

| Check | Status | Evidence |
|---|---|---|
| Length (`<= 200` lines) | PASS | `plan.md` is `112` lines. |
| RTM completeness (`INV-`, `AC-`, `EC-`, `C-`) | PASS | All 25 IDs (`INV-01`..`07`, `AC-01`..`05`, `EC-01`..`06`, `C-01`..`07`) map to concrete TDD tasks, named CuTest tests (`test_adc_mv_exhaustive_8bit_types`, `test_adc_mv_boundary_and_rounding`, `test_adc_mv_precedence_and_single_eval`), build/Map/non-LTO commands, or diff checks. |
| Host-test seam (`battery.h` macro move) | PASS | Verified `gcc -fsyntax-only` with exact `emotion_test` flags and include paths exited `0` with zero warnings and zero new stubs. Repo-wide `grep` across `emotion/`, `emotion_test/`, and `nrf51sdk_7.2/` confirms zero macro-name collisions for `ADC_REF_VOLTAGE_IN_MILLIVOLTS`, `ADC_PRE_SCALING_COMPENSATION`, and `ADC_RESULT_IN_MILLI_VOLTS`. `emotion_test/makefile` picks up `libraries/test_battery.c` and `../emotion/libraries/battery.h` via wildcards. `test_magnet.c:4`, `test_power_speed.c:7`, and `test_calibration.c:7` already include `irt_common.h`. |
| Macro fidelity & `battery.c` edit boundaries | PASS | Task 2 moves `battery.c:21-22` and `35-47` verbatim (replacing `/ 0.4` with the exact `INV-01` balanced 7-pair `uint32_t` expression) into `battery.h` after `#include "irt_common.h"` (`battery.h:12`), leaving all functions and `APP_ERROR_CHECK()` calls untouched. |
| Verification commands (runnable & accurate) | PASS | Python `.Map`/`.bin`/RAM script executed cleanly against the `2.1.1` baseline (`46276 B`, `792 B`, `4196 B` across all 9 `df*` objects, `OTHER libgcc df* objs: []`). Non-LTO fallback command dry-run against `2.1.1` via `./docker-build.sh -Bn _build/battery.o` + `docker run ... arm-none-eabi-nm -u` succeeded (`EXIT=0`) and detected `__aeabi_d2uiz`, `__aeabi_ddiv`, and `__aeabi_ui2d`. |
| Stack, version bump & scope exclusions | PASS | Uses exact `arm-none-eabi-gcc` 6.3.1 (`-Os -flto`) + CuTest via `./docker-build.sh`, bumps only `SW_REVISION_BLD := 2` (`Makefile:97`), and excludes `nrf51sdk_7.2/`, `ble_cps.c`, `ctf_offset.c`, FTMS, and `emotion_test/makefile`. |
| TDD order & vertical slice | PASS | Clean single-capability vertical slice in `Task 1 (RED)` -> `Task 2 (GREEN)` -> `Task 3 (REFACTOR & VERIFY)` order; target-hardware E2E limitation explicitly noted. |

## Findings
*None.* (`0` `PLAN` defects, `0` `SPEC` defects.)

## Non-Blocking Notes for Engineer Execution
1. **Do not run `./docker-build.sh clean` before comparing against `2.1.1`:** `Makefile.posix:10` deletes all of `_build/`, including `IRT_V2_REV_A1_C_2_1_1.{bin,Map}`. Because `ble_ant.d:95`, `main.d:68`, and `ant_bike_speed.d:56` all transitively depend on `libraries/battery.h`, editing `battery.h` triggers recompilation of all three files that embed `SW_REVISION*` / `SW_REVISION_BLD` while keeping the `2.1.1` artifacts on disk. Confirm those three `.o` timestamps update during `./docker-build.sh` so the built `2.1.2` binary does not carry stale `SW_REVISION_BLD = 1` bytes.
2. **Non-LTO grep pattern breadth:** The regex `__aeabi_(ddiv|dsub|dadd|dmul|dcmp|d2|ui2d|i2d)` in `plan.md:54` misses `__aeabi_cdcmp*`/`__aeabi_cdrcmp*` if a double comparison ever existed in isolation; it catches everything `battery.c` emits in `2.1.1` (`d2uiz`, `ddiv`, `ui2d`), and can optionally include `cdcmp|cdrcmp`.
3. **Printing attributing lines on residual `df*`:** If `len(refs) > 0` for any of the 9 objects in the `.Map` script (`plan.md:39-40`), print `refs` (not only `len(refs)`) to capture the attributing module for `AC-05`.
4. **Red Gate failure mode:** Under Debian Bookworm `gcc` with `-std=gnu99`, Task 1's Red Gate may emit an implicit-declaration warning and fail at link time (`undefined reference to 'ADC_RESULT_IN_MILLI_VOLTS'`) rather than pure compile time — still a valid `RED` failure.
5. **Test assertions:** Verify `test_adc_mv_boundary_and_rounding` checks `55u -> 1935u` (confirmed: `((55 * 1200) / 255) * 3 = 774`, `(774 * 5) / 2 = 1935`), and ensure `test_battery.c` compiles cleanly with `-Wall` without unused-variable warnings.

## Conclusion
`plan.md` passes all `audit_plan` checks (`112` lines, 100% RTM coverage, live-verified host-test seam and verification commands, strict scope exclusions, and clean `RED -> GREEN -> REFACTOR & VERIFY` order). Cleared to proceed to TDD implementation.
