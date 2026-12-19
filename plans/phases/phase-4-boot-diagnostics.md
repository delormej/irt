# Phase 4 Technical Implementation Plan — Crash, Reboot & Error Diagnostic Telemetry (Page `0xF4`)

**Status:** ✅ Complete & Audited `PASS` (`v2.0.1`, promoted ahead of Phase 5 Ride & Phase 6 Spin-Down)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware:** Inside Ride e-Motion `v2.0.1` (`IRT_V2_REV_A1_C_2_0_1`)  
**Target Client:** `irt_pwa`

---

## 1. Verified `.NoInit` Linker, Startup, Bootloader & SDK Analysis

### 1.1 Linker & Memory Map Verification (nRF51422 / S310 v2.0.1)
Verified directly against `irt/firmware/nrf51sdk_7.2/toolchain/gcc/gcc_nrf51_s310_xxaa.ld`, `gcc_nrf51_common.ld`, `gcc_startup_nrf51.s`, `irt/firmware/bootloader_v2/gcc_s310_xxaa_bootloader.ld`, `bootloader_v2/main.c`, and live `irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_0_0.Map`:

- **Reserved `RAM2` region exists in BOTH application and bootloader linker scripts:**
  - `RAM  (rwx)`: `ORIGIN = 0x20002400, LENGTH = 0x1B80` (`__StackTop = 0x20003F80`)
  - `RAM2 (rwx)`: `ORIGIN = 0x20003F80, LENGTH = 0x80` (128 B reserved for `.NoInit`)
  - Because Cortex-M0 uses a full-descending stack (SP decrements before store: `0x20003F7C`, `0x20003F78`, …), neither the bootloader stack nor the application stack ever writes into `0x20003F80..0x20003FFF`.
- **Startup code does NOT zero `.NoInit`:**
  - `gcc_startup_nrf51.s` powers on all RAM banks (`RAMON`/`RAMONB` ONMODE), copies `.data` (`[__data_start__, __data_end__]` = `0x20002400..0x2000254C`), calls `SystemInit`, then jumps to `_start` (`crt0.o`), which zeroes only `[__bss_start__, __bss_end__]` (`0x2000254C..0x200031DC`).
  - Live `v2.0.0` map confirms `.NoInit` sits at `0x20003F80` (size `0x4`: `m_battery_start_ticks` only; `124 B` free in `RAM2`).
  - Live `v2.0.0` RAM headroom: `__StackLimit (0x20003780) - __HeapLimit (0x200033E0) = 0x3A0 = 928 B` (requirement: `>= 850 B`).
- **Required Linker Hardening (`irt/firmware/nrf51sdk_7.2/toolchain/gcc/gcc_nrf51_s310_xxaa.ld`):**
  - Currently `.NoInit 0x20003F80 (NOLOAD) { } >RAM2` has an **empty body**, relying on GNU `ld`'s implicit orphan-section exact-name matching. Under `-fdata-sections -flto -Wl,--gc-sections`, any sub-section (`.NoInit.*`) would miss the empty rule and alignment is unguarded.
  - **Fix:** Replace lines 16–18 of `gcc_nrf51_s310_xxaa.ld` with:
    ```ld
      .NoInit 0x20003F80 (NOLOAD):
      {
        . = ALIGN(4);
        *(.NoInit)
        *(.NoInit.*)
        . = ALIGN(4);
      } >RAM2
    ```
  - Post-build map check: verify `.NoInit` is `NOLOAD` at `0x20003F80`, contains both `m_battery_start_ticks` and `m_boot_diag`, total size `0x14` (`20 B <= 0x80`).

