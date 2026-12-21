# Phase 10 — BLE FTMS (`0x1826`) Support (Zwift, TrainerRoad, Wahoo)

**Status:** ✅ Phase 10A Shipped (`v2.2.0` released; [Audit Report](../audits/phase-10-audit.md); next up: [Phase 10B — PWA Dual-Transport BLE FTMS Mode](phase-10b-pwa-ble-ftms-mode.md); optional firmware Spin Down Control deferred to Phase 10C)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware Version:** `v2.2.0` (`emotion/Makefile` bumped to `2.2.0`, `firmware/CHANGELOG.txt` updated)  
**Measured Build Footprint (`IRT_V2_REV_A1_C_2_2_0`):** `.bin` = `45,360 B` (`+3,096 B` vs `42,264 B` in `v2.1.6`; `76,496 B` free under `121,856 B` ceiling; `14,544 B` free under `59,904 B` dual-bank ceiling), `.zip` = `45,863 B`, Free RAM (`__StackLimit - __HeapLimit`) = `800 B` (`-8 B` vs `808 B`), `0` `__aeabi_d*` symbols, `138/138` CuTest host tests passing, zero `-Wall` warnings.  
**In Scope:**
- `irt/firmware/emotion/` (`services/ble_ftms.c/.h`, `ble_ant.c/.h`, `services/ble_cps.c/.h`, `main.c`, `gcc_nrf51_s310_xxaa.ld` optional linker guardrail)
- `irt/firmware/emotion_test/` (pure-codec host CuTest suite `services/test_ble_ftms.c` registered in `test.c`)

**Strictly Out of Scope:**
- Modifying any vendored files under `irt/firmware/nrf51sdk_7.2/` (per `firmware/AGENTS.md`)
- Upgrading S310 SoftDevice beyond `v2.0.1` (remains pinned; only EOL `v3.0.0` exists)
- Zwift proprietary **Virtual Shifting** protocol (Zwift Click / Play / Cog) — separate from Bluetooth SIG FTMS; Zwift still controls standard FTMS trainers normally
- Wahoo proprietary **Direct Connect** (Wi-Fi/Ethernet) and **Race Mode** (10 Hz) extensions
- Multi-central BLE connections (S310 v2.0.1 supports **1 simultaneous BLE peripheral connection**; ANT+ remains unlimited broadcast)
- Adding a physical cadence sensor (`CADENCE_INVALID = 0xFF` in `ant_fec.c:44`)

---

## 10.1 Problem Summary & Ecosystem Fit

Today, e-Motion firmware supports full smart-trainer control over **ANT+ FE-C**, but its BLE side only exposes Device Information Service (`0x180A`) and Cycling Power Service (`0x1818`) with a broken, pre-FTMS Wahoo KICKR proprietary characteristic (`A026E005-0A7D-4AB3-97FA-F1500F9FEB8B`). As a result, BLE-only platforms (**Apple TV, iPhone/iPad, modern laptops without an ANT+ USB dongle**) running **Zwift, TrainerRoad, Rouvy, or Wahoo SYSTM** cannot control roller resistance over BLE.

**Bluetooth SIG Fitness Machine Service (FTMS, UUID `0x1826`)** is the universal BLE equivalent to ANT+ FE-C. Modern smart trainers (including Wahoo KICKR) advertise **both** FTMS (`0x1826`) and standard power-only CPS (`0x1818`) alongside ANT+ FE-C:

