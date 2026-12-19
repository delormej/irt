# Technical Plan: Phase 6 — On-Device ANT+ FE-C Spin-Down Calibration (`v2.1.0`)

## 1. Context, Architecture & Module Seams
* **References:** `plans/active/phase-6-spindown/spec.md`, `plans/active/phase-6-spindown/answers.md`, `plans/research/phase-6-context.md`, `plans/audits/phase-6-design-audit.md`.
* **Core Architectural Decision (Pure Engine + Callback Injection):** Decouple `libraries/calibration.{h,c}` completely from SoftDevice/Nordic drivers (`nrf_pwm`, `irt_led`, `pstorage`, `resistance`) via a read-only `calibration_ops_t` vtable (stored in `.rodata` in `main.c`) and pure Page `0x01`/`0x02`/`0xF0:0x68` encoder/decoder helpers. This allows `test_calibration.exe` to compile and link real `calibration.c`, `speed.c`, `speed_event_fifo.c`, `magnet.c`, and `power.c` on host with zero `test_resistance.c` stub collisions.
* **Zero-Phase-Bias Band Boundary Kinematics & Dead-Stop Safety:** Reset `have_prev = false` on entering `ACCEL`. On each 4 Hz tick, sample tick-exact `speed_event_t` `(event_time_2048, accum_flywheel_ticks)` via `speed_last_event_get()`. Compute interval speed `v_curr = ds_k / dt_k` over `[prev → curr]`. When `v_curr` crosses downward through band edge `e_i ∈ {10.0, 8.0, 6.0, 4.0, 2.0}` m/s, anchor the band boundary at exact hardware snapshot `prev` (`T = prev.event_time_2048`, `N = prev.accum_flywheel_ticks`) with second-order instantaneous speed `v_edge = (v_prev * dt_curr + v_curr * dt_prev) / (dt_prev + dt_curr)`. Step `[prev → curr]` then becomes the first sub-interval of the newly entered band, so `Σ dt_k ≡ Δt_i` and `Σ ds_k ≡ Δs_i` telescope with `< 0.1%` phase error. In `COASTING`, always increment `stage_ticks` on every 4 Hz tick even when `d_ticks == 0` / `dt_2048 == 0` so braking to a dead stop before `2.0 m/s` hits the `15.0 s` band timeout cleanly (`EC-02`). Use single-precision `lroundf()` (never double `round()`) for `SpinDownTime` ms (`INV-13`, `C-01`).
* **3× Page `0x01` Response Delivery & Safe Session Exit:** `CAL_STATE_RESPONDING` transmits Page `0x01` directly via `ant_fec_calibration_send()` on 3 consecutive 4 Hz ticks before exiting to `CAL_STATE_IDLE`, keeping `fec_req_queue.c` and `test_fec_req_queue.c` 100% untouched (`C-04`). On `RESPONDING → IDLE` (or `calibration_stop()`), iff `servo_engaged` is true (active spin-down session), park the servo back to `MAGNET_POSITION_OFF` (`2000`) via `mp_ops->hold_servo(MAGNET_POSITION_OFF)` and invoke `mp_ops->on_led(false)` (`LED_CALIBRATION_EXIT`); never touch servo or LED after a rejected Zero-Offset-only request (`INV-09`, `EC-01`).