### 1.2 nRF51 Reset, RAM Retention & Bootloader Subtleties
- **System ON resets (`SREQ`, `RESETPIN`, `DOG`, `LOCKUP`):** VDD stays on and `RAM2` survives intact -> `magic == 0x49525442UL` holds -> `boot_count` increments (`2..255`) and fault context survives into the next boot.
- **System OFF wake (`OFF` / `LPCOMP` / `DIF`) & cold power-on (POR/BOR):** `RAMON.OFFRAM*` is not enabled during System OFF, so `RAM2` is not retained across deep sleep -> `magic` is invalid -> `boot_count` cleanly initializes to `1`, while `NRF_POWER->RESETREAS` still accurately reports `OFF` (`0x10`) or `POR` (`0x00`).
- **Bootloader `GPREGRET` & `RESETREAS` preservation:** Verified in `bootloader_v2/main.c` lines 166–171: bootloader clears `NRF_POWER->GPREGRET` **only** when `GPREGRET == 1` (`IRT_GPREG_DFU`), leaving `IRT_GPREG_ERROR (0x02)` and `NRF_POWER->RESETREAS` untouched for the application.
- **Clearing `NRF_POWER->RESETREAS` on nRF51:** `RESETREAS` is cumulative across resets and cleared by **writing `1` to each set bit** (`NRF_POWER->RESETREAS = reason;`). Always read `RESETREAS` and `GPREGRET` **before** clearing either register, and **before** the WDT `SYSTEMOFF` branch in `check_reset_reason()`.
- **CRITICAL SDK FINDING (`app_error.h` lines 41–53):**
  - `nrf51sdk_7.2/libraries/util/app_error.h` compiles `APP_ERROR_HANDLER(ERR_CODE)` to `app_error_handler((ERR_CODE), 0, 0)` unless `DEBUG` is defined!
  - Verified across the entire SDK, `emotion/`, and `emotion_test/` that `#ifdef DEBUG` is only referenced in `app_error.h` and `app_error.c` (and `app_error.c` is not compiled in `emotion/Makefile`, because `main.c` defines `app_error_handler()`).
  - **Required `irt/firmware/emotion/Makefile` updates:**
    1. Set `SW_REVISION_BLD := 1` (producing `2.0.1` / `IRT_V2_REV_A1_C_2_0_1`).
    2. Add `CFLAGS += -DDEBUG` (enables `__LINE__` and `__FILE__` in `APP_ERROR_CHECK` / `APP_ERROR_CHECK_BOOL` without enabling `ENABLE_DEBUG_LOG`, `ENABLE_DEBUG_ASSERT`, or UART; adds ~600 B `.rodata` in FLASH out of >100 KB free and **0 B RAM**).

---

## 2. Locked Byte-for-Byte ANT+ Page `0xF4` Wire Contract

Both Firmware (`C`) and PWA (`TypeScript`) **must** implement this exact 8-byte payload contract. All multi-byte fields are **little-endian**.

| Byte | Field | Type | Range / Units | Description |
| :---: | :--- | :--- | :--- | :--- |
| `0` | `DataPageNumber` | `uint8` | `0xF4` | `ANT_IRT_PAGE_DIAGNOSTICS` (`244`, ignored by Zwift/Garmin) |
| `1` | `boot_count` | `uint8` | `1..255` | Boot counter in `.NoInit`; `1` on cold boot / wake from System OFF, `+1` per warm reset, saturates at `255` |
| `2` | `reset_reason` | `uint8` | bitmask | Condensed `NRF_POWER->RESETREAS` + `APP_ERROR` flag (table below); `0x00` = cold POR/BOR |
| `3` | `last_error_code` LSB | `uint16` LE | `0..65535` | Low 16 bits of `error_code` from last `app_error_handler()` (`0x0000` if none since cold boot) |
| `4` | `last_error_code` MSB | `uint16` LE | `0..65535` | High byte of low 16 bits (`0xDEADBEEF` -> `0xBEEF` -> bytes `[0xEF, 0xBE]`) |
| `5` | `last_line_num` LSB | `uint16` LE | `0..65535` | `__LINE__` from last `app_error_handler()` (`0` if none since cold boot) |
| `6` | `last_line_num` MSB | `uint16` LE | `0..65535` | High byte of `last_line_num` |
| `7` | `uptime_s` | `uint8` | `0..255` s | Whole seconds since current boot, ticked from 4 Hz timer, **saturating at `255`** (`255` = `>= 255 s`) |

### Byte 2 (`reset_reason`) Exact Bit Mapping

