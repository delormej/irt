import { describe, expect, it } from 'vitest';
import {
  CASSETTE_PRESETS,
  CHAINRING_PRESETS,
  GearConfig,
  GearEstimator,
  buildGearCombos,
  formatGearChipText,
  isCrossChained,
  parseTeethList,
} from './gearEstimator';

const CONFIG_50_34_11_32: GearConfig = {
  chainrings: [...CHAINRING_PRESETS[0].teeth], // [50, 34]
  cassette: [...CASSETTE_PRESETS[2].teeth], // [11, 12, 13, 14, 16, 18, 20, 22, 25, 28, 32]
  wheelCircumferenceMm: 2105,
};

function speedForGear(front: number, rear: number, cadenceRpm: number, wheelMm: number): number {
  const wheelM = wheelMm / 1000;
  return (front / rear) * wheelM * (cadenceRpm / 60);
}

describe('gearEstimator helpers', () => {
  it('parses valid tooth lists and rejects invalid ones', () => {
    expect(parseTeethList('50/34')).toEqual([50, 34]);
    expect(parseTeethList('11, 12, 13, 14')).toEqual([11, 12, 13, 14]);
    expect(parseTeethList('42')).toEqual([42]);
    expect(parseTeethList('abc')).toBeNull();
    expect(parseTeethList('')).toBeNull();
    expect(parseTeethList('5')).toBeNull();
  });

  it('detects cross-chaining on 2x drivetrains only', () => {
    expect(isCrossChained([50, 34], [11, 14, 28], 50, 28)).toBe(true);
    expect(isCrossChained([50, 34], [11, 14, 28], 34, 11)).toBe(true);
    expect(isCrossChained([50, 34], [11, 14, 28], 50, 14)).toBe(false);
    expect(isCrossChained([50, 34], [11, 14, 28], 34, 28)).toBe(false);
    // 1x is never cross-chained
    expect(isCrossChained([42], [11, 14, 36], 42, 36)).toBe(false);
    expect(isCrossChained([42], [11, 14, 36], 42, 11)).toBe(false);
  });

  it('builds sorted combos and formats live chip text', () => {
    const combos = buildGearCombos(CONFIG_50_34_11_32);
    expect(combos).toHaveLength(2 * 11);
    expect(combos[0].label).toBe('50×11');
    expect(combos[combos.length - 1].label).toBe('34×32');

    expect(
      formatGearChipText({ gearLabel: '50×17', gearRatio: 2.941, developmentM: 6.19 }),
    ).toBe('50×17 · 2.94 · 6.2 m/rev');
    expect(
      formatGearChipText({ gearLabel: null, gearRatio: 2.941, developmentM: 6.19 }),
    ).toBe('2.94 · 6.2 m/rev');
    expect(
      formatGearChipText({ gearLabel: null, gearRatio: null, developmentM: null }),
    ).toBeNull();
  });
});

