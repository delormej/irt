# Phase 3 Technical Implementation Plan: Eddy-Current Power, Inertia & Thermal Model (nRF51822 Firmware)

**Status:** ✅ Complete & Audited `PASS` (`v2.0.0`) — [Phase 3 Audit](../audits/phase-3-audit.md)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Firmware:** `irt/firmware/emotion/` (nRF51422_xxAA, ARM Cortex-M0, S310 v2.0.1, nRF51 SDK 7.2)  
**Host Unit Tests:** `irt/firmware/emotion_test/` (CuTest + native `gcc`)  
**Locked Physics Reference:** `irt/python/model_v2/output/fitted_params.json` (`selected_with_thermal`) & [Phase 2 Results](phase-2-model-analysis-and-validation.md)

> **Scope Boundary:** Phase 3 covers `irt_peripheral.c`, `magnet.h/.c`, `power.h/.c`, `speed.h/.c`, `resistance.h/.c`, `user_profile.h/.c`, `main.c`, `services/ant_fec.c` (Page 25 clamp & `0xF2` check), `irt_common.h`, `docker-build.sh` (`test` runner), and `emotion_test/`.  
> **Out of Scope:** Phase 4 (OTA/ride), Phase 5 (`calibration.c` / Page `0x01`/`0x02`), Phase 6 (Page `0xF4` `.NoInit` diagnostics), and `irt_pwa` / `irt_cli` UI/protocol updates (note: Subpage `32` `gap_offset` wire-scale follow-up tracked in Section 2.2).

---

## 1. System & Timing Architecture

### 1.1 Execution Cadence & Call Graph

All periodic telemetry and model evaluation is driven by `m_ant_4hz_timer_id` (`ANT_4HZ_INTERVAL = 250 ms` = **4 Hz**, `APP_TIMER_PRESCALER = 0`) and `m_adjust_timer_id` (single-shot, default `3 s`) in `app_scheduler` context (never in ISR):

```
GPIOTE ISR (PIN_FLYWHEEL, both edges, APP_IRQ_PRIORITY_LOW)
  └─ speed.c::on_flywheel_tick()
       ├─ m_lastSpeedEvent.event_time_2048 = timestamp_get()  [NRF_RTC1->COUNTER >> 4, 20-bit 1/2048 s]
       └─ m_lastSpeedEvent.accum_flywheel_ticks++             [17.3913 ticks/m]

app_timer (4 Hz = 250 ms) ──► main.c::ant_4hz_timeout_handler()
  ├─ 1. update_resistance_state() ──► resistance_poll()       [PM avg reset after ramp]
  ├─ 2. speed_calc(&m_current_state)                          [UPGRADE 2 Hz → 4 Hz]
  │      ├─ Lock-free snapshot of m_lastSpeedEvent -> m_speed_fifo[16]
  │      ├─ v_raw = speed_calc_mps(*prev, *curr)              [20-bit masked 1/2048 s tick dt]
  │      ├─ dt_s  = ((now_2048 - m_prev_calc_time_2048) & 0xFFFFFu) / 2048.0f  [clamped 0.10..1.00 s]
  │      ├─ 6-sample (1.5 s) causal boxcar -> (v_filt_curr, v_filt_prev)
  │      └─ p_meas->instant_speed_mps = v_raw
  ├─ 3. Watchdog, Power & Virtual Drum Thermal ODE:
  │      ├─ if (v_raw > 0.0f):
  │      │     WDT_RELOAD();                                  [Always reload when moving, even if PM paired]
  │      │     if (!pm_paired):
  │      │       power_calc(&m_current_state)
  │      │         ├─ P_base  = power_magoff(v_raw)
  │      │         ├─ P_mag   = magnet_watts(v_raw, servo_pos)  [uses m_drum_delta_t]
  │      │         ├─ P_accel = 0.5 * M_eff * (v_filt_curr^2 - v_filt_prev^2) / dt_s
  │      │         ├─ power_thermal_update_from_pmag(v_raw, P_mag, dt_s)
  │      │         └─ instant_power = clamp(round(max(0, P_base + P_mag + P_accel)), 0, 4094)
  │      │     else (pm_paired):
  │      │       power_thermal_step(v_raw, servo_position, speed_last_dt_s())
  │      └─ else (v_raw <= 0.0f):
  │            m_current_state.instant_power = 0;
  │            power_thermal_step(0.0f, servo_position, speed_last_dt_s())
  └─ 4. cycling_power_send() [ANT 4 Hz / BLE 1 Hz], ant_fec_tx_send() [4 Hz], ant_sp_tx_send()

app_timer (single-shot, power_adjust_seconds = 3 s) ──► resistance.c::adjustment_timeout_handler()
  └─ resistance_adjust(allow_pm_update=true)
       ├─ speed_mps = speed_average_mps(power_average_seconds)
       ├─ pm_fb = calc_avg_magoff_watts(power_average_seconds, speed_mps, allow_pm_update)
       └─ adjust_to_target(mode, speed_mps, &pm_fb)
            ├─ if (speed_mps < min_adjust_speed_mps / 10.0f) -> park at 1600, TARGET_SPEED_TOO_LOW
            ├─ if (pm_fb.pm_valid && |m_pm_offset_watts| < 200 W && (pm_fb.base + m_pm_offset_watts) > 0)
            │     magnet_position_adjust(...)
            └─ else: feedforward magnet_position(speed_mps, target - (P_base + m_pm_offset_watts), &limit)
```