| Capability | ANT+ FE-C (Current) | BLE FTMS (`0x1826`) |
|---|---|---|
| Telemetry (speed, power, resistance) | Pages 16 / 17 / 25 | `0x2AD2` Indoor Bike Data (`Notify`) |
| Basic / Manual Resistance | Page 48 (`0x30`) | `0x2AD9` Op `0x04` Set Target Resistance Level |
| ERG Mode (Target Power) | Page 49 (`0x31`) | `0x2AD9` Op `0x05` Set Target Power |
| Sim Mode (Grade, Wind, Crr, Cw) | Pages 50 / 51 (`0x32` / `0x33`) | `0x2AD9` Op `0x11` Set Indoor Bike Simulation Parameters |
| Wheel Circumference | Page 55 (`0x37`) | `0x2AD9` Op `0x12` Set Wheel Circumference |
| Spin-down Calibration | Page 1 (`0x01`) | `0x2AD9` Op `0x13` + `0x2ADA` Op `0x14` *(Phase 10C optional)* |
| Simultaneous Receivers | Unlimited broadcast | **1 BLE central** on S310 v2.0.1 |

**Legacy Wahoo `0xE005` assessment (`ble_cps.c:44-45, 197-239`):**
- `0xE005` was Wahoo's 2013–2016 pre-FTMS proprietary control characteristic embedded inside CPS (`0x1818`), driven by opcodes `0x40`–`0x4A` (`libraries/wahoo.c`).
- It is already broken in two places in `ble_cps.c`: `resistance_ack_encode()` (`ble_cps.c:441`) overwrites bytes `0–1` with `uint16_encode(value, p_encoded)` instead of writing to `&p_encoded[2]`, and `max_len = 4` (`ble_cps.c:232`) truncates multi-byte payloads like `SET_SIM` (6 B + opcode).
- **Retiring `0xE005`** (and its `sd_ble_uuid_vs_add()` vendor UUID) when adding FTMS reclaims valuable slots in S310's fixed GATT attribute table, keeps CPS (`0x1818`) as a clean standard power-only service, and allows `-flto` to strip unused `wahoo.c` decoders from flash.

## 10.2 Resource Budget & Hardware Constraints (`v2.1.2` Baseline)

Measured directly from `IRT_V2_REV_A1_C_2_1_2.bin` / `.Map`, `gcc_nrf51_s310_xxaa.ld`, `gcc_s310_xxaa_bootloader.ld`, `pstorage_platform.h`, `dfu_types.h`, and `dfu_single_bank.c`:

### Flash (256 KB / `0x40000` Total)

| Region | Address Range | Size | Notes |
|---|---|---:|---|
| S310 v2.0.1 SoftDevice | `0x00000000–0x0001CFFF` | 118,784 B (116 KB) | Fixed |
| **App (`emotion` `v2.1.2`)** | `0x0001D000–0x00027457` | **42,072 B (~41.1 KB)** | Down **`−4,204 B`** from `v2.1.1` (`46,276 B`); **0 B** `libgcc.a` `df*` routines remaining |
| **Free app flash (single-bank ceiling)** | `0x00027458–0x0003ABFF` | **79,784 B (~77.9 KB)** | **65.5% free** under `121,856 B` (`0x1DC00`) ceiling |
| `pstorage` (data + swap, 2 pages) | `0x0003AC00–0x0003B3FF` | 2,048 B (2 KB) | `PSTORAGE_DATA_START_ADDR = 0x3AC00`, `PSTORAGE_SWAP_ADDR = 0x3B000` |
| `bootloader_v2` v1.3.1 + settings | `0x0003B400–0x0003FFFF` | 19,456 B (19 KB) | Single-bank DFU (`dfu_single_bank.c`); settings page at `0x3FC00` |

