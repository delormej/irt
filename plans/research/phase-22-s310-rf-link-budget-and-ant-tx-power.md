# Phase 22 Research: S310 RF Link Budget, ANT+ TX Power & RSSI Telemetry

**Date:** 2026-12-30  
**Status:** Read-only research spike complete — **Recommendation: Keep ANT+ at `0 dBm` (`RADIO_TX_POWER_LVL_3`)**  
**Related:** [master_plan.md](../master_plan.md), [smoke_test_roller.py](../../.agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py), [hardware-reference.md](../../docs/hardware-reference.md)

---

## 1. Executive Summary & Recommendation

**Do not raise ANT+ channel TX power to `+4 dBm` (`RADIO_TX_POWER_LVL_4`).**

1. **Nordic S310 reference alignment:** Nordic's S310 v2.0.1 SoftDevice and vendored SDK 7.2 default all ANT+ channels to **`0 dBm` (`RADIO_TX_POWER_LVL_3`)**, exposing `+4 dBm` (`RADIO_TX_POWER_LVL_4`) only as an explicit opt-in via `sd_ant_channel_radio_tx_power_set()`.
2. **Measured link health is already strong:** After Phase 17 (`v2.5.0`) and S310 coexistence hardening (`v2.7.1`), `#5680` achieved **`0.83%` FE-C loss (BLE OFF) / `1.57%` (BLE ON)** with `0` `d075` beat drops (`Rayleigh Z=0.0`).
3. **Regulatory margin:** Unlike BLE (**FCC Part 15.247**, adaptive frequency hopping across 37 data channels), ANT+ operates on a **single fixed frequency (2457 MHz)**, typically certified under **FCC Part 15.249** (`50 mV/m` = `94 dBµV/m` average @ 3 m). Changing ANT+ to `+4 dBm` should not be done as a release default without pulling the `FCC ID: O6R2398` test-report exhibits.
4. **Better next investment:** Fix `smoke_test_roller.py` to wait for ANT+ tracking lock (done alongside this doc), and—if field dropouts ever justify revisiting TX power—collect **client-side dongle telemetry** (packet reception rate / drop counts and, on `0x20` dBm-capable hardware, true RSSI) first.

---

## 2. Current Firmware RF Configuration

| Path | File / Location | Setting | Notes |
| :--- | :--- | :--- | :--- |
| **BLE** | `firmware/emotion/ble_ant.c:66, 211` | **`+4 dBm` (global, permanent)** | `sd_ble_gap_tx_power_set(APP_BLE_TX_POWER_DBM)` is called once in `gap_params_init()` (since `v2.7.0`, commit `fd11c518`). Despite the *"during pairing"* comment, it is **not** lowered on `BLE_GAP_EVT_CONNECTED`. S310 v2.0.1 `sd_ble_gap_tx_power_set()` (`ble_gap.h:834`) sets a single global BLE TX power for both advertising and active connections. |
| **ANT+ Ch 0 (`ANT_BG_SCAN_CHANNEL`)** | `services/ant_bg_scanner.c:41-71` | `0 dBm` (S310 default) | RX-only background scan. |
| **ANT+ Ch 1 (`ANT_BP_RX_CHANNEL`)** | `services/ant_bike_power.c:530-575` | `0 dBm` (S310 default) | RX slave (sparse reverse ack/cal TX only). |
| **ANT+ Ch 2 (`ANT_CTRL_CHANNEL`)** | `services/ant_ctrl.c:300-317` | `0 dBm` (S310 default) | Bidirectional master (`0x10`, 4.00 Hz, optional via Phase 17). |
| **ANT+ Ch 3 (`ANT_SP_TX_CHANNEL`)** | `services/ant_bike_speed.c:132-147` | `0 dBm` (S310 default) | TX-only master (`0x50`, 4.04 Hz, optional via Phase 17). |
| **ANT+ Ch 4 (`ANT_FEC_TX_CHANNEL`)** | `services/ant_fec.c:1048-1069` | `0 dBm` (S310 default) | Bidirectional master (`0x10`, 4.00 Hz). |
| **Power Mode** | `firmware/emotion/main.c:1668-1683` | **LDO mode**, `CONSTLAT`, `POFCON 2.7 V` | `sd_power_dcdc_mode_set(...)` is commented out. |

