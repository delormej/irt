# Phase 21 — Raspberry Pi 1 Model B HIL Ride-Replay Rig (Optical Ticks + Synced ANT+ Power Meter)

**Status:** 📝 Planned  
**Target Hardware:** **Raspberry Pi 1 Model B** (BCM2835 ARMv6, 26-pin P1 header, 256/512 MB RAM) + ANT+ USB stick (`0fcf:1008` / `0fcf:1009`)  
**Target Components:** `cli/` (`irt_cli.hil` subpackage + `irt hil` command, optional Pi-only install extra) — **zero firmware changes required**  
**Related:** [Flywheel Tick HIL Simulator Assessment](../research/flywheel-tick-hil-simulator-assessment.md) · [Phase 20 — ERG ↔ PM Model Convergence](phase-20-erg-pm-convergence.md) (bench regression & closed-loop testing) · [Hardware Specs (`OPB741WZ`)](../../docs/case-cad/specs.md)

---

## 1. Goal & Scope

Build a repeatable, bench-top **Hardware-in-the-Loop (HIL) replay rig** on a **Raspberry Pi 1 Model B** that replays recorded **`.jsonl`** (ANT+ or BLE) and **`.csv`** ride logs into an Inside Ride e-Motion board in real time:

1. **Flywheel optical speed ticks (`PIN_FLYWHEEL` / `P0.00`):** Open-drain GPIO square wave driven via BCM2835 **DMA (`pigpiod`)**, synchronized to the ride log's timeline (`17.3913 ticks/m`, both edges counted).
2. **ANT+ Bicycle Power Meter (`0x0B`):** Transmitted from a single ANT+ USB stick plugged into the Pi, carrying synchronized **watts, cumulative power, event count, cadence, and optional pedal balance** so the roller's firmware runs its real paired-PM closed loop (`ant_bike_power.c`).
3. **Optional closed-loop observation (recommended):**
   - **GPIO servo PWM capture (`PIN_SERVO_SIGNAL`):** DMA edge-timestamp capture of the roller's `50 Hz` (`800–2000 µs`) `~500 ms` servo bursts (`±1–5 µs`).
   - **ANT+ FE-C RX listener (`0x11`):** On the **same** ANT+ USB stick (channel 1), simultaneously log the roller's broadcast pages (`0x10`, `0x19`, `0xF1`, `0xF5`, future `0xF6`/`0xF7`) to verify `actual_servo`, `roller_watts`, `pm_paired`, and thermal state against the replayed input.

> [!NOTE]
> **Why this accelerates Phase 20 (and every firmware release):** You can replay the exact same real ride (`erg_pm_paired_check`, cadence sweeps, coast-downs, sprint spikes, RF dropouts) on the bench against two firmware builds side-by-side and compare `actual_servo` / `roller_watts` deterministically — without getting on the bike.

---

## 2. Language Decision: Python vs. Go on Raspberry Pi 1 Model B

### Recommendation: **Python 3 + `pigpiod` + `openant`** (reusing `irt_cli`)

| Criterion | Python 3 + `pigpiod` + `openant` (**Chosen**) | Go (`GOARCH=arm GOARM=6`) |
| :--- | :--- | :--- |
| **Tick edge timing accuracy** | **`±1–5 µs`** (offloaded to BCM2835 **DMA hardware** in C daemon `pigpiod`) | **`±1–5 µs`** (same `pigpiod` TCP DMA backend; Go `time.Sleep` would still suffer Linux scheduling jitter) |
| **ANT+ 4.00 Hz TX pacing** | Crystal-paced by **ANT+ USB stick** (`8182 / 32768 s` `EVENT_TX`) | Same ANT+ USB stick crystal pacing |
| **ANT+ USB stack reuse** | **Zero new code** — reuses repo's `openant>=1.3.3` & `irt_cli.protocol` | **No mature Go ANT+ USB library**; must implement `0xA4` framing, XOR checksum, libusb endpoints, channel FSM, BPWR/FE-C codecs from scratch |
| **Log parser & test reuse** | Reuses `irt_cli`, `pytest`, stdlib `csv`/`json` | Duplicates parsing logic outside `irt_cli` |
| **CPU & RAM on Pi 1 Model B** | **< 5% CPU, ~35–45 MB RSS** *(no `numpy`/`scipy` on Pi)* | < 2% CPU, ~10 MB RSS |
| **Deployment** | `uv` / `venv` with `openant`, `pyusb`, `pigpio` (`armhf` 32-bit OS) | Single static binary (`GOARCH=arm GOARM=6`) |
| **Startup / GC latency** | `~1–2 s` startup; mitigated by **1–2 s double-buffered** `pigpio` wave chunks | Fast startup, negligible GC |

