# Jan 01 Ride Analysis (`E-Motion 62350`, `v2.10.2`) — `src\rem.c:1014` Crash & `v2.10.3` Fix Plan

**Date:** 2027-01-02 (analyzing 2027-01-01 ride)  
**Status:** Planned — **not yet implemented**  
**Sources:**
- Local ANT+ log: `data/irt-ant-log-2027-01-01_14-15-36.jsonl` (`6,587,952 B`, `21,675` packets, `19:15:36.187Z–20:03:26.435Z`, `E-Motion 62350`, PM `54324`, FW `2.10.2`)
- GCS paired logs: `gs://irt-emotion-cloud-rides/rides/2027/01/01/` (`3cfe716d`, `c3281974`, `446197ad`)
- SoftDevice image: `firmware/nrf51sdk_7.2/s310_nrf51422_2.0.1_softdevice.hex`
- Prior incident: [Dec 31 Ride Analysis (`#14927`, `v2.10.1`)](dec31-pixel10-cloud-ride-analysis-and-remediation-plan.md)

---

## Target Version Verification (`v2.10.3`, Not `v2.10.4`)

Verified on `2027-01-02` that **`v2.10.3` has not been implemented yet**:
- Local `HEAD`, `master`, and `origin/master` are all at `a8a072ea`; no extra worktrees or stashes exist.
- Latest tag locally and on `origin` is `2.10.2` (`9d21b0da`); `firmware/emotion/Makefile` is set to `SW_REVISION = 2.10.2`.
- In `firmware/emotion/libraries/accelerometer.c`, `m_sleep_transient_wake_seq` (`HPF_BYP = 0`) is only wired into the bare-metal WDT sleep restore path (added in `v2.10.1`, line `730`). Normal `enable_interrupt()` (line `241`) and `m_wake_restore_seq` (line `406`) still use DC-coupled `FF_MT_CFG`.

Accordingly, the planned HPF `TRANSIENT` wake-on-motion fix and all items below target **`v2.10.3`**.

---

## Part 1: Complete Findings

### 1.1 Ride Inventory (2027-01-01)

| Source / Ride ID (UTC) | Client / Transport | Status | Key Counts | Notes |
| --- | --- | --- | --- | --- |
| `irt-ant-log-2027-01-01_14-15-36.jsonl` (`19:15:36–20:03:26`) | Linux / ANT+ | complete | `21,675` pkts | `v2.10.2` on `#62350`, PM `54324`; `device_reboot` detected at `1068.3 s` (`bootCount: 1→2`, `0x84`, `0xBEEF`, line `1014`). |
| `ride_20270101T191306Z_3b3b3918` | Linux | empty | no `raw.jsonl` | Empty pre-ride session. |
| `ride_20270101T191526Z_446197ad` (`19:15:26–20:04:23`) | Linux / ANT+ | `finalized` | `21,544` lines (`6.44 MB`) | Cloud mirror of the Linux ANT+ session. |
| `ride_20270101T191838Z_4025399b` | Android / BLE | empty | no `raw.jsonl` | Same-second duplicate pair with `5754d612`. |
| `ride_20270101T191838Z_5754d612` | Android / BLE | empty | no `raw.jsonl` | Same-second duplicate pair with `4025399b`. |
| `ride_20270101T191855Z_3cfe716d` (`19:18:55–19:33:23`) | Android / BLE | `finalized` | `15,095` lines (`0xF8: 7,299`, `0xF9: 3,123`) | Ran directly into the crash at `~19:32:53Z`. |
| `ride_20270101T193345Z_c3281974` (`19:33:45–20:03:41`) | Android / BLE | `finalized` | `8.68 MB` (`0xF8: 35,064`, `0xF9: 6,784`) | Reconnected `~53 s` post-crash; ran `28.3 min` with `0xF8` + `0xF9` on and no further crash. |

