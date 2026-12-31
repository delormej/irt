/**
 * Live observe-only Standing Detector & Implicit-Confirm / Tap-to-Reject Validation State Machine.
 *
 * Processes:
 *  - 50 Hz MMA8652FC fore-aft acceleration batches (`0xF9`): zero-mean (DC-removed) rolling RMS
 *    over ~2 s (100 samples) -> `surgeRmsG` (g), removing static frame tilt / gravity bias.
 *  - 4 Hz trainer speed (`v_k`): second-difference rolling RMS -> `d2vRmsMps` (m/s).
 *  - Observe-only firmware `0xF7` bit 4 (`fwStandingFlag`).
 *
 * Ergonomic UX:
 *  - When a standing episode is detected while moving, enters `active` state so Live Ride displays
 *    a giant "Standing? — Tap if NOT Standing" pill.
 *  - If the rider DOES NOT tap and later sits back down (signal drops below release threshold for
 *    `releaseHoldMs`), the episode implicitly confirms (`verdict: "confirmed_no_tap"`) when
 *    duration >= 2.0 s.
 *  - If the rider TAPS the pill, it immediately logs `verdict: "rejected_not_standing"` and
 *    suppresses re-triggering for the remainder of that continuous episode until below release.
 */

import type { RawAccelAxis, RawAccelF9 } from '../ant/irtProtocol';
import type { StorageLike } from '../ant/rideMetadata';

export const AUTO_STREAM_ACCEL_STORAGE_KEY = 'irt-auto-stream-accel';