### 1.2 Live Codebase Finding: 2 Hz → 4 Hz Upgrade in `main.c` & `speed.c`

Currently `main.c:504` gates `speed_calc()` and `power_calc()` with `if (event_count % 2 == 0 || calibration_in_progress)` (2 Hz), and `speed.c:171,192` hardcodes `events = seconds * 2`.
- **Change:** Remove the `% 2` gate in `main.c` so `speed_calc()` runs at **4 Hz (250 ms)**, matching the Phase 2 `vel_filter_s = 1.5 s` (`6` samples at 4 Hz) bake-off and providing fresh 4 Hz speed/power on FE-C Pages 16 & 25.
- **FIFO sizing (`SPEED_EVENT_CACHE_SIZE = 16`):** Keep `16` (shared with `ant_bike_power.c` and `ctf_power.c`, both already 4 Hz). At 4 Hz, `15` intervals = `3.75 s` max lookback, which covers `DEFAULT_POWER_AVERAGE_SECONDS = 3` (`12 <= 15`) with **zero** extra RAM in `ant_bike_power.c`/`ctf_power.c` and zero breakage of `test_speed_fifo.c`. Note that both speed and PM averaging windows cap at `3.75 s` for configured `seconds >= 4`. Update `speed.c` to `SPEED_SAMPLE_HZ = 4u`.

### 1.3 Cortex-M0 & S310 Resource Budget

- **CPU / Math:** Cortex-M0 has **no hardware FPU** and no hardware integer divide. Replacing `curve_coeff()`, cubic Horner evaluation, and `position_root()` with `MAG_LUT_A10[33]` linear interpolation + 5-step binary search cuts per-tick CPU work (< ~50 µs per 4 Hz cycle at 16 MHz). Use single-precision `float` literals (`f` suffix) throughout — including fixing existing `double` literals in `power.c:110-112` and `resistance.c:559` (`grade > 2.0f || grade < -2.0f`) — so modified files do not pull `__aeabi_d*` soft-float double routines. *(Note: LTO already strips unused `math/*.c` transcendental objects in the baseline build.)*
- **Current Binary Baseline (`_build/IRT_V2_REV_A1_C_1_15_7.elf` / `.Map`):**
  - Flash: `text = 40,680 B`, `data = 328 B` (`41,008 / 143,360 B` = `28.6%` of `FLASH` `0x1D000..0x3FFFF`).
  - RAM: `data = 328 B`, `bss = 3,168 B`, `heap = 512 B`, `stack = 2,048 B` (`__HeapLimit = 0x200033A8`, `__StackLimit = 0x20003780` → **`984 bytes` free RAM headroom**).
- **Phase 3 Delta:**
  - `.rodata` (Flash): `+66 B` (`MAG_LUT_A10[33]`), offset by smaller cubic-free `magnet.c` `.text`.
  - `.bss` (RAM): `~+52 B` total (`speed.c`: `44 B` for 6-sample `m_v_hist[6]` + boxcar/`dt_s` state; `power.c` + `magnet.c`: `8 B` for `m_drum_delta_t`), leaving **`> 920 bytes`** RAM headroom.

---

## 2. Calibration & Flash Compatibility Design

### 2.1 Struct Layout (`magnet.h` & `user_profile.h`)

Preserve the exact **`40`-byte** footprint of `mag_calibration_factors_t` and **`108`-byte** footprint/offsets of `user_profile_t` so OTA flashing over `PROFILE_VERSION = 19` never shifts `servo_offset` (offset `16`), `servo_positions`, `ca_drag` (offset `40`), `ca_rr` (offset `44`), `user_weight_kg`, `power_meter_ant_id`, or `min_adjust_speed_mps`.

```c
// In magnet.h
#define MAG_CAL_VERSION                  2u
#define MAG_V_PK0_MPS                    7.195f
#define MAG_GAP_OFFSET_UNINIT            (-1)
#define MAG_K_GAP_MIN                    0.25f
#define MAG_K_GAP_MAX                    2.50f

typedef struct mag_calibration_factors_s
{
    int16_t     gap_offset;     // Offset 0 (2B): signed 0.1% delta from 1.0 (0 or -1 => k_gap = 1.0f)
    uint16_t    version;        // Offset 2 (2B): replaces low_speed_mps; 0xFFFF erased, 2 = Eddy v2
    float       v_pk0;          // Offset 4 (4B): cold peak-force speed (m/s), default 7.195f
    uint8_t     reserved[32];   // Offset 8..39 (32B): preserves 40-byte ABI in user_profile_t
} mag_calibration_factors_t;
```

### 2.2 `gap_offset` → `k_gap` Backward-Compatible Mapping

