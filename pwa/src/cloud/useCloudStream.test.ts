import { describe, expect, it } from 'vitest';
import {
  evaluateVisibilityTransition,
  resolveEffectiveMagnetType,
} from './useCloudStream';

describe('resolveEffectiveMagnetType', () => {
  it('prefers live magnetType prop over stored/default rideMetadata magnetType', () => {
    expect(resolveEffectiveMagnetType('small', 'large')).toBe('small');
    expect(resolveEffectiveMagnetType('large', 'small')).toBe('large');
  });

  it('falls back to configured magnetType when live is undefined, then large', () => {
    expect(resolveEffectiveMagnetType(undefined, 'small')).toBe('small');
    expect(resolveEffectiveMagnetType(undefined, 'large')).toBe('large');
    expect(resolveEffectiveMagnetType(undefined, undefined)).toBe('large');
  });
});

describe('evaluateVisibilityTransition', () => {
  it('emits app_backgrounded once when hidden and app_resumed with hiddenDurationS on return', () => {
    const t0 = evaluateVisibilityTransition('hidden', null, 1_000);
    expect(t0).toEqual({
      nextHiddenAtMs: 1_000,
      marker: { label: 'app_backgrounded' },
    });

    // Repeated hidden events keep the original timestamp without duplicate markers
    const tDup = evaluateVisibilityTransition('hidden', t0.nextHiddenAtMs, 2_500);
    expect(tDup).toEqual({
      nextHiddenAtMs: 1_000,
      marker: null,
    });

    // Returning to visible emits app_resumed with elapsed seconds
    const tResume = evaluateVisibilityTransition('visible', tDup.nextHiddenAtMs, 212_340);
    expect(tResume).toEqual({
      nextHiddenAtMs: null,
      marker: {
        label: 'app_resumed',
        details: { hiddenDurationS: 211.34 },
      },
    });

    // Visible while not previously hidden is a no-op
    const tNoop = evaluateVisibilityTransition('visible', null, 213_000);
    expect(tNoop).toEqual({
      nextHiddenAtMs: null,
      marker: null,
    });
  });

  it('clamps negative elapsed clock jumps to zero hiddenDurationS', () => {
    const res = evaluateVisibilityTransition('visible', 5_000, 4_000);
    expect(res).toEqual({
      nextHiddenAtMs: null,
      marker: {
        label: 'app_resumed',
        details: { hiddenDurationS: 0 },
      },
    });
  });
});
