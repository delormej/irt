import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVO_LIMITS } from '../ant/irtProtocol';
import {
  CalibrationProtocol,
  DEFAULT_THERMAL_DURATION_MIN,
  DEFAULT_THERMAL_SERVO,
  DEFAULT_TIRE_WARMUP_MIN,
  MPS_TO_MPH,
  ShippedProtocolId,
} from './protocols';
import { parseWorkoutJson } from './workoutSchema';
import { WorkoutManifest } from './workoutLoader';
import {
  CALIBRATION_CSV_COLUMNS,
  CALIBRATION_CSV_HEADER,
  CalibrationSampleRow,
  ERG_RAMP_MIN_DELTA_W,
  ERG_RAMP_MIN_INTERVAL_SEC,
  ROLLER_PM_DISABLED_ID,
  TelemetrySnapshot,
  UPCOMING_CUE_LEAD_SEC,
  UPCOMING_CUE_MIN_STEP_SEC,
  abortSession,
  buildCalibrationCsv,
  buildRollerPmOverride,
  canShareCsvFiles,
  createIdleSession,
  escapeCsvField,
  formatCalibrationCsvFilename,
  getCurrentStep,
  getEffectiveTargetPowerW,
  getNextStep,
  getStepRemainingSec,
  nextStep,
  pauseSession,
  repeatStep,
  resumeSession,
  shareCsvFile,
  startSession,
  tickSession,
} from './calibrationSession';

// @ts-expect-error -- Vitest executes under Node; browser tsconfig omits @types/node
import { readFileSync } from 'node:fs';

function readRepoFileSync(relativeFromRepoRoot: string): string {
  return readFileSync(new URL(`../../${relativeFromRepoRoot}`, import.meta.url), 'utf8');
}

function loadShippedProtocol(id: ShippedProtocolId): CalibrationProtocol {
  const raw = readRepoFileSync(`public/workouts/${id}.json`);
  return parseWorkoutJson(raw, { defaultId: id, sourceFormat: 'shipped' });
}

function loadAllShippedProtocols(): CalibrationProtocol[] {
  const manifest = JSON.parse(readRepoFileSync('public/workouts/manifest.json')) as WorkoutManifest;
  return manifest.workouts.map((entry) => loadShippedProtocol(entry.id as ShippedProtocolId));
}

function makeTelemetry(overrides: Partial<TelemetrySnapshot> = {}): TelemetrySnapshot {
  return {
    actualServo: 1100,
    flywheelTicks: 1234,
    rollerSpeedMps: 15 / MPS_TO_MPH,
    rollerWatts: 210,
    pmWatts: 215,
    pmCadence: 90,
    pcbTempC: 31,
    ...overrides,
  };
}

