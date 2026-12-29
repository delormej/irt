# Flywheel Tick Simulator & Servo PWM Verification — Hardware Assessment

**Date:** 2026-12-21  
**Host OS Checked:** Omarchy Linux (`7.3.6-17-omarchy`, `x86_64`)  
**Status:** Research complete — **Pi model confirmed: Raspberry Pi 1 Model B** → promoted to [Phase 21 — Pi 1B HIL Ride-Replay Rig](../phases/phase-21-pi1b-hil-ride-replay.md)  
**Recommendation:** Use the **Raspberry Pi** as a dual-pin HIL rig (simultaneous `PIN_FLYWHEEL` tick generation + `PIN_SERVO_SIGNAL` PWM pulse-width capture), keep the **PCSU200** as a scope if electrical waveform inspection is needed, and keep the **PL2303 USB-serial cable** only as a quick tick-only fallback after metering its voltage and pinout.

---

## Goal

Evaluate already-owned bench hardware to:
1. Simulate realistic **flywheel ticks** on `PIN_FLYWHEEL` (`P0.00`), including pedal-stroke modulation based on test-ride logs.
2. Simultaneously verify the **servo PWM signal** emitted on `PIN_SERVO_SIGNAL` (`P0.01` on v2a / `P0.25` on v2a1) against ANT+/BLE telemetry (`actual_servo`).
3. Drive everything via APIs/scripts on this Linux machine with minimal extra software or hardware.

*(Terminology note: the e-Motion board receives **flywheel ticks** on `PIN_FLYWHEEL` and drives **servo PWM pulses** out on `PIN_SERVO_SIGNAL`.)*

---

## Options Summary

| Option | Native Linux API | Tick Simulation (Pedal Strokes) | Simultaneous Servo PWM Readback | Main Trade-offs / Blockers |
| :--- | :--- | :--- | :--- | :--- |
| **Velleman PCSU200** | No (Windows-only SDK/DLL) | Limited (USB jitter on freq updates; fixed looping AWG buffer) | Best used as a 2-ch **scope** (manual/VM) | Closed USB protocol; needs Windows VM + USB passthrough; bipolar `±5 V` output with no specified DC offset |
| **Prolific PL2303 Cable** (`067b:2303`, `/dev/ttyUSB0`) | Yes (`pl2303` kernel driver + Python stdlib `TIOCSBRK`/`TIOCCBRK`) | Possible (`~0.5–1 ms` USB jitter); steady speeds cleaner via low-baud bytes | **No** for accurate µs measurement (only `~3–4` coarse steps at `4000 baud` *with* external inverter) | Generic descriptor hides TTL `3.3 V` vs `5 V` vs RS-232 `±V` & non-standard `orange` wire; `uucp` permission needed |
| **Raspberry Pi 1 Model B** *(confirmed)* | Yes (native Linux + SSH / `pigpiod` TCP) | **Yes** — DMA µs timing (`pigpio`) | **Yes** — `±5 µs` (`±1–2 µs` tuned) edge capture on `PIN_SERVO_SIGNAL` | 26-pin header (use rev-independent `GPIO 17`/`18`); confirm rev 1 (256 MB) vs rev 2 (512 MB) & 32-bit `armhf` OS |
| **Raspberry Pi Pico / RP2040** *(not currently owned, ~$5 fallback)* | Yes (`/dev/ttyACM*` serial) | **Yes** — deterministic sub-µs PIO | **Yes** — deterministic sub-µs PIO | New purchase (~$5), though easiest single-USB-cable option if the old Pi is dead/missing parts |

---

## Firmware & Signal Requirements (from Repository)

### 1. Flywheel Tick Input (`PIN_FLYWHEEL` = `P0.00`)
Sources: [`speed.c`](../../firmware/emotion/libraries/speed.c), [`irt_app_gpiote.c`](../../firmware/emotion/libraries/irt_app_gpiote.c), [`board_irt_v2a.h`](../../firmware/emotion/boards/board_irt_v2a.h), [`docs/case-cad/specs.md`](../../docs/case-cad/specs.md).