### Affected & Created Files
* **Firmware — Modified:**
  * `irt/firmware/emotion/libraries/speed.{h,c}`: add `bool speed_last_event_get(speed_event_t* p_event)` returning latest FIFO `speed_event_t` (full 20-bit `event_time_2048`, no 32 s truncation).
  * `irt/firmware/emotion/libraries/resistance.{h,c}`: add `void resistance_calibration_hold(uint16_t servo_pos)` — calls `app_timer_stop(m_adjust_timer_id)`, sets `mode = RESISTANCE_SET_STANDARD`, `level = 0`, `m_servo_ramping = false`, and commands `resistance_position_set(servo_pos, 0u)`.
  * `irt/firmware/emotion/libraries/user_profile.c`: reset `retry = 0;` on `result == NRF_SUCCESS` in `profile_update_pstorage_cb_handler()`.
  * `irt/firmware/emotion/libraries/wahoo.h`: add `#define IRT_CALIBRATION_COMMAND 0x68`.
  * `irt/firmware/emotion/libraries/calibration.{h,c}`: replace stub & fix header linkage (`bool calibration_in_progress;` and mismatched `calibration_end()` removed); implement warmup/decay counter, state machine, 4-band energy-balance `F_rr` / `k_gap` fitter, sentinel guard, flash persist+revert, and pure wire codec:
    * Types: `calibration_mode_e` (`CAL_MODE_NONE=0`, `CAL_MODE_MAG_OFF=1`, `CAL_MODE_MAG_ON=2`), `calibration_state_e` (`CAL_STATE_IDLE..CAL_STATE_RESPONDING`), `calibration_rx_action_e` (`CAL_RX_NONE`, `CAL_RX_START_MAG_OFF`, `CAL_RX_START_MAG_ON`, `CAL_RX_REJECT_ZERO_OFFSET`, `CAL_RX_ABORT`), `calibration_ops_t` (`hold_servo`, `is_servo_moving`, `get_last_speed_event`, `get_drum_delta_t`, `store_profile`, `on_led`, `on_magnet_updated`), `calibration_tx_state_t` (`state`, `mode`, `success`, `temp_c`, `spindown_ms`).
    * Lifecycle & guards: `calibration_init(user_profile_t*, const calibration_ops_t*)`, `calibration_warmup_tick(uint16_t accum_flywheel_ticks)`, `calibration_warmup_ticks_get(void)`, `calibration_is_active(void)`, `calibration_state_get(void)`, `calibration_request_start(calibration_mode_e, bool skip_warmup)` (no-op if not `IDLE`), `calibration_request_reject_zero_offset(float temp_c)` (**strict no-op if `state != CAL_STATE_IDLE`**; sets `servo_engaged = false`, `mode = CAL_MODE_NONE`, enters `RESPONDING` without LED/servo calls), `calibration_request_abort(void)` (**acts only in `WARMUP`/`ACCEL`/`COAST_READY`/`COASTING`**; no-op in `IDLE` or `RESPONDING`), `calibration_stop(void)`, `void calibration_progress(irt_context_t*)`, `calibration_tx_state_get(calibration_tx_state_t*)`, `calibration_should_send_page2(void)`, `calibration_on_response_sent(void)` (on 3rd TX: transitions to `IDLE`, and iff `servo_engaged`, parks servo to `MAGNET_POSITION_OFF` + calls `on_led(false)`).
    * Pure codec & helpers: `calibration_encode_temp(float)`, `calibration_encode_page2(const calibration_tx_state_t*, uint8_t out[8])`, `calibration_encode_page1_response(const calibration_tx_state_t*, uint8_t out[8])`, `calibration_decode_page1_request(const uint8_t buf[8])`, `calibration_decode_irt_command(const uint8_t buf[8], bool* p_skip_warmup)`, `calibration_encode_gap_offset(float k_gap)`.
  * `irt/firmware/emotion/ble_ant.h`: update callback to `void (*on_request_calibration)(uint8_t action, bool skip_warmup);` (`ble_ant.c` requires no edits).
  * `irt/firmware/emotion/services/ant_fec.{h,c}`: add `FEC_Page1` struct; wire `CALIBRATION_REQUEST_PAGE` (`0x01`) and `WF_ANT_RESPONSE_PAGE_ID` (`0xF0`) → `IRT_CALIBRATION_COMMAND` (`0x68`); block `0x30–0x33` and `0xF0:0x61` while `calibration_is_active()`; update signature to `void ant_fec_calibration_send(irt_context_t * p_power_meas)` (zero unused-param warnings) to strictly alternate Page `0x02` and Page `0x10` during active stages and emit 3× Page `0x01` in `RESPONDING`.
  * `irt/firmware/emotion/main.c`: wire `static const calibration_ops_t m_cal_ops` (`.rodata`), call `calibration_init()` at boot, call `calibration_warmup_tick(m_current_state.accum_flywheel_ticks)` every 4 Hz tick, reload WDT (`WDT_RELOAD()`) on session start in `on_request_calibration()` and on each 4 Hz tick while `calibration_is_active()` (`INV-09`), call `calibration_progress(&m_current_state)` + `ant_fec_calibration_send(&m_current_state)`, guard `on_set_resistance()` and **all** remote buttons (`on_button_up`, `on_button_down`, `on_button_long_up`, `on_button_long_down`, `on_button_menu`) with `!calibration_is_active()` (removing legacy `crr_adjust()` and unused `CRR_ADJUST_VALUE` for 0 `-Wall` warnings), and update `on_button_long_menu()` + forward declaration (`main.c:126`) to `on_request_calibration(CAL_RX_START_MAG_OFF, false)`.
  * `irt/firmware/emotion/Makefile`: bump `SW_REVISION_MAJ=2`, `SW_REVISION_MIN=1`, `SW_REVISION_BLD=0`.
  * `irt/firmware/emotion_test/libraries/test_resistance.c`: add `test_resistance_calibration_hold()` testing `resistance_calibration_hold()` against real `resistance.c` (`s_timer_stop_count`, `mode`, `level`, direct `2000`/`1100` `s_pwm_pos`).
  * `irt/firmware/emotion_test/makefile` & `irt/firmware/docker-build.sh`: add `test_calibration.exe` target and execution.
