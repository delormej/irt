# Spec: Phase 6 — On-Device ANT+ FE-C Spin-Down Calibration (`v2.1.0`)

## Capability & References
* **Capability:** On-device, tick-exact energy-balance spin-down calibration of Mag-OFF base rolling resistance (`F_rr` via standard ANT+ FE-C Page `0x01` / `0x02`, compatible with Zwift, Garmin, and `irt_pwa`) and Mag-ON magnetic gap scale (`k_gap` via IRT vendor Page `0xF0` command `0x68`), plus `irt_pwa` FE-C Page `0x01`/`0x02` codec, guided Spin-Down Calibration UI card, and firmware/PWA test suites.
* **References:**
  * `plans/master_plan.md` (Locked Physics Parameters, Phase 6 milestone)
  * `plans/phases/phase-6-spindown-calibration.md` (Steps 6.1–6.3)
  * `plans/research/phase-6-context.md` (Firmware inventory, RAM/Flash budget, subtleties)
  * `plans/active/phase-6-spindown/answers.md` (Settled user decisions Q1–Q3)

---

## Domain Invariants

### Physics & Energy-Balance Parameter Fitting
* **INV-01 (Locked Constants):** Spin-down uses `M_eff = ROLLER_INERTIA_KG = 11.2f` kg, `FLYWHEEL_TICK_PER_METER = 17.391304f` ticks/m, 20-bit RTC1 `1/2048 s` timestamps masked with `0xFFFFFu`, locked `K_drag = user_profile->ca_drag` (default `0.015728f` N·s²/m²), `MAG_LUT_A10[12] = 3563u` (`A(1100) = 356.3f` W), and thermal `v_pk(T) = v_pk0 * (1.0f + 0.0040f * drum_delta_t)`. *(Source: `master_plan.md`, `phase-6-context.md §1.1, §3.4–3.5`, `answers.md §1`)*
* **INV-02 (Contiguous Speed Bands & Tick-Exact Kinematics):** Calibration guides the rider to `TargetSpeed = 11.180f` m/s (`25.0 mph`), then captures 4 contiguous coastdown bands on downward crossings using unfiltered tick-exact `speed_event_t` snapshots `(event_time_2048, accum_flywheel_ticks)` (never the 1.5 s boxcar): Band 0 `10.0 → 8.0`, Band 1 `8.0 → 6.0`, Band 2 `6.0 → 4.0`, Band 3 `4.0 → 2.0` m/s. For each band $i$: $\Delta t_i = ((T_{i,2} - T_{i,1}) \mathbin{\&} \text{0xFFFFF}) / 2048.0\text{f}$ s, $\Delta s_i = \Delta\text{ticks}_i / 17.391304\text{f}$ m, $\bar{v}_i = \Delta s_i / \Delta t_i$, $\Delta E_i = 0.5\text{f} \cdot M_{\text{eff}} \cdot (v_{i,1}^2 - v_{i,2}^2)$, and $\bar{P}_i = \Delta E_i / \Delta t_i$. *(Source: `phase-6-spindown-calibration.md §6.1`, `phase-6-context.md §3.4`)*
* **INV-03 (Mag-OFF `F_rr` Fit):** In Mag-OFF mode (`servo = 2000`), aerodynamic drag energy per band is accumulated as $E_{\text{drag},i} = \sum_k v_k^3\,\Delta t_k$ (equivalently $v_{\text{cube},i} = E_{\text{drag},i}/\Delta t_i$), yielding per-band $F_{\text{rr},i} = (\bar{P}_i - K_{\text{drag}}\,v_{\text{cube},i}) / \bar{v}_i$ and energy-weighted fit $\hat{F}_{\text{rr}} = (\sum_i \Delta E_i - K_{\text{drag}}\sum_i E_{\text{drag},i}) / \sum_i \Delta s_i$. `ca_drag` is never modified. *(Source: `answers.md §1`, `phase-6-context.md §1.2`)*
* **INV-04 (Mag-ON `k_gap` Fit):** In Mag-ON mode (`servo = 1100`, mechanical `servo_offset` assumed zeroed), virtual drum thermal ODE `power_thermal_step()` continues running at 4 Hz so live `drum_delta_t` tracks heating. Per band: $E_{\text{base},i} = F_{\text{rr}}\,\Delta s_i + K_{\text{drag}}\,E_{\text{drag},i}$ and unit-`k_gap` magnetic energy $E_{\text{mag1},i} = \sum_k A(1100)\,\text{eddy\_speed\_factor}(v_k, \Delta T_k)\,\Delta t_k$, yielding per-band $k_{\text{gap},i} = (\Delta E_i - E_{\text{base},i}) / E_{\text{mag1},i}$ and energy-weighted fit $\hat{k}_{\text{gap}} = \sum_i(\Delta E_i - E_{\text{base},i}) / \sum_i E_{\text{mag1},i}$. *(Source: `answers.md §1`, `phase-6-context.md §3.5–3.6`)*
* **INV-05 (Sanity Bounds, Multi-Band Consistency & Sentinel Guard):** A completed coastdown passes iff all 4 bands have $\Delta t_i > 0$, $\Delta s_i > 0$, $\Delta E_i > 0$, the fitted parameter is finite and within bounds (`F_rr` $\in [5.0\text{f}, 35.0\text{f}]$ N; `k_gap` $\in [0.50\text{f}, 2.00\text{f}]$), and every band satisfies $|x_i - \hat{x}| / \hat{x} \le 0.25\text{f}$. When encoding `k_gap` into `int16_t gap_offset = (int16_t)lroundf((k_gap - 1.0f) * 1000.0f)`, map `-1` (`MAG_GAP_OFFSET_UNINIT`) to `0` and set `ca_mag_factors.version = MAG_CAL_VERSION` (`2u`). *(Source: `answers.md §1`, `phase-6-context.md §3.5`)*