describe('Shipped calibration protocols (from public/workouts/*.json)', () => {
  it('loads all 10 shipped protocols in manifest order with non-empty steps', () => {
    const all = loadAllShippedProtocols();
    expect(all.map((p) => p.id)).toEqual([
      'full_suite',
      'verification_ride',
      'erg_pm_paired_check',
      'erg_characterization',
      'thermal_soak',
      'coastdown',
      'speed_sweep',
      'small_mag_sweep',
      'small_mag_inner_peak',
      'sprints',
    ]);
    for (const proto of all) {
      expect(proto.steps.length).toBeGreaterThan(0);
      expect(proto.estimatedMinutes).toBeGreaterThan(0);
    }
  });

  it('prepends a 10-min Mag-OFF tire warm-up to all standalone calibration & verification protocols', () => {
    for (const proto of loadAllShippedProtocols()) {
      if (proto.id === 'erg_pm_paired_check' || proto.id === 'erg_characterization') {
        expect(proto.steps[0].phase).toBe('erg');
        expect(proto.steps[0].durationSec).toBe(600);
        continue;
      }
      expect(proto.steps[0].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[0].targetSpeedMph).toBe(15);
      expect(proto.steps[0].durationSec).toBe(
        proto.id === 'small_mag_inner_peak' ? 180 : DEFAULT_TIRE_WARMUP_MIN * 60,
      );
    }
  });

  it('chains all 4 protocols in cold-drum order inside full_suite with a single Mag-OFF tire warm-up', () => {
    const suite = loadShippedProtocol('full_suite');
    // 1 tire_warmup + 2 thermal + 10 coastdown + 11 speed_sweep + 9 sprints + 3 transitions = 36 steps
    expect(suite.steps).toHaveLength(36);
    expect(suite.steps.filter((s) => s.id.includes('tire_warmup'))).toHaveLength(1);
    const thermalIdx = suite.steps.findIndex((s) => s.id.startsWith('thermal_soak__'));
    const coastIdx = suite.steps.findIndex((s) => s.id.startsWith('coastdown__'));
    const sweepIdx = suite.steps.findIndex((s) => s.id.startsWith('speed_sweep__'));
    const sprintsIdx = suite.steps.findIndex((s) => s.id.startsWith('sprints__'));
    expect(thermalIdx).toBe(0);
    expect(thermalIdx).toBeLessThan(coastIdx);
    expect(coastIdx).toBeLessThan(sweepIdx);
    expect(sweepIdx).toBeLessThan(sprintsIdx);
    expect(suite.steps.some((s) => s.id.includes('servo_900_mph_30'))).toBe(false);
    expect(suite.steps.some((s) => s.id.includes('servo_1450_'))).toBe(false);
  });

  it('defines coastdown with 10-min tire warm-up plus 3x mag-off (2000) and 2x mag-1100 spinup+coastdown pairs', () => {
    const proto = loadShippedProtocol('coastdown');
    expect(proto.steps).toHaveLength(11);
    expect(proto.estimatedMinutes).toBe(13);
    expect(proto.steps[0].id).toBe('tire_warmup');

    // Steps 1..6 (3 pairs): servo 2000
    for (let i = 1; i < 7; i += 2) {
      expect(proto.steps[i].phase).toBe('spinup');
      expect(proto.steps[i].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[i].targetMinSpeedMph).toBe(25);
      expect(proto.steps[i + 1].phase).toBe('coastdown');
      expect(proto.steps[i + 1].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[i + 1].targetMaxSpeedMph).toBe(8);
    }

    // Steps 7..10 (2 pairs): servo 1100
    for (let i = 7; i < 11; i += 2) {
      expect(proto.steps[i].phase).toBe('spinup');
      expect(proto.steps[i].targetServo).toBe(1100);
      expect(proto.steps[i + 1].phase).toBe('coastdown');
      expect(proto.steps[i + 1].targetServo).toBe(1100);
    }
  });

  it('defines speed_sweep with 10-min tire warm-up and realistic 1300/1100/900 ranges', () => {
    const sweep = loadShippedProtocol('speed_sweep');
    expect(sweep.steps).toHaveLength(12); // 1 warmup + 5 (1300) + 4 (1100) + 2 (900)
    expect(sweep.estimatedMinutes).toBe(13);
    expect(sweep.steps[0].id).toBe('tire_warmup');
    expect(sweep.steps[1].targetServo).toBe(1300);
    expect(sweep.steps[1].targetSpeedMph).toBe(10);
    expect(sweep.steps[1].durationSec).toBe(15);
    expect(sweep.steps[11].targetServo).toBe(900);
    expect(sweep.steps[11].targetSpeedMph).toBe(15);
    // Unrealistic high-power combos and 1450 steps are omitted
    expect(sweep.steps.some((s) => s.id.startsWith('servo_1450_'))).toBe(false);
    expect(sweep.steps.some((s) => s.id === 'servo_1100_mph_30')).toBe(false);
    expect(sweep.steps.some((s) => s.id === 'servo_900_mph_20')).toBe(false);
    expect(sweep.steps.some((s) => s.id === 'servo_900_mph_25')).toBe(false);
    expect(sweep.steps.some((s) => s.id === 'servo_900_mph_30')).toBe(false);
  });

  it('defines small_mag_sweep with 25-tick 800..900 coverage and Mag-OFF spin-up transitions before 20/25/30 mph holds', () => {
    const proto = loadShippedProtocol('small_mag_sweep');
    expect(proto.steps[0].id).toBe('tire_warmup');
    const holdServos = new Set(
      proto.steps
        .filter((s) => s.phase === 'hold' && s.targetServo !== undefined && s.targetServo < 1600)
        .map((s) => s.targetServo),
    );
    for (const sv of [800, 825, 850, 875, 900, 950, 1000, 1100, 1200, 1300, 1400, 1500]) {
      expect(holdServos.has(sv)).toBe(true);
    }

    // Every 30 mph hold and every post-rest 20/25 mph block starts after a Mag-OFF spinup step
    const rampIds = proto.steps
      .filter((s) => s.phase === 'spinup' && s.id.startsWith('ramp_'))
      .map((s) => s.id);
    expect(rampIds).toEqual([
      'ramp_20mph_a',
      'ramp_20mph_b',
      'ramp_25mph_a',
      'ramp_25mph_b',
      'ramp_25mph_c',
      'ramp_30mph_1300',
      'ramp_30mph_1100',
      'ramp_30mph_900',
      'ramp_30mph_850',
      'ramp_30mph_800',
    ]);
    for (const id of rampIds) {
      const idx = proto.steps.findIndex((s) => s.id === id);
      expect(proto.steps[idx].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[idx].targetMinSpeedMph).toBeGreaterThanOrEqual(19.5);
      expect(proto.steps[idx + 1]?.phase).toBe('hold');
    }
  });

  it('validates importable small_mag_inner_peak.json with unclamped 800..1100 holds and Mag-OFF ramps before every speed jump', () => {
    const raw = readRepoFileSync('public/workouts/small_mag_inner_peak.json');
    const proto = parseWorkoutJson(raw, {
      defaultId: 'small_mag_inner_peak',
      sourceFormat: 'json',
    });
    expect(proto.id).toBe('small_mag_inner_peak');
    expect(proto.steps[0].id).toBe('tire_warmup');

    // Full 25-tick 800..900 plus 950/1000/1100 anchors at 10, 15, and 20 mph
    for (const mph of [10, 15, 20]) {
      const servosAtSpeed = new Set(
        proto.steps
          .filter(
            (s) =>
              s.phase === 'hold' &&
              s.targetSpeedMph === mph &&
              s.targetServo !== undefined &&
              s.targetServo < 1600,
          )
          .map((s) => s.targetServo),
      );
      for (const sv of [800, 825, 850, 875, 900, 950, 1000, 1100]) {
        expect(servosAtSpeed.has(sv)).toBe(true);
      }
    }

    // Every ramp_* step is a speed-triggered Mag-OFF spinup immediately before a hold
    const rampIds = proto.steps
      .filter((s) => s.phase === 'spinup' && s.id.startsWith('ramp_'))
      .map((s) => s.id);
    expect(rampIds).toEqual([
      'ramp_15mph_off',
      'ramp_20mph_off',
      'ramp_25mph_off',
      'ramp_15mph_a',
      'ramp_15mph_b',
      'ramp_20mph_a',
      'ramp_20mph_b',
      'ramp_20mph_c',
      'ramp_25mph_900',
      'ramp_25mph_850',
      'ramp_25mph_800',
    ]);
    for (const id of rampIds) {
      const idx = proto.steps.findIndex((s) => s.id === id);
      expect(proto.steps[idx].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
      expect(proto.steps[idx].targetMinSpeedMph).toBeGreaterThanOrEqual(14.5);
      expect(proto.steps[idx + 1]?.phase).toBe('hold');
    }
  });

  it('defines sprints protocol with 10-min tire warm-up and 3x (15s steady -> 5s sprint -> 10s coast) at servo 1100', () => {
    const proto = loadShippedProtocol('sprints');
    expect(proto.steps).toHaveLength(10);
    expect(proto.estimatedMinutes).toBe(12);
    expect(proto.steps[0].id).toBe('tire_warmup');
    for (let c = 0; c < 3; c++) {
      const base = 1 + c * 3;
      expect(proto.steps[base].phase).toBe('hold');
      expect(proto.steps[base].durationSec).toBe(15);
      expect(proto.steps[base].targetServo).toBe(1100);

      expect(proto.steps[base + 1].phase).toBe('sprint');
      expect(proto.steps[base + 1].durationSec).toBe(5);
      expect(proto.steps[base + 1].targetServo).toBe(1100);

      expect(proto.steps[base + 2].phase).toBe('coastdown');
      expect(proto.steps[base + 2].durationSec).toBe(10);
      expect(proto.steps[base + 2].targetServo).toBe(1100);
    }
  });

  it('defines thermal_soak with 10-min tire warm-up, 15-min servo 1150 @ 15 mph soak, and 3-min cooldown', () => {
    const def = loadShippedProtocol('thermal_soak');
    expect(def.steps).toHaveLength(3);
    expect(def.estimatedMinutes).toBe(28);
    expect(def.steps[0].id).toBe('tire_warmup');
    expect(def.steps[0].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(def.steps[0].durationSec).toBe(DEFAULT_TIRE_WARMUP_MIN * 60);
    expect(def.steps[1].title).toBe('Heat-Soak · Servo 1150 @ 15 mph');
    expect(def.steps[1].instruction).toBe('HOLD 15 MPH STEADY');
    expect(def.steps[1].targetServo).toBe(DEFAULT_THERMAL_SERVO);
    expect(def.steps[1].durationSec).toBe(DEFAULT_THERMAL_DURATION_MIN * 60);
    expect(def.steps[2].phase).toBe('cooldown');
    expect(def.steps[2].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(def.steps[2].durationSec).toBe(180);
  });
});

describe('Calibration session state machine', () => {
  it('starts idle, dispatches initial servo on start, and auto-advances spinup & coastdown', () => {
    const shippedCoast = loadShippedProtocol('coastdown');
    const proto: CalibrationProtocol = { ...shippedCoast, steps: shippedCoast.steps.slice(1) };
    const idle = createIdleSession(proto);
    expect(idle.status).toBe('idle');
    expect(idle.samples).toHaveLength(0);
    expect(idle.lastCommand).toBeNull();

    const started = startSession(proto, 10_000);
    expect(started.state.status).toBe('running');
    expect(started.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(started.gradeCommand).toBeNull();
    expect(started.basicCommand).toBeNull();
    expect(started.marker?.label).toBe('calibration_start');

    // Speed below 25 mph -> stays on step 0 (spinup)
    const t1 = tickSession(started.state, 10_500, makeTelemetry({ rollerSpeedMps: 20 / MPS_TO_MPH }));
    expect(t1.state.stepIndex).toBe(0);
    expect(t1.servoCommand).toBeNull();
    expect(t1.state.samples).toHaveLength(1);
    expect(t1.state.samples[0].phase).toBe('spinup');

    // Speed reaches >= 25 mph -> auto-advances to step 1 (coastdown), same servo (2000) so no redundant command
    const t2 = tickSession(t1.state, 11_000, makeTelemetry({ rollerSpeedMps: 25.2 / MPS_TO_MPH }));
    expect(t2.state.stepIndex).toBe(1);
    expect(getCurrentStep(t2.state)?.phase).toBe('coastdown');
    expect(t2.servoCommand).toBeNull();
    expect(t2.marker?.label).toBe('calibration_step');

    // Coasting at 12 mph -> stays on step 1
    const t3 = tickSession(t2.state, 15_000, makeTelemetry({ rollerSpeedMps: 12 / MPS_TO_MPH }));
    expect(t3.state.stepIndex).toBe(1);

    // Coasting drops <= 8 mph -> advances to step 2 (spinup #2)
    const t4 = tickSession(t3.state, 20_000, makeTelemetry({ rollerSpeedMps: 7.8 / MPS_TO_MPH }));
    expect(t4.state.stepIndex).toBe(2);
    expect(t4.state.completedSteps).toBe(2);

    // Fast-forward through steps 2..5 to reach step 6 (servo 1100) and verify servoCommand dispatches
    let s = t4.state;
    let lastServoCmd: number | null = null;
    for (let k = 0; k < 4; k++) {
      const res = nextStep(s, 21_000 + k * 1000, false);
      s = res.state;
      lastServoCmd = res.servoCommand;
    }
    expect(s.stepIndex).toBe(6);
    expect(lastServoCmd).toBe(1100);
  });

  it('completes timed hold steps and parks servo at 2000 on final step completion', () => {
    const proto: CalibrationProtocol = {
      id: 'thermal_short',
      name: 'Short Thermal Test',
      shortName: 'Short Thermal',
      estimatedMinutes: 4,
      description: 'Shortened thermal hold + cooldown for unit test',
      purpose: 'Unit test',
      steps: [
        {
          id: 'thermal_hold',
          phase: 'hold',
          title: 'Heat-Soak · Servo 1050',
          instruction: 'HOLD 15 MPH STEADY',
          targetServo: 1050,
          targetSpeedMph: 15,
          durationSec: 60,
        },
        {
          id: 'thermal_cooldown',
          phase: 'cooldown',
          title: 'Cool-Down · Magnet Parked',
          instruction: 'EASY SPIN COOL-DOWN',
          targetServo: SERVO_LIMITS.PARKED_OFF,
          targetSpeedMph: 12,
          durationSec: 180,
        },
      ],
    };
    let res = startSession(proto, 1_000);
    expect(res.servoCommand).toBe(1050);

    // 30s into 60s hold
    res = tickSession(res.state, 31_000, makeTelemetry());
    expect(res.state.stepIndex).toBe(0);
    expect(getStepRemainingSec(res.state)).toBeCloseTo(30, 3);

    // 60s -> transitions to cooldown (servo 2000)
    res = tickSession(res.state, 61_000, makeTelemetry());
    expect(res.state.stepIndex).toBe(1);
    expect(getCurrentStep(res.state)?.phase).toBe('cooldown');
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);

    // 180s cooldown completes session and parks magnet
    res = tickSession(res.state, 241_000, makeTelemetry());
    expect(res.state.status).toBe('completed');
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.state.lastCommand).toEqual({ mode: 'servo', value: SERVO_LIMITS.PARKED_OFF });
    expect(res.marker?.label).toBe('calibration_complete');
    expect(res.state.completedSteps).toBe(2);
  });

  it('freezes elapsed time and skips sampling while paused, then resumes cleanly', () => {
    const proto = loadShippedProtocol('sprints');
    let res = startSession(proto, 0);
    res = tickSession(res.state, 5_000, makeTelemetry());
    expect(res.state.elapsedSec).toBeCloseTo(5, 3);
    expect(res.state.samples).toHaveLength(1);

    // Pause at t=6s
    res = pauseSession(res.state, 6_000);
    expect(res.state.status).toBe('paused');
    expect(res.state.elapsedSec).toBeCloseTo(6, 3);

    // Tick while paused -> no-op
    const pausedTick = tickSession(res.state, 16_000, makeTelemetry());
    expect(pausedTick.state.elapsedSec).toBeCloseTo(6, 3);
    expect(pausedTick.state.samples).toHaveLength(1);

    // Resume at t=20s -> paused 14s should NOT count toward elapsedSec or stepElapsedSec
    res = resumeSession(res.state, 20_000);
    expect(res.state.status).toBe('running');
    res = tickSession(res.state, 22_000, makeTelemetry());
    expect(res.state.elapsedSec).toBeCloseTo(8, 3);
    expect(res.state.stepElapsedSec).toBeCloseTo(8, 3);
    expect(res.state.samples).toHaveLength(2);
  });

  it('supports skip, repeat, and abort while preserving collected samples', () => {
    const shippedSprints = loadShippedProtocol('sprints');
    const proto: CalibrationProtocol = { ...shippedSprints, steps: shippedSprints.steps.slice(1) };
    let res = startSession(proto, 0);
    res = tickSession(res.state, 4_000, makeTelemetry());
    expect(res.state.samples).toHaveLength(1);

    // Repeat step 0: resets stepElapsedSec and re-emits servoCommand
    res = repeatStep(res.state, 5_000);
    expect(res.state.stepIndex).toBe(0);
    expect(res.state.stepElapsedSec).toBe(0);
    expect(res.servoCommand).toBe(1100);
    expect(res.marker?.label).toBe('calibration_step_repeat');

    // Skip step 0
    res = nextStep(res.state, 6_000, true);
    expect(res.state.stepIndex).toBe(1);
    expect(res.state.skippedSteps).toBe(1);
    expect(res.marker?.label).toBe('calibration_step_skipped');

    // Abort preserves samples and parks magnet at 2000
    res = abortSession(res.state, 7_000);
    expect(res.state.status).toBe('aborted');
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.state.lastCommand).toEqual({ mode: 'servo', value: SERVO_LIMITS.PARKED_OFF });
    expect(res.state.samples).toHaveLength(1);
    expect(res.marker?.label).toBe('calibration_abort');
  });

  it('parks servo at 2000 in defensive !step fallback if stepIndex is out of bounds', () => {
    const proto = loadShippedProtocol('sprints');
    const started = startSession(proto, 0);
    const corruptedState = {
      ...started.state,
      stepIndex: proto.steps.length + 5,
      lastCommand: { mode: 'erg' as const, value: 250 },
      lastCommandedServo: null,
      lastCommandedPowerW: 250,
    };

    const res = tickSession(corruptedState, 1_000, makeTelemetry());
    expect(res.state.status).toBe('completed');
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.ergCommand).toBeNull();
    expect(res.gradeCommand).toBeNull();
    expect(res.basicCommand).toBeNull();
    expect(res.state.lastCommand).toEqual({ mode: 'servo', value: SERVO_LIMITS.PARKED_OFF });
    expect(res.state.lastCommandedServo).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.state.lastCommandedPowerW).toBeNull();
  });
});

