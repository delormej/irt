# Phase 15 — Battery Low-LED Latch Fix, Servo-Aware Sampling & Page `0x52` Sync

**Status:** ✅ Complete (`v2.5.1` released; both slices audited `PASS`)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Version:** `v2.5.1` *(shipped)*  
**Audits:** [Slice 01 Audit](../audits/AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md) · [Slice 02 Audit](../audits/AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md) · Archive: [phase-15-battery-led-and-page52-sync](../archive/phase-15-battery-led-and-page52-sync/backlog.md)  
**Target Components:** `firmware/emotion/` (`main.c`, `libraries/battery.c/.h`, `libraries/fec_req_queue.c`, `services/ant_fec.c`), `firmware/emotion_test/` (CuTest)

---

## Problem Statement & Triggering Observation

On device **`#5680`**, the PWA displayed **`7.37V`** while the roller was connected and blinking a **single red flash** on the front LED (`LED_BATT_LOW`).

Two compounding firmware behaviors explain this mismatch:
1. **Permanent one-way LED latch:** `on_battery_result()` updates `m_current_state.battery_status` (broadcast on ANT+ Page `0x52`) on every ADC sample, but only sets `LED_BATT_LOW` / `LED_BATT_WARN` / `LED_BATT_CRITICAL` — its `default:` branch for `BAT_NEW` / `BAT_GOOD` / `BAT_OK` is empty (`break;`). Waiting for subsequent ~2 min 9 s reads will **never** clear the red blink back to solid green.
2. **Boot-time read during servo move:** `main()` powers the servo rail in `peripheral_init()`, commands the servo to level 0 in `resistance_init()`, waits only `60 ms` for the NCT75 one-shot conversion, and then calls `battery_read_start()` right while the servo is still energized/moving. On a pack sitting ~3 ADC counts (~105 mV) above `7.30 V`, a brief sag/noise dip on that single read latches `LED_BATT_LOW` permanently even though subsequent reads report `7.37V (OK)`.

---

## Backing Research Data

### 1. Battery Monitoring & LED State Machine (Current Firmware)