- **Bootloader size guard verified:** `dfu_single_bank.c:337` enforces `m_image_size <= (DFU_IMAGE_MAX_SIZE_FULL - CODE_PAGE_SIZE)` = `0x1DC00` (**121,856 B / 119 KB**), protecting both `pstorage` pages.
- **Dual-bank headroom preserved:** Even under a hypothetical dual-bank bootloader ceiling (`59,904 B` / ~58.5 KB), `v2.1.2` still has **`17,832 B` (~17.4 KB) free**, so adding FTMS (~2.0–3.5 KB) does **not** foreclose switching `bootloader_v2` back to dual-bank rollback safety in the future.
- **Linker guard note:** `gcc_nrf51_s310_xxaa.ld:8` currently sets `FLASH LENGTH = 0x23000` (reaching `0x40000`); optionally tighten to `0x1DC00` in a custom/local linker script (without modifying `nrf51sdk_7.2/` directly).
- **Optional additional flash offset (not required):** `libc_nano.a` `sprintf` + malloc family (~2.0–2.1 KB) is only pulled into release builds by `IRT_SW_REV_TO_CHAR` (`irt_common.h:219-226`) formatting `"%i.%i.%i"`.

### RAM (16 KB / `0x4000` Total) & S310 Fixed GATT Attribute Table

| Region | Address Range | Size | Used / Free |
|---|---|---:|---|
| S310 v2.0.1 SoftDevice RAM | `0x20000000–0x200023FF` | 9,216 B (9 KB) | Fixed (includes internal GATT attribute table) |
| App `.data` + `.bss` (+4 B pad) | `0x20002400–0x20003267` | 3,688 B | `.data` 324 B, `.bss` 3,360 B |
| App `.heap` | `0x20003268–0x20003467` | 512 B | Reserved |
| **Free RAM (`__StackLimit - __HeapLimit`)** | `0x20003468–0x2000377F` | **792 B (`0x318`)** | **Tightest app-side budget** |
| App `.stack_dummy` | `0x20003780–0x20003F7F` | 2,048 B | Reserved |
| `RAM2` (`.NoInit`) | `0x20003F80–0x20003FFF` | 128 B | 20 B used (`boot_diag` + `m_battery_start_ticks`) |