**Repo Audit Findings:**
- Firmware (`magnet.h:49`, `main.c:1466` Subpage `32`) stores `int16_t gap_offset` (`0` and `-1`/`0xFFFF` = uncalibrated).
- `irt_pwa/src/ant/irtProtocol.ts:317,589` reads/writes Subpage `32` as `round(gapOffset * 100)`, while `irt/python/magnet/log_parser.py:476` used `* 1000` (`0.1%` resolution).
- **Locked Firmware Mapping:**
  $$k_{\text{gap}} = \begin{cases} 1.0\text{f}, & \text{gap\_offset} \in \{0, -1\} \\ \operatorname{clamp}\!\left(1.0\text{f} + \frac{\text{gap\_offset}}{1000.0\text{f}},\; 0.25\text{f},\; 2.50\text{f}\right), & \text{otherwise} \end{cases}$$
  - `0.1%` (`0.001`) resolution per LSB: `+200` → `1.200×`, `-150` → `0.850×`, `0` or `0xFFFF` (`-1`) → `1.000×`.
  - Safe for legacy values: `int16_t` values in `[-300, +300]` remain positive in `[0.70, 1.30]`.
  - **Out-of-Scope Wire-Scale Follow-Up:** `main.c:1466` (`IRT_MSG_SUBPAGE_GAP_OFFSET`) writes `int16_t` directly into `gap_offset`. Because legacy `irt_pwa` / `irt_cli` (`irtProtocol.ts:317,589`) encodes `gapOffset * 100` instead of `(k_gap - 1.0) * 1000`, any legacy tool sending Subpage `32` to `emotion/` with `×100` scaling will under-scale by `10×` until `irt_pwa` / `irt_cli` is updated in a separate follow-up.

### 2.3 `ca_drag`, `ca_rr` Defaults & Flash Migration (`user_profile.h` / `user_profile.c`)

**Live Bug Found:** `user_profile.c` currently has **no** `#include <math.h>` and **no** initialization for `ca_drag` or `ca_rr` (leaving erased flash as `NaN` `0xFFFFFFFF`, while previously shipped trainer flash held `0.024406f` / `18.127f`, over-predicting by `+20–30 W`).

- Bump `PROFILE_VERSION` in `user_profile.h` from `19u` to `20u`.
- Add `#include <math.h>` to `user_profile.c` and define:
  ```c
  #define DEFAULT_CA_DRAG    0.015728f   // N*s^2/m^2 (Phase 2 fit: 0.01572758)
  #define DEFAULT_CA_RR      15.018f     // N         (Phase 2 fit: 15.01828)
  #define MAX_CA_DRAG        0.065535f   // Page 0xF2 uint16_t ceiling (drag * 1e6 <= 65535)
  #define MAX_CA_RR          65.535f     // Page 0xF2 uint16_t ceiling (rr * 1e3 <= 65535)
  ```
- In `user_profile_init()`, inside `if (m_user_profile.version != PROFILE_VERSION)`:
  1. Capture `uint8_t prev_version = m_user_profile.version;` before setting `m_user_profile.version = PROFILE_VERSION;`.
  2. Keep all existing `0xFF`/`0xFFFF`/`-1` guards for `wheel_size_mm`, `total_weight_kg`, `servo_offset`, `servo_positions`, `power_adjust_seconds`, `power_average_seconds`, `servo_smoothing_steps`, `min_adjust_speed_mps`.
  3. **Migrate `ca_drag` / `ca_rr` (with `NaN` & Page `0xF2` upper bounds):**
     ```c
     if (prev_version < 20u || prev_version == 0xFF ||
         isnan(m_user_profile.ca_drag) || m_user_profile.ca_drag <= 0.0f ||
         m_user_profile.ca_drag > MAX_CA_DRAG)
     {
         m_user_profile.ca_drag = DEFAULT_CA_DRAG;
     }
     if (prev_version < 20u || prev_version == 0xFF ||
         isnan(m_user_profile.ca_rr) || m_user_profile.ca_rr <= 0.0f ||
         m_user_profile.ca_rr > MAX_CA_RR)
     {
         m_user_profile.ca_rr = DEFAULT_CA_RR;
     }
     ```
     *(Once `version == 20u` is persisted, future `0xF2` writes within `[0..0.065535]` / `[0..65.535]` are preserved across reboots. `DEFAULT_CA_DRAG * 1e6 = 15728` and `DEFAULT_CA_RR * 1e3 = 15018`.)*
  4. **Migrate `ca_mag_factors`:**
     ```c
     if (m_user_profile.ca_mag_factors.version != MAG_CAL_VERSION)
     {
         m_user_profile.ca_mag_factors = magnet_get_default_factors();
     }
     ```
- **Preserving `servo_offset`:** `m_user_profile.servo_offset` is untouched on `v19 → v20` migration (`only -1/0xFFFF -> 0`), and `ACTUAL_SERVO_POS(POS) = (POS) + mp_user_profile->servo_offset` in `resistance.c` remains the mechanical zero-point trim paired with `k_gap`.
- Update `main.c::on_set_mag_calibration()` (`line 1603`) to log `version`, `gap_offset`, `v_pk0` instead of deleted `low_speed_mps`/`low_factors`.

---

## 3. Exact Module-by-Module Changes

### 3.1 `irt_common.h` & `irt_peripheral.c`
- **`irt_common.h`:** Add shared physical constant:
  ```c
  #define ROLLER_INERTIA_KG    11.2f    // Effective rotational mass (drums + flywheel + wheels)
  ```
- **`irt_peripheral.c:318` (`timestamp_get()`):** Replace `ROUNDED_DIV(ticks, (TICK_FREQUENCY / 2048))` with strict 20-bit truncation:
  ```c
  uint32_t timestamp_get(void)
  {
      return (NRF_RTC1->COUNTER >> 4); // Strict 20-bit [0, 0xFFFFF] in 1/2048 s; wraps @ 512 s
  }
  ```
  *(Prevents `0x100000` overflow on the last 8 RTC ticks `16777208..16777215` before the 24-bit `512 s` hardware wrap.)*

### 3.2 `magnet.h` & `magnet.c`