### 1.2 Repeat SoftDevice Crash: `src\rem.c:1014` (`0xBEEF`)

- **Identical signature across two rollers and two firmware versions:**
  - **Dec 31 (`#14927`, `v2.10.1`, `20dfb010`):** `0xF4` = `F4 02 84 EF BE F6 03 1A` (`bootCount=2`, `SREQ | APP_ERROR`, `0xBEEF`, line `1014`).
  - **Jan 01 (`#62350`, `v2.10.2`, `3cfe716d` / `c3281974`):**
    - ANT+ `0xF4`: `F4 02 84 EF BE F6 03 20` (`uptimeS=32` at `1068.27 s`).
    - BLE `0xF4`: `00 08 F4 02 84 EF BE F6 03 35` at `19:33:47.839Z` (`uptimeS=53` → est. reboot `19:32:54.839Z`) and `00 E4 F4 02 84 EF BE F6 03 7C` at `19:34:59.037Z` (`uptimeS=124`).
- **Pre-`v2.10` log comparison:** Across all local `data/*.jsonl` logs from `v1.15.6` through `v2.9.2` (including `CRASH-irt-ant-log-2026-12-30_09-16-45.jsonl`), there were **zero** `APP_ERROR` / `0xBEEF` resets; earlier `device_reboot` markers were all `resetReasons: ['OFF']`, `lastErrorCode: 0`.
- **Exact S310 v2.0.1 assertion pinpointed (`s310_nrf51422_2.0.1_softdevice.hex`):**
  - `0xBEEF` is truncated `DEAD_BEEF` (`0xDEADBEEF`) from `assert_nrf_callback()` (`firmware/emotion/ble_ant.c:172-173`) ← `softdevice_assertion_handler(pc, line_num, file_name)` (`firmware/nrf51sdk_7.2/softdevice/common/softdevice_handler/softdevice_handler.c:60-63`).
  - The **only** 32-bit literal `1014` (`0x03F6`) in the entire S310 v2.0.1 binary sits at `0x03918`, alongside `"src\rem.c"` (`0x038F4`), `511,999,999` (`0x0390C`), `1013` (`0x03910`), `128,000,000` (`0x03914`), and `512,000,000` (`0x0391C`).
  - Both reference sites (`0x03806–0x0382C` and `0x038A6–0x038CA`) live in the SoftDevice **Radio Event Manager (`src\rem.c`)** modular microsecond time helper: line `1013` asserts `base_us <= 511,999,999` (`512 s`) and **line `1014` asserts `delta_us <= 128,000,000` (`128 s`)**.
  - Normal BLE/ANT+ intervals never exceed `128 s`, so `rem.c:1014` points to a timing/underflow/scheduling violation (e.g., an event deadline slipping past `now` and wrapping mod `512 s` above `128 s`, excessive CPU/IRQ blocking, or internal S310 scheduling corruption).
- **`0xF9` confirmed active during both crashes (`v2.10.2` sub-tick staggering did not prevent it):**
  - In `3cfe716d`, `TX F0 67 25 02` turned `0xF8` off and left `0xF9` on at `19:28:36.465Z` (after `0xF8` ran `19:21:37–19:27:46` with `167` seq gaps / `166` overrun packets).
  - From `19:28:37Z` to the crash, `0xF9` had **zero** seq gaps. Last roller notifications: `19:32:52.785Z` (`0xF9`, `seq=0xFF`, `ovr=0`) and `19:32:53.013Z` (`0xF6`/`0xF7`); only the BLE PM (`0x2A63`) continued (`19:32:53.601–19:32:56.571Z`).
  - Both `20dfb010` (`v2.10.1`) and `3cfe716d` (`v2.10.2`) crashed with **`0xF9` ON, `0xF8` OFF**, active pedaling, `0xF6`/`0xF7`, `0x2AD2`, `0xF1`, `0x2A63`, and ANT+ FE-C active simultaneously.

