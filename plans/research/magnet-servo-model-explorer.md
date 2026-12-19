# Magnet Servo Model Explorer — Implementation & Hardware Learnings

**Date:** 2026-12-17  
**Target App:** `irt_pwa` (`src/model/magnetServoModel.ts`, `src/components/ServoModelExplorerView.tsx`, `src/App.tsx`, `src/styles.css`, `src/components/m3/Icons.tsx`)  
**Firmware Reference:** `irt/firmware/emotion/libraries/magnet.c`, `magnet.h`, `power.c`, `resistance.c`, `simulation.c`, `user_profile.c`, `irt_common.h`

---

## 1. Goal

Add an approachable, interactive **Magnet Servo Model Explorer** page to `irt_pwa` so any rider or bench user can visually understand:
- How Inside Ride e-Motion rollers generate resistance (Base Drag + Eddy-Current Magnetic Braking).
- How the servo position (`800–2000`), speed, drum warmth, and calibration settings shape the power curve.
- How **Direct Servo / %**, **Target Power (ERG)**, and **Hill Climb (Sim)** modes translate rider inputs and calibration settings into servo commands.

---

## 2. What Was Built

### A. Pure Eddy v2 Firmware Math Module (`irt_pwa/src/model/magnetServoModel.ts`)
Mirrors the exact nRF51 Eddy v2 firmware constants and equations in TypeScript:
- **Servo range & standard levels (`user_profile.c`, `magnet.h`):**
  - `SERVO_MAX_RESISTANCE = 800` (full engagement), `SERVO_MIN_RESISTANCE = 1600` (zero magnetic drag threshold), `SERVO_PARKED_OFF = 2000` (parked dead-zone).
  - Default 7 standard levels: `[2000, 1300, 1200, 1100, 1000, 900, 800]`.
- **Base Resistance (`power.c`, `user_profile.c`):**
  - $P_{\text{base}}(v) = \max\bigl(0,\; (K_{\text{drag}}\, v^2 + F_{\text{rr}})\, v\bigr)$
  - Factory defaults: `DEFAULT_DRAG = 0.015728` ($\text{N}\cdot\text{s}^2/\text{m}^2$), `DEFAULT_RR = 15.018` ($\text{N}$).
- **33-Point Magnetic Amplitude LUT `A(x)` (`magnet.c`):**
  - `MAG_LUT_A10` across servo positions `800, 825, …, 1600` (scaled $\times 10$ for $0.1\text{ W}$ asymptote resolution, `599.7 W` at `800` down to `0.0 W` at `1600`), linearly interpolated via `eddyAOfX(userPos)`.
- **Multiplicative Gap Scale `k_gap` (`magnet.c`, `magnet.h`):**
  - `kGapFromOffset(gapOffset)`: `0` or `-1` (uninitialized flash sentinel) maps to `1.0`; otherwise `clamp(1 + gapOffset / 1000, 0.25, 2.50)`.
- **Thermal-Compensated Smythe Speed Factor & Virtual Drum ODE (`magnet.c`, `power.c`):**
  - $v_{\text{pk}}(\Delta T) = v_{\text{pk},0}\,(1 + \alpha_{\text{Al}}\,\Delta T)$ with `MAG_V_PK0_MPS = 7.195` m/s (~16.09 mph) and `MAG_ALPHA_AL = 0.004` /$^\circ\text{C}$.
  - Speed factor: $\frac{v^2}{v_{\text{pk}}(\Delta T)^2 + v^2}$.
  - Virtual drum thermal ODE: $C_{\text{drum}} = 2383.0\text{ J/K}$, $h_0 = 1.14\text{ W/K}$, $h_1 = 0.504\text{ W/(K}\cdot\text{m/s)}$, $\Delta T_{\max} = 120.0^\circ\text{C}$, simulated over 15 minutes in `simulateThermalWarmup()`.
