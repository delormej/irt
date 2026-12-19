# Spec: battery-no-double - slice-01-battery-integer-mv

## Capability & References
* **Capability:** Eliminate double-precision soft-float code contributed by `battery.c`'s `ADC_RESULT_IN_MILLI_VOLTS` macro using exact integer arithmetic (`* 5u / 2u`), ship as point release `2.1.2`, verify full 8-bit ADC conversion behavior via host CuTest, and report exact before/after flash, `df2`/`df3` symbol, and RAM headroom measurements from the release build artifacts.
* **References:**
  * [`backlog.md`](../backlog.md)
  * [`firmware/AGENTS.md`](../../../../AGENTS.md)
  * [`firmware/emotion/libraries/battery.c`](../../../../emotion/libraries/battery.c) (`ADC_RESULT_IN_MILLI_VOLTS`, `battery_result_handler`, `battery_status`)
  * [`firmware/emotion/libraries/battery.h`](../../../../emotion/libraries/battery.h)
  * [`firmware/emotion/Makefile`](../../../../emotion/Makefile) (`SW_REVISION_MAJ`, `SW_REVISION_MIN`, `SW_REVISION_BLD`)
  * [`firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map`](../../../../emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map) (baseline)
  * [`firmware/emotion/libraries/ctf_offset.c`](../../../../emotion/libraries/ctf_offset.c) (out-of-scope reference: lines 65, 70)
  * [`BLE_FTMS_IMPLEMENTATION_PLAN.md`](../../../../../BLE_FTMS_IMPLEMENTATION_PLAN.md) (Sections 3, 4, 7 Phase 1 Step 1)

## Domain Invariants
* **INV-01 (Exact integer conversion):** `ADC_RESULT_IN_MILLI_VOLTS(ADC_VALUE)` computes `(((((((uint32_t)(ADC_VALUE)) * ADC_REF_VOLTAGE_IN_MILLIVOLTS) / 255u) * ADC_PRE_SCALING_COMPENSATION) * 5u) / 2u)` (outer parentheses wrapping the full macro expression, `ADC_VALUE` evaluated once, and explicit `uint32_t` promotion so every operand and subexpression executes in unsigned 32-bit arithmetic with no floating-point or double-precision literals, without requiring edits to `battery.c:21-22`), replacing the un-suffixed `/ 0.4` double literal. (Source: `firmware/emotion/libraries/battery.c:21-22,45-47`; `BLE_FTMS_IMPLEMENTATION_PLAN.md#4`; user request)
* **INV-02 (Zero overflow across 8-bit ADC domain):** For every valid 8-bit ADC result (`ADC_CONFIG_RES_8bit`, `0..255`), all intermediate and final values remain within bounds without signed/unsigned wraparound or overflow:
  * `adc * 1200u` in `0..306,000` (fits in `uint32_t`; exceeds `uint16_t` when `adc >= 55`).
  * `t = ((adc * 1200u) / 255u) * 3u` in `0..3,600` (always a multiple of `3`).
  * `t * 5u` in `0..18,000` (fits in `uint16_t` and `uint32_t`).
  * Final result `(t * 5u) / 2u` in `0..9,000` mV (fits in `uint16_t` `batt_lvl_in_milli_volts`).
  (Source: `firmware/emotion/libraries/battery.c` `ADC_RESULT_IN_MILLI_VOLTS`, `battery_result_handler`, `battery_init`)
* **INV-03 (Exact floor semantics and boundary values):** For every `adc` in `0..255`, the conversion produces the exact mathematical floor of `t / (2/5) = (t * 5) / 2`, including:
  * `adc = 0` -> `t = 0` -> `0 mV`
  * `adc = 1` -> `t = 12` -> `30 mV` (see `EC-02` for IEEE-754 double vs exact-rational note)
  * `adc = 2` -> `t = 27` -> `67 mV` (odd `t`; floor of `67.5`)
  * `adc = 238` -> `t = 3360` -> `8400 mV` (nominal fully charged 8.4 V battery per macro doc comment)
  * `adc = 255` -> `t = 3600` -> `9000 mV` (8-bit full scale)
  (Source: `firmware/emotion/libraries/battery.c:35-47`; user request)
