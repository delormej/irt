export const MULTI_RUN_COUNT = 3;

/**
 * Wait after Page 0x01 response before arming hands-free auto-start so firmware's
 * CAL_STATE_RESPONDING (3 ticks @ 4 Hz ≈ 0.75 s) has returned to CAL_STATE_IDLE.
 */
export const MULTI_RUN_POST_RESPONSE_COOLDOWN_MS = 1500;

/** Minimum live speed (~10.1 mph / 16.2 kph) required to auto-start runs 2 & 3. */
export const MULTI_RUN_PEDAL_MIN_SPEED_MPS = 4.5;

/** Required speed rise above the post-run minimum so residual coasting never re-triggers. */
export const MULTI_RUN_PEDAL_MIN_RISE_MPS = 1.0;

/** Continuous duration the pedaling condition must hold before triggering the next run. */
export const MULTI_RUN_PEDAL_HOLD_MS = 500;

/** Relative spread threshold ((max - min) / |mean| * 100) for warning the rider. */
export const MULTI_RUN_HIGH_SPREAD_PCT = 5.0;

export type MultiRunPhase = 'idle' | 'running' | 'waiting_for_pedal' | 'saving' | 'complete';

export interface MultiRunSample {
  runIndex: number;
  value: number;
  spinDownTimeMs?: number;
  temperatureC?: number;
}

export interface MultiRunStats {
  mean: number;
  min: number;
  max: number;
  spread: number;
  spreadPct: number | null;
  highSpread: boolean;
}

export interface PedalStartTracker {
  armedAtMs: number;
  minSpeedMps: number | null;
  aboveSinceMs: number | null;
}

export function createPedalStartTracker(
  nowMs: number,
  cooldownMs = MULTI_RUN_POST_RESPONSE_COOLDOWN_MS,
): PedalStartTracker {
  return {
    armedAtMs: nowMs + cooldownMs,
    minSpeedMps: null,
    aboveSinceMs: null,
  };
}

/**
 * Tracks live speed between back-to-back runs to detect deliberate re-pedaling
 * without requiring the rider to reach for a button on the rollers.
 */
export function updatePedalStartTracker(
  tracker: PedalStartTracker,
  speedMps: number | undefined,
  nowMs: number,
): { tracker: PedalStartTracker; triggered: boolean; holding: boolean; remainingCooldownMs: number } {
  const remainingCooldownMs = Math.max(0, tracker.armedAtMs - nowMs);
  if (speedMps === undefined || !Number.isFinite(speedMps)) {
    return {
      tracker: { ...tracker, aboveSinceMs: null },
      triggered: false,
      holding: false,
      remainingCooldownMs,
    };
  }

  const minSpeedMps =
    tracker.minSpeedMps === null ? speedMps : Math.min(tracker.minSpeedMps, speedMps);

  const isRisingPedal =
    nowMs >= tracker.armedAtMs &&
    speedMps >= MULTI_RUN_PEDAL_MIN_SPEED_MPS &&
    speedMps - minSpeedMps >= MULTI_RUN_PEDAL_MIN_RISE_MPS;

  if (!isRisingPedal) {
    return {
      tracker: { ...tracker, minSpeedMps, aboveSinceMs: null },
      triggered: false,
      holding: false,
      remainingCooldownMs,
    };
  }

  const aboveSinceMs = tracker.aboveSinceMs ?? nowMs;
  const triggered = nowMs - aboveSinceMs >= MULTI_RUN_PEDAL_HOLD_MS;
  return {
    tracker: { ...tracker, minSpeedMps, aboveSinceMs },
    triggered,
    holding: !triggered,
    remainingCooldownMs,
  };
}

export function computeMultiRunStats(values: number[]): MultiRunStats | null {
  if (values.length === 0) return null;
  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) return null;
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / values.length;
  const spread = max - min;
  const spreadPct = mean !== 0 ? (spread / Math.abs(mean)) * 100 : null;
  const highSpread = spreadPct !== null && spreadPct > MULTI_RUN_HIGH_SPREAD_PCT;
  return { mean, min, max, spread, spreadPct, highSpread };
}

/**
 * Mirrors emotion firmware `calibration_encode_gap_offset()` while clamping to
 * the PWA encoder's allowed range (-750..1500) and avoiding the reserved -1 sentinel.
 */
export function kGapToGapOffset(kGap: number): number {
  if (!Number.isFinite(kGap) || kGap <= 0) {
    return 0;
  }
  const rounded = Math.round((kGap - 1.0) * 1000.0);
  const clamped = Math.max(-750, Math.min(1500, rounded));
  return clamped === -1 ? 0 : clamped;
}

export function speakCalibrationCue(text: string, enabled: boolean): void {
  if (!enabled || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
  } catch {
    // Best-effort voice cue; ignore browser speech synthesis errors.
  }
}