* **Firmware — Created:**
  * `irt/firmware/emotion_test/calibration/test_calibration.c`: dedicated CuTest suite linking real `calibration.c`, `speed.c`, `speed_event_fifo.c`, `magnet.c`, `power.c`.
* **PWA — Modified & Created:**
  * `irt_pwa/src/ant/irtProtocol.ts`: add `AntPage.CALIBRATION_REQUEST_RESPONSE` (`0x01`), `AntPage.CALIBRATION_IN_PROGRESS` (`0x02`), `IrtCommand.CALIBRATION` (`0x68`), `IrtCalibrationMode`, `FecCalibrationProgress`, `FecCalibrationResponse`, `encodeFecCalibrationRequest`, `encodeIrtCalibrationCommand`, `decodeFecCalibrationProgress`, `decodeFecCalibrationResponse`, `deriveSpinDownUiStage`.
  * `irt_pwa/src/hooks/useAntDevice.ts`: decode Pages `0x01`/`0x02`, expose calibration state & actions (`startFecSpinDown`, `startIrtCalibration`, `abortCalibration`, `resetCalibrationResult`), deduplicate 3× Page `0x01` Pass and auto-request Page `0xF2` refresh after Mag-OFF pass.
  * `irt_pwa/src/components/SpinDownCalibrationCard.tsx` (new): guided Spin-Down Calibration UI card (`Mag-OFF F_rr` & `Mag-ON k_gap`, `skip_warmup` bench toggle, Warmup → Accelerate → Coast → Result stepper, live speed/temp/SpinDownTime/refreshed `F_rr`, Abort).
  * `irt_pwa/src/App.tsx`: render `<SpinDownCalibrationCard />` on the Bench tab alongside Settings & Diagnostics.
  * `irt_pwa/src/ant/spindown.test.ts` (new): Vitest unit tests for all golden wire vectors, sentinels, and UI stage transitions.

---