- **Electrical interface:** Optical sensor is a **TT Electronics / OPTEK `OPB741WZ`** reflective IR sensor with an **NPN phototransistor** output (open-collector; wiring: Orange LED anode, Green LED cathode, Blue emitter, White collector/signal). Firmware configures `PIN_FLYWHEEL` as `NRF_GPIO_PIN_NOPULL`, consistent with an external pull-up resistor on the PCB.
- **Edge counting:** `revs_init_gpiote()` registers **both** rising and falling edges on `P0.00`.
  - **1 full square-wave cycle = 2 ticks = 1 flywheel revolution.**
  - Scale factor: `17.3913 ticks/m` (`0.115 m` virtual road distance per rev, `0.0575 m` per edge/tick) → **`~8.70 Hz` square wave per `m/s`**.
- **Typical riding frequency range:**

  | Speed | Ticks/s | Square-Wave Freq | Mean Edge Period |
  | :--- | ---: | ---: | ---: |
  | `2 m/s` (~4.5 mph) | `34.8` | `17.4 Hz` | `28.8 ms` |
  | `10 m/s` (~22.4 mph) | `173.9` | `87.0 Hz` | `5.75 ms` |
  | `15 m/s` (~33.6 mph) | `260.9` | `130.4 Hz` | `3.83 ms` |
  | `20 m/s` (~44.7 mph) | `347.8` | `173.9 Hz` | `2.88 ms` |

- **Timing & filtering in firmware:**
  - `on_flywheel_tick()` records `RTC1` timestamps at **`2048 Hz` (`0.488 ms` resolution)** and increments `accum_flywheel_ticks`.
  - `speed_calc()` snapshots at **`4 Hz` (`250 ms`)** and passes `v_raw` through a **6-sample (`1.5 s`) causal boxcar filter**.
  - Because every edge counts, glitch edges or phase-reset artifacts immediately inject phantom ticks.

### 2. Servo PWM Output (`PIN_SERVO_SIGNAL` = `P0.01` v2a / `P0.25` v2a1)
Sources: [`nrf_pwm.c`](../../firmware/emotion/libraries/nrf_pwm.c), [`magnet.h`](../../firmware/emotion/libraries/magnet.h), [`board_irt_v2a.h`](../../firmware/emotion/boards/board_irt_v2a.h), [`board_irt_v2a1.h`](../../firmware/emotion/boards/board_irt_v2a1.h).

- **Waveform:** Active-HIGH hobby servo PWM at **`50 Hz` (`20 ms` period)**, pulsed in **`~500 ms` bursts** (`PWM_DURATION_US = 500000`, `PULSE_TRAIN_MAX_COUNT = 50`) when moving the servo — **not continuous**.
- **Pulse widths:**
  - Active resistance range: **`800 µs` (max resistance) – `1600 µs` (min resistance / 0% overlap)**
  - Parked / OFF: **`2000 µs`**
  - Physical safety bounds: **`699–2107 µs`**

### 3. Test-Ride Log Data & Pedal-Stroke Synthesis
Sources: [`data/README.md`](../../data/README.md), [`docs/hardware-reference.md`](../../docs/hardware-reference.md).

- Local ride CSVs in `data/bench_2026/` (`irt-cal-verification_ride-*.csv`, `irt-cal-v2_0_2_quick_verify-*.csv`) log cumulative `flywheel_ticks`, `roller_speed_mps`, and `pm_cadence` at **`~4 Hz`** (`0.25 s` rows), not individual `2048 Hz` edge timestamps.
- Realistic pedal-stroke replay algorithm:
  1. Interpolate macro speed `v(t)` and cadence from a ride CSV.
  2. Superimpose synthetic pedal-stroke torque ripple at **`2 × (cadence / 60) Hz`** (e.g., `90 rpm` = `1.5 Hz` crank = `3 Hz` double-leg ripple).
  3. Integrate through effective rotational mass **`M_eff = 11.2 kg`** (which realistically damps raw torque ripple into smooth speed ripple).
  4. Emit an alternating pin edge every **`0.0575 m`** of integrated virtual distance.

---

## Host OS Tooling Snapshot (2026-12-21)