describe('Workout Player engine enhancements (getNextStep, ramps, cross-mode, cues)', () => {
  const sampleMultiModeProtocol: CalibrationProtocol = {
    id: 'multi_mode_test',
    name: 'Multi-Mode Test',
    shortName: 'Multi-Mode',
    estimatedMinutes: 3,
    description: 'Tests Servo, Grade, Basic, ERG steady, and ERG ramp transitions.',
    purpose: 'Unit test fixture',
    steps: [
      {
        id: 's_servo_1',
        phase: 'hold',
        title: 'Servo 1200',
        instruction: 'HOLD SERVO 1200',
        targetServo: 1200,
        durationSec: 20,
      },
      {
        id: 's_grade',
        phase: 'hold',
        title: 'Climb 3%',
        instruction: 'CLIMB 3% GRADE',
        targetGradePct: 3,
        durationSec: 20,
      },
      {
        id: 's_servo_2',
        phase: 'hold',
        title: 'Back to Servo 1200',
        instruction: 'HOLD SERVO 1200 AGAIN',
        targetServo: 1200,
        durationSec: 20,
      },
      {
        id: 's_basic_1',
        phase: 'hold',
        title: 'Basic 40%',
        instruction: 'BASIC 40%',
        targetBasicPct: 40,
        durationSec: 20,
      },
      {
        id: 's_erg_200',
        phase: 'erg',
        title: 'ERG 200 W',
        instruction: 'HOLD 200 W',
        targetPowerW: 200,
        durationSec: 20,
      },
      {
        id: 's_basic_2',
        phase: 'hold',
        title: 'Basic 40% Again',
        instruction: 'BASIC 40% AGAIN',
        targetBasicPct: 40,
        durationSec: 20,
      },
    ],
  };

  it('returns the upcoming step via getNextStep() across idle, mid-session, final step, and completed', () => {
    const idle = createIdleSession(sampleMultiModeProtocol);
    expect(getNextStep(idle)?.id).toBe('s_grade');

    let res = startSession(sampleMultiModeProtocol, 0);
    expect(getNextStep(res.state)?.id).toBe('s_grade');

    // Step to index 1 -> next is index 2
    res = nextStep(res.state, 1000, false);
    expect(getNextStep(res.state)?.id).toBe('s_servo_2');

    // Advance to final step (index 5) -> next is null
    for (let i = 0; i < 4; i++) {
      res = nextStep(res.state, 2000 + i * 1000, false);
    }
    expect(res.state.stepIndex).toBe(5);
    expect(getNextStep(res.state)).toBeNull();

    // Complete final step -> completed state also returns null
    res = nextStep(res.state, 10_000, false);
    expect(res.state.status).toBe('completed');
    expect(getNextStep(res.state)).toBeNull();
  });

  it('computes getEffectiveTargetPowerW() for non-ERG, steady ERG, and clamped linear ERG ramps', () => {
    expect(
      getEffectiveTargetPowerW(
        {
          id: 'servo',
          phase: 'hold',
          title: 'Servo',
          instruction: 'HOLD',
          targetServo: 1200,
          durationSec: 60,
        },
        30,
      ),
    ).toBeNull();

    expect(
      getEffectiveTargetPowerW(
        {
          id: 'steady',
          phase: 'erg',
          title: 'Steady',
          instruction: 'HOLD',
          targetPowerW: 215.4,
          durationSec: 60,
        },
        30,
      ),
    ).toBe(215);

    const rampStep = {
      id: 'ramp',
      phase: 'erg' as const,
      title: 'Ramp',
      instruction: 'RAMP',
      targetPowerW: 110,
      targetPowerEndW: 210,
      durationSec: 100,
    };
    expect(getEffectiveTargetPowerW(rampStep, -10)).toBe(110);
    expect(getEffectiveTargetPowerW(rampStep, 0)).toBe(110);
    expect(getEffectiveTargetPowerW(rampStep, 25)).toBe(135);
    expect(getEffectiveTargetPowerW(rampStep, 50)).toBe(160);
    expect(getEffectiveTargetPowerW(rampStep, 100)).toBe(210);
    expect(getEffectiveTargetPowerW(rampStep, 150)).toBe(210);

    // Downward ramp (cooldown)
    const downRamp = {
      id: 'cooldown_ramp',
      phase: 'cooldown' as const,
      title: 'Cooldown',
      instruction: 'COOL DOWN',
      targetPowerW: 180,
      targetPowerEndW: 100,
      durationSec: 80,
    };
    expect(getEffectiveTargetPowerW(downRamp, 0)).toBe(180);
    expect(getEffectiveTargetPowerW(downRamp, 40)).toBe(140);
    expect(getEffectiveTargetPowerW(downRamp, 80)).toBe(100);
  });

  it('interpolates linear ERG ramps in tickSession(), throttles ANT+ commands (>=2W & >=3s), emits final target near end, and deduplicates into next steady step', () => {
    expect(ERG_RAMP_MIN_DELTA_W).toBe(2);
    expect(ERG_RAMP_MIN_INTERVAL_SEC).toBe(3);

    const rampProtocol: CalibrationProtocol = {
      id: 'ramp_test',
      name: 'Ramp Test',
      shortName: 'Ramp Test',
      estimatedMinutes: 1,
      description: 'Linear ramp into steady hold',
      purpose: 'Test ramp throttling and deduplication',
      steps: [
        {
          id: 'ramp_up',
          phase: 'erg',
          title: 'Ramp 110→210 W',
          instruction: 'RAMP SMOOTHLY',
          targetPowerW: 110,
          targetPowerEndW: 210,
          durationSec: 10, // 10 W/s
        },
        {
          id: 'steady_210',
          phase: 'erg',
          title: 'Steady 210 W',
          instruction: 'HOLD 210 W',
          targetPowerW: 210,
          durationSec: 30,
        },
      ],
    };

    let res = startSession(rampProtocol, 0);
    expect(res.ergCommand).toBe(110);
    expect(res.state.lastCommand).toEqual({ mode: 'erg', value: 110 });
    expect(res.state.lastErgRampCommandStepSec).toBe(0);

    // t = 1s (effW = 120, delta 10W >= 2W, but sinceSec = 1 < 3s -> throttled)
    res = tickSession(res.state, 1_000, makeTelemetry());
    expect(res.ergCommand).toBeNull();
    expect(res.state.samples[0].targetPowerW).toBe(120);

    // t = 2.5s (effW = 135, sinceSec = 2.5 < 3s -> throttled)
    res = tickSession(res.state, 2_500, makeTelemetry());
    expect(res.ergCommand).toBeNull();
    expect(res.state.samples[1].targetPowerW).toBe(135);

    // t = 3.0s (effW = 140, delta 30W >= 2W && sinceSec = 3 >= 3s -> emits 140)
    res = tickSession(res.state, 3_000, makeTelemetry());
    expect(res.ergCommand).toBe(140);
    expect(res.state.lastCommand).toEqual({ mode: 'erg', value: 140 });
    expect(res.state.lastCommandedPowerW).toBe(140);
    expect(res.state.lastErgRampCommandStepSec).toBeCloseTo(3, 3);

    // t = 6.0s -> emits 170
    res = tickSession(res.state, 6_000, makeTelemetry());
    expect(res.ergCommand).toBe(170);

    // t = 9.0s -> emits 200
    res = tickSession(res.state, 9_000, makeTelemetry());
    expect(res.ergCommand).toBe(200);

    // t = 9.75s (within 0.5s of end, sinceSec = 0.75 < 3s, effW = 208 !== 200 -> near-end emission!)
    res = tickSession(res.state, 9_750, makeTelemetry());
    expect(res.ergCommand).toBe(208);

    // Test exact-end deduplication into steady_210 when ramp ends at 210 W:
    // Start a slower ramp where last emitted command before completion hits 210 W
    const exactEndProtocol: CalibrationProtocol = {
      ...rampProtocol,
      steps: [
        {
          id: 'slow_ramp',
          phase: 'erg',
          title: 'Ramp 208→210 W',
          instruction: 'RAMP',
          targetPowerW: 208,
          targetPowerEndW: 210,
          durationSec: 10,
        },
        {
          id: 'steady_210',
          phase: 'erg',
          title: 'Steady 210 W',
          instruction: 'HOLD 210 W',
          targetPowerW: 210,
          durationSec: 30,
        },
      ],
    };

    let r2 = startSession(exactEndProtocol, 0);
    expect(r2.ergCommand).toBe(208);
    // At t = 4s: effW = round(208.8) = 209 (delta = 1W < 2W -> throttled!)
    r2 = tickSession(r2.state, 4_000, makeTelemetry());
    expect(r2.ergCommand).toBeNull();
    // At t = 9.6s: effW = round(209.92) = 210 (near end -> emits 210)
    r2 = tickSession(r2.state, 9_600, makeTelemetry());
    expect(r2.ergCommand).toBe(210);
    expect(r2.state.lastCommand).toEqual({ mode: 'erg', value: 210 });
    // At t = 10.0s: advances to steady_210 (210 W) -> deduplicated (ergCommand === null)!
    r2 = tickSession(r2.state, 10_000, makeTelemetry());
    expect(r2.state.stepIndex).toBe(1);
    expect(r2.ergCommand).toBeNull();
  });

  it('deduplicates commands properly across Servo <-> Grade <-> Basic <-> ERG mode transitions', () => {
    // Servo 1200 -> Grade 3% -> Servo 1200 -> Basic 40% -> ERG 200W -> Basic 40%
    let res = startSession(sampleMultiModeProtocol, 0);
    expect(res.servoCommand).toBe(1200);
    expect(res.gradeCommand).toBeNull();
    expect(res.basicCommand).toBeNull();
    expect(res.ergCommand).toBeNull();

    // -> Grade 3%
    res = nextStep(res.state, 1000, false);
    expect(res.gradeCommand).toBe(3);
    expect(res.servoCommand).toBeNull();
    expect(res.basicCommand).toBeNull();
    expect(res.ergCommand).toBeNull();
    expect(res.state.lastCommand).toEqual({ mode: 'grade', value: 3 });

    // -> Back to Servo 1200: MUST re-emit servoCommand=1200 because mode switched through Grade!
    res = nextStep(res.state, 2000, false);
    expect(res.servoCommand).toBe(1200);
    expect(res.gradeCommand).toBeNull();
    expect(res.state.lastCommand).toEqual({ mode: 'servo', value: 1200 });

    // -> Basic 40%
    res = nextStep(res.state, 3000, false);
    expect(res.basicCommand).toBe(40);
    expect(res.servoCommand).toBeNull();
    expect(res.state.lastCommand).toEqual({ mode: 'basic', value: 40 });

    // -> ERG 200 W
    res = nextStep(res.state, 4000, false);
    expect(res.ergCommand).toBe(200);
    expect(res.basicCommand).toBeNull();
    expect(res.state.lastCommand).toEqual({ mode: 'erg', value: 200 });

    // -> Back to Basic 40%: MUST re-emit basicCommand=40 because mode switched through ERG!
    res = nextStep(res.state, 5000, false);
    expect(res.basicCommand).toBe(40);
    expect(res.ergCommand).toBeNull();
    expect(res.state.lastCommand).toEqual({ mode: 'basic', value: 40 });
  });

  it('emits timed cues once as stepElapsedSec crosses offsetSec and fires 5s upcomingCueText only on >=15s non-final steps', () => {
    expect(UPCOMING_CUE_LEAD_SEC).toBe(5);
    expect(UPCOMING_CUE_MIN_STEP_SEC).toBe(15);

    const cueProtocol: CalibrationProtocol = {
      id: 'cue_test',
      name: 'Cue Test',
      shortName: 'Cue Test',
      estimatedMinutes: 1,
      description: 'Tests timed cues and 5s upcoming heads-up',
      purpose: 'Unit test',
      steps: [
        {
          id: 'step_long',
          phase: 'erg',
          title: 'Long Step',
          instruction: 'HOLD 200 W',
          targetPowerW: 200,
          durationSec: 20,
          cues: [
            { offsetSec: 0, text: 'Settle into 90 rpm' },
            { offsetSec: 10, text: 'Halfway there!' },
          ],
        },
        {
          id: 'step_short',
          phase: 'sprint',
          title: 'Short Sprint',
          instruction: 'HARD SPRINT!',
          targetServo: 1100,
          durationSec: 10, // < 15s -> NO upcomingCueText
        },
        {
          id: 'step_final',
          phase: 'cooldown',
          title: 'Final Cooldown',
          instruction: 'EASY SPIN',
          targetServo: 2000,
          durationSec: 20, // final step -> NO upcomingCueText
        },
      ],
    };

    let res = startSession(cueProtocol, 0);
    expect(res.cueText).toBeNull();
    expect(res.upcomingCueText).toBeNull();

    // t = 0.25s: offsetSec 0 cue fires
    res = tickSession(res.state, 250, makeTelemetry());
    expect(res.cueText).toBe('Settle into 90 rpm');
    expect(res.upcomingCueText).toBeNull();

    // t = 5s: no new cue
    res = tickSession(res.state, 5_000, makeTelemetry());
    expect(res.cueText).toBeNull();
    expect(res.upcomingCueText).toBeNull();

    // t = 10s: offsetSec 10 cue fires
    res = tickSession(res.state, 10_000, makeTelemetry());
    expect(res.cueText).toBe('Halfway there!');
    expect(res.upcomingCueText).toBeNull();

    // t = 15s: remaining = 5s -> upcomingCueText fires once
    res = tickSession(res.state, 15_000, makeTelemetry());
    expect(res.cueText).toBeNull();
    expect(res.upcomingCueText).toBe('Next in 5 seconds: HARD SPRINT!');

    // t = 16s: upcomingCueText does NOT repeat
    res = tickSession(res.state, 16_000, makeTelemetry());
    expect(res.upcomingCueText).toBeNull();

    // t = 20s: advances to step_short (10s duration)
    res = tickSession(res.state, 20_000, makeTelemetry());
    expect(res.state.stepIndex).toBe(1);
    expect(res.upcomingCueText).toBeNull();

    // t = 26s (remaining = 4s on 10s step < 15s): NO upcomingCueText
    res = tickSession(res.state, 26_000, makeTelemetry());
    expect(res.upcomingCueText).toBeNull();

    // t = 30s: advances to step_final (20s duration, final step)
    res = tickSession(res.state, 30_000, makeTelemetry());
    expect(res.state.stepIndex).toBe(2);

    // t = 46s (remaining = 4s on final step): NO upcomingCueText
    res = tickSession(res.state, 46_000, makeTelemetry());
    expect(res.upcomingCueText).toBeNull();
  });

  it('joins multiple cues crossed in a single tick (same offsetSec and throttled tab jump) without dropping any', () => {
    const multiCueProtocol: CalibrationProtocol = {
      id: 'multi_cue_test',
      name: 'Multi Cue Test',
      shortName: 'Multi Cue',
      estimatedMinutes: 1,
      description: 'Tests simultaneous and throttled cues',
      purpose: 'Unit test',
      steps: [
        {
          id: 'step_multi',
          phase: 'erg',
          title: 'Multi Cue Step',
          instruction: 'HOLD 200 W',
          targetPowerW: 200,
          durationSec: 30,
          cues: [
            { offsetSec: 0, text: 'First at zero' },
            { offsetSec: 0, text: 'Second at zero' },
            { offsetSec: 5, text: 'Five seconds in' },
            { offsetSec: 10, text: 'Ten seconds in' },
            { offsetSec: 15, text: 'Fifteen seconds in' },
          ],
        },
      ],
    };

    let res = startSession(multiCueProtocol, 0);

    // Same offsetSec (0): both cues crossed on first tick
    res = tickSession(res.state, 250, makeTelemetry());
    expect(res.cueText).toBe('First at zero · Second at zero');
    expect(res.state.nextCueIndex).toBe(2);

    // Throttled tab jumps directly to t = 16s: crosses 5s, 10s, and 15s cues in one tick
    res = tickSession(res.state, 16_000, makeTelemetry());
    expect(res.cueText).toBe('Five seconds in · Ten seconds in · Fifteen seconds in');
    expect(res.state.nextCueIndex).toBe(5);

    // Subsequent tick has no remaining cues
    res = tickSession(res.state, 17_000, makeTelemetry());
    expect(res.cueText).toBeNull();
  });

  it('computes dynamic remaining seconds in upcomingCueText when a throttled tick enters <=5s at 2s left', () => {
    const throttledProtocol: CalibrationProtocol = {
      id: 'throttled_upcoming_test',
      name: 'Throttled Upcoming Test',
      shortName: 'Throttled',
      estimatedMinutes: 1,
      description: 'Tests dynamic upcoming countdown seconds',
      purpose: 'Unit test',
      steps: [
        {
          id: 'step_1',
          phase: 'erg',
          title: 'Step 1',
          instruction: 'HOLD 180 W',
          targetPowerW: 180,
          durationSec: 20,
        },
        {
          id: 'step_2',
          phase: 'sprint',
          title: 'Step 2',
          instruction: 'SPRINT NOW',
          targetServo: 1100,
          durationSec: 10,
        },
      ],
    };

    let res = startSession(throttledProtocol, 0);
    // Normal tick at t = 10s (remaining = 10s > 5s)
    res = tickSession(res.state, 10_000, makeTelemetry());
    expect(res.upcomingCueText).toBeNull();

    // Throttled tick resumes at t = 18s (remaining = 2s <= 5s)
    res = tickSession(res.state, 18_000, makeTelemetry());
    expect(res.upcomingCueText).toBe('Next in 2 seconds: SPRINT NOW');

    // Does not repeat on subsequent tick at t = 19s
    res = tickSession(res.state, 19_000, makeTelemetry());
    expect(res.upcomingCueText).toBeNull();
  });
});