---

## 3. Nordic S310 Reference Design Comparison

- `firmware/nrf51sdk_7.2/softdevice/s310/headers/ant_parameters.h:36-41`:
  - `RADIO_TX_POWER_LVL_0` (`0x00`): `-20 dBm`
  - `RADIO_TX_POWER_LVL_1` (`0x01`): `-12 dBm`
  - `RADIO_TX_POWER_LVL_2` (`0x02`): `-4 dBm`
  - **`RADIO_TX_POWER_LVL_3` (`0x03`): `0 dBm` — *Default tx power level***
  - `RADIO_TX_POWER_LVL_4` (`0x04`): `+4 dBm`
- The vendored `firmware/nrf51sdk_7.2/` tree does **not** include a standalone ANT+ FE-C example app. The only SDK call site of `sd_ant_channel_radio_tx_power_set()` is `libraries/ant_fs/antfs.c:2240`, which passes `#define ANTFS_TRANSMIT_POWER 3u` (`0 dBm`, `libraries/ant_fs/antfs.h:45`).
- Why ANT+ / S310 reference designs keep `0 dBm` by default:
  1. **Single-channel crowding ("sphere of influence"):** All ANT+ devices share **2457 MHz**. Raising TX power increases co-channel interference in multi-trainer / studio / bike-shop environments.
  2. **Peak current & coin-cell budgets:** Standard ANT+ sensors prioritize lower LDO peak TX draw (`~10.5 mA` vs. `~16.0 mA`).
  3. **FCC Part 15.249 margin:** Fixed-frequency 2457 MHz emissions are bounded by radiated field strength at 3 m (`50 mV/m` / `94 dBµV/m` average).

Asymmetric **BLE `+4 dBm` / ANT+ `0 dBm`** is therefore standard and defensible on dual-mode S310 devices.

---

## 4. Impact Assessment: Raising ANT+ `0 dBm` → `+4 dBm`

| Dimension | Finding (`0 dBm` → `+4 dBm`) | Assessment |
| :--- | :--- | :--- |
| **RF Link Budget (TX only)** | `+4 dB` (≈ `1.58×` theoretical free-space range, `10^(4/20)`). | Helps roller→host downlink marginally against enclosure/backing-plate attenuation. Does **not** improve RX sensitivity, host→roller acknowledged writes, or Ch 1 power meter RX. |
| **Peak Current (LDO mode)** | nRF51422 datasheet: **`~10.5 mA` → `~16.0 mA`** (`+5.5 mA`, `+52%` during active TX burst). *(DC/DC mode would be `~8.1` → `~10.5 mA`, currently disabled.)* | S310 TDM-schedules a single radio, so ANT `+4 dBm` does **not** stack on top of BLE `+4 dBm` — it only matches BLE's existing peak radio draw. Residual `POFCON 2.7 V` sag risk is limited to bursts coinciding with a Power HD 1201MG servo move. |
| **Average Battery Draw** | Assuming ~0.5–1.0 ms PA on-time per TX packet: `~+11 µA` (FE-C 4 Hz alone) up to `< ~66 µA` (all 3 TX channels active). | **Negligible** relative to roller electronics and servo draw. |
| **Internal S310 Coexistence** | Single radio is time-division multiplexed (`sd_ant_coex_config_set()`, prime `APP_ADV_INTERVAL = 113`). | **No self-desense.** Post-Phase 17 + `v2.7.1`, `#5680` already sees `0.83%` loss (BLE OFF) / `1.57%` (BLE ON) and `0` `d075` drops. |
| **External 2.4 GHz Interference** | Stronger fixed-frequency carrier on 2457 MHz (overlaps Wi-Fi Ch 11 / BLE). | Better SNR at the host dongle at the cost of a wider interference radius for nearby ANT+ devices. |
| **FCC / Regulatory (`O6R2398`)** | Dynastream `N548M8CB` (`FCC ID: O6R2398`, Garmin Canada N5) hardware is rated up to `+4 dBm` per channel. | **Open check if ever revisited:** Fixed-frequency 2457 MHz typically certifies under **FCC Part 15.249** (`50 mV/m` = `94 dBµV/m` average @ 3 m ≈ `-1.25 dBm` EIRP continuous before duty-cycle averaging). Actual `O6R2398` test-report exhibit PDFs (antenna gain, duty-cycle factor, peak/avg field strength) are not in the repo and were not retrievable via web search. |
| **Flash / RAM** | One `sd_ant_channel_radio_tx_power_set()` call per channel (`~16–32 B` flash, `0 B` RAM). | Trivial; zero `__aeabi_d*` or ABI impact. |