Checked on `Linux jason-omarchy 7.3.6-17-omarchy #1 SMP PREEMPT_DYNAMIC ... x86_64 GNU/Linux`:
- **Present:** `lsusb`, `pl2303` kernel driver, Python 3 stdlib (`os`, `fcntl`, `termios`).
- **Missing:** `wine`, `qemu-system-x86_64`, `VBoxManage`, `sigrok-cli`, `pyusb`, `pyserial`.
- **User groups for `delormej`:** `delormej`, `docker`, `wheel` (not yet in `uucp` for `/dev/ttyUSB0`).

---

## Detailed Findings by Device

### 1. Velleman PCSU200 (USB Oscilloscope & Function Generator)

- **Specs:** Square wave `0.005 Hz – 500 kHz` (easily covers `17–174 Hz`), `100 mVpp – 10 Vpp` (ref. `1 kHz / 600 Ω`), `50 Ω` output impedance, 8-bit resolution, USB-powered (`500 mA` max).
- **Linux/API status:**
  - Official software (`PcLab200`) and DLL SDK (`PCSU200D.DLL` / `FGULink`) are **Windows-only** and depend on proprietary Windows kernel USB drivers (Velleman VID `0x10cf`).
  - **No native driver in `libsigrok` / `sigrok`** (listed only in comparison documentation) and no mature public GitHub `libusb`/`pyusb` implementation.
  - **Wine is unreliable** because it cannot reliably bridge Velleman's Windows kernel USB driver stack.
- **Software required if driving it from Linux:**
  - *Most reliable:* Install **QEMU/KVM** (or VirtualBox) + Windows guest + USB passthrough + `PcLab200` + DLL SDK + a small Windows bridge (e.g., 32-bit Python `ctypes` matching DLL bitness) exposing TCP/HTTP back to Linux.
  - *Highest effort / fragile:* Capture USB traffic inside a temporary Windows VM (Wireshark + USBPcap), then reverse-engineer control/bulk transfers via `libusb` + `pyusb` + a `udev` rule for `idVendor=="10cf"`.