### Warmup Gate & Temperature Reporting
* **INV-06 (Flywheel-Tick Warmup & Cool-Down Decay):** Firmware maintains a continuous saturating `uint32_t warmup_ticks` in the 4 Hz loop (`CALIBRATION_WARMUP_TICKS = 35000u` ≈ `2,012 m` ≈ `5.0 min` at `15 mph`). While moving (`delta_ticks > 0`), `warmup_ticks = min(35000u, warmup_ticks + delta_ticks)`. While stopped (`delta_ticks == 0`), `warmup_ticks` decays by `29u` ticks per 4 Hz tick (`116 ticks/s`, reaching `0` from `35000u` in `~301.7 s` ≈ `5 min`, saturating at `0`). *(Source: `answers.md §3`)*
* **INV-07 (Strict Gate vs. Vendor Override):** Standard ANT+ FE-C Page `0x01` (`0x80`) ALWAYS enforces `warmup_ticks >= 35000u` before advancing from `CAL_STATE_WARMUP` to `CAL_STATE_ACCEL` (holding Page `0x02` `Temperature Condition = Too Low [0b01]`). Only IRT Page `0xF0` command `0x68` with `flags & 0x01` (`skip_warmup`) may bypass `CAL_STATE_WARMUP`. *(Source: `answers.md §3`)*
* **INV-08 (NCT75 Ambient Temperature Encoding):** Both Page `0x02` and Page `0x01` Response `Byte 3` encode live `m_current_state.temp` (from NCT75) as `uint8_t`: `roundf((temp_c + 25.0f) * 2.0f)` for `temp_c` in `[-25.0f, 102.0f]`, else `0xFF` (invalid). Never gate warmup on PCB temp rising. *(Source: `answers.md §3`, `phase-6-context.md §3.9`)*

