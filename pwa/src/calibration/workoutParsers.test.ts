import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_THERMAL_DURATION_MIN,
  DEFAULT_THERMAL_SERVO,
  DEFAULT_THERMAL_SPEED_MPH,
  DEFAULT_TIRE_WARMUP_MIN,
  PHASE_LABELS,
  estimateProtocolMinutes,
  formatDurationMmSs,
  formatStepSummary,
} from './protocols';
import {
  IRT_WORKOUT_SCHEMA_V1,
  WorkoutValidationError,
  flattenWorkoutSteps,
  parseWorkoutJson,
  serializeProtocolToWorkoutJson,
  slugifyProtocolId,
  validateWorkout,
} from './workoutSchema';
import { parseZwoWorkout } from './zwoParser';
import { parseMrcErgWorkout } from './mrcErgParser';
import {
  WORKOUT_MANIFEST_URL,
  WorkoutManifest,
  detectWorkoutFormat,
  loadShippedWorkouts,
  parseWorkoutFile,
} from './workoutLoader';
import {
  CUSTOM_WORKOUTS_STORAGE_KEY,
  DEFAULT_FTP_W,
  FTP_MAX_W,
  FTP_MIN_W,
  StorageLike,
  StoredCustomWorkout,
  USER_FTP_STORAGE_KEY,
  deleteStoredCustomWorkout,
  hydrateCustomWorkouts,
  loadSavedFtpW,
  loadStoredCustomWorkouts,
  saveFtpW,
  saveStoredCustomWorkouts,
  upsertStoredCustomWorkout,
} from './workoutStorage';

async function readRepoFile(relativeFromRepoRoot: string): Promise<string> {
  // @ts-expect-error -- Vitest executes under Node; browser tsconfig omits @types/node
  const fs = (await import('node:fs')) as { readFileSync(path: URL, encoding: 'utf8'): string };
  return fs.readFileSync(new URL(`../../${relativeFromRepoRoot}`, import.meta.url), 'utf8');
}

function createMemoryStorage(opts?: { throwOnSet?: boolean }): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string): string | null {
      return data.has(key) ? data.get(key)! : null;
    },
    setItem(key: string, value: string): void {
      if (opts?.throwOnSet) {
        throw new Error('QuotaExceededError');
      }
      data.set(key, value);
    },
    removeItem(key: string): void {
      data.delete(key);
    },
  };
}