## 2. RAM & Flash Budget Analysis (`nRF51422_xxAA`, Baseline `v2.0.2`)
* **Baseline Headroom (`v2.0.2`):** Flash `43,176 / 143,360 B` (`100,176 B` free); RAM headroom `__StackLimit (0x20003780) - __HeapLimit (0x20003400) = 896 B`.
* **Static `.bss` Breakdown (`calibration.c` single `cal_ctx_t` struct, no sample history arrays):**
  * Callbacks & profile pointers (`mp_profile`, `mp_ops`): `8 B`
  * Warmup (`warmup_ticks` 4, `last_flywheel_ticks` 2, `warmup_init` 1, `servo_engaged` 1): `8 B`
  * State, timers & TX control (`state` 1, `mode` 1, `skip_warmup` 1, `band_idx` 1, `stage_ticks` 2, `stopped_ticks` 2, `resp_tx_rem` 1, `tx_toggle` 1, `last_success` 1, pad 1, `last_spindown_ms` 2, pad 2, `last_temp_c` 4): `20 B`
  * Previous tick snapshot (`prev_event` 8, `prev_v_raw` 4, `prev_dt_s` 4, `have_prev` 1, pad 3): `20 B`
  * Active band (`coast_start_t2048` 4, `band_start_t2048` 4, `band_start_ticks` 2, pad 2, `band_v_start` 4, `band_E_drag` 4, `band_E_mag1` 4): `24 B`
  * Running totals + per-band consistency (`sum_dE`, `sum_ds`, `sum_E_drag`, `sum_E_mag1` = `16 B`; `band_x[4]` = `16 B`): `32 B`
  * **Subtotal `calibration.c` `.bss`: `112 B`** (replaces `2 B` old stub → `+110 B`).
  * **`ant_fec.c` delta:** removing `static FEC_Page2 page` (8 B `.data`) and `static uint8_t count` (1 B `.bss`) saves **`-9 B`**.
  * **`main.c` / `speed.c` / `resistance.c` / `user_profile.c` RAM delta:** **`0 B`** (`m_cal_ops` is `const` in Flash).
* **Net Projected RAM Delta:** **`+101 B`** (`<= 160 B` limit) → Projected `__StackLimit - __HeapLimit ≈ 795 B` (`>= 750–800 B` target, `>= 736 B` floor).
* **Flash & Float Audit:** Estimated `+3.0 KB` `.text` → `~46.2 KB / 143.3 KB` (`~97 KB` free). Strict single-precision float (`f` suffixes, `fabsf`, `lroundf`, `!(x > 0.0f)`) guarantees **zero new `__aeabi_d*` symbols**.

---

## 3. Verification Commands *(Run Firmware Builds in Exact Order)*
1. **Firmware Host Unit Tests:** `./irt/firmware/docker-build.sh test` (builds & runs `test.exe` [incl. `test_resistance_calibration_hold`], `test_power_speed.exe`, `test_ant_bp.exe`, `test_calibration.exe`).
2. **Firmware Clean Debug Build:** `./irt/firmware/docker-build.sh clean && ./irt/firmware/docker-build.sh debug` (clean `-DENABLE_DEBUG_LOG` build, 0 warnings in modified files).
3. **Firmware Clean Release Package (`v2.1.0`):** `./irt/firmware/docker-build.sh clean && ./irt/firmware/docker-build.sh package` (produces clean release `_build/IRT_V2_REV_A1_C_2_1_0.{elf,Map,hex,bin,zip}` with 0 warnings in modified files).
4. **Firmware Release Size, RAM Headroom & Non-LTO Double-Float Audit (`C-01`, `C-02`):**
   ```bash
   ./irt/firmware/docker-build.sh size && \
   python3 -c "import re; m=open('irt/firmware/emotion/_build/IRT_V2_REV_A1_C_2_1_0.Map').read(); hl=int(re.search(r'0x([0-9a-f]+)\s+__HeapLimit',m).group(1),16); sl=int(re.search(r'0x([0-9a-f]+)\s+__StackLimit',m).group(1),16); base={'__aeabi_d2iz','__aeabi_d2uiz','__aeabi_dcmpeq','__aeabi_dcmpge','__aeabi_dcmpgt','__aeabi_dcmple','__aeabi_dcmplt','__aeabi_ddiv','__aeabi_dsub'}; found=set(re.findall(r'__aeabi_d\w+',m)); new_d=sorted(found-base); print(f'Free RAM: {sl-hl} B; new __aeabi_d*: {new_d}'); assert sl-hl >= 736 and not new_d" && \
   docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/irt:/workspace" -w /workspace/firmware/emotion irt-firmware-builder bash -c 'for obj in calibration.o ant_fec.o; do cmd=$(make -B -n _build/$obj | grep arm-none-eabi-gcc | sed "s/-flto/-fno-lto/; s|-o _build/$obj|-o /tmp/${obj}.nolto|; s/-MD//"); eval "$cmd" && ! arm-none-eabi-nm -u /tmp/${obj}.nolto | grep -E "__aeabi_d"; done && echo "OK: zero __aeabi_d* in calibration.o & ant_fec.o"'
   ```