### State Machine, Servo Hold & Persistence
* **INV-09 (Deterministic States, Servo Isolation & Safe Exit):** States: `IDLE → WARMUP → ACCEL → COAST_READY → COASTING → RESPONDING → IDLE`. On session entry: reload WDT (`WDT_RELOAD()`, and continue reloading at 4 Hz while active so bounded stage timeouts are not pre-empted by idle shutdown), stop `m_adjust_timer_id`, command servo directly to `target_pos` (`2000` for `F_rr`, `1100` for `k_gap`) with `mode = RESISTANCE_SET_STANDARD, level = 0`, ignore all incoming FE-C/Wahoo resistance commands (`0x30–0x33`, `0xF0/0x61`) and remote resistance buttons (`up`/`down`/`long_up`/`long_down`/`menu` and legacy `crr_adjust()`) while active, require `!pwm_is_moving()` before accepting `ACCEL → COAST_READY`, and set `LED_CALIBRATION_ENTER`. On session exit (`RESPONDING → IDLE`, whether pass, fail, timeout, or abort): park servo back to `MAGNET_POSITION_OFF` (`2000`) so `level == 0` stays synchronized with hardware (including after Mag-ON `k_gap` at `1100`) and set `LED_CALIBRATION_EXIT`; do **not** move the servo or invoke `LED_CALIBRATION_EXIT` when finishing a rejected Zero-Offset-only request that never started an active session. *(Source: `phase-6-context.md §3.7, §3.10`, `phase-6-design-audit.md [SPEC-1], [PLAN-3], [PLAN-5]`)*
* **INV-10 (Atomic Flash Persistence & Page 25 Flag):** On verified pass only, update `mp_user_profile` (`ca_rr` or `ca_mag_factors`), call `user_profile_store()` **at most once** from 4 Hz/scheduler context (never ISR), and check return code (`NRF_SUCCESS`). If flash queue fails, revert in-memory profile field and emit Page `0x01` Failure. On pass, clear `m_current_state.resistance_calibration_required = 0` (Page 25 `TrainerStatusBit` bit 1). On fail/abort, prior flash/RAM calibration values remain strictly unchanged. *(Source: `phase-6-spindown-calibration.md §6.1–6.2`, `phase-6-context.md §3.8`)*

### ANT+ FE-C & IRT Page `0xF0` Wire Contracts
* **INV-11 (Page `0x01` Calibration Request RX):** `ant_fec_rx_handle()` routes `CALIBRATION_REQUEST_PAGE` (`0x01`):
  * `Byte 0 = 0x01`, `Byte 1 = bitmask` (`bit 6 [0x40]` Zero Offset, `bit 7 [0x80]` Spin-Down), `Bytes 2..7` ignored.
  * If `(Byte 1 & 0x80) != 0`: start Mag-OFF `F_rr` calibration (`skip_warmup = false`).
  * If `(Byte 1 & 0x80) == 0` (e.g., `0x40` Zero-Offset-only or `0x00`): while `IDLE`, do not move servo, toggle LED, or alter profile, and transmit 3× Page `0x01` Failure response (`Byte 1 = 0x00`); if a spin-down session is already active, ignore it. *(Source: `phase-6-spindown-calibration.md §6.2`, `phase-6-context.md §6.1`, `phase-6-design-audit.md [PLAN-5]`)*
* **INV-12 (Page `0x02` Calibration In Progress TX & 1:1 Interleaving):** While in `WARMUP`, `ACCEL`, `COAST_READY`, or `COASTING`, `ant_fec_calibration_send()` strictly alternates Page `0x02` and Page `0x10` (General FE Data, for live speed in Zwift/Garmin/`irt_pwa`) on every 4 Hz tick (fixing the non-incrementing `count` bug):
  * `Byte 0 = 0x02`; `Byte 1 = 0x80` (Spin-Down Pending, bit 7; Zero Offset bit 6 = `0`).
  * `Byte 2` (`CalibrationConditions`, bits 4–5 Temp, bits 6–7 Speed):
    * `WARMUP`: `0x10` (Temp Too Low `0b01`, Speed N/A `0b00`)
    * `ACCEL`: `0x60` (Temp OK `0b10`, Speed Too Low `0b01`)
    * `COAST_READY` / `COASTING`: `0xA0` (Temp OK `0b10`, Speed OK `0b10`)
  * `Byte 3 = CurrentTemp` (INV-08); `Bytes 4..5 = TargetSpeed` LE `uint16_t` `0.001 m/s` (`11180 = 0x2BAC` → `0xAC, 0x2B`); `Bytes 6..7 = TargetSpinDownTime` LE `uint16_t` `1 ms` (Mag-OFF `5720 = 0x1658` → `0x58, 0x16`; Mag-ON `2360 = 0x0938` → `0x38, 0x09`). *(Source: `phase-6-spindown-calibration.md §6.2`, `phase-6-context.md §3.2`)*
