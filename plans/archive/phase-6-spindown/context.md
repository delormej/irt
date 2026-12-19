# Phase 6 Context Report — On-Device ANT+ FE-C Spin-Down Calibration (`v2.1.0`)

**Workspace:** `/home/delormej/dev/inside-ride`  
**Baseline Firmware:** `v2.0.2` (`IRT_V2_REV_A1_C_2_0_2`)  
**Target Firmware:** `v2.1.0` (`irt/firmware/emotion/`, `irt/firmware/emotion_test/`, optional `irt_pwa/` client support)

---

## 1. Phase 6 Scope & Physics Background (Plan & Research Docs)

### 1.1 Master Plan & Phase 6 Spec
- **`plans/master_plan.md` (L34, L39–45):**
  - Locked physics constants (already shipped in `v2.0.2`):
    - Base drag: `K_drag = 0.015728f` N·s²/m², `F_rr = 15.018f` N (`DEFAULT_CA_DRAG`, `DEFAULT_CA_RR`).
    - Effective rotational inertia: `ROLLER_INERTIA_KG = 11.2f` kg (fixed hardware constant; triple-confirmed across 2014 `Crr Calcs` `10.83 kg`, 2026 4 Hz coastdowns `11.03–11.18 kg`, and 27 historical coastdowns IQR `10.83–13.05 kg`).
    - Eddy-current law (Pure Smythe $\alpha = 1.0$): `v_pk0 = 7.195f` m/s (`16.09 mph`), 33-point `uint16_t MAG_LUT_A10[33]` (`800..1600`, step `25`, scaled `×10`).
    - Per-unit calibration: multiplicative `k_gap` (default `1.00`) paired with mechanical `servo_offset` (`ACTUAL_SERVO_POS`).
    - Virtual drum thermal ODE: `C_drum = 2383.0f` J/K, `h0 = 1.14f` W/K, `h1 = 0.504f` W/(K·m/s), `alpha_Al = 0.0040f` /K.
- **`plans/phases/phase-6-spindown-calibration.md` (L1–26):**
  - **Step 6.1 (`libraries/calibration.c`):** Replace stubbed `calibration_progress()` with deterministic spin-down state machine driven by exact `1/2048 s` flywheel tick timestamps (`17.3913 ticks/m` from `speed.c`):
    - Require/prompt 5–10 min tire warmup (or minimum warm status) before mag-OFF $F_{\text{rr}}$ calibration; confirm mechanical `servo_offset` is already zeroed before fitting `k_gap`.
    - Command servo to calibration position (magnet OFF `2000` for base/tire drag, and/or reference position e.g. `1100` for `k_gap`) and guide rider to `Target Speed` (`~25 mph` / `11.2 m/s`).
    - Detect coast onset and record exact elapsed times $\Delta t$ across speed windows (e.g., `25→20`, `20→15`, `15→10`, `10→5 mph`) down to stop threshold.
    - Compute per-band power via energy balance: $\bar{P} = \frac{\frac{1}{2} M_{\text{eff}} (v_1^2 - v_2^2)}{\Delta t}$ (avoids noisy numerical $dv/dt$).
    - Fit and persist updated calibration parameters (`F_rr` / `k_gap`) to flash with sanity bounds; reject and preserve prior calibration if rider resumes pedaling or aborts mid-coast.
  - **Step 6.2 (`services/ant_fec.c`):**
    - Wire `case CALIBRATION_REQUEST_PAGE` (`0x01`) in `ant_fec_rx_handle()` → `HandleCalibrationRequestPage()`, parse spin-down request flag, enter calibration mode.
    - Populate `CalibrationInProgress_Send()` (Page `0x02`) with live `CalibrationStatus` (Spin-Down Pending), `CalibrationConditions` (temperature & speed status), `CurrentTemperature`, `TargetSpeed`, and `TargetSpinDownTime`.
    - Transmit Page `0x01` Calibration Response (3×) on completion/failure with `SpinDownSuccess`, temperature, and measured `SpinDownTime` (ms), and clear `resistance_calibration_required` in Page 25.
  - **Step 6.3 (`emotion_test/` & E2E):** Host unit tests for state machine, energy-balance extraction, re-pedaling abort, bounds checking, and Page `0x01`/`0x02` encoding + E2E verification from standard FE-C controller (Zwift / Garmin / `irt_pwa`).