---

## 5. PWA ANT+ RSSI Accuracy Finding (`ANTUSB-m` / `0x10` AGC)

Users observe that the PWA scanner sometimes shows farther-away ANT+ devices as stronger/closer than nearby devices. Inspecting `pwa/src/ant/webusbAnt.ts:57-65`, `pwa/src/hooks/useAntDevice.ts:1054-1067`, and `pwa/src/App.tsx:172-196, 919-921` reveals the root cause:

1. **Hardware limitation of `ANTUSB-m` (`0x0fcf:0x1009`):** It uses an **nRF24AP2** transceiver that lacks true hardware dBm RSSI. With `LIB_CONFIG(0xC0)` enabled (`webusbAnt.ts:291`), it emits **measurement type `0x10` (4-byte AGC block: `[0x10, threshold_offset, agc_lo, agc_hi]`)** instead of **measurement type `0x20` (3-byte signed dBm RSSI)**.
2. **AGC register is noisy/flat across distance:** On nRF24AP2, the raw AGC register value tends to hover in a narrow band (the PWA maps `105.0–108.0` across all 4 bars — just `1.5` counts per bar) and does not track physical distance monotonically.
3. **Byte 1 (`payload[15]`) is ignored:** `parseExtendedRxDevice()` reads `payload[16] | (payload[17] << 8)` and discards `payload[15]` (the AGC threshold offset byte).
4. **Different sensors transmit at different TX powers:** A distant `+4 dBm` power meter or trainer can genuinely arrive stronger than a closer `0 dBm` sensor, compounded by multipath reflections, antenna orientation, and the roller's aluminum backing plate.

### Options to Improve PWA Signal Display (Future Work)
- **Use Packet Reception Rate (PRR) as primary link-quality metric** (best option on `ANTUSB-m`): count received broadcast packets over a rolling 2–4 s window vs. expected period (`4 Hz` for FE-C/BP/Speed/CTRL). Works accurately on **every** ANT+ stick.
- **Stop presenting `0x10` AGC as distance/signal bars (or downgrade it to a coarse "AGC" debug readout):** reserve dBm signal bars & strict RSSI sorting for **`measurementType === 0x20`** sticks (nRF51/nRF52-based ANTUSB dongles), or combine PRR + AGC conservatively.
- **Fix BLE scan note:** Web Bluetooth `watchAdvertisements()` (where supported) provides true signed `dBm` RSSI; ANT+ `0x10` sticks simply cannot match that.
- **Optional client-side dongle telemetry:** Log rolling PRR, gap histogram, and (when `0x20`) signed dBm per device in `irt_cli` / PWA diagnostics before ever considering a firmware TX power experiment.

---

## 6. `smoke_test_roller.py` Tracking Lock Fix

Previously, [smoke_test_roller.py](../../.agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py) opened `IrtFecClient` and slept a blind `0.8 s` (`flash_firmware`), `1.5 s` (baseline check), or `1.2 s` (post-DFU check) before calling `send_acknowledged()` (which only retries 5 × 0.1 s in `cli/src/irt_cli/ant_transport.py`), and post-DFU did not clear stale pre-DFU `PAGE_IRT_DIAGNOSTICS` before reading `0xF4`.

Fixed to wait on a `threading.Event` triggered by the first incoming ANT+ broadcast page (bounded `6.0 s` timeout), clear `PAGE_IRT_DIAGNOSTICS` before requesting post-DFU `0xF4`, and wait for fresh `0xF4` arrival.

---

## 7. What Was Not Verified (Out of Scope / Not on Disk)

- No `N548M8CB` PCB schematics, antenna keepout layouts, or FCC `O6R2398` test-report PDF exhibits exist in this repository.
- No controlled RF chamber / attenuator RSSI sweep between the roller chassis and host dongle was performed.