* **INV-04 (Preserve downstream battery handling):** `battery_result_handler()` continues to invoke `BY_LOG` and `m_on_battery_result(batt_lvl_in_milli_volts)` when non-NULL, and `battery_status()` continues to compute `coarse_volt`, `fractional_volt`, `operating_time`, `resolution`, and `status` thresholds (`> 7900`, `> 7600`, `> 7300`, `> 6800`, `else`) unchanged using its existing `float` (`1000.0f`) calculation. (Source: `firmware/emotion/libraries/battery.c` `battery_result_handler`, `battery_status`; user request)
* **INV-05 (Eliminate `battery.c` double-precision soft-float contribution):** `battery.c` emits zero references to `libgcc.a` double-precision soft-float helpers (`__aeabi_ddiv`, `__aeabi_ui2d`, `__aeabi_d2uiz`, `divdf3.o`, `subdf3.o`, `fixdfsi.o`, `_fixunsdfsi.o`, `floatunsidf.o`, `_arm_cmpdf2.o`, `eqdf2.o`, `gedf2.o`, `ledf2.o`). (Source: `firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map`; `BLE_FTMS_IMPLEMENTATION_PLAN.md#4`; user request)
* **INV-06 (Point-release version `2.1.2`):** `firmware/emotion/Makefile` sets `SW_REVISION_MAJ := 2`, `SW_REVISION_MIN := 1`, and `SW_REVISION_BLD := 2`, generating release artifacts named for `IRT_V2_REV_A1_C_2_1_2` (`.bin`, `.Map`, `.zip`). (Source: `firmware/emotion/Makefile:95-102,121-131,140-141`; `firmware/AGENTS.md`; user request)
* **INV-07 (Measured before/after size and headroom report):** Release verification records exact before (`2.1.1`) vs after (`2.1.2`) figures for:
  * `.bin` size (baseline: `46,276 B`, ceiling: `121,856 B`).
  * `libgcc.a` `df2`/`df3`/double-precision objects remaining in `.Map` (baseline: 9 objects totaling `4,196 B` `.text` + `.rodata`).
  * Free application RAM `__StackLimit - __HeapLimit` (baseline: `0x20003780 - 0x20003468 = 792 B`).
  (Source: `firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map`; `firmware/AGENTS.md`; `BLE_FTMS_IMPLEMENTATION_PLAN.md#3-4`; user request)

## Acceptance Criteria
* **AC-01 (Exhaustive 8-bit conversion verified via host CuTest):** **Given** the host CuTest test suite executed via `./docker-build.sh test` from `firmware/`, **When** `ADC_RESULT_IN_MILLI_VOLTS` is evaluated across every integer input `adc` in `0..255` (covering `uint8_t`, signed `int`, and `uint32_t` argument types), **Then** all tests pass, every input matches `(((((((uint32_t)(adc)) * 1200) / 255u) * 3) * 5u) / 2u)` with zero overflow, explicit boundary checks pass for `adc = 0 -> 0`, `adc = 1 -> 30`, `adc = 2 -> 67`, `adc = 238 -> 8400`, and `adc = 255 -> 9000`, and outer-parenthesis precedence checks pass (`2 * ADC_RESULT_IN_MILLI_VOLTS(2) == 134u`, `1000 / ADC_RESULT_IN_MILLI_VOLTS(2) == 14u`).
* **AC-02 (No double-precision division in `battery.c`; downstream behavior preserved):** **Given** `firmware/emotion/libraries/battery.c`, **When** inspected (diff review) and compiled for release, **Then** `ADC_RESULT_IN_MILLI_VOLTS` contains no `/ 0.4` or other double literal, `battery.c` contributes zero of the 9 `libgcc.a` double-precision objects listed in `INV-05` (proven from `.Map` alone if all 9 disappear; otherwise verified directly on `battery.c` non-LTO object symbols, since `-Os -flto` attributes callers to a temporary `.ltrans` object in the `2.1.1` `.Map`), and `battery_status()` and `battery_result_handler()` remain unchanged per `INV-04`.
* **AC-03 (Point-release `2.1.2` build succeeds):** **Given** `SW_REVISION_BLD := 2` in `firmware/emotion/Makefile`, **When** `./docker-build.sh` runs from `firmware/`, **Then** the release build and DFU packaging succeed cleanly and emit `IRT_V2_REV_A1_C_2_1_2.bin`, `IRT_V2_REV_A1_C_2_1_2.Map`, and the `2.1.2` DFU `.zip` well below the `121,856 B` single-bank DFU ceiling.
* **AC-04 (Before/after footprint & RAM metrics recorded):** **Given** the built `IRT_V2_REV_A1_C_2_1_2.bin` and `IRT_V2_REV_A1_C_2_1_2.Map`, **When** compared against the `2.1.1` baseline (`46,276 B` `.bin`, `4,196 B` across all 9 `libgcc.a` double-precision objects in `INV-05`, `792 B` free RAM), **Then** the exact byte deltas for `.bin`, each remaining `libgcc.a` double-precision object from `INV-05` (expected `0 B` total if no other file references them), and `__StackLimit - __HeapLimit` (`>= 792 B`) are reported.
* **AC-05 (Out-of-scope residual reporting):** **Given** `IRT_V2_REV_A1_C_2_1_2.Map` after removing `/ 0.4` from `battery.c`, **When** any of the 9 `libgcc.a` double-precision objects in `INV-05` (including `df2`/`df3` and conversion helpers `_fixunsdfsi.o`, `fixdfsi.o`, `floatunsidf.o`) remains linked from an out-of-scope source file (such as `ctf_offset.c:65,70`), **Then** the remaining symbols, byte sizes, and attributing module are explicitly reported without editing the out-of-scope file.

