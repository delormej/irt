# PWA JSON & Standard Workout Player Plan (`irt_pwa`)

**Status:** 📋 Planned (Reviewed — Updated with Shipped JSON Protocols & "Up Next" Hero Preview)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Component:** `irt_pwa` (`public/workouts/`, `src/calibration/`, `src/components/CalibrationLabView.tsx`, `src/App.tsx`, `vite.config.ts`)

---

## Goal & Motivation

Decouple ride/test definitions from `irt_pwa` TypeScript code so **any** ride — built-in calibration suites, 15-minute `v2.0.2` sanity checks, 42-minute Phase 5.2 verification rides, PM-paired ERG hunting tests, Phase 6 spin-downs, or everyday TrainingPeaks / Intervals.icu workouts — is loaded from data files and played back hands-free without modifying or redeploying TypeScript protocol builders.

The existing playback engine in `irt_pwa/src/calibration/calibrationSession.ts` (4 Hz synchronized telemetry CSV, ANT+ `.jsonl` markers, voice cues, automatic servo/ERG switching, and RAM-only roller PM pass-through disable/restore) is already data-driven. Adding a thin import/validation layer and migrating the 6 existing built-in calibration protocols into shipped `irt-workout/v1` `.json` files turns it into a single, unified workout & calibration player.

---

## Unified Playback Architecture

```text
  public/workouts/*.json (shipped calibration & verification suites) ──┐
  Imported .json  (irt-workout/v1 — servo, coastdowns, ERG, SIM)     ──┼──▶ parseWorkoutFile(text, filename, { ftpW })
  Imported .zwo   (Zwift XML — TrainingPeaks, Intervals.icu, Zwift)  ──┤            │
  Imported .mrc   (%FTP text — TrainingPeaks, Intervals.icu)         ──┤            ▼
  Imported .erg   (Watts text — TrainingPeaks, Intervals.icu)        ──┘  CalibrationProtocol (single internal model)
                                                                                    │
                                                                                    ▼
                                                                          CalibrationSession Player
                                                                          (4 Hz CSV + .jsonl + Voice + Hero "Up Next")
```

- **Zero external dependencies (and Node Vitest compatible):**
  - `.json` uses `JSON.parse`.
  - `.zwo` uses a lightweight (~60-line) pure-TypeScript XML tag/attribute parser rather than browser-only `DOMParser`. This runs identically in the browser and in `vitest` (`environment: 'node'` in `vite.config.ts`) with zero extra devDependencies, and gracefully tolerates real-world Zwift/TrainingPeaks quirks (mixed-case `<TextEvent>`/`<textevent>`, unescaped `&` in workout names/descriptions).
  - `.mrc`/`.erg` uses a ~60-line text parser.
- **Single FTP setting with live re-scaling:** A persistent **FTP (W)** input (saved in `localStorage`, default `250 W`) converts `%FTP` values in `.zwo` and `.mrc` files into exact ERG watts. Custom imported workouts persist their original raw source text + filename/format in `localStorage` so changing FTP re-parses and re-scales `%FTP` workouts automatically without precision loss.
- **Native linear ERG ramps (`targetPowerEndW`):** Rather than exploding a 10-minute `<Warmup>` or `.mrc` ramp into dozens of tiny steps in the UI list, `CalibrationStep` adds an optional `targetPowerEndW?: number`. During `tickSession()`, ramped ERG steps linearly interpolate `targetPowerW → targetPowerEndW`, emit `ergCommand` only when the rounded target changes by `>= 2 W` (throttled to at most once every `3–5 s` so ANT+ stays quiet and smooth), and expose the live interpolated target watts for the hero badge, `powerBandStatus`, live telemetry tile, and CSV logging.

---

## Shipped Built-In Calibration & Reference Files (`public/workouts/`)

All 6 existing calibration protocols — plus the 2 new `v2.0.2` reference rides — are shipped as standalone `irt-workout/v1` `.json` files in `public/workouts/` indexed by `public/workouts/manifest.json` (matching the existing `public/firmware/manifest.json` pattern):

```text
public/workouts/
  manifest.json                  # Ordered catalog of shipped workouts (id, path, category)
  full_suite.json                # Full Calibration Suite (Hands-Free)
  verification_ride.json         # Phase 5.2 Mixed Verification Ride
  v2_0_2_quick_verify.json       # 15-Minute Standalone v2.0.2 Check
  erg_pm_paired_check.json       # 6-Minute PM-Paired ERG Hunting Test
  thermal_soak.json              # Thermal Heat-Soak (Drum Drift)
  coastdown.json                 # Coastdowns (Base Curve & Inertia)
  speed_sweep.json               # Speed Sweep (Eddy Curve & LUT)
  sprints.json                   # Sprints & Stops (Inertia & Smoothing)
```

