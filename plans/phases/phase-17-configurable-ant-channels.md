# Phase 17 (Future): Configurable ANT+ Auxiliary Channels (Bike Speed & Remote Control)

**Status:** ✅ Complete (`v2.5.0`, Audited `PASS`, verified live on `#5680` / `CE:77:86:CE:D0:FD`)  
**Target Components:** nRF51 Firmware (`firmware/emotion/`), CLI (`cli/src/irt_cli/`), PWA (`pwa/src/`)  
**Depends On:** BLE/ANT+ S310 coexistence fix (`sd_ant_coex_config_set()` + harmonic-free `105–120 ms, LAT=2` BLE parameters + `ANT_SP` `CHANNEL_TYPE_MASTER_TX_ONLY`)

---

## 1. Motivation & Empirical Evidence

Forensic analysis of all 8 ride logs (`v1.15.6`–`v2.4.0`, including `2026-12-22_08-26-07.jsonl` and `2026-12-18_09-57-51.jsonl`) quantified the radio and battery overhead of auxiliary ANT+ channels that remain unconditionally open at boot (`ble_ant.c:1071-1077`):

1. **ANT+ Bike Speed (`ANT_SP_TX_CHANNEL`, Ch 3, period `8118` ticks = `247.742 ms` / `4.036 Hz`):**
   - Beats directly across `ANT_FEC_TX_CHANNEL` (`8192` ticks = `250.000 ms`) every **`27.43 s`**.
   - Even with BLE completely off and no ANT+ power meter paired (`2026-12-18_09-57-51.jsonl`, `powerMeterId = 65535`), `ANT_SP` accounts for **~65–80% of non-PM double-slot drops** (`~2.8–3.0 d075/min`, `3.80%` FE-C loss, Rayleigh `R = 0.64–0.71` at `27.43 s`).
   - Occupies S210's single next-timeslot queue every `27.43 s` (~18% of ride time inside the `[-55, -5] ms` pre-slot window), consumes ~25% of ANT+ TX wakeups, and duplicates speed already broadcast on FE-C Page `0x10` (cluttering head-unit sensor lists).
   - Still useful on demand for legacy watches/computers that only support standalone ANT+ Speed or when riding BLE-FTMS-only with an ANT+ Speed watch.

2. **ANT+ Remote Control (`ANT_CTRL_CHANNEL`, Ch 2, period `8192` ticks = `250.000 ms` / `4.000 Hz`, bidirectional `0x10`):**
   - Always open at boot, broadcasting a bidirectional TX + reverse-RX availability beacon 4×/sec even when no handlebar remote is used (~25% of ANT+ radio wakeups and battery draw).
   - Shares the `8192`-tick period with `ANT_FEC` (no drift beat), but occupies S210's single-slot queue at a fixed phase offset relative to `ANT_FEC`.

3. **Why ANT+ FE-C (`ANT_FEC_TX_CHANNEL`) Must Stay Always On:**
   - BLE advertising times out after `180 s` (`APP_ADV_TIMEOUT_IN_SECONDS`) and accepts only one central connection.
   - `ANT_FEC` is the primary recovery/config/DFU/head-unit channel and uses only ~1% radio duty cycle (~2.5 ms every 250 ms) with zero ANT-vs-ANT collisions once auxiliary channels are off. Disabling `ANT_FEC` carries lockout risk with negligible efficiency gain.

---

## 2. Proposed Design (Zero Flash ABI Break)

### 2.1 Persistent Storage (`user_profile_t`, 108-byte ABI preserved)
- Reuse active-high bits in `user_profile_t.settings` (`uint16_t`, default `0xFFFF` on all existing flashed rollers — zero `PROFILE_VERSION` migration needed):
  - **Bit 2 (`0x0004`, historically `SETTING_ANT_CTRL_ENABLED`):** `1` = ANT+ Remote Control enabled (default on upgrade), `0` = disabled.
  - **Bit 6 (`0x0040`, historically `SETTING_ANT_BIKE_SPEED_ENABLED`):** `1` = ANT+ Bike Speed enabled (default on upgrade), `0` = disabled.
