# Master Plan: Inside Ride e-Motion Eddy-Current Power & Resistance Model Revamp

**Current Milestone:** **Phase 13 (13A / 13B / 13C, `v2.6.1`)** complete — next up: **Phase 18** / **Phase 14**  
**Target Components:** `pwa/` (Data Collection & Calibration Lab), `cli/` (`irt_cli` + `irt_cli.model`), nRF51 Firmware (`firmware/emotion/`, `firmware/bootloader/`)  
**nRF51 SoftDevice:** S310 v2.0.1 (FWID `0x005D`, nRF51 SDK 7.2) — staying pinned; only S310 v3.0.0 (EOL) exists newer with no critical fixes justifying the OTA/SDK-migration risk ([SoftDevice Update Assessment](research/nrf51-softdevice-s310-update-assessment.md))

---

## Objective

Replace the legacy Inside Ride e-Motion firmware power/resistance model (linear-in-speed with negative y-intercept, two interpolated 3rd-order polynomials in servo position, Cardano cubic root solver, additive gap offset bug, no rotational inertia, and no thermal compensation) with a **simpler, physically grounded, and empirically validated model**:

$$\begin{aligned}
P_{\text{base}}(v) &= \bigl(K_{\text{drag}}\, v^2 + F_{\text{rr}}\bigr)\, v \\
P_{\text{mag}}(x, v, T) &= k_{\text{gap}} \cdot A(x) \cdot \frac{v^2}{\bigl(v_{\text{pk}}(T)^2 + v^2\bigr)^\alpha} \\
P_{\text{accel}}(v_k, v_{k-1}, \Delta t) &= \frac{1}{2}\, M_{\text{eff}}\, \frac{v_k^2 - v_{k-1}^2}{\Delta t} \\
P_{\text{total}} &= \max\!\Bigl(0,\; P_{\text{base}}(v_k) + P_{\text{mag}}(x, v_k, T) + P_{\text{accel}}\Bigr)
\end{aligned}$$

With 1-state virtual drum thermal tracking (validated in Phase 2 & 2B):

$$\frac{d(\Delta T)}{dt} = \frac{P_{\text{mag}} - (h_0 + h_1 v)\,\Delta T}{C_{\text{drum}}}, \qquad v_{\text{pk}}(T) = v_{\text{pk},0}\,\bigl(1 + \alpha_{\text{Al}}\,\Delta T\bigr)$$

---

## Phase Progress Tracker