- **Offline PWA support:** Add `'workouts/*.json'` to `VitePWA`'s `includeAssets` (or `workbox.globPatterns`) in `vite.config.ts` so every shipped protocol file is precached by the service worker and works 100% offline.
- **Dogfoods the schema:** Built-in workouts pass through the exact same `parseWorkoutJson()` and `validateWorkout()` pipeline as user-imported JSON files — zero duplicated TypeScript step builders, and every shipped file is directly inspectable/downloadable as a real JSON template.
- **Plain static JSON definitions (no pre-ride `params` form in the PWA):**
  - Every calibration/verification protocol defines its concrete steps directly in its `.json` file (e.g., 5 min Mag-OFF tire warm-up, 15 min thermal soak at servo 1150 / 15 mph, speed sweep holds across 1300/1100/900). Riders who want custom durations or servo targets can export any protocol as `.json`, edit the static steps, and re-import it. Regular workouts (`.zwo`, `.mrc`, `.erg`, `erg_pm_paired_check.json`, or custom JSON rides) simply define their own steps with zero calibration-only controls in the UI.

### New Shipped `v2.0.2` Reference Workouts

#### A. `v2_0_2_quick_verify.json` — 15-Minute Standalone `v2.0.2` Check
- `0:00–5:00` (**5 min**): Mag-OFF Tire Warm-Up (`servo = 2000`, `15 mph`) — stabilizes tire `Crr`, checks live `pcb_temp_c` at `t = 0`, keeps drum cold.
- `5:00–7:00` (**2 min**): Steady Mid-Speed Check (`servo = 1200`, `16 mph`, ~215 W) — standalone accuracy + starts heating drum.
- `7:00–11:00` (**4 min**): ERG Steps (`160 W` × 90 s → `230 W` × 90 s → `140 W` × 60 s) — verifies smooth ERG hold & step-down recovery.
- `11:00–13:00` (**2 min**): 2 × Sprint & Abrupt Coastdown (`20 s` lead-in @ `1250` / `18 mph` → `10 s` 30+ mph sprint → `15 s` abrupt coast to `0 W` → `15 s` recovery @ `2000`).
- `13:00–15:00` (**2 min**): Late Steady/Temp Check (`60 s` @ `servo = 1200`, `16 mph`) + Easy Cool-Down (`60 s` @ `2000`, `12 mph`).
- **Defaults:** `standaloneRollerPm: true`, `autoRecordAntLog: true`.

#### B. `erg_pm_paired_check.json` — 6-Minute PM-Paired ERG Hunting Test
- Tests `v2.0.2`'s time-windowed `ant_bp_avg_power_window()` + `speed_window_stats()` fix directly with PM paired:
  - `150 W` (90 s) → `220 W` (90 s) → `275 W` (90 s) → `140 W` (90 s)
  - **Defaults:** `standaloneRollerPm: false`, `autoRecordAntLog: true` (no tire warm-up step — run right after the 15-min check while warm).

---

## Format Support Specification

### 1. Native Roller Format: `irt-workout/v1` (`.json`)
Supports everything standard cycling formats do **plus** roller-specific calibration primitives that `.zwo`/`.mrc`/`.erg` cannot express:
- **Control modes (mutually exclusive per step):**
  - `targetServo` (`800..2000` — manual magnet position / parked OFF `2000`)
  - `targetPowerW` (`0..1500 W`, with optional `targetPowerEndW` for linear ERG ramps and `powerToleranceW`)
  - `targetGradePct` (`-10..15%` — FE-C Track Resistance / SIM mode, via `ant.setTrackResistance`)
  - `targetBasicPct` (`0..100%` — FE-C Basic Resistance, via `ant.setBasicResistance`)
- **Optional cadence target:**
  - `targetCadenceRpm` (`30..180 rpm` — guidance badge compared against live PM or trainer cadence)
- **Auto-advance triggers:**
  - `durationSec` (timed step — `hold`, `erg`, `sprint`, `rest`, `cooldown`, timed `coastdown`)
  - `targetMinSpeedMph` (`spinup` threshold)
  - `targetMaxSpeedMph` (`coastdown` threshold)
- **Block repeats (`repeat`):**
  - `{ "repeat": 3, "idPrefix": "sprint", "steps": [...] }` expanded into linear `CalibrationStep[]` on load with `{{i}}` / `{{n}}` placeholder substitution in `title` and `instruction`.