| Bit | Mask | Firmware Constant | PWA Constant & Label | Hardware / Software Source |
| :---: | :---: | :--- | :--- | :--- |
| `0` | `0x01` | `BOOT_REASON_RESETPIN` | `RESETPIN` -> `'PIN'` | `NRF_POWER->RESETREAS` bit `0` (`POWER_RESETREAS_RESETPIN_Msk`) |
| `1` | `0x02` | `BOOT_REASON_DOG` | `DOG` -> `'WDT'` | `NRF_POWER->RESETREAS` bit `1` (`POWER_RESETREAS_DOG_Msk`) |
| `2` | `0x04` | `BOOT_REASON_SREQ` | `SREQ` -> `'SREQ'` | `NRF_POWER->RESETREAS` bit `2` (`POWER_RESETREAS_SREQ_Msk`) |
| `3` | `0x08` | `BOOT_REASON_LOCKUP` | `LOCKUP` -> `'LOCKUP'` | `NRF_POWER->RESETREAS` bit `3` (`POWER_RESETREAS_LOCKUP_Msk`) |
| `4` | `0x10` | `BOOT_REASON_OFF` | `OFF` -> `'OFF'` | `NRF_POWER->RESETREAS` bit `16` (`POWER_RESETREAS_OFF_Msk`) |
| `5` | `0x20` | `BOOT_REASON_LPCOMP` | `LPCOMP` -> `'LPCOMP'` | `NRF_POWER->RESETREAS` bit `17` (`POWER_RESETREAS_LPCOMP_Msk`) |
| `6` | `0x40` | `BOOT_REASON_DIF` | `DIF` -> `'DIF'` | `NRF_POWER->RESETREAS` bit `18` (`POWER_RESETREAS_DIF_Msk`) |
| `7` | `0x80` | `BOOT_REASON_APP_ERROR` | `APP_ERROR` -> `'APP_ERROR'` | `(raw_gpregret & 0x02) != 0 \|\| diag->pending_error != 0` |

* Condensation formula: `((uint8_t)(raw_resetreas & 0x0FUL)) | ((uint8_t)((raw_resetreas >> 12) & 0x70UL)) | (app_error ? 0x80u : 0x00u)`.
* When Byte 2 is `0x00`, PWA formats `resetReasons` as `['POR']`.
* Error-reset predicate (PWA `hasErrorReset`): `(resetReasonMask & (APP_ERROR | LOCKUP | DOG)) !== 0` (`0x8A`).

### Shared Golden Test Vectors (Verify Identically in CuTest & Vitest)
1. **Clean cold boot (POR, 12 s uptime):**  
   `[0xF4, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0C]`  
   -> `bootCount=1, resetReasonMask=0x00 (['POR']), hasErrorReset=false, lastErrorCode=0, lastLine=0, uptimeS=12, uptimeSaturated=false`