### 1.3 Diagnostic Blind Spots (`0xFA` & `pc`)

- **`0xFA` was never captured:** `c3281974` only sent Page `0x46` requests for `0x52, 0xF2, 0x37, 0xF3, 0xF4, 0xF5`. `pwa/src/` contains **zero** code requesting `0xFA`, even when `0xF4` reports `hasErrorReset: true`.
- **ANT+-only gap:** `0xFA` is BLE Admin only (`ble_ant.h:38`, `ble_ant.c:408`) and is not accepted in `fec_req_page_is_supported()` (`firmware/emotion/libraries/fec_req_queue.c:36-41`).
- **Missing `pc`:** `softdevice_assertion_handler(pc, line_num, file_name)` discards `pc`, preventing us from distinguishing the two `rem.c:1014` call sites (`0x03828` vs. `0x038CA`). `.NoInit` `RAM2` currently uses only `24 / 128 B` (`0x20003F80..0x20003F97`).

### 1.4 Two Confirmed Non-Crash Firmware Bugs

1. **`distanceRaw` jumps `+72 m` every `3.77 km` (pre-existing):**
   - `speed_distance_get()` (`firmware/emotion/libraries/speed.c:471-474`, called at `main.c:368`) divides the wrapping `uint16_t` `accum_flywheel_ticks` by `FLYWHEEL_TICK_PER_METER` (`17.3913`) and casts to `uint8_t`.
   - Every `65536`-tick wrap (`3,768.32 m ≡ 184.32 mod 256`), `distanceRaw` drops from `~184` to `0`, interpreted mod `256` by ANT+ FE-C receivers as a `+72 m` forward jump.
   - Verified on all **6** `flywheelRevs` wraps in the Jan 01 ride (`24,790 m` raw vs. `24,346 m` integrated `speed * dt`, `+444 m` excess) and **15** jumps `> 40 m` in the Dec 30 `v2.9.2` ride.
2. **Post-reboot `temperature = 0 °C` for `~128 s`:**
   - `temperature.c:30-102` initializes `m_last_temp = 0.0f`, and `main.c:2120-2121` calls `temperature_read()` once after `nrf_delay_ms(60)` with no return-status check or retry.
   - Because an `SREQ` reset leaves the NCT75 powered (its `STORED_TEMP` would already hold `16 °C`), reporting `0 °C` from `1038.78 s` to `1166.27 s` (`127.5 s`, matching `SENSOR_READ_INTERVAL = 128,768 ms` at `main.c:74`) — confirmed on both ANT+ and BLE `0xF1` (`19:33:48.111Z → 19:35:03.098Z`) — indicates that single boot TWI read failed and held `0.0f` for two minutes (affecting thermal compensation and telemetry).

### 1.5 Secondary Observations (`0xF8` Contention & Duplicate Cloud Rides)

- **`0xF8` + `0xF9` TX contention:** In `c3281974`, `0xF8` suffered `824` seq gaps / `824` overrun packets over `28.3 min` (`~0.5 / s`), and `0xF9` dropped `18` packets whenever `0xF8` was active (vs. `0` drops in `3cfe716d` once `0xF8` was turned off at `19:28:37Z`).
- **Duplicate Android cloud ride:** `ride_20270101T191838Z_4025399b` and `ride_20270101T191838Z_5754d612` were created in the exact same second on `2027-01-01` (even after the Dec 31 Phase A race fix), worth auditing separately in `pwa/src/cloud/`.

---

## Part 2: `v2.10.3` Remediation Plan *(Not Yet Implemented)*

### Firmware (`firmware/emotion/`)

1. **Tilt-immune HPF `TRANSIENT` wake-on-motion *(carried over from Dec 31 plan)*:**
   - Switch normal `enable_interrupt()` and `m_wake_restore_seq` (`firmware/emotion/libraries/accelerometer.c:241, 402-415`) from DC-coupled `FF_MT_CFG` to the HPF-filtered `TRANSIENT` wake config (`HPF_BYP = 0`, `0.252 g` relative to gravity) already used in bare-metal WDT restore.