**Verdict:** On a Pi 1 Model B, the hard real-time work is **already in hardware** (BCM2835 DMA via `pigpiod` for GPIO, ANT+ USB stick crystal for 4 Hz RF TX). Python gives **identical electrical accuracy** while saving weeks of custom Go ANT+ USB protocol code and keeping all tooling unified inside `cli/`.

*Revisit Go only if:* you ever need standalone zero-dependency deployment across many Pis or want to bypass `pigpiod` completely with direct C/DMA.

---

## 3. Target Platform: Raspberry Pi 1 Model B Hardware Notes

- **SoC / CPU:** Broadcom **BCM2835**, single-core **ARM1176JZF-S (ARMv6)** @ `700 MHz` (VFPv2, no NEON).
- **RAM:** `256 MB` (early rev 1) or `512 MB` (rev 2).
- **OS requirement:** **32-bit Raspberry Pi OS Lite (`armhf` / ARMv6)**. 64-bit `arm64` images will **not** boot. Run headless (no desktop) to preserve RAM and minimize CPU contention.
- **USB:** 2× USB 2.0 ports via LAN9512 hub. An ANT+ USB stick (`~20–30 mA`) runs comfortably even on early rev 1 boards with 140 mA USB polyfuses.
- **Networking:** 10/100 Ethernet (no built-in Wi-Fi).
- **GPIO header:** **26-pin P1 header** (not 40-pin!). Early rev 1 and rev 2 differ on pins `P1-03`, `P1-05`, and `P1-13`.

### Safe Rev-Independent Wiring (Identical on Pi 1B Rev 1, Rev 2 & All 40-Pin Pis)

| Pi 1B Header Pin | BCM GPIO | Direction / Mode | e-Motion Board Wire / Test Point | Safety Notes |
| :--- | :--- | :--- | :--- | :--- |
| **`P1-06`** (or `09`/`14`/`20`/`25`) | `GND` | Ground | **Blue** wire (`J4-1` emitter / `GND`) | Common reference required (`J4-2` Green & `J5-3` Brown are also `GND`) |
| **`P1-11`** | **`GPIO 17`** | Push-pull + **Schottky diode** *(open-drain)* | **White** wire (`J4-4` / `TP9` → `WHEEL` → `U5 P0.00`) | **Verified `3.3 V`** (`R20 = 10 kΩ` pull-up to `VCC_33V` from `U1 TPS76933DBV`; `0.33 mA` sink). Unplug sensor (or park off white stripe). Leave **Orange** (`J4-3`, **`5.8 V` `SWPWR` via `R21 = 280 Ω`**) & **Green** (`J4-2`) disconnected. Schottky diode: cathode → `GPIO 17`, anode → White |
| **`P1-12`** *(optional)* | **`GPIO 18`** | `INPUT` (`PUD_OFF`) via **`1 kΩ`** resistor | `SERVO` (`J5-1` Orange / `TP10` → `U5 P0.01`) | **Verified `3.3 V` direct nRF51 logic** (no level shifter on Rev B schematic; `1 kΩ` series resistor recommended for protection). **Never touch `J5-2` Red / `TP12` (`SWPWR` = `5.8 V`!)** |

> [!WARNING]
> **Do not actively drive `GPIO 17` HIGH** against the e-Motion PCB pull-up or optical sensor. Always switch between `write(17, 0)` (output LOW) and `set_mode(17, pigpio.INPUT)` (high-Z, pull-up off) so it faithfully emulates the open-collector NPN output of the `OPB741WZ`. Note: `pigpio` waves require **output** mode when driving a pin via `wave_add_generic` — verify open-drain waveform behavior using one of two safe options:
> 1. **Recommended hardware open-drain (simplest + safest with `pigpio` waves):** Drive `GPIO 17` as normal `3.3 V` push-pull **through a Schottky diode** (cathode → `GPIO 17`, anode → **White** wire, e.g. `1N5819` / `BAT54`). When `GPIO 17 = LOW`, the diode pulls `White` to `~0.2–0.3 V` (well below nRF51 `V_IL = 0.3 × VDD ≈ 0.99 V`). When `GPIO 17 = HIGH` (`3.3 V`), the diode is reverse-biased — pure high-Z open-drain!
> 2. **No-diode alternative:** External 2N7000 / 2N3904 NPN inverter (extra polarity invert in software), or `pigpio` wave-free `set_mode` toggling (loses DMA µs pacing).
>
> **A single Schottky diode in series makes `pigpio` DMA `wave_add_generic` 100% open-drain safe AND protects both MCUs if the sensor is accidentally left plugged in.**

