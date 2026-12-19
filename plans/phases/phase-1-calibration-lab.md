# Phase 1 — Guided Calibration Lab & Labeled Data Logger in `irt_pwa`

**Status:** ✅ Complete  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Component:** `irt_pwa`

---

**Goal:** Enable repeatable, hands-free on-bike data collection with automatic servo positioning, on-screen rider instructions, live speed/target guidance, and clean labeled export (both `.jsonl` marker events and analysis-ready `.csv`).

## Step 1.1 — Protocol Engine (`src/calibration/protocols.ts`)
Define 4 independently runnable, structured test protocols:
1. **Coastdowns (`coastdown`, ~3 min):**
   - 3× spin up to $\ge 25\text{ mph}$ (`11.2 m/s`) $\rightarrow$ "STOP PEDALING & COAST" down to $\le 5\text{ mph}$ (`2.2 m/s`) with magnet parked OFF (`2000`).
   - 2× spin up to $\ge 25\text{ mph}$ $\rightarrow$ coast down to $\le 5\text{ mph}$ with magnet locked at `1100`.
   - *Purpose:* Directly measures $P_{\text{base}}(v)$ and effective rotational mass $M_{\text{eff}}$.
2. **Speed Sweep (`speed_sweep`, ~8 min):**
   - Auto-commands servo to `1300`, `1100`, `900` (and optional `1450` low-resistance check).
   - At each position, guides 20 s steady-state holds at **6, 10, 15, 20, 25, and 30 mph** (with skip button if a speed/position combo is too hard).
   - *Purpose:* Measures $v_{\text{pk}}$, high-speed rollover exponent $\alpha$, and the 1D engagement LUT $A(x)$.
3. **Sprints & Stops (`sprints`, ~2 min):**
   - Locks servo at `1100`.
   - 3× cycles of: 15 s steady (~15 mph) $\rightarrow$ 5 s hard sprint surge $\rightarrow$ abrupt "STOP PEDALING" coast for 10 s.
   - *Purpose:* Validates $P_{\text{accel}}$ magnitude and tunes velocity smoothing window.
4. **Thermal Heat-Soak (`thermal_soak`, ~15–20 min):**
   - Cold-drum start; locks servo at `1050` (user-adjustable).
   - Guides 15–20 min steady hold at ~20 mph (~220–260 W), followed by 3 min low-effort cool-down at `2000`.
   - *Purpose:* Quantifies real drum thermal drift %, correlates PCB temperature sensor lag, and fits $C_{\text{drum}}$ and convective cooling $(h_0, h_1)$.

## Step 1.2 — Session State Machine & Labeled CSV Export (`src/calibration/calibrationSession.ts`)
- Implement a deterministic state machine that:
  - Auto-sends `setServoPosition(targetServo)` when entering each step.
  - Supports automatic speed-triggered transitions (e.g. spin-up reaches `>= 25 mph` $\rightarrow$ prompt "STOP PEDALING"; coastdown reaches `<= 5 mph` $\rightarrow$ step complete) AND manual Next / Skip / Repeat / Abort controls.
  - Samples synchronized telemetry rows at ~2–4 Hz (on trainer/PM updates):
    `timestamp_ms, elapsed_s, protocol_id, step_id, phase, target_servo, actual_servo, flywheel_ticks, roller_speed_mps, roller_speed_mph, roller_watts, pm_watts, pm_cadence, pcb_temp_c`
  - Emits phase marker notes into the existing `AntSessionRecorder` (if recording) AND provides one-click **Download CSV** at any time / on completion.

## Step 1.3 — Calibration Lab UI Tab (`src/components/CalibrationLabView.tsx` & `src/App.tsx`)
- Add a third top-level tab (`Bench` | `Ride` | `Calibration Lab`) in `App.tsx` (with Wake Lock active during `Calibration Lab` just like `Ride`).
- Large, bike-readable on-screen instructions:
  - Current protocol & step progress bar
  - Big action banner (e.g. **SPIN UP TO 25 MPH**, **STOP PEDALING & COAST**, **HOLD 20 MPH — 14s**)
  - Live speed gauge vs. target band, live Trainer Watts vs. Reference PM Watts, Servo Position (target vs. actual), and PCB Temp (°C)
  - Connection readiness badges (Trainer connected, Reference Power Meter connected)
  - Controls: Start / Pause / Next Step / Skip / Abort / Download CSV.

## Step 1.4 — Unit Tests & Verification
- Add Vitest unit tests covering protocol definitions, state-machine auto-transitions (spin-up $\rightarrow$ coast $\rightarrow$ complete, timed holds), CSV formatting/escaping, and servo command emission.
- Verify `npm test` and `npm run build` pass cleanly in `irt_pwa`.