Remove `MIN_SPEED_MPH`, `MIN_SPEED_MPS`, `MPH_TO_MPS`, dual cubic polynomials, `curve_coeff()`, `watts_linear()`, `curve_watts()`, `position_root()`, `position_linear()`, and `watts_offset()`.

**Constants & LUT (`.rodata`, 66 bytes):**
```c
#define MAGNET_POSITION_OFF             2000u
#define MAGNET_POSITION_MIN_RESISTANCE  1600u
#define MAGNET_POSITION_MAX_RESISTANCE  800u
#define MAG_LUT_STEP                    25u
#define MAG_LUT_LEN                     33u
#define MAG_ALPHA_AL                    0.0040f
#define MAG_ADJUST_GAIN                 0.5f
#define MAG_ADJUST_DEADBAND_WATTS       2.0f   // Within test_resistance.c 3.0 W convergence spec

// Scaled x10 (0.1 W resolution); positions 800, 825, ..., 1600. Strictly decreasing.
static const uint16_t MAG_LUT_A10[MAG_LUT_LEN] = {
    5997, 5879, 5748, 5601, 5438, 5259, 5062, 4849, 4619, 4374, 4114,
    3843, 3563, 3277, 2989, 2702, 2420, 2146, 1885, 1638, 1408, 1197,
    1004,  832,  678,  543,  425,  323,  235,  161,   98,   45,    0
};
```

**Public API (`magnet.h`):**
```c
void magnet_init(mag_calibration_factors_t* p_factors);
mag_calibration_factors_t magnet_get_default_factors(void);
void magnet_set_drum_delta_t(float delta_t_c);
float magnet_get_drum_delta_t(void);

float eddy_a_of_x(uint16_t position);
float eddy_speed_factor(float speed_mps, float drum_delta_t);
float magnet_k_gap(void);

float magnet_watts(float speed_mps, uint16_t position);
float magnet_watts_thermal(float speed_mps, uint16_t position, float drum_delta_t);

uint16_t magnet_position(float speed_mps, float mag_watts, target_power_e* p_target);
uint16_t magnet_position_thermal(float speed_mps, float mag_watts, float drum_delta_t, target_power_e* p_target);

uint16_t magnet_position_adjust(float pm_watts, float target_watts, float speed_mps,
                                uint16_t current_x, float drum_delta_t, float accel_mps2,
                                target_power_e* p_target);
```

**Implementation Details & Guards:**
1. **`magnet_k_gap(void)`:**
   - `if (mp_mag_calibration_factors == NULL) return 1.0f;`
   - `int16_t g = mp_mag_calibration_factors->gap_offset; if (g == 0 || g == MAG_GAP_OFFSET_UNINIT) return 1.0f;`
   - `float k = 1.0f + ((float)g / 1000.0f);` clamp to `[MAG_K_GAP_MIN, MAG_K_GAP_MAX]` (`[0.25f, 2.50f]`).
2. **`eddy_a_of_x(position)`:**
   - `if (position >= MAGNET_POSITION_MIN_RESISTANCE) return 0.0f;`
   - `if (position <= MAGNET_POSITION_MAX_RESISTANCE) return (float)MAG_LUT_A10[0] * 0.1f;`
   - Linear interp on `MAG_LUT_A10[idx]` / `MAG_LUT_A10[idx + 1u]` (`step = 25u`, `idx = (pos - 800) / 25`).
3. **`eddy_speed_factor(speed_mps, drum_delta_t)`:**
   - `if (!(speed_mps > 0.0f)) return 0.0f;` *(NaN-safe!)*
   - `float dt_c = (drum_delta_t > 0.0f) ? drum_delta_t : 0.0f;` *(NaN -> `0.0f`)*
   - `float v_pk0 = (mp_mag_calibration_factors != NULL && mp_mag_calibration_factors->v_pk0 > 1.0f && !isnan(mp_mag_calibration_factors->v_pk0)) ? mp_mag_calibration_factors->v_pk0 : MAG_V_PK0_MPS;`
   - `float v_pk = v_pk0 * (1.0f + MAG_ALPHA_AL * dt_c); float v2 = speed_mps * speed_mps;`
   - `return v2 / (v_pk * v_pk + v2);`
4. **`magnet_watts_thermal(speed_mps, position, drum_delta_t)`:**
   - No `MIN_SPEED_MPS` cliff; returns `0.0f` if `!(speed_mps > 0.0f)` or `position >= MAGNET_POSITION_MIN_RESISTANCE`.
   - `return magnet_k_gap() * eddy_a_of_x(position) * eddy_speed_factor(speed_mps, drum_delta_t);`
   - `magnet_watts(v, pos)` delegates to `magnet_watts_thermal(v, pos, m_drum_delta_t)`.
5. **`magnet_position_thermal(speed_mps, mag_watts, drum_delta_t, p_target)`:**
   - `if (!(mag_watts > 0.0f))` -> `*p_target = (mag_watts < 0.0f) ? TARGET_SPEED_TOO_HIGH : TARGET_AT_POWER; return MAGNET_POSITION_MIN_RESISTANCE;`
   - `float denom = magnet_k_gap() * eddy_speed_factor(speed_mps, drum_delta_t);`
   - `if (!(denom > 0.0f))` -> `*p_target = TARGET_SPEED_TOO_LOW; return MAGNET_POSITION_MAX_RESISTANCE;`
   - `float a_target10 = (mag_watts / denom) * 10.0f;`
   - `if (a_target10 > (float)MAG_LUT_A10[0])` -> `*p_target = TARGET_SPEED_TOO_LOW; return MAGNET_POSITION_MAX_RESISTANCE;`
   - 5-step binary search (`lo = 0, hi = 32`) + piecewise linear interp (`span >= 45.0f`, never zero) + clamp `[800, 1600]`, `*p_target = TARGET_AT_POWER`.