2. **Isolate & eliminate `src\rem.c:1014` (`0xBEEF`):**
   - Audit `0xF9` (`accelerometer_stream_poll_min()` blocking `twi_master_transfer()` loops + repeated `sd_ppi_channel_assign()` / `enable_set()` / `enable_clr()` inside `ant_4hz_timeout_handler()`) and `battery_read_start()` (`nrf_delay_ms(5)` at `battery.c:101`) for S310 Radio Event Manager timing/contention under concurrent BLE + ANT+ FE-C.
   - Move/decouple blocking `0xF9` TWI1 polling out of `ant_4hz_timeout_handler()` (or reduce `sd_ppi` reconfiguration churn) and verify with an extended concurrent soak (`0xF9` on vs. off, `0xF6`/`0xF7` on vs. off, active BLE + ANT+ FE-C) checking zero `0xBEEF` resets on `0xF4`.
3. **Upgrade crash diagnostics (`0xFA` + `pc` in `.NoInit` `RAM2`):**
   - Capture `pc` from `softdevice_assertion_handler()` into `.NoInit` `RAM2` (`24 / 128 B` currently used; `0 B` app RAM cost) and surface it in extended diagnostics so any future `rem.c:1014` distinguishes `0x03828` vs. `0x038CA`.
   - Expose `0xFA` on ANT+ Page `0x46` requests (`fec_req_queue.c`, `ant_fec.c`) as well as BLE Admin.
4. **Fix `speed_distance_get()` `+72 m` rollover (`speed.c:471-474`):**
   - Accumulate distance monotonically from `d_ticks` modulo `65536` (keeping fractional remainder or `uint32_t` ticks / float meters mod `256`) so `distanceRaw` never jumps when `accum_flywheel_ticks` wraps.
5. **Retry boot `temperature_read()` (`temperature.c`, `main.c:2120-2121`):**
   - Return a validity `bool` from `temperature_read()` and retry on the `4 Hz` tick until the first valid NCT75 reading succeeds, instead of holding `0.0f` for `128.768 s`.

### PWA & Cloud (`pwa/`)

6. **Auto-fetch `0xFA` on `hasErrorReset: true`:**
   - Whenever `0xF4` reports `hasErrorReset: true` (over BLE Admin or ANT+ once wired), automatically request Page `0xFA` and log/decode `last_file_hash` and `err_hi` (plus `pc` once added).
7. **Follow-up investigations (non-blocking for crash fix):**
   - Check why `4025399b` / `5754d612` still created a same-second duplicate cloud ride after Phase A.
   - Review `0xF8` overrun rate (`824` overruns in `c3281974`) and `0xF9` drop coupling when both streams run together (aligns with existing Phase D WARNs `D2-W1`–`D2-W3`).

### Constraints & Release Gates

- Respect nRF51 RAM/DFU budgets (`576 B` free RAM on `v2.10.2`, `.NoInit` `RAM2` `24 / 128 B`, `64,392 B` DFU headroom, `0` `__aeabi_d*` symbols).
- Add CuTest unit tests for `speed_distance_get()` rollover across multiple `65536`-tick wraps, `temperature_read()` boot retry on transient TWI failure, ANT+ `0xFA` encoding/request handling, and `.NoInit` `pc` latching.
- Run the full [irt-firmware-release](../../.agents/skills/irt-firmware-release/SKILL.md) checklist plus a >= 30-min simultaneous BLE (`0xF9` + `0xF6`/`0xF7` + `0x2AD2` + `0x2A63`) + ANT+ FE-C soak on `#62350` and `#14927` before declaring `src\rem.c:1014` resolved.
- Do not bump `SW_REVISION` in `firmware/emotion/Makefile` until cutting the `v2.10.3` release.