2. **`app_error_handler(0x0007, 502, "main.c")` + `NVIC_SystemReset()` (boot #2, 0 s uptime):**  
   `[0xF4, 0x02, 0x84, 0x07, 0x00, 0xF6, 0x01, 0x00]`  
   -> `bootCount=2, resetReasonMask=0x84 (['SREQ', 'APP_ERROR']), hasErrorReset=true, lastErrorCode=7, lastLine=502, uptimeS=0, uptimeSaturated=false`
3. **SoftDevice assert `DEAD_BEEF` (`0xDEADBEEF`, line `141`, saturated boot `255`, uptime `>= 255 s`, `SREQ|LOCKUP|APP_ERROR` = `0x8C`):**  
   `[0xF4, 0xFF, 0x8C, 0xEF, 0xBE, 0x8D, 0x00, 0xFF]`  
   -> `bootCount=255, resetReasonMask=0x8C (['SREQ', 'LOCKUP', 'APP_ERROR']), hasErrorReset=true, lastErrorCode=0xBEEF, lastLine=141, uptimeS=255, uptimeSaturated=true`

---

## 3. Firmware Design & File Changes (`irt/firmware/`)

### 3.1 New Pure Module: `emotion/libraries/boot_diag.h` & `boot_diag.c`
Zero SoftDevice or `nrf51.h` register dependencies so the exact production file compiles cleanly on host `gcc` in `emotion_test/`.

```c
#define BOOT_DIAG_MAGIC         0x49525442UL /* "IRTB" */
#define BOOT_DIAG_GPREG_ERROR   0x02UL       /* Matches IRT_GPREG_ERROR in main.c */
#define BOOT_DIAG_PAGE_NUMBER   0xF4u        /* Matches ANT_IRT_PAGE_DIAGNOSTICS */
#define BOOT_DIAG_MAX_UPTIME_S  255u

#define BOOT_REASON_RESETPIN    (1u << 0)
#define BOOT_REASON_DOG         (1u << 1)
#define BOOT_REASON_SREQ        (1u << 2)
#define BOOT_REASON_LOCKUP      (1u << 3)
#define BOOT_REASON_OFF         (1u << 4)
#define BOOT_REASON_LPCOMP      (1u << 5)
#define BOOT_REASON_DIF         (1u << 6)
#define BOOT_REASON_APP_ERROR   (1u << 7)

typedef struct {
    uint32_t magic;            /* 4 B: BOOT_DIAG_MAGIC when valid */
    uint32_t last_error_code;  /* 4 B: full 32-bit error code (low 16b sent on 0xF4) */
    uint16_t last_line_num;    /* 2 B: __LINE__ */
    uint16_t last_file_hash;   /* 2 B: 16-bit FNV-1a of basename(p_file_name) */
    uint8_t  boot_count;       /* 1 B: 1..255 saturating */
    uint8_t  reset_reason;     /* 1 B: condensed RESETREAS + APP_ERROR */
    uint8_t  pending_error;    /* 1 B: 1 when latched by app_error_handler() before reset */
    uint8_t  reserved;         /* 1 B: padding (total 16 B) */
} irt_boot_diag_t;
```

- **Storage in `boot_diag.c`:**
  ```c
  #if defined(__arm__) && !defined(UNIT_TEST)
  static irt_boot_diag_t m_boot_diag __attribute__((section(".NoInit")));
  #else
  static irt_boot_diag_t m_boot_diag;
  #endif
  static uint16_t m_uptime_4hz_ticks; /* Normal .bss (2 B); zeroed every boot */
  ```
- **RAM Footprint:**
  - `RAM2` (`.NoInit`): `16 B` (`4 B m_battery_start_ticks + 16 B m_boot_diag = 20 B / 128 B`).
  - Normal `RAM` (`.bss`): `2 B` (`m_uptime_4hz_ticks`, 4 B aligned). Total headroom stays `~924 B` (`>= 850 B`).
- **Public API (pure injectable core + firmware singleton wrappers):**
  - `uint8_t  boot_diag_condense_reason(uint32_t raw_resetreas, uint32_t raw_gpregret, bool pending_error);`
  - `uint16_t boot_diag_hash_filename(const char *file_name);` (strip path up to last `/` or `\`, compute FNV-1a 32-bit folded via XOR `(h >> 16) ^ (h & 0xFFFFu)`; returns `0` for `NULL`/empty).
  - `void boot_diag_on_boot(irt_boot_diag_t *diag, uint32_t raw_resetreas, uint32_t raw_gpregret);`
    - If `diag->magic != BOOT_DIAG_MAGIC`: zero-init fields, set `magic = BOOT_DIAG_MAGIC`, `boot_count = 1u`, `reset_reason = boot_diag_condense_reason(raw_resetreas, raw_gpregret, false)`.
    - Else (warm reset): increment `boot_count` saturating at `255u` (if `0`, set `1u`); compute `reset_reason = boot_diag_condense_reason(raw_resetreas, raw_gpregret, diag->pending_error != 0u)`; clear `diag->pending_error = 0u`; **preserve** `last_error_code`, `last_line_num`, `last_file_hash`.
  - `void boot_diag_latch_error(irt_boot_diag_t *diag, uint32_t error_code, uint32_t line_num, const char *file_name);`
    - Pure RAM writes only (safe in IRQ / disabled-IRQ / pre-SoftDevice context). If `diag->magic != BOOT_DIAG_MAGIC`, initialize `magic = BOOT_DIAG_MAGIC`, `boot_count = 1u`, `reset_reason = 0u`, `reserved = 0u`. Store `last_error_code = error_code`, `last_line_num = (uint16_t)(line_num > 0xFFFFu ? 0xFFFFu : line_num)`, `last_file_hash = boot_diag_hash_filename(file_name)`, `pending_error = 1u`.
  - `void boot_diag_encode_page_f4(const irt_boot_diag_t *diag, uint8_t uptime_s, uint8_t out_page[8]);`
  - Singleton wrappers used by `main.c` and `ant_fec.c`:
    - `void boot_diag_init(uint32_t raw_resetreas, uint32_t raw_gpregret);` (calls `boot_diag_on_boot(&m_boot_diag, ...)` and sets `m_uptime_4hz_ticks = 0u`).
    - `void boot_diag_record_error(uint32_t error_code, uint32_t line_num, const char *file_name);`
    - `void boot_diag_tick_4hz(void);` (if `m_uptime_4hz_ticks < (BOOT_DIAG_MAX_UPTIME_S * 4u)`, `m_uptime_4hz_ticks++`).
    - `uint8_t boot_diag_uptime_s(void);` (returns `(uint8_t)(m_uptime_4hz_ticks >> 2)`).
    - `const irt_boot_diag_t *boot_diag_get(void);`
    - `void boot_diag_fill_page_f4(uint8_t out_page[8]);`

### 3.2 `emotion/main.c` Wiring
1. `#include "boot_diag.h"`
2. **`app_error_handler(uint32_t error_code, uint32_t line_num, const uint8_t * p_file_name)`** (lines 150–190):
   - **FIRST** (before LED or any SoftDevice SVC call, so fault data is latched even if called from App High IRQ or pre-SoftDevice boot):
     ```c
     boot_diag_record_error(error_code, line_num, (const char *)p_file_name);
     ```
   - Call `led_set(LED_ERROR);`
   - Safely set `GPREGRET` and disable SoftDevice:
     ```c
     uint8_t sd_enabled = 0;
     if (sd_softdevice_is_enabled(&sd_enabled) == NRF_SUCCESS && sd_enabled)
     {
         (void)sd_power_gpregret_set(IRT_GPREG_ERROR);
         (void)sd_softdevice_disable();
     }
     __disable_irq();
     NRF_POWER->GPREGRET |= IRT_GPREG_ERROR;
     ```
   - Keep existing `#if defined(ENABLE_DEBUG_ASSERT)` block and release `nrf_delay_ms(1000); NVIC_SystemReset();`.
3. **`check_reset_reason()`** (lines 1649–1724):
   - Read BOTH `reason = NRF_POWER->RESETREAS;` and `gpreg = NRF_POWER->GPREGRET;` at the very top, **before** clearing either register or checking WDT `SYSTEMOFF`.
   - Call `boot_diag_init(reason, gpreg);`.
   - Keep `m_battery_start_ticks` logic, clear `NRF_POWER->RESETREAS = reason;` (write-1-to-clear), clear error bit `if (gpreg & IRT_GPREG_ERROR) { NRF_POWER->GPREGRET = gpreg & ~IRT_GPREG_ERROR; }` (note: also clear `GPREGRET` **before** WDT `SYSTEMOFF` or after, preserving existing WDT `SYSTEMOFF` path).
   - Log captured diagnostics via `LOG("[MAIN]:boot_diag count=%u reason=0x%.2x err=0x%.8lx line=%u file=0x%.4x\r\n", ...)` when `ENABLE_DEBUG_LOG` is active.
4. **`ant_4hz_timeout_handler()`** (line 472):
   - Call `boot_diag_tick_4hz();` once at the top of the handler (ticks monotonically at 4 Hz even while stopped or calibrating, unlike `elapsed_time`).

### 3.3 `emotion/ble_ant.h`, `libraries/fec_req_queue.c` & `services/ant_fec.c`
1. **`ble_ant.h` (line 33):** Add `#define ANT_IRT_PAGE_DIAGNOSTICS 0xF4 // Manufacturer specific page sending boot/error diagnostics.`
2. **`libraries/fec_req_queue.c` (`fec_req_page_is_supported`):** Add `case 0xF4u:` so Page `0x46` (`ANT_PAGE_REQUEST_DATA`) requests for `0xF4` are accepted.
3. **`services/ant_fec.c`:**
   - `#include "boot_diag.h"`
   - Add sender helper:
     ```c
     static uint32_t IRTDiagnosticsPage_Send(void)
     {
         uint8_t tx_buffer[TX_BUFFER_SIZE];
         boot_diag_fill_page_f4(tx_buffer);
         return sd_ant_broadcast_message_tx(ANT_FEC_TX_CHANNEL, TX_BUFFER_SIZE, tx_buffer);
     }
     ```
   - **On-demand (Page `0x46`):** In `dequeue_request()` switch, add:
     ```c
     case ANT_IRT_PAGE_DIAGNOSTICS:
         err_code = IRTDiagnosticsPage_Send();
         break;
     ```
   - **Immediate on boot:** In `ant_fec_tx_init()`, right after `fec_req_queue_init(&m_request_queue);`, enqueue 2 immediate broadcasts:
     ```c
     fec_req_queue_enqueue(&m_request_queue, ANT_IRT_PAGE_DIAGNOSTICS, 2u);
     ```
     (Uses 0 B extra RAM; transmits `0xF4` on the first two 4 Hz TX ticks after the channel opens.)
   - **Periodic superframe (~32.5 s):** In `ant_fec_tx_send()`, add `else if (count == 125)` -> `IRTDiagnosticsPage_Send();` right after `else if (count % 61 == 0)`.
     - Slot `125` (`125 % 4 == 1`) only replaces one of two consecutive Page `0x10` slots (`124` still sends Page `0x10`, `126` sends Page `0x19`, `127` sends Page `0xF1`, `128–129` send Page `0x51`), preserving all FE-C interleaving invariants.

---

## 4. Firmware Unit Test Plan (`irt/firmware/emotion_test/`)

1. **`emotion_test/makefile`:** Add `SOURCES += ../emotion/libraries/boot_diag.c`.
2. **`emotion_test/libraries/test_boot_diag.c`** (registered via `cu_getsuite_boot_diag()` in `emotion_test/test.c`):
   - `test_boot_diag_struct_size_16_bytes`: `sizeof(irt_boot_diag_t) == 16`.
   - `test_boot_diag_cold_boot_invalid_magic`: garbage RAM + `RESETREAS=0, GPREGRET=0` -> `magic == BOOT_DIAG_MAGIC`, `boot_count == 1`, `reset_reason == 0x00`, `last_error_code == 0`, `last_line_num == 0`, `last_file_hash == 0`.
   - `test_boot_diag_cold_boot_wake_from_off`: invalid magic + `RESETREAS = (1UL << 16)` (`OFF`) -> `boot_count == 1`, `reset_reason == BOOT_REASON_OFF (0x10)`.
   - `test_boot_diag_warm_reboot_increments_and_saturates`: valid magic -> `boot_count` increments `1 -> 2 -> ... -> 255 -> 255` (never wraps to `0`).
   - `test_boot_diag_condense_all_resetreas_bits`: verify each individual bit (`RESETPIN`, `DOG`, `SREQ`, `LOCKUP`, `OFF`, `LPCOMP`, `DIF`) and `APP_ERROR` (via `gpregret & 0x02` and via `pending_error == true`), plus combined mask `0xFF`.
   - `test_boot_diag_latch_error_and_preserve_across_reboots`: `boot_diag_latch_error(&d, 0x0007u, 502u, "/workspace/emotion/main.c")` -> warm boot with `SREQ` + `GPREG=0x02` -> `boot_count == 2`, `reset_reason == 0x84`, `last_error_code == 7`, `last_line_num == 502`, `last_file_hash != 0`, `pending_error == 0`; then a *second* warm boot with `RESETPIN` + `GPREG=0` -> `boot_count == 3`, `reset_reason == 0x01` (no false `APP_ERROR`), while `last_error_code == 7` and `last_line_num == 502` are **preserved**.
   - `test_boot_diag_file_hash_basename_independent`: `"main.c"`, `"/workspace/emotion/main.c"`, and `"C:\\src\\main.c"` produce the exact same non-zero hash; `NULL` / `""` produce `0`.
   - `test_boot_diag_uptime_4hz_ticks_and_saturation`: `boot_diag_init()` resets uptime to `0`; 3 ticks -> `0 s`, 4 ticks -> `1 s`, 48 ticks -> `12 s`, 1020 ticks -> `255 s`, 1500 ticks -> still `255 s`.
   - `test_boot_diag_encode_page_f4_golden_vectors`: exact byte-for-byte assertions for all 3 Shared Golden Test Vectors in Section 2.
3. **`emotion_test/libraries/test_fec_req_queue.c`:** Update `test_supported_pages_and_rejection` to include `0xF4u` (10 supported pages total) and confirm Page `0x46` request for `0xF4` enqueues cleanly.

---

## 5. PWA Implementation & Test Plan (`irt_pwa/`)

### 5.1 Protocol Decoder & Reboot Detector (`src/ant/irtProtocol.ts`)
- Add `IRT_DIAGNOSTICS: 0xf4` to `AntPage`.
- Export `BootResetReasonBit` (`RESETPIN: 0x01`, `DOG: 0x02`, `SREQ: 0x04`, `LOCKUP: 0x08`, `OFF: 0x10`, `LPCOMP: 0x20`, `DIF: 0x40`, `APP_ERROR: 0x80`).
- Export `BootDiagnostics` interface:
  ```ts
  export interface BootDiagnostics {
    bootCount: number;
    resetReasonMask: number;
    resetReasons: string[];
    hasErrorReset: boolean;
    lastErrorCode: number;
    lastLine: number;
    uptimeS: number;
    uptimeSaturated: boolean;
  }
  ```
- Export `decodeBootResetReasons(mask: number): string[]`: returns `['POR']` if `(mask & 0xff) === 0`, else labels in bit order `['PIN', 'WDT', 'SREQ', 'LOCKUP', 'OFF', 'LPCOMP', 'DIF', 'APP_ERROR']`.
- Export `decodeBootDiagnostics(data: ArrayLike<number>): BootDiagnostics`: validates `data[0] === AntPage.IRT_DIAGNOSTICS`, reads LE `uint16` fields at offsets `3` and `5`, sets `hasErrorReset = (resetReasonMask & (APP_ERROR | LOCKUP | DOG)) !== 0`, `uptimeSaturated = uptimeS === 255`.
- Export `detectMidSessionReboot(prev: BootDiagnostics | null, next: BootDiagnostics): { rebooted: boolean; reason?: 'boot_count_jump' | 'uptime_drop' }`:
  - Returns `{ rebooted: false }` if `!prev`.
  - Returns `{ rebooted: true, reason: 'boot_count_jump' }` if `next.bootCount > prev.bootCount`.
  - Returns `{ rebooted: true, reason: 'uptime_drop' }` if `next.uptimeS < prev.uptimeS && prev.uptimeS - next.uptimeS >= 5` (catches cold brownout/POR reboots where `bootCount` resets to `1` and saturated `bootCount === 255` reboots).

### 5.2 JSONL Recorder (`src/ant/antRecorder.ts`)
- Add `bootDiagnostics?: BootDiagnostics | null;` to `SessionMetadata` and `bootDiagnostics?: BootDiagnostics;` to `SessionStartRecord` / `SessionMetaRecord` (packed in `packOptionalMeta`).
- In `decodeAntPacketForLog()`: add `if (page === AntPage.IRT_DIAGNOSTICS) return stripUndefined(decodeBootDiagnostics(data) as unknown as Record<string, unknown>);`.
- In `AntSessionRecorder`: track `private lastBootDiag: BootDiagnostics | null = null` (initialized from `meta.bootDiagnostics ?? null` in `start()`, cleared in `stop()`). Inside `recordPacket()`, when `entry.direction === 'RX' && entry.page === AntPage.IRT_DIAGNOSTICS && entry.data.length >= 8`:
  - Decode `next = decodeBootDiagnostics(entry.data)`.
  - Run `const reboot = detectMidSessionReboot(this.lastBootDiag, next);`.
  - If `reboot.rebooted`, immediately emit `this.recordMarker('device_reboot', { detectionReason: reboot.reason, prevBootCount: this.lastBootDiag!.bootCount, bootCount: next.bootCount, resetReasonMask: next.resetReasonMask, resetReasons: next.resetReasons, lastErrorCode: next.lastErrorCode, lastLine: next.lastLine, prevUptimeS: this.lastBootDiag!.uptimeS, uptimeS: next.uptimeS }, entry.timestampMs)`.
  - Update `this.lastBootDiag = next`.

### 5.3 Session Hook (`src/hooks/useAntDevice.ts`)
- Add `bootDiagnostics` state (`BootDiagnostics | null`), `bootDiagnosticsRef`, and `rebootDetectedInSession` state (`boolean`, default `false`). Clear all three in `clearRollerData()` and `connectDevice()`.
- Include `bootDiagnostics: bootDiagnosticsRef.current` in `getSessionMetadata()`.
- In `handlePage()`: handle `page === AntPage.IRT_DIAGNOSTICS`: decode, check `detectMidSessionReboot(prev, decoded)` -> set `rebootDetectedInSession(true)` if rebooted; update ref + state; call `recorderRef.current.recordMeta(getSessionMetadata())` only when `bootCount`, `resetReasonMask`, `lastErrorCode`, or `lastLine` changed (avoids meta spam on routine 32.5 s `uptimeS` ticks).
- In `readAllCalibration()` (FE-C branch): add `await tryReq(encodeRequestDataPage(AntPage.IRT_DIAGNOSTICS), 'Req 0xF4 Diagnostics');`.
- Return `bootDiagnostics` and `rebootDetectedInSession` from `useAntDevice()`.

### 5.4 Subtle UI Badge & Metric Tile (`src/App.tsx`)
- **Top App Bar chip** (next to the Roller chip, ~line 626): render **only** when `ant.activeDevice && ant.bootDiagnostics && (ant.rebootDetectedInSession || ant.bootDiagnostics.bootCount > 1 || ant.bootDiagnostics.hasErrorReset)`:
  - Class: `md-chip ${ant.bootDiagnostics.hasErrorReset || ant.rebootDetectedInSession ? 'danger' : 'warn'}`.
  - Text: `<WarningIcon size={15} /> {ant.rebootDetectedInSession ? 'Rebooted' : `Boot #${d.bootCount}`}{d.hasErrorReset ? ` · Err 0x${d.lastErrorCode.toString(16).toUpperCase()}` : ''}`.
  - `title` tooltip: `Boot #${d.bootCount} · Reason: ${d.resetReasons.join('+')} (0x${d.resetReasonMask.toString(16).padStart(2, '0')}) · Error: 0x${d.lastErrorCode.toString(16).padStart(4, '0')} @ line ${d.lastLine} · Uptime: ${d.uptimeSaturated ? '≥255s' : `${d.uptimeS}s`}`.
- **Bench & Settings Trainer Info grid** (~line 1382, FE-C devices): add a `"Boot / Diag"` `md-metric` tile showing `#${d.bootCount} · ${d.resetReasons.join('+')} · ${d.uptimeSaturated ? '≥255s' : `${d.uptimeS}s`}` (plus ` · 0x${hex}:${d.lastLine}` when non-zero; `'—'` if unavailable).
- **Packet Monitor filter** (`App.tsx:467`): include `entry.page === AntPage.IRT_DIAGNOSTICS` in `logFilter === 'irt'`.

### 5.5 Vitest Tests (`irt_pwa/src/ant/`)
- **`protocol.test.ts`:**
  - Decode all 3 Shared Golden Test Vectors from Section 2.
  - Verify `decodeBootDiagnostics` throws on non-`0xF4` page byte.
  - Verify `decodeBootResetReasons` for `0x00` (`['POR']`), single bits, and `0xFF`.
  - Verify `detectMidSessionReboot`: `null -> #1` (`false`), `#1 (12s) -> #1 (45s)` (`false`), `#1 (45s) -> #2 (0s)` (`true, 'boot_count_jump'`), `#1 (200s) -> #1 (2s)` (`true, 'uptime_drop'`), `#255 (255s) -> #255 (1s)` (`true, 'uptime_drop'`), small 1s jitter (`#1 (10s) -> #1 (9s)`) (`false`).
- **`antRecorder.test.ts`:**
  - `decodeAntPacketForLog` decodes Page `0xF4` into `decoded` fields.
  - `AntSessionRecorder` records decoded `0xF4` packets and automatically emits a `type: 'marker', label: 'device_reboot'` record on both a mid-session `bootCount` jump (`1 -> 2`) and a brownout `uptimeS` drop (`120 -> 1`), and does NOT emit a marker on normal monotonic `0xF4` ticks (`12 -> 45 -> 78`).

---

## 6. Verification Commands

- **Firmware Unit Tests:** `cd /home/delormej/dev/inside-ride/irt/firmware && ./docker-build.sh test`
- **Firmware Release Build, Size & Map Verification (`v2.0.1`):**
  - `cd /home/delormej/dev/inside-ride/irt/firmware && ./docker-build.sh rebuild && ./docker-build.sh && ./docker-build.sh size`
  - `cd /home/delormej/dev/inside-ride/irt/firmware && ./docker-build.sh debug`
  - Inspect `irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_0_1.Map`: confirm `.NoInit` at `0x20003f80` (`<= 0x80` B, `NOLOAD`), containing `m_battery_start_ticks` + `m_boot_diag`, and `__StackLimit - __HeapLimit >= 850`.
- **PWA Tests & Production Build:** `cd /home/delormej/dev/inside-ride/irt_pwa && npm test && npm run build`