6. **`magnet_position_adjust(pm_watts, target_watts, speed_mps, current_x, drum_delta_t, accel_mps2, p_target)`:**
   - `if (!(speed_mps > 0.0f))` -> `*p_target = TARGET_SPEED_TOO_LOW; return MAGNET_POSITION_MAX_RESISTANCE;`
   - `float steady_pm = pm_watts - (ROLLER_INERTIA_KG * speed_mps * accel_mps2);`
   - `float err = target_watts - steady_pm;`
   - `if (fabsf(err) <= MAG_ADJUST_DEADBAND_WATTS)`:
     clamp `uint16_t clamped_x = (current_x < MAGNET_POSITION_MAX_RESISTANCE) ? MAGNET_POSITION_MAX_RESISTANCE : ((current_x > MAGNET_POSITION_MIN_RESISTANCE) ? MAGNET_POSITION_MIN_RESISTANCE : current_x);`
     set `*p_target = (clamped_x <= MAGNET_POSITION_MAX_RESISTANCE && err > 0.0f) ? TARGET_SPEED_TOO_LOW : ((clamped_x >= MAGNET_POSITION_MIN_RESISTANCE && err < 0.0f) ? TARGET_SPEED_TOO_HIGH : TARGET_AT_POWER);`
     return `clamped_x`.
   - Else: `float p_mag_new = magnet_watts_thermal(speed_mps, current_x, drum_delta_t) + (MAG_ADJUST_GAIN * err);`
     return `magnet_position_thermal(speed_mps, p_mag_new, drum_delta_t, p_target)`.

### 3.3 `speed.h` & `speed.c`

**Public Additions (`speed.h`):**
```c
// Exposes current and previous 1.5s (6-sample @ 4Hz) causal boxcar speed (m/s)
// and the 4Hz sample dt (seconds, 20-bit masked 1/2048s, clamped to [0.10, 1.00]).
void speed_filtered_mps(float* p_v_curr, float* p_v_prev, float* p_dt_s);
float speed_last_dt_s(void);
```

**Implementation Details (`speed.c`):**
- Remove unused `#include "nrf_sdm.h"` (`speed.c:16`) so host compilation needs no SoftDevice SVC stubs.
- Define:
  ```c
  #define SPEED_BOXCAR_LEN        6u          // 6 samples @ 4 Hz = 1.5 s (locked fitted_params.json)
  #define SPEED_SAMPLE_HZ         4u
  #define SPEED_TS_MASK_20BIT     0xFFFFFu    // RTC1 24-bit counter >> 4 wraps at 2^20 = 512 s
  #define SPEED_DT_NOMINAL_S      0.25f
  #define SPEED_DT_MIN_S          0.10f
  #define SPEED_DT_MAX_S          1.00f
  ```
- **20-bit RTC1 Rollover Masking (`[CRIT-1]`):**
  - `speed_calc_mps()`: `uint32_t event_period = (last.event_time_2048 - first.event_time_2048) & SPEED_TS_MASK_20BIT;`
  - `speed_accel_mps2()`: `uint32_t dt_2048 = (p_curr->event_time_2048 - p_oldest->event_time_2048) & SPEED_TS_MASK_20BIT;`
- **Safe `uint16_t` Event Count (`[MIN-1]`):**
  - In `speed_average_mps(seconds)` and `speed_accel_mps2(seconds)`:
    `uint16_t events16 = (uint16_t)seconds * SPEED_SAMPLE_HZ;`
    `uint8_t events = (events16 > (SPEED_EVENT_CACHE_SIZE - 1u)) ? (uint8_t)(SPEED_EVENT_CACHE_SIZE - 1u) : (uint8_t)events16;`
  - Guard `if (m_speed_fifo.count < 2) return 0.0f;` in `speed_average_mps()`. Keep `dt_2048 / 4096.0f` in `speed_accel_mps2()`.
- **4 Hz `dt_s` & 6-Sample Boxcar in `speed_calc()` (`[MAJ-1]`, `[MAJ-2]`):**
  - In `speed_init()`: zero `m_v_hist[6]`, `m_v_hist_idx`, `m_v_hist_count`, `m_v_filt_curr`, `m_v_filt_prev`, `m_zero_tick_streak`, `m_lastSpeedEvent`; set `m_last_dt_s = SPEED_DT_NOMINAL_S;` and `m_prev_calc_time_2048 = timestamp_get();`.
  - In `speed_calc()`:
    1. `uint32_t now_2048 = timestamp_get();`
    2. Compute **4 Hz sample interval `dt_s`** (for `P_accel` & thermal ODE — **never** `d_time_2048` which has tick-edge jitter):
       `uint32_t sample_dt_2048 = (now_2048 - m_prev_calc_time_2048) & SPEED_TS_MASK_20BIT;`
       `float dt_s = (float)sample_dt_2048 / 2048.0f;` clamp to `[SPEED_DT_MIN_S, SPEED_DT_MAX_S]`;
       `m_last_dt_s = dt_s; m_prev_calc_time_2048 = now_2048;`
    3. Compute `v_raw`:
       - `d_ticks = (uint16_t)(p_current->accum_flywheel_ticks - p_previous->accum_flywheel_ticks);`
       - `d_time_2048 = (p_current->event_time_2048 - p_previous->event_time_2048) & SPEED_TS_MASK_20BIT;`
       - If `d_ticks == 0 || d_time_2048 == 0`: `v_raw = 0.0f; if (m_zero_tick_streak < 255) m_zero_tick_streak++;`
       - Else if `m_zero_tick_streak >= 8`: `v_raw = 0.0f; m_zero_tick_streak = 0;` *(discards stale `> 512 s` idle timestamp)*
       - Else: `m_zero_tick_streak = 0; v_raw = speed_calc_mps(*p_previous, *p_current);`
    4. Push `v_raw` into 6-sample causal boxcar (`m_v_filt_prev = m_v_filt_curr; m_v_filt_curr = mean(m_v_hist[0..count-1])`).
    5. Set `p_meas->instant_speed_mps = v_raw;`.

