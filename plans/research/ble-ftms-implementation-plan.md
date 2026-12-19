# BLE FTMS (`0x1826`) Investigation & Implementation Plan

**Target:** Inside Ride e-Motion Smart Rollers Firmware (`emotion` v2.1.1 baseline)
**MCU / Stack:** Nordic `nRF51422_xxAA` (Cortex-M0, 256 KB Flash, 16 KB RAM) · `S310 v2.0.1` · `nRF51 SDK 7.2`
**Toolchain:** `arm-none-eabi-gcc` 6.3.1 (`-Os -flto -ffunction-sections -fdata-sections -fno-builtin`, `--specs=nano.specs`, `-Wl,--gc-sections`)
**Date:** 2026-12-19
**Status:** Proposal (planning only — no firmware files modified)

---

## 1. Executive Summary

- **Yes, BLE now has a standard equivalent to ANT+ FE-C:** the **Bluetooth SIG Fitness Machine Service (FTMS, UUID `0x1826`)**, widely implemented by Zwift, TrainerRoad, Rouvy, Wahoo trainers/apps, and other indoor cycling platforms for manual resistance, ERG (target power), and simulation (grade, wind, rolling resistance) control.
- **Yes, it easily fits in current flash — and can be essentially flash-neutral (or smaller).** The current `emotion` v2.1.1 binary is **46,276 B (~45.2 KB)** out of a **121,856 B (119 KB)** safe single-bank DFU ceiling (**75,580 B / ~73.8 KB free**).
- **Zero-bloat offset available immediately:** Removing an accidental double-precision literal (`/ 0.4`) in `battery.c` reclaims **~4.1 KB** of `libgcc.a` software-double routines — more than the estimated **~2.0–3.5 KB** cost of `ble_ftms`.
- **The real constraints are NOT flash:**
  1. **S310 v2.0.1's fixed internal GATT attribute table** (no runtime `sd_ble_cfg_set()` API exists; default in Nordic S110/S310 era is `0x580` = 1,408 B) — must be empirically verified on hardware with `NRF_SUCCESS` on all `sd_ble_gatts_*_add()` calls.
  2. **792 bytes of free application RAM** (`__StackLimit - __HeapLimit`), of which FTMS needs an estimated **~70–85 B** (~9–11%).

---

## 2. Protocol Equivalence: ANT+ FE-C vs. BLE FTMS (`0x1826`)

Modern smart trainers (including Wahoo KICKR) advertise **both** FTMS (`0x1826`) and Cycling Power Service (`0x1818`) over BLE alongside ANT+ FE-C, so apps can select the standard control profile while preserving legacy compatibility.

| Capability | ANT+ FE-C (Current) | BLE FTMS (`0x1826`) |
|---|---|---|
| Telemetry (speed, power, resistance) | Pages 16 / 17 / 25 | `0x2AD2` Indoor Bike Data (`Notify`) |
| Basic / Manual Resistance | Page 48 (`0x30`) | `0x2AD9` Op `0x04` Set Target Resistance Level |
| ERG Mode (Target Power) | Page 49 (`0x31`) | `0x2AD9` Op `0x05` Set Target Power |
| Sim Mode (Grade, Wind, Crr, Cw) | Pages 50 / 51 (`0x32` / `0x33`) | `0x2AD9` Op `0x11` Set Indoor Bike Simulation Parameters |
| Wheel Circumference | Page 55 (`0x37`) | `0x2AD9` Op `0x12` Set Wheel Circumference |
| Spin-down Calibration | Page 1 (`0x01`) | `0x2AD9` Op `0x13` + `0x2ADA` Op `0x14` (optional Phase 2) |
| Simultaneous Receivers | Unlimited broadcast | **1 BLE central** on S310 v2.0.1 |