describe('Calibration CSV export', () => {
  it('outputs the exact 16-column header (with target_power_w at index 15) and formats rows accurately', () => {
    expect(CALIBRATION_CSV_COLUMNS).toHaveLength(16);
    expect(CALIBRATION_CSV_COLUMNS[15]).toBe('target_power_w');
    expect(CALIBRATION_CSV_HEADER).toBe(
      'timestamp_ms,elapsed_s,protocol_id,step_index,step_id,phase,target_servo,actual_servo,flywheel_ticks,roller_speed_mps,roller_speed_mph,roller_watts,pm_watts,pm_cadence,pcb_temp_c,target_power_w',
    );

    const servoRow: CalibrationSampleRow = {
      timestampMs: 1700000000250,
      elapsedSec: 12.5,
      protocolId: 'speed_sweep',
      stepIndex: 2,
      stepId: 'servo_1300_mph_15',
      phase: 'hold',
      targetServo: 1300,
      actualServo: 1298,
      flywheelTicks: 4567,
      rollerSpeedMps: 6.7056,
      rollerSpeedMph: 15.0,
      rollerWatts: 185,
      pmWatts: 192,
      pmCadence: 88,
      pcbTempC: 34,
      targetPowerW: null,
    };

    const ergRow: CalibrationSampleRow = {
      ...servoRow,
      stepId: 'erg_ramp_1',
      phase: 'erg',
      targetServo: null,
      targetPowerW: 175,
    };

    const csv = buildCalibrationCsv([servoRow, ergRow]);
    const lines = csv.trimEnd().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(CALIBRATION_CSV_HEADER);
    expect(lines[1]).toBe(
      '1700000000250,12.500,speed_sweep,2,servo_1300_mph_15,hold,1300,1298,4567,6.7056,15.000,185,192,88,34,',
    );
    expect(lines[2]).toBe(
      '1700000000250,12.500,speed_sweep,2,erg_ramp_1,erg,,1298,4567,6.7056,15.000,185,192,88,34,175',
    );
  });

  it('renders null/missing telemetry fields as empty CSV cells across all 16 columns', () => {
    const row: CalibrationSampleRow = {
      timestampMs: 1000,
      elapsedSec: 0.25,
      protocolId: 'coastdown',
      stepIndex: 0,
      stepId: 'mag_off_spinup_1',
      phase: 'spinup',
      targetServo: 2000,
      actualServo: null,
      flywheelTicks: null,
      rollerSpeedMps: null,
      rollerSpeedMph: null,
      rollerWatts: null,
      pmWatts: null,
      pmCadence: null,
      pcbTempC: null,
    };

    const csv = buildCalibrationCsv([row]);
    const dataLine = csv.trimEnd().split('\n')[1];
    expect(dataLine).toBe('1000,0.250,coastdown,0,mag_off_spinup_1,spinup,2000,,,,,,,,,');
    expect(dataLine.split(',')).toHaveLength(16);
  });

  it('records target_power_w in CSV for steady & ramped ERG and leaves it blank for servo, grade, and basic steps', () => {
    const proto: CalibrationProtocol = {
      id: 'csv_modes',
      name: 'CSV Modes',
      shortName: 'CSV Modes',
      estimatedMinutes: 1,
      description: 'Checks CSV target_power_w across all control modes',
      purpose: 'Unit test',
      steps: [
        { id: 's_servo', phase: 'hold', title: 'Servo', instruction: 'H', targetServo: 1200, durationSec: 10 },
        { id: 's_grade', phase: 'hold', title: 'Grade', instruction: 'H', targetGradePct: 4, durationSec: 10 },
        { id: 's_basic', phase: 'hold', title: 'Basic', instruction: 'H', targetBasicPct: 30, durationSec: 10 },
        { id: 's_erg', phase: 'erg', title: 'ERG', instruction: 'H', targetPowerW: 225, durationSec: 10 },
        {
          id: 's_ramp',
          phase: 'erg',
          title: 'Ramp',
          instruction: 'H',
          targetPowerW: 100,
          targetPowerEndW: 200,
          durationSec: 10,
        },
      ],
    };

    let res = startSession(proto, 0);
    res = tickSession(res.state, 1_000, makeTelemetry()); // servo
    res = nextStep(res.state, 2_000, false);
    res = tickSession(res.state, 3_000, makeTelemetry()); // grade
    res = nextStep(res.state, 4_000, false);
    res = tickSession(res.state, 5_000, makeTelemetry()); // basic
    res = nextStep(res.state, 6_000, false);
    res = tickSession(res.state, 7_000, makeTelemetry()); // steady erg 225W
    res = nextStep(res.state, 8_000, false);
    res = tickSession(res.state, 13_000, makeTelemetry()); // ramp at 5s of 10s -> 150W

    const lines = buildCalibrationCsv(res.state.samples).trimEnd().split('\n').slice(1);
    expect(lines).toHaveLength(5);
    expect(lines[0].split(',')[15]).toBe('');
    expect(lines[1].split(',')[15]).toBe('');
    expect(lines[2].split(',')[15]).toBe('');
    expect(lines[3].split(',')[15]).toBe('225');
    expect(lines[4].split(',')[15]).toBe('150');
  });

  it('escapes commas, quotes, and newlines per RFC 4180', () => {
    expect(escapeCsvField('plain')).toBe('plain');
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvField(null)).toBe('');
    expect(escapeCsvField(undefined)).toBe('');
  });

  it('formats and sanitizes CSV download filenames for shipped and arbitrary custom protocol IDs', () => {
    const date = new Date(2026, 4, 9, 8, 5, 3); // 2026-05-09 08:05:03 local
    expect(formatCalibrationCsvFilename('thermal_soak', date)).toBe(
      'irt-cal-thermal_soak-2026-05-09_08-05-03.csv',
    );
    expect(formatCalibrationCsvFilename('My / Sweet Spot! 2×20 (v2).zwo', date)).toBe(
      'irt-cal-my_sweet_spot_2_20_v2-2026-05-09_08-05-03.csv',
    );
    expect(formatCalibrationCsvFilename('   ///   ', date)).toBe(
      'irt-cal-workout-2026-05-09_08-05-03.csv',
    );
    const longId = 'a'.repeat(80);
    const longName = formatCalibrationCsvFilename(longId, date);
    expect(longName).toBe(`irt-cal-${'a'.repeat(48)}-2026-05-09_08-05-03.csv`);
  });
});