### 3.4 `power.h`, `power.c`, `main.c`, and `ant_fec.c`

**Constants & State (`power.c`):**
```c
#define THERMAL_C_DRUM          2383.0f     // J/K
#define THERMAL_H0              1.14f       // W/K
#define THERMAL_H1              0.504f      // W/(K * m/s)
#define THERMAL_MAX_DELTA_T     120.0f      // Safety upper bound (C)
#define FEC_MAX_POWER_W         4094.0f     // 12-bit unsigned max (0xFFF = invalid)

static float m_drum_delta_t = 0.0f;
```

**Public Additions (`power.h`):**
```c
void power_thermal_step(float speed_mps, uint16_t servo_pos, float dt_s);
float power_drum_delta_t_get(void);
void power_thermal_reset(void);
```

**Implementation Details:**
1. **`power_init()`:** Sets `mp_profile = p_profile;` and calls `power_thermal_reset()`.
2. **`power_magoff(speed_mps)`:** If `!(speed_mps > 0.0f)` return `0.0f`. Evaluate `((ca_drag * v * v) + ca_rr) * v`, clamp `>= 0.0f`. Add `f` suffixes on `power.c:110-112` fallback literals (`2.237f`, `100.0f`, `2.205f`, `14.04f`, `33.6f`, `33.06f`, `8.75f`, `16.21f`, `90.0f`, `220.0f`).
3. **`power_thermal_update_from_pmag(v, p_mag, dt_s)`:**
   - `if (!(dt_s > 0.0f)) return;`
   - `float v_safe = (v > 0.0f) ? v : 0.0f;` *(NaN/negative safe)*
   - `float p_safe = (p_mag > 0.0f) ? p_mag : 0.0f;` *(NaN/negative safe)*
   - `float cooling = (THERMAL_H0 + THERMAL_H1 * v_safe) * m_drum_delta_t;`
   - `m_drum_delta_t += dt_s * (p_safe - cooling) / THERMAL_C_DRUM;`
   - Clamp `m_drum_delta_t` to `[0.0f, THERMAL_MAX_DELTA_T]`, call `magnet_set_drum_delta_t(m_drum_delta_t)`.
4. **`power_thermal_step(speed_mps, servo_pos, dt_s)`:** `power_thermal_update_from_pmag(speed_mps, magnet_watts(speed_mps, servo_pos), dt_s)`.
5. **`power_calc(irt_context_t* p_meas)`:**
   - `float v = p_meas->instant_speed_mps;` `speed_filtered_mps(&v_curr, &v_prev, &dt_s);`
   - `float p_base = power_magoff(v);` `float p_mag = magnet_watts(v, p_meas->servo_position);`
   - `float p_accel = (dt_s > 0.0f) ? (0.5f * ROLLER_INERTIA_KG * (v_curr * v_curr - v_prev * v_prev) / dt_s) : 0.0f;`
   - `power_thermal_update_from_pmag(v, p_mag, dt_s);`
   - `float p_total = p_base + p_mag + p_accel;`
   - Freewheel zero-clamp + 12-bit FE-C ceiling: `if (!(p_total > 0.0f) || !(v > 0.0f)) p_total = 0.0f; else if (p_total > FEC_MAX_POWER_W) p_total = FEC_MAX_POWER_W;`
   - `p_meas->instant_power = (int16_t)(p_total + 0.5f);`
   - Accumulate torque via `power_torque_calc`.
6. **`ant_fec.c::SpecificTrainerDataPage_Send()` (`line 262`):**
   - Clamp `int16_t watts = context->instant_power` into `uint16_t fec_watts` in `[0u, 4094u]` before `accumulated_power += fec_watts` and packing `InstantPowerLSB` / `InstantPowerMSB & 0x0F`.

### 3.5 `resistance.h` & `resistance.c`