describe('Shipped public/workouts/*.json & manifest.json', () => {
  it('validates manifest.json and all 10 shipped workout files in exact order', async () => {
    const manifestText = await readRepoFile('public/workouts/manifest.json');
    const manifest = JSON.parse(manifestText) as WorkoutManifest;

    expect(manifest.schema).toBe('irt-workout-manifest/v1');
    expect(manifest.workouts.map((w) => w.id)).toEqual([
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

    for (const entry of manifest.workouts) {
      expect(entry.path).toBe(`./workouts/${entry.id}.json`);
      expect(['calibration', 'verification']).toContain(entry.category);

      const raw = await readRepoFile(`public/workouts/${entry.id}.json`);
      const rawDoc = JSON.parse(raw) as Record<string, unknown>;
      expect(rawDoc.params).toBeUndefined();
      expect(raw).not.toContain('"whenParam"');
      expect(raw).not.toContain('"paramBindings"');

      const parsed = parseWorkoutJson(raw, { defaultId: entry.id, sourceFormat: 'shipped' });
      expect(parsed.id).toBe(entry.id);
      expect(parsed.sourceFormat).toBe('shipped');
      expect(parsed.steps.length).toBeGreaterThan(0);
      expect(parsed.estimatedMinutes).toBeGreaterThan(0);
      expect(parsed.defaults?.autoRecordAntLog).toBe(true);
      expect(parsed.description).not.toMatch(/\{\{.*\}\}/);
      for (const step of parsed.steps) {
        expect(step.title).not.toMatch(/\{\{.*\}\}/);
        expect(step.instruction).not.toMatch(/\{\{.*\}\}/);
      }
      if (entry.id === 'erg_pm_paired_check' || entry.id === 'erg_characterization') {
        expect(parsed.defaults?.standaloneRollerPm).toBe(false);
      } else {
        expect(parsed.defaults?.standaloneRollerPm).toBe(true);
      }
    }
  });

  it('matches exact step counts, IDs, and static values for full_suite.json', async () => {
    const raw = await readRepoFile('public/workouts/full_suite.json');
    const proto = parseWorkoutJson(raw, { sourceFormat: 'shipped' });

    expect(proto.steps).toHaveLength(36);
    expect(proto.steps[0].id).toBe('thermal_soak__tire_warmup');
    expect(proto.steps[0].durationSec).toBe(DEFAULT_TIRE_WARMUP_MIN * 60);
    expect(proto.steps[1].id).toBe('thermal_soak__thermal_hold');
    expect(proto.steps[1].title).toBe('Heat-Soak · Servo 1150 @ 15 mph');
    expect(proto.steps[1].instruction).toBe('HOLD 15 MPH STEADY');
    expect(proto.steps[1].targetServo).toBe(DEFAULT_THERMAL_SERVO);
    expect(proto.steps[1].targetSpeedMph).toBe(DEFAULT_THERMAL_SPEED_MPH);
    expect(proto.steps[1].durationSec).toBe(DEFAULT_THERMAL_DURATION_MIN * 60);
    expect(proto.steps[2].id).toBe('thermal_soak__thermal_cooldown');
    expect(proto.steps[3].id).toBe('transition__to_coastdown');
    expect(proto.steps.filter((s) => s.id.startsWith('coastdown__'))).toHaveLength(10);
    expect(proto.steps.some((s) => s.id === 'transition__to_speed_sweep')).toBe(true);
    expect(proto.steps.filter((s) => s.id.startsWith('speed_sweep__servo_1450_'))).toHaveLength(0);
    expect(proto.steps.filter((s) => s.id.startsWith('speed_sweep__'))).toHaveLength(11);
    expect(proto.steps.some((s) => s.id === 'transition__to_sprints')).toBe(true);
    expect(proto.steps.filter((s) => s.id.startsWith('sprints__cycle_'))).toHaveLength(9);
    for (const step of proto.steps) {
      expect(step.title).not.toMatch(/\(\d+\s*(min|s)\)$/);
    }
  });

  it('matches exact step counts, IDs, and durations for verification_ride.json', async () => {
    const raw = await readRepoFile('public/workouts/verification_ride.json');
    const proto = parseWorkoutJson(raw, { sourceFormat: 'shipped' });

    expect(proto.steps).toHaveLength(26);
    expect(proto.estimatedMinutes).toBe(47);
    expect(proto.steps[0].id).toBe('verify_warmup_easy');
    expect(proto.steps[0].durationSec).toBe(DEFAULT_TIRE_WARMUP_MIN * 60);
    expect(proto.steps.map((s) => s.id)).toContain('verify_erg_150w');
    expect(proto.steps.map((s) => s.id)).toContain('verify_erg_220w');
    expect(proto.steps.map((s) => s.id)).toContain('verify_erg_275w');
    expect(proto.steps.map((s) => s.id)).toContain('verify_erg_140w');
    expect(proto.steps.map((s) => s.id)).toContain('verify_sprint_3_recovery');
    expect(proto.steps.map((s) => s.id)).toContain('verify_thermal_check');
    expect(proto.steps[proto.steps.length - 1].id).toBe('verify_cooldown');
  });

  it('matches exact step counts and durations for erg_pm_paired_check.json', async () => {
    const ergRaw = await readRepoFile('public/workouts/erg_pm_paired_check.json');
    const erg = parseWorkoutJson(ergRaw, { sourceFormat: 'shipped' });
    expect(erg.steps).toHaveLength(26);
    expect(erg.estimatedMinutes).toBe(55);
    expect(erg.steps.slice(1, 5).map((s) => s.targetPowerW)).toEqual([150, 220, 275, 140]);
    expect(erg.steps.slice(1, 5).every((s) => s.durationSec === 90)).toBe(true);
    expect(erg.defaults).toEqual({ standaloneRollerPm: false, autoRecordAntLog: true });
  });

  it('validates erg_characterization.json Phase 20 excitation blocks, cues, Mag-OFF, and ~45 min duration', async () => {
    const raw = await readRepoFile('public/workouts/erg_characterization.json');
    const proto = parseWorkoutJson(raw, { sourceFormat: 'shipped' });

    expect(proto.id).toBe('erg_characterization');
    expect(proto.defaults).toEqual({ standaloneRollerPm: false, autoRecordAntLog: true });
    expect(proto.estimatedMinutes).toBe(45);

    // 10 min warm-up
    expect(proto.steps[0].phase).toBe('erg');
    expect(proto.steps[0].durationSec).toBe(600);

    // ERG steps at fixed cadence: 150 -> 200 -> 250 -> 200 -> 300 -> 150 W (60 s each)
    const ergSteps = proto.steps.filter((s) => s.id.startsWith('erg_step_'));
    expect(ergSteps.map((s) => s.targetPowerW)).toEqual([150, 200, 250, 200, 300, 150]);
    expect(ergSteps.every((s) => s.durationSec === 60)).toBe(true);

    // Cadence sweep at 200 W: 4 x 60 s with 70/80/90/100 rpm cues
    const cadSteps = proto.steps.filter((s) => /^cad_sweep_\d+rpm$/.test(s.id));
    expect(cadSteps.map((s) => s.targetCadenceRpm)).toEqual([70, 80, 90, 100]);
    expect(cadSteps.every((s) => s.targetPowerW === 200 && s.durationSec === 60)).toBe(true);
    expect(cadSteps.every((s) => (s.cues?.length ?? 0) > 0)).toBe(true);

    // Gear-change block at 200 W: 4 x 45 s with shift cues
    const gearSteps = proto.steps.filter((s) => s.id.startsWith('gear_change_'));
    expect(gearSteps).toHaveLength(4);
    expect(gearSteps.every((s) => s.targetPowerW === 200 && s.durationSec === 45)).toBe(true);
    expect(gearSteps.every((s) => (s.cues?.length ?? 0) > 0)).toBe(true);

    // Thermal block: 10 min steady 250 W
    const thermalStep = proto.steps.find((s) => s.id === 'thermal_block_250w');
    expect(thermalStep?.targetPowerW).toBe(250);
    expect(thermalStep?.durationSec).toBe(600);

    // Mag-OFF / Basic 0% block: 2 x 60 s at 2 distinct speeds
    const magOffSteps = proto.steps.filter((s) => s.id.startsWith('magoff_'));
    expect(magOffSteps).toHaveLength(2);
    expect(magOffSteps.every((s) => s.targetBasicPct === 0 && s.durationSec === 60)).toBe(true);
    expect(new Set(magOffSteps.map((s) => s.targetSpeedMph)).size).toBe(2);

    // Cool-down (3–5 min easy)
    const cooldown = proto.steps[proto.steps.length - 1];
    expect(cooldown.phase).toBe('cooldown');
    expect(cooldown.durationSec).toBeGreaterThanOrEqual(180);
    expect(cooldown.durationSec).toBeLessThanOrEqual(300);
  });

  it('matches exact step IDs, counts, and durations for thermal_soak, coastdown, speed_sweep, and sprints', async () => {
    // thermal_soak
    const thermal = parseWorkoutJson(await readRepoFile('public/workouts/thermal_soak.json'));
    expect(thermal.steps).toHaveLength(3);
    expect(thermal.estimatedMinutes).toBe(28);
    expect(thermal.steps[0].id).toBe('tire_warmup');
    expect(thermal.steps[0].durationSec).toBe(600);
    expect(thermal.steps[1].id).toBe('thermal_hold');
    expect(thermal.steps[1].title).toBe('Heat-Soak · Servo 1150 @ 15 mph');
    expect(thermal.steps[1].instruction).toBe('HOLD 15 MPH STEADY');
    expect(thermal.steps[1].targetServo).toBe(1150);
    expect(thermal.steps[1].targetSpeedMph).toBe(15);
    expect(thermal.steps[1].durationSec).toBe(900);
    expect(thermal.steps[2].id).toBe('thermal_cooldown');
    expect(thermal.steps[2].durationSec).toBe(180);

    // coastdown
    const coast = parseWorkoutJson(await readRepoFile('public/workouts/coastdown.json'));
    expect(coast.steps).toHaveLength(11);
    expect(coast.estimatedMinutes).toBe(13);
    expect(coast.steps.map((s) => s.id)).toEqual([
      'tire_warmup',
      'mag_off_spinup_1',
      'mag_off_coast_1',
      'mag_off_spinup_2',
      'mag_off_coast_2',
      'mag_off_spinup_3',
      'mag_off_coast_3',
      'mag_1100_spinup_1',
      'mag_1100_coast_1',
      'mag_1100_spinup_2',
      'mag_1100_coast_2',
    ]);

    // speed_sweep
    const sweep = parseWorkoutJson(await readRepoFile('public/workouts/speed_sweep.json'));
    expect(sweep.steps).toHaveLength(12);
    expect(sweep.estimatedMinutes).toBe(13);
    expect(sweep.steps[0].id).toBe('tire_warmup');
    expect(sweep.steps.filter((s) => s.id.startsWith('servo_1450_'))).toHaveLength(0);
    expect(sweep.steps[1].id).toBe('servo_1300_mph_10');
    expect(sweep.steps[11].id).toBe('servo_900_mph_15');

    // sprints
    const sprints = parseWorkoutJson(await readRepoFile('public/workouts/sprints.json'));
    expect(sprints.steps).toHaveLength(10);
    expect(sprints.estimatedMinutes).toBe(12);
    expect(sprints.steps.map((s) => s.id)).toEqual([
      'tire_warmup',
      'cycle_1_steady',
      'cycle_1_sprint',
      'cycle_1_stop',
      'cycle_2_steady',
      'cycle_2_sprint',
      'cycle_2_stop',
      'cycle_3_steady',
      'cycle_3_sprint',
      'cycle_3_stop',
    ]);
  });
});

describe('protocols.ts pure helpers', () => {
  it('formats MM:SS durations and handles edge values', () => {
    expect(formatDurationMmSs(0)).toBe('00:00');
    expect(formatDurationMmSs(-10)).toBe('00:00');
    expect(formatDurationMmSs(5)).toBe('00:05');
    expect(formatDurationMmSs(90)).toBe('01:30');
    expect(formatDurationMmSs(600)).toBe('10:00');
    expect(formatDurationMmSs(3661)).toBe('61:01');
  });

  it('estimates protocol minutes cleanly', () => {
    expect(estimateProtocolMinutes([])).toBe(0);
    expect(
      estimateProtocolMinutes([
        {
          id: 's1',
          phase: 'erg',
          title: 'Short',
          instruction: 'GO',
          targetPowerW: 150,
          durationSec: 10,
        },
      ]),
    ).toBe(1);
    expect(PHASE_LABELS.spinup).toBe('SPIN-UP');
    expect(PHASE_LABELS.cooldown).toBe('COOLDOWN');
  });

  it('formats step summaries across all control modes, triggers, ramps, and cadence', () => {
    expect(
      formatStepSummary({
        id: 'erg_steady',
        phase: 'erg',
        title: 'Steady',
        instruction: 'HOLD',
        targetPowerW: 230,
        durationSec: 90,
        targetCadenceRpm: 95,
      }),
    ).toBe('ERG 230 W · 01:30 · 95 rpm');

    expect(
      formatStepSummary({
        id: 'erg_ramp',
        phase: 'erg',
        title: 'Warmup',
        instruction: 'RAMP',
        targetPowerW: 110,
        targetPowerEndW: 210,
        durationSec: 600,
      }),
    ).toBe('ERG 110→210 W · 10:00');

    expect(
      formatStepSummary(
        {
          id: 'erg_ramp_live',
          phase: 'erg',
          title: 'Warmup',
          instruction: 'RAMP',
          targetPowerW: 110,
          targetPowerEndW: 210,
          durationSec: 600,
        },
        { livePowerW: 145 },
      ),
    ).toBe('ERG 145 W (110→210 W) · 10:00');

    expect(
      formatStepSummary({
        id: 'grade_climb',
        phase: 'hold',
        title: 'Climb',
        instruction: 'CLIMB',
        targetGradePct: 4,
        durationSec: 120,
      }),
    ).toBe('Grade +4.0% · 02:00');

    expect(
      formatStepSummary({
        id: 'grade_descent',
        phase: 'hold',
        title: 'Descent',
        instruction: 'SPIN',
        targetGradePct: -2.5,
        durationSec: 60,
      }),
    ).toBe('Grade -2.5% · 01:00');

    expect(
      formatStepSummary({
        id: 'basic',
        phase: 'hold',
        title: 'Basic',
        instruction: 'HOLD',
        targetBasicPct: 25,
        durationSec: 60,
      }),
    ).toBe('Basic 25% · 01:00');

    expect(
      formatStepSummary({
        id: 'spinup',
        phase: 'spinup',
        title: 'Spinup',
        instruction: 'SPIN UP',
        targetServo: 2000,
        targetMinSpeedMph: 25,
      }),
    ).toBe('Servo 2000 · ≥25 mph');

    expect(
      formatStepSummary({
        id: 'coast',
        phase: 'coastdown',
        title: 'Coast',
        instruction: 'COAST',
        targetServo: 1100,
        targetMaxSpeedMph: 8,
      }),
    ).toBe('Servo 1100 · ≤8 mph');

    expect(
      formatStepSummary({
        id: 'hold_speed',
        phase: 'hold',
        title: 'Hold 15 mph',
        instruction: 'HOLD',
        targetServo: 1150,
        targetSpeedMph: 15,
        durationSec: 60,
      }),
    ).toBe('Servo 1150 · 01:00 · 15 mph');
  });
});

describe('workoutSchema.ts validation, repeat expansion, and round-trip serialization', () => {
  it('slugifies arbitrary names and filenames safely', () => {
    expect(slugifyProtocolId('Sweet Spot 2x20!.zwo')).toBe('sweet_spot_2x20');
    expect(slugifyProtocolId('   ---   ')).toBe('custom_workout');
    expect(slugifyProtocolId('My_Workout-v2.json')).toBe('my_workout-v2');
  });

  it('expands repeat blocks with idPrefix, {{i}}/{{n}}, cues, and nested repeats', () => {
    const expanded = flattenWorkoutSteps([
      {
        repeat: 2,
        idPrefix: 'set',
        steps: [
          {
            id: 'work',
            phase: 'erg',
            title: 'Set {{i}}/{{n}}',
            instruction: 'PUSH {{i}} OF {{n}}',
            targetPowerW: 250,
            durationSec: 60,
            cues: [{ offsetSec: 30, text: 'Halfway through {{i}}/{{n}}' }],
          },
        ],
      },
    ]);

    expect(expanded).toHaveLength(2);
    expect(expanded[0].id).toBe('set_1_work');
    expect(expanded[0].title).toBe('Set 1/2');
    expect(expanded[0].cues?.[0].text).toBe('Halfway through 1/2');
    expect(expanded[1].id).toBe('set_2_work');
    expect(expanded[1].instruction).toBe('PUSH 2 OF 2');
  });

  it('rejects invalid schema, out-of-bounds targets, conflicting control modes, missing triggers, duplicate IDs, and excessive repeat depth', () => {
    const baseValid = {
      schema: IRT_WORKOUT_SCHEMA_V1,
      id: 'test_ride',
      name: 'Test Ride',
      steps: [
        {
          id: 's1',
          phase: 'erg',
          title: 'Step 1',
          instruction: 'HOLD',
          targetPowerW: 200,
          durationSec: 60,
        },
      ],
    };

    // Wrong schema
    expect(() => validateWorkout({ ...baseValid, schema: 'wrong/v0' })).toThrow(WorkoutValidationError);

    // Out-of-bounds servo / power / grade / basic / cadence / duration / speed
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetPowerW: undefined, targetServo: 799 }],
      }),
    ).toThrow(WorkoutValidationError);
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetPowerW: 1501 }],
      }),
    ).toThrow(WorkoutValidationError);
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetPowerW: undefined, targetGradePct: 16 }],
      }),
    ).toThrow(WorkoutValidationError);
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetPowerW: undefined, targetBasicPct: 101 }],
      }),
    ).toThrow(WorkoutValidationError);
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetCadenceRpm: 25 }],
      }),
    ).toThrow(WorkoutValidationError);
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], durationSec: 0 }],
      }),
    ).toThrow(WorkoutValidationError);
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetSpeedMph: 65 }],
      }),
    ).toThrow(WorkoutValidationError);

    // Mutually exclusive control modes & missing control mode
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetServo: 1200 }],
      }),
    ).toThrow(WorkoutValidationError);
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], targetPowerW: undefined }],
      }),
    ).toThrow(WorkoutValidationError);

    // Missing trigger
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ ...baseValid.steps[0], durationSec: undefined }],
      }),
    ).toThrow(WorkoutValidationError);

    // Duplicate IDs
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [baseValid.steps[0], { ...baseValid.steps[0] }],
      }),
    ).toThrow(WorkoutValidationError);

    // Repeat depth > 4
    const makeNested = (depth: number): Record<string, unknown> =>
      depth === 0
        ? baseValid.steps[0]
        : { repeat: 1, idPrefix: `d${depth}`, steps: [makeNested(depth - 1)] };
    expect(() => validateWorkout({ ...baseValid, steps: [makeNested(5)] })).toThrow(
      WorkoutValidationError,
    );

    // Repeat count out of range
    expect(() =>
      validateWorkout({
        ...baseValid,
        steps: [{ repeat: 101, steps: baseValid.steps }],
      }),
    ).toThrow(WorkoutValidationError);

    // Malformed JSON
    expect(() => parseWorkoutJson('{ not valid json')).toThrow(WorkoutValidationError);
  });

  it('round-trips protocols through serializeProtocolToWorkoutJson() -> parseWorkoutJson()', async () => {
    const raw = await readRepoFile('public/workouts/thermal_soak.json');
    const parsed = parseWorkoutJson(raw);

    const exportedJson = serializeProtocolToWorkoutJson(parsed);
    const reimported = parseWorkoutJson(exportedJson);

    expect(reimported.id).toBe(parsed.id);
    expect(reimported.name).toBe(parsed.name);
    expect(reimported.defaults).toEqual(parsed.defaults);
    expect(reimported.steps).toHaveLength(3);
    expect(reimported.steps[1].targetServo).toBe(1150);
    expect(reimported.steps[1].durationSec).toBe(900);
  });
});