export function loadAutoStreamAccel(storage?: StorageLike): boolean {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    if (!store) return true; // default ON
    const raw = store.getItem(AUTO_STREAM_ACCEL_STORAGE_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

export function saveAutoStreamAccel(enabled: boolean, storage?: StorageLike): void {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    if (!store) return;
    store.setItem(AUTO_STREAM_ACCEL_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage errors
  }
}

export type StandingDetectionSource = 'accel_0xf9' | 'fw_0xf7' | 'd2v_4hz';

export type StandingValidationVerdict = 'confirmed_no_tap' | 'rejected_not_standing';

export interface StandingValidationMarkerDetails {
  verdict: StandingValidationVerdict;
  startTsMs: number;
  endTsMs: number;
  durationS: number;
  peakSurgeG: number;
  meanSurgeG: number;
  peakD2vMps: number;
  meanCadenceRpm: number | null;
  fwStandingFlag: boolean;
  source: StandingDetectionSource;
}

export interface StandingDetectorConfig {
  /** Rolling window length for DC-removed accel RMS (samples; 100 = 2.0 s @ 50 Hz). */
  accelWindowSamples: number;
  /** Accel stream timeout (ms) before falling back to d2v / 0xF7. */
  accelTimeoutMs: number;
  /** Assert threshold for `surgeRmsG` when `0xF9` is streaming. */
  surgeAssertG: number;
  /** Release threshold for `surgeRmsG` when `0xF9` is streaming. */
  surgeReleaseG: number;
  /** Fallback assert threshold for 4-Hz `rms(d2v)` when `0xF9` is inactive. */
  d2vAssertMps: number;
  /** Fallback release threshold for 4-Hz `rms(d2v)` when `0xF9` is inactive. */
  d2vReleaseMps: number;
  /** Timeout (ms) before clearing stale 4-Hz `d2v` RMS when no new valid sample arrives. */
  d2vTimeoutMs: number;
  /** Timeout (ms) before clearing stale FW `0xF7` standing flag when no fresh frame arrives. */
  fwFlagTimeoutMs: number;
  /** Minimum wheel speed (m/s) required to trigger a standing episode. */
  minSpeedMps: number;
  /** Continuous below-release hold time (ms) before closing an episode. */
  releaseHoldMs: number;
  /** Minimum episode duration (ms) required to emit an implicit `confirmed_no_tap` verdict. */
  minConfirmDurationMs: number;
}

export const DEFAULT_STANDING_DETECTOR_CONFIG: StandingDetectorConfig = {
  accelWindowSamples: 100,
  accelTimeoutMs: 2500,
  surgeAssertG: 0.12,
  surgeReleaseG: 0.08,
  d2vAssertMps: 0.2,
  d2vReleaseMps: 0.15,
  d2vTimeoutMs: 2500,
  fwFlagTimeoutMs: 5000,
  minSpeedMps: 3.5,
  releaseHoldMs: 2000,
  minConfirmDurationMs: 2000,
};

export type StandingEpisodePhase = 'idle' | 'active' | 'suppressed';

export interface ActiveEpisodeSnapshot {
  startTsMs: number;
  durationS: number;
  peakSurgeG: number;
  meanSurgeG: number;
  peakD2vMps: number;
  meanCadenceRpm: number | null;
  source: StandingDetectionSource;
}

export interface StandingValidatorSnapshot {
  phase: StandingEpisodePhase;
  accelLive: boolean;
  accelOdrHz: 50 | 100 | null;
  accelAxis: RawAccelAxis | null;
  surgeRmsG: number;
  d2vRmsMps: number;
  fwStandingFlag: boolean;
  activeEpisode: ActiveEpisodeSnapshot | null;
  /** Recent surgeRmsG history for lightweight live sparkline rendering. */
  surgeHistoryG: number[];
  surgeAssertG: number;
}

interface InternalEpisode {
  startTsMs: number;
  peakSurgeG: number;
  sumSurgeG: number;
  surgeSamples: number;
  peakD2vMps: number;
  sumCadenceRpm: number;
  cadenceSamples: number;
  fwStandingFlagSeen: boolean;
  source: StandingDetectionSource;
  belowReleaseSinceMs: number | null;
}

const D2V_WINDOW_LEN = 12; // ~3 s at 4 Hz
const D2V_MIN_STEP_MS = 150;
const D2V_MAX_STEP_MS = 600;
const SPARKLINE_MAX_POINTS = 60; // ~15 s at 4 Hz
const SPARKLINE_MIN_STEP_MS = 220;

export class StandingValidator {
  private readonly cfg: StandingDetectorConfig;

  // Fixed ring buffer for DC-removed accel RMS (zero per-sample heap allocations)
  private readonly accelRing: Float32Array;
  private accelHead = 0;
  private accelCount = 0;
  private lastAccelMs: number | null = null;
  private accelOdrHz: 50 | 100 | null = null;
  private accelAxis: RawAccelAxis | null = null;
  private surgeRmsG = 0;

  // 4-Hz d2v ring buffer
  private readonly d2vSqRing = new Float32Array(D2V_WINDOW_LEN);
  private d2vHead = 0;
  private d2vCount = 0;
  private lastSpeedSampleMs: number | null = null;
  private lastD2vUpdateMs: number | null = null;
  private prevSpeed1: number | null = null;
  private prevSpeed2: number | null = null;
  private latestSpeedMps: number | null = null;
  private latestCadenceRpm: number | null = null;
  private d2vRmsMps = 0;

  // Observe-only FW 0xF7 bit 4
  private fwStandingFlag = false;
  private lastFwFlagMs: number | null = null;

  // Episode FSM
  private phase: StandingEpisodePhase = 'idle';
  private episode: InternalEpisode | null = null;
  private suppressedBelowSinceMs: number | null = null;

  // Sparkline history
  private readonly sparkline: number[] = [];
  private lastSparklineMs = 0;

  constructor(config?: Partial<StandingDetectorConfig>) {
    this.cfg = { ...DEFAULT_STANDING_DETECTOR_CONFIG, ...config };
    this.accelRing = new Float32Array(Math.max(10, Math.round(this.cfg.accelWindowSamples)));
  }

  reset(): void {
    this.accelRing.fill(0);
    this.accelHead = 0;
    this.accelCount = 0;
    this.lastAccelMs = null;
    this.accelOdrHz = null;
    this.accelAxis = null;
    this.surgeRmsG = 0;

    this.resetD2v();
    this.lastSpeedSampleMs = null;
    this.prevSpeed1 = null;
    this.prevSpeed2 = null;
    this.latestSpeedMps = null;
    this.latestCadenceRpm = null;

    this.fwStandingFlag = false;
    this.lastFwFlagMs = null;
    this.phase = 'idle';
    this.episode = null;
    this.suppressedBelowSinceMs = null;
    this.sparkline.length = 0;
    this.lastSparklineMs = 0;
  }

  /**
   * Ingest a decoded 0xF9 accelerometer FIFO batch and update DC-removed `surgeRmsG`.
   * Returns a completed `standing_validation` marker payload if an active episode ended & confirmed.
   */
  pushAccelPacket(
    pkt: Pick<RawAccelF9, 'samplesG' | 'odrHz' | 'axis'>,
    nowMs: number,
  ): StandingValidationMarkerDetails | null {
    this.accelOdrHz = pkt.odrHz;
    this.accelAxis = pkt.axis;
    return this.pushAccelSamples(pkt.samplesG, nowMs);
  }

  /**
   * Ingest raw acceleration samples (in g) into the DC-removed rolling RMS ring buffer.
   */
  pushAccelSamples(
    samplesG: readonly number[],
    nowMs: number,
  ): StandingValidationMarkerDetails | null {
    const cap = this.accelRing.length;
    let ingested = 0;
    for (let i = 0; i < samplesG.length; i += 1) {
      const val = samplesG[i];
      if (!Number.isFinite(val)) continue;
      this.accelRing[this.accelHead] = val;
      this.accelHead = (this.accelHead + 1) % cap;
      if (this.accelCount < cap) {
        this.accelCount += 1;
      }
      ingested += 1;
    }
    if (ingested > 0) {
      this.lastAccelMs = nowMs;
    }

    // Zero-mean (DC-removed) RMS removes static frame tilt & gravity offset
    if (this.accelCount > 0) {
      let sum = 0;
      for (let i = 0; i < this.accelCount; i += 1) {
        sum += this.accelRing[i];
      }
      const mean = sum / this.accelCount;
      let sumSq = 0;
      for (let i = 0; i < this.accelCount; i += 1) {
        const d = this.accelRing[i] - mean;
        sumSq += d * d;
      }
      this.surgeRmsG = Math.sqrt(sumSq / this.accelCount);
    }

    this.expireStaleSignals(nowMs);
    this.pushSparklinePoint(nowMs);
    return this.evaluate(nowMs);
  }

  /**
   * Update live trainer speed, cadence, and optional observe-only FW 0xF7 standing flag.
   * Returns a completed `standing_validation` marker payload if an active episode ended & confirmed.
   */
  pushTelemetry(
    input: {
      speedMps?: number | null;
      cadenceRpm?: number | null;
      fwStandingFlag?: boolean;
    },
    nowMs: number,
  ): StandingValidationMarkerDetails | null {
    if (input.fwStandingFlag !== undefined) {
      this.fwStandingFlag = input.fwStandingFlag;
      this.lastFwFlagMs = nowMs;
    }
    if (input.cadenceRpm !== undefined) {
      this.latestCadenceRpm =
        input.cadenceRpm !== null && Number.isFinite(input.cadenceRpm) ? input.cadenceRpm : null;
    }
    if (input.speedMps !== undefined) {
      const speed =
        input.speedMps !== null && Number.isFinite(input.speedMps) ? input.speedMps : null;
      this.latestSpeedMps = speed;
      if (speed !== null) {
        if (
          this.lastSpeedSampleMs === null ||
          nowMs - this.lastSpeedSampleMs >= D2V_MIN_STEP_MS
        ) {
          const dtMs = this.lastSpeedSampleMs !== null ? nowMs - this.lastSpeedSampleMs : 0;
          this.lastSpeedSampleMs = nowMs;
          if (dtMs > D2V_MAX_STEP_MS) {
            this.resetD2v();
            this.prevSpeed2 = null;
            this.prevSpeed1 = speed;
          } else {
            if (this.prevSpeed2 !== null && this.prevSpeed1 !== null) {
              const d2v = speed - 2 * this.prevSpeed1 + this.prevSpeed2;
              this.d2vSqRing[this.d2vHead] = d2v * d2v;
              this.d2vHead = (this.d2vHead + 1) % D2V_WINDOW_LEN;
              if (this.d2vCount < D2V_WINDOW_LEN) {
                this.d2vCount += 1;
              }
              let sumSq = 0;
              for (let i = 0; i < this.d2vCount; i += 1) {
                sumSq += this.d2vSqRing[i];
              }
              this.d2vRmsMps = Math.sqrt(sumSq / this.d2vCount);
              this.lastD2vUpdateMs = nowMs;
            }
            this.prevSpeed2 = this.prevSpeed1;
            this.prevSpeed1 = speed;
          }
        }
      }
    }

    this.expireStaleSignals(nowMs);
    this.pushSparklinePoint(nowMs);
    return this.evaluate(nowMs);
  }

  /**
   * Periodic tick (e.g., 4 Hz) so release-hold timers and accel timeouts advance smoothly
   * even if packets pause.
   */
  tick(nowMs: number): StandingValidationMarkerDetails | null {
    this.expireStaleSignals(nowMs);
    this.pushSparklinePoint(nowMs);
    return this.evaluate(nowMs);
  }

  private resetD2v(): void {
    this.d2vSqRing.fill(0);
    this.d2vHead = 0;
    this.d2vCount = 0;
    this.d2vRmsMps = 0;
    this.lastD2vUpdateMs = null;
  }

  private expireStaleSignals(nowMs: number): void {
    if (!this.isAccelLive(nowMs)) {
      this.surgeRmsG = 0;
    }
    if (this.lastD2vUpdateMs !== null && nowMs - this.lastD2vUpdateMs > this.cfg.d2vTimeoutMs) {
      this.resetD2v();
    }
    if (
      this.fwStandingFlag &&
      this.lastFwFlagMs !== null &&
      nowMs - this.lastFwFlagMs > this.cfg.fwFlagTimeoutMs
    ) {
      this.fwStandingFlag = false;
      this.lastFwFlagMs = null;
    }
  }

  /**
   * Called when the rider TAPS the "Standing? — Tap if NOT Standing" pill.
   * Immediately logs `rejected_not_standing` and suppresses re-triggering until signal drops below release.
   */
  rejectActiveEpisode(nowMs: number): StandingValidationMarkerDetails | null {
    if (this.phase !== 'active' || !this.episode) {
      return null;
    }
    const details = this.buildMarkerDetails(this.episode, 'rejected_not_standing', nowMs);
    this.phase = 'suppressed';
    this.episode = null;
    this.suppressedBelowSinceMs = null;
    return details;
  }

  getSnapshot(nowMs: number): StandingValidatorSnapshot {
    const accelLive = this.isAccelLive(nowMs);
    const ep = this.phase === 'active' ? this.episode : null;
    return {
      phase: this.phase,
      accelLive,
      accelOdrHz: accelLive ? this.accelOdrHz : null,
      accelAxis: accelLive ? this.accelAxis : null,
      surgeRmsG: accelLive ? this.surgeRmsG : 0,
      d2vRmsMps: this.d2vRmsMps,
      fwStandingFlag: this.fwStandingFlag,
      activeEpisode: ep
        ? {
            startTsMs: ep.startTsMs,
            durationS: Math.max(0, (nowMs - ep.startTsMs) / 1000),
            peakSurgeG: ep.peakSurgeG,
            meanSurgeG: ep.surgeSamples > 0 ? ep.sumSurgeG / ep.surgeSamples : 0,
            peakD2vMps: ep.peakD2vMps,
            meanCadenceRpm:
              ep.cadenceSamples > 0 ? Math.round(ep.sumCadenceRpm / ep.cadenceSamples) : null,
            source: ep.source,
          }
        : null,
      surgeHistoryG: [...this.sparkline],
      surgeAssertG: this.cfg.surgeAssertG,
    };
  }

  private isAccelLive(nowMs: number): boolean {
    return (
      this.lastAccelMs !== null &&
      this.accelCount > 0 &&
      nowMs - this.lastAccelMs <= this.cfg.accelTimeoutMs
    );
  }

  private pushSparklinePoint(nowMs: number): void {
    if (this.lastSparklineMs > 0 && nowMs - this.lastSparklineMs < SPARKLINE_MIN_STEP_MS) {
      return;
    }
    this.lastSparklineMs = nowMs;
    const val = this.isAccelLive(nowMs) ? this.surgeRmsG : 0;
    this.sparkline.push(val);
    if (this.sparkline.length > SPARKLINE_MAX_POINTS) {
      this.sparkline.shift();
    }
  }

  private evaluate(nowMs: number): StandingValidationMarkerDetails | null {
    const accelLive = this.isAccelLive(nowMs);
    const moving = this.latestSpeedMps !== null && this.latestSpeedMps > this.cfg.minSpeedMps;

    let shouldAssert = false;
    let belowRelease = true;
    let source: StandingDetectionSource = 'accel_0xf9';

    if (accelLive) {
      source = 'accel_0xf9';
      shouldAssert = moving && this.surgeRmsG > this.cfg.surgeAssertG;
      belowRelease = !moving || this.surgeRmsG < this.cfg.surgeReleaseG;
    } else {
      source = this.fwStandingFlag ? 'fw_0xf7' : 'd2v_4hz';
      shouldAssert = moving && (this.fwStandingFlag || this.d2vRmsMps > this.cfg.d2vAssertMps);
      belowRelease = !moving || (!this.fwStandingFlag && this.d2vRmsMps < this.cfg.d2vReleaseMps);
    }

    if (this.phase === 'idle') {
      if (shouldAssert) {
        this.phase = 'active';
        this.episode = {
          startTsMs: nowMs,
          peakSurgeG: accelLive ? this.surgeRmsG : 0,
          sumSurgeG: accelLive ? this.surgeRmsG : 0,
          surgeSamples: accelLive ? 1 : 0,
          peakD2vMps: this.d2vRmsMps,
          sumCadenceRpm: this.latestCadenceRpm ?? 0,
          cadenceSamples: this.latestCadenceRpm !== null ? 1 : 0,
          fwStandingFlagSeen: this.fwStandingFlag,
          source,
          belowReleaseSinceMs: null,
        };
      }
      return null;
    }

    if (this.phase === 'suppressed') {
      if (belowRelease) {
        if (this.suppressedBelowSinceMs === null) {
          this.suppressedBelowSinceMs = nowMs;
        }
        if (nowMs - this.suppressedBelowSinceMs >= this.cfg.releaseHoldMs) {
          this.phase = 'idle';
          this.suppressedBelowSinceMs = null;
        }
      } else {
        this.suppressedBelowSinceMs = null;
      }
      return null;
    }

    // phase === 'active'
    const ep = this.episode!;
    if (accelLive) {
      if (this.surgeRmsG > ep.peakSurgeG) ep.peakSurgeG = this.surgeRmsG;
      ep.sumSurgeG += this.surgeRmsG;
      ep.surgeSamples += 1;
    }
    if (this.d2vRmsMps > ep.peakD2vMps) {
      ep.peakD2vMps = this.d2vRmsMps;
    }
    if (this.latestCadenceRpm !== null) {
      ep.sumCadenceRpm += this.latestCadenceRpm;
      ep.cadenceSamples += 1;
    }
    if (this.fwStandingFlag) {
      ep.fwStandingFlagSeen = true;
    }

    if (belowRelease) {
      if (ep.belowReleaseSinceMs === null) {
        ep.belowReleaseSinceMs = nowMs;
      }
      if (nowMs - ep.belowReleaseSinceMs >= this.cfg.releaseHoldMs) {
        const endTsMs = ep.belowReleaseSinceMs;
        const durationMs = Math.max(0, endTsMs - ep.startTsMs);
        this.phase = 'idle';
        this.episode = null;
        if (durationMs >= this.cfg.minConfirmDurationMs) {
          return this.buildMarkerDetails(ep, 'confirmed_no_tap', endTsMs);
        }
      }
    } else {
      ep.belowReleaseSinceMs = null;
    }

    return null;
  }

  private buildMarkerDetails(
    ep: InternalEpisode,
    verdict: StandingValidationVerdict,
    endTsMs: number,
  ): StandingValidationMarkerDetails {
    const durationS = Number((Math.max(0, endTsMs - ep.startTsMs) / 1000).toFixed(2));
    const meanSurgeG = ep.surgeSamples > 0 ? ep.sumSurgeG / ep.surgeSamples : 0;
    const meanCadenceRpm =
      ep.cadenceSamples > 0 ? Math.round(ep.sumCadenceRpm / ep.cadenceSamples) : null;
    return {
      verdict,
      startTsMs: ep.startTsMs,
      endTsMs,
      durationS,
      peakSurgeG: Number(ep.peakSurgeG.toFixed(4)),
      meanSurgeG: Number(meanSurgeG.toFixed(4)),
      peakD2vMps: Number(ep.peakD2vMps.toFixed(4)),
      meanCadenceRpm,
      fwStandingFlag: ep.fwStandingFlagSeen,
      source: ep.source,
    };
  }
}