describe('Calibration CSV Web Share API', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports unsupported when navigator.share is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    expect(canShareCsvFiles()).toBe(false);
    await expect(shareCsvFile('test.csv', 'a,b\n1,2\n')).resolves.toBe('unsupported');
  });

  it('shares a CSV File via navigator.share when supported', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const canShare = vi.fn().mockReturnValue(true);
    vi.stubGlobal('navigator', { share, canShare });

    expect(canShareCsvFiles()).toBe(true);
    const result = await shareCsvFile('irt-cal-full_suite.csv', 'a,b\n1,2\n', 'IRT Full Suite');
    expect(result).toBe('shared');
    expect(share).toHaveBeenCalledTimes(1);
    const arg = share.mock.calls[0][0];
    expect(arg.title).toBe('IRT Full Suite');
    expect(arg.files).toHaveLength(1);
    expect(arg.files[0].name).toBe('irt-cal-full_suite.csv');
  });

  it('returns cancelled without throwing when user dismisses share sheet (AbortError)', async () => {
    const abortErr = new Error('User cancelled');
    abortErr.name = 'AbortError';
    const share = vi.fn().mockRejectedValue(abortErr);
    const canShare = vi.fn().mockReturnValue(true);
    vi.stubGlobal('navigator', { share, canShare });

    await expect(shareCsvFile('irt-cal-full_suite.csv', 'a,b\n')).resolves.toBe('cancelled');
  });
});