describe('GearEstimator', () => {
  it('identifies steady gear and accumulates time-in-gear', () => {
    const est = new GearEstimator(CONFIG_50_34_11_32);
    const speed = speedForGear(50, 16, 90, 2105);

    let last = est.update({ timestampMs: 0, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    for (let i = 1; i <= 10; i++) {
      last = est.update({ timestampMs: i * 1000, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    }

    expect(last.valid).toBe(true);
    expect(last.gearFront).toBe(50);
    expect(last.gearRear).toBe(16);
    expect(last.gearLabel).toBe('50×16');
    expect(last.crossChained).toBe(false);
    expect(last.stats.timeInGearSec['50×16']).toBeCloseTo(10, 5);
    expect(last.stats.totalGatedSeconds).toBeCloseTo(10, 5);
  });

  it('detects rear shifts within <= 2 crank revs', () => {
    const est = new GearEstimator(CONFIG_50_34_11_32);
    const speed = speedForGear(50, 16, 90, 2105);

    // Settle in 50x16 at 90 rpm
    for (let i = 0; i < 6; i++) {
      est.update({ timestampMs: i * 1000, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    }

    // Shift harder to 50x14 at same speed -> cadence drops to ~78.75 rpm
    const nextCad = 90 * (14 / 16);
    const s1 = est.update({ timestampMs: 7000, speedMps: speed, cadenceRpm: nextCad, powerW: 200 });
    const s2 = est.update({ timestampMs: 8000, speedMps: speed, cadenceRpm: nextCad, powerW: 200 });

    const shiftDetected = s1.shiftEvent ?? s2.shiftEvent;
    expect(shiftDetected).toBe('rear');
    expect(s2.gearLabel).toBe('50×14');
    expect(s2.stats.rearShiftCount).toBe(1);
    expect(s2.stats.frontShiftCount).toBe(0);
  });

  it('detects front shifts and tracks ring continuity', () => {
    const est = new GearEstimator(CONFIG_50_34_11_32);
    const speed = speedForGear(50, 18, 85, 2105);

    for (let i = 0; i < 6; i++) {
      est.update({ timestampMs: i * 1000, speedMps: speed, cadenceRpm: 85, powerW: 190 });
    }

    // Front shift 50 -> 34 at same cog (18) and speed -> cadence jumps to ~125 rpm
    const nextCad = 85 * (50 / 34);
    const s1 = est.update({ timestampMs: 7000, speedMps: speed, cadenceRpm: nextCad, powerW: 190 });
    const s2 = est.update({ timestampMs: 8000, speedMps: speed, cadenceRpm: nextCad, powerW: 190 });

    expect(s1.shiftEvent ?? s2.shiftEvent).toBe('front');
    expect(s2.gearFront).toBe(34);
    expect(s2.gearRear).toBe(18);
    expect(s2.stats.frontShiftCount).toBe(1);
  });

  it('gates out coasting, low power, low speed, and cadence dropouts with zero false shifts', () => {
    const est = new GearEstimator(CONFIG_50_34_11_32);
    const speed = speedForGear(50, 16, 90, 2105);

    for (let i = 0; i < 5; i++) {
      est.update({ timestampMs: i * 1000, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    }

    // Coasting deceleration
    for (let i = 5; i < 10; i++) {
      const r = est.update({
        timestampMs: i * 1000,
        speedMps: Math.max(1, speed - (i - 4) * 1.2),
        cadenceRpm: 90 - (i - 4) * 15,
        powerW: 0,
      });
      expect(r.valid).toBe(false);
      expect(r.shiftEvent).toBeNull();
    }

    // Cadence dropout
    const drop = est.update({ timestampMs: 11000, speedMps: speed, cadenceRpm: null, powerW: 180 });
    expect(drop.valid).toBe(false);
    expect(drop.gateReason).toBe('no_cadence');

    // Low speed (tested on fresh estimator so speed drop doesn't trip coasting first)
    const slowEst = new GearEstimator(CONFIG_50_34_11_32);
    const slow = slowEst.update({ timestampMs: 12000, speedMps: 2.0, cadenceRpm: 60, powerW: 120 });
    expect(slow.valid).toBe(false);
    expect(slow.gateReason).toBe('low_speed');

    // Low power
    const lowP = est.update({ timestampMs: 13000, speedMps: speed, cadenceRpm: 90, powerW: 30 });
    expect(lowP.valid).toBe(false);
    expect(lowP.gateReason).toBe('low_power');

    expect(lowP.stats.frontShiftCount).toBe(0);
    expect(lowP.stats.rearShiftCount).toBe(0);
  });

  it('recovers wheel circumference scale factor via rolling median', () => {
    // True tire circumference is 2030 mm, user entered 2105 mm (~3.7% error)
    const trueWheelMm = 2030;
    const est = new GearEstimator(CONFIG_50_34_11_32);
    const speed = speedForGear(50, 16, 90, trueWheelMm);

    let last = est.update({ timestampMs: 0, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    for (let i = 1; i < 20; i++) {
      last = est.update({ timestampMs: i * 1000, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    }

    expect(last.gearLabel).toBe('50×16');
    expect(last.measuredWheelCircumferenceMm).toBeGreaterThanOrEqual(trueWheelMm - 15);
    expect(last.measuredWheelCircumferenceMm).toBeLessThanOrEqual(trueWheelMm + 15);
    expect(last.scaleFactor).toBeCloseTo(trueWheelMm / 2105, 2);
  });

  it('falls back to ratio and development when no gearing is configured', () => {
    const est = new GearEstimator({ chainrings: [], cassette: [], wheelCircumferenceMm: 2105 });
    const speed = speedForGear(50, 16, 90, 2105);

    const r = est.update({ timestampMs: 1000, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    expect(r.valid).toBe(true);
    expect(r.gearLabel).toBeNull();
    expect(r.gearRatio).toBeCloseTo(50 / 16, 2);
    expect(r.developmentM).toBeCloseTo((speed * 60) / 90, 2);
  });

  it('passes acceptance test: scripted full ride ladder across both rings (>= 95% ID, >= 90% shifts)', () => {
    const est = new GearEstimator(CONFIG_50_34_11_32);
    const trueWheelMm = 2096;
    const rungs: Array<{ front: number; rear: number }> = [];
    for (const rear of CONFIG_50_34_11_32.cassette) {
      rungs.push({ front: 50, rear });
    }
    for (const rear of [...CONFIG_50_34_11_32.cassette].reverse()) {
      rungs.push({ front: 34, rear });
    }

    let t = 0;
    let totalGated = 0;
    let matchedGated = 0;
    let totalShifts = 0;
    let detectedShifts = 0;
    const baseCadence = 90;

    for (let r = 0; r < rungs.length; r++) {
      const rung = rungs[r];
      const prevRung = r > 0 ? rungs[r - 1] : null;
      const isShift = prevRung !== null;
      if (isShift) totalShifts += 1;

      // Keep speed continuous across the shift for the first 2 samples, then adjust gently
      const prevSpeed = prevRung
        ? speedForGear(prevRung.front, prevRung.rear, baseCadence, trueWheelMm)
        : speedForGear(rung.front, rung.rear, baseCadence, trueWheelMm);

      let shiftSeenInRung = false;
      for (let s = 0; s < 30; s++) {
        t += 1000;
        const speed = s < 2 ? prevSpeed : speedForGear(rung.front, rung.rear, baseCadence, trueWheelMm);
        const cadence =
          s < 2
            ? (speed * 60) / ((rung.front / rung.rear) * (trueWheelMm / 1000))
            : baseCadence;
        const res = est.update({
          timestampMs: t,
          speedMps: speed,
          cadenceRpm: cadence,
          powerW: 210,
        });
        if (s < 3 && res.shiftEvent !== null) {
          shiftSeenInRung = true;
        }
        if (res.valid) {
          totalGated += 1;
          if (res.gearFront === rung.front && res.gearRear === rung.rear) {
            matchedGated += 1;
          }
        }
      }
      if (isShift && shiftSeenInRung) detectedShifts += 1;
    }

    expect(matchedGated / totalGated).toBeGreaterThanOrEqual(0.95);
    expect(detectedShifts / totalShifts).toBeGreaterThanOrEqual(0.9);
  });

  it('swaps between opposite chainrings to closest ratio, stays locked, and emits override metadata', () => {
    const est = new GearEstimator(CONFIG_50_34_11_32);
    // 50x16 = 3.125 vs 34x11 = 3.091 (very close overlapping ratios!)
    const speed = speedForGear(50, 16, 90, 2105);

    for (let i = 0; i < 6; i++) {
      est.update({ timestampMs: i * 1000, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    }

    const swapped = est.swapFrontRing(7000);
    expect(swapped).not.toBeNull();
    expect(swapped!.estimate.gearFront).toBe(34);
    expect(swapped!.estimate.gearRear).toBe(11);
    expect(swapped!.estimate.gearLabel).toBe('34×11');
    expect(swapped!.estimate.crossChained).toBe(true);
    expect(swapped!.estimate.stats.frontShiftCount).toBe(0);
    expect(swapped!.estimate.stats.rearShiftCount).toBe(0);
    expect(swapped!.override).toMatchObject({
      timestampMs: 7000,
      previousFront: 50,
      previousRear: 16,
      previousLabel: '50×16',
      newFront: 34,
      newRear: 11,
      newLabel: '34×11',
      reason: 'ring_swap',
      cadenceRpm: 90,
      powerW: 200,
    });
    expect(swapped!.override.rawRatio).toBeCloseTo(50 / 16, 2);

    // Next steady sample at the exact same ambiguous ratio should stay locked on 34x11
    const next = est.update({ timestampMs: 8000, speedMps: speed, cadenceRpm: 90, powerW: 200 });
    expect(next.gearFront).toBe(34);
    expect(next.gearRear).toBe(11);

    // Tapping again swaps right back to 50x16
    const swappedBack = est.swapFrontRing(9000);
    expect(swappedBack).not.toBeNull();
    expect(swappedBack!.estimate.gearFront).toBe(50);
    expect(swappedBack!.estimate.gearRear).toBe(16);
    expect(swappedBack!.estimate.gearLabel).toBe('50×16');
    expect(swappedBack!.estimate.stats.frontShiftCount).toBe(0);
  });

  it('returns null from swapFrontRing when no gear is locked or drivetrain is 1x', () => {
    const fresh = new GearEstimator(CONFIG_50_34_11_32);
    expect(fresh.swapFrontRing(1000)).toBeNull();

    const oneBy = new GearEstimator({
      chainrings: [42],
      cassette: [11, 13, 15, 17, 19, 21, 24, 28, 32, 36],
      wheelCircumferenceMm: 2105,
    });
    const speed = speedForGear(42, 17, 85, 2105);
    for (let i = 0; i < 4; i++) {
      oneBy.update({ timestampMs: i * 1000, speedMps: speed, cadenceRpm: 85, powerW: 180 });
    }
    expect(oneBy.swapFrontRing(5000)).toBeNull();
  });
});
