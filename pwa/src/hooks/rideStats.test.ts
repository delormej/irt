import { describe, expect, it } from 'vitest';
import {
  EMPTY_RIDE_STATS,
  MAX_RIDE_SAMPLES,
  MPS_TO_MPH,
  RideStatsAccumulator,
  createRideStatsAccumulator,
} from './rideStats';

describe('RideStatsAccumulator', () => {
  it('starts empty and resets cleanly', () => {
    const acc = createRideStatsAccumulator();
    expect(acc.getStats()).toEqual(EMPTY_RIDE_STATS);
    expect(acc.getSamples()).toEqual([]);

    acc.push({
      nowMs: 1_000,
      instantPowerW: 250,
      speedMps: 10,
      mode: 'erg',
      target: 250,
      integrateWallClock: true,
    });
    acc.push({
      nowMs: 2_000,
      instantPowerW: 250,
      speedMps: 10,
      mode: 'erg',
      target: 250,
      integrateWallClock: true,
    });

    expect(acc.getStats().maxPowerW).toBe(250);
    expect(acc.getStats().elapsedSeconds).toBe(1);
    expect(acc.getStats().distanceMeters).toBe(10);
    expect(acc.getSamples()).toHaveLength(2);

    acc.reset();
    expect(acc.getStats()).toEqual(EMPTY_RIDE_STATS);
    expect(acc.getSamples()).toEqual([]);
  });

  it('computes rounded 3s, 10s, and 30s rolling power averages and maxPowerW identically to ANT+ math', () => {
    const acc = new RideStatsAccumulator();
    const base = 100_000;

    // 31 seconds of samples: 100W at t=0..20s, 200W at t=21..27s, 300W at t=28..30s
    for (let s = 0; s <= 30; s++) {
      const w = s <= 20 ? 100 : s <= 27 ? 200 : 300;
      acc.push({
        nowMs: base + s * 1000,
        instantPowerW: w,
        speedMps: 8,
        elapsedSeconds: s,
        distanceMeters: s * 8,
      });
    }

    const stats = acc.getStats();
    // 3s window [27s..30s] inclusive: t=27(200), 28(300), 29(300), 30(300) => avg 1100/4 = 275
    expect(stats.powerAvg3s).toBe(275);
    // 10s window [20s..30s] inclusive: t=20(100), 21..27(7*200), 28..30(3*300) => (100+1400+900)/11 = 218.18 -> 218
    expect(stats.powerAvg10s).toBe(218);
    // 30s window [0s..30s] inclusive: 21*100 + 7*200 + 3*300 = 4400 / 31 = 141.93 -> 142
    expect(stats.powerAvg30s).toBe(142);
    expect(stats.maxPowerW).toBe(300);
    expect(stats.elapsedSeconds).toBe(30);
    expect(stats.distanceMeters).toBe(240);

    // Push at t=35s with 150W: cutoff30 = 5s, so t=0..4 are evicted; maxPowerW remains 300
    acc.push({ nowMs: base + 35_000, instantPowerW: 150, elapsedSeconds: 35, distanceMeters: 280 });
    expect(acc.getStats().maxPowerW).toBe(300);
    expect(acc.getStats().powerAvg3s).toBe(150);
  });

  it('throttles RideSample appends to 1 Hz by default and allows bypassThrottle for BLE', () => {
    const acc = new RideStatsAccumulator();
    const t0 = 50_000;

    // 4 Hz ANT+ packets
    const r0 = acc.push({ nowMs: t0, instantPowerW: 180, speedMps: 10 });
    const r1 = acc.push({ nowMs: t0 + 250, instantPowerW: 190, speedMps: 10 });
    const r2 = acc.push({ nowMs: t0 + 500, instantPowerW: 200, speedMps: 10 });
    const r3 = acc.push({ nowMs: t0 + 750, instantPowerW: 210, speedMps: 10 });
    const r4 = acc.push({ nowMs: t0 + 1000, instantPowerW: 220, speedMps: 10 });

    expect(r0.sampleAppended).toBe(true);
    expect(r1.sampleAppended).toBe(false);
    expect(r2.sampleAppended).toBe(false);
    expect(r3.sampleAppended).toBe(false);
    expect(r4.sampleAppended).toBe(true);
    expect(acc.getSamples()).toHaveLength(2);
    expect(r4.sample?.speedMph).toBeCloseTo(10 * MPS_TO_MPH, 6);

    // BLE notification arriving slightly early (920 ms jitter) with bypassThrottle
    const r5 = acc.push({
      nowMs: t0 + 1920,
      instantPowerW: 225,
      speedMps: 10,
      bypassThrottle: true,
    });
    expect(r5.sampleAppended).toBe(true);
    expect(acc.getSamples()).toHaveLength(3);
  });

  it('tracks ERG on-target adherence using powerAvg3s and ignores non-ERG or missing instantPowerW', () => {
    const acc = new RideStatsAccumulator();
    const t0 = 10_000;

    // Target 200W => tolerance ±10W (190..210W)
    // t=0: 200W -> avg3s=200 (on target: 1/1)
    acc.push({ nowMs: t0, instantPowerW: 200, mode: 'erg', target: 200 });
    // t=1s: 205W -> avg3s=203 (on target: 2/2)
    acc.push({ nowMs: t0 + 1000, instantPowerW: 205, mode: 'erg', target: 200 });
    // t=2s: 260W -> avg3s=(200+205+260)/3=222 (off target: 2/3)
    acc.push({ nowMs: t0 + 2000, instantPowerW: 260, mode: 'erg', target: 200 });
    // t=3s: simulation mode -> not counted
    acc.push({ nowMs: t0 + 3000, instantPowerW: 200, mode: 'simulation', target: 200 });
    // t=4s: ERG but instantPowerW undefined -> not counted
    acc.push({ nowMs: t0 + 4000, mode: 'erg', target: 200 });
    // t=5s: ERG but target null -> not counted
    acc.push({ nowMs: t0 + 5000, instantPowerW: 200, mode: 'erg', target: null });

    expect(acc.getStats().ergSamplesTotal).toBe(3);
    expect(acc.getStats().ergSamplesOnTarget).toBe(2);
  });

  it('integrates wall-clock elapsed (when speed > 0.25 m/s) and distance clamped to 5 s per step', () => {
    const acc = new RideStatsAccumulator();
    const t0 = 1_000_000;

    // First sample establishes baseline timestamp without adding elapsed/distance
    acc.push({ nowMs: t0, speedMps: 10, instantPowerW: 200, integrateWallClock: true, bypassThrottle: true });
    expect(acc.getStats().elapsedSeconds).toBe(0);
    expect(acc.getStats().distanceMeters).toBe(0);

    // Normal 1 s tick moving at 10 m/s
    acc.push({ nowMs: t0 + 1000, speedMps: 10, instantPowerW: 200, integrateWallClock: true, bypassThrottle: true });
    expect(acc.getStats().elapsedSeconds).toBeCloseTo(1.0, 5);
    expect(acc.getStats().distanceMeters).toBeCloseTo(10.0, 5);

    // Stopped / creep below 0.25 m/s: elapsed does NOT advance; tiny speed still integrates distance
    acc.push({ nowMs: t0 + 2000, speedMps: 0.25, instantPowerW: 0, integrateWallClock: true, bypassThrottle: true });
    expect(acc.getStats().elapsedSeconds).toBeCloseTo(1.0, 5);
    expect(acc.getStats().distanceMeters).toBeCloseTo(10.25, 5);

    // Completely stopped (0 m/s)
    acc.push({ nowMs: t0 + 3000, speedMps: 0, instantPowerW: 0, integrateWallClock: true, bypassThrottle: true });
    expect(acc.getStats().elapsedSeconds).toBeCloseTo(1.0, 5);
    expect(acc.getStats().distanceMeters).toBeCloseTo(10.25, 5);

    // Large 20 s gap (e.g. tab backgrounded): clamped to 5 s
    acc.push({ nowMs: t0 + 23_000, speedMps: 8, instantPowerW: 180, integrateWallClock: true, bypassThrottle: true });
    expect(acc.getStats().elapsedSeconds).toBeCloseTo(6.0, 5);
    expect(acc.getStats().distanceMeters).toBeCloseTo(50.25, 5);
  });

  it('caps stored samples to MAX_RIDE_SAMPLES (300)', () => {
    const acc = new RideStatsAccumulator();
    for (let i = 0; i < MAX_RIDE_SAMPLES + 25; i++) {
      acc.push({ nowMs: i * 1000, instantPowerW: i, bypassThrottle: true });
    }
    const samples = acc.getSamples();
    expect(samples).toHaveLength(MAX_RIDE_SAMPLES);
    expect(samples[0].powerW).toBe(25);
    expect(samples[samples.length - 1].powerW).toBe(MAX_RIDE_SAMPLES + 24);
  });

  it('tracks external power meter rolling averages, max, and samples separately from roller power', () => {
    const acc = new RideStatsAccumulator();
    const base = 200_000;

    // First 2s: roller only (no PM connected yet)
    acc.push({ nowMs: base, instantPowerW: 150, speedMps: 8 });
    acc.push({ nowMs: base + 1000, instantPowerW: 160, speedMps: 8 });
    expect(acc.getStats().pmPowerAvg3s).toBeNull();
    expect(acc.getStats().pmPowerAvg10s).toBeNull();
    expect(acc.getStats().pmPowerAvg30s).toBeNull();
    expect(acc.getStats().pmMaxPowerW).toBeNull();
    expect(acc.getSamples()[0].pmPowerW).toBeNull();

    // Next 3s: PM connected, reporting higher power than roller
    acc.push({ nowMs: base + 2000, instantPowerW: 180, pmPowerW: 200, speedMps: 8 });
    acc.push({ nowMs: base + 3000, instantPowerW: 180, pmPowerW: 210, speedMps: 8 });
    acc.push({ nowMs: base + 4000, instantPowerW: 180, pmPowerW: 220, speedMps: 8 });

    const stats = acc.getStats();
    expect(stats.powerAvg3s).toBe(175); // roller: [160, 180, 180, 180] = 700/4 = 175
    expect(stats.maxPowerW).toBe(180);
    expect(stats.pmPowerAvg3s).toBe(210); // pm: [200, 210, 220] = 630/3 = 210
    expect(stats.pmPowerAvg10s).toBe(210);
    expect(stats.pmPowerAvg30s).toBe(210);
    expect(stats.pmMaxPowerW).toBe(220);
    expect(acc.getSamples()[4].pmPowerW).toBe(220);

    // Zero watts coasting from connected PM is recorded as 0, not null
    acc.push({ nowMs: base + 5000, instantPowerW: 100, pmPowerW: 0, speedMps: 7 });
    expect(acc.getSamples()[5].pmPowerW).toBe(0);
    expect(acc.getStats().pmMaxPowerW).toBe(220);
    expect(acc.getStats().pmPowerAvg3s).toBe(158); // [200, 210, 220, 0] = 630/4 = 157.5 -> 158
  });

  it('prefers pmPowerAvg3s over roller powerAvg3s for ERG on-target adherence when PM is present', () => {
    const acc = new RideStatsAccumulator();
    const t0 = 300_000;

    // Target 200 W => tolerance ±10 W (190..210 W)
    // Roller reports 150 W (off target), PM reports 200 W (on target)
    acc.push({ nowMs: t0, instantPowerW: 150, pmPowerW: 200, mode: 'erg', target: 200 });
    acc.push({ nowMs: t0 + 1000, instantPowerW: 150, pmPowerW: 205, mode: 'erg', target: 200 });
    // PM missing at t+2s -> falls back to roller power (150 W, off target)
    acc.push({ nowMs: t0 + 2000, instantPowerW: 150, mode: 'erg', target: 200 });
    // Roller missing but PM present -> still counts using PM power (200 W, on target)
    acc.push({ nowMs: t0 + 3000, pmPowerW: 200, mode: 'erg', target: 200 });

    expect(acc.getStats().ergSamplesTotal).toBe(4);
    expect(acc.getStats().ergSamplesOnTarget).toBe(3);
  });
});