### 1.2 Empirical Findings Relevant to Phase 6
- **`plans/research/v2-0-2-verification-ride-report.md`:**
  - **Tire Warm-Up Decay (L55–59, L72–85, L141–160):** On `v2.0.2`, mag-OFF implied $F_{\text{rr}}$ dropped monotonically: `17.16 N` (min 0–1) → `16.11 N` (min 4–5) → `15.49 N` (min 14–15). Across Dec 17 & Dec 18 warm rides, day-to-day warm $F_{\text{rr}}$ varied `15.30–15.49 N` vs. default `15.018 N` (`-1.8% to -2.9%`), explicitly noted as best addressed by Phase 6 spin-down.
  - **High-Speed Coastdown Physics (L111–125):** Pure coastdown $P_{\text{decel}} = -M_{\text{eff}} v\,dv/dt$ at servo `1250` (`dT = 9.7 °C`) matched $P_{\text{model}}$ within `±1–2%` over `18–25 mph` (`ratio 0.985–1.008`), tilted `+4.5%` above `27–30 mph`, and `-7% to -11%` at `8.5–16 mph`. Using energy balance over the core `25→5 mph` (or `22→10 mph`) range with fixed $K_{\text{drag}}$ and fitting $F_{\text{rr}}$ avoids overfitting noisy $K_{\text{drag}}$ from single coastdowns.
  - **NCT75 PCB Temperature (L24, L130–132):** Boot 60 ms one-shot read works (`20 °C` live at `t = 0`), but `pcb_temp_c` stayed flat at `20 °C` over a 15-min ride despite `m_drum_delta_t ≈ 10.6 °C`.
- **`plans/research/historical-2014-corpus-validation-report.md` (L101–104, L126–139, L155–162):**
  - Tire surface warmup time constant $\tau_{\text{tire}} = 101.8 \pm 29.5\text{ s} \approx 1.7\text{ min}$ (`4–13%` $F_{\text{rr}}$ drop cold→warm).
  - Housing `pcb_temp_c` is attenuated `0.06–0.41×` relative to true drum $\Delta T_{\text{drum}}$ and lags surges — never substitute `pcb_temp_c` for $\Delta T_{\text{drum}}$.
  - Multi-unit `k_gap` calibration assumes mechanical `servo_offset` is already properly zeroed (`dx_servo` cannot be separated from `k_gap` using only 1 mag-on servo position).
- **`plans/research/eddy-current-power-model-report.md` (L152–156, L170–173):**
  - Energy conservation during zero-pedaling coastdown: $-M_{\text{eff}}\, v\,\frac{dv}{dt} = P_{\text{base}}(v) + P_{\text{mag}}(x, v, T)$, and discrete $\frac{1}{2} M_{\text{eff}} \frac{v_1^2 - v_2^2}{\Delta t}$ telescopes cleanly without numerical differentiation noise.

### 1.3 Cortex-M0 Governance & Build Constraints (`plans/audits/phase-3-audit.md`)
- **MCU:** nRF51422_xxAA (ARM Cortex-M0, no hardware FPU, SoftDevice S310 v2.0.1).
- **Single-precision float rule:** Always suffix float literals with `f` (e.g. `0.5f`, `2.0f`) and use `fabsf`/`sqrtf` — avoid introducing new double-precision soft-float (`__aeabi_d*`) calls. *(Note: `v2.0.2` Map still links `__aeabi_d2uiz`, `__aeabi_ddiv`, `__aeabi_dsub`, `__aeabi_d2iz`, `__aeabi_dcmp*` from legacy code such as `main.c:878` `1024.0 * temp` or SDK/services; Phase 6 must not add new double usage.)*
- **NaN & divide-by-zero guards:** Use `!(x > 0.0f)` rather than `x <= 0.0f` when guarding floats against `NaN`.
- **20-bit RTC1 masking:** Every `1/2048 s` timestamp difference must mask with `& 0xFFFFFu` (`SPEED_TS_MASK_20BIT`).
- **Build & Test workflow:** Docker toolchain (`./irt/firmware/docker-build.sh package` / `./irt/firmware/docker-build.sh test`); never hand-edit `.Map`/`.hex`.

---

## 2. Current Build, Flash & RAM Budget (`v2.0.2`)

Measured verbatim from `irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_0_2.Map` and `size IRT_V2_REV_A1_C_2_0_2.elf`:

| Region / Metric | Address / Range | Used | Total Limit | Headroom |
| :--- | :--- | ---: | ---: | ---: |
| **FLASH** (`ORIGIN 0x1d000`) | `0x0001d000..0x00040000` | `.text` `42,844 B` (`0xa75c`) + `.data` `332 B` (`0x14c`) = **`43,176 B`** (`.bin` = `43,184 B`; `size` `text=42852`) | `143,360 B` (`0x23000`) | **`100,176 B`** (`69.9%` free) |
| **RAM** (`ORIGIN 0x20002400`) | `0x20002400..0x20003f80` | `.data` `332 B` + `.bss` `3,248 B` (`0xcb0`) + `.heap` `512 B` (`0x200`) + `.stack_dummy` `2,048 B` (`0x800`) | `7,040 B` (`0x1b80`) | **`896 B`** (`0x380` = `__StackLimit 0x20003780 - __HeapLimit 0x20003400`) |
| **RAM2 (`.NoInit`)** | `0x20003f80..0x20004000` | `20 B` (`0x14`: `4 B` `m_battery_start_ticks` + `16 B` `irt_boot_diag_t`) | `128 B` (`0x80`) | **`108 B`** |

> **Critical Budget Constraint:** Flash has ~100 KB free, but **RAM headroom is only `896 B`** (`__HeapLimit = 0x20003400`, `__StackLimit = 0x20003780`). Any static buffers in `calibration.c` or `ant_fec.c` must be kept compact (ideally `< 120–160 B` total `.bss` and shallow stack frames with no large local float arrays).

- **`irt/firmware/emotion/Makefile`:**
  - `SW_REVISION_MAJ := 2`, `SW_REVISION_MIN := 0`, `SW_REVISION_BLD := 2` (L95–97) → bump to `2.1.0` for Phase 6.
  - Auto-globs `C_SOURCE_FILES` from `./*.c`, `./**/*.c`, `./**/**/*.c` (L15–17), so `libraries/calibration.c` is **already compiled and linked** (`_build/calibration.o`).
  - `CFLAGS += -DS310_V2 -DDEBUG -DUSE_BATTERY_CHARGER`; `LDFLAGS += -lm`; `BOARD = BOARD_IRT_V2_REV_A1`.
- **`irt/firmware/docker-build.sh`:**
  - `./docker-build.sh` / `./docker-build.sh emotion` runs `make package` in `firmware/emotion`.
  - `./docker-build.sh test` runs `make && ./test.exe && ./test_power_speed.exe && ./test_ant_bp.exe` in `firmware/emotion_test` (L93).

---

## 3. Verbatim Firmware Inventory

### 3.1 `libraries/calibration.h` & `libraries/calibration.c` (Current Stub)
- **`calibration.h` (L1–22):**
  - `bool calibration_in_progress;` (L11 — **bug:** tentative definition in header without `extern`! Compiles only because `-fcommon` / single TU linkage; should become `extern bool` or getter function `bool calibration_is_active(void)`).
  - `void calibration_start();` (L14)
  - `void calibration_end();` (L17 — **bug:** mismatched name! `calibration.c` defines `void calibration_stop(void)` at L24, never `calibration_end`).
  - `calibration_status_t* calibration_progress(irt_context_t* p_context);` (L20)
- **`calibration.c` (L1–47):**
  - `static calibration_status_t calibration_state;` (L8).
  - `calibration_start(void)` (L12–20): sets `calibration_in_progress = true`, `calibration_state.spin_down = 1`, `led_set(LED_CALIBRATION_ENTER)`.
  - `calibration_stop(void)` (L24–29): sets `calibration_in_progress = false`, `led_set(LED_CALIBRATION_EXIT)`.
  - `calibration_progress(irt_context_t* p_context)` (L32–47): **pure no-op stub** containing only pseudocode comments; returns `&calibration_state` unchanged.
- **`libraries/irt_common.h` (L140–146):**
  ```c
  typedef struct {
      uint8_t     status : 2;      // 0 = not requested, 1 = requested, 2 = in progress, 3 = finished
      uint8_t     zero_offset : 1; // Flagged if requested
      uint8_t     spin_down : 1;   // Flagged if requested
      uint8_t     temperature : 2; // Status of whether temp is too low or OK
      uint8_t     speed : 2;       // Status if speed is too low or OK.
  } calibration_status_t;
  ```
  - *(Note: `calibration_status_t` currently has **no fields** for `target_speed_mps`, `target_spindown_ms`, `measured_spindown_ms`, `spindown_success`, `temperature_c`, or response transmission state — needs expansion or a dedicated result struct to drive Page `0x02` and Page `0x01`.)*