5. **PWA Unit Tests:** `cd irt_pwa && npm test` (runs `vitest run`, including `src/ant/spindown.test.ts`).
6. **PWA Typecheck & Production Build:** `cd irt_pwa && npx tsc --noEmit && npm run build`.

---

## 4. Requirements Traceability Matrix (RTM)
| ID | Source File(s) & Function(s) | Verification (Exact Test Name / Check) |
| :--- | :--- | :--- |
| INV-01 | `calibration.{h,c}`, `magnet.h`, `irt_common.h` | `test_calibration.c::test_locked_constants_and_mag_lut` |
| INV-02 | `speed.{h,c}::speed_last_event_get`, `calibration.c::calibration_progress` | `test_calibration.c::test_mag_off_frr_e2e_energy_balance` |
| INV-03 | `calibration.c::calibration_fit_band`, `calibration_finalize_coast` | `test_calibration.c::test_mag_off_frr_e2e_energy_balance` |
| INV-04 | `calibration.c::calibration_progress`, `power.c::power_thermal_step` | `test_calibration.c::test_mag_on_kgap_thermal_e2e` |
| INV-05 | `calibration.c::calibration_finalize_coast`, `calibration_encode_gap_offset` | `test_calibration.c::test_bounds_consistency_and_sentinel` |
| INV-06 | `calibration.c::calibration_warmup_tick`, `main.c::ant_4hz_timeout_handler` | `test_calibration.c::test_warmup_accumulate_and_cooldown_decay` |
| INV-07 | `calibration.c::calibration_request_start`, `calibration_progress` | `test_calibration.c::test_warmup_strict_gate_vs_skip_override` |
| INV-08 | `calibration.c::calibration_encode_temp` | `test_calibration.c::test_temperature_encoding_and_invalid` |
| INV-09 | `resistance.c::resistance_calibration_hold`, `calibration.c`, `ant_fec.c`, `main.c` | `test_calibration.c::test_servo_hold_moving_guard_and_state_machine`, `test_resistance.c::test_resistance_calibration_hold` |
| INV-10 | `calibration.c::calibration_finalize_coast`, `user_profile.c` | `test_calibration.c::test_flash_persist_once_and_revert_on_error` |
| INV-11 | `calibration.c::calibration_decode_page1_request`, `ant_fec.c::ant_fec_rx_handle` | `test_calibration.c::test_golden_wire_vectors_rx_tx`, `test_zero_offset_only_rejected_3x` |
| INV-12 | `calibration.c::calibration_encode_page2`, `ant_fec.c::ant_fec_calibration_send` | `test_calibration.c::test_golden_wire_vectors_rx_tx`, `test_page2_page10_interleave` |
| INV-13 | `calibration.c::calibration_encode_page1_response`, `ant_fec.c::ant_fec_calibration_send` | `test_calibration.c::test_golden_wire_vectors_rx_tx`, `test_response_3x_then_idle` |
| INV-14 | `wahoo.h`, `calibration.c::calibration_decode_irt_command`, `ant_fec.c` | `test_calibration.c::test_golden_wire_vectors_rx_tx` |
| AC-01 | `calibration.c`, `ant_fec.c`, `resistance.c`, `speed.c`, `main.c` | `test_calibration.c::test_mag_off_frr_e2e_energy_balance` |
| AC-02 | `calibration.c::calibration_warmup_tick`, `calibration_progress` | `test_calibration.c::test_warmup_accumulate_and_cooldown_decay`, `test_warmup_strict_gate_vs_skip_override` |
| AC-03 | `calibration.c`, `magnet.c`, `power.c` | `test_calibration.c::test_mag_on_kgap_thermal_e2e` (verifies servo parks to `2000` on exit) |
| AC-04 | `irtProtocol.ts`, `useAntDevice.ts`, `SpinDownCalibrationCard.tsx`, `App.tsx` | `irt_pwa/src/ant/spindown.test.ts` (all suites) + `npm run build` |
| AC-05 | `emotion_test/makefile`, `test_resistance.c`, `docker-build.sh`, `Makefile` | `./irt/firmware/docker-build.sh test` + clean `package` |
| EC-01 | `calibration.c::calibration_request_reject_zero_offset` | `test_calibration.c::test_zero_offset_only_rejected_3x` (IDLE reject w/o LED/servo + active ignore) |
| EC-02 | `calibration.c::calibration_progress` | `test_calibration.c::test_repedal_consistency_and_band_timeout_abort` (incl. dead-stop `d_ticks==0` timeout & park) |
| EC-03 | `calibration.c::calibration_finalize_coast` | `test_calibration.c::test_bounds_consistency_and_sentinel` |
| EC-04 | `calibration.c::calibration_progress` | `test_calibration.c::test_stage_timeouts` |
| EC-05 | `calibration.c::calibration_progress`, `speed.c::speed_last_event_get` | `test_calibration.c::test_rtc1_20bit_wraparound` |
| EC-06 | `calibration.c`, `ant_fec.c`, `main.c` | `test_calibration.c::test_duplicate_start_ignored_and_vendor_abort` (incl. abort no-op in IDLE/RESPONDING) |
| EC-07 | `calibration.c::calibration_encode_temp`, `calibration_finalize_coast` | `test_calibration.c::test_temperature_encoding_and_invalid`, `test_flash_persist_once_and_revert_on_error` |
| EC-08 | `calibration.c::calibration_encode_gap_offset` | `test_calibration.c::test_bounds_consistency_and_sentinel` |
| EC-09 | `calibration.h`, `calibration.c::calibration_progress` | `test_calibration.c::test_servo_hold_moving_guard_and_state_machine` + strict build |
| C-01 | `calibration.c`, `ant_fec.c` | Release `.Map` baseline diff + non-LTO `arm-none-eabi-nm -u` on `calibration.o` & `ant_fec.o` (zero `__aeabi_d*`) |
| C-02 | `calibration.c`, `ant_fec.c` | Clean release `docker-build.sh size` + `.Map` check (`__StackLimit - __HeapLimit >= 736 B`) |
| C-03 | `emotion/Makefile`, `docker-build.sh` | Clean `IRT_V2_REV_A1_C_2_1_0.zip` built via `docker-build.sh` |
| C-04 | `user_profile.h`, `magnet.h`, `fec_req_queue.c` | `test.exe` (`test_magnet`, `test_fec_req_queue`) + compile-time size asserts (`108 B`, `40 B`) |

