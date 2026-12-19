# Spec Audit: battery-no-double - slice-01-battery-integer-mv

**Overall: PASS** (re-audit after `product_owner` resolved `[SPEC-1]`, `[SPEC-2]`, `[SPEC-3]`, and advisory notes; 0 remaining defects)

* **Audited artifacts:**
  * [backlog.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/backlog.md) (`30` lines)
  * [spec.md](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md) (`61` lines)
* **Verified reference sources:**
  * [AGENTS.md](file:///home/delormej/dev/inside-ride/irt/firmware/AGENTS.md)
  * [battery.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/battery.c)
  * [battery.h](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/battery.h)
  * [ctf_offset.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/ctf_offset.c)
  * [Makefile](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/Makefile)
  * [IRT_V2_REV_A1_C_2_1_1.Map](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map)
  * [IRT_V2_REV_A1_C_2_1_1.bin](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.bin)
  * [BLE_FTMS_IMPLEMENTATION_PLAN.md](file:///home/delormej/dev/inside-ride/irt/BLE_FTMS_IMPLEMENTATION_PLAN.md)
  * [docker-build.sh](file:///home/delormej/dev/inside-ride/irt/firmware/docker-build.sh)
  * [plans/audit/.gitignore](file:///home/delormej/dev/inside-ride/irt/firmware/plans/audit/.gitignore) (confirmed contents: `*`)

## Check Summary

| Check | Status | Evidence |
|---|---|---|
| Backlog coverage & vertical slice | PASS | Single-capability vertical slice `slice-01-battery-integer-mv` covers 100% of goal scope with no orphans or horizontal splits (`backlog.md:1-30`). |
| Baseline metrics vs `.bin` & `.Map` | PASS | `.bin` = `46,276 B` (`stat`), `.text` `0xB378` + `.ARM.exidx` `0x8` + `.data` `0x144` = `46,276 B`; DFU ceiling `0x3AC00 - 0x1D000 = 121,856 B`; free flash `75,580 B`; free RAM `__StackLimit - __HeapLimit = 0x20003780 - 0x20003468 = 792 B`; 9 `libgcc.a` double-precision objects total `4,196 B` (`_fixunsdfsi.o` 60 + `divdf3.o` 1640/64 + `subdf3.o` 1580 + `fixdfsi.o` 104 + `floatunsidf.o` 112 + `_arm_cmpdf2.o` 124 + `eqdf2.o` 116 + `gedf2.o` 200 + `ledf2.o` 196). No other `df*` objects are linked. |
| Exact integer arithmetic & overflow (`0..255`) | PASS | Python exhaustive check over `0..255`: `adc * 1200` in `0..306,000` (exceeds `uint16_t` starting at `adc = 55`: `64,800` -> `66,000`), `t = ((adc * 1200) / 255) * 3` in `0..3,600` (always a multiple of 3), `t * 5` in `0..18,000`, `(t * 5) / 2` in `0..9,000`. Boundaries `0->0`, `1->30`, `2->67`, `238->8400`, `255->9000` match. `EC-02` verified: `12 / double(0.4) = 29.99999999999999833466...`, `nextafter(30.0, 0.0) = 29.99999999999999644729...`, `0` differences vs IEEE-754 `double` and `float` across `0..255`. |
| Macro specification & type safety (`INV-01`, `AC-01`, `EC-01`, `EC-05`) | PASS | `INV-01` (`spec.md:16`) and `AC-01` (`spec.md:40`) verified balanced as a single outer-parenthesized group (`min_depth=0`, depth never hits `0` before final `)`), casting `ADC_VALUE` to `uint32_t` with `255u`, `5u`, `2u` so all arithmetic executes in unsigned 32-bit without editing `battery.c:21-22`. `2 * ADC_RESULT_IN_MILLI_VOLTS(2) == 134u` and `1000 / ADC_RESULT_IN_MILLI_VOLTS(2) == 14u` verified. `EC-05` distinguishes parenthesizing (precedence) from single occurrence (side-effect safety). |
| Completeness & testability (`INV-`, `AC-`, `EC-`, `C-`) | PASS | `AC-02` (`spec.md:41`) covers `INV-04` preservation and LTO non-LTO fallback check; `AC-04`/`AC-05` (`spec.md:43-44`) explicitly cover all 9 `libgcc.a` double-precision objects from `INV-05` (including `_fixunsdfsi.o`, `fixdfsi.o`, `floatunsidf.o`). |
| Scope & exclusions (`nrf51sdk_7.2/`, `ble_cps.c`, `ctf_offset.c`, FTMS) | PASS | Excluded cleanly in `backlog.md:14-21` and `spec.md:55-56` (`C-01`, `C-02`, `AC-05`, `EC-04`). |
| Versioning, RAM, `APP_ERROR_CHECK`, Docker constraints | PASS | `2.1.1 -> 2.1.2` (`SW_REVISION_BLD`), `__StackLimit - __HeapLimit >= 792 B`, no `APP_ERROR_CHECK` changes, `./docker-build.sh` / `./docker-build.sh test` captured in `C-04`..`C-07` (`spec.md:58-61`). |
| Provenance & IDs | PASS | `INV-01` (`battery.c:21-22,45-47`), `INV-03` (`battery.c:35-47`), and `INV-06` (`Makefile:95-102,121-131,140-141`) all verified line-for-line. IDs (`INV-01`..`INV-07`, `AC-01`..`AC-05`, `EC-01`..`EC-06`, `C-01`..`C-07`) are unique and stable; all 8 relative links resolve. |
| `spec.md` length (`<= 300` lines) | PASS | `61` lines. |

## Prior Defect Resolution

* **`[SPEC-1]` (RESOLVED):** `INV-01` ([spec.md:16](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L16)) wraps the full expression in outer parentheses with explicit `(* 5u) / 2u` grouping; `AC-01` ([spec.md:40](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L40)) adds precedence assertions (`134u`, `14u`); `EC-05` ([spec.md:51](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L51)) separates parenthesizing from single evaluation.
* **`[SPEC-2]` (RESOLVED):** `INV-01` ([spec.md:16](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L16)) uses `(((((((uint32_t)(ADC_VALUE)) * ADC_REF_VOLTAGE_IN_MILLIVOLTS) / 255u) * ADC_PRE_SCALING_COMPENSATION) * 5u) / 2u)`; `AC-01` ([spec.md:40](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L40)) matches exactly across `uint8_t`, signed `int`, and `uint32_t` inputs; `EC-01` ([spec.md:47](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L47)) accurately explains the unsuffixed `int` macros at `battery.c:21-22`.
* **`[SPEC-3]` (RESOLVED):** `INV-06` ([spec.md:32](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L32)) cites `firmware/emotion/Makefile:95-102,121-131,140-141` (confirmed: `SW_REVISION_*` + `CFLAGS`, `PROJECT_NAME`, `package:`); `INV-03` ([spec.md:29](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L29)) cites `battery.c:35-47`.
* **Advisory notes 1 & 2 (RESOLVED):** `AC-02`, `AC-04`, and `AC-05` ([spec.md:41-44](file:///home/delormej/dev/inside-ride/irt/firmware/plans/active/battery-no-double/slice-01-battery-integer-mv/spec.md#L41-L44)) now cover `INV-04` diff preservation, LTO `.ltrans` attribution fallback, and all 9 `INV-05` `libgcc.a` double-precision objects.

## Remaining Notes for `plan.md` (Non-Blocking)
1. **Host-test seam:** `ADC_RESULT_IN_MILLI_VOLTS` currently resides inside [battery.c](file:///home/delormej/dev/inside-ride/irt/firmware/emotion/libraries/battery.c#L45-L47), which includes Nordic SDK headers and is not compiled in [emotion_test/makefile](file:///home/delormej/dev/inside-ride/irt/firmware/emotion_test/makefile). `plan.md` should define a clean SDK-free exposure seam (e.g., via `battery.h` / pure header) so `AC-01` tests the real production macro without duplicating it.
2. **Untouched double literals:** `firmware/emotion/main.c:883` (`1024.0 * temp`) and `firmware/emotion/libraries/ctf_offset.c:65,70` (`<= 4.0`) do not link `muldf3`/`gedf2`/`ledf2` in baseline `2.1.1`; `AC-05`/`EC-04` cover reporting without editing if any residual appears.

## Conclusion
`backlog.md` and `spec.md` pass all `audit_spec` checks with zero remaining `BACKLOG` or `SPEC` defects. Cleared to proceed to `plan.md` authoring.