- All other bits remain reserved/ignored on write so legacy Page `0xF2` Byte 7 remains non-destructive (`ant_fec.c:812`).

### 2.2 Wire Protocol (ANT+ FE-C & BLE IRT Admin Service Parity)
- **Write:** Add a dedicated `0xF0:0x67` (`SET_PARAMETER_COMMAND`) subpage (matching `IRT_MSG_SUBPAGE_MAGNET_TYPE = 33u`):
  - `IRT_MSG_SUBPAGE_ANT_CHANNELS = 34u` (`0x22`)
  - Payload: `[0xF0, 0x67, 0x22, channel_mask, 0xFF, 0xFF, 0xFF, 0xFF]` where:
    - `bit 0` (`0x01`): ANT+ Bike Speed (`ANT_SP_TX_CHANNEL`) enable
    - `bit 1` (`0x02`): ANT+ Remote Control (`ANT_CTRL_CHANNEL`) enable
    - Reject writes during active calibration (`calibration_is_active()`).
- **Readback:** Expose current channel flags on an existing telemetry/settings page without breaking existing decoders (e.g., Page `0xF2` Byte 7 already transmits `(uint8_t)mp_user_profile->settings` — bits 2 and 6 are already on the wire in `0xF2` today!). Verify backwards compatibility with `pwa/src/ant/settingsBackup.ts` and `irt_cli`.

### 2.3 Runtime Channel Lifecycle (`ble_ant.c`, `ant_bike_speed.c`, `ant_ctrl.c`, `main.c`)
- **At boot (`ble_ant_start()`):** Only call `ant_sp_tx_start()` when Speed is enabled, and only call `ant_ctrl_tx_start()` when Remote Control is enabled.
- **At runtime (when toggled via `0xF0:0x67:0x22`):**
  - Enabling: `sd_ant_channel_open(ch)` (channel already assigned/configured in `services_init()`).
  - Disabling: `sd_ant_channel_close(ch)` (guarded against `NRF_ANT_ERROR_CHANNEL_IN_WRONG_STATE`, never `APP_ERROR_CHECK()`).
  - In `ant_4hz_timeout_handler()` (`main.c:559-564`): skip `ant_sp_tx_send()` and `ant_ctrl_available()` when their respective channels are closed (and guard `ant_ctrl_device_avail_tx()` against transient ANT TX errors instead of `APP_ERROR_CHECK()`).
- **Persist:** Update `mp_user_profile->settings` and call `user_profile_store()` only when the masked bits actually changed.

### 2.4 CLI & PWA Surfaces
- **CLI (`irt_cli`):** `irt channels [--speed on|off] [--remote on|off]` (reads `0xF2` bit 6 / bit 2, writes `0xF0:0x67:0x22` over ANT+ or BLE Admin).
- **PWA (`pwa/src/`):** Two toggles in Settings / Bench (`ANT+ Bike Speed Broadcast`, `ANT+ Handlebar Remote`) synced from `fecSettings.settingsFlags` (Page `0xF2` Byte 7), gated by FW version support, plus backup/restore support.

---

## 3. Verification & Acceptance Criteria
1. **Unit tests:** CuTest verifying `0xF0:0x67:0x22` decoding, `user_profile_t` 108-byte ABI + persistence, calibration-active rejection, and BLE IRT Admin allowlist routing (`ble_irt_admin_codec.c`); Vitest + pytest for PWA/CLI codecs.
2. **Hardware bench verification (`test_ant_ble_coex.py`):**
   - With `ANT_SP = off, ANT_CTRL = off` (no PM): confirm `27.43 s` `d075` beat disappears completely and baseline FE-C `hw_loss_pct` drops from `~3.8%` to **`< 1.0%`**.
   - With `ANT_SP = on`: confirm Garmin / ANT+ Speed channel locks and reports wheel revs cleanly.
   - Verify toggle persists across power cycle / reboot (`0xF4` clean, `last_err == 0x0000`).