- **Workout-level `defaults`:**
  - `standaloneRollerPm?: boolean` (explicitly set on every shipped protocol so switching between PM-paired ERG tests and standalone calibration suites automatically restores the intended setting — still manually overridable in the UI)
  - `autoRecordAntLog?: boolean`
- **Timed cues (optional per step):**
  - `cues?: Array<{ offsetSec: number; text: string }>` (displayed in the hero sub-banner and spoken via voice cues when `stepElapsedSec` crosses `offsetSec`).

### 2. Zwift XML Format (`.zwo` — TrainingPeaks & Intervals.icu)
- Parses `<workout_file>` metadata (`<name>`, `<description>`, `<author>`).
- Maps `<workout>` children (case-insensitively):
  - `<SteadyState Duration Power [PowerLow] [Cadence]>` → `phase: 'erg'`, `targetPowerW = round((Power ?? PowerLow) * ftpW)`
  - `<Warmup Duration PowerLow PowerHigh [Cadence]>` → `phase: 'erg'`, ERG ramp `min(PowerLow, PowerHigh) → max(PowerLow, PowerHigh)` scaled by `ftpW`
  - `<Cooldown Duration PowerLow PowerHigh [Cadence]>` → `phase: 'cooldown'`, ERG ramp `max(PowerLow, PowerHigh) → min(PowerLow, PowerHigh)` scaled by `ftpW` (normalizes both Zwift and Intervals.icu conventions so cooldowns always ramp downward)
  - `<Ramp Duration PowerLow PowerHigh [Cadence]>` → `phase: 'erg'`, ERG ramp `PowerLow → PowerHigh` preserving authored direction
  - `<IntervalsT Repeat OnDuration OffDuration OnPower OffPower [Cadence] [CadenceResting]>` → expands `Repeat` pairs of `On` (`phase: 'erg'` or `'sprint'` if `OnPower >= 1.25`) + `Off` (`phase: 'rest'`)
  - `<FreeRide Duration [Cadence]>` → `phase: 'hold'`, `targetServo: 2000` (magnet parked, free spin)
  - `<textevent timeoffset message>` → populates `step.cues` (hero banner + voice cues!)
- Sets `defaults.standaloneRollerPm = false` (riders usually want PM-paired ERG during normal workouts; `.zwo` files define their own `<Warmup>` block directly).

### 3. PerfPRO / Computrainer Text Formats (`.mrc` & `.erg` — TrainingPeaks & Intervals.icu)
- Parses `[COURSE HEADER]` (`DESCRIPTION`, `FILE NAME`, `MINUTES PERCENT` vs `MINUTES WATTS`, optional `FTP`).
- Parses `[COURSE DATA]` pairs `(t_min, value)`:
  - Consecutive rows `(t0, p0)` → `(t1, p1)` with `t1 > t0` become steps (`durationSec = round((t1 - t0) * 60)`).
  - Equal `p0 == p1` → steady ERG step; `p0 != p1` → ramped ERG step (`targetPowerW → targetPowerEndW`).
  - Zero-duration vertical transitions (`t1 == t0`) simply update the start power of the next interval (standard `.mrc`/`.erg` step-change convention).
  - `.mrc` scales `%FTP` by `ftpW / 100`; `.erg` uses absolute watts directly.
- Parses optional `[COURSE TEXT]` entries (`seconds<tab>message[<tab>duration]`), converting workout-global seconds into step-relative `offsetSec` attached to the matching step's `cues`.
- Sets `defaults.standaloneRollerPm = false`.

---

## UX & Persistence Plan (`CalibrationLabView.tsx`)

1. **Protocol Selector Header:**
   - **Import Workout** button accepting `.json`, `.zwo`, `.mrc`, `.erg` (plus drag-and-drop onto the protocol card grid).
   - **Export JSON** button on the currently selected protocol (downloads any shipped or imported workout as an `irt-workout/v1` `.json` file ready for editing/sharing).
   - Compact **FTP (W)** numeric input (persisted in `localStorage`, used to scale `.zwo`/`.mrc` workouts live).
2. **Shipped & Custom Workout Cards:**
   - Shipped JSON protocols loaded from `public/workouts/manifest.json` are shown first in their curated order, preserving all 6 existing calibration options plus the 2 `v2.0.2` check workouts.
   - Imported custom workouts are saved in `localStorage` (`irt_pwa_custom_workouts_v1`, storing raw source + format + metadata) so they survive reloads and re-scale when FTP changes.
   - Displayed alongside shipped cards with a **Custom** badge (and format tag `JSON` / `ZWO` / `MRC` / `ERG`) plus a delete button.
   - Inline validation error banner if an imported file has malformed XML/JSON or out-of-range values (`targetServo` outside `800..2000`, `targetPowerW` outside `0..1500`, `targetGradePct` outside `-10..15`, `targetBasicPct` outside `0..100`, missing step trigger, etc.).