### What FTMS Does *Not* Cover
- **Zwift Virtual Shifting** (Zwift's proprietary BLE protocol used by Zwift Click/Play/Cog controllers) is separate from FTMS. Zwift still supports non-virtual-shifting trainers over standard FTMS.
- **Wahoo Direct Connect** (Wi-Fi/Ethernet) and **Race Mode** (10 Hz) are separate Wahoo extensions.
- **Rider + bike weight:** FTMS Op `0x11` omits weight (unlike ANT+ FE-C Page 55), so simulation mode must reuse `mp_user_profile->total_weight_kg` (already defaulted in `firmware/emotion/libraries/user_profile.c:164-170`).
- **Drafting factor:** FTMS Op `0x11` omits a drafting factor (unlike ANT+ FE-C Page 50), so entering simulation via FTMS should reset `drafting_factor = 1.0f` to avoid inheriting a stale ANT+ value.
- **Cadence:** The e-Motion firmware currently has no cadence sensor (`CADENCE_INVALID = 0xFF` in `firmware/emotion/services/ant_fec.c:44`), so do **not** advertise Cadence Supported in `0x2ACC` or set the cadence flag in `0x2AD2`.

---

## 3. Current Flash & RAM Baseline (`emotion` v2.1.1)

Measured directly from:
- `firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_1.Map`
- `firmware/nrf51sdk_7.2/toolchain/gcc/gcc_nrf51_s310_xxaa.ld`
- `firmware/bootloader_v2/gcc_s310_xxaa_bootloader.ld`
- `firmware/nrf51sdk_7.2/drivers_nrf/pstorage/config/pstorage_platform.h`
- `firmware/nrf51sdk_7.2/libraries/bootloader_dfu/dfu_types.h`

### 3.1 Flash Layout (256 KB / `0x40000` Total)

| Region | Address Range | Size | Notes |
|---|---|---:|---|
| S310 v2.0.1 SoftDevice | `0x00000000–0x0001CFFF` | 118,784 B (116 KB) | Fixed |
| **App (`emotion` v2.1.1)** | `0x0001D000–0x000284C3` | **46,276 B (~45.2 KB)** | `.text` `0xB378` (45,944 B) + `.ARM.exidx` `0x8` (8 B) + `.data` LMA `0x144` (324 B) |
| **Free app flash** | `0x000284C4–0x0003ABFF` | **75,580 B (~73.8 KB)** | **62.0% free** (38.0% used) |
| `pstorage` (data + swap) | `0x0003AC00–0x0003B3FF` | 2,048 B (2 KB) | `PSTORAGE_DATA_START_ADDR = 0x3AC00`, `PSTORAGE_SWAP_ADDR = 0x3B000` (pages 235–236) |
| `bootloader_v2` v1.3.1 | `0x0003B400–0x0003FBFF` | 18,432 B (18 KB) | Uses `dfu_single_bank.c`; `.bin` is ~13 KB |
| Bootloader settings page | `0x0003FC00–0x0003FFFF` | 1,024 B (1 KB) | `0x3FC00` (NOLOAD) |

- **True safe ceiling (`bootloader_v2`, single-bank DFU):** `0x3AC00 - 0x1D000 = 0x1DC00` = **121,856 B (119 KB)** → **75,580 B (~73.8 KB) free**.
- **Pre-existing flash-guard discrepancies:**
  - `firmware/nrf51sdk_7.2/libraries/bootloader_dfu/dfu_types.h:56` sets `DFU_APP_DATA_RESERVED = 0x0400` (1 KB), whereas `emotion` actually reserves 2 KB (data page + swap page).
  - `firmware/nrf51sdk_7.2/toolchain/gcc/gcc_nrf51_s310_xxaa.ld:8` sets `FLASH LENGTH = 0x23000` (extending to `0x40000`), so the linker will **not** catch growth into `pstorage` or `bootloader_v2` unless tightened to `0x1DC00`.
- **Legacy field-unit caveat (`dfu_dual_bank.c`):**
  - The legacy `firmware/bootloader/gcc/Makefile:18` compiled `dfu_dual_bank.c` against S310 v1.0.0.
  - Even under dual-bank math against the v2 layout (`((0x3B400 - 0x1D000) / 2) - 0x800 = 0x0EA00` = **59,904 B / ~58.5 KB**), v2.1.1 still leaves **~13.6 KB free**. (In practice, S310 v1.0.0 units would require a SoftDevice update anyway to run v2.x firmware.)

### 3.2 RAM Layout (16 KB / `0x4000` Total)

| Region | Address Range | Size | Used / Free |
|---|---|---:|---|
| S310 v2.0.1 SoftDevice RAM | `0x20000000–0x200023FF` | 9,216 B (9 KB) | Fixed (includes internal GATT attribute table) |
| App `.data` | `0x20002400–0x20002543` | 324 B (`0x144`) | Initialized globals |
| App `.bss` | `0x20002544–0x20003263` | 3,360 B (`0xD20`) | Zero-initialized globals |
| Alignment pad | `0x20003264–0x20003267` | 4 B | Before heap |
| App `.heap` | `0x20003268–0x20003467` | 512 B (`0x200`) | Reserved |
| **Free RAM (`__StackLimit - __HeapLimit`)** | `0x20003468–0x2000377F` | **792 B (`0x318`)** | **Tightest app-side budget** |
| App `.stack_dummy` | `0x20003780–0x20003F7F` | 2,048 B (`0x800`) | Reserved |
| `RAM2` (`.NoInit`) | `0x20003F80–0x20003FFF` | 128 B (`0x80`) | 20 B (`0x14`) used; not general RAM |

Total app `RAM` region (`0x20002400`, length `0x1B80`) = **7,040 B**.

### 3.3 Estimated `ble_ftms` Footprint (`-Os -flto`)

- **Flash:** **~2.0–3.5 KB** (estimated — pure wire codec + GATT setup + event handler + control-point state machine; zero extra math libraries or timers). Represents **<3%** of the 119 KB ceiling and **<5%** of free flash.
- **App RAM:** **~70–85 B** (`ble_ftms_t`: connection handle, service handle, 7 × `ble_gatts_char_handles_t` [~56 B], control/notification state flags, 1-deep pending indication buffer, event callback pointer). Represents **~9–11%** of the 792 B free RAM. Zero heap allocations and zero extra `app_timer_t` instances (piggyback on `m_ant_4hz_timer_id` every 4th tick = 1 Hz, matching `cycling_power_send()`).
- **S310 internal GATT attribute table (primary constraint to verify):**
  - S310 v2.0.1 has a **fixed** internal attribute table; `sd_ble_cfg_set()` does not exist in `firmware/nrf51sdk_7.2/softdevice/s310/headers/ble.h` (`ble_enable_params_t` only exposes `gatts_enable_params.service_changed`). Nordic's S110/S310 default attribute table size is `0x580` (1,408 B).
  - Currently registered: GAP (`0x1800`), GATT (`0x1801`), DIS (`0x180A`, 5 read chars), CPS (`0x1818`, 4 chars incl. Wahoo `0xE005`, plus CPM with user descriptor + CCCD + SCCD).
  - Adding FTMS adds 1 primary service + 6–7 short characteristics (2–3 CCCDs, no user descriptors), roughly 18–20 attributes. It will likely fit, **but must be confirmed on actual nRF51422 hardware** that every `sd_ble_gatts_characteristic_add()` returns `NRF_SUCCESS` (not `NRF_ERROR_NO_MEM`).

---

## 4. Zero-Bloat Flash Offset Opportunity

The current `IRT_V2_REV_A1_C_2_1_1.Map` links **4,196 B (~4.1 KB)** of avoidable double-precision software-float code from `libgcc.a`:

| Symbol / Object | Section | Bytes |
|---|---|---:|
| `libgcc.a(divdf3.o)` | `.text` + `.rodata` | 1,640 + 64 = 1,704 |
| `libgcc.a(subdf3.o)` | `.text` | 1,580 |
| `libgcc.a(gedf2.o)` | `.text` | 200 |
| `libgcc.a(ledf2.o)` | `.text` | 196 |
| `libgcc.a(_arm_cmpdf2.o)` | `.text` | 124 |
| `libgcc.a(eqdf2.o)` | `.text` | 116 |
| `libgcc.a(floatunsidf.o)` | `.text` | 112 |
| `libgcc.a(fixdfsi.o)` | `.text` | 104 |
| `libgcc.a(_fixunsdfsi.o)` | `.text` | 60 |
| **Total double-precision bloat** | | **4,196 B (~4.1 KB)** |

- **Root cause:** Un-suffixed `0.4` in `firmware/emotion/libraries/battery.c:45-47`:
  ```c
  #define ADC_RESULT_IN_MILLI_VOLTS(ADC_VALUE)\
          (((((ADC_VALUE) * ADC_REF_VOLTAGE_IN_MILLIVOLTS) / 255) * \
                  ADC_PRE_SCALING_COMPENSATION) / 0.4)
  ```
  Replacing `/ 0.4` with exact integer math (`* 5 / 2`) or `0.4f` (and checking `4.0` literals in `firmware/emotion/libraries/ctf_offset.c:65,70` if linked) should eliminate the `df3`/`df2` routines and reclaim **~4.1 KB** — more than offsetting the entire `ble_ftms` service.
- **Secondary optional saving (not required for FTMS):** `libc_nano.a` `sprintf` + malloc family pulls in **~2.0–2.1 KB** (`nano-vfprintf_i.o` 782 B + 34 B rodata, `nano-svfprintf.o` 716 B + 17 B rodata, `nano-mallocr.o` 188 B, `nano-freer.o` 148 B, `nano-reallocr.o` 76 B, `sprintf.o` 68 B, plus small sbrk/msizer/mlock helpers). In release builds, the only active caller is `IRT_SW_REV_TO_CHAR` (`firmware/emotion/libraries/irt_common.h:219-226`) formatting `"%i.%i.%i"`.

---

## 5. Detailed Design & Architecture

Follow the same pure-codec + thin-BLE-glue split established by `firmware/emotion/libraries/calibration.h`.

### 5.1 New Module: `firmware/emotion/services/ble_ftms.c` / `.h`

Separate pure, SDK-free encode/decode helpers (compiled and unit-tested on host in `emotion_test/` via CuTest) from the thin S310 GATT adapter.

#### Characteristics Under Primary Service `0x1826` (all `BLE_GATTS_VLOC_STACK`)

1. **`0x2ACC` — Fitness Machine Feature** (`Read`, 8 bytes: 2 × `uint32` LE)
   - *Fitness Machine Features* (first `uint32`):
     - Speed (implicit / Average Speed only if implemented — do not falsely claim unsupported fields)
     - Bit 7: Resistance Level Supported
     - Bit 14: Power Measurement Supported
     - **Do NOT set Bit 2** (Cadence Supported) — no cadence sensor exists.
   - *Target Setting Features* (second `uint32`):
     - Bit 2: Resistance Target Setting Supported
     - Bit 3: Power Target Setting Supported (ERG)
     - Bit 13: Indoor Bike Simulation Parameters Supported (SIM)
     - Bit 14: Wheel Circumference Configuration Supported
     - *(Phase 2 optional)* Bit 15: Spin Down Control Supported

2. **`0x2AD2` — Indoor Bike Data** (`Notify`, 8 bytes with flags `0x0060`)
   - Byte 0–1: Flags (`uint16` LE) = `0x0060`
     - Bit 0 (`More Data`): `0` (inverted FTMS semantics: `0` = Instantaneous Speed present)
     - Bit 5 (`0x0020`): Resistance Level present
     - Bit 6 (`0x0040`): Instantaneous Power present
   - Byte 2–3: Instantaneous Speed (`uint16` LE, `0.01 km/h`): `instant_speed_mps * 360.0f` (clamped `0..65535`)
   - Byte 4–5: Resistance Level (`sint16` LE, unitless; mapped cleanly from `resistance_pct_get(context->servo_position)`)
   - Byte 6–7: Instantaneous Power (`sint16` LE, `1 W`): `context->instant_power`
   - Fits comfortably in the default 20-byte BLE ATT notification payload.

3. **`0x2AD6` — Supported Resistance Level Range** (`Read`, 6 bytes)
   - Min Resistance Level: `sint16` LE
   - Max Resistance Level: `sint16` LE
   - Minimum Increment: `uint16` LE
   - *(Keep units/range strictly consistent with `0x2AD2` and `0x2AD9` Op `0x04`.)*

4. **`0x2AD8` — Supported Power Range** (`Read`, 6 bytes)
   - Min Power: `sint16` LE (e.g., `0` or `50` W — match `ERG_ADJUST_MIN` if desired)
   - Max Power: `sint16` LE (e.g., `2000` W)
   - Minimum Increment: `uint16` LE (`1` W)

5. **`0x2AD9` — Fitness Machine Control Point** (`Write`, `Indicate`, `max_len = 10`, `vlen = 1`)
   - Maintain `has_control` flag (single-client control grant; cleared on disconnect or Op `0x01` Reset).
   - Reject control-gated opcodes with Result Code `0x05` (Control Not Permitted) if `!has_control`.
   - Reject control writes during `calibration_is_active()` with Result Code `0x04` (Operation Failed) rather than silently dropping them.
   - Supported Phase 1 opcodes:
     - **`0x00` Request Control** (0 B param): grant control (`has_control = true`), respond `0x01` Success.
     - **`0x01` Reset** (0 B param): reset to standard resistance level 0, clear `has_control`, respond `0x01` Success.
     - **`0x04` Set Target Resistance Level**: map to `resistance_pct_set()`. **Interoperability quirk:** FTMS v1.0 Table 4.16 specifies `uint8` (1 B, 0.1 unitless), whereas `0x2AD6`/`0x2AD2` use `sint16` and some clients send 2 bytes; validate payload length and handle both 1-byte and 2-byte payloads cleanly (verify against Zwift/TrainerRoad captures).
     - **`0x05` Set Target Power** (`sint16` LE, 1 W): clamp/validate, call `resistance_erg_set()`.
     - **`0x07` Start or Resume** (0 B param): clear `m_forced_pause` / transition `fe_state` out of paused if appropriate.
     - **`0x08` Stop or Pause** (`uint8`: `0x01` = Stop, `0x02` = Pause): map to `m_forced_pause` / `FE_FINISHED_PAUSED` and drop resistance if stopped.
     - **`0x11` Set Indoor Bike Simulation Parameters** (7 B total: op + 6 B params):
       - Bytes 1–2: Wind Speed (`sint16` LE, `0.001 m/s`) → divide by `1000.0f` → `resistance_windspeed_set()`
       - Bytes 3–4: Grade (`sint16` LE, `0.01%`) → divide by `10000.0f` (fractional grade matching `resistance_grade_set()`) → `resistance_grade_set()`
       - Byte 5: Crr (`uint8`, `0.0001`) → multiply by `0.0001f` → `resistance_crr_set()`
       - Byte 6: Cw (`uint8`, `0.01 kg/m`) → multiply by `0.01f` → `resistance_c_set()`
       - **Reset `drafting_factor = 1.0f`** via `resistance_drafting_set(1.0f)` so stale ANT+ FE-C drafting factors do not linger.
       - Note byte order differs from ANT+ FE-C Pages 50/51!
     - **`0x12` Set Wheel Circumference** (`uint16` LE, `0.1 mm`): convert to mm (`raw / 10`), validate (`> 1800` mm, matching `set_wheel_params`), update `mp_user_profile->wheel_size_mm` + `user_profile_store()`.
   - Indication response format: `[0x80, request_op_code, result_code]` (plus optional parameter bytes for Spin Down in Phase 2).
     - `0x01` Success · `0x02` Op Code Not Supported · `0x03` Invalid Parameter · `0x04` Operation Failed · `0x05` Control Not Permitted.
   - *(Phase 2 optional)* **`0x13` Spin Down Control** (`0x01` Start, `0x02` Ignore) wired to `calibration_request_start()` / `calibration_request_abort()`.

6. **`0x2ADA` — Fitness Machine Status** (`Notify`)
   - Push concise status notifications on relevant changes:
     - `0x01` Reset
     - `0x02` Stopped or Paused by User (`0x01` Stop / `0x02` Pause)
     - `0x04` Started or Resumed by User
     - `0x07` Target Resistance Level Changed (e.g., from ANT+ remote buttons)
     - `0x08` Target Power Changed (e.g., from ANT+ remote buttons)
     - `0x12` Indoor Bike Simulation Parameters Changed
     - `0x13` Wheel Circumference Changed
     - `0xFF` Control Permission Lost (on reset/override if applicable)
     - *(Phase 2 optional)* `0x14` Spin Down Status (`0x01` Requested, `0x02` Success + ms, `0x03` Error, `0x04` Stop Pedaling)

7. *(Optional Phase 2)* **`0x2AD3` — Training Status** (`Read`, `Notify`) — add only if a target app requires it.

### 5.2 Reuse Existing Control Layer
Do **not** duplicate ERG/SIM/servo physics. Route all FTMS commands through existing `resistance_*()`, `user_profile_store()`, and (in Phase 2) `calibration_*()` APIs in `firmware/emotion/main.c`.

### 5.3 Integration Changes in `ble_ant.c` and `main.c`
1. **Service registration & dispatch (`firmware/emotion/ble_ant.c`):**
   - Call `ble_ftms_init()` in `services_init()`, keeping `ble_cps_service_init()` intact for backward compatibility (optionally gated behind a `#define` fallback if S310's attribute table proves tight).
   - Call `ble_ftms_on_ble_evt(&m_ftms, p_ble_evt)` in `ble_evt_dispatch()` (line 505), handling `BLE_GAP_EVT_CONNECTED`, `BLE_GAP_EVT_DISCONNECTED`, `BLE_GATTS_EVT_WRITE`, and **`BLE_GATTS_EVT_HVC`** (indication confirmation).
2. **Telemetry cadence:**
   - Send `0x2AD2` Indoor Bike Data at **1 Hz** inside `cycling_power_send()` (every 4th tick of `m_ant_4hz_timer_id`, `ble_ant.c:560-580`).
   - Do **not** route FTMS `0x2AD9` Control Point indications through `firmware/emotion/libraries/bp_response_queue.c` (which is LIFO and coupled to the 4 Hz ANT slot). Answer `0x2AD9` immediately from `BLE_GATTS_EVT_WRITE`, using a 1-slot pending response if an indication is already in flight.
3. **Advertising packet (`ble_ant.c:190-220`, `BLE_GAP_ADV_MAX_SIZE = 31`):**
   - Current `advdata`: Flags (3 B) + Appearance (4 B) + Full Name `"E-Motion"` (10 B) + 16-bit UUID `0x1818` (4 B) = **21 B**.
   - Proposed `advdata`: add `0x1826` (+2 B) + FTMS v1.0 §3.1 Service Data AD type `0x16` (`[0x06, 0x16, 0x26, 0x18, 0x01, 0x20, 0x00]` = 7 B: Available flag `0x01`, Indoor Bike machine type `0x0020`) = **30 / 31 B** (fits!). If more headroom is needed, drop Appearance from `advdata` or move extra UUIDs to `scanrsp`.
   - Note: check `scanrsp` byte budget too if `BLE_NUS_ENABLED` is turned on in debug builds (a 128-bit UUID consumes 18 B of the 31-byte `scanrsp`).
4. **Connection interval (`ble_ant.c:54-59`, `394-410`):**
   - Current `MIN_CONN_INTERVAL = 500 ms`, `MAX_CONN_INTERVAL = 1000 ms`, actively requested 5 s after connect via `ble_conn_params` (`start_on_notify_cccd_handle = m_cps.cprc_handles.cccd_handle`). That is too sluggish for responsive FTMS control-point handshakes and ERG changes.
   - Tighten to **~30–75 ms** (and evaluate ANT+ coexistence and battery draw on hardware).
5. **Non-blocking TX error handling:**
   - Never call `APP_ERROR_CHECK()` on transient BLE TX errors (`NRF_ERROR_BUSY`, `BLE_ERROR_NO_TX_BUFFERS`, `NRF_ERROR_INVALID_STATE`), per `firmware/AGENTS.md` and `BLE_ERROR_CHECK` in `ble_ant.c:101-124`.

---

## 6. S310 v2.0.1, Hardware & Existing-Code Risks

1. **S310 `VLOC_USER` errata (DRGN-4406):** Per `firmware/nrf51sdk_7.2/softdevice/s310/doc/s310_nrf51822_2.0.0_releasenotes.pdf` (p. 5), `VLOC_USER` attribute value pointers are unchecked and must reside in **RAM, not flash**. Keep all FTMS attribute values in `BLE_GATTS_VLOC_STACK`.
2. **Fixed GATT attribute table size:** Verify `sd_ble_gatts_characteristic_add()` succeeds on real nRF51422 hardware with both CPS (`0x1818` + Wahoo `0xE005`) and FTMS (`0x1826`) active — and separately test debug builds if `BLE_NUS_ENABLED` is enabled.
3. **Indication pacing (`BLE_GATT_HVX_INDICATION`):** S310 permits only one unconfirmed indication in flight at a time. Track `ind_pending`, clear it on `BLE_GATTS_EVT_HVC`, and store at most 1 queued control-point response.
4. **ANT+ FE-C / BLE FTMS arbitration:** Both protocols call the same `resistance_*()` APIs (last-writer-wins). Explicitly document that rule; ignore/reject control writes during active spin-down calibration (`calibration_is_active()` → FTMS Result `0x04`).
5. **Pre-existing bugs spotted in `firmware/emotion/services/ble_cps.c` (do *not* modify unless explicitly scoped):**
   - `ble_cps.c:441` (`resistance_ack_encode()`): sets `p_encoded[0] = 0x01` and `p_encoded[1] = op_code`, then calls `uint16_encode(value, p_encoded)` overwriting bytes 0–1 instead of writing to `&p_encoded[2]`.
   - `ble_cps.c:316`: assigns `char_md.p_sccd_md = &cccd_md` instead of `NULL`.
   - `ble_cps.c:211`: Wahoo `0xE005` leaves `char_md.p_cccd_md = NULL` (relying on default S310 metadata).
6. **Build/toolchain discipline:** All builds and host tests must run via `./docker-build.sh` from `firmware/`; never modify files under `nrf51sdk_7.2/`; do not bump `SW_REVISION_*` unless requested for a release.

---

## 7. Phased Rollout & Verification Plan

### Phase 1 — Core FTMS (`0x1826`) + Zero-Bloat Offset
1. **Reclaim soft-double bloat:** Fix `ADC_RESULT_IN_MILLI_VOLTS` `/ 0.4` in `firmware/emotion/libraries/battery.c` (integer `* 5 / 2` or `0.4f`); verify `divdf3`/`subdf3`/`*df2` drop out of `IRT_V2_REV_A1_C_*.Map` and measure exact flash savings.
2. **Implement `ble_ftms.c/.h`:** Pure codec + S310 GATT service for `0x2ACC`, `0x2AD2`, `0x2AD6`, `0x2AD8`, `0x2AD9` (`0x00`, `0x01`, `0x04`, `0x05`, `0x07`, `0x08`, `0x11`, `0x12`), and `0x2ADA`.
3. **Add CuTest unit tests (`emotion_test/`):**
   - `0x2ACC` / `0x2AD6` / `0x2AD8` byte layouts and endianness.
   - `0x2AD2` speed conversion (`m/s → 0.01 km/h`), signed power, resistance encoding, clamping.
   - `0x2AD9` request-control gating, invalid lengths, `0x04` 1-byte and 2-byte resistance payloads, `0x05` target power, `0x11` simulation parameter scaling & sign handling + `drafting_factor` reset, `0x12` wheel circumference conversion & validation, calibration-active rejection (`0x04`), indication-busy queueing.
4. **Integrate into `ble_ant.c` and `main.c`:** Service init, event dispatch (`BLE_GATTS_EVT_HVC`), 1 Hz `0x2AD2` notify, `0x2ADA` status on ANT+ remote/mode changes, 30-byte `advdata` with FTMS Service Data, tighter `30–75 ms` connection interval.
5. **Build & Map verification (`./docker-build.sh test` and `./docker-build.sh`):**
   - Host CuTest suite passes.
   - `.bin` size well under **121,856 B** (expected **~44–46 KB**, roughly net-zero vs. v2.1.1 baseline of 46,276 B).
   - RAM headroom (`__StackLimit - __HeapLimit`) stays healthy (expected **~700+ B free** vs. 792 B baseline).
6. **Hardware & app interoperability testing (nRF51422):**
   - Confirm S310 initialization succeeds with zero `NRF_ERROR_NO_MEM` / `app_error_handler` faults.
   - Verify GATT database, reads, notifications, and control-point indications in nRF Connect.
   - Verify pairing, speed/power telemetry, ERG mode, SIM grade/wind, and manual resistance with Zwift (iOS / Apple TV / PC) and TrainerRoad.
   - Verify simultaneous ANT+ FE-C broadcast + BLE FTMS session stability and remote-control status updates (`0x2ADA`).
   - Verify legacy Wahoo/CPS (`0x1818`) behavior remains intact.

### Phase 2 (Optional) — Calibration & Guardrails
- Wire FTMS `0x2AD9` Op `0x13` (Spin Down Control) and `0x2ADA` Op `0x14` (Spin Down Status) to existing `calibration.c` (~200–300 B estimated).
- Add `0x2AD3` Training Status only if required by a target app.
- Tighten `gcc_nrf51_s310_xxaa.ld` `FLASH LENGTH` to `0x1DC00` (and align `dfu_types.h` `DFU_APP_DATA_RESERVED` to `0x0800` if updating the bootloader in the future) so the linker catches any future growth toward `pstorage` / bootloader space.

---

## 8. Open Decisions Before Implementation

1. Should Phase 1 include **Op `0x13` / `0x14` Spin Down Calibration**, or keep it in Phase 2?
2. Should `ble_cps.c`'s legacy Wahoo `0xE005` characteristic remain enabled alongside FTMS (recommended for backward compatibility unless S310's attribute table runs out of room), and should the two pre-existing `ble_cps.c` bugs be fixed separately?
3. What exact target range/resolution should `0x2AD6` (Resistance Level Range) and `0x2AD8` (Supported Power Range) expose (e.g., `0–1000` at `0.1%` or `0–100` at `1%`, and `0–2000 W` or `50–2000 W`)?
4. Do any units in the field still run the legacy S310 v1.0.0 dual-bank bootloader (`firmware/bootloader/`) that would need to be kept under a ~58.5 KB ceiling?