---

## 4. System Architecture

```mermaid
flowchart LR
    subgraph Pi["Raspberry Pi 1 Model B (32-bit armhf)"]
        LOG["Ride Log File\n(.jsonl or .csv)"] --> PARSER["Unified Replay Timeline\n(v(t), tick_events, pm_frames)"]
        PARSER --> CLOCK["Monotonic Master Clock\n(t_sim = t_now - t_start)"]
        CLOCK --> WAVE["FlywheelWaveStreamer\n(1–2 s double-buffered\npigpio wave_chain)"]
        CLOCK --> ANT["AntHilNode (openant)\nCh0 TX: BPWR 0x0B @ 4.00 Hz\nCh1 RX: FE-C 0x11 listener"]
        WAVE --> PIGPIO["pigpiod (C daemon)\nBCM2835 DMA ±1–5 µs"]
        PIGPIO --> CAP["ServoPwmCapture\n(GPIO 18 edge callbacks)"]
        ANT --> STICK["ANT+ USB Stick\n(0fcf:1008 / 1009)"]
        CAP --> OUT["HIL Output Log\n(.jsonl)"]
        ANT --> OUT
    end

    PIGPIO -- "Schottky diode\n(open-drain) + GND" --> IRT["e-Motion Board\n(nRF51422)"]
    IRT -. "1 kΩ (3.3 V) +\nGND (optional)" .-> CAP
    STICK <-- "2457 MHz ANT+\nCh0 BPWR → Roller RX\nCh1 FE-C ← Roller TX" --> IRT
```

### Synchronization Model (Single Master Clock)

Both output streams derive from the **same monotonic clock** (`time.monotonic()`), anchored at `t0` when playback begins (`--start-s`, `--end-s`, `--speed-factor` supported):

1. **Clock anchor:** `t_sim = (time.monotonic() - t0) * speed_factor + start_s`.
2. **Optical ticks (ahead-of-time chunked):**
   - A background feeder thread keeps **`pigpiod` DMA buffered 1.5–2.0 s ahead** of `t_sim` using two alternating wave slots (`wave_a`, `wave_b`).
   - Exact edge timestamps (`t_edge_k`) are precomputed from the unified timeline before calling `pigpio.wave_add_generic(pulses)`.
   - Zero drift accumulation: each chunk computes pulse durations against `t_sim_chunk_end` in integer microseconds (`round(t_edge_us) - last_edge_us`).
   - On **Pi 1 Model B**, wait until the previous wave finishes (`wave_tx_at() != old_wid`), then delete the retired wave ID (`wave_delete(old_wid)`) to stay well within `pigpio`'s DMA control-block limit (`~12,000` pulses max). At `20 m/s` (`348 edges/s`), a `2 s` chunk is only `~700` pulses (~6% of limit).
3. **ANT+ Power Meter TX (crystal-paced pull):**
   - The ANT+ stick fires `EVENT_TX` (`on_broadcast_tx_data`) every `8182 / 32768 s` (`0.24969 s`, `~4.0049 Hz`).
   - Inside that callback, compute `t_sim` and emit the matching `Page 0x10` payload for `t_sim` (no separate timer thread, zero drift against RF slots).
   - **Important firmware invariant (`ant_bike_power.c:181-189`):** On every new event (`event_count` incremented), maintain:
     ```python
     accum_power = (accum_power + instant_power_w) & 0xFFFF
     ```
     Because the e-Motion firmware computes windowed average power as `(last.accum_power - first.accum_power) / (last.event_count - first.event_count)` with unsigned wrap-around arithmetic!
4. **Optional live feedback / drift telemetry:**
   - Every 1 s, record `(t_sim, actual_wall_elapsed, emitted_ticks, tx_event_count, last_pm_w, last_cad_rpm, last_servo_us, last_fec_power_w, pm_paired_bit)`.

---

## 5. ANT+ Bicycle Power Meter Emulation Spec (Matched to Firmware)

