import { describe, expect, it } from 'vitest';
import {
  actualServoPosition,
  baseResistanceWatts,
  basicPercentFromUserPos,
  DEFAULT_MODEL_SETTINGS,
  DEFAULT_STANDARD_LEVELS,
  eddyAOfX,
  eddySpeedFactor,
  evaluateOperatingPoint,
  getMagnetSpec,
  kGapFromOffset,
  LEGACY_MAG_LARGE_TARGET_TIME_MAG_ON_MS,
  LEGACY_MAG_SMALL_TARGET_TIME_MAG_ON_MS,
  MAG_LARGE_TARGET_TIME_MAG_ON_MS,
  MAG_LUT_SMALL_A10,
  MAG_SMALL_MAX_RESISTANCE,
  MAG_SMALL_TARGET_TIME_MAG_ON_MS,
  MAG_SMALL_V_PK0_MPS,
  MAGNET_SPECS,
  magnetResistanceWatts,
  MODEL_CONSTANTS,
  simulateThermalWarmup,
  simulationTargetWatts,
  SMALL_MAGNET_STANDARD_LEVELS,
  solveServoForMagWatts,
  thermalVPkMps,
  userPosFromBasicPercent,
} from './magnetServoModel';

describe('magnetServoModel', () => {
  it('evaluates monotonic LUT A(x) across 800..2000', () => {
    expect(eddyAOfX(800)).toBeCloseTo(599.7, 3);
    expect(eddyAOfX(750)).toBeCloseTo(599.7, 3);
    expect(eddyAOfX(1600)).toBe(0);
    expect(eddyAOfX(2000)).toBe(0);

    // Midpoint between 800 (599.7) and 825 (587.9)
    expect(eddyAOfX(812.5)).toBeCloseTo((599.7 + 587.9) / 2, 2);

    // Strictly decreasing on 800..1600
    for (let x = 800; x < 1600; x += 25) {
      expect(eddyAOfX(x)).toBeGreaterThan(eddyAOfX(x + 25));
    }
  });

  it('computes k_gap multiplicatively with clamping and uninit sentinel handling', () => {
    expect(kGapFromOffset(0)).toBe(1.0);
    expect(kGapFromOffset(-1)).toBe(1.0);
    expect(kGapFromOffset(50)).toBeCloseTo(1.05, 5);
    expect(kGapFromOffset(-100)).toBeCloseTo(0.9, 5);
    expect(kGapFromOffset(-900)).toBe(MODEL_CONSTANTS.MAG_K_GAP_MIN);
    expect(kGapFromOffset(2000)).toBe(MODEL_CONSTANTS.MAG_K_GAP_MAX);
  });

  it('computes Smythe speed factor and thermal v_pk shift accurately', () => {
    expect(eddySpeedFactor(0)).toBe(0);
    // At cold v_pk0 = 7.195 m/s, speed factor is exactly 0.5
    expect(eddySpeedFactor(MODEL_CONSTANTS.MAG_V_PK0_MPS, 0)).toBeCloseTo(0.5, 6);
    // Heating the drum raises v_pk, which slightly lowers speed factor at the same speed
    expect(eddySpeedFactor(8.0, 25)).toBeLessThan(eddySpeedFactor(8.0, 0));
  });

  it('round-trips solveServoForMagWatts(v, magnetResistanceWatts(v, x)) within +/-1 tick', () => {
    const speedMps = 8.94; // 20 mph
    for (let x = 800; x <= 1575; x += 25) {
      const magW = magnetResistanceWatts(speedMps, x, 20, 12);
      const solved = solveServoForMagWatts(speedMps, magW, 20, 12);
      expect(solved.status).toBe('at_power');
      expect(Math.abs(solved.userPos - x)).toBeLessThanOrEqual(1);
    }
  });

  it('reports speed_too_low and speed_too_high boundaries correctly', () => {
    const tooLow = solveServoForMagWatts(3.0, 400);
    expect(tooLow.status).toBe('speed_too_low');
    expect(tooLow.userPos).toBe(MODEL_CONSTANTS.SERVO_MAX_RESISTANCE);

    const tooHigh = solveServoForMagWatts(12.0, -25);
    expect(tooHigh.status).toBe('speed_too_high');
    expect(tooHigh.userPos).toBe(MODEL_CONSTANTS.SERVO_MIN_RESISTANCE);
  });

  it('applies servoOffset mechanical trim, pins park 2000 (Option A), and clamps PWM to [699, 2107]', () => {
    expect(MODEL_CONSTANTS.PWM_PULSE_MIN).toBe(699);
    expect(MODEL_CONSTANTS.PWM_PULSE_MAX).toBe(2107);
    expect(actualServoPosition(1100, 351)).toBe(1451);
    expect(actualServoPosition(1600, 351)).toBe(1951);
    expect(actualServoPosition(1800, 351)).toBe(2000);
    expect(actualServoPosition(750, 100)).toBe(900); // clamped to 800 + 100
    expect(actualServoPosition(1600, 600)).toBe(2107); // clamped to PWM_PULSE_MAX

    // Negative servo_offset (v2.1.5+): park 2000 stays pinned, active positions clamp to 699 us
    expect(actualServoPosition(2000, -150)).toBe(2000);
    expect(actualServoPosition(1600, -150)).toBe(1450);
    expect(actualServoPosition(1100, -150)).toBe(950);
    expect(actualServoPosition(800, -150)).toBe(699);
    expect(actualServoPosition(800, -900)).toBe(699);
  });

  it('maps basic resistance percent cleanly between 800 and 1600', () => {
    expect(basicPercentFromUserPos(2000)).toBe(0);
    expect(basicPercentFromUserPos(1600)).toBe(0);
    expect(basicPercentFromUserPos(1200)).toBeCloseTo(50, 4);
    expect(basicPercentFromUserPos(800)).toBe(100);
    expect(userPosFromBasicPercent(0)).toBe(2000);
    expect(userPosFromBasicPercent(50)).toBe(1200);
    expect(userPosFromBasicPercent(100)).toBe(800);
  });

  it('respects minAdjustSpeedMps safety cutoff in ERG mode', () => {
    const lowSpeedOp = evaluateOperatingPoint({
      mode: 'erg',
      speedMps: 3.2, // below default 4.0 m/s
      servoPos: 1100,
      ergWatts: 220,
      gradePct: 0,
      settings: DEFAULT_MODEL_SETTINGS,
    });
    expect(lowSpeedOp.belowMinAdjustSpeed).toBe(true);
    expect(lowSpeedOp.status).toBe('speed_too_low');
    expect(lowSpeedOp.userServoPos).toBe(MODEL_CONSTANTS.SERVO_MIN_RESISTANCE);
    expect(lowSpeedOp.magnetWatts).toBe(0);
  });

  it('matches road-load simulation watts and base drag equation', () => {
    const v = 8.9408; // 20 mph
    const base = baseResistanceWatts(v, DEFAULT_MODEL_SETTINGS.drag, DEFAULT_MODEL_SETTINGS.rr);
    expect(base).toBeGreaterThan(120);
    expect(base).toBeLessThan(165);

    const flatSim = simulationTargetWatts(v, 85, 0);
    const climbSim = simulationTargetWatts(v, 85, 6);
    expect(climbSim).toBeGreaterThan(flatSim + 400);
  });

  it('simulates drum thermal warm-up with rising deltaT and falling magWatts', () => {
    const series = simulateThermalWarmup(8.94, 1050, { gapOffset: 0 }, 15, 10);
    expect(series.length).toBeGreaterThan(10);
    const first = series[0];
    const last = series[series.length - 1];
    expect(first.deltaTC).toBe(0);
    expect(last.deltaTC).toBeGreaterThan(10);
    expect(last.magWatts).toBeLessThan(first.magWatts);
  });

  it('supports legacy small 17x10 mm magnet spec, saturation, round-trip, and presets', () => {
    expect(DEFAULT_MODEL_SETTINGS.magnetType).toBe('large');
    expect(MAG_SMALL_MAX_RESISTANCE).toBe(900);
    expect(MAG_SMALL_V_PK0_MPS).toBe(8.458);
    expect(MAG_LARGE_TARGET_TIME_MAG_ON_MS).toBe(1140);
    expect(MAG_SMALL_TARGET_TIME_MAG_ON_MS).toBe(1380);
    expect(LEGACY_MAG_LARGE_TARGET_TIME_MAG_ON_MS).toBe(1830);
    expect(LEGACY_MAG_SMALL_TARGET_TIME_MAG_ON_MS).toBe(2230);
    expect(MAG_LUT_SMALL_A10).toHaveLength(29);
    expect(MAG_LUT_SMALL_A10[0]).toBe(4000);
    expect(MAG_LUT_SMALL_A10[28]).toBe(0);
    for (let i = 0; i < MAG_LUT_SMALL_A10.length - 1; i += 1) {
      expect(MAG_LUT_SMALL_A10[i]).toBeGreaterThan(MAG_LUT_SMALL_A10[i + 1]);
    }

    const largeSpec = getMagnetSpec('large');
    const defaultSpec = getMagnetSpec(undefined);
    const smallSpec = getMagnetSpec('small');
    expect(defaultSpec).toBe(largeSpec);
    expect(largeSpec.maxResistancePos).toBe(800);
    expect(largeSpec.vPk0Mps).toBe(7.195);
    expect(largeSpec.targetTimeMagOnMs).toBe(1140);
    expect(smallSpec).toBe(MAGNET_SPECS.small);
    expect(smallSpec.maxResistancePos).toBe(900);
    expect(smallSpec.vPk0Mps).toBe(8.458);
    expect(smallSpec.targetTimeMagOnMs).toBe(1380);

    // Preset matches DEFAULT_STANDARD_LEVELS count (7) spanning 2000 + 1400..900
    expect(SMALL_MAGNET_STANDARD_LEVELS).toHaveLength(DEFAULT_STANDARD_LEVELS.length);
    expect(SMALL_MAGNET_STANDARD_LEVELS.map((l) => l.userPos)).toEqual([
      2000, 1400, 1300, 1200, 1100, 1000, 900,
    ]);

    // eddyAOfX saturates flat over 800..900 and hits 0 at 1600+
    expect(eddyAOfX(800, 'small')).toBeCloseTo(400.0, 3);
    expect(eddyAOfX(850, 'small')).toBeCloseTo(400.0, 3);
    expect(eddyAOfX(900, 'small')).toBeCloseTo(400.0, 3);
    expect(eddyAOfX(912.5, 'small')).toBeCloseTo((400.0 + 394.7) / 2, 2);
    expect(eddyAOfX(1600, 'small')).toBe(0);
    expect(eddyAOfX(2000, 'small')).toBe(0);

    // Speed factor & thermal v_pk use small vPk0 = 8.458 m/s
    expect(thermalVPkMps(0, undefined, 'small')).toBeCloseTo(8.458, 6);
    expect(eddySpeedFactor(8.458, 0, undefined, 'small')).toBeCloseTo(0.5, 6);
    expect(eddySpeedFactor(8.458, 0, undefined, 'large')).toBeGreaterThan(0.5);

    // Round-trip inverse solver across 900..1575
    const speedMps = 8.94;
    for (let x = 900; x <= 1575; x += 25) {
      const magW = magnetResistanceWatts(speedMps, x, 15, 10, 'small');
      const solved = solveServoForMagWatts(speedMps, magW, 15, 10, 'small');
      expect(solved.status).toBe('at_power');
      expect(Math.abs(solved.userPos - x)).toBeLessThanOrEqual(1);
    }

    // Unreachable power clamps to 900 for small magnet
    const tooLowSmall = solveServoForMagWatts(3.0, 400, 0, 0, 'small');
    expect(tooLowSmall.status).toBe('speed_too_low');
    expect(tooLowSmall.userPos).toBe(900);

    // actualServoPosition clamps lower bound to 900 for small magnet
    expect(actualServoPosition(800, 0, 'small')).toBe(900);
    expect(actualServoPosition(800, 50, 'small')).toBe(950);
    expect(actualServoPosition(2000, -150, 'small')).toBe(2000);

    // Basic Resistance % spans 1600..900 for small magnet
    expect(basicPercentFromUserPos(2000, 'small')).toBe(0);
    expect(basicPercentFromUserPos(1600, 'small')).toBe(0);
    expect(basicPercentFromUserPos(1250, 'small')).toBeCloseTo(50, 4);
    expect(basicPercentFromUserPos(900, 'small')).toBe(100);
    expect(basicPercentFromUserPos(800, 'small')).toBe(100);
    expect(userPosFromBasicPercent(0, 'small')).toBe(2000);
    expect(userPosFromBasicPercent(50, 'small')).toBe(1250);
    expect(userPosFromBasicPercent(100, 'small')).toBe(900);
    expect(userPosFromBasicPercent(99.9, 'large')).toBe(801);
    expect(userPosFromBasicPercent(100, 'large')).toBe(800);

    // evaluateOperatingPoint threads small magnetType
    const smallOp = evaluateOperatingPoint({
      mode: 'servo',
      speedMps: 8.458,
      servoPos: 800,
      ergWatts: 200,
      gradePct: 0,
      settings: { ...DEFAULT_MODEL_SETTINGS, magnetType: 'small' },
    });
    expect(smallOp.userServoPos).toBe(900);
    expect(smallOp.actualServoPos).toBe(900);
    expect(smallOp.basicPct).toBe(100);
    expect(smallOp.amplitudeW).toBeCloseTo(400.0, 3);
    expect(smallOp.vPkMps).toBeCloseTo(8.458, 5);
    expect(smallOp.speedFactor).toBeCloseTo(0.5, 5);
    expect(smallOp.magnetWatts).toBeCloseTo(200.0, 2);

    // simulateThermalWarmup threads small magnetType
    const smallWarmup = simulateThermalWarmup(
      8.458,
      900,
      { gapOffset: 0, magnetType: 'small' },
      10,
      10,
    );
    expect(smallWarmup[0].vPkMps).toBeCloseTo(8.458, 5);
    expect(smallWarmup[0].magWatts).toBeCloseTo(200.0, 2);
    expect(smallWarmup[smallWarmup.length - 1].deltaTC).toBeGreaterThan(5);
  });
});