3. **Workout Defaults Application:**
   - Selecting a workout applies its explicit `defaults` to the **Standalone Roller** and **Auto-Record `.jsonl`** toggles (while still letting the rider flip either toggle before clicking Start).
   - Generalize the `Auto-Record .jsonl` reminder banner to trigger whenever `selectedProtocol.defaults?.autoRecordAntLog && !recording && !autoRecordAntLog` (rather than hardcoding `verification_ride`).
4. **Always-Visible "Up Next" Preview in the Hero Tile:**
   - Dock a high-contrast **"Up Next" footer strip** inside the bottom of the `.md-cal-hero` tile (separated by a subtle divider, readable at bike distance on both phone portrait and desktop/tablet landscape without crowding the active instruction):
     - **Active / Paused / Idle (when another step follows):**
       - Displays `UP NEXT` (switching to an emphasized highlight + `IN 0:08` countdown accent during the final `10 s` of a timed step so surges, sprints, and abrupt coastdowns never catch the rider off guard).
       - Color-coded **phase pill** (`SPRINT`, `COASTDOWN`, `ERG`, `HOLD`, `SPIN-UP`, `REST`, `COOLDOWN`) matching the hero phase palette so the rider sees what type of effort is coming at a glance.
       - Next step **title & concise action** (e.g., `Sprint 1/3 · 30+ mph Surge — HARD SPRINT! HIT 30–35 MPH`) plus **target & duration/trigger summary** (e.g., `ERG 230 W · 01:30`, `ERG 110→210 W · 10:00`, `Servo 1250 · 00:10`, `Servo 2000 · ≥25 mph`, `Grade +4.0% · 02:00`, `95 rpm`).
     - **Final step:** Displays `UP NEXT · FINISH — Protocol Complete · Magnet Parked (2000)` so the rider knows they are on the last interval.
     - **Optional 5 s Voice Heads-Up:** When Voice Cues are enabled and a timed step (`>= 15 s`) crosses `5 s` remaining, optionally speak a brief heads-up (`"Next in 5 seconds: Stop pedaling and coast"`) so hands-free riders are ready even without looking at the screen.
5. **Live Ramp, Cadence & Cue Display:**
   - Ramped ERG steps show the current interpolated target (`ERG 145 W (110→210 W)`) in the hero badge, live telemetry card, and `powerBandStatus` evaluation, and show `ERG 110→210 W · 10:00` in the step schedule.
   - Steps with `targetCadenceRpm` show a cadence badge (`Target 95 rpm · Now 92 rpm`) in the hero target row.
   - Timed `<TextEvent>` / `cues` appear in the hero sub-line and speak via Voice Cues when triggered.
   - Fix existing voice cue check in `CalibrationLabView.tsx` (`'calibration_step_repeat'` vs `'calibration_repeat'`) so repeating a step also speaks its instruction.

---

## Playback & Telemetry Engine Details (`calibrationSession.ts`)

- **Unified command deduplication:** Track `lastCommand: { mode: 'servo' | 'erg' | 'grade' | 'basic'; value: number } | null` (alongside `lastCommandedServo` / `lastCommandedPowerW` for compatibility) so switching across any combination of modes (e.g. `Servo 1200 → Grade 3% → Servo 1200` or `ERG ramp ending at 210 W → steady 210 W`) always sends the right ANT+ command and avoids redundant traffic.
- **Interpolated ERG target in state & CSV:** Expose `getEffectiveTargetPowerW(step, stepElapsedSec)` so UI badges, ramp throttling, and CSV logging all agree on the exact target watts at every 4 Hz tick. Append `target_power_w` (blank for non-ERG steps) to the end of `CALIBRATION_CSV_COLUMNS` so ERG/ramp verification CSVs record the commanded wattage without breaking column indices of existing columns.
- **Filename sanitization:** Sanitize custom `protocolId` in `formatCalibrationCsvFilename()` (lowercase alphanumeric + `_`/`-`, capped length) so arbitrary filenames never produce invalid downloads.

---

## Implementation Checklist (`irt_pwa`)