| Done | Phase | Target Version | Status | Plan Document | Key Outcome / Gate |
| :---: | :--- | :--- | :--- | :--- | :--- |
| `[x]` | **Phase 1** — Guided Calibration Lab & Logger | `irt_pwa` | ✅ Complete | [phase-1-calibration-lab.md](phases/phase-1-calibration-lab.md) | 4 protocols, state machine, CSV/JSONL export, Vitest suite |
| `[x]` | **Phase 2 / 2B** — Offline Analysis & 2014 Validation | `model_v2` | ✅ Complete | [phase-2-model-analysis-and-validation.md](phases/phase-2-model-analysis-and-validation.md) | Locked parameters; 535 windows RMSE `26.98 W → 5.51 W`; 2014 corpus cross-validated |
| `[x]` | **Phase 3** — nRF51 Firmware Implementation & Tests | `v2.0.0` | ✅ Complete (Audited `PASS`) | [phase-3-firmware-implementation.md](phases/phase-3-firmware-implementation.md) | 33-pt LUT, Smythe `α=1.0`, `M_eff=11.2 kg`, thermal ODE, PM-first ERG ([Audit](audits/phase-3-audit.md)) |
| `[x]` | **Phase 4** — Crash, Reboot & Boot Diagnostics (`0xF4`) | `v2.0.1` | ✅ Complete (Audited `PASS`) | [phase-4-boot-diagnostics.md](phases/phase-4-boot-diagnostics.md) | `.NoInit` fault latch, ANT+ Page `0xF4`, PWA reboot detection & UI |
| `[x]` | **Phase 5** — OTA Flash & On-Bike Verification Ride | `v2.0.2` | ✅ Complete | [phase-5-ota-and-verification-ride.md](phases/phase-5-ota-and-verification-ride.md) | Flashed `v2.0.2`; 15-min standalone verify passed (`+1.41%` bias, `5.03 W` 5 s RMSE, 2.75–8.75 s smooth ERG, ~1 s coast drop, 0 `0xF4` faults); optional PM-paired ERG + live temp-rise follow-up noted ([Report](research/v2-0-2-verification-ride-report.md)) |
| `[x]` | **Phase 6** — On-Device ANT+ FE-C Spin-Down Calibration | `v2.1.0` | ✅ Complete (`v2.1.0` / `v2.1.1` shipped) | [phase-6-spindown-calibration.md](phases/phase-6-spindown-calibration.md) | Energy-balance `F_rr` / `k_gap` spin-down via FE-C Pages `0x01` & `0x02`; low-effort Mag-OFF spin-up added in `v2.1.1` |
| `[x]` | **Phase 7** — Dead Code Removal, Pruning & Mono-Repo | Post-`v2.1.2` | ✅ Complete *(local commits on `delormej/irt`)* | [phase-7-cleanup-and-monorepo.md](phases/phase-7-cleanup-and-monorepo.md) | Removed custom math & dead BP TX (`41,640 B`, zero `__aeabi_d*`), pruned legacy dirs, renamed `bootloader`, consolidated `pwa/`, `cli/` (`irt_cli.model`), `cad/`, `plans/`, `docs/` |
| `[x]` | **Phase 8** — Magnet Calibration Readback (Page `0xF5`) | `v2.1.4` | ✅ Complete (Audited `PASS`) | [phase-8-magnet-calibration-readback.md](phases/phase-8-magnet-calibration-readback.md) | On-demand FE-C Page `0xF5` (`gap_offset`/`k_gap`, `version`, `v_pk0`, `drum_delta_t`), `41,960 B` (`+320 B`, `0 B` RAM, zero `__aeabi_d*`), PWA live readback & Mag-ON spin-down delta, backup/restore & `irt mag-cal` CLI ([Audit](audits/phase-8-audit.md)) |
| `[x]` | **Phase 9** — Remaining Live ANT+ FE-C Controls, Simulation UI & Negative `servo_offset` *(bundles Phase 11)* | `v2.1.5` | ✅ Complete (Audited `PASS`) | [phase-9-remaining-fec-controls-and-simulation-ui.md](phases/phase-9-remaining-fec-controls-and-simulation-ui.md) | Top-level `Simulation` mode (Track `0x33` + Wind `0x32` + firmware offset-127 fix), Sleep & Charger (`0xF0/0x67`), FE-C `0x32`/`0x33`/`0x36`/`0x47` readbacks, signed 15-bit negative `servo_offset` (`0xF2`) + `699 µs` PWM clamp + `<= v2.1.4` write gates, `42,196 B` (`+236 B`, `0 B` RAM, zero `__aeabi_d*`), `irt sim`/`sleep`/`charger` CLI ([Audit](audits/phase-9-audit.md)) |
| `[x]` | **Phase 10A** — BLE FTMS (`0x1826`) Support (Zwift / TrainerRoad / Wahoo) | `v2.2.0` | ✅ Complete (`v2.2.0` released; Audited `PASS`) | [phase-10-ble-ftms-support.md](phases/phase-10-ble-ftms-support.md) | Standard BLE FTMS (`0x1826`: `0x2ACC`/`0x2AD2`/`0x2AD6`/`0x2AD8`/`0x2AD9`/`0x2ADA`), retired Wahoo `0xE005` + `bp_response_queue`, atomic `resistance_sim_set()` & `resistance_resume()`, 30 B FTMS advdata, `30–75 ms` conn interval, `45,360 B` (`+3,096 B`), `800 B` free RAM (`-8 B`), `0` `__aeabi_d*`, `138/138` host tests ([Audit](audits/phase-10-audit.md)) |
| `[x]` | **Phase 10B** — PWA Dual-Transport Mode (BLE FTMS `0x1826` & ANT+ WebUSB) | `irt_pwa` | ✅ Complete (Audited `PASS`) | [phase-10b-pwa-ble-ftms-mode.md](phases/phase-10b-pwa-ble-ftms-mode.md) | Web Bluetooth FTMS (`0x1826`) + CPS (`0x1818` fallback) + DIS (`0x180A` raw LE) alongside ANT+ WebUSB (`useTrainerDevice` facade, zero-import `bleFtmsProtocol.ts`, serialized `0x2AD9` FIFO queue, `RideView` + `.zwo`/`.mrc` workouts over BLE, capability-gated ANT-only settings, BLE DFU handoff; `303/303` Vitest + Chromium E2E; zero firmware changes) ([Audit](audits/phase-10b-audit.md)) |
| `[x]` | **Phase 10.1** — Page `0xF3` Sentinel Check Bugfix | `v2.2.1` | ✅ Complete (`v2.2.1` released) | [Issue #1](https://github.com/delormej/irt/issues/1) | Fixed `ant_fec.c:763-776` checking stored `mp_user_profile` instead of incoming `page.PowerAdjustSeconds != 0xFFu` / `page.PowerAverageSeconds != 0xFFu && 0x7Fu`; `45,336 B` (`-24 B`), `800 B` free RAM (`0 B`), `0` `__aeabi_d*`, `139/139` host tests |
| `[x]` | **Phase 10C** — BLE FTMS Spin-Down Calibration (`0x13` / `0x14`) | `v2.3.0` + `irt_pwa` | ✅ Complete (`v2.3.0` released) | [phase-10c-ble-ftms-spindown.md](phases/phase-10c-ble-ftms-spindown.md) | Standard FTMS Mag-OFF (`F_rr`) spin-down (`0x2ACC` bit 15, `0x2AD9` Op `0x13` 7 B `3845..4205`, `0x2ADA` Op `0x14`, live 1 Hz `0x2AD2`); `147/147` CuTest, `320/320` Vitest; verified live on roller `#5680` |
| `[x]` | **Phase 10D** — BLE IRT Admin / Config Service (`0xF0–0xF5`, Mag-ON, Servo, Diag) | `v2.3.0` + `irt_pwa` | ✅ Complete (`v2.3.0` released) | [phase-10d-ble-irt-admin-service.md](phases/phase-10d-ble-irt-admin-service.md) | 2-char vendor GATT service (`e8990001/0002/0003-efd1-41bf-408c-e54bbbc844c4`, `+6` attrs, `45` total, `0 B` advdata) tunneling 8 B IRT pages; `48,700 B` (`.bin`, `+3,364 B`), `768 B` free RAM (`-32 B`), `0` `__aeabi_d*`, buttonless `0xF0:0x64` DFU verified on `#5680` |
| `[x]` | **Phase 10E** — PWA Secondary BLE Power Meter Pairing (CPS `0x1818`) | `irt_pwa` | ✅ Complete *(zero firmware changes)* | [phase-10e-pwa-ble-power-meter.md](phases/phase-10e-pwa-ble-power-meter.md) | Second independent Web Bluetooth GATT link for external PM (`b32637ae`): `0x2A63` crank-rev cadence + pedal balance decode, optional `0x180F` battery, `RideView` + `CalibrationLabView` live PM/ΔW/cadence & CSV/JSONL logging |
| `[x]` | **Phase 11** — Negative `servo_offset` Support *(bundled into Phase 9)* | `v2.1.5` | ✅ Complete (Bundled into Phase 9) | [phase-11-negative-servo-offset.md](phases/phase-11-negative-servo-offset.md) | Shipped in **Phase 9 (`v2.1.5`)**: sign-extended Page `0xF2` codec (`irt_settings_codec.h`), PWM lower-bound clamp (`699 µs`) + fixed `2000` park, PWA `<= v2.1.4` fail-closed write/restore gates & model parity, `irt_cli` decode fix ([Audit](audits/phase-9-audit.md)) |
| `[ ]` | **Phase 12 (Future)** — Hosted Calibration Analysis API | TBD | 💡 Idea | [phase-12-hosted-calibration-api.md](phases/phase-12-hosted-calibration-api.md) | Wrap `irt-cli[analysis]` (`irt_cli.model`, formerly `python/model_v2/`) as a REST API (e.g., Cloud Run) callable from the PWA |
| `[x]` | **Phase 13A** — Legacy Small Magnet (17×10 mm) Provisional Support | `v2.4.0` | ✅ Complete (Audited `PASS`) | [phase-13-small-magnet-support.md](phases/phase-13-small-magnet-support.md) | `mag_spec_t` Option A peak stop (`900u`, 29-pt LUT `58 B`, cold `v_pk0=8.458 m/s`, `2230 ms` RK4 hint), `0xF5` Byte 7 + `0xF0:0x67:0x21` (`33u`, ANT+ & BLE Admin), `resistance_pct_get()` `200u` clamp, dual-transport PWA/CLI (`d9bc6eba`); `49,032 B` (`+332 B`, `768 B` free RAM, `0` `__aeabi_d*`), `150/150` CuTest, `339/339` Vitest, `56/56` pytest; live smoke test passed on `CE:77:86:CE:D0:FD` |
| `[x]` | **Phase 13B** — 17×10 mm Calibration Sweep & Final LUT Refit | Hardware | ✅ Complete *(stitched 102-hold fit locked)* | [phase-13-small-magnet-support.md](phases/phase-13-small-magnet-support.md#135-sub-phase-breakdown-breaking-the-chicken-and-egg-dependency) | Sweep 1 (`900..1500`, `10–30 mph`, `59` holds) + Sweep 2 (`800..1100` unclamped, `43` holds, BLE + `4 Hz` ANT+ `-0.12 W` agreement) proved zero droop to `x_peak = 800u` (`+6.1%` over `900`), locking 33-pt `MAG_LUT_SMALL_A10`, `v_pk0 = 9.377 m/s`, `1630 ms` Mag-ON target (`2.65 W` phys / `5.14 W` flash-`K` RMSE; `4.86 W` out-of-sample 84-min ride; `k_gap = 1.007` 2-band recovery) ([Sweep Analysis](research/phase-13b-small-mag-sweep-analysis.md)) |
| `[x]` | **Phase 13C** — Small-Magnet Final Constants & Release | `v2.6.1` | ✅ Complete (`v2.6.1` released & smoke-tested) | [phase-13-small-magnet-support.md](phases/phase-13-small-magnet-support.md#135-sub-phase-breakdown-breaking-the-chicken-and-egg-dependency) | Data-only swap of locked 13B 33-pt LUT (`800..1600`, `900` clamp removed, `v_pk0 = 9.377 m/s`, `1630 ms` Mag-ON target) across firmware/PWA/CLI + `SpinDownCalibrationCard` `<= 1725 ms` threshold; `51,056 B` (`+0 B`, `760 B` free RAM `+0 B`, `0` `__aeabi_d*`), `173/173` CuTest, `379/379` Vitest, `73/73` pytest; live ANT+/BLE smoke test + `--test-dfu-trigger` passed on `CE:77:86:CE:D0:FD` & GitHub Pages synced ([Sweep Analysis](research/phase-13b-small-mag-sweep-analysis.md)) |
| `[ ]` | **Phase 14** — Single-Source Docs, Deep-Linking & Mono-Repo CI | Post-`v2.1.4` | 📝 Planned | [phase-14-single-source-docs-and-ci.md](phases/phase-14-single-source-docs-and-ci.md) | Extract `docs/reference/{settings,model_params}.json`, `scripts/gen-docs.mjs` → `docs/settings-reference.md`, PWA `#settings`/`#model` deep links, doc links, `.github/workflows/ci.yml`, and web-sized hardware photos *(promoted from Phase 7)* |
| `[x]` | **Phase 15** — Battery Low-LED Latch Fix, Servo-Aware Sampling & Page `0x52` Sync | `v2.5.1` | ✅ Complete (`v2.5.1` released; Audited `PASS`) | [phase-15-battery-led-and-page52-sync.md](phases/phase-15-battery-led-and-page52-sync.md) | Small hysteresis (`<= 7300` / `>= 7350 mV`) inside `battery_status()`, gated `LED_POWER_ON` recovery + 8 override clears, boot ADC before `resistance_init()`, 4 Hz `pwm_is_moving()` deferral (40-tick cap), ANT+ `0x52` on-demand (`fec_req_queue.c` + `ant_fec.c`); `50,600 B` (`+244 B`, `760 B` free RAM `+0 B`, `0` `__aeabi_d*`), `166/166` CuTest; live `#5680` smoke test + `Req 0x52` (`750 ms`) passed ([Slice 01](audits/AUDIT_phase-15-battery-led-and-page52-sync_slice-01.md), [Slice 02](audits/AUDIT_phase-15-battery-led-and-page52-sync_slice-02.md)) |
| `[x]` | **Phase 16** — Spin-Down Freewheel-Triggered Mag-ON, Split Targets & Stability Floor | `v2.6.0` | ✅ Complete (`v2.6.0` released; Audited `PASS`) | [phase-16-spindown-freewheel-and-window.md](phases/phase-16-spindown-freewheel-and-window.md) | Split targets (`25.0 mph` Mag-OFF `10.0 → 4.0 m/s` `4250 ms` zero FTMS/FE-C break & old-PWA safe; `27.0 mph` proprietary Mag-ON `0xF0:0x68` `8.0 → 4.0 m/s` 2-band `1140`/`1380 ms` `15%` consistency), freewheel trigger (`dv/dt ≤ -0.55 m/s²`, 2 ticks), `3`-tick settle, `dv/dt > -0.25 m/s²` re-pedal abort, immediate servo park, edge-triggered BLE Admin `0x02`, PWA/CLI v2.6.0 sync; `51,056 B` (`+456 B`, `760 B` free RAM `+0 B`, `0` `__aeabi_d*`), `173/173` CuTest, `367/367` Vitest, `73/73` pytest |
| `[x]` | **Phase 17** — Configurable ANT+ Auxiliary Channels (Bike Speed & Remote Control) | `v2.5.0` | ✅ Complete (`v2.5.0` released; Audited `PASS`) | [phase-17-configurable-ant-channels.md](phases/phase-17-configurable-ant-channels.md) | Toggle `ANT_SP_TX_CHANNEL` (Ch 3) & `ANT_CTRL_CHANNEL` (Ch 2) via `0xF0:0x67:0x22` + `user_profile_t.settings` bits 2 & 6 (108 B ABI intact), `irt_ant_channels.h` async close/open FSM, `irt channels` CLI & PWA toggles/backup gate (`>= 2.5.0`); `50,356 B` (`+872 B`, `760 B` free RAM, `0` `__aeabi_d*`), `155/155` CuTest, `73/73` pytest, `355/355` Vitest; live `#5680` verified: `0` `d075` drops & `Rayleigh Z=0.0` (early Phase A `0.83%`, BLE ON `1.57%`) |
| `[x]` | **Phase 18** — Global Firmware Pause/Resume Lockout, Remote Pause/Reset & Mode-Aware Arrows | `v2.9.0` | ✅ Complete (`v2.9.0` released & smoke-tested) | [phase-18-firmware-pause-park-and-restore.md](phases/phase-18-firmware-pause-park-and-restore.md) | Unified global pause (`0x08:0x02`, `0xF0:0x67:0x24`, remote Middle) parks immediately to `2000` and ignores ERG/SIM/Basic/Standard/servo/Up-Down until Resume/Reset; 2nd remote Middle press = Reset; Long-Hold Middle = Basic `%`; Up/Down steps Basic `%`, Standard, ERG, and SIM grade; Stop/Reset/Spin-down clear pause; `0x2ADA` subscribe pushes initial Paused state; `51,784 B` (`880 B` free RAM, `0` `__aeabi_d*`), `199/199` CuTest, `406/406` Vitest, `59` pytest |
| `[ ]` | **Phase 19 (Optional)** — Cycling Dynamics & Gear Insights | `irt_pwa` (19A); FW later | 💡 Idea *(nice-to-have)* | [phase-19-optional-cycling-dynamics-enhancements.md](phases/phase-19-optional-cycling-dynamics-enhancements.md) | Ranked by usefulness × ease: **19A** PWA-only real gear ratio / gear ID / shift & time-in-gear stats (speed × crank cadence, self-calibrated `C_wheel`, ~1 s shift latency) recommended first; later 19B opt-in accel + flywheel-tick capture stream → 19C roller stability score, 19D seated/standing, 19E pedal smoothness (PCB floats with frame ✅); 19F shift feed-forward dropped in favor of a future flywheel-only fast-ERG loop; prerequisite: external cadence source (BLE PM; optional CSC `0x1816`); Zwift virtual shifting out of scope ([Research](research/cycling-dynamics-and-gear-detection.md)) |
| `[ ]` | **Phase 20** — ERG ↔ Power-Meter Model Convergence & Fast Flywheel ERG | `irt_firmware` · `irt_pwa` · `irt_cli` | 📝 Planned *(20.0 ride logging starts now — no code)* | [phase-20-erg-pm-convergence.md](phases/phase-20-erg-pm-convergence.md) | Bold goal: PM reading on the ERG target as fast/close as rider stochasticity allows. Flywheel = fast sensor, PM = slow truth tuning a persisted per-PM θ (replaces the RAM-only scalar `m_pm_offset_watts`, which can't fit the zone-dependent bias). P0: log `v2.9.0` baseline rides (ANT mode + PM recorded) + offline replay/baseline (`irt_cli`); P1: PWA metadata + `erg_characterization` workout, FW diag pages `0xF6`/`0xF7`, per-tick flywheel capture (shared with 19B), hypothesis analyses H1–H11; P2: digital twin + structured RLS θ; P3: fast 4 Hz flywheel inner loop (stroke-sync averaging gated on H1). Targets: T5 settle ≤ 3 s, 3 s RMSE ≤ 4 W, ≥ 80% within ±5 W ([Research](research/erg-pm-model-convergence.md)) |
| `[ ]` | **Phase 21** — Raspberry Pi 1 Model B HIL Ride-Replay Rig (Optical Ticks + Synced ANT+ PM) | `irt_cli` (`hil`) · Bench Pi 1B | 📝 Planned | [phase-21-pi1b-hil-ride-replay.md](phases/phase-21-pi1b-hil-ride-replay.md) | Headless Pi 1B (`armhf`, rev-independent 26-pin `GPIO 17`/`18`) running **Python 3 + `pigpiod` DMA + `openant`** (chosen over Go: DMA & ANT+ stick crystal already handle real-time pacing, reuses `irt_cli` & `openant`). Replays `.jsonl` (ANT/BLE) & `.csv` logs in sync: open-drain `PIN_FLYWHEEL` ticks (`Schottky` diode, double-buffered `wave_chain`) + single-stick dual-channel ANT+ (Ch 0 TX Bike Power `0x0B` @ `4.00 Hz` + optional Ch 1 RX FE-C `0x11`) + optional `PIN_SERVO_SIGNAL` PWM capture (`±1–5 µs`); zero firmware changes ([Assessment](research/flywheel-tick-hil-simulator-assessment.md)) |

---

## Locked Physics Parameters (Reference)

- **Base drag:** `K_drag = 0.015728` N·s²/m², `F_rr = 15.018` N (field-calibrated per tire/bike in Phase 6)
- **Effective rotational inertia:** `ROLLER_INERTIA_KG = 11.2f` kg (fixed hardware constant)
- **Eddy-current curve (Pure Smythe `α = 1.0`):**
  - **Large (30 mm):** `v_pk0 = 7.195` m/s (`16.09 mph`), 33-point monotonic `uint16_t` LUT `MAG_LUT_A10[33]` (`800..1600`, step `25`, `5997..0` ×10), Mag-ON `1100` target `1140 ms`
  - **Small (17×10 mm, `v2.9.2`):** `v_pk0 = 9.790` m/s (`21.90 mph`), 33-point monotonic `uint16_t` LUT `MAG_LUT_SMALL_A10[33]` (`800..1600`, step `25`, `5245..0` ×10, zero inner-rim droop to `800`), Mag-ON `1100` target `1670 ms`
- **Per-unit calibration:** Multiplicative `k_gap` (default `1.00`) paired with mechanical `servo_offset` (`ACTUAL_SERVO_POS`)
- **Virtual drum thermal ODE:** `C_drum = 2383.0f` J/K, `h0 = 1.14f` W/K, `h1 = 0.504f` W/(K·m/s), `alpha_Al = 0.0040f` /K

---

## Interactive Guides & Reference (PWA — Single Source of Truth)

To avoid duplicating calibration/settings documentation and interactive model logic across Markdown and code, the canonical interactive references live in the PWA (usable in any browser with no hardware attached):

- **Live PWA:** [https://delormej.github.io/irt/](https://delormej.github.io/irt/) *(enable GitHub Pages on `delormej/irt` once pushed; previously `delormej.github.io/irt-pwa/`)*
  - **Settings Reference** (calibration fields, FE-C pages, flash/ABI semantics, tuning guidance) — source: `pwa/src/components/SettingsReferenceCard.tsx`
  - **Model Explorer** (interactive servo-position, speed, eddy-current, inertia & thermal curves) — source: `pwa/src/components/ServoModelExplorerView.tsx` & `pwa/src/model/magnetServoModel.ts` (design notes: [magnet-servo-model-explorer.md](research/magnet-servo-model-explorer.md))

---

## Audits & Research Reports

- **Audits:**
  - [Phase 3 Audit Report](audits/phase-3-audit.md)
  - [Phase 8 Audit Report](audits/phase-8-audit.md)
  - [Phase 9 Audit Report](audits/phase-9-audit.md)
  - [Phase 10A Audit Report](audits/phase-10-audit.md)
  - [Phase 10B Audit Report](audits/phase-10b-audit.md)
- **Research & Explorations:**
  - [Eddy-Current Power Model Report](research/eddy-current-power-model-report.md)
  - [Historical 2014 Corpus Validation Report](research/historical-2014-corpus-validation-report.md)
  - [Magnet Servo Model Explorer](research/magnet-servo-model-explorer.md)
  - [nRF51 SoftDevice (S310) Update Assessment](research/nrf51-softdevice-s310-update-assessment.md)
  - [PWA JSON & Standard Workout Player Plan](research/pwa-workout-player.md)
  - [Phase 5 On-Bike Verification Ride Report (`v2.0.2`)](research/v2-0-2-verification-ride-report.md)
  - [Phase 13B Pre-Sweep Small-Magnet Ride Analysis (`v2.4.0`)](research/phase-13b-small-mag-ride-analysis.md)
  - [Phase 13B Small-Magnet Sweep Analysis (`v2.6.0`)](research/phase-13b-small-mag-sweep-analysis.md)
  - [Phase 13D Small-Magnet Dec 29 Validation & Refit (`v2.9.2`)](research/phase-13d-small-mag-dec29-validation-and-refit.md)
  - [Cycling Dynamics, Gear Detection & Shift Signals (Phase 19 research)](research/cycling-dynamics-and-gear-detection.md)
  - [ERG ↔ Power-Meter Model Convergence (Phase 20 research)](research/erg-pm-model-convergence.md)
  - [Flywheel Tick HIL Simulator Assessment (Phase 21 research)](research/flywheel-tick-hil-simulator-assessment.md)