---

## 5. Ordered Execution Groups & TDD Tasks
*Groups 1 and 2 have zero compile-time coupling and can execute in parallel once wire vectors are locked by `spec.md`.*

### Group 1 — Firmware Spin-Down Engine, FE-C Integration & Host Test Suite
- [x] **Task 1.1 (RED — Failing Host Test Suites):** Create `irt/firmware/emotion_test/calibration/test_calibration.c` covering all 13 named CuTest cases in the RTM (synthetic Mag-OFF `F_rr` at `15.5 N`, Mag-ON `k_gap` at `1.12` w/ `drum_delta_t = 15 °C` & exit park to `2000`, RTC1 wrap across `0xFFFFF → 0x00000`, warmup/decay, re-pedaling/dead-stop `d_ticks==0` timeout/bounds/consistency rejections, `-1 → 0` sentinel, flash failure revert, IDLE-only zero-offset reject w/o LED or servo side effects + active ignore, abort no-op in IDLE/RESPONDING, 1:1 Page `0x02`/`0x10` interleave, 3× Page `0x01` response, and all 9 golden wire vectors). Add `test_resistance_calibration_hold()` to `emotion_test/libraries/test_resistance.c`. Wire `test_calibration.exe` into `emotion_test/makefile` and `docker-build.sh:93`; confirm build/tests fail before implementation.
- [x] **Task 1.2 (GREEN — Support Seams):** Implement `speed_last_event_get()` in `libraries/speed.{h,c}`, `resistance_calibration_hold()` in `libraries/resistance.{h,c}`, retry-reset fix in `libraries/user_profile.c`, and `IRT_CALIBRATION_COMMAND` (`0x68`) in `libraries/wahoo.h`.
- [x] **Task 1.3 (GREEN — Pure Calibration Engine):** Implement `libraries/calibration.{h,c}` (removing tentative `bool calibration_in_progress;` and mismatched `calibration_end()`), with `cal_ctx_t` (`<= 112 B` `.bss`), warmup/decay, tick-exact boundary interpolation (`have_prev` reset on `ACCEL`, `stage_ticks` incremented on `d_ticks == 0` in `COASTING`), 4-band energy-balance `F_rr` & `k_gap` fitting, bounds/consistency checks, `-1 → 0` sentinel guard, single-shot persist + revert, IDLE-only zero-offset reject, active-only abort, servo park to `2000` + LED exit iff `servo_engaged`, `lroundf()` ms encoding, and pure Page `0x01`/`0x02`/`0xF0:0x68` codec.
- [x] **Task 1.4 (GREEN — ANT+ FE-C & `main.c` Wiring + Version Bump):** Update `ble_ant.h`, `services/ant_fec.{h,c}` (`ant_fec_calibration_send(irt_context_t*)`), `main.c` (incl. `WDT_RELOAD()` on calibration start & active 4 Hz ticks, guarding `on_button_up`/`down`/`long_up`/`long_down`/`menu`, updating `on_button_long_menu()` + forward decl, removing `crr_adjust()`), and bump `emotion/Makefile` to `2.1.0`.
- [x] **Task 1.5 (REFACTOR & VERIFY):** Run Firmware Verification Commands 1–4 in exact order (`test` → `clean && debug` → `clean && package` → `size` + release `.Map` RAM & non-LTO `nm -u` double-float audit); confirm 100% pass, 0 warnings in modified files, `__StackLimit - __HeapLimit >= 736 B`, and 0 new `__aeabi_d*` symbols.