- Replace local `#define ROLLER_INERTIA_KG 11.2f` with `#define ROLLER_INERTIA_KG` from `irt_common.h`; add `f` suffixes on `resistance.c:559` (`2.0f`, `-2.0f`).
- Preserve `mp_user_profile->servo_offset` (`ACTUAL_SERVO_POS`), `resistance_servo_position()`, `min_adjust_speed_mps` (`TARGET_SPEED_TOO_LOW` park at `1600`), and `DEFAULT_SMOOTHING_STEPS` recovery smoothing.
- **Gated PM + Feedforward ERG/SIM Integration (`[CRIT-2]`):**
  Define a local feedback struct populated by `calc_avg_magoff_watts()`:
  ```c
  typedef struct {
      float magoff_watts;
      bool  pm_valid;
      float avg_pm;
      float pm_speed;
      float accel;
      float base;
  } pm_feedback_t;
  ```
  - `pm_valid` starts `false`; set to `true` **only** when `mp_current_state->power_meter_paired && allow_pm_update && !m_servo_ramping && !pwm_is_moving() && n >= MIN_PM_AVG_SAMPLES && pm_speed >= min_speed && avg_pm >= MIN_PM_UPDATE_WATTS && abs_accel <= MAX_PM_UPDATE_ACCEL_MPS2`.
  - When `pm_valid` is true, update `m_pm_offset_watts` with deadband `MAG_ADJUST_DEADBAND_WATTS` (`2.0f`) and clamp `[-PM_OFFSET_CLAMP_WATTS, +PM_OFFSET_CLAMP_WATTS]` (`±200 W`, `base + m_pm_offset_watts >= 0.0f`).
  - Inside `adjust_to_target(resistance_mode_t mode, float speed_mps, const pm_feedback_t* p_fb)`:
    1. Low-speed safety guard (`speed_mps < min_adjust_speed_mps / 10.0f` -> park at `1600`, `TARGET_SPEED_TOO_LOW`).
    2. Compute `bool use_pm_adjust = p_fb->pm_valid && (fabsf(m_pm_offset_watts) < PM_OFFSET_CLAMP_WATTS) && ((p_fb->base + m_pm_offset_watts) > 0.0f);`
    3. **In `RESISTANCE_SET_ERG`:**
       - Always update `if (m_resistance_state.adjust_pct > 0) m_resistance_state.erg_watts = m_resistance_state.unadjusted_erg_watts * (m_resistance_state.adjust_pct / 100.0f);` first!
       - If `use_pm_adjust`:
         `servo_pos = magnet_position_adjust(p_fb->avg_pm, (float)m_resistance_state.erg_watts, p_fb->pm_speed, resistance_servo_position(), magnet_get_drum_delta_t(), p_fb->accel, &m_resistance_state.power_limit);`
       - Else: `servo_pos = resistance_erg_position(speed_mps, p_fb->magoff_watts);`
    4. **In `RESISTANCE_SET_SIM`:**
       - If `use_pm_adjust`:
         `float sim_target = simulation_watts(p_fb->pm_speed, mp_user_profile->total_weight_kg, &m_resistance_state);` *(consistent `pm_speed`!)*
         `servo_pos = magnet_position_adjust(p_fb->avg_pm, sim_target, p_fb->pm_speed, resistance_servo_position(), magnet_get_drum_delta_t(), p_fb->accel, &m_resistance_state.power_limit);`
       - Else: `servo_pos = resistance_sim_position(speed_mps, p_fb->magoff_watts);`

---

## 4. Unit Test & Build Verification Plan

### 4.1 Test Architecture & `emotion_test/makefile` Split (`[CRIT-3]`)

Because `emotion_test/libraries/test_resistance.c:99-109` defines strong stub symbols `speed_average_mps()` and `speed_accel_mps2()`, compiling `speed.c` into `test.exe` would collide at link time. Solve this cleanly with **two binaries** in `emotion_test/makefile`:

1. **`test.exe` (existing suites + `test_magnet.c` + `test_resistance.c`):**
   - Keeps `./libraries/*.c` (no changes to existing suite wiring).
   - Add a 6-line `speed_filtered_mps(float* p_curr, float* p_prev, float* p_dt_s)` stub in `emotion_test/libraries/test_resistance.c` returning `(s_speed_mps, s_speed_mps, 0.25f)` so `power.c` links cleanly without `speed.c`.
2. **`test_power_speed.exe` (new dedicated binary for real `speed.c` + `power.c` + `magnet.c`):**
   - Place test suite in `emotion_test/power_speed/test_power_speed.c` (outside `./libraries/*.c` wildcard) with its own `main()` returning `suite->failCount > 0 ? 1 : 0`.
   - In `emotion_test/makefile`, add target `POWER_SPEED_TARGET = test_power_speed.exe` compiling:
     `./cutest/CuTest.c ./power_speed/test_power_speed.c ../emotion/libraries/speed.c ../emotion/libraries/speed_event_fifo.c ../emotion/libraries/power.c ../emotion/libraries/magnet.c`
     with `-I../nrf51sdk_7.2/libraries/gpiote/ -DSVCALL_AS_NORMAL_FUNCTION` (plus existing `INCLUDES`/`CFLAGS`), and set `all: $(TARGET) $(POWER_SPEED_TARGET)`.
   - **Host SDK Stubs:**
     - `emotion_test/include/nrf_gpio.h`: define `NRF_GPIO_PIN_NOPULL 0` and `static inline void nrf_gpio_cfg_input(uint32_t pin, uint32_t pull) { (void)pin; (void)pull; }`.
     - `emotion_test/include/nrf_gpiote.h`, `nrf.h`, `nrf51.h`: keep header guards (`nrf_gpiote.h` / `nrf51.h` already sufficient when `-DSVCALL_AS_NORMAL_FUNCTION` is passed).
     - `test_power_speed.c` implements host mocks: `app_error_handler()`, `app_gpiote_user_register()` (captures `on_flywheel_tick` handler pointer so tests inject real GPIOTE tick events!), `app_gpiote_user_enable()`, and controllable `uint32_t timestamp_get(void)` returning `s_now_2048 & 0xFFFFFu`.