- **Inverse Solver & Control Modes (`magnet.c`, `resistance.c`, `simulation.c`):**
  - `solveServoForMagWatts()` implements the exact 33-entry LUT inverse, returning `at_power`, `speed_too_low` (clamped at `800`), or `speed_too_high` (clamped at `1600`).
  - `actualServoPosition(userPos, servoOffset)` reproduces `resistance_position_set()` offset & `2000` ceiling logic.
  - `simulationTargetWatts()` implements wind (`simAeroC = 0.51`), rolling (`simCrr = 0.004`), and grade gravity (`totalWeightKg * 9.81 * (gradePct / 100)`) forces.
  - `evaluateOperatingPoint()` enforces `minAdjustSpeedMps` (default `4.0` m/s) safety retraction in ERG/Sim modes.

### B. Unit Tests (`irt_pwa/src/model/magnetServoModel.test.ts`)
Added 10 Vitest unit tests covering:
- Monotonic LUT interpolation and bounds (`800..2000`)
- Multiplicative `k_gap` scaling, clamping, and `-1` sentinel handling
- Smythe speed factor (`0.5` at `v_pk0 = 7.195 m/s`) and thermal `v_pk` shift
- Round-trip accuracy of `solveServoForMagWatts(v, magnetResistanceWatts(v, x))` within $\pm 1$ tick
- `speed_too_low` and `speed_too_high` boundary handling
- `servoOffset` trim and `2000` parked clamp
- Basic Resistance `%` mapping (`800–1600`)
- `minAdjustSpeedMps` safety cutoff in ERG mode
- Road-load `simulationTargetWatts()` and `baseResistanceWatts()`
- 15-minute `simulateThermalWarmup()` trajectory

### C. Interactive Explorer Page (`irt_pwa/src/components/ServoModelExplorerView.tsx`)
Designed for zero-hardware exploration *and* optional live-roller integration:
- **Unit & Hardware Controls:** `mph`/`kph` and `kg`/`lbs` toggles, **Reset Defaults**, **Load Roller Settings** (from `fecSettings`, `legacyCal`, `fecUserConfig`, `fecPowerAdjust` when connected), and optional **Live Roller** point overlay on the Power vs. Speed curve.
- **One-Tap Scenarios:** *Easy Spin (Mag Off)*, *Sweet Spot ERG (220 W)*, *6% Hill Climb (Sim)*, *Max Sprint (Servo 800)*, and *Hot Drum (+25°C)*.
- **Interactive Resistance Unit Diagram (`MagnetDrumSchematic`):** SVG schematic showing the spinning flywheel face, sweeping magnet armature (`2000 → 1600 → 800`), clipped eddy-current braking footprint, `servo_offset` (`user` vs. `actual`), `k_gap` readout, and stacked `Base Drag + Magnet Eddy = Total` power bar.
- **Mode & Ride Sliders:** Direct Servo (`800–2000`, `L0–L6` chips, Basic `%`), ERG (`50–600 W`), Hill Climb Sim (`-5%` to `+15%`), Wheel Speed, and Virtual Drum Warmth (`ΔT` `0–45°C`).
- **Three Interactive Curves (`ExplorerCurveCharts`) with hover crosshair:**
  1. **Power vs Speed:** Shaded Base Drag floor, Max Magnet ceiling (`800`), active curve, ERG/Sim target & `minAdjustSpeedMps` cutoff zone, and live/selected operating dots.
  2. **Magnet Curve `A(x)`:** `800–2000` curve showing the `1600–2000` parked dead-zone, clickable `L0–L6` pins, and `servo_offset` horizontal shift.
  3. **Speed & Heat:** Cold vs. warm Smythe S-curve (`v_pk`) plus a 15-minute thermal drift forecast.
- **Settings Tuning Lab & 4-Step Guide:** Interactive sliders with plain-English explanations for `ca_rr`, `ca_drag`, `gap_offset`, `servo_offset`, `total_weight_kg`, `min_adjust_speed`, `power_adjust_seconds`, `power_average_seconds`, and `servo_smoothing_steps`, plus an expandable exact-equations block.