1. **`public/workouts/` & `vite.config.ts`**
   - Add `manifest.json` and the 8 shipped `irt-workout/v1` `.json` files: `full_suite.json`, `verification_ride.json`, `v2_0_2_quick_verify.json`, `erg_pm_paired_check.json`, `thermal_soak.json`, `coastdown.json`, `speed_sweep.json`, `sprints.json`.
   - Add `'workouts/*.json'` to `VitePWA`'s `includeAssets` in `vite.config.ts` so all shipped workouts are precached offline.
2. **`src/calibration/protocols.ts`**
   - Generalize `CalibrationProtocolId` to `string` (keep `ShippedProtocolId` union for known shipped IDs if helpful).
   - Extend `CalibrationStep` with optional `targetPowerEndW`, `targetGradePct`, `targetBasicPct`, `targetCadenceRpm`, and `cues`.
   - Extend `CalibrationProtocol` with optional `defaults` and `sourceFormat?: 'shipped' | 'json' | 'zwo' | 'mrc' | 'erg'`.
   - Export `formatStepSummary()` (shared by "Up Next" hero strip and step schedule).
3. **`src/calibration/workoutSchema.ts` (new)**
   - `parseWorkoutJson()`, `validateWorkout()`, `flattenWorkoutSteps()` (`repeat` + `{{i}}/{{n}}` expansion), `serializeProtocolToWorkoutJson()`, and safe filename slugifier.
4. **`src/calibration/workoutLoader.ts` (new)**
   - Fetches and validates `public/workouts/manifest.json` and each shipped `.json` file through `parseWorkoutJson()`, with clean error reporting.
5. **`src/calibration/zwoParser.ts` (new)**
   - Zero-dependency, Node-compatible XML parser for `.zwo` (`Warmup`, `Cooldown` downward-normalized, `SteadyState`, `Ramp`, `IntervalsT`, `FreeRide`, `textevent`, `Cadence`).
6. **`src/calibration/mrcErgParser.ts` (new)**
   - Zero-dependency text importer for `.mrc` (%FTP) and `.erg` (Watts) including zero-duration step boundaries and `[COURSE TEXT]` global→step-relative cue mapping.
7. **`src/calibration/workoutStorage.ts` (new)**
   - `localStorage` CRUD for saved custom workouts (storing raw source text + format so FTP updates re-scale `%FTP` workouts live) + persisted `ftpW`.
8. **`src/calibration/calibrationSession.ts`**
   - Add `getNextStep(state)` and `getEffectiveTargetPowerW(step, stepElapsedSec)`.
   - Support linear ERG ramp interpolation (`targetPowerW → targetPowerEndW`) with deadband/throttle in `tickSession()`.
   - Support `gradeCommand` / `basicCommand` with unified mode-aware command deduplication.
   - Support timed `cues` emission (`cueText: string | null`) and optional `upcomingCountdownCue` at 5 s remaining.
   - Append `target_power_w` to `CALIBRATION_CSV_COLUMNS` and sanitize custom `protocolId` in `formatCalibrationCsvFilename()`.
9. **`src/components/CalibrationLabView.tsx`, `src/styles.css`, & `src/App.tsx`**
   - Load shipped workouts on mount; wire Import (`.json`/`.zwo`/`.mrc`/`.erg`), Export `.json`, FTP input, custom cards + delete, drag-and-drop, workout `defaults` application, and `onSetTrackResistance` / `onSetBasicResistance`.
   - Render the always-visible **"Up Next" hero footer strip** (phase pill, target + duration/trigger, `<= 10 s` emphasis, final-step finish cue), live interpolated ramp/cadence badges, timed cue sub-line, and fix `'calibration_step_repeat'` voice cue trigger.
10. **Unit Tests (`src/calibration/workoutParsers.test.ts` & `calibrationSession.test.ts`)**
    - Validate **every shipped `.json` file** in `public/workouts/` against `parseWorkoutJson()` & `validateWorkout()`, confirming plain static steps and exact step counts / durations.
    - Test `irt-workout/v1` parsing, `repeat` expansion, bounds validation, and export→import round-tripping.
    - Test `.zwo` fixtures (TrainingPeaks & Intervals.icu style: `Warmup`, `SteadyState`, `IntervalsT`, `Ramp`, `Cooldown` both attribute orders, `FreeRide`, `textevent`, `Cadence`, unescaped `&`, FTP scaling) under Vitest's `node` environment.
    - Test `.mrc` and `.erg` fixtures (ramps, vertical step transitions, `[COURSE TEXT]` step-relative mapping).
    - Test `tickSession()` linear ERG ramp interpolation, command throttling, cross-mode command switching (Servo ↔ ERG ↔ Grade ↔ Basic), `getNextStep()`, timed cue triggers, CSV `target_power_w`, and custom filename sanitization.