Grounded directly in [`firmware/emotion/services/ant_bike_power.c`](../../firmware/emotion/services/ant_bike_power.c) and [`ant_bg_scanner.c`](../../firmware/emotion/services/ant_bg_scanner.c):

| Parameter | Value | Why (from Firmware) |
| :--- | :--- | :--- |
| **USB Stick Channel 0** | `Channel.Type.BIDIRECTIONAL_TRANSMIT` | Master TX (same stick simultaneously runs Ch 1 RX FE-C) |
| **Network Key** | `ANTPLUS_NETWORK_KEY` (`[0xB9, 0xA5, 0x21, 0xFB, 0xBD, 0x72, 0xC3, 0x45]`) | Reused from `irt_cli.protocol` |
| **Device Type** | `0x0B` (`11`) | `ANT_BP_DEVICE_TYPE` |
| **Transmission Type** | `0x05` (independent channel, global pages) | Firmware RX uses wildcard `0x00` |
| **RF Frequency** | `57` (`2457 MHz`) | `ANTPLUS_RF_FREQ` |
| **Channel Period** | **`8182`** (`0x1FF6`, `~4.0049 Hz`) | `ANT_BP_MSG_PERIOD` |
| **Device ID** | `--pm-id <N>` (default: log's `session.powerMeter.deviceId`, fallback `55555`) | Matches `mp_user_profile->power_meter_ant_id` on roller (note: can also configure roller via `irt` FE-C Page `0xF3`) |

### Page Schedule (Interleaved)

- **Default (most broadcasts):** **Page `0x10` — Standard Power-Only**
  - `[0x10, event_count, pedal_power, instant_cadence, accum_lsb, accum_msb, inst_lsb, inst_msb]`
  - `pedal_power`: `0xFF` when unavailable, or exact byte from `.jsonl` (`(0x80 if right else 0x00) | pct`).
  - `instant_cadence`: `0..254` RPM, or `0xFF` if invalid/missing.
- **Common pages** (so `ant_bg_scanner.c` discovery & standard head units recognize the virtual PM cleanly):
  - Every `61st` message: **Page `0x50`** (Manufacturer's ID — e.g. dev ID `255`, hw rev `1`, model `1`)
  - Every `121st` message: **Page `0x51`** (Product Information — sw rev, serial number = `device_id`)
  - *(Optional future mode)*: Page `0x13` (Crank Torque Frequency) playback for testing `ctf_power.c` paths.

> [!TIP]
> **Power-only drop/coast handling:** When replaying a `.jsonl` with RF dropouts or pauses (`> 8 s`), faithfully either **freeze `event_count`** (coasting/repeated page, matching real PM behavior) or drop frames (`--simulate-dropouts`), so the firmware's `BP_MAX_STALE_TICKS` (`2.0 s`) and `BP_MAX_GAP_TICKS` (`8.0 s`) paths can be explicitly tested!

---

## 6. Input Log Parsing & Edge Synthesis (`.jsonl` and `.csv`)

Inspected directly from real files in [`data/bench_2026/`](../../data/bench_2026/):

### Format A — ANT+ Packet Log (`irt-ant-log-*.jsonl`)

Sample records observed:
- `type: "session"` → default `powerMeter.deviceId` (e.g. `40894`), `trainer.deviceId`, `fecSettings`, `fecMagCal`.
- `type: "packet", src: "power_meter", page: 16` → **exact raw 8-byte hex** (`"10 A8 B3 4D AA 26 86 00"`) + `elapsedMs` + `decoded` (`eventCount`, `cadenceRpm`, `accumulatedPowerW`, `instantPowerW`, `pedalPowerPct`, `pedalPowerRight`).
- `type: "packet", src: "trainer", page: 16` → `decoded.speedMps` (`~1–4 Hz`).
- `type: "packet", src: "trainer", page: 241` → `decoded.flywheelRevs` (`2 ticks/rev`, cumulative!).

**Replay strategy:**
- **Power meter stream:** **Raw-passthrough mode** by default — sends the recorded `page 16` bytes at their original `elapsedMs` timestamps (zero synthetic distortion!). Fallback `--synth-pm` mode re-synthesizes `event_count` & `accum_power` cleanly if desired.
- **Speed / flywheel ticks:** Prefer `page 241` `flywheelRevs` deltas when smooth, or linearly integrate `page 16` `speedMps` (with optional synthetic pedal-stroke ripple: `2 × (cadence / 60) Hz` damped through `M_eff = 11.2 kg` — toggleable via `--ripple <amp_frac>`).
  - Emit alternating edge every **`0.0575 m`** (`1 / 17.3913 m/tick`).

### Format B — Calibration Lab CSV (`irt-cal-*.csv`)

Columns observed:
`timestamp_ms,elapsed_s,protocol_id,step_index,step_id,phase,target_servo,actual_servo,flywheel_ticks,roller_speed_mps,roller_speed_mph,roller_watts,pm_watts,pm_cadence,pcb_temp_c`

**Replay strategy:**
- **Speed / flywheel ticks:**
  - Default `--tick-source ticks`: **Exact cumulative tick preservation** from `flywheel_ticks` column! For each `~0.25 s` interval `[t_i, t_{i+1}]` with `Δticks = ticks_{i+1} - ticks_i`, schedule `Δticks` evenly spaced edges across the interval (using `roller_speed_mps` only as a tie-breaker / smoothing spline if `--smooth-ticks` is enabled).
  - Alternative `--tick-source speed`: Integrate `roller_speed_mps` linearly across intervals (avoids staircase quantization at very low speeds `< 2 m/s`).
  - Note: Handle `flywheel_ticks` 16-bit/reset wrap gracefully (`if Δticks < 0: fall back to roller_speed_mps`).
- **Power meter stream:**
  - Interpolate/sample `(pm_watts, pm_cadence)` at each `4.0049 Hz` `EVENT_TX`.
  - Increment `event_count` mod 256 and `accum_power = (accum_power + pm_watts) & 0xFFFF` on every new sample.
  - Set `pedal_power = 0xFF` (not present in CSV).

### Format C — BLE Log (`irt-ble-log-*.jsonl`)

Sample records observed:
- `type: "ble", charUuid: "0x2AD2"` → FTMS Indoor Bike Data (`speed_kmh`, `power_w`, optional cadence).
- Secondary BLE PM CPS `0x2A63` notifications (when logged) → `watts`, `cadence`.

**Replay strategy:** Decode `0x2AD2` speed (and `0x2A63` PM watts/cadence when present; else `0x2AD2` power only with `--pm-from-trainer`), then reuse the same timeline engine as Format A.

### Optional Control / Mode Script Sidecar (`--send-fec-targets`)

When replaying a ride against an idle roller (e.g. testing Phase 20 ERG steps), optionally transmit the recorded FE-C commands (`0x31` Target Power, `0x30` Basic Resistance, `0x33` Track Resistance, `0xF0:0x61` Set Servo) from **Channel 1** at matching `elapsedMs`! Default is **read-only RX** on Ch 1 so an external app (PWA / Zwift) can control the roller while the Pi plays the "virtual rider."

---

## 7. CLI & Module Layout (Inside `cli/`)

Add an isolated, zero-heavy-dependency subpackage so `irt_cli` stays light on the Pi:

```text
cli/src/irt_cli/hil/
├── __init__.py
├── timeline.py       # Log parsers (.jsonl ANT, .jsonl BLE, .csv) → ReplayTimeline
├── ticks.py          # Edge synthesis (0.0575 m/edge) + optional pedal-stroke ripple
├── pigpio_io.py      # Double-buffered open-drain wave_chain streamer + servo PWM capture
├── ant_hil.py        # Single-stick dual-channel openant node (Ch0 TX BPWR + Ch1 RX/TX FE-C)
├── runner.py         # Monotonic coordinator, live stats, JSONL HIL output recorder
└── cli.py            # `irt hil` subcommands (check, loopback, replay, pm-only)
```

Add optional extra in `cli/pyproject.toml`:

```toml
[project.optional-dependencies]
hil = [
    "pigpio>=1.78",
]
```

*(Install on Pi 1B with `uv pip install -e ".[hil]"` or `python3 -m venv .venv && .venv/bin/pip install -e ".[hil]"` — deliberately excludes `numpy`/`scipy`/`matplotlib`.)*

### Proposed CLI Commands

```bash
# 1. Verify pigpiod, GPIO pinout, and ANT+ USB stick on Pi 1B
irt hil check

# 2. Safe self-test (jumper GPIO 17 → GPIO 18 via 1 kΩ, no roller attached)
irt hil loopback --speed-mps 10.0 --duration-s 10

# 3. Play back a recorded .csv or .jsonl (ticks + ANT+ PM + optional FE-C/PWM capture)
irt hil replay data/bench_2026/irt-cal-verification_ride-2026-12-17_17-38-42.csv \
    --pm-id 40894 \
    --tick-gpio 17 \
    --servo-gpio 18 \
    --record-out hil-run-$(date +%F_%H%M%S).jsonl

# 4. Replay a slice, faster/slower, or send recorded FE-C ERG targets too
irt hil replay ride.jsonl --start-s 60 --end-s 300 --speed-factor 1.0 --send-fec-targets

# 5. Synthetic steady-state / step test (no log file needed)
irt hil synthetic --speed-mps 9.0 --watts 200 --cadence 85 --duration-s 60
```

---

## 8. Implementation Sub-Phases & Verification Gates

| Sub-phase | Deliverable | Verification Gate |
| :--- | :--- | :--- |
| **21.1 — Pi 1B Prep & Smoke Check** | Flash 32-bit Raspberry Pi OS Lite (`armhf`), install `pigpiod` + `openant` + `pyusb` + udev rule (`cli/setup-udev.sh`), confirm rev (1 vs 2) and RAM (`256`/`512 MB`) | `sudo systemctl status pigpiod`, `lsusb` shows `0fcf:1008`/`1009`, `cat /proc/device-tree/model` logged |
| **21.2 — Unified Log Parsers & Unit Tests** | `timeline.py` + `ticks.py` supporting `.jsonl` (ANT + BLE) and `.csv`; zero-hardware unit tests in `cli/tests/test_hil_timeline.py` | `cd cli && uv run pytest`: tick count conservation (`±1` tick across full ride), `accum_power` wrap-around check, dropout handling |
| **21.3 — `pigpio` DMA Wave Streamer & Loopback** | `pigpio_io.py` with double-buffered `wave_chain` + servo PWM edge capture | `irt hil loopback` (GPIO 17 → 1 kΩ → GPIO 18): zero dropped chunks across 10 min, measured freq within `±0.1%`, pulse-width capture `±5 µs` |
| **21.4 — Dual-Channel ANT+ USB Node** | `ant_hil.py` (Ch 0 TX `0x0B` + Ch 1 RX `0x11`), `0x10`/`0x50`/`0x51` pages | Pair a phone/head unit/PWA or second stick: receives `~4.00 Hz` valid `Page 0x10` power + cadence + `0x50`/`0x51`, Ch 1 simultaneously receives FE-C |
| **21.5 — Full e-Motion Bench Replay Integration** | `runner.py` + `irt hil replay`, hardware wired (Schottky diode on `GPIO 17`, `1 kΩ` on `GPIO 18` after voltage check) | Roller pairs to virtual PM (`0xF1` `powerMeterConnected == true`), reports matching speed within `±0.1 m/s`, tracks `actual_servo` vs recorded ride; 2 identical replays produce reproducible `actual_servo` & `roller_watts` |
| **21.6 — Phase 20 Regression Suite (Optional)** | Scripted playback of `erg_pm_paired_check` & `cadence_sweep` fixtures with diff summary (`Δservo`, `Δwatts`, settle time) | Run automatically before/after firmware builds |

---

## 9. Risks, Edge Cases & Mitigations

| Risk | Mitigation |
| :--- | :--- |
| **Pi 1B Rev 1 vs Rev 2 pinout mismatch** | Default exclusively to rev-independent pins: **`GPIO 17` (`P1-11`)**, **`GPIO 18` (`P1-12`)**, **`GND` (`P1-06`)**. |
| **Accidentally driving `> 3.3 V` into Pi `GPIO 18`** | **Schematic-verified safe on `J5-1` (`SERVO` / `TP10`):** direct `3.3 V` from `U5` (`TPS76933DBV`), no level shifter. Still use a `1 kΩ` series protection resistor and **never** connect `J5-2` (`SWPWR` / `TP12` = `5.8 V` from `U3 TPS62130RG`). |
| **Active push-pull fighting `OPB741WZ` or PCB pull-up** | Series **Schottky diode** (cathode → `GPIO 17`, anode → White wire) converts push-pull DMA waves into safe open-drain; unplug optical sensor or park off white stripe. |
| **`pigpiod` wave memory exhaustion on long rides** | Stream in `1.5–2.0 s` double-buffered chunks (`~700` pulses at `20 m/s`, well under `~12,000` limit) and delete each retired wave ID promptly. |
| **Python memory/CPU pressure on 256 MB Pi 1B** | Stream-parse large `.jsonl` files lazily (don't load whole multi-hour raw packet log into RAM at once), keep `numpy`/`scipy` out of Pi install, run headless OS Lite. |
| **ANT+ RF packet loss / `accum_power` drift** | Always increment `accum_power` in lockstep with `event_count` mod 65536 (never send `instant_power` changes with stale `event_count`). |
| **No real inertia feedback when replaying static logs** | Expected limitation of open-loop replay: in ERG mode, the roller changes `actual_servo`, which wouldn't slow a pre-recorded flywheel down unless a **closed-loop plant** mode is added later (future enhancement: feed captured `servo_us` into the Eddy v2 model ODE to compute simulated `v(t)`!). |
| **Open-loop vs closed-loop firmware testing** | Clearly label Phase 21 v1 as **open-loop log replay** (ideal for speed/PM parsing, dropout handling, ERG step timing, calibration regression, and A/B firmware diffing). Closed-loop rider-plant simulation (using `GPIO 18` PWM → simulated resistance → dynamic `v(t)` & `pm_watts`) can be added cleanly on top of `runner.py` as a **21.7** follow-up. |

---

## 10. Verified Facts & Remaining Open Items Before 21.1

### Verified from Hardware & Rev B Schematic (`IRT BIKE REV B.pdf`, May 2014)

- **Pi 1 Model B GPIO voltage:** **`3.3 V` logic only, NOT `5 V` tolerant** (BCM2835 has no onboard overvoltage protection or level shifting). Use rev-independent pins `GPIO 17` (`P1-11`), `GPIO 18` (`P1-12`), `GND` (`P1-06`).
- **e-Motion Rev B power rails:**
  - `VCC_33V` = **`3.3 V`** (`U1` = `TPS76933DBV`) — powers `U5` (`N548M8CB` / nRF51422), pull-ups, I²C, LEDs.
  - `VCC_55` / `SWPWR` = **`5.8 V`** (`U3` = `TPS62130RG`, high-side switched by `Q3` `FDN302P`) — powers servo (`J5-2` / `TP12`) and opto LED (`J4-3` via `R21 = 280 Ω`). **DO NOT connect `SWPWR` / `J5-2` / `J4-3` to the Pi!**
- **`PIN_FLYWHEEL` (`WHEEL`, `J4-4` White / `TP9` → `U5 P0.00`):** Pulled up to **`3.3 V` (`VCC_33V`) via `R20 = 10 kΩ`** (`0.33 mA` sink when LOW). **Safe for Pi `GPIO 17`** (use series Schottky diode for hardware open-drain).
- **`PIN_SERVO_SIGNAL` (`SERVO`, `J5-1` Orange / `TP10` → `U5 P0.01`):** Direct **`3.3 V` CMOS logic** from `U5` — **no level shifter**, no pull-up to `5.8 V`. **Safe for Pi `GPIO 18`** via a `1 kΩ` series protection resistor. *(Note: `board_irt_v2a1.h` routes `PIN_SERVO_SIGNAL` to `P0.25`; if testing a different board rev, re-check its schematic before tapping.)*
- **ANT+ USB stick ID (verified via `lsusb` on workstation):** **`0fcf:1009` Dynastream Innovations, Inc. ANTUSB-m Stick** (8 concurrent channels, fully supported by `openant`).

### Remaining Open Items

1. **Pi 1 Model B revision/RAM & OS card:** Run `cat /proc/cpuinfo | grep Revision` once powered on (`0002`/`0003` = rev 1, `256 MB`; `0004+` = rev 2, `256/512 MB`) and confirm a 32-bit `armhf` Raspberry Pi OS Lite image is flashed. *(Not blocking wiring — `GPIO 17`/`18`/`GND` are identical on both revisions.)*
2. **Target roller `power_meter_ant_id`:** Decide whether to pass the roller's existing stored PM ID via `--pm-id` or dedicate a test ID (e.g., `55555`) and set it with `irt` before bench runs.
3. **Physical Rev B `1215` sanity check:** Although `IRT BIKE REV B.pdf` (May 2014) shows `SERVO` direct from `U5` (`3.3 V`) and `WHEEL` pulled up to `3.3 V` via `R20`, confirm no rework/bodge exists on the physical `1215` board before powering up *(optional one-shot check with a multimeter if convenient)*.