### 3.2 `services/ant_fec.h` & `services/ant_fec.c` (Existing FE-C Calibration & Queue Code)
- **`ant_fec.h`:**
  - Page IDs (L18–29): `CALIBRATION_REQUEST_PAGE = 0x01`, `CALIBRATION_PROGRESS_PAGE = 0x02`, `GENERAL_FE_DATA_PAGE = 16`, `GENERAL_SETTINGS_PAGE = 17`, `SPECIFIC_TRAINER_PAGE = 25`, `BASIC_RESISTANCE_PAGE = 48`, `TARGET_POWER_PAGE = 49`, `WIND_RESISTANCE_PAGE = 50`, `TRACK_RESISTANCE_PAGE = 51`, `FE_CAPABILITIES_PAGE = 54`, `USER_CONFIGURATION_PAGE = 55`, `COMMAND_STATUS_PAGE = 71`.
  - `FEC_Page2` struct (L42–51) — **already defined** (8 bytes):
    ```c
    typedef struct {
        uint8_t DataPageNumber;          // 0x02
        uint8_t CalibrationStatus;       // bit 6 = Zero Offset Pending, bit 7 = Spin-Down Pending
        uint8_t CalibrationConditions;   // bits 4-5 = Temp Condition, bits 6-7 = Speed Condition
        uint8_t CurrentTemp;             // 0.5 C/LSB, offset -25 C, 0xFF invalid
        uint8_t TargetSpeedLSB;          // 0.001 m/s, 0xFFFF invalid
        uint8_t TargetSpeedMSB;
        uint8_t TargetSpinDownTimeLSB;   // 1 ms, 0xFFFF invalid
        uint8_t TargetSpinDownTimeMSB;
    } FEC_Page2;
    ```
  - **Missing struct:** No `FEC_Page1` struct yet for Calibration Request & Response (`0x01`: Byte 0 = `0x01`, Byte 1 = Request/Response bitmask `[bit 6 = Zero Offset, bit 7 = Spin-Down]`, Byte 2 = `0xFF`, Byte 3 = Temp `0.5 °C` offset `-25 °C` / `0xFF`, Bytes 4–5 = Zero Offset `0xFFFF`, Bytes 6–7 = Spin-Down Time ms / `0xFFFF`).
  - `FEC_Page25` (L77–88): `TrainerStatusBit:4` holds `bike_power_calibration_required` (bit 0), `resistance_calibration_required` (bit 1), `user_configuration_required` (bit 2), reserved (bit 3) — encoded at `ant_fec.c:283–287`.
  - Public API (L172–183): `ant_fec_tx_init`, `ant_fec_tx_start`, `ant_fec_tx_send`, `ant_fec_rx_handle`, `ant_fec_calibration_send(irt_context_t*, calibration_status_t*)`, `ant_fec_power_adjust_send`.
- **`ant_fec.c`:**
  - `CalibrationInProgress_Send(calibration_status_t * p_calibration_status)` (L401–410): **stub** — sends zero-filled `FEC_Page2` with only `.DataPageNumber = 0x02` (`p_calibration_status` unused!).
  - `HandleCalibrationRequestPage(uint8_t* buffer)` (L587–592): **unused static function** (`TODO: Indicate which TYPE of calibration requested from buffer[1]`; calls `mp_evt_handlers->on_request_calibration()`).
  - `ant_fec_calibration_send(irt_context_t*, calibration_status_t*)` (L940–957): **broken stub** — comment says *"If ending calibration, send page 0x01 3 times. If in calibration mode, alternate page 0x02 and 0x10, until complete"*, **but `static uint8_t count = 0;` is NEVER incremented**, so it only ever sends Page `0x02` and never sends Page `0x10` or Page `0x01`!
  - `ant_fec_rx_handle(ant_evt_t * p_ant_evt)` (L1038–1129):
    - Checks `if (p_ant_evt->event == EVENT_RX)` (L1045; note in S310 `EVENT_RX = 0x80` covers broadcast, acknowledged, and burst packets on `ANT_FEC_TX_CHANNEL`).
    - **L1050–1052:** `case CALIBRATION_REQUEST_PAGE: break;` — **completely unwired!**
    - L1054–1059: resistance pages (`0x30`, `0x31`, `0x32`, `0x33`) still call `HandleResistancePages()` unconditionally even if `calibration_in_progress` is true.
  - `ant_fec_tx_send(irt_context_t*)` (L961–1034): calls `dequeue_request()` first; otherwise cycles Pages `16`, `25`, `17`, `0xF1`, `0x52` (every 61), `0x50` (64/65), `0x51` (128/129), `0xF4` (125).
  - `IRTSettingsPage_Send()` (L414–431): sends `ca_drag * 1e6` (`uint16_t`), `ca_rr * 1e3` (`uint16_t`), `servo_offset`, `settings & 0xFF` on Page `0xF2`.

