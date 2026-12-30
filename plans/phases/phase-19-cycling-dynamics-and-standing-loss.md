# Phase 19 — Cycling Dynamics, Raw Capture Stream & Standing Loss Gating

**Status:** 🚧 **In Progress (Observe-First)** *(Step 1 of [Master Plan Critical Path](../master_plan.md#critical-path--power-accuracy--ride-feel) — observe-only streaming & live PWA standing validation first, zero firmware control changes until validated)*
**Baseline:** `v2.9.6` (`IRT_V2_REV_A1_C_2_9_6.zip` · `.bin` `52,472 B` / `69,384 B` headroom under `121,856 B` DFU ceiling · **`736 B` free RAM** · `0` `__aeabi_d*` · `209/209` CuTest)
**Target:** `irt_firmware` · `irt_pwa` · `irt_cli`
**Research:** [Dec 30 Standing Loss (`+24 W`) & 4-Hz Ripple Validation](../research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md) · [Cycling Dynamics, Gear Detection & Shift Signals](../research/cycling-dynamics-and-gear-detection.md)
**Shared Dependency:** [Phase 20.3 — Per-Tick Flywheel Capture Stream](phase-20-erg-pm-convergence.md#5-sub-phase-203--per-tick-flywheel-capture-stream-p1-medium-shared-with-19b) (`0xF8` built once for both phases) · **Step 1 (Observe-Only):** **19B** (`0xF8`/`0xF9`) + **PWA Live Standing Validation Pill** + observe-only `0xF7` byte 6 `bit4` ship FIRST alongside **Phase 20.1–20.3** (zero control changes) · **Step 2:** live validation rides + **19D** offline CLI separator & `P_surge` check alongside **Phase 20.0 + 20.4b** · **Step 4:** **19D (FW)** standing freeze gate & conditional `P_surge` enable after validation alongside **Phase 20.6** (or earlier once live rides prove the threshold)

---

## 1. Goal & Why Observe-First

Recent Dec 30 ride analysis ([report](../research/dec30-v292-validation-2s-vs-3s-and-standing-loss.md)) proved that out-of-the-saddle standing at `58–69 rpm` (`36–45 Nm`) introduces **`+24.0 W` (`+9.6%`)** of real physical loss upstream of the flywheel (matched `(speed, servo)` slice: seated `-0.60 ± 6.2 W` vs standing `+24.00 ± 11.7 W`). When PM-paired, this poisons `m_pm_offset_watts` and causes **`-13 to -34 W` post-standing ERG undershoot for `16–25 s`**.

Existing 4-Hz `rms(d2v) > 0.20 m/s` flags standing with `92%` recall / `1.8%` FPR, and the on-board **MMA8652FC fore-aft accelerometer** (PCB floats with the roller frame; X-axis on production `BOARD_IRT_V2_REV_A1` / `IRT_REV_2A1_H`, Y-axis on `REV-A`) directly measures fore-aft sled surge to:
1. Separate **standing** from **seated low-cadence grinding** using real accelerometer + flywheel telemetry.
2. **Validate standing detection live on the bike first (observe-only)** via the PWA Live Ride Standing Validation Pill and observe-only `0xF7` byte 6 `bit4` — **zero firmware control changes** (`m_pm_offset_watts` runs completely unmodified) until real validation rides and `19D` offline analysis prove standing vs seated-grind accuracy.
3. **Gate** `m_pm_offset_watts` / Phase 20 RLS `θ` only after offline `19D` validation passes, and evaluate whether a conditional surge-loss term **`P_surge(a_surge,rms)`** improves unpaired standing power accuracy.

**Active observe-first scope:** **19B** (opt-in `0xF8` flywheel tick ring + `0xF9` MMA8652FC 50 Hz `F_READ=1` FIFO batch stream + **PWA Live Ride Standing Validation Pill** + observe-only `0xF7` byte 6 `bit4` flag) ships **FIRST** alongside Phase `20.1–20.3`, followed by **19D (CLI)** live validation rides & offline analysis, and finally **19D (FW Gate)** once proven. **19C/19E** benefit automatically from `19B` data later. *(**19A** gear ratio & shift stats is already implemented in the PWA.)*

**Explicit Non-Goals:**
- Changing ERG or `m_pm_offset_watts` control behavior before live PWA validation rides + `19D` offline analysis confirm standing vs seated-grind separation (`0xF7` byte 6 `bit4` is strictly **observe-only** in Step 1).
- Zwift virtual shifting (`00000001-19ca-4651-86e5-fa29dcdd09d1`) — proprietary protocol, ToS/breakage risk, RAM pressure.
- Broadcasting real gear or standing state to Zwift — no FE-C/FTMS consumer field.
- Left/right balance — no crank-phase reference.
- On-device FFT or floating-point spectral analysis on nRF51422 (`736 B` free RAM).
- Changing `speed.c`'s existing `>> 4` (`2048 Hz`) `m_lastSpeedEvent` path or `SPEED_BOXCAR_LEN = 6`.
- Unconditional `P_surge` firmware changes before offline CLI validation proves it generalizes across rides.

---

## 2. Sub-Phase Overview & Order

| Order | Sub-phase | Scope | Status | Key Output |
|:---:|---|---|---|---|
| **1 (w/ 20.1–20.3)** | **19B — Observe-Only Raw Stream (`0xF8` + `0xF9`) & Live Standing Pill** | FW + PWA | 🚧 In progress | Shared `0xF8` 48–64 entry tick ring (Phase 20.3), `0xF9` MMA8652FC 50 Hz `F_READ=1` FIFO stream, observe-only `0xF7` byte 6 `bit4` detector flag (**zero control change**), and Live Ride `"Standing? — Tap if NOT standing"` validation pill |
| **2 (w/ 20.0 + 20.4b)** | **19D (Rides + CLI) — Live Validation & Offline Separator / `P_surge`** | Rider + CLI | 📝 Next after build | Labeled rides via tap-if-not-standing pill; offline classifier (`a_surge,rms` + `rms(d2v)`), gating replay, and `P_surge` validation |
| **3 (w/ 20.6)** | **19D (FW Gate) — Validated Standing Freeze Gate & Conditional `P_surge`** | FW (`resistance.c`) | 📝 Planned *(after 19D CLI)* | Enable proven standing freeze gate on `m_pm_offset_watts` / RLS `θ` (`0xF7` `bit4` switches from observe-only to active freeze); conditionally add `P_surge` if validated *(may ship earlier once live rides prove threshold)* |
| 4 | **19C — Roller Stability Score** | PWA (→ FW) | Future (via 19B) | Band-limited fore-aft surge RMS smoothness score |
| 5 | **19E — Pedal Smoothness** | PWA (→ FW) | Future (via 19B) | Intra-stroke power smoothness from `0xF8` |
| — | ~~19F — ERG Shift Feed-Forward~~ | — | ❌ Dropped | Superseded by Phase 20.7 fast flywheel inner loop |

---

## 3. Detailed Architecture — 19B Raw Capture Stream (`0xF8` + `0xF9`)

### 3.1 BLE Admin Command & Session Lifecycle (`ble_irt_admin.c`)

Use the existing IRT Admin Service (`e8990001`), where `BLE_IRT_ADMIN_CMD_LEN = 8` bytes and standard enveloped responses use `BLE_IRT_ADMIN_EVT_LEN = 10` bytes (`[status, seq, 8B page]`):

- **Start/Stop command (8-byte `SET_PARAMETER` sub-page — avoids `0x66` `BLINK_LED_COMMAND` collision):**
  - `[0xF0, 0x67, 0x25, flags, 0xFF, 0xFF, 0xFF, 0xFF]` (`IRT_MSG_SUBPAGE_RAW_STREAM = 0x25u` / `37u`, next free subpage after `0x24` `PAUSE`).
  - Byte `3` (`flags`): `bit0` = enable `0xF8` tick stream, `bit1` = enable `0xF9` accel stream (`0x00` = stop both).
- **20-byte raw stream notification path:** Raise `evt_char_add()` `max_len` in `ble_irt_admin.c` from `10` → **`20`** (`BLE_IRT_ADMIN_STREAM_MAX_LEN = 20u`) while keeping `BLE_IRT_ADMIN_EVT_LEN = 10u` for enveloped `[status, seq, 8B page]` frames, and add a dedicated `ble_irt_admin_notify_raw(p_admin, buf, len)` helper. In the PWA (`webBluetoothFtms.ts:onAdminEventNotify`), discriminate raw stream frames by `buf[0] === 0xF8 || buf[0] === 0xF9` (disjoint from status bytes `0x00..0x04`) **before** calling `decodeAdminEvent()`.
- **Auto-stop on disconnect:** hook `reset_session_state()` in `ble_irt_admin.c` (called on BLE disconnect) to stop both streams and restore MMA8652FC to its normal wake/sleep config.
- **No blocking / no error traps:** if `sd_ble_gatts_hvx()` returns `BLE_ERROR_NO_TX_BUFFERS` or `NRF_ERROR_BUSY`, drop the batch, increment an overflow/drop counter reported in the next header, and continue. Never call `APP_ERROR_CHECK()`.

### 3.2 Packet `0xF8` — Per-Tick Flywheel RTC1 Interval Ring (Shared with Phase 20.3)

Built once in `firmware/emotion/libraries/speed.c` (`on_flywheel_tick`) and consumed by both Phase 19B and Phase 20.3:

- **ISR capture:** Read raw `NRF_RTC1->COUNTER` (`32,768 Hz`, 24-bit; `APP_TIMER_PRESCALER = 0`) in `on_flywheel_tick` only when `m_tick_stream_enabled` is true. Use a `have_prev` flag armed on stream start so tick #0 only seeds `prev_rtc`. Compute 24-bit delta `dt24 = (now - prev_rtc) & 0xFFFFFFu`, **saturate** at `0xFFFFu` when `dt24 >= 0xFFFFu` (so coasts/pauses ≥ 2.0 s never wrap into fake high-speed intervals), and push into a **48- or 64-entry** ring buffer (`96–128 B`; a 32-entry ring overflows above `26.5 km/h` if drained at 4 Hz since `30 km/h = 36.25 ticks / 250 ms`). Keep the existing `timestamp_get()` (`>> 4`) path and `m_lastSpeedEvent` completely untouched.
- **Drain & BLE throughput:** Drain from `main()`'s loop (wakes on GPIOTE and `BLE_EVT_TX_COMPLETE`, not only at 4 Hz) whenever `>= 8` ticks are queued so `30–45 km/h` bursts survive the `105–120 ms` S310 connection interval (`ble_ant.c:70-72`). Explicitly measure drop rate at `30–45 km/h` in Slice 1 (optionally requesting a temporary `30–45 ms` connection interval while raw streaming is active if needed).
- **LTO / concurrency rules:** All ISR-shared indices (`head`, `tail`, `overflow_count`, `have_prev`) and `m_tick_stream_enabled` must be declared `volatile` with a compiler barrier (`__asm__ volatile("" ::: "memory")`) between writing the ring entry and advancing `head`.

| Byte | Field | Encoding |
|:---:|---|---|
| `0` | Page ID | `0xF8` |
| `1` | Sequence counter | `uint8_t`, wraps mod 256 |
| `2` | `flags_count` | `bits[3:0]`: sample count `n` (`0..8`); `bit[7]`: ring overflow since last packet |
| `3` | `overflow_count` | `uint8_t`, saturating count of dropped ticks |
| `4..19` | `dt_rtc[0..n-1]` | up to `8 × uint16_t` LE intervals (`30.517 µs/LSB`; `0xFFFF` = saturated `≥ 2.0 s`) |

- **Rate:** At `30 km/h` (`~145 ticks/s`), `~18` notifications/s (`~360 B/s`).

### 3.3 Packet `0xF9` — MMA8652FC Fore-Aft Axis FIFO Batch Stream (`50 Hz`, `F_READ = 1`)

Grounded in `firmware/emotion/libraries/accelerometer.c` (I2C address `0x1D`, blocking `100 kHz` `twi_master_transfer()`):

- **Start (active capture mode — non-fatal `bool` TWI helpers, NO `RET_CHECK` / `APP_ERROR_CHECK_BOOL`):**
  1. Standby (`REG8652_CTRL_REG1 = 0x00`) and disable interrupts (`REG8652_CTRL_REG4 = 0x00`, preventing `PIN_SHAKE` / `on_accelerometer()` from corrupting FIFO reads).
  2. Configure `REG8652_XYZ_DATA_CFG = 0x00` (`±2 g` full scale, high sensitivity for `0.05–0.5 g` sled surge).
  3. Configure `REG8652_F_SETUP = FMODE_CIRCULAR | FMODE_WATERMARK(16)` (`0x40 | 16 = 0x50`).
  4. Configure **`REG8652_CTRL_REG1 = 0xA3`** (`DR = 100` → **`50 Hz`** ODR, **`F_READ = 1`** 8-bit fast-read = **3 bytes/sample**, `ACTIVE = 1`; still `>4×` Nyquist for the `0.5–6 Hz` surge band) and disable auto-sleep (`REG8652_CTRL_REG2 = 0x00`).
- **Drain (4-Hz / main loop, stack-allocated I2C & TX buffers):**
  - Read `F_STATUS` (`REG8652_STATUS = 0x00`: `F_OVR` = `bit7`, `F_CNT` = `bits[5:0]`).
  - At `50 Hz`, `12.5` samples arrive per 250 ms tick (FIFO holds `640 ms` before overrun). When `F_CNT >= 12` (capped at `16`), burst-read `3 × n` bytes starting at **`REG8652_OUT_X_MSB` (`0x01`)** into a stack buffer (`uint8_t raw[48]`, `~4.2 ms` blocking I2C) — note that MMA8652FC FIFO must be drained as full `(X, Y, Z)` tuples from `0x01`, and `sd_twi_hw_master.c` repeated-start behavior must be bench-verified in Slice 1.
  - Extract the fore-aft byte from each 3-byte tuple: **`#ifdef IRT_REV_2A1_H` byte `0` (X-axis, matches `BOARD_IRT_V2_REV_A1` `ORIENTATION = FF_MT_XEFE` in `accelerometer.c:30`) else byte `1` (Y-axis on `REV-A`)**, confirmed with a 60-second bench fore-aft shake test in Slice 1.
- **Stop / Disconnect (restore):**
  - Restore normal wake/sleep config via non-fatal TWI helper (`FF_MT_CFG`, `FF_MT_THS = 0x04`, `ASLP_COUNT = 0xFF`, `CTRL_REG2 = AUTO_SLEEP_ENABLE`, `CTRL_REG3 = WAKE_FF_MT`, `CTRL_REG4 = INT_EN_ASLP | INT_EN_FF_MT`, `CTRL_REG5 = INT_CFG_ASLP`, `CTRL_REG1 = 0x99`).

| Byte | Field | Encoding |
|:---:|---|---|
| `0` | Page ID | `0xF9` |
| `1` | Sequence counter | `uint8_t`, wraps mod 256 |
| `2` | `flags_count` | `bits[4:0]`: sample count `n` (`0..16`); `bit[7]`: FIFO overrun (`F_OVR`) |
| `3` | `odr_fs_axis` | `bits[1:0]`: FS (`0` = ±2 g, `1` = ±4 g); `bits[3:2]`: axis (`0`=X, `1`=Y, `2`=Z); `bits[7:4]`: ODR code (`0` = 50 Hz, `1` = 100 Hz) |
| `4..19` | `samples[0..n-1]` | up to `16 × int8_t` (8-bit MSB, `15.6 mg/LSB` at `±2 g`) |

- **Rate:** At `50 Hz` and `16` samples/packet, **`~3.1` notifications/s (`~62 B/s`)**.
- **Combined `19B + 20.3` + live telemetry bandwidth:** `0xF8` (`~18/s` @ 30 km/h) + `0xF9` (`~3.1/s`) + FTMS/Admin `0xF6`/`0xF7` (`~3/s`) ≈ **`24` notifications/s (~`450 B/s`)**, drop-on-full without `APP_ERROR_CHECK()`.

### 3.4 nRF51422 Cumulative RAM & Flash Budget

Baseline free RAM at `v2.9.6`: **`736 B`** (`__StackLimit - __HeapLimit`). Stack-allocating `0xF9` I2C/TX buffers and keeping `20.6` multi-PM `pstorage` I/O on the stack preserves healthy headroom through Phase `20.7`:

| Component | Static RAM | Flash (est.) | Notes |
|---|---:|---:|---|
| Phase `20.2`: `0xF6`/`0xF7` snapshot + observe-only EMA `(d2v)^2` flag | `~32 B` | `~450 B` | `16 B` snapshot + `16 B` observe-only detector (`0xF7` `bit4`, `0` `sqrtf`, zero control change) |
| Phase `19B + 20.3`: `0xF8` tick ring (`48–64 × uint16_t`) + state | `106–138 B` | `~400 B` | Shared with Phase 20.3; `volatile` indices + `have_prev` |
| Phase `19B + 20.3`: `0xF9` accel state (`seq`, `enabled`, `overrun`) | `4 B` | `~450 B` | `raw[48]` + `tx[20]` stack-allocated (`0 B` static buf) |
| Phase `19B + 20.3`: `ble_irt_admin.c` `0xF0:0x67:0x25` + `notify_raw` | `0 B` | `~200 B` | `evt_char_add` `max_len = 20` |
| **Cumulative through `19B + 20.3`** | **`~142–174 B`** | **`~1.5 KB`** | **~`562–594 B` free RAM remaining** |
| Later Phase `20.6` (active `θ` + `P[6]`) + Phase `20.7` | `~72 B` | `~2.5 KB` | Multi-PM flash table read/written via stack → **≥ `500 B` free RAM** |

- **Hard gates:** `0` `__aeabi_d*` symbols in `emotion/_build/*.Map`; `.bin` well under `121,856 B` (currently `52,472 B`); free RAM `≥ 560 B` after `19B + 20.3` and `≥ 500 B` after `20.7`; debug build compiles cleanly; `209+` CuTest pass.

---

## 4. PWA Live Standing Validation Pill & Recording Upgrades (Slice 2)

1. **Live Ride Standing Validation Pill (ergonomic tap-if-NOT-standing UX):**
   - When the live standing detector triggers (from observe-only `0xF7` byte 6 `bit4` and/or real-time `0xF9` `a_surge,rms` + `0xF8` `d2v`), a **prominent, high-contrast pill button** pops up in Live Ride displaying:
     - Label: **`"Standing? — Tap if NOT standing"`**
     - Live telemetry stats right on the pill: **`a_surge,rms` (g)**, **`d2v` (m/s)**, **cadence (rpm)**, and **elapsed standing duration (s)**.
   - **No tap = implicitly confirmed Standing (`confirmed_no_tap`):** on rollers, reaching for the screen while standing is unsafe/difficult, so keeping hands on the bars and NOT tapping automatically validates the bout when standing ends.
   - **Tap = logged False Positive (`rejected_not_standing`):** when seated (e.g., seated low-cadence grind, gear shift, or weight shift), the rider can easily tap the big pill to dismiss it and flag the event as a false positive.
   - **Structured logging:** emits a `standing_validation` marker record into the `.jsonl` log (`verdict: "confirmed_no_tap" | "rejected_not_standing"`, start/end timestamps, duration, peak/mean `a_surge,rms`, `d2v`, cadence, `0xF7` `bit4` state) alongside the raw `0xF8`/`0xF9` hex stream.
2. **BLE `.jsonl` raw capture:** Record incoming `0xF8` and `0xF9` Admin notifications as raw hex lines (`src: "trainer_admin_stream"`, `page: 0xf8 | 0xf9`, `hex: "..."`, `t_ms`) so the browser does zero per-sample allocation/parsing during rides.
3. **Manual quick-marker buttons** in Ride View: add **Seated**, **Standing**, and **Seated Grind** buttons emitting timestamped marker records into the `.jsonl` log (alongside Shift / Cadence / Sprint / Note markers) to mark deliberate protocol blocks or missed standing bouts (false negatives).
4. **Debug live plot (toggleable):** lightweight canvas strip showing real-time `a_surge,rms` (g) and 4-Hz `rms(d2v)` (m/s) with a dashed `0.20 m/s` reference line for bench/trainer sanity checks.
5. **Vitest coverage:** packet framing/hex serialization tests for `0xF8`/`0xF9`, Standing Validation Pill state machine (pop-up, implicit confirm on bout end, tap-to-reject `rejected_not_standing`, `standing_validation` marker payload), manual marker emission, and stream start/stop cleanup on disconnect.

---

## 5. Labeled Ride-Collection Protocol & Offline CLI Validation (Slice 3)

### 5.1 Ride Protocol (Observe-Only Build: `0xF6`–`0xF9` Streaming + PM Paired)

1. **Warm-up:** 10 min seated, easy (`150–180 W`).
2. **Block A — Seated Normal (3 × 90 s):** `200–250 W` ERG, `85–95 rpm` — press **Seated** marker; tap the Standing Pill if it ever false-triggers (`rejected_not_standing`).
3. **Block B — Seated Low-Cadence Grind (3 × 60 s):** `200–250 W` ERG, `60–65 rpm` — press **Seated Grind** marker; tap the Standing Pill on any false trigger.
4. **Block C — Standing (3 × 45–60 s):** `200–250 W` ERG, `58–68 rpm` — keep hands on bars (no tap = implicitly confirmed standing via `standing_validation`, or tap **Standing** marker if the pill failed to fire); separate each bout with ≥ 90 s seated recovery so observe-only `0xF6`/`0xF7` captures unmodified `m_pm_offset_watts` poisoning and recovery.
5. **Cool-down:** 5 min seated. Repeat ≥ 2 sessions (ideally 2 different bikes/tire pressures if available).

### 5.2 Offline Validation Criteria (`cli/`)

New analysis subcommand (e.g., `uv run irt erg standing-analysis <jsonl…>`):

1. **Classifier separation:** Compare `a_surge,rms` (0.5–6 Hz band-limited), `rms(d2v)`, observe-only `0xF7` `bit4`, and combined `(a_surge,rms, rms(d2v))` thresholds across `standing_validation` + manual **Seated**, **Seated Grind**, and **Standing** labels. Target: **≥ 95% standing recall**, **≤ 3% FPR** (especially on **Seated Grind** blocks).
2. **Gating payoff:** Replay `m_pm_offset_watts` (and Phase 20 RLS `θ`) with and without the standing/surge gate. Target: eliminate the `-13 to -34 W` post-standing ERG undershoot (`≤ 5 W` peak post-standing bias).
3. **`P_surge(a_surge,rms)` evaluation:** Regress matched `(speed, servo)` standing residual `P_PM - P_model` against `a_surge,rms`. Only promote `P_surge` to firmware if cross-session R² ≥ 0.4 and RMSE improves by ≥ 5 W during standing without hurting seated RMSE.

---

## 6. Phased Rollout / Vertical Slices

| Slice | Phase | Scope | Acceptance Criteria |
|---|---|---|---|
| **Slice 1** | **19B (FW)** *(w/ 20.2 + 20.3 — Observe-Only)* | **FW `0xF8` + `0xF9` + observe-only `0xF7` `bit4` + CuTest** (`speed.c`, `accelerometer.c/.h`, `ble_irt_admin.c`, `resistance.c`) | **Zero control changes** (`m_pm_offset_watts` unmodified; `0xF7` byte 6 `bit4` observe-only); `0xF0:0x67:0x25` command, `max_len = 20` raw notify, `0xF8` 48–64 entry ring + 24-bit saturation & `0xF9` 50 Hz `F_READ=1` packing CuTest pass; 60s bench shake confirms axis; sustained `30–45 km/h` BLE drop check; `0` `__aeabi_d*`; free RAM `≥ 560 B`; auto-stop & wake/sleep restore verified on hardware |
| **Slice 2** | **19B (PWA)** *(w/ 20.1 — Observe-Only)* | **PWA Live Standing Validation Pill, raw hex recorder, markers & debug plot + Vitest** | `webBluetoothFtms.ts` dispatches `buf[0] ∈ {0xF8, 0xF9}` before `decodeAdminEvent()`; prominent `"Standing? — Tap if NOT standing"` pill with live `a_surge,rms`/`d2v`/cadence/duration (no tap = implicit confirm, tap = `rejected_not_standing` in `standing_validation` `.jsonl` marker); raw hex logged with zero dropped UI frames; Seated / Standing / Seated Grind markers recorded; `npm test && npm run build` pass |
| **Slice 3** | **19D (CLI)** *(w/ 20.0 + 20.4b)* | **Live validation rides + offline CLI analysis** | ≥ 2 labeled sessions collected using the Standing Validation Pill; classifier ROC (standing vs seated grind) + gating replay + `P_surge` regression report written |
| **Slice 4** | **19D (FW Gate)** *(w/ 20.6 — or earlier once Slice 3 proves threshold)* | **Validated standing freeze gate & conditional `P_surge`** | Enable proven standing freeze gate in `resistance.c` (`0xF7` byte 6 `bit4` transitions from observe-only to active freeze on `m_pm_offset_watts` / RLS `θ`); only add `P_surge` if cross-session R² ≥ 0.4 & RMSE gain ≥ 5 W; free RAM `≥ 500 B` |

---

## 7. Sub-Phases 19C & 19E (Future, enabled by 19B)

- **19C — Roller Stability Score:** Band-limited fore-aft surge RMS (`0.5–6 Hz` from `0xF9`) normalized by power/speed → 0–100 smoothness score.
- **19E — Pedal Smoothness:** Intra-stroke power `P(t) ≈ M_eff·a·v + drag(v) + eddy(v, pos)` from `0xF8` intervals; smoothness = mean / peak per half-revolution.

## 8. Open Decisions

| # | Decision | Options | Needed by |
|---|---|---|---|
| D1 | Admin command opcode for stream start/stop | **Decided:** 8-byte `0xF0:0x67:0x25` (`IRT_MSG_SUBPAGE_RAW_STREAM = 37u`; avoids `0x66` `BLINK_LED` collision; `0x26` reserved for `20.2` ANT ERG diag) | Decided |
| D2 | `REV-2A1` physical fore-aft axis verification | Default `#ifdef IRT_REV_2A1_H` X (byte 0) else Y (byte 1) — verify via 60s bench shake in Slice 1 | Slice 1 |
| D3 | Standing freeze gate signal in Slice 4 / Phase 20.6 | EMA `(d2v)^2` only (zero extra I2C) vs fused `a_surge,rms` + `rms(d2v)` — decided from Slice 3 live rides | Slice 3 |
| D4 | `P_surge(a_surge,rms)` in firmware | Ship if cross-session R² ≥ 0.4 & RMSE gain ≥ 5 W / defer to PWA display only | Slice 3 |