* **INV-13 (Page `0x01` Calibration Response TX — 3× Guaranteed):** In `RESPONDING`, transmit Page `0x01` on 3 consecutive 4 Hz ticks before exiting calibration mode:
  * `Byte 0 = 0x01`; `Byte 1 = 0x80` (Spin-Down Success) or `0x00` (Fail/Abort); `Byte 2 = 0xFF`; `Byte 3 = CurrentTemp` (INV-08); `Bytes 4..5 = 0xFF, 0xFF` (Zero Offset invalid); `Bytes 6..7 = SpinDownTime` LE `uint16_t` ms (`lroundf(((T_end - T_start) & 0xFFFFFu) * 1000.0f / 2048.0f)` or `(uint32_t)(ms_f + 0.5f)`, clamped `0..65534`, or `0xFF, 0xFF` on fail/abort). *(Source: `phase-6-spindown-calibration.md §6.2`, `phase-6-context.md §3.2`, `phase-6-design-audit.md [SPEC-2]`)*
* **INV-14 (IRT Page `0xF0` Vendor Calibration Command `0x68`):** Collision-free command ID `0x68` (`IRT_CALIBRATION_COMMAND`, following existing `0x60..0x67` in `wahoo.h` and `irtProtocol.ts`):
  * `Byte 0 = 0xF0`; `Byte 1 = 0x68`; `Byte 2 = mode` (`0x00` Abort active calibration, `0x01` Mag-OFF `F_rr` at servo `2000`, `0x02` Mag-ON `k_gap` at servo `1100`); `Byte 3 = flags` (`bit 0 [0x01]` = `skip_warmup`, bits 1–7 reserved `0`); `Bytes 4..7 = 0x00`. *(Source: `answers.md §1, §3`, `wahoo.h:18-22`, `irtProtocol.ts:55-68`)*

### Golden Wire Test Vectors (`temp = 20.0 °C` → `0x5A`)
| Vector | Direction | Exact 8-Byte Payload (Hex) |
| :--- | :---: | :--- |
| Standard FE-C `0x01` Spin-Down Req | RX | `01 80 00 00 00 00 00 00` |
| Zero-Offset-Only `0x01` Req (Reject) | RX | `01 40 00 00 00 00 00 00` |
| Page `0x02` `WARMUP` (Mag-OFF) | TX | `02 80 10 5A AC 2B 58 16` |
| Page `0x02` `ACCEL` (Mag-OFF) | TX | `02 80 60 5A AC 2B 58 16` |
| Page `0x02` `COAST_READY`/`COASTING` | TX | `02 80 A0 5A AC 2B 58 16` |
| Page `0x01` Response Pass (`5720 ms`) | TX (3×) | `01 80 FF 5A FF FF 58 16` |
| Page `0x01` Response Fail / Abort | TX (3×) | `01 00 FF 5A FF FF FF FF` |
| IRT `0xF0` Start Mag-ON `k_gap` (`skip_warmup=1`) | RX | `F0 68 02 01 00 00 00 00` |
| IRT `0xF0` Abort Active Calibration | RX | `F0 68 00 00 00 00 00 00` |

---

## Acceptance Criteria