### 3.3 `libraries/fec_req_queue.h` & `libraries/fec_req_queue.c`
- Deduplicating 16-entry ring buffer (`52 B` struct, `FEC_REQ_MAX_TX_COUNT = 3u`, `FEC_REQ_MAX_CONSECUTIVE = 3u`, `FEC_REQ_MAX_TX_ERRORS = 3u`).
- `fec_req_page_is_supported()` (L24–41) currently allows: `80, 81, 54, 55, 50, 51, 71, 0xF2, 0xF3, 0xF4`.
- **Important:** `0x01` (`CALIBRATION_REQUEST_PAGE` / Calibration Response) is **not** in `fec_req_page_is_supported()`. If Phase 6 queues the 3× Page `0x01` completion response via `fec_req_queue_enqueue(&m_request_queue, CALIBRATION_REQUEST_PAGE, 3u)`, `fec_req_page_is_supported()` and `dequeue_request()` in `ant_fec.c` will need `case CALIBRATION_REQUEST_PAGE` (note `test_fec_req_queue.c:27` tests the exact supported list!). Alternatively, `ant_fec_calibration_send()` can transmit the 3× Page `0x01` directly before clearing `calibration_in_progress` (and/or enqueue it via `fec_req_queue`).

### 3.4 `libraries/speed.h`, `libraries/speed.c`, `speed_event_fifo.h`, `irt_peripheral.c`
- **Flywheel geometry (`speed.c:42–44`):**
  - `FLYWHEEL_TICK_PER_REV = 2u`
  - `FLYWHEEL_ROAD_DISTANCE = 0.115f` m/rev (2.25× belt ratio: `22.5 cm / 10 cm`)
  - `FLYWHEEL_TICK_PER_METER = (1.0f / 0.115f) * 2.0f = 17.391304f` ticks/m (`0.0575 m/tick`).
- **Timestamp source (`irt_peripheral.c:311–314`):**
  - `uint32_t timestamp_get(void) { return (NRF_RTC1->COUNTER >> 4); }`
  - Strict 20-bit `[0, 0xFFFFF]` in `1/2048 s` (`488.28 µs/tick`); wraps every **`512.0 s`** (`8 min 32 s`).
- **ISR & Snapshot (`speed.c:54–56, 82–90, 352–365`):**
  - `on_flywheel_tick` GPIOTE ISR records `m_lastSpeedEvent.event_time_2048 = timestamp_get();` and increments `uint16_t accum_flywheel_ticks`.
  - `speed_calc()` (called at 4 Hz in `ant_4hz_timeout_handler`) takes a lock-free snapshot into `m_speed_fifo` (`SPEED_EVENT_CACHE_SIZE = 16`, i.e., `3.75 s` @ 4 Hz), computes exact `v_raw` from `(d_ticks / 17.3913) / (d_time_2048 / 2048.0f)` with `SPEED_TS_MASK_20BIT = 0xFFFFFu`, and pushes `v_raw` into a 6-sample (`1.5 s` @ 4 Hz) causal boxcar (`m_v_filt_curr`, `m_v_filt_prev`).
  - `SPEED_IDLE_STREAK_LIMIT = 8u` (2.0 s zero ticks) guards against stale `>512 s` idle timestamps.
