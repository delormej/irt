import { describe, expect, it } from 'vitest';
import {
  MULTI_RUN_PEDAL_HOLD_MS,
  MULTI_RUN_POST_RESPONSE_COOLDOWN_MS,
  computeMultiRunStats,
  createPedalStartTracker,
  kGapToGapOffset,
  updatePedalStartTracker,
} from './multiRunSpinDown';

describe('multiRunSpinDown helpers', () => {
  it('computes mean, min, max, spread, and high-spread warning accurately', () => {
    const tight = computeMultiRunStats([15.0, 15.1, 15.2]);
    expect(tight).not.toBeNull();
    expect(tight!.mean).toBeCloseTo(15.1, 5);
    expect(tight!.min).toBe(15.0);
    expect(tight!.max).toBe(15.2);
    expect(tight!.spread).toBeCloseTo(0.2, 5);
    expect(tight!.spreadPct).toBeCloseTo((0.2 / 15.1) * 100, 3);
    expect(tight!.highSpread).toBe(false);

    const wide = computeMultiRunStats([14.0, 15.0, 16.0]);
    expect(wide).not.toBeNull();
    expect(wide!.mean).toBeCloseTo(15.0, 5);
    expect(wide!.spreadPct).toBeCloseTo((2.0 / 15.0) * 100, 3);
    expect(wide!.highSpread).toBe(true);

    expect(computeMultiRunStats([])).toBeNull();
    expect(computeMultiRunStats([15.0, Number.NaN])).toBeNull();
  });

  it('encodes k_gap to gap_offset while clamping and avoiding the -1 sentinel', () => {
    expect(kGapToGapOffset(1.0)).toBe(0);
    expect(kGapToGapOffset(1.045)).toBe(45);
    expect(kGapToGapOffset(0.92)).toBe(-80);
    // -1 is reserved as uninitialized flash sentinel -> maps to 0
    expect(kGapToGapOffset(0.999)).toBe(0);
    // Clamped to encodeFecWriteGapOffset bounds (-750..1500)
    expect(kGapToGapOffset(0.1)).toBe(-750);
    expect(kGapToGapOffset(3.0)).toBe(1500);
    expect(kGapToGapOffset(0)).toBe(0);
  });

  it('ignores residual coasting and cooldown, then triggers on deliberate pedaling hold', () => {
    let tracker = createPedalStartTracker(1000, MULTI_RUN_POST_RESPONSE_COOLDOWN_MS);

    // Still in cooldown; speed coasting down sets minimum baseline
    let step = updatePedalStartTracker(tracker, 5.2, 1200);
    tracker = step.tracker;
    expect(step.triggered).toBe(false);
    expect(step.remainingCooldownMs).toBe(1300);

    step = updatePedalStartTracker(tracker, 2.0, 1800);
    tracker = step.tracker;
    expect(step.triggered).toBe(false);
    expect(tracker.minSpeedMps).toBe(2.0);

    // After cooldown, low residual coast doesn't trigger
    step = updatePedalStartTracker(tracker, 3.8, 2600);
    tracker = step.tracker;
    expect(step.triggered).toBe(false);
    expect(step.holding).toBe(false);

    // High speed but insufficient rise (if rider never slowed down below 4.2) doesn't trigger
    let flatTracker = createPedalStartTracker(0, 0);
    flatTracker = updatePedalStartTracker(flatTracker, 4.6, 100).tracker;
    const flatStep = updatePedalStartTracker(flatTracker, 5.2, 700);
    expect(flatStep.triggered).toBe(false);

    // Rider pedals up past 4.5 m/s with >1.0 m/s rise -> enters hold first
    step = updatePedalStartTracker(tracker, 4.7, 3000);
    tracker = step.tracker;
    expect(step.triggered).toBe(false);
    expect(step.holding).toBe(true);

    // Dip cancels hold
    step = updatePedalStartTracker(tracker, 4.1, 3200);
    tracker = step.tracker;
    expect(step.triggered).toBe(false);
    expect(step.holding).toBe(false);

    // Sustained hold >= 500 ms triggers auto-start
    step = updatePedalStartTracker(tracker, 4.8, 3500);
    tracker = step.tracker;
    expect(step.triggered).toBe(false);
    expect(step.holding).toBe(true);

    step = updatePedalStartTracker(tracker, 5.0, 3500 + MULTI_RUN_PEDAL_HOLD_MS);
    expect(step.triggered).toBe(true);
    expect(step.holding).toBe(false);
  });

  it('resets hold timer on missing/non-finite speed samples', () => {
    let tracker = createPedalStartTracker(0, 0);
    tracker = updatePedalStartTracker(tracker, 0.0, 100).tracker;
    tracker = updatePedalStartTracker(tracker, 5.0, 200).tracker;
    expect(tracker.aboveSinceMs).toBe(200);

    const drop = updatePedalStartTracker(tracker, undefined, 400);
    expect(drop.tracker.aboveSinceMs).toBeNull();
    expect(drop.triggered).toBe(false);
  });
});