### Group 2 — `irt_pwa` FE-C Calibration Codec, Hook, UI Card & Vitest (Parallel with Group 1)
- [x] **Task 2.1 (RED — Failing Vitest Suite):** Create `irt_pwa/src/ant/spindown.test.ts` testing all golden wire vectors (`Page 0x01` Req/Pass/Fail, `Page 0x02` Warmup/Accel/Coast for Mag-OFF `5720 ms` & Mag-ON `2360 ms`, `Page 0xF0:0x68` Mag-OFF/Mag-ON/skip_warmup/Abort), invalid `0xFF`/`0xFFFF` sentinels, temperature bounds, and `deriveSpinDownUiStage()` transitions; run `npm test` and confirm RED.
- [x] **Task 2.2 (GREEN — Protocol Codec & Device Hook):** Add Page `0x01`/`0x02`/`0xF0:0x68` constants, types, encoders, decoders, and stage helper to `irt_pwa/src/ant/irtProtocol.ts`; wire RX handling, actions, and post-Mag-OFF-pass Page `0xF2` refresh into `irt_pwa/src/hooks/useAntDevice.ts`.
- [x] **Task 2.3 (GREEN — Spin-Down UI Card & App Wiring):** Create `irt_pwa/src/components/SpinDownCalibrationCard.tsx` and mount it in `irt_pwa/src/App.tsx` (Bench view) with live speed, target speed, ambient temp, Warmup→Accel→Coast→Result guidance, mode selector, bench `skip_warmup` toggle, Abort button, and refreshed `F_rr` display.
- [x] **Task 2.4 (REFACTOR & VERIFY):** Run `cd irt_pwa && npm test && npx tsc --noEmit && npm run build` and confirm 100% pass.

## Blockers
*None.*