- **Public API (`speed.h:31–75`):**
  - `speed_average_mps(uint8_t seconds)`, `speed_accel_mps2(uint8_t seconds)`, `speed_window_stats(float span_s, float age_s, float* p_avg_mps, float* p_accel_mps2)`, `speed_filtered_mps(float* p_v_curr, float* p_v_prev, float* p_dt_s)`, `speed_last_dt_s(void)`, `flywheel_ticks_get(void)`, `seconds_2048_get(void)`, `speed_distance_get(void)`.
  - **Subtlety for Phase 6:** `seconds_2048_get()` truncates `m_lastSpeedEvent.event_time_2048` to `uint16_t` (wrapping every `32 s`!), whereas `m_speed_fifo` holds full 20-bit `event_time_2048` (`512 s` wrap) and `accum_flywheel_ticks`. Exposing `speed_last_event_get(speed_event_t* p_event)` returning the latest `m_speed_fifo` snapshot gives exact `1/2048 s` tick-aligned `(event_time_2048, accum_flywheel_ticks)` without 32 s truncation or ISR tearing.

### 3.5 `libraries/magnet.h` & `libraries/magnet.c`
- **Positions (`magnet.h:25–27`):**
  - `MAGNET_POSITION_OFF = 2000u` (parked)
  - `MAGNET_POSITION_MIN_RESISTANCE = 1600u` ($A(x) = 0$ for $x \ge 1600$)
  - `MAGNET_POSITION_MAX_RESISTANCE = 800u`
- **Calibration struct (`magnet.h:38–46`, static-asserted `40 B`):**
  ```c
  typedef struct mag_calibration_factors_s {
      int16_t  gap_offset;   // Offset 0 (2B): signed 0.1% delta from 1.0 (0 or -1 => k_gap = 1.0f)
      uint16_t version;      // Offset 2 (2B): 0xFFFF erased, 2 = MAG_CAL_VERSION
      float    v_pk0;        // Offset 4 (4B): cold peak-force speed (m/s), default 7.195f
      uint8_t  reserved[32]; // Offset 8..39 (32B)
  } mag_calibration_factors_t;
  ```
- **Model functions (`magnet.c:33–153`):**
  - `MAG_LUT_A10[33]`: `5997u` (`800`) down to `0u` (`1600`), step `25` (`MAG_LUT_STEP`). At `x = 1100` (index `12`): `MAG_LUT_A10[12] = 3563u` → `A(1100) = 356.3 W`.
  - `magnet_k_gap()`: returns `1.0f` if `gap_offset == 0 || gap_offset == -1` (`MAG_GAP_OFFSET_UNINIT`), else `clamp(1.0f + (float)gap_offset / 1000.0f, 0.25f, 2.50f)` (`MAG_K_GAP_MIN = 0.25f`, `MAG_K_GAP_MAX = 2.50f`).
  - **Sentinel trap:** `gap_offset == -1` (`-0.1%`) is treated as `1.0f` (`MAG_GAP_OFFSET_UNINIT`)! When encoding a fitted `k_gap` into `int16_t gap_offset = round((k_gap - 1.0f) * 1000.0f)`, map `-1` to `0` so a valid `-0.1%` result isn't misread as uninitialized.
  - `eddy_a_of_x(uint16_t position)`, `eddy_speed_factor(float speed_mps, float drum_delta_t)`, `magnet_watts(v, pos)`, `magnet_watts_thermal(v, pos, dT)`, `magnet_get_drum_delta_t()`, `magnet_set_drum_delta_t(float)`.

### 3.6 `libraries/power.h` & `libraries/power.c`
- `power_magoff(float speed_mps)` (L101–130): `((ca_drag * v * v) + ca_rr) * v`.
- `power_calc(irt_context_t* p_meas)` (L132–165): computes `p_base + p_mag + p_accel` (`0.5f * ROLLER_INERTIA_KG * (v_curr^2 - v_prev^2) / dt_s`), updates virtual drum thermal ODE (`THERMAL_C_DRUM = 2383.0f`, `THERMAL_H0 = 1.14f`, `THERMAL_H1 = 0.504f`, `THERMAL_MAX_DELTA_T = 120.0f`), clamps `[0, 4094 W]`.
- `power_drum_delta_t_get(void)` / `power_thermal_step(v, servo_pos, dt_s)` / `power_thermal_reset(void)`.

