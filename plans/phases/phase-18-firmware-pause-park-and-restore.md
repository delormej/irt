# Phase 18 — Firmware Pause/Resume Immediate Servo Park (`2000`) & Full Mode Restore

**Status:** 📝 Planned *(post-Phase 13C / `v2.6.x`)*  
**Target Firmware:** `firmware/emotion/` (nRF51, S310 v2.0.1)  
**Companion Work:** PWA-side park-and-restore already shipped for **all** existing firmware versions (ANT+ FE-C & BLE FTMS) in `pwa/src/hooks/useTrainerDevice.ts` (`resolvePauseSnapshot` / `restorePausedSnapshot` via `setBasicResistance(0)`).

---

## 1. Problem Statement

Auditing the live `v2.6.0` pause/resume paths revealed four gaps in firmware:

1. **BLE FTMS Pause (`0x2AD9` Op `0x08`, param `0x02` Pause) does not park the servo to `2000` (`MAGNET_POSITION_OFF`) immediately:**
   - `on_ftms_command()` (`firmware/emotion/main.c:1196-1204`) sets `m_forced_pause = true`, `m_ble_forced_pause = true`, and `fe_state = FE_FINISHED_PAUSED`, but neither stops `m_adjust_timer_id` nor calls `resistance_position_set(MAGNET_POSITION_OFF, 0)`.
   - The servo remains engaged until the next `resistance_adjust()` tick fires — **only if `speed_mps < 1.0f`** — and even then only moves to **`MAGNET_POSITION_MIN_RESISTANCE` (`1600`)**, not **`2000`** (`firmware/emotion/libraries/resistance.c:586-594`).
   - If the rider keeps pedaling (`speed_mps >= 1.0f`) while paused in ERG/SIM, magnetic resistance never drops.
2. **Standard & Basic (`RESISTANCE_SET_PERCENT`) modes never pause or resume:**
   - `m_adjust_timer_id` is stopped in Standard/Percent modes (`resistance.c:102-107`), so FTMS Pause leaves the magnet engaged.
   - `resistance_resume()` (`resistance.c:777-784`) only handles `RESISTANCE_SET_ERG` and `RESISTANCE_SET_SIM`.
   - `m_resistance_state` does not retain the exact pre-pause `percent` / servo position for Standard or Percent modes (`resistance.c:360-394`).
3. **Physical button toggle (`toggle_resistance_mode()`, `main.c:418-455`) destroys the prior mode/target:**
   - On pause, it calls `on_resistance_off()` → `resistance_level_set(0)`, overwriting `m_resistance_state` with Standard level 0.
   - On unpause, it unconditionally calls `resistance_erg_set(0)` even if the rider was previously in Simulation or Basic mode.
4. **Comment vs. behavior mismatch on `m_forced_pause`:**
   - `main.c:449` states *"no other resistance commands will be accepted until unpaused"*, but neither `on_set_resistance()` (`main.c:998-1127`) nor `on_ftms_command()` (`main.c:1130-1231`) checks or clears `m_forced_pause`.

*(Note: ANT+ FE-C has no pause/resume opcode in `ant_fec_rx_handle()` at `ant_fec.c:1212-1289`; `SETTING_ANT_TR_PAUSE_ENABLED` in `user_profile.h:26` and `RESISTANCE_START_STOP_TR` in `resistance.h:61` are unused legacy constants.)*

---

## 2. Design Goals

- **Immediate, unconditional park to `2000` (`MAGNET_POSITION_OFF`)** whenever Pause is triggered (BLE FTMS `0x08:0x02` or physical button), regardless of wheel speed.
- **Exact restore of all 4 modes on Resume** (BLE FTMS `0x07`, physical button unpause, or BLE disconnect auto-unpause):
  - `RESISTANCE_SET_ERG` → restart adjust timer & run `resistance_adjust(false)` with saved target watts.
  - `RESISTANCE_SET_SIM` → restart adjust timer & run `resistance_adjust(false)` with saved track/wind params.
  - `RESISTANCE_SET_PERCENT` → restore saved pre-pause servo position (exact match to prior percent).
  - `RESISTANCE_SET_STANDARD` → restore saved pre-pause level / servo position.
- **Zero ABI / flash layout changes** (RAM-only state inside `resistance.c`; 108 B `user_profile_t` untouched).
- **Clear, predictable interaction with new resistance commands while paused:** Decide explicitly to **auto-unpause** on any new resistance command (`ERG` / `SIM` / `Basic` / `Standard` / `move_servo`) and update the comment at `main.c:449` to match (prevents silent deadlocks if a training app sends a new target power without first sending `0x07`).
- **Tiny footprint:** Target `< +180 B` flash, `<= 8 B` RAM, zero `__aeabi_d*` symbols.

---

## 3. Implementation Plan