- **Electrical & waveform caveats:**
  - The official PCSU200 manual **does not specify a hardware DC offset control** for the generator, so output is bipolar (negative half-cycle and potentially above the nRF51422's `VDD + 0.3 V` limit). **Do not wire BNC straight to `P0.00`.** Requires attenuation/clamping or an open-collector buffer, plus isolating the `OPB741WZ` output.
  - Dynamic USB frequency updates (`GenFreq`) risk jitter/phase-reset glitches; custom arbitrary waveforms use a fixed looping buffer rather than continuous real-time edge streaming.
  - Verify exact unit behavior in `PcLab200` (DC offset presence, AWG buffer size, phase continuity) if ever used as a generator.
- **Best role:** Keep as a **2-channel oscilloscope** (normal/single-shot trigger for the `500 ms` servo bursts) to verify clean edges and ground-truth timing.

---

### 2. Prolific PL2303 USB-to-Serial Cable (Verified Plugged In)

Observed directly on this host:
- **`lsusb`:** `Bus 003 Device 016: ID 067b:2303 Prolific Technology, Inc. PL2303 Serial Port / Mobile Phone Data Cable`
- **Descriptors:** Full Speed (`12 Mbps`), `bcdDevice 3.00`, `MaxPower 100mA`, `iManufacturer: Prolific Technology Inc.`, `iProduct: USB-Serial Controller`, no serial number.
- **Kernel attachment:** `pl2303 3-1:1.0: pl2303 converter detected` → `/dev/ttyUSB0` (`crw-rw---- root:uucp`).
- **Wire colors reported:** `green`, `orange`, `black`, `white` (jumper-like single-pin ends).

#### Chip specs (`067b:2303`, `bcdDevice 3.00` — shared by `PL2303HX` / `HXA` / `TA` / clones)
- **Baud rate:** Programmable `75 bps – 6 Mbps` (`PL2303TA` / early `HX`).
- **Native UART I/O rail (`VDD_325`):** Typ. `3.3 V` (`3.0–3.6 V` rail, `V_OH ≥ 2.4 V`, `V_OL ≤ 0.4 V`; `2.5 V` mode also supported by the chip).
- **USB caveat:** Prolific reused this exact unbranded `067b:2303` / `bcdDevice 3.00` descriptor across many OEM cables (`3.3 V` TTL, `5 V` TTL, and `±5–12 V` RS-232 with an internal `MAX232`/`SP213` transceiver). Software **cannot** confirm the cable's voltage level or non-standard wire layout.
- **Typical 4-wire PL2303 color convention:** `Black` = `GND`, `Green` = `TXD` (output), `White` = `RXD` (input). **`Orange` is non-standard** (normally `Red` = `+5 V VCC`); vendors variously wire `Orange` to `VCC`, `CTS`, or an alternate `TX`.
- **No async bit-bang mode** (unlike FTDI `FT232R`).

#### Software driving options on Linux
- **Variable pedal-stroke ticks (`TIOCSBRK` / `TIOCCBRK`):** Python stdlib (`os`, `fcntl`, `termios`) needs **no extra installs** (after `sudo usermod -aG uucp "$USER"`). Holds `TXD` LOW (break) and releases HIGH at any frequency up to `~200 Hz`. Caveat: Full-Speed USB adds `~0.5–1 ms` edge jitter, and some older/cloned `PL2303HX` chips have incomplete microcode for break control — must test on the actual cable.
- **Steady-speed clean square waves:** Repeating UART bytes such as `0xF0` at `300–1200 baud` uses the chip's internal baud clock (`~30–120 Hz`) with minimal USB jitter.

#### Why single-cable simultaneous servo PWM readback on `RXD` falls short
- **Direct connection (no inverter):** UART `RXD` idles HIGH and triggers on a HIGH → LOW start bit, so it ignores the `800–2000 µs` active-HIGH pulse and reads the `18+ ms` LOW gap as a `0x00` **framing error** every `20 ms` (detects pulse *presence*, not width).
- **With a 1-transistor NPN inverter (making the pulse active-LOW):** One 8N1 frame has at most `9` LOW bit-times before the stop bit must return HIGH. Fitting `699–2107 µs` cleanly requires **`≤ ~4200 baud`**:
  - **`4000 baud` (`250 µs/bit`):** covers up to `2250 µs` without framing errors, but gives only **`~3–4` discrete steps** across the entire `800–1600 µs` active range.
  - **`4800 baud` (`208 µs/bit`):** clips `2000 µs` as a framing error and still only yields `~4` steps across `800–1600 µs`.
  - *(Simultaneous `TIOCSBRK` TX + `RXD` RX is unaffected by shared baud rate, unlike UART-byte TX, which would be too fast at `4000–4800 baud`.)*
- **Verdict:** Usable only as a crude *"parked vs. light vs. heavy"* sanity check — insufficient for verifying `servo_offset`, smoothing ramps, or power-model targets.

#### Electrical safety if ever used for ticks
- Measure **Black → Green**, **Black → Orange**, and **Black → White** with a multimeter first.
  - `+3.3 V` idle → `3.3 V` TTL
  - `+5.0 V` idle → `5 V` TTL
  - `−5 V` to `−12 V` idle → RS-232 transceiver inside (**do not connect directly to `P0.00`**)
- Leave any `VCC` wire disconnected.
- Put a **Schottky diode** in series (**cathode to cable `TXD`, anode to `PIN_FLYWHEEL`**, plus common `GND`) to emulate the `OPB741WZ` open-collector phototransistor safely even on `5 V` TTL.

---

### 3. Raspberry Pi (Recommended Dual-Pin HIL Rig)

- **Why it wins:** Native **`3.3 V` GPIO**, **two independent pins** (tick output + PWM capture simultaneously), native Linux control over SSH/TCP, no Windows VM, no USB serial frame jitter, and no inverter hack.
- **Software stack by Pi generation:**
  - **Pi Zero / 1 / 2 / 3 / 4 *(includes confirmed Pi 1 Model B)*:** **`pigpio`** (`pigpiod` + Python `pigpio` client, supports remote TCP control straight from this workstation). Uses **hardware DMA pacing** (`5 µs` default, configurable down to `1–2 µs`), unaffected by Linux scheduler jitter:
    - `PIN_FLYWHEEL`: `wave_add_generic` / `wave_chain` for exact µs-timed variable-period pulse trains (and double-buffered endless replay).
    - `PIN_SERVO_SIGNAL`: DMA-timestamped rising/falling edge callbacks capturing every pulse width in each `500 ms` burst to `±5 µs` (`±1–2 µs` tuned).
  - **Pi 5 *(RP1 chip; `pigpio` unsupported)*:** `libgpiod` v2 (`gpiod`) interrupt timestamps (`ns` resolution, `~5–20 µs` practical accuracy) for `PIN_SERVO_SIGNAL`, plus `time.clock_nanosleep` (or RP1 PIO) for `17–174 Hz` ticks (`~50–100 µs` jitter — still far cleaner than the firmware's `488 µs` `2048 Hz` clock).
  - **Pi Pico (RP2040/RP2350), if applicable:** MicroPython/C + PIO over `/dev/ttyACM*` gives deterministic sub-µs timing on both pins.
- **Safe minimal wiring:**
  1. **Common `GND`:** Pi `GND` ↔ e-Motion board `GND`.
  2. **`PIN_FLYWHEEL` (`P0.00`):** Drive as **open-drain** (alternate output `LOW` and `INPUT` with internal pull-up **disabled**, or add a Schottky diode cathode-to-Pi, anode-to-`P0.00`) to mimic the `OPB741WZ` NPN phototransistor without fighting it (keep the flywheel off a reflective stripe or unplug the sensor).
  3. **`PIN_SERVO_SIGNAL`:** Add a **`1 kΩ` series resistor** for protection. Tap the **`3.0–3.3 V` nRF51 logic pin** directly; if tapping a level-shifted `5 V` servo header line instead, use a voltage divider (e.g., `10 kΩ / 20 kΩ`) because **Pi GPIOs are not `5 V` tolerant**.

---

## Open Questions

1. **Pi 1 Model B revision/RAM:** Confirmed model is **Raspberry Pi 1 Model B** (26-pin P1 header, BCM2835 ARMv6, requires 32-bit `armhf` Raspberry Pi OS Lite). Still confirm rev 1 (`256 MB`) vs rev 2 (`512 MB`) and boot/OS card health — see [Phase 21](../phases/phase-21-pi1b-hil-ride-replay.md):
     ```bash
     cat /proc/device-tree/model; echo
     cat /proc/cpuinfo | grep -E 'Hardware|Revision|Model'
     ```
     (Or check the white silkscreen printed on the PCB.)
2. **Board power/logic rail check (resolved from `IRT BIKE REV B.pdf`):** `VCC_33V = 3.3 V` (`U1 TPS76933DBV`), `SWPWR = 5.8 V` (`U3 TPS62130RG`, switched by `Q3 FDN302P`). `WHEEL` (`J4-4` / `TP9` → `U5 P0.00`) is pulled up to **`3.3 V`** via `R20 = 10 kΩ`; `SERVO` (`J5-1` Orange / `TP10` → `U5 P0.01`) is direct **`3.3 V`** nRF51 logic (no level shifter). **Never connect `J5-2` Red / `TP12` or `J4-3` Orange (`SWPWR` = `5.8 V`) to the Pi.** ANT+ stick confirmed via `lsusb`: **`0fcf:1009` (ANTUSB-m)**.
3. **Optional — if checking the PL2303 cable in the meantime:**
   - Multimeter voltage check on `Black` vs `Green`, `Orange`, `White`.
   - `sudo usermod -aG uucp "$USER"` (and re-login / `newgrp uucp`).
   - Quick Python `TIOCSBRK` toggle test while probing `Green` (no e-Motion board attached) to confirm this PL2303 revision handles break cleanly.

---

## Suggested Next Steps

1. Locate and identify the Raspberry Pi model (and confirm it boots with a microSD/SD card and network access).
2. Confirm `VDD` / `PIN_SERVO_SIGNAL` voltage on the e-Motion PCB.
3. Build and loopback-test a small Python script using `pigpio` (two Pi GPIOs jumpered together via `1 kΩ`) to verify:
   - Variable-period pedal-stroke tick playback from a `data/bench_2026/*.csv` ride log.
   - Accurate `800–2000 µs` burst pulse-width capture within `±5 µs`.
4. Wire to the e-Motion board (open-drain `PIN_FLYWHEEL`, `1 kΩ`-protected `PIN_SERVO_SIGNAL`, common `GND`) and cross-check captured PWM bursts against ANT+/BLE `actual_servo` telemetry.