* **AC-01 (Standard FE-C Mag-OFF `F_rr` E2E):** **Given** a warmed-up roller (`warmup_ticks >= 35000u`), **When** an FE-C controller sends `[01 80 00 00 00 00 00 00]`, **Then** firmware stops ERG/SIM adjust timers, holds servo at `2000`, alternates Page `0x02` (`0x60` → `0xA0`) with Page `0x10` at 4 Hz, captures bands `10→8→6→4→2 m/s` on coastdown, fits $\hat{F}_{\text{rr}}$ within `±1.5%` of synthetic truth, persists `ca_rr` once to flash, clears Page 25 `resistance_calibration_required`, transmits Page `0x01` Pass (`0x80` + measured `SpinDownTime` ms) 3×, and resumes normal telemetry.
* **AC-02 (Warmup Gate & Cool-Down):** **Given** a cold roller (`warmup_ticks = 0`), **When** standard FE-C Page `0x01` (`0x80`) is received, **Then** firmware enters `WARMUP`, transmits Page `0x02` with `CalibrationConditions = 0x10`, refuses coast capture even if speed momentarily exceeds `11.18 m/s`, transitions to `ACCEL` (`0x60`) once `warmup_ticks` reaches `35000u`, and decays `warmup_ticks` to `0` after `~302 s` stopped (`v == 0`).
* **AC-03 (Vendor Mag-ON `k_gap` E2E):** **Given** calibrated `F_rr` and live `drum_delta_t` (e.g. `15.0 °C`), **When** `irt_pwa` sends `[F0 68 02 01 00 00 00 00]`, **Then** firmware skips warmup, holds servo at `1100`, emits Page `0x02` with `TargetSpinDownTime = 2360 ms` (`0x38, 0x09`), thermally compensates `eddy_speed_factor(v, drum_delta_t)` during coastdown, fits $\hat{k}_{\text{gap}}$ within `±2%` of synthetic truth, encodes `gap_offset` (mapping `-1 → 0`), persists once to flash, sends 3× Page `0x01` Pass, and parks servo back to `MAGNET_POSITION_OFF` (`2000`) on exit.
* **AC-04 (`irt_pwa` Codec, UI Card & Vitest):** **Given** an FE-C roller connected via WebUSB ANT+ in `irt_pwa`, **When** the user opens the Spin-Down Calibration card, **Then** `irt_pwa` encodes/decodes Page `0x01` Request/Response, Page `0x02` In Progress, and Page `0xF0/0x68` (`F_rr`, `k_gap`, `skip_warmup`, Abort); guides the rider through Warmup → Accelerate (`TargetSpeed`) → Coast → Result (displaying live speed, temp, measured `SpinDownTime`, and refreshed `F_rr` via Page `0xF2` after Mag-OFF pass); and passes all new Vitest tests.
* **AC-05 (Host Firmware Unit Tests & Build):** **Given** `./irt/firmware/docker-build.sh test` and `./irt/firmware/docker-build.sh package`, **Then** a dedicated `test_calibration.exe` target (wired into `emotion_test/makefile` and `docker-build.sh`) passes all tests covering warmup/decay, 20-bit RTC1 wrap, `F_rr` & `k_gap` energy-balance recovery, re-pedaling/bounds/consistency rejections, `-1` sentinel guard, and all golden wire vectors, and `v2.1.0` firmware builds cleanly within RAM/Flash budgets.

---

## Edge Cases