### 3.1 `firmware/emotion/libraries/resistance.h` / `resistance.c`
1. Add RAM-only pause snapshot fields to `m_resistance_state` (or static struct `m_pause_snapshot` in `resistance.c`):
   ```c
   static struct {
       bool     active;
       uint16_t saved_servo_pos;
   } m_pause_state;
   ```
   *(Since `m_resistance_state.mode` and its ERG watts / SIM params remain untouched during pause, saving `saved_servo_pos` (`uint16_t`, 2 B) is enough to restore both `STANDARD` and `PERCENT` without adding `percent` or duplicating the entire `resistance_state_t` struct!)*
2. Add `void resistance_pause(void)`:
   - If `!m_pause_state.active`, record `m_pause_state.saved_servo_pos = actual_servo_pos_get()` (or last commanded target servo position) and set `m_pause_state.active = true`.
   - Stop `m_adjust_timer_id` immediately (if running).
   - Call `resistance_position_set(MAGNET_POSITION_OFF, 0)` (unconditionally parks to `2000`).
3. Update `void resistance_resume(void)`:
   - Clear `m_pause_state.active = false`.
   - If `mode == RESISTANCE_SET_ERG || mode == RESISTANCE_SET_SIM`: call `resistance_adjust(false)` (and restart adjust timer).
   - Else if `mode == RESISTANCE_SET_PERCENT || mode == RESISTANCE_SET_STANDARD`: call `resistance_position_set(m_pause_state.saved_servo_pos, 0)`.
4. Any explicit mode setter (`resistance_erg_set`, `resistance_sim_set`, `resistance_pct_set`, `resistance_level_set`, `resistance_position_set` when called externally) clears `m_pause_state.active = false` so manual commands cleanly supersede pause.
5. Keep `resistance_adjust()`'s `FE_FINISHED_PAUSED` guard consistent: while paused, do not pull the servo back in regardless of speed.

### 3.2 `firmware/emotion/main.c`
1. **BLE FTMS Pause (`0x08`, `0x02`, `main.c:1196-1204`):**
   - Call `resistance_pause()` immediately after setting `m_forced_pause = true; m_ble_forced_pause = true; fe_state = FE_FINISHED_PAUSED;`.
2. **BLE FTMS Stop (`0x08`, `0x01`, `main.c:1200-1203`):**
   - Keep `resistance_level_set(0)` (clears `m_pause_state.active` and intentionally wipes mode/target per FTMS spec).
3. **Physical button `toggle_resistance_mode()` (`main.c:418-455`):**
   - On pause: call `resistance_pause()` instead of `on_resistance_off()` so the previous mode/target is preserved.
   - On unpause: call `resistance_resume()` instead of `resistance_erg_set(0)` so SIM / Basic / Standard riders return to the exact mode they paused from.
4. **Incoming resistance commands while `m_forced_pause` is set (`on_set_resistance()`, `on_ftms_command()`):**
   - Clear `m_forced_pause = false; m_ble_forced_pause = false;` and set `fe_state = FE_READY` (if `FE_FINISHED_PAUSED`) so both firmware and BLE FTMS `0x2ADA` stay consistent.
   - Update comment at `main.c:449` to document auto-unpause policy.

### 3.3 PWA Alignment (`pwa/src/hooks/useTrainerDevice.ts`)
- Once `v2.6.x` / Phase 18 firmware ships, version-gate BLE FTMS pause:
  - On firmware **with Phase 18** (`>= <ver>`): send native FTMS `0x08:0x02` Pause / `0x07` Resume (zero mode clobber, full `0x2ADA` sync for third-party apps).
  - On **ANT+ FE-C** and **legacy BLE firmware**: keep the existing PWA-side park-and-restore (`setBasicResistance(0)` + snapshot restore).

---

## 4. Verification Plan

1. **Host-side CuTest (`firmware/emotion_test/`):**
   - Pause in `ERG` while `speed = 9.0 m/s` → servo moves immediately to `2000`, timer stopped; Resume restores exact target watts and restarts adjust timer.
   - Pause in `SIM` → servo moves to `2000`; Resume restores exact grade/wind/Crr.
   - Pause in `PERCENT` (Basic) → servo moves to `2000`; Resume restores exact pre-pause servo position.
   - Pause in `STANDARD` → servo moves to `2000`; Resume restores exact level/servo position.
   - Receiving a new `ERG`/`SIM`/`Basic` command while paused clears pause and engages the new target.
   - Double-Pause is idempotent (does not overwrite `saved_servo_pos` with `2000`!).
   - BLE disconnect while `m_ble_forced_pause == true` calls `resistance_resume()` cleanly.
2. **Build gates:**
   - `./docker-build.sh test`, clean release & debug builds, zero `__aeabi_d*` symbols, `.bin` well under `121,856 B`, RAM headroom unchanged or `<= 8 B` delta.
3. **Hardware smoke test (extended):**
   - Spin at `15 mph` in ERG `200 W` → send FTMS `0x08:0x02` → confirm servo reads `2000` within `< 1 s` while pedaling → send `0x07` → confirm servo returns to `200 W`.
   - Repeat in `SIM` `+3%`, `Basic 40%`, and physical button toggle.
   - Verify third-party FTMS status (`0x2ADA` `0x02` / `0x04`).