### D. PWA Integration (`App.tsx`, `Icons.tsx`, `styles.css`)
- Added `InsightsIcon` in `src/components/m3/Icons.tsx`.
- Added the `explorer` (**Model Explorer** / **Model**) tab to `NAV_ITEMS`, navigation rail, mobile bottom nav bar, and view switcher in `src/App.tsx`.
- Added responsive Material 3 light/dark styles in `src/styles.css`.

---

## 3. Hardware Geometry Learnings (From Photos & Iteration)

Inspecting the hardware photos (`IMG_20150414_181524.jpg` and `IMG_20150601_150426.jpg`) and iterating on the diagram surfaced several critical physical truths that corrected our initial assumptions:

1. **Face-Sweep Overlap vs. Radial Air-Gap Motion:**
   - **Initial wrong assumption:** The diagram initially depicted a radial-gap drum brake where the servo swung the magnet *closer to / farther from* an outer cylindrical drum rim, changing the air-gap distance.
   - **Real hardware geometry:** In `IMG_20150601_150426.jpg`, the aluminum flywheel is on the left with its flat bottom face hovering just above the horizontal mounting plate, while the servo/electronics housing sits on standoffs to the right. In `IMG_20150414_181524.jpg`, a circular neodymium magnet sits on a short teardrop armature pivoted at the servo shaft, with pencil calibration marks (`800`, `1000`, `1150`) showing an angular arc.
   - The magnet sweeps **parallel to the flat face of the flywheel** at a **fixed axial air gap**.

2. **Why the Eddy v2 Equations Separate Cleanly:**
   - **Why `A(x)` is S-shaped:** At `2000` and `1600`, the round magnet disc sits clear of the flywheel rim (`0 W`). Sweeping from `1600 → 800` brings the circular magnet area onto the spinning aluminum face, ramping steeply through partial-to-full overlap (`1400 → 950`) and tapering as it completes overlap near `800`.
   - **Why `x` and `v` are separable ($k_{\text{gap}} \cdot A(x) \cdot f(v, \Delta T)$):** Because the axial air gap does not change with servo angle, changing `x` scales the engaged area/geometry `A(x)` without changing the gap-dependent Smythe cutoff speed $v_{\text{pk}}$.
   - **Why `gap_offset` (`k_gap`) is multiplicative:** Fixed assembly/shim differences (~1–2 mm) in that axial gap scale $B^2$ uniformly across all positions `x`.
   - **Why `servo_offset` shifts `x`:** Mechanical horn zeroing rotates the armature arc so `1600` lands right where the magnet disc clears the flywheel edge.

3. **Accurate Proportions & Travel Range in the Diagram:**
   - Relative to the flywheel (`fwR = 82`), the magnet disc is smaller (`magR = 18`, roughly $\sim 1/4$ of flywheel diameter) and the armature is much shorter (`armLen = 54`, pivoted close to the lower-right rim at `pivotX = 234, pivotY = 166`).
   - At `800` ("FULL"), the magnet does **not** swing high up toward the flywheel center/top; it only **just fully occludes inside the outer portion of the flywheel face** (`-152°`, compared to `-220°` off-rim at `1600` and `-250°` parked at `2000`).

4. **Honest 2D Diagram Design:**
   - Because `gap_offset` / `k_gap` acts along the depth axis perpendicular to the flywheel face (not directly visible in a flat 2D face view), embedding a miniature pseudo-3D side-profile box inside the 2D diagram was visually confusing.
   - Keeping the diagram cleanly focused on **Inside the Resistance Unit** (the 2D face-sweep overlap) while displaying `gap scale: k_gap` numerically in the readout card and explaining the fixed axial spacing in plain text made the visual far clearer.

---

## 4. Verification

After the final edit in `irt_pwa`:
- `npm test`: **10 test files passed, 93 tests passed** (including all 10 tests in `src/model/magnetServoModel.test.ts`).
- `npm run build`: `tsc -b && vite build` succeeded cleanly with 0 errors.