### Estimated `ble_ftms` Footprint (`-Os -flto`)
- **Flash:** **~2.0–3.5 KB** (pure integer/small-float wire codec + S310 GATT setup + control-point state machine; final `.bin` ~**44–45.5 KB**, still smaller than `v2.1.1`'s `46,276 B`).
- **App RAM:** **~70–85 B** (`ble_ftms_t`: connection/service handles, 6–7 × `ble_gatts_char_handles_t`, control/CCCD state flags, 1-deep pending indication buffer, callback pointer). Zero heap, zero extra `app_timer_t` (piggybacks on `m_ant_4hz_timer_id` every 4th tick = 1 Hz). Leaves **~700+ B** free RAM.
- **Primary hardware constraint — S310 v2.0.1 fixed GATT attribute table:** S310 v2.0.1 has no `sd_ble_cfg_set()` API (`ble.h:199-202`; default attribute table in Nordic's S110/S310 architecture is `0x580` = 1,408 B). Currently registered: GAP (`0x1800`), GATT (`0x1801`), DIS (`0x180A`, 5 chars), CPS (`0x1818`, 4 chars incl. Wahoo `0xE005` + CPM with user desc + CCCD + spurious SCCD). Adding FTMS (`0x1826`) adds 1 primary service + 6 short characteristics (2–3 CCCDs, no user descriptors), ~18–20 attributes. Retiring `0xE005` + fixing `p_sccd_md = NULL` gives strong margin, **but must be empirically verified on nRF51422 hardware** (`NRF_SUCCESS`, zero `NRF_ERROR_NO_MEM`).

## 10.3 Wire Contract (FTMS `0x1826` Characteristics, Opcodes & Advertising)

All FTMS attribute values stay in `BLE_GATTS_VLOC_STACK` (see §10.6 DRGN-4406). Multi-byte values are little-endian.

### Characteristics Under Primary Service `0x1826`

| UUID | Characteristic | Properties | Length | Encoding & Notes |
| :---: | :--- | :--- | :---: | :--- |
| `0x2ACC` | **Fitness Machine Feature** | `Read` | 8 B | Two `uint32` LE bitfields:<br>• **Features:** Bit 7 (Resistance Level), Bit 14 (Power Measurement). **Do NOT set Bit 2** (Cadence).<br>• **Target Setting Features:** Bit 2 (Resistance Target), Bit 3 (Power Target / ERG), Bit 13 (Indoor Bike Simulation / SIM), Bit 14 (Wheel Circumference), *(Phase 10C: Bit 15 Spin Down Control)*. |
| `0x2AD2` | **Indoor Bike Data** | `Notify` | 8 B | • Bytes `0–1`: Flags (`uint16` LE) = **`0x0060`** — Bit 0 `More Data = 0` *(inverted FTMS semantics: `0` means Instantaneous Speed present)*, Bit 5 (`0x0020`) Resistance Level present, Bit 6 (`0x0040`) Instantaneous Power present.<br>• Bytes `2–3`: Instantaneous Speed (`uint16` LE, `0.01 km/h`): `instant_speed_mps * 360.0f` clamped `[0, 65535]`.<br>• Bytes `4–5`: Resistance Level (`sint16` LE, unitless, mapped consistently with `0x2AD6` & `resistance_pct_get()`).<br>• Bytes `6–7`: Instantaneous Power (`sint16` LE, `1 W`): `context->instant_power`. |
| `0x2AD6` | **Supported Resistance Level Range** | `Read` | 6 B | `sint16` Min, `sint16` Max, `uint16` Min Increment (must match `0x2AD2` and `0x2AD9` Op `0x04` scaling). |
| `0x2AD8` | **Supported Power Range** | `Read` | 6 B | `sint16` Min (e.g., `0` or `50` W), `sint16` Max (e.g., `2000` W), `uint16` Min Increment (`1` W). |
| `0x2AD9` | **Fitness Machine Control Point** | `Write`, `Indicate` | `max_len = 10`, `vlen = 1` | Command opcodes (see table below); replies via Indication `[0x80, request_op_code, result_code]` (`0x01` Success, `0x02` Op Not Supported, `0x03` Invalid Parameter, `0x04` Operation Failed, `0x05` Control Not Permitted). |
| `0x2ADA` | **Fitness Machine Status** | `Notify` | 1–8 B | `0x01` Reset · `0x02` Stopped/Paused by User (`0x01` Stop / `0x02` Pause) · `0x04` Started/Resumed by User · `0x07` Target Resistance Changed · `0x08` Target Power Changed · `0x12` Sim Params Changed · `0x13` Wheel Circumference Changed · `0xFF` Control Permission Lost *(Phase 10C: `0x14` Spin Down Status)*. |
| `0x2AD3` | *(Optional)* **Training Status** | `Read`, `Notify` | 2 B | Omit unless a target app explicitly requires it during interoperability testing. |

### Control Point Opcodes (`0x2AD9`)

| Op Code | Procedure | Payload (after op byte) | Firmware Dispatch |
| :---: | :--- | :--- | :--- |
| `0x00` | Request Control | 0 B | Grant single-client control (`has_control = true`), respond `0x01`. |
| `0x01` | Reset | 0 B | Reset to standard resistance level 0 (`resistance_level_set(0)`), clear `has_control`, emit `0x2ADA` `0x01`, respond `0x01`. |
| `0x04` | Set Target Resistance Level | 1 B (`uint8`) or 2 B (`sint16`) *(see §10.6 quirk)* | Validate & scale to `[0.0, 1.0]` → `resistance_pct_set()`. |
| `0x05` | Set Target Power (ERG) | `sint16` LE (1 W) | Validate/clamp (`>= 0`, within `0x2AD8` max) → `resistance_erg_set()`. |
| `0x07` | Start or Resume | 0 B | Clear `m_forced_pause`, transition `fe_state` out of paused if applicable. |
| `0x08` | Stop or Pause | `uint8` (`0x01` Stop, `0x02` Pause) | Set `m_forced_pause` / `FE_FINISHED_PAUSED`; on Stop (`0x01`), drop resistance to level 0. |
| `0x11` | Set Indoor Bike Simulation Parameters | 6 B: `wind_speed` (`sint16` LE, `0.001 m/s`), `grade` (`sint16` LE, `0.01%`), `crr` (`uint8`, `0.0001`), `cw` (`uint8`, `0.01 kg/m`) | `resistance_windspeed_set(wind * 0.001f)`, `resistance_grade_set(grade * 0.0001f)`, `resistance_crr_set(crr * 0.0001f)`, `resistance_c_set(cw * 0.01f)`, **and reset `resistance_drafting_set(1.0f)`**. Reuses `mp_user_profile->total_weight_kg`. *(Note byte order differs from ANT+ FE-C Pages 50/51.)* |
| `0x12` | Set Wheel Circumference | `uint16` LE (`0.1 mm`) | `mm = raw / 10`; validate (`> 1800` mm, matching `set_wheel_params()`), update `mp_user_profile->wheel_size_mm` + `user_profile_store()`. |
| `0x13` | *(Phase 10C)* Spin Down Control | `uint8` (`0x01` Start, `0x02` Ignore) | Wire to `calibration_request_start(CAL_MODE_MAG_OFF, false)` / `calibration_request_abort()`; emit `0x2ADA` `0x14` (`0x01` Requested, `0x04` Stop Pedaling, `0x02` Success + ms, `0x03` Error). |

### Advertising Packet Budget (`BLE_GAP_ADV_MAX_SIZE = 31 B`, `ble_ant.c:190-220`)
- Flags AD (`0x01`): `3 B`
- Appearance AD (`0x19`): `4 B`
- Complete Local Name `"E-Motion"` (`0x09`): `10 B`
- Incomplete 16-bit Service UUIDs (`0x02`): `[0x1818, 0x1826]` = `6 B`
- FTMS v1.0 §3.1 Service Data AD (`0x16`): `[0x06, 0x16, 0x26, 0x18, 0x01, 0x20, 0x00]` (UUID `0x1826`, Flags `0x01` = Fitness Machine Available, Machine Type `0x0020` = Indoor Bike) = `7 B`
- **Total `advdata`: `30 / 31 B`** (fits with 1 B spare; or omit Appearance from `advdata` for 5 B spare).
- **`scanrsp`:** Complete 16-bit UUID list `[0x1818, 0x1826, 0x180A]` (`8 B`). *(Note: if `BLE_NUS_ENABLED` is turned on in debug builds, its 128-bit UUID uses `18 B` of `scanrsp` — verify `scanrsp <= 31 B` in debug builds too.)*

### Connection Interval (`ble_ant.c:54-59, 394-410`)
- Current `MIN_CONN_INTERVAL = 500 ms`, `MAX_CONN_INTERVAL = 1000 ms` (actively requested 5 s after connect by `ble_conn_params`) is far too sluggish for responsive FTMS Control Point handshakes and Zwift/TrainerRoad ERG changes.
- Tighten to **`30–75 ms`** (`MSEC_TO_UNITS(30, UNIT_1_25_MS)` to `MSEC_TO_UNITS(75, UNIT_1_25_MS)`), and evaluate ANT+ coexistence and battery draw on hardware.

## 10.4 Decisions to Lock Before Coding

1. **Legacy Wahoo `0xE005` in `ble_cps.c`:**
   - **Option A (Recommended):** Remove `0xE005`, `set_wahoo_uuid()`, and `resistance_ack_encode()` from `ble_cps.c` (keeping CPS `0x1818` as a clean standard power-only service) and fix `char_md.p_sccd_md = NULL` at `ble_cps.c:316`. Maximizes S310 GATT attribute table headroom and lets `-flto` drop unused `wahoo.c` decoders.
   - **Option B:** Keep `0xE005` gated behind a compile-time `#define LEGACY_WAHOO_BLE_CONTROL` fallback only if a known legacy 2014–2016 BLE app still requires it.
2. **Spin Down Calibration (`0x2AD9` Op `0x13` + `0x2ADA` Op `0x14`):**
   - **Option A (Recommended):** Defer to **Phase 10C** (keep Phase 10A tightly focused on Zwift/TrainerRoad/Wahoo riding + ERG + SIM + Resistance).
   - **Option B:** Include in Phase 10A (~200–300 B extra flash, directly reusing `calibration.c`).
3. **`0x2AD6` Supported Resistance Level Range & `0x2AD8` Supported Power Range:**
   - Recommend `0x2AD6`: `min = 0`, `max = 1000` (or `0..100` at increment `1` — lock exact scaling with `0x2AD2` and `0x2AD9` Op `0x04` against Zwift/TrainerRoad packet captures), and `0x2AD8`: `min = 0` (or `50` matching `ERG_ADJUST_MIN`), `max = 2000`, `inc = 1` W.
4. **`0x2AD3` Training Status:** Omit in Phase 10A unless required by a target app during bring-up.

## 10.5 Firmware Implementation Plan (`irt/firmware/emotion/` & `emotion_test/`)

1. **Pure host-testable FTMS codec (`emotion/services/ble_ftms_codec.h` or pure section of `ble_ftms.h/.c`):**
   - Zero SoftDevice/nRF dependencies (following `calibration.h` & `boot_diag.h` patterns) so host CuTest compiles and tests all wire math directly:
     - `ble_ftms_encode_features(uint8_t out[8])`
     - `ble_ftms_encode_resistance_range(uint8_t out[6])`
     - `ble_ftms_encode_power_range(uint8_t out[6])`
     - `ble_ftms_encode_indoor_bike_data(const irt_context_t *p_ctx, uint8_t out[8])`
     - `ble_ftms_decode_ctrl_pt(const uint8_t *p_data, uint16_t len, bool has_control, bool cal_active, ble_ftms_cmd_t *p_cmd, uint8_t *p_result_code)`
     - `ble_ftms_encode_ctrl_rsp(uint8_t req_op, uint8_t result_code, uint8_t out[3])`
     - `ble_ftms_encode_status(...)`
2. **S310 GATTS service adapter (`emotion/services/ble_ftms.c/.h`):**
   - Register primary service `0x1826` and all 6 Phase 10A characteristics (`0x2ACC`, `0x2AD2`, `0x2AD6`, `0x2AD8`, `0x2AD9`, `0x2ADA`) with `BLE_GATTS_VLOC_STACK` and open read/write/CCCD permissions (matching `ble_cps.c`).
   - Handle `BLE_GAP_EVT_CONNECTED`, `BLE_GAP_EVT_DISCONNECTED` (clear `has_control`, `ind_pending`, CCCD state), `BLE_GATTS_EVT_WRITE` (track CCCD enables + process `0x2AD9` writes), and **`BLE_GATTS_EVT_HVC`** (clear `ind_pending` and flush 1-slot pending response if queued).
   - Provide `ble_ftms_indoor_bike_data_send()` (no-op if disconnected or `0x2AD2` CCCD disabled) and `ble_ftms_status_send()` (no-op if disconnected or `0x2ADA` CCCD disabled).
   - Never call `APP_ERROR_CHECK()` on transient BLE TX errors (`NRF_ERROR_BUSY`, `BLE_ERROR_NO_TX_BUFFERS`, `NRF_ERROR_INVALID_STATE`).
3. **Reuse existing control layer (`main.c` & `ble_ant.c`):**
   - Zero duplicated ERG/SIM/servo physics — dispatch decoded FTMS commands straight into `resistance_pct_set()`, `resistance_erg_set()`, `resistance_grade_set()`, `resistance_windspeed_set()`, `resistance_c_set()`, `resistance_crr_set()`, `resistance_drafting_set(1.0f)`, `resistance_level_set(0)`, and `user_profile_store()`.
   - Initialize `ble_ftms_init()` in `services_init()` (`ble_ant.c:320-338`) and call `ble_ftms_on_ble_evt(&m_ftms, p_ble_evt)` in `ble_evt_dispatch()` (`ble_ant.c:505-515`).
   - Call `ble_ftms_indoor_bike_data_send()` at **1 Hz** inside `cycling_power_send()` (every 4th tick of `m_ant_4hz_timer_id`, `ble_ant.c:560-580`).
   - Do **not** route FTMS `0x2AD9` indications through `libraries/bp_response_queue.c` (which is LIFO and ANT-slot coupled); answer `0x2AD9` immediately from `BLE_GATTS_EVT_WRITE`.
   - Emit `0x2ADA` status notifications when ANT+ remote buttons (`on_button_up`/`down`/`menu`) change resistance/mode while a BLE FTMS client is subscribed.
   - Update `advertising_init()` (`ble_ant.c:190-220`) with `0x1826` + FTMS Service Data AD (`0x16`), update `MIN_CONN_INTERVAL` / `MAX_CONN_INTERVAL` to `30–75 ms`, and update `conn_params_init()` (`ble_ant.c:402`) so `start_on_notify_cccd_handle` does **not** reference a removed `m_cps.cprc_handles.cccd_handle` (use `BLE_GATT_HANDLE_INVALID` or `m_ftms.ibd_handles.cccd_handle`).
   - Clean up `ble_cps.c` per §10.4 Option A (remove `0xE005`, `set_wahoo_uuid()`, `resistance_ack_encode()`, and fix `p_sccd_md = NULL` at `ble_cps.c:316`).
4. **Host unit tests (`emotion_test/services/test_ble_ftms.c` + `emotion_test/test.c`):**
   - `0x2ACC` / `0x2AD6` / `0x2AD8` exact byte layouts and endianness (verify Cadence bit is `0`).
   - `0x2AD2` flags (`0x0060`), speed conversion (`0.0`, `10.0 m/s → 3600`, clamp at `65535`), signed power (including `0`, negative/positive), resistance scaling.
   - `0x2AD9` control-permission gating (`0x05` before `0x00`, granted after `0x00`, cleared on `0x01` Reset / disconnect), invalid lengths (`0x03`), unsupported opcodes (`0x02`), calibration-active rejection (`0x04`).
   - `0x04` 1-byte (`uint8`) and 2-byte (`sint16`) resistance payloads; `0x05` ERG power bounds; `0x07` Start/Resume & `0x08` Stop/Pause; `0x11` Simulation parameter scaling, negative wind/grade sign handling, and `drafting_factor = 1.0f` reset; `0x12` wheel circumference conversion (`0.1 mm → mm`) and `<= 1800 mm` rejection.
   - Indication-busy queueing (1-slot pending response flushed on HVC).

## 10.6 Edge Scenarios, S310 Errata & Codebase Hazards

1. **S310 v2.0.0/2.0.1 `VLOC_USER` errata (DRGN-4406):** Per `s310_nrf51822_2.0.0_releasenotes.pdf` (p. 5), `VLOC_USER` pointers are unchecked and must reside in **RAM, not flash** (pointing to `const` flash HardFaults). Keep all FTMS attribute values in `BLE_GATTS_VLOC_STACK`.
2. **Indication pacing (`BLE_GATT_HVX_INDICATION`):** S310 allows only **one** unconfirmed indication in flight at a time (`NRF_ERROR_BUSY` otherwise). Track `ind_pending`, clear on `BLE_GATTS_EVT_HVC`, and coalesce/queue at most 1 pending control-point response.
3. **FTMS `0x04` (Set Target Resistance Level) width quirk:** FTMS v1.0 Table 4.16 specifies `uint8` (1 B, 0.1 unitless), whereas `0x2AD6`/`0x2AD2` use `sint16` and some clients send 2 bytes. Inspect `p_evt_write->len` and support both 1-byte and 2-byte payloads cleanly (confirm with Zwift/TrainerRoad captures during bring-up).
4. **`ble_conn_params` stale CCCD handle hazard:** `ble_ant.c:402` currently passes `m_cps.cprc_handles.cccd_handle`. When removing Wahoo `0xE005`, update `start_on_notify_cccd_handle` to `BLE_GATT_HANDLE_INVALID` (or `m_ftms.ibd_handles.cccd_handle`) so connection-parameter negotiation still fires cleanly.
5. **Debug build (`BLE_NUS_ENABLED`) check:** Adding NUS's 128-bit UUID consumes 18 B in `scanrsp` and extra S310 attribute table entries; verify debug + NUS builds separately if BLE UART logging is ever re-enabled.
6. **ANT+ FE-C / BLE FTMS arbitration:** Both protocols call the same `resistance_*()` APIs (last-writer-wins). During `calibration_is_active()`, reject FTMS control writes with Result Code `0x04` (Operation Failed) rather than silently dropping them.
7. **Disconnect cleanup:** On `BLE_GAP_EVT_DISCONNECTED`, reset `has_control = false`, `ind_pending = false`, pending response slot, and CCCD enable flags so the next client starts clean (and existing `on_ble_disconnected()` restarts advertising).

## 10.7 Verification & Rollout Sequence

1. **Host unit tests & release build (from `irt/firmware/`):**
   - Run `./docker-build.sh test` (all CuTest suites passing with zero `-Wall` warnings).
   - Run `./docker-build.sh` and inspect `IRT_V2_REV_A1_C_*.Map`:
     - `.bin` well under `121,856 B` (expected **~44–45.5 KB**, still under both `v2.1.1` baseline and the `59,904 B` dual-bank ceiling).
     - Free RAM (`__StackLimit - __HeapLimit`) >= **~700 B**.
     - Zero `libgcc.a` double-precision (`df*`) regressions (`0 B`).
2. **nRF51422 hardware bring-up:**
   - Flash via OTA DFU (`bootloader_v2`) and verify clean boot (`Page 0xF4` `lastErrorCode == 0`, zero `NRF_ERROR_NO_MEM` from S310 GATT registration).
   - Inspect advertised packets (`0x1826`, Service Data `0x01 0x20 0x00`), GATT table, reads (`0x2ACC`, `0x2AD6`, `0x2AD8`), 1 Hz `0x2AD2` notifications, and `0x2AD9` Write + Indication handshakes in **nRF Connect**.
3. **Real-app interoperability testing:**
   - **Zwift (iOS / Apple TV / macOS or Windows):** verify trainer appears as BLE Controllable + Power + Speed; test free-ride hills (Op `0x11` SIM grade/wind) and structured workout intervals (Op `0x05` ERG).
   - **TrainerRoad:** verify ERG mode (Op `0x05`) and Resistance mode (Op `0x04`).
   - **Wahoo SYSTM / Rouvy:** verify pairing and resistance control.
   - **Coexistence & power check:** run simultaneous ANT+ FE-C broadcast (head unit / PWA) + BLE FTMS session at `30–75 ms` connection interval; confirm ANT+ remote button presses emit `0x2ADA` status updates with zero radio drops or `0xF4` faults.
   - **Legacy CPS check:** verify standard BLE power-only pairing (`0x1818`) still works cleanly.
4. **Phase 10C (Optional firmware follow-up):** Wire FTMS Op `0x13` Spin Down Control and `0x2ADA` Op `0x14` Spin Down Status to `calibration.c`, and add `0x2AD3` Training Status if any tested app requires it. (See [Phase 10B](phase-10b-pwa-ble-ftms-mode.md) for PWA dual-transport BLE FTMS support.)