3. **Update `irt/firmware/docker-build.sh:93`:** Change `CMD_ARGS=(bash -c "make && ./test.exe")` to `CMD_ARGS=(bash -c "make && ./test.exe && ./test_power_speed.exe")` so `./docker-build.sh test` runs both binaries automatically.

### 4.2 New & Updated Unit Tests

1. **`emotion_test/libraries/test_magnet.c` (replace legacy cubic tests):**
   - `test_get_default_factors`: `version == MAG_CAL_VERSION (2)`, `gap_offset == 0`, `v_pk0 == 7.195f`.
   - `test_lut_monotonicity`: `eddy_a_of_x(pos)` strictly non-increasing over `800..1600`, `eddy_a_of_x(800) == 599.7f`, `eddy_a_of_x(1600) == 0.0f`, `eddy_a_of_x(2000) == 0.0f`.
   - `test_magnet_watts_no_min_speed_cliff`: Positive continuous watts at `1.0, 2.0, 3.0 m/s` (< `7.1 mph`), `0.0f` at `<= 0.0 m/s` and `NAN`.
   - `test_magnet_roundtrip_full_range`: Across `v = {2.0, 4.1, 6.705, 9.0, 11.176, 15.0} m/s` and `P = {0..800 W}`, when `TARGET_AT_POWER`, `|magnet_watts(v, magnet_position(v, P, &t)) - P| <= 1.5 W` AND `|magnet_position(v, magnet_watts(v, x), &t) - x| <= 1` tick across `x = 800..1600`.
   - `test_magnet_saturation_flags`: `mag_watts < 0` → `1600 + TARGET_SPEED_TOO_HIGH`; `mag_watts == 0` → `1600 + TARGET_AT_POWER`; `mag_watts > max(v)` or `v <= 0` → `800 + TARGET_SPEED_TOO_LOW`.
   - `test_magnet_k_gap_multiplicative_and_sentinels`: `gap_offset = 0` and `-1` both give `k_gap = 1.0f`; `+200` gives `1.20×` watts; `-200` gives `0.80×` watts; extreme offsets clamp to `[0.25f, 2.50f]`; `magnet_init(NULL)` defaults safely to `1.0f`.
   - `test_magnet_thermal_v_pk_shift`: At `delta_t = 25.0f`, `magnet_watts_thermal` drops as predicted and `magnet_position_thermal` inverts within `<= 1` tick.
   - `test_magnet_position_adjust_convergence_and_deadband`: Deadband holds `current_x` within `±2.0 W`; strips `11.2 * v * a`; converges monotonically under mismatch; clamps out-of-range `current_x`.

2. **`emotion_test/power_speed/test_power_speed.c` (`test_power_speed.exe`):**
   - `test_speed_boxcar_and_zero_timeout`: Constant 4 Hz tick injection settles 6-sample (`1.5 s`) boxcar cleanly; `0` new ticks sets `instant_speed_mps = 0.0f` with `dt_s` clamped cleanly (no NaN / div-by-zero); `>= 8` idle ticks wake-up produces zero spike.
   - `test_speed_20bit_rtc1_512s_rollover`: Inject ticks across `s_now_2048` wrapping `0xFFEC0 -> 0x00140` (`512 s` RTC1 rollover) and verify `v_raw`, `speed_average_mps(3)`, `speed_accel_mps2(3)`, and `dt_s` remain continuous (`~0.25 s`, zero dropout or `TARGET_SPEED_TOO_LOW` glitch).
   - `test_power_base_and_inertial_energy_conservation`: Integrate `power_calc()` across a `6 -> 15 -> 6 m/s` sprint + coast cycle (`1/2 * M_eff * (v_peak^2 - v0^2)` telescopes to `0` net inertial work).
   - `test_power_freewheel_zero_clamp_and_fec_max`: Hard braking clamps `instant_power == 0`; extreme sprint clamps at `4094` (never `4095`).
   - `test_thermal_ode_heating_and_cooling`: 900 s steady `servo=1150, v=6.8 m/s` heats `m_drum_delta_t` monotonically toward ~20–23 K (`< 120 K`) and reduces `magnet_watts`; `power_thermal_step(0.0f, OFF, 0.25f)` cools monotonically toward `0.0f` without going negative; `NaN`/`dt <= 0` are safe no-ops.

3. **`emotion_test/libraries/test_resistance.c` (all 10 existing tests + SIM/ERG checks):**
   - Verify all 10 existing closed-loop ERG/SIM/inertia/coasting/clamp/low-speed-park tests pass with the new `magnet.c` + `power.c` + `pm_valid` gate; add `test_sim_speed_drop_parks_at_min_resistance` and `test_erg_adjust_pct_with_pm_active`.

### 4.3 Exact Verification Commands & Pass Criteria

| Check | Command (from `irt/firmware/`) | Pass Criteria |
|---|---|---|
| **Host Unit Tests** | `./docker-build.sh test` | `0` compiler warnings in modified files; `100%` pass in both `test.exe` and `test_power_speed.exe` |
| **Release Build + DFU** | `./docker-build.sh` | Clean `make package` exit `0`, zero warnings in modified files, `.zip` generated |
| **Debug Build** | `./docker-build.sh debug` | Clean build with `ENABLE_DEBUG_LOG` & `ENABLE_DEBUG_ASSERT` |
| **Memory Budget Check** | `./docker-build.sh size` + inspect `emotion/_build/*.Map` | `text + data <= 143,360 B` (`0x23000`); `__StackLimit - __HeapLimit >= 850 B` |