### 3.7 `libraries/resistance.h`, `libraries/resistance.c`, `libraries/nrf_pwm.c`
- **Servo offset (`resistance.c:31, 152–159, 174–235`):**
  - `ACTUAL_SERVO_POS(POS) = (POS) + mp_user_profile->servo_offset`.
  - `resistance_servo_position()` returns `raw - servo_offset` (or `MAGNET_POSITION_OFF` if `raw == 0 || raw == 2000`).
  - `resistance_position_set(uint16_t servo_pos, uint8_t smooth_steps)`: clamps `< 800` to `800`, and if `servo_pos != 1600 && (servo_pos + servo_offset) > 2000` parks at `2000`.
  - `resistance_level_set(0)` sets `mode = RESISTANCE_SET_STANDARD`, `level = 0`, and moves to `RESISTANCE_LEVEL[0]` (default `2000`, though user-customizable via burst servo positions — calibration should command `resistance_position_set(MAGNET_POSITION_OFF, 0)` directly rather than assuming `RESISTANCE_LEVEL[0] == 2000`).
- **Adjustment timer (`resistance.c:67–68, 103–108, 534–561`):**
  - `m_adjust_timer_id` (single-shot) runs when `mode == RESISTANCE_SET_ERG || mode == RESISTANCE_SET_SIM`. Calling `resistance_level_set(0)` switches mode to `RESISTANCE_SET_STANDARD`, **but does NOT call `app_timer_stop(m_adjust_timer_id)`!** Expose `resistance_calibration_hold(uint16_t servo_pos)` (or stop timer cleanly) and guard incoming FE-C resistance commands during calibration.
- **Servo settling time (`nrf_pwm.c:32, 298–301, 330–365`):**
  - PWM frame period is `20 ms`. `pwm_is_moving()` returns `true` for the first `15` periods (`300 ms`) or while `m_step_us != 0`. Physical servo transit from `800 → 2000` takes `~300–500 ms`. Spin-down calibration should wait until `!pwm_is_moving()` (and servo at target) before accepting coast onset.

### 3.8 `libraries/user_profile.h` & `libraries/user_profile.c`
- **`PROFILE_VERSION = 20u`** (`user_profile.h:20`). Struct `user_profile_t` is static-asserted **`108 bytes`** (L78).
- Relevant fields (`user_profile.h:54–76`): `ca_temp`, `servo_offset`, `ca_drag` (`DEFAULT_CA_DRAG = 0.015728f`, `MAX_CA_DRAG = 0.065535f`), `ca_rr` (`DEFAULT_CA_RR = 15.018f`, `MAX_CA_RR = 65.535f`), `ca_mag_factors` (`40 B`).
- **Flash persistence (`user_profile.c:258–368`, `pstorage.c:937–1052`):**
  - `pstorage` uses SoftDevice async flash API (`PSTORAGE_CMD_QUEUE_SIZE = 10`).
  - `user_profile_store()` calls `pstorage_clear()` + `pstorage_store()` into the queue without checking `m_profile_updating`. Call at most once on calibration success from 4 Hz/scheduler context (never from ISR), check return code, and consider exposing `user_profile_store_sched()` (fixing `static uint8_t retry = 0;` not resetting on `NRF_SUCCESS` at `user_profile.c:264–282`).

### 3.9 `libraries/temperature.h` & `libraries/temperature.c`
- NCT75 I2C sensor (`0x48`), 12-bit two's complement (`0.0625 °C/LSB`), single-shot mode.
- `main.c:1916–1917` reads at boot (60 ms delay); `sensor_read_timeout_handler()` re-reads every `128.768 s`. `temperature_read()` is non-blocking (`0 ms`).
- **ANT+ FE-C temperature wire encoding (Pages `0x01` & `0x02`):** `uint8_t`, `0.5 °C/LSB`, offset `-25.0 °C` (range `-25.0` to `+102.0 °C`; `0xFF` = invalid).

### 3.10 `main.c`, `ble_ant.h`, `ble_ant.c`, `irt_led.c`
- **4 Hz Main Loop (`main.c:513–607`, `ant_4hz_timeout_handler`):**
  - `boot_diag_tick_4hz()`, `update_resistance_state()`, `speed_calc()`, `WDT_RELOAD()` (when `instant_speed_mps > 0.0f`), `power_calc()` / `power_thermal_step()`.
  - Calibration branch (L582–599): when `calibration_in_progress`, calls `calibration_progress(&m_current_state)` and `ant_fec_calibration_send(&m_current_state, p_state)` instead of `cycling_power_send()` / `ant_fec_tx_send()`.
- **Calibration Trigger & Callbacks:**
  - `ble_ant.h:115`: `void (*on_request_calibration)(void);`
  - `main.c:1635–1641`: `on_request_calibration()` calls `resistance_level_set(0); calibration_start();`.
  - `main.c:1044–1051`: `on_button_long_menu()` calls `on_request_calibration()`.
  - `main.c:991–1017`: **Legacy conflict!** `on_button_up()` / `on_button_down()` call `crr_adjust()` (legacy `ca_intercept`) when `calibration_in_progress` is true.