## Edge Cases
* **EC-01 (Intermediate 16-bit overflow and signed inner arithmetic if unpromoted):** For `adc >= 55`, `adc * 1200` exceeds `65,535` (max `306,000` at `adc = 255`). Because `ADC_REF_VOLTAGE_IN_MILLIVOLTS` (`1200`, `battery.c:21`) and `ADC_PRE_SCALING_COMPENSATION` (`3`, `battery.c:22`) are unsuffixed `int` literals, casting `ADC_VALUE` to `uint32_t` and using unsigned literals (`255u`, `5u`, `2u`) guarantees every subexpression executes in at least 32-bit unsigned arithmetic for `uint8_t`, `uint16_t`, and signed `int` inputs without requiring edits to `battery.c:21-22`.
* **EC-02 (`adc = 1`, `t = 12` rounding discrepancy check):** At `adc = 1`, `t = ((1 * 1200) / 255) * 3 = 12`. Exact integer math `(12 * 5u) / 2u` yields `30`. Note that exact rational `12 / double(0.4) = 29.99999999999999833...` would floor to `29` (the adjacent double below `30.0` is `29.999999999999996`), whereas standard IEEE-754 round-to-nearest-even division `(double)12 / 0.4` rounds to `30.0` (`30` on truncation). Verified across all `0..255` inputs against both IEEE-754 `double` (`(double)t / 0.4`) and `float` (`(float)t / 0.4f`): `0` differences; host tests must assert the exact integer result (`30` for `adc = 1`) and check all `0..255` values explicitly.
* **EC-03 (Odd `t` truncation):** Whenever `((adc * 1200) / 255)` is odd, `t = 3 * k` is odd (e.g., `adc = 2`, `t = 27`), so `t * 5 / 2` ends in `.5` and truncates toward zero to the exact integer floor (`67`, not `68`).
* **EC-04 (Remaining `df2`/`df3` from out-of-scope files):** `firmware/emotion/libraries/ctf_offset.c` lines `65` and `70` contain `4.0` double literals (loaded during LTO per baseline `.Map`, though `ctf_offset.c` did not pull in `adddf3`/`extendsfdf2` in `2.1.1`). If any `df2`/`df3` symbol persists in `IRT_V2_REV_A1_C_2_1_2.Map` from `ctf_offset.c` or another untouched file, report it as an out-of-scope follow-up and do **not** edit that file.
* **EC-05 (Macro argument precedence / single evaluation):** Callers may pass an expression or variable (e.g., `adc_result` of type `uint32_t`, or a `uint8_t`/`int` value in tests) and embed the macro inside higher- or equal-precedence expressions. Wrapping both `ADC_VALUE` and the full macro body in parentheses protects operator precedence (e.g., `2 * ADC_RESULT_IN_MILLI_VOLTS(2) == 134u`, `1000 / ADC_RESULT_IN_MILLI_VOLTS(2) == 14u`), while referencing `ADC_VALUE` exactly once prevents multiple evaluation of side-effecting arguments.
* **EC-06 (`adc = 0` lower bound and `adc = 255` upper bound):** Minimum and maximum 8-bit hardware ADC readings map cleanly to `0 mV` and `9000 mV` without underflow, divide-by-zero, or overflow of `uint16_t batt_lvl_in_milli_volts`.

## Constraints
* **C-01:** Do not modify any file under `firmware/nrf51sdk_7.2/`.
* **C-02:** Do not modify `firmware/emotion/services/ble_cps.c`, `firmware/emotion/libraries/ctf_offset.c`, or introduce BLE FTMS (`0x1826`) changes.
* **C-03:** Preserve `battery_status()` behavior (existing thresholds, `float` `1000.0f` math, and return structure) and `battery_result_handler()` logging/callback behavior.
* **C-04:** Bump `SW_REVISION_BLD` from `1` to `2` in `firmware/emotion/Makefile` (keep `SW_REVISION_MAJ := 2`, `SW_REVISION_MIN := 1`).
* **C-05:** Run host unit tests via `./docker-build.sh test` and release build/packaging via `./docker-build.sh` from `firmware/` (prefix with `DOCKER_CMD="sudo docker"` if required).
* **C-06:** Zero heap or static RAM growth (`__StackLimit - __HeapLimit >= 792 B` in `IRT_V2_REV_A1_C_2_1_2.Map`).
* **C-07:** Do not modify existing `APP_ERROR_CHECK()` calls or error-handling behavior.