* **EC-01 (Zero-Offset-Only Request):** RX `[01 40 ...]` or `[01 00 ...]` while `IDLE` → do not enter calibration, move servo, or toggle LED; immediately transmit 3× Page `0x01` Failure `[01 00 FF <temp> FF FF FF FF]`; if a spin-down session is already active, ignore it.
* **EC-02 (Re-Pedaling / Dead-Stop Mid-Coast):** In `COASTING`, if `v_raw > v_prev_raw + 0.25f` m/s OR any band fails consistency (`|x_i - x_hat| / x_hat > 0.25f`) OR any band exceeds `15.0 s` (including if the rider brakes to a dead stop `d_ticks == 0` before crossing `2.0 m/s`) → immediate abort, preserve prior `ca_rr`/`gap_offset`, send 3× Page `0x01` Failure, and park servo to `2000`.
* **EC-03 (Out-of-Bounds / NaN Fit):** If $\hat{F}_{\text{rr}} \notin [5.0\text{f}, 35.0\text{f}]$ N, $\hat{k}_{\text{gap}} \notin [0.50\text{f}, 2.00\text{f}]$, or any intermediate value is `NaN`/non-positive (`!(x > 0.0f)`) → reject, preserve prior calibration, send 3× Page `0x01` Failure.
* **EC-04 (Stage Timeouts):** Exceeding `600 s` total or `120 s` stopped in `WARMUP`, `120 s` in `ACCEL`, or `30 s` in `COAST_READY` → abort, preserve prior calibration, send 3× Page `0x01` Failure.
* **EC-05 (20-Bit RTC1 Wraparound):** Coastdown spanning `0xFFFFF → 0x00000` (`512 s` wrap) computes exact `dt_s` via `((t2 - t1) & 0xFFFFFu) / 2048.0f` and exact `accum_flywheel_ticks` delta via `(uint16_t)(n2 - n1)` with zero error.
* **EC-06 (Duplicate Start / Abort / External Resistance RX):** Duplicate start request while active is ignored (does not reset in-progress coast); RX `[F0 68 00 ...]` aborts cleanly during `WARMUP`/`ACCEL`/`COAST_READY`/`COASTING` (sending 3× Page `0x01` Failure and parking servo to `2000`) and is a no-op in `IDLE` or `RESPONDING`; FE-C Pages `0x30–0x33`, `0xF0/0x61`, and remote buttons (`up`/`down`/`long_up`/`long_down`/`menu`, legacy `crr_adjust()`) are ignored while active.
* **EC-07 (Invalid Sensor Temp & Flash Error):** `temp_c < -25.0f || temp_c > 102.0f || isnan(temp_c)` encodes `Byte 3 = 0xFF`; `user_profile_store() != NRF_SUCCESS` reverts in-memory `user_profile` field and sends 3× Page `0x01` Failure.
* **EC-08 (`gap_offset == -1` Sentinel):** Fitted `k_gap = 0.999f` (`lroundf == -1`) encodes `gap_offset = 0` (`1.000f`) so `magnet_k_gap()` never reads it as uninitialized.
* **EC-09 (Servo Still Moving & Header Linkage Cleanup):** Coast onset is blocked while `pwm_is_moving()` is true; fix tentative `bool calibration_in_progress;` and mismatched `calibration_end()` in `calibration.h`.

---

## Constraints

* **C-01 (Cortex-M0 Single-Precision Float):** No new double-precision soft-float (`__aeabi_d*`) calls; all literals suffixed `f`, use `fabsf`/`lroundf`, NaN-safe guards `!(x > 0.0f)`. *(Source: `phase-6-context.md §1.3`)*
* **C-02 (nRF51 RAM & Flash Budget):** Total RAM headroom is `896 B` (`v2.0.2`). New calibration static `.bss` must remain `<= 160 B` with shallow stack frames (no sample history arrays); Flash must fit comfortably within `0x23000` (`143,360 B`). *(Source: `phase-6-context.md §2`)*
* **C-03 (Version & Toolchain):** Bump firmware `Makefile` to `SW_REVISION_MAJ=2`, `SW_REVISION_MIN=1`, `SW_REVISION_BLD=0` (`v2.1.0`). Build and test strictly via `./irt/firmware/docker-build.sh package` and `./irt/firmware/docker-build.sh test` (plus `npm test` / `npm run build` in `irt_pwa`); never hand-edit `.Map`/`.hex`. *(Source: `phase-6-context.md §1.3, §2`)*
* **C-04 (Flash ABI & Backward Compatibility):** `user_profile_t` (`108 B`, `PROFILE_VERSION = 20u`) and `mag_calibration_factors_t` (`40 B`, `MAG_CAL_VERSION = 2u`) layouts remain binary-compatible with `v2.0.x`; `fec_req_queue` existing supported-page contracts remain intact (update `test_fec_req_queue.c` only if `0x01` is intentionally added to `fec_req_page_is_supported()`). *(Source: `phase-6-context.md §3.3, §3.5, §3.8`)*