- **Sampling schedule (`firmware/emotion/main.c`):**
  - Initial read: `battery_read_start()` at [main.c:1686](../../firmware/emotion/main.c#L1686) (after `nrf_delay_ms(60)` at line 1673).
  - Periodic read: `SENSOR_READ_INTERVAL = APP_TIMER_TICKS(128768, APP_TIMER_PRESCALER)` (~2 min 8.8 s, [main.c:74](../../firmware/emotion/main.c#L74)), calling `battery_read_start()` in `sensor_read_timeout_handler()` ([main.c:586-598](../../firmware/emotion/main.c#L586-L598)).
- **ADC hardware & conversion (`firmware/emotion/libraries/battery.h`, `battery.c`):**
  - 8-bit resolution (`ADC_CONFIG_RES_8bit`, [battery.c:218](../../firmware/emotion/libraries/battery.c#L218)) with 1.2 V VBG reference and 1/3 prescaling (`ADC_REF_VOLTAGE_IN_MILLIVOLTS = 1200`, `ADC_PRE_SCALING_COMPENSATION = 3`).
  - Conversion macro ([battery.h:27-28](../../firmware/emotion/libraries/battery.h#L27-L28)):
    ```c
    ADC_RESULT_IN_MILLI_VOLTS(adc) = ((((((uint32_t)(adc)) * 1200) / 255u) * 3) * 5u) / 2u
    ```
  - Step size near 7.3 V: **~30–38 mV per ADC count**.
  - Conversion time on nRF51422 at 8-bit resolution: **~20 µs** (0.02 ms).
  - `USE_BATTERY_READ_PIN` is **disabled** on `BOARD_IRT_V2_REV_A1` ([Makefile:105](../../firmware/emotion/Makefile#L105), [board_irt_v2a1.h:11-12](../../firmware/emotion/boards/board_irt_v2a1.h#L11-L12)), so there is no `5 ms` `CAPACITOR_CHARGE_TIME` delay.
  - `battery_read_start()` ([battery.c:88-118](../../firmware/emotion/libraries/battery.c#L88-L118)) is **non-blocking/asynchronous**: it uses `sd_nvic_*` (requires `s310_init()` first), enables `NRF_ADC`, triggers `TASKS_START = 1`, and returns immediately. `ADC_IRQHandler()` ([battery.c:60-83](../../firmware/emotion/libraries/battery.c#L60-L83)) disables the ADC and defers `battery_result_handler()` → `on_battery_result()` via `app_sched_event_put()`.
- **Status thresholds (`battery_status()`, [battery.c:122-158](../../firmware/emotion/libraries/battery.c#L122-L158)):**
  - `> 7900 mV` → `BAT_NEW` (`0x01`)
  - `> 7600 mV` → `BAT_GOOD` (`0x02`)
  - `> 7300 mV` → `BAT_OK` (`0x03`)
  - `> 6800 mV` → `BAT_LOW` (`0x04`)
  - `≤ 6800 mV` → `BAT_CRITICAL` (`0x05`)
  - Note: `battery_status()` encodes `fractional_volt = (uint8_t)((volts - status.coarse_volt) * 255)` ([battery.c:129](../../firmware/emotion/libraries/battery.c#L129)), whereas the PWA decodes `data[6] / 256` ([irtProtocol.ts:378](../../pwa/src/ant/irtProtocol.ts#L378)). That introduces only a **~4.8 mV** discrepancy (`7.372 V` vs `7.367 V` at `ADC 209`; both display `7.37V`).
- **LED patterns (`firmware/emotion/libraries/irt_led.c`):**
  - `BLINK_TIME_MS = 150` ([irt_led.c:29](../../firmware/emotion/libraries/irt_led.c#L29)), 8-bit repeating shift pattern (1.2 s full cycle).
  - `LED_BATT_LOW` ([irt_led.c:197-200](../../firmware/emotion/libraries/irt_led.c#L197-L200)): `LED_FRONT_RED` with `FAST_BLINK` (`0b10000000`, repeating) — 1× 150 ms red blink every 1.2 s.
  - `LED_BATT_WARN` ([irt_led.c:202-205](../../firmware/emotion/libraries/irt_led.c#L202-L205)): `LED_FRONT_RED` with `FAST_BLINK_2` (`0b10100000`, repeating) — 2× fast red blinks.
  - `LED_BATT_CRITICAL` ([irt_led.c:207-212](../../firmware/emotion/libraries/irt_led.c#L207-L212)): `LED_FRONT_GREEN` `OFF`, `LED_FRONT_RED` `FAST_BLINK_3` (`0b10101000`, repeating) — 3× fast red blinks before shutdown (`coarse_volt < SHUTDOWN_VOLTS` = `6`, [main.c:89](../../firmware/emotion/main.c#L89), [main.c:1333-1343](../../firmware/emotion/main.c#L1333-L1343)).
- **Latching behavior (`on_battery_result()`, [main.c:1309-1362](../../firmware/emotion/main.c#L1309-L1362)):**
  - Always writes `m_current_state.battery_status = battery_status(battery_level, m_battery_start_ticks);` ([main.c:1314](../../firmware/emotion/main.c#L1314)).
  - When `!peripheral_plugged_in()` ([irt_peripheral.c:225-232](../../firmware/emotion/irt_peripheral.c#L225-L232)):
    - `BAT_LOW` → `led_set(LED_BATT_LOW)`
    - `BAT_CRITICAL` → `on_resistance_off()`, then either `LED_BATT_CRITICAL` + 3 s delay + `on_power_down(false)` (`< 6 V`) or `LED_BATT_WARN` + `peripheral_low_power_set()`.
    - `default:` (`BAT_NEW`, `BAT_GOOD`, `BAT_OK`) → **empty `break;`** ([main.c:1358-1359](../../firmware/emotion/main.c#L1358-L1359)).
  - **Only ways the front LED currently exits `LED_BATT_LOW`:**
    1. Charger status change (`on_charge_status()`, [main.c:1286-1304](../../firmware/emotion/main.c#L1286-L1304) → `LED_CHARGING`, `LED_CHARGED`, or `LED_NOT_CHARGING`).
    2. Power-meter LED event (`LED_POWER_METER_SEARCH`, `LED_POWER_METER_FOUND`, `LED_POWER_METER_SEARCH_TIMEOUT`).
    3. Power cycle / reset (`peripheral_init()`, [irt_peripheral.c:324](../../firmware/emotion/irt_peripheral.c#L324) → `LED_POWER_ON`).

### 2. ADC Quantization Table Around Thresholds

Computed directly from `ADC_RESULT_IN_MILLI_VOLTS` and `battery_status()` / `decodeBatteryStatus()`:

| ADC Count | Firmware mV | Status Code | TX `(coarse, frac)` | PWA Decoded (`coarse + frac/256`) |
| :---: | :---: | :--- | :---: | :---: |
| `191` | `6735 mV` | `BAT_CRITICAL` | `(6, 187)` | `6.730 V` (`6.73V`) |
| `192` | `6772 mV` | `BAT_CRITICAL` | `(6, 196)` | `6.766 V` (`6.77V`) |
| `193` | `6810 mV` | `BAT_LOW` | `(6, 206)` | `6.805 V` (`6.80V`) |
| `194` | `6840 mV` | `BAT_LOW` | `(6, 214)` | `6.836 V` (`6.84V`) |
| `204` | `7200 mV` | `BAT_LOW` | `(7, 51)` | `7.199 V` (`7.20V`) |
| `205` | `7230 mV` | `BAT_LOW` | `(7, 58)` | `7.227 V` (`7.23V`) |
| `206` | `7267 mV` | **`BAT_LOW`** *(latches red)* | `(7, 68)` | `7.266 V` (`7.27V`) |
| `207` | `7305 mV` | `BAT_OK` | `(7, 77)` | `7.301 V` (`7.30V`) |
| `208` | `7335 mV` | `BAT_OK` | `(7, 85)` | `7.332 V` (`7.33V`) |
| **`209`** | **`7372 mV`** | **`BAT_OK`** | **`(7, 94)`** | **`7.367 V` (`7.37V`)** |
| `210` | `7410 mV` | `BAT_OK` | `(7, 104)` | `7.406 V` (`7.41V`) |
| `211` | `7440 mV` | `BAT_OK` | `(7, 112)` | `7.438 V` (`7.44V`) |
| `212` | `7477 mV` | `BAT_OK` | `(7, 121)` | `7.473 V` (`7.47V`) |

Key takeaway: `7.37V` (`ADC 209`) is only **3 ADC counts (~105 mV)** above `BAT_LOW` (`ADC 206` = `7267 mV`). Note also that `battery_status()` cannot emit `BAT_LOW` when reporting `7.37V`, so if the app shows `7.37V (OK)` while the front LED blinks single red, it confirms the latched-LED bug; if an app ever shows `7.37V (Low)`, investigate separately.

### 3. Boot Sequence & Servo Timing

Exact order in `main()` ([main.c:1624-1695](../../firmware/emotion/main.c#L1624-L1695)):
1. `peripheral_init()` ([main.c:1624](../../firmware/emotion/main.c#L1624)) — turns on `PIN_EN_SERVO_PWR` ([irt_peripheral.c:91-92](../../firmware/emotion/irt_peripheral.c#L91-L92)), sets `LED_POWER_ON` ([irt_peripheral.c:324](../../firmware/emotion/irt_peripheral.c#L324)), calls `battery_init()` ([irt_peripheral.c:343](../../firmware/emotion/irt_peripheral.c#L343) / `350`).
2. `s310_init()` ([main.c:1645](../../firmware/emotion/main.c#L1645)) — SoftDevice enabled (`sd_nvic_*` now valid).
3. `config_dcpower()` ([main.c:1648](../../firmware/emotion/main.c#L1648)), `ble_ant_init()` ([main.c:1651](../../firmware/emotion/main.c#L1651)), `user_profile_get()` ([main.c:1654](../../firmware/emotion/main.c#L1654)), `magnet_init()` ([main.c:1657](../../firmware/emotion/main.c#L1657)).
4. `resistance_init()` ([main.c:1659](../../firmware/emotion/main.c#L1659)) — calls `pwm_init()` and `resistance_level_set(0)` ([resistance.c:132-135](../../firmware/emotion/libraries/resistance.c#L132-L135)), starting a non-smoothed PWM move (`smooth_steps = 0`; pulse train runs up to `PULSE_TRAIN_MAX_COUNT = 50` × `20 ms` = `1.0 s`, [nrf_pwm.c:32-35](../../firmware/emotion/libraries/nrf_pwm.c#L32-L35)).
5. `nrf_delay_ms(60)` + `temperature_read()` ([main.c:1673-1674](../../firmware/emotion/main.c#L1673-L1674)) — only 60 ms elapsed, servo can still be actively drawing load current.
6. `ble_ant_start()` ([main.c:1677](../../firmware/emotion/main.c#L1677)), `application_timers_start()` ([main.c:1680](../../firmware/emotion/main.c#L1680)), `bike_power_init()` ([main.c:1683](../../firmware/emotion/main.c#L1683)).
7. `battery_read_start()` ([main.c:1686](../../firmware/emotion/main.c#L1686)) — fires right during the boot servo move.
8. `for (;;)` loop calls `app_sched_execute()` ([main.c:1692](../../firmware/emotion/main.c#L1692)), which drains the queued `on_battery_result()` callback.

Also note `pwm_is_moving()` ([nrf_pwm.c:296-299](../../firmware/emotion/libraries/nrf_pwm.c#L296-L299)):
```c
bool pwm_is_moving(void)
{
    return m_is_running && (m_step_us != 0 || m_period_count < 15);
}
```
It stays `true` for at least `15 × 20 ms = 300 ms` even when `smooth_steps == 0`, as well as throughout smoothed ramps.

### 4. ANT+ Page `0x52` Request Handling Gap

- The PWA requests Page `0x52` on connect (`encodeRequestDataPage(AntPage.BATTERY_STATUS)`, [useAntDevice.ts:2099](../../pwa/src/hooks/useAntDevice.ts#L2099)).
- `dequeue_request()` in [ant_fec.c:814-879](../../firmware/emotion/services/ant_fec.c#L814-L879) does **not** have a `case ANT_PAGE_BATTERY_STATUS:` branch — on-demand `0x52` requests fall into `default:` and are dropped as unrecognized.
- Page `0x52` is only sent passively in `ant_fec_tx_send()` when `count % 61 == 0` ([ant_fec.c:1026-1030](../../firmware/emotion/services/ant_fec.c#L1026-L1030)) inside the `count = 0..129` 4 Hz cycle (counts `0`, `61`, `122`, i.e., roughly every ~15 s / ~15 s / ~2 s).

---

## Recommended Fix Plan

### 1. Clear Latched Battery Warning LED on Recovery *(Core Fix)*

- Track whether the front LED is currently displaying a battery warning using a 1-byte flag (e.g., `static bool m_batt_warning_active = false;` in [main.c](../../firmware/emotion/main.c)).
- Clear `m_batt_warning_active = false` in `on_charge_status()` whenever charging/charged/not-charging takes over the front LED (and on reset/power-down).
- In `on_battery_result()` (when `!peripheral_plugged_in()`):
  - `BAT_LOW` / `BAT_CRITICAL`: set `m_batt_warning_active = true` alongside `led_set(LED_BATT_LOW)` / `LED_BATT_WARN` / `LED_BATT_CRITICAL`.
  - Healthy reading (`BAT_NEW` / `BAT_GOOD` / `BAT_OK`, meeting the chosen recovery threshold below): if and only if `m_batt_warning_active` is `true`, clear `m_batt_warning_active = false` and call `led_set(LED_POWER_ON)`.
  - Gating `led_set(LED_POWER_ON)` on `m_batt_warning_active` avoids clobbering unrelated front-LED states such as `LED_POWER_METER_SEARCH`.
- Extract the transition logic into a small pure helper so it can be unit-tested on host in `firmware/emotion_test/` via CuTest.

### 2. Decide Recovery Hysteresis Threshold *(Open Design Choice)*

Hysteresis means using two different thresholds — one to turn the warning **on** (`≤ 7300 mV`, `ADC ≤ 206` = `7267 mV`) and a slightly higher one to turn it **off** — to prevent rapid toggling from 1-count ADC noise right at `7.30 V`.

Options (choose during implementation):

| Option | Clear Threshold | Min ADC to Clear | Effect at `7.37 V` (`ADC 209`) | Trade-off |
| :--- | :---: | :---: | :--- | :--- |
| **No hysteresis** | `> 7300 mV` | `207` (`7305 mV`) | Clears to green | Simplest; LED & Page `0x52` always match. At ~129 s interval, occasional red/green flips near `7.30 V` are low-annoyance. |
| **Small hysteresis** | `≥ 7350 mV` | `209` (`7372 mV`) | Clears to green | Stops 1–2 count jitter right on `7.30 V` while still allowing `7.37 V` to recover. |
| **Wide hysteresis** | `≥ 7450 mV` | `212` (`7477 mV`) | **Stays red** (deadband) | Strongest anti-flicker, but keeps packs between `7.31–7.44 V` latched red until recharged. |

Also decide whether hysteresis applies only to the LED transition helper or inside `battery_status()` (if inside `battery_status()`, Page `0x52` status label and LED always agree 1:1).

### 3. Move Boot `battery_read_start()` Before `resistance_init()` *(Avoids Boot Sag)*

- Move the single line `battery_read_start();` from [main.c:1686](../../firmware/emotion/main.c#L1686) to right before `resistance_init()` ([main.c:1659](../../firmware/emotion/main.c#L1659)).
- **Why this is clean & low-risk:**
  - `battery_init()` already ran in `peripheral_init()` and `sd_nvic_*` is ready after `s310_init()`.
  - `s310_init()` / `ble_ant_init()` / `user_profile_get()` / `magnet_init()` already provide settling time past `PIN_EN_SERVO_PWR` turn-on.
  - 8-bit ADC conversion takes **~20 µs** (no `USE_BATTERY_READ_PIN` wait on `V2_REV_A1`), so boot latency impact is effectively zero.
  - Because `ADC_IRQHandler()` queues through `app_sched_event_put()`, `on_battery_result()` still runs only after `app_sched_execute()` starts in the `for (;;)` loop — callback ordering is unchanged.
- **Subtlety:** Because `battery_read_start()` is non-blocking, it relies on the ~20 µs conversion completing before `resistance_init()` begins pulsing the servo (`pwm_gpiote_init` / `pwm_ppi_init` / `pwm_timer_init` run first). If deterministic completion before PWM start is desired, a bounded spin on conversion completion is still `< 1 ms`, or simply rely on the runtime latch fix as defense-in-depth.

### 4. Non-Blocking Runtime Servo-Aware Deferral *(No Blocking Calls)*

Piggyback on the existing 4 Hz timer (`ant_4hz_timeout_handler()`, [main.c:482](../../firmware/emotion/main.c#L482)) with zero loops, zero `nrf_delay_ms()`, and zero extra timers:

- Add `static bool m_battery_read_pending = false;` (and optionally `static uint8_t m_battery_defer_ticks = 0;`, 1 B each).
- In `sensor_read_timeout_handler()` ([main.c:586-598](../../firmware/emotion/main.c#L586-L598)):
  - If `pwm_is_moving()` is `false`: clear `m_battery_read_pending` and call `battery_read_start()`.
  - If `pwm_is_moving()` is `true`: set `m_battery_read_pending = true` (reset retry counter) and return immediately.
- In `ant_4hz_timeout_handler()`:
  - If `m_battery_read_pending` and (`!pwm_is_moving()` or `m_battery_defer_ticks >= 40` /* ~10 s cap */): clear `m_battery_read_pending`, reset counter, and call `battery_read_start()`.
  - Else if `m_battery_read_pending`: increment `m_battery_defer_ticks`.
- The 10 s cap ensures back-to-back ERG/SIM servo adjustments can never starve battery monitoring or `BAT_CRITICAL` shutdown protection.

*(Note: `BAT_CRITICAL` shutdown `< 6 V` could also optionally require a second confirming sample before `on_power_down(false)` to protect against a single spurious sag.)*

### 5. Optional Protocol Cleanup *(Low Priority, Separate or Bundled)*

- Add `case ANT_PAGE_BATTERY_STATUS:` to `dequeue_request()` in [ant_fec.c:814-879](../../firmware/emotion/services/ant_fec.c#L814-L879) calling `BatteryStatusSend(m_current_state.battery_status)` (or passing battery status cleanly) so the PWA's on-connect `Req 0x52` responds immediately instead of waiting up to ~15 s.
- Optionally align `battery.c:129` `* 255` with ANT+/PWA `/ 256` (~4.8 mV difference; cosmetic).

---

## Edge Cases & Verification Plan

- **RAM / Flash check:** Expected delta is negligible (~2 B RAM for flags, small flash delta for transition helper + deferral guard). Confirm via `emotion/_build/*.Map` (`__StackLimit - __HeapLimit`) and zero `__aeabi_d*` symbols after Docker release build, plus clean debug build per [AGENTS.md](../../AGENTS.md).
- **Host-side CuTest (`./docker-build.sh test`):**
  - Low → healthy recovery clears warning flag and signals `LED_POWER_ON`.
  - Healthy → healthy does **not** re-assert `LED_POWER_ON` (preserves `LED_POWER_METER_SEARCH`, etc.).
  - `on_charge_status()` clears `m_batt_warning_active`.
  - Chosen hysteresis deadband holds/clears at exact boundary millivolts (`7267`, `7305`, `7335`, `7372`, `7477`).
  - Deferral state machine defers while `pwm_is_moving()`, fires immediately once idle, and forces a read at the ~10 s tick cap.
- **Hardware / On-Bike Check (including `#5680`):**
  - Power on at ~`7.35–7.40 V` battery voltage: confirm solid green front LED (no boot-time red blink) and `7.37V (OK)` in PWA.
  - Trigger a temporary dip or simulate `BAT_LOW`, then verify the next healthy periodic read clears the front LED back to solid green.
  - Plug/unplug charger while in `LED_BATT_LOW` and confirm charger LED transitions cleanly without fighting `m_batt_warning_active`.
  - If item 5 is included, verify `Req 0x52` on PWA connect returns Page `0x52` immediately without waiting for the passive interleave slot.