describe('Phase 5.2 Verification Ride & ERG step transitions', () => {
  it('loads verification_ride with 47 min curriculum (10 min Mag-OFF tire warm-up + sweet-spot, ERG, sprints, coastdowns, thermal check)', () => {
    const proto = loadShippedProtocol('verification_ride');
    expect(proto.id).toBe('verification_ride');
    expect(proto.estimatedMinutes).toBe(47);
    const totalSec = proto.steps.reduce((sum, s) => sum + (s.durationSec ?? 0), 0);
    expect(totalSec).toBe(47 * 60);
    expect(proto.steps[0].id).toBe('verify_warmup_easy');
    expect(proto.steps[0].durationSec).toBe(DEFAULT_TIRE_WARMUP_MIN * 60);
    expect(proto.steps[0].targetServo).toBe(SERVO_LIMITS.PARKED_OFF);

    expect(proto.steps.some((s) => s.id.includes('warmup'))).toBe(true);
    expect(proto.steps.some((s) => s.id.includes('sweetspot'))).toBe(true);
    const ergSteps = proto.steps.filter((s) => s.phase === 'erg');
    expect(ergSteps.map((s) => s.targetPowerW)).toEqual([150, 220, 275, 140]);
    expect(proto.steps.filter((s) => s.phase === 'sprint')).toHaveLength(3);
    expect(proto.steps.filter((s) => s.phase === 'coastdown')).toHaveLength(3);
    expect(proto.steps.some((s) => s.id === 'verify_thermal_check')).toBe(true);
  });

  it('emits ergCommand on ERG steps, clears target_servo and records target_power_w in CSV, and re-emits servoCommand when returning to servo steps', () => {
    const proto = loadShippedProtocol('verification_ride');
    let res = startSession(proto, 1000);
    expect(res.servoCommand).toBe(SERVO_LIMITS.PARKED_OFF);
    expect(res.ergCommand).toBeNull();

    // Advance to first ERG step (verify_erg_150w)
    const ergIndex = proto.steps.findIndex((s) => s.id === 'verify_erg_150w');
    expect(ergIndex).toBeGreaterThan(0);
    for (let i = 0; i < ergIndex - 1; i++) {
      res = nextStep(res.state, 2000 + i * 1000, false);
    }
    res = nextStep(res.state, 10000, false);
    expect(getCurrentStep(res.state)?.id).toBe('verify_erg_150w');
    expect(res.ergCommand).toBe(150);
    expect(res.servoCommand).toBeNull();

    // Record a sample during ERG step -> target_servo is blank, target_power_w is 150 in CSV
    res = tickSession(res.state, 10250, makeTelemetry(), { recordSample: true });
    expect(res.state.samples).toHaveLength(1);
    expect(res.state.samples[0].targetServo).toBeNull();
    expect(res.state.samples[0].targetPowerW).toBe(150);
    const csv = buildCalibrationCsv(res.state.samples);
    const dataRow = csv.trim().split('\n')[1].split(',');
    expect(dataRow[6]).toBe(''); // target_servo column
    expect(dataRow[15]).toBe('150'); // target_power_w column

    // Advance through remaining ERG steps and back to pre-sprint servo step
    res = nextStep(res.state, 20000, false); // 220 W
    expect(res.ergCommand).toBe(220);
    res = nextStep(res.state, 30000, false); // 275 W
    expect(res.ergCommand).toBe(275);
    res = nextStep(res.state, 40000, false); // 140 W
    expect(res.ergCommand).toBe(140);
    res = nextStep(res.state, 50000, false); // verify_pre_sprint_rest (servo 1400)
    expect(res.ergCommand).toBeNull();
    expect(res.servoCommand).toBe(1400);
  });

  it('builds RAM-only Page 0xF3 override to disable and restore roller PM pass-through', () => {
    const existing = {
      powerMeterId: 40894,
      adjustSeconds: 5,
      averageSeconds: 3,
      servoSmoothingSteps: 4,
      minAdjustSpeedMps: 40,
    };
    const disabled = buildRollerPmOverride(existing, ROLLER_PM_DISABLED_ID);
    expect(disabled).toEqual({
      powerMeterId: 0xffff,
      adjustSeconds: 5,
      averageSeconds: 3,
      servoSmoothingSteps: 4,
      minAdjustSpeedMps: 40,
      persist: false,
    });

    const restored = buildRollerPmOverride(existing, 40894);
    expect(restored.powerMeterId).toBe(40894);
    expect(restored.persist).toBe(false);

    const fallback = buildRollerPmOverride(null, ROLLER_PM_DISABLED_ID);
    expect(fallback).toEqual({
      powerMeterId: 0xffff,
      adjustSeconds: 3,
      averageSeconds: 3,
      servoSmoothingSteps: 4,
      minAdjustSpeedMps: 40,
      persist: false,
    });
  });
});
