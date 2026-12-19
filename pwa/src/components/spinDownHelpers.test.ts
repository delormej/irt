import { describe, expect, it } from 'vitest';
import {
  computeCoastGaugeMetrics,
  computeValueDelta,
  computeWarmupCountdown,
  formatSpinDownSpeed,
  formatWarmupEta,
} from './SpinDownCalibrationCard';

describe('SpinDownCalibrationCard pure helpers', () => {
  it('formats speeds in mph and kph matching app unit preference', () => {
    expect(formatSpinDownSpeed(11.18, 'mph')).toBe('25.0 mph');
    expect(formatSpinDownSpeed(11.18, 'kph')).toBe('40.2 kph');
    expect(formatSpinDownSpeed(2.0, 'mph')).toBe('4.5 mph');
    expect(formatSpinDownSpeed(2.0, 'kph')).toBe('7.2 kph');
  });

  it('computes before/after value deltas and handles zero baseline', () => {
    const up = computeValueDelta(15.018, 16.402);
    expect(up.delta).toBeCloseTo(1.384, 3);
    expect(up.pct).toBeCloseTo(9.2156, 3);

    const down = computeValueDelta(16.0, 14.4);
    expect(down.delta).toBeCloseTo(-1.6, 3);
    expect(down.pct).toBeCloseTo(-10.0, 3);

    const zero = computeValueDelta(0, 15.0);
    expect(zero.delta).toBe(15.0);
    expect(zero.pct).toBeNull();

    // Mag-ON k_gap before -> after deltas
    const kGapUp = computeValueDelta(1.0, 1.045);
    expect(kGapUp.delta).toBeCloseTo(0.045, 4);
    expect(kGapUp.pct).toBeCloseTo(4.5, 3);

    const kGapDown = computeValueDelta(1.12, 0.95);
    expect(kGapDown.delta).toBeCloseTo(-0.17, 4);
    expect(kGapDown.pct).toBeCloseTo(-15.1786, 3);
  });

  it('computes coastdown bullet gauge metrics and clamps extreme outliers', () => {
    const rr = computeCoastGaugeMetrics(5412, 5720);
    expect(rr.measuredS).toBeCloseTo(5.412, 3);
    expect(rr.refS).toBeCloseTo(5.72, 3);
    expect(rr.diffS).toBeCloseTo(-0.308, 3);
    expect(rr.diffPct).toBeCloseTo(-5.3846, 3);
    expect(rr.refPct).toBeCloseTo(50, 5);
    expect(rr.measuredPct).toBeLessThan(rr.refPct);
    expect(rr.measuredPct).toBeGreaterThan(4);

    const veryFast = computeCoastGaugeMetrics(1000, 5720);
    expect(veryFast.measuredPct).toBe(4);

    const verySlow = computeCoastGaugeMetrics(12000, 5720);
    expect(verySlow.measuredPct).toBe(96);
  });

  it('computes warmup countdown ETA, progress percentage, and handles stopped/complete states', () => {
    const start = computeWarmupCountdown(0, 6.7056); // 15.0 mph
    expect(start.progressPct).toBe(0);
    expect(start.remainingTicks).toBe(35_000);
    expect(start.remainingMeters).toBeCloseTo(2012.5, 0);
    expect(start.etaSeconds).toBeCloseTo(300.1, 0);
    expect(formatWarmupEta(start.etaSeconds)).toBe('5:01');

    const mid = computeWarmupCountdown(17_500, 8.9408); // 20.0 mph, halfway
    expect(mid.progressPct).toBe(50);
    expect(mid.etaSeconds).toBeCloseTo(112.5, 0);
    expect(formatWarmupEta(mid.etaSeconds)).toBe('1:53');

    const stopped = computeWarmupCountdown(10_000, 0.4);
    expect(stopped.etaSeconds).toBeNull();
    expect(formatWarmupEta(stopped.etaSeconds)).toBe('—');

    const done = computeWarmupCountdown(40_000, 0);
    expect(done.progressPct).toBe(100);
    expect(done.remainingTicks).toBe(0);
    expect(done.etaSeconds).toBe(0);
    expect(formatWarmupEta(done.etaSeconds)).toBe('0:00');
  });
});