describe('zwoParser.ts (zero-dependency pure-TS XML parser)', () => {
  const sampleZwo = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<!-- TrainingPeaks & Intervals.icu style workout -->
<workout_file>
  <author>Coach Jane</author>
  <name>Sweet Spot &amp; VO2 & Sprints</name>
  <description><![CDATA[Mixed session with warmup, VO2 repeats & cooldown.]]></description>
  <workout>
    <Warmup Duration="300" PowerLow="0.50" PowerHigh="0.75" Cadence="85">
      <textevent timeoffset="10" message="Spin easy & settle in"/>
    </Warmup>
    <SteadyState Duration="180" PowerLow="0.88" Cadence="90"/>
    <IntervalsT Repeat="2" OnDuration="60" OffDuration="60" OnPower="1.30" OffPower="0.55" Cadence="100" CadenceResting="80">
      <TextEvent timeoffset="5" message="Hit interval 1 hard!"/>
      <textevent timeoffset="70" message="Recover smoothly"/>
      <textevent timeoffset="130" message="Second surge!"/>
    </IntervalsT>
    <Ramp Duration="120" PowerLow="0.90" PowerHigh="0.70"/>
    <FreeRide Duration="60" Cadence="85"/>
    <Cooldown Duration="180" PowerLow="0.45" PowerHigh="0.70"/>
  </workout>
</workout_file>`;

  it('parses Warmup, SteadyState, IntervalsT (with nested textevents), Ramp, FreeRide, Cooldown, and bare &', () => {
    const proto = parseZwoWorkout(sampleZwo, { ftpW: 250, filename: 'sweet-spot.zwo' });

    expect(proto.id).toBe('sweet-spot');
    expect(proto.name).toBe('Sweet Spot & VO2 & Sprints');
    expect(proto.description).toBe('Mixed session with warmup, VO2 repeats & cooldown.');
    expect(proto.sourceFormat).toBe('zwo');
    expect(proto.defaults).toEqual({ standaloneRollerPm: false, autoRecordAntLog: false });

    // Steps: Warmup + SteadyState + 2*(On+Off) + Ramp + FreeRide + Cooldown = 9 steps
    expect(proto.steps).toHaveLength(9);

    // Warmup: 50% -> 75% of 250W = 125 -> 188 W
    expect(proto.steps[0].phase).toBe('erg');
    expect(proto.steps[0].targetPowerW).toBe(125);
    expect(proto.steps[0].targetPowerEndW).toBe(188);
    expect(proto.steps[0].targetCadenceRpm).toBe(85);
    expect(proto.steps[0].cues).toEqual([{ offsetSec: 10, text: 'Spin easy & settle in' }]);

    // SteadyState using PowerLow attribute: 88% of 250W = 220 W
    expect(proto.steps[1].targetPowerW).toBe(220);
    expect(proto.steps[1].targetPowerEndW).toBeUndefined();
    expect(proto.steps[1].targetCadenceRpm).toBe(90);

    // IntervalsT: OnPower 1.30 >= 1.25 -> sprint phase; Off -> rest phase; cues mapped to child steps
    expect(proto.steps[2].phase).toBe('sprint');
    expect(proto.steps[2].targetPowerW).toBe(325);
    expect(proto.steps[2].targetCadenceRpm).toBe(100);
    expect(proto.steps[2].cues).toEqual([{ offsetSec: 5, text: 'Hit interval 1 hard!' }]);

    expect(proto.steps[3].phase).toBe('rest');
    expect(proto.steps[3].targetPowerW).toBe(138);
    expect(proto.steps[3].targetCadenceRpm).toBe(80);
    expect(proto.steps[3].cues).toEqual([{ offsetSec: 10, text: 'Recover smoothly' }]);

    expect(proto.steps[4].phase).toBe('sprint');
    expect(proto.steps[4].cues).toEqual([{ offsetSec: 10, text: 'Second surge!' }]);

    // Ramp preserves authored direction (downward 225 -> 175 W)
    expect(proto.steps[6].phase).toBe('erg');
    expect(proto.steps[6].targetPowerW).toBe(225);
    expect(proto.steps[6].targetPowerEndW).toBe(175);

    // FreeRide -> magnet parked (2000)
    expect(proto.steps[7].phase).toBe('hold');
    expect(proto.steps[7].targetServo).toBe(2000);
    expect(proto.steps[7].targetPowerW).toBeUndefined();

    // Cooldown normalizes PowerLow < PowerHigh (Intervals.icu style) downward: 175 -> 113 W
    expect(proto.steps[8].phase).toBe('cooldown');
    expect(proto.steps[8].targetPowerW).toBe(175);
    expect(proto.steps[8].targetPowerEndW).toBe(113);
  });

  it('normalizes Zwift-style Cooldown (PowerLow > PowerHigh) downward as well and re-scales on FTP change', () => {
    const zwiftCooldown = `<workout_file><name>CD Test</name><workout>
      <Cooldown Duration="300" PowerLow="0.75" PowerHigh="0.40"/>
    </workout></workout_file>`;

    const at200 = parseZwoWorkout(zwiftCooldown, { ftpW: 200 });
    expect(at200.steps[0].targetPowerW).toBe(150);
    expect(at200.steps[0].targetPowerEndW).toBe(80);

    const at300 = parseZwoWorkout(zwiftCooldown, { ftpW: 300 });
    expect(at300.steps[0].targetPowerW).toBe(225);
    expect(at300.steps[0].targetPowerEndW).toBe(120);
  });

  it('rejects malformed XML and missing workout elements', () => {
    expect(() => parseZwoWorkout('<workout_file><workout><SteadyState Duration="60" Power="0.8">', { ftpW: 250 })).toThrow(
      WorkoutValidationError,
    );
    expect(() => parseZwoWorkout('<workout_file><workout></wrong></workout_file>', { ftpW: 250 })).toThrow(
      WorkoutValidationError,
    );
    expect(() => parseZwoWorkout('<other></other>', { ftpW: 250 })).toThrow(WorkoutValidationError);
    expect(() => parseZwoWorkout('<workout_file><workout></workout></workout_file>', { ftpW: 250 })).toThrow(
      WorkoutValidationError,
    );
  });
});

describe('mrcErgParser.ts (.mrc & .erg parser)', () => {
  const sampleMrc = `[COURSE HEADER]
VERSION = 2
UNITS = ENGLISH
DESCRIPTION = Threshold Over-Unders
FILE NAME = threshold_ou.mrc
MINUTES PERCENT
[END COURSE HEADER]
[COURSE DATA]
0.00\t50
5.00\t75
5.00\t95
10.00\t95
10.00\t105
12.00\t105
12.00\t75
15.00\t45
[END COURSE DATA]
[COURSE TEXT]
15\tWarm up gradually\t10
310\tHold 95% steady\t10
615\tOver threshold!\t10
[END COURSE TEXT]`;

  const sampleErg = `[COURSE HEADER]
VERSION = 2
UNITS = ENGLISH
DESCRIPTION = Fixed Watt Erg Check
MINUTES WATTS
[END COURSE HEADER]
[COURSE DATA]
0.0\t150
2.0\t150
2.0\t220
4.0\t220
[END COURSE DATA]
[COURSE TEXT]
130\tSecond block at 220W
[END COURSE TEXT]`;

  it('parses .mrc ramps, vertical step transitions, [COURSE TEXT] global->step-relative mapping, and FTP scaling', () => {
    const at200 = parseMrcErgWorkout(sampleMrc, {
      format: 'mrc',
      ftpW: 200,
      filename: 'threshold_ou.mrc',
    });

    expect(at200.id).toBe('threshold_ou');
    expect(at200.name).toBe('Threshold Over-Unders');
    expect(at200.sourceFormat).toBe('mrc');
    expect(at200.defaults).toEqual({ standaloneRollerPm: false, autoRecordAntLog: false });
    expect(at200.steps).toHaveLength(4);
    expect(at200.estimatedMinutes).toBe(15);

    // Step 1: 0..5 min ramp 50% -> 75% of 200W = 100 -> 150 W
    expect(at200.steps[0].durationSec).toBe(300);
    expect(at200.steps[0].targetPowerW).toBe(100);
    expect(at200.steps[0].targetPowerEndW).toBe(150);
    expect(at200.steps[0].cues).toEqual([{ offsetSec: 15, text: 'Warm up gradually' }]);

    // Step 2: 5..10 min steady 95% = 190 W; cue at 310s -> offset 10s
    expect(at200.steps[1].durationSec).toBe(300);
    expect(at200.steps[1].targetPowerW).toBe(190);
    expect(at200.steps[1].targetPowerEndW).toBeUndefined();
    expect(at200.steps[1].cues).toEqual([{ offsetSec: 10, text: 'Hold 95% steady' }]);

    // Step 3: 10..12 min steady 105% = 210 W; cue at 615s -> offset 15s
    expect(at200.steps[2].durationSec).toBe(120);
    expect(at200.steps[2].targetPowerW).toBe(210);
    expect(at200.steps[2].cues).toEqual([{ offsetSec: 15, text: 'Over threshold!' }]);

    // Step 4: 12..15 min downward ramp -> cooldown phase
    expect(at200.steps[3].phase).toBe('cooldown');
    expect(at200.steps[3].targetPowerW).toBe(150);
    expect(at200.steps[3].targetPowerEndW).toBe(90);

    // Re-scale at 300 W FTP
    const at300 = parseMrcErgWorkout(sampleMrc, { format: 'mrc', ftpW: 300 });
    expect(at300.steps[1].targetPowerW).toBe(285);
    expect(at300.steps[2].targetPowerW).toBe(315);
  });

  it('parses .erg absolute watts directly regardless of FTP', () => {
    const erg = parseMrcErgWorkout(sampleErg, {
      format: 'erg',
      ftpW: 300,
      filename: 'fixed.erg',
    });

    expect(erg.sourceFormat).toBe('erg');
    expect(erg.steps).toHaveLength(2);
    expect(erg.steps[0].targetPowerW).toBe(150);
    expect(erg.steps[0].durationSec).toBe(120);
    expect(erg.steps[1].targetPowerW).toBe(220);
    expect(erg.steps[1].cues).toEqual([{ offsetSec: 10, text: 'Second block at 220W' }]);
  });

  it('rejects non-monotonic timestamps and invalid data sections', () => {
    const backwards = `[COURSE HEADER]
MINUTES PERCENT
[END COURSE HEADER]
[COURSE DATA]
0.0 50
5.0 75
4.0 80
[END COURSE DATA]`;
    expect(() => parseMrcErgWorkout(backwards, { format: 'mrc', ftpW: 250 })).toThrow(
      WorkoutValidationError,
    );

    expect(() => parseMrcErgWorkout('[COURSE HEADER]\n[END COURSE HEADER]', { format: 'erg', ftpW: 250 })).toThrow(
      WorkoutValidationError,
    );

    const outOfRange = `[COURSE DATA]
0.0 1600
2.0 1600
[END COURSE DATA]`;
    expect(() => parseMrcErgWorkout(outOfRange, { format: 'erg', ftpW: 250 })).toThrow(
      WorkoutValidationError,
    );
  });
});

describe('workoutLoader.ts', () => {
  it('detects format by filename extension or content sniffing', () => {
    expect(detectWorkoutFormat('ride.JSON')).toBe('json');
    expect(detectWorkoutFormat('ride.zwo')).toBe('zwo');
    expect(detectWorkoutFormat('ride.mrc')).toBe('mrc');
    expect(detectWorkoutFormat('ride.erg')).toBe('erg');
    expect(detectWorkoutFormat('unknown', '{"schema":"irt-workout/v1"}')).toBe('json');
    expect(detectWorkoutFormat('unknown', '<workout_file></workout_file>')).toBe('zwo');
    expect(detectWorkoutFormat('unknown', '[COURSE DATA]\n0 100')).toBe('mrc');
    expect(detectWorkoutFormat('unknown', 'MINUTES WATTS\n[COURSE DATA]\n0 100')).toBe('erg');
    expect(() => detectWorkoutFormat('notes.txt', 'hello world')).toThrow(WorkoutValidationError);
  });

  it('dispatches parseWorkoutFile across all formats', () => {
    const zwoProto = parseWorkoutFile(
      '<workout_file><name>Quick</name><workout><SteadyState Duration="60" Power="0.8"/></workout></workout_file>',
      'quick.zwo',
      { ftpW: 250 },
    );
    expect(zwoProto.sourceFormat).toBe('zwo');
    expect(zwoProto.steps[0].targetPowerW).toBe(200);
  });

  it('loads all 10 shipped workouts via loadShippedWorkouts with mocked fetchImpl', async () => {
    const fileMap = new Map<string, string>();
    const manifestText = await readRepoFile('public/workouts/manifest.json');
    fileMap.set(WORKOUT_MANIFEST_URL, manifestText);
    const manifest = JSON.parse(manifestText) as WorkoutManifest;
    for (const entry of manifest.workouts) {
      fileMap.set(entry.path, await readRepoFile(`public/workouts/${entry.id}.json`));
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const key = String(input);
      const body = fileMap.get(key);
      if (body === undefined) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(body, { status: 200 });
    });

    const protocols = await loadShippedWorkouts({ fetchImpl: fetchMock as unknown as typeof fetch });
    expect(protocols).toHaveLength(10);
    expect(protocols.map((p) => p.id)).toEqual(manifest.workouts.map((w) => w.id));
    expect(protocols.every((p) => p.sourceFormat === 'shipped')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(11);

    // HTTP failure surfaces cleanly
    await expect(
      loadShippedWorkouts({
        manifestUrl: './workouts/missing.json',
        fetchImpl: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/404/);
  });
});

describe('workoutStorage.ts', () => {
  it('persists and clamps FTP safely including SSR/null and quota errors', () => {
    expect(loadSavedFtpW(null)).toBe(DEFAULT_FTP_W);
    expect(saveFtpW(280, null)).toBe(280);

    const store = createMemoryStorage();
    expect(loadSavedFtpW(store)).toBe(DEFAULT_FTP_W);

    expect(saveFtpW(10, store)).toBe(FTP_MIN_W);
    expect(loadSavedFtpW(store)).toBe(FTP_MIN_W);

    expect(saveFtpW(999, store)).toBe(FTP_MAX_W);
    expect(loadSavedFtpW(store)).toBe(FTP_MAX_W);

    expect(saveFtpW(275.4, store)).toBe(275);
    expect(store.getItem(USER_FTP_STORAGE_KEY)).toBe('275');

    const quotaStore = createMemoryStorage({ throwOnSet: true });
    expect(saveFtpW(300, quotaStore)).toBe(300);
    expect(saveStoredCustomWorkouts([], quotaStore)).toBe(false);
  });

  it('stores, upserts, deletes, and re-hydrates raw workouts with live FTP re-scaling', () => {
    const store = createMemoryStorage();
    const zwoEntry: StoredCustomWorkout = {
      id: 'my_zwo',
      filename: 'my_zwo.zwo',
      format: 'zwo',
      rawText:
        '<workout_file><name>FTP Scale Test</name><workout><SteadyState Duration="120" Power="0.80"/></workout></workout_file>',
      importedAtIso: '2026-12-18T12:00:00.000Z',
    };
    const corruptEntry: StoredCustomWorkout = {
      id: 'bad_json',
      filename: 'bad.json',
      format: 'json',
      rawText: '{ broken',
      importedAtIso: '2026-12-18T12:01:00.000Z',
    };

    expect(upsertStoredCustomWorkout(zwoEntry, store)).toHaveLength(1);
    expect(upsertStoredCustomWorkout(corruptEntry, store)).toHaveLength(2);
    expect(loadStoredCustomWorkouts(store)).toHaveLength(2);
    expect(store.getItem(CUSTOM_WORKOUTS_STORAGE_KEY)).toBeTruthy();

    // Hydrate at 200 W -> 80% = 160 W, corrupt entry isolated in errors
    const h200 = hydrateCustomWorkouts(loadStoredCustomWorkouts(store), 200);
    expect(h200.protocols).toHaveLength(1);
    expect(h200.protocols[0].steps[0].targetPowerW).toBe(160);
    expect(h200.errors).toHaveLength(1);
    expect(h200.errors[0].id).toBe('bad_json');

    // Hydrate at 300 W -> 80% = 240 W (zero precision loss from raw text!)
    const h300 = hydrateCustomWorkouts(loadStoredCustomWorkouts(store), 300);
    expect(h300.protocols[0].steps[0].targetPowerW).toBe(240);

    // Upsert replaces existing id in place; delete removes by id
    const updatedZwo: StoredCustomWorkout = { ...zwoEntry, filename: 'renamed.zwo' };
    expect(upsertStoredCustomWorkout(updatedZwo, store)).toHaveLength(2);
    expect(deleteStoredCustomWorkout('bad_json', store).map((e) => e.id)).toEqual(['my_zwo']);
  });
});

describe('Adversarial audit regression tests (H-3, H-4, H-5, M-1, L-2)', () => {
  const validStep = {
    id: 's1',
    phase: 'erg' as const,
    title: 'Step 1',
    instruction: 'HOLD',
    targetPowerW: 200,
    durationSec: 60,
  };

  it('[H-3] caps expanded repeat step count at MAX_TOTAL_STEPS (500) to prevent nested repeat DoS', () => {
    // 4-deep repeat: 100^4 = 100,000,000 steps if uncapped; must abort fast with WorkoutValidationError.
    const nestedBomb = {
      schema: IRT_WORKOUT_SCHEMA_V1,
      name: 'Repeat Bomb',
      steps: [
        {
          repeat: 100,
          idPrefix: 'a',
          steps: [
            {
              repeat: 100,
              idPrefix: 'b',
              steps: [
                {
                  repeat: 100,
                  idPrefix: 'c',
                  steps: [
                    {
                      repeat: 100,
                      idPrefix: 'd',
                      steps: [validStep],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const startMs = Date.now();
    expect(() => validateWorkout(nestedBomb)).toThrow(WorkoutValidationError);
    expect(Date.now() - startMs).toBeLessThan(500);

    // Exactly 500 expanded steps is allowed; 501 is rejected.
    const exactly500 = flattenWorkoutSteps([
      {
        repeat: 5,
        idPrefix: 'outer',
        steps: [{ repeat: 100, idPrefix: 'inner', steps: [validStep] }],
      },
    ]);
    expect(exactly500).toHaveLength(500);

    expect(() =>
      flattenWorkoutSteps([
        {
          repeat: 5,
          idPrefix: 'outer',
          steps: [{ repeat: 100, idPrefix: 'inner', steps: [validStep] }],
        },
        { ...validStep, id: 'step_501' },
      ]),
    ).toThrow(WorkoutValidationError);
  });

  it('[H-3] rejects malformed cues (null, primitives, non-array, non-string text) inside and outside repeat blocks with WorkoutValidationError (never TypeError)', () => {
    const base = {
      schema: IRT_WORKOUT_SCHEMA_V1,
      name: 'Bad Cues',
    };

    const badCuePayloads = [
      // Top-level step with null / primitive cue items
      { ...base, steps: [{ ...validStep, cues: [null] }] },
      { ...base, steps: [{ ...validStep, cues: [42] }] },
      { ...base, steps: [{ ...validStep, cues: 'not-an-array' }] },
      // Inside repeat block with non-array cues, null cue, and non-string cue.text
      { ...base, steps: [{ repeat: 2, steps: [{ ...validStep, cues: 'not-an-array' }] }] },
      { ...base, steps: [{ repeat: 2, steps: [{ ...validStep, cues: [null] }] }] },
      { ...base, steps: [{ repeat: 2, steps: [{ ...validStep, cues: [{ offsetSec: 5, text: 123 }] }] }] },
    ];

    for (const payload of badCuePayloads) {
      expect(() => validateWorkout(payload)).toThrow(WorkoutValidationError);
    }
  });

  it('[H-4] rejects zero-step protocols in serializeProtocolToWorkoutJson()', () => {
    expect(() =>
      serializeProtocolToWorkoutJson({
        id: 'empty',
        name: 'Empty',
        shortName: 'Empty',
        estimatedMinutes: 0,
        description: '',
        purpose: '',
        steps: [],
      }),
    ).toThrow(WorkoutValidationError);
  });

  it('[H-5] handles out-of-range ZWO numeric XML entities without RangeError and strictly validates IntervalsT OffDuration', () => {
    const outOfRangeEntities = `<workout_file>
      <name>Entity &#99999999; &amp; &#x110000; &amp; &#65; &#x2192;</name>
      <workout>
        <SteadyState Duration="60" Power="0.8"/>
      </workout>
    </workout_file>`;
    const parsed = parseZwoWorkout(outOfRangeEntities, { ftpW: 250 });
    expect(parsed.name).toBe('Entity &#99999999; & &#x110000; & A →');

    // Non-numeric OffDuration must throw WorkoutValidationError instead of coercing to 0
    const badOffAlpha = `<workout_file><name>Bad Off</name><workout>
      <IntervalsT Repeat="2" OnDuration="60" OffDuration="abc" OnPower="1.0" OffPower="0.5"/>
    </workout></workout_file>`;
    expect(() => parseZwoWorkout(badOffAlpha, { ftpW: 250 })).toThrow(WorkoutValidationError);

    // Negative OffDuration must throw
    const badOffNeg = `<workout_file><name>Bad Off</name><workout>
      <IntervalsT Repeat="2" OnDuration="60" OffDuration="-10" OnPower="1.0" OffPower="0.5"/>
    </workout></workout_file>`;
    expect(() => parseZwoWorkout(badOffNeg, { ftpW: 250 })).toThrow(WorkoutValidationError);

    // OffDuration > 86400 must throw
    const badOffHuge = `<workout_file><name>Bad Off</name><workout>
      <IntervalsT Repeat="2" OnDuration="60" OffDuration="90000" OnPower="1.0" OffPower="0.5"/>
    </workout></workout_file>`;
    expect(() => parseZwoWorkout(badOffHuge, { ftpW: 250 })).toThrow(WorkoutValidationError);

    // Omitted or 0 OffDuration still valid
    const zeroOff = `<workout_file><name>Zero Off</name><workout>
      <IntervalsT Repeat="2" OnDuration="60" OffDuration="0" OnPower="1.0"/>
    </workout></workout_file>`;
    expect(parseZwoWorkout(zeroOff, { ftpW: 250 }).steps).toHaveLength(2);
  });

  it('[M-1] skips sub-0.5s vertical step transitions and parses multi-tab / space-delimited [COURSE TEXT] cleanly', () => {
    const mrcWithSubHalfSecAndCues = `[COURSE HEADER]
VERSION = 2
DESCRIPTION = Sub-0.5s Transition Test
MINUTES PERCENT
[END COURSE HEADER]
[COURSE DATA]
0.00\t50
5.00\t50
5.001\t90
10.00\t90
[END COURSE DATA]
[COURSE TEXT]
15\t\tMulti-tab cue\t\t10
315   Space cue with duration   12
360   Hold at 90
[END COURSE TEXT]`;

    const proto = parseMrcErgWorkout(mrcWithSubHalfSecAndCues, { format: 'mrc', ftpW: 200 });
    // 5.00 -> 5.001 rounds to 0s and must be skipped (no bogus 1s ramp!)
    expect(proto.steps).toHaveLength(2);
    expect(proto.steps[0].durationSec).toBe(300);
    expect(proto.steps[0].targetPowerW).toBe(100);
    expect(proto.steps[0].targetPowerEndW).toBeUndefined();
    expect(proto.steps[0].cues).toEqual([{ offsetSec: 15, text: 'Multi-tab cue' }]);

    expect(proto.steps[1].durationSec).toBe(300);
    expect(proto.steps[1].targetPowerW).toBe(180);
    expect(proto.steps[1].cues).toEqual([
      { offsetSec: 15, text: 'Space cue with duration' },
      { offsetSec: 60, text: 'Hold at 90' },
    ]);
  });

  it('[L-2] parses optional FTP from [COURSE HEADER] as fallback while options.ftpW overrides live', () => {
    const mrcWithHeaderFtp = `[COURSE HEADER]
VERSION = 2
DESCRIPTION = Header FTP Test
FTP = 300
MINUTES PERCENT
[END COURSE HEADER]
[COURSE DATA]
0.0\t50
2.0\t50
[END COURSE DATA]`;

    // No options.ftpW -> uses header FTP 300 W (50% = 150 W)
    const fromHeader = parseMrcErgWorkout(mrcWithHeaderFtp, { format: 'mrc' });
    expect(fromHeader.steps[0].targetPowerW).toBe(150);
    expect(fromHeader.purpose).toContain('300');

    // options.ftpW provided -> overrides header FTP live (50% of 200 W = 100 W), still notes header FTP
    const overridden = parseMrcErgWorkout(mrcWithHeaderFtp, { format: 'mrc', ftpW: 200 });
    expect(overridden.steps[0].targetPowerW).toBe(100);
    expect(overridden.purpose).toContain('200');
    expect(overridden.purpose).toContain('300');

    // Out-of-range header FTP (e.g. 999) is ignored; without options.ftpW .mrc rejects
    const badHeaderFtp = mrcWithHeaderFtp.replace('FTP = 300', 'FTP = 999');
    expect(() => parseMrcErgWorkout(badHeaderFtp, { format: 'mrc' })).toThrow(WorkoutValidationError);
  });
});