- **LED feedback (`irt_led.c:253–276`):** `LED_CALIBRATION_ENTER` (red fast blink 3× repeating), `LED_CALIBRATION_EXIT` (restores BLE LED).
- **Page 25 `resistance_calibration_required` (`main.c:107`, `ant_fec.c:285`):** Initialized to `0`; never modified yet.

---

## 4. Unit Test Harness (`irt/firmware/emotion_test/`)

- **Framework:** CuTest (`cutest/CuTest.{h,c}`), host `gcc -g -Wall -fcommon -DANT_STACK_SUPPORT_REQD -DNRF51 ... -lm -std=gnu99`.
- **Existing binaries run by `./irt/firmware/docker-build.sh test`:**
  1. `test.exe` (includes `test_resistance.c` which defines strong stubs for `speed_*`, `pwm_*`, `app_timer_*` — cannot link `speed.c`).
  2. `test_power_speed.exe` (links real `speed.c`, `speed_event_fifo.c`, `power.c`, `magnet.c`).
  3. `test_ant_bp.exe` (links real `ant_bike_power.c`, `speed_event_fifo.c`, `ctf_power.c`, `ctf_offset.c`).
- Dedicated `test_calibration.exe` target can link real `calibration.c` + `speed.c` + `magnet.c` + `power.c` + pure FE-C Page `0x01`/`0x02` helpers without stub collisions; must be added to both `emotion_test/makefile` and `irt/firmware/docker-build.sh:93`.

---

## 5. Client Status (`irt_pwa/`)

- **Zero ANT+ FE-C Page `0x01` / `0x02` support exists today** in `irt_pwa/src/ant/irtProtocol.ts`, `useAntDevice.ts`, or `antRecorder.ts`.
- Full support exists for Page `0xF2`, Page `0xF0` Subpage `32` (`gap_offset`), Page `0xF3`, Page `0x37`, Page `0xF4`, and `sendAcknowledged()` over WebUSB ANT+.
- Adding minimal FE-C Page `0x01`/`0x02` codec + Spin-Down Calibration UI in `irt_pwa` is straightforward and enables immediate E2E testing alongside Zwift/Garmin.

---

## 6. Key Subtleties, Edge Cases & Risks

1. **ANT+ FE-C Page `0x01` / `0x02` Conformance:**
   - Zero-offset-only request (`0x40` without `0x80`) → reply immediately with Page `0x01` Failure (`Byte 1 = 0x00`).
   - Alternate Page `0x02` and Page `0x10` during calibration so Zwift/Garmin display live speed while guiding up to `TargetSpeed`.
   - Guarantee 3× Page `0x01` Response delivery on completion or abort/failure before returning to normal telemetry (or via `fec_req_queue`).
2. **Resistance Commands & Mode Interactions During Calibration:**
   - Stop `m_adjust_timer_id`, command servo directly to target calibration position (`2000` / `1100`), guard incoming FE-C/Wahoo resistance commands while active, and remove legacy `crr_adjust()` button hook.
3. **Physics & Energy-Balance Extraction:**
   - Work-energy over contiguous speed bands (e.g. `10.5→8.5→6.5→4.5→2.5 m/s` or `23→19→15→11→7 mph`) using exact 20-bit `1/2048 s` tick timestamps and tick counts (`Δs = Δticks / 17.391304`).
   - Detect re-pedaling/braking via monotonic speed check + band-to-band residual consistency.
   - Standard FE-C `0x01` (`0x80`) only has 1 spin-down bit: decide cleanly how Mag-OFF `F_rr` vs optional Mag-ON `k_gap` (with live `m_drum_delta_t`) are triggered.
4. **Warmup & `Temperature Condition`:**
   - Never gate `Temperature Condition` on PCB temp rising (stays flat ~20 °C); don't hard-lock out Zwift/Garmin with permanent `Too Low (0b01)`.
5. **Flash Persistence Safety:**
   - Persist at most once on verified pass, check return status, fix `profile_update_sched` retry reset if used, never corrupt prior calibration on abort/out-of-bounds.
6. **RAM Budget (`896 B` headroom):**
   - Keep calibration static `.bss` compact (`< 120–160 B`) and stack frames shallow.
