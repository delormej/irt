# Goal Backlog: `battery-no-double`

## Goal & Guardrails

* **Goal Summary:** Remove the accidental double-precision literal (`/ 0.4`) in `ADC_RESULT_IN_MILLI_VOLTS` in `firmware/emotion/libraries/battery.c` by replacing it with exact integer arithmetic (`* 5u / 2u`), reclaiming the avoidable `libgcc.a` double-precision soft-float flash footprint identified in the BLE FTMS flash investigation, and ship the change as point release **`2.1.2`** (`2.1.1` -> `2.1.2`).
* **Baseline Metrics (`2.1.1`):** Measured from `firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.bin` and `firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map` (see `BLE_FTMS_IMPLEMENTATION_PLAN.md` Sections 3–4):
  * `.bin` size: **46,276 B** (single-bank DFU safe ceiling: **121,856 B** / 119 KB; free flash: **75,580 B**)
  * Free application RAM (`__StackLimit - __HeapLimit`): `0x20003780 - 0x20003468` = **792 B**
  * `libgcc.a` double-precision `.text` + `.rodata`: **4,196 B** across 9 objects (`_fixunsdfsi.o`, `divdf3.o`, `subdf3.o`, `fixdfsi.o`, `floatunsidf.o`, `_arm_cmpdf2.o`, `eqdf2.o`, `gedf2.o`, `ledf2.o`)
* **Target Tech Stack:** Embedded C on Nordic `nRF51422_xxAA` (ARM Cortex-M0, 256 KB Flash, 16 KB RAM), S310 v2.0.1 SoftDevice, nRF51 SDK 7.2, `arm-none-eabi-gcc` 6.3.1 (`-Os -flto`), and host-side CuTest (`emotion_test/`, native `gcc`).
* **Canonical Build & Test Commands** (run from `firmware/`; prefix with `DOCKER_CMD="sudo docker"` if required by host):
  * Host unit tests (CuTest): `./docker-build.sh test`
  * Release firmware + DFU `.zip` (`make package` in `emotion/`): `./docker-build.sh`
* **Forbidden / Out-of-Scope Paths:**
  * `firmware/nrf51sdk_7.2/` — vendored SDK and SoftDevice; **must not be modified**.
  * `firmware/emotion/services/ble_cps.c` — pre-existing bugs noted in `BLE_FTMS_IMPLEMENTATION_PLAN.md` Section 6 are out of scope.
  * `firmware/emotion/libraries/ctf_offset.c` — lines `65` and `70` contain `4.0` double literals; **explicitly excluded** as a separate follow-up (if any `df2`/`df3` symbols remain from it or any other out-of-scope file, report them rather than editing).
  * All BLE FTMS (`0x1826`) service implementation, advertising, and connection-interval changes (`BLE_FTMS_IMPLEMENTATION_PLAN.md` Section 5).
* **Overarching Constraints (carried into Slice `spec.md` as `C-01`..`C-07`):**
  * **C-01 (No SDK edits):** Do not modify any file under `firmware/nrf51sdk_7.2/`.
  * **C-02 (Strict scope exclusion):** Do not modify `ble_cps.c`, `ctf_offset.c`, or add any FTMS functionality.
  * **C-03 (Preserve `battery_status()` behavior):** Do not change `battery_status()` voltage thresholds, `float` math (`1000.0f`), or status mapping in `battery.c` (nor `battery_result_handler()` logging/callback behavior).
  * **C-04 (Point-release versioning):** Bump `SW_REVISION_BLD` from `1` to `2` in `firmware/emotion/Makefile` (leaving `SW_REVISION_MAJ := 2` and `SW_REVISION_MIN := 1`) for release `2.1.2`.
  * **C-05 (Docker build & test discipline):** Execute all host unit tests and firmware builds exclusively through `./docker-build.sh test` and `./docker-build.sh` from `firmware/`.
  * **C-06 (No heap/RAM growth):** Do not introduce new heap allocations, static buffers, or RAM growth; verify `__StackLimit - __HeapLimit` in `IRT_V2_REV_A1_C_2_1_2.Map` is at least the `2.1.1` baseline (`792 B`).
  * **C-07 (No `APP_ERROR_CHECK` changes):** Do not modify existing `APP_ERROR_CHECK()` usage or error-handling semantics.

## Ordered Vertical-Slice Checklist

- [x] **slice-01-battery-integer-mv:** Replace `/ 0.4` double-precision literal in `battery.c` `ADC_RESULT_IN_MILLI_VOLTS` with exact integer arithmetic (`* 5u / 2u`), bump firmware point release to `2.1.2`, verify millivolt conversion via host CuTest (`./docker-build.sh test`), and measure `.bin` / `.Map` (`df2`/`df3`) / RAM headroom via release build (`./docker-build.sh`). (`firmware/emotion/libraries/battery.c`, `firmware/emotion/libraries/battery.h`, `firmware/emotion/Makefile`, `firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map`, `BLE_FTMS_IMPLEMENTATION_PLAN.md`)
