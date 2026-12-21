import { TrainerMode, isPowerOnErgTarget } from '../ant/irtProtocol';

export interface RideSample {
  timestampMs: number;
  powerW: number;
  speedMph: number;
  cadenceRpm: number | null;
  servoPos: number | null;
  target: number | null;
  mode: TrainerMode | null;
}

export interface RideStats {
  elapsedSeconds: number;
  distanceMeters: number;
  powerAvg3s: number;
  powerAvg10s: number;
  powerAvg30s: number;
  maxPowerW: number;
  ergSamplesTotal: number;
  ergSamplesOnTarget: number;
}

export const MAX_RIDE_SAMPLES = 300; // 5 minutes at 1 Hz
export const MPS_TO_MPH = 2.23693629;

export const EMPTY_RIDE_STATS: RideStats = {
  elapsedSeconds: 0,
  distanceMeters: 0,
  powerAvg3s: 0,
  powerAvg10s: 0,
  powerAvg30s: 0,
  maxPowerW: 0,
  ergSamplesTotal: 0,
  ergSamplesOnTarget: 0,
};

export interface RidePointInput {
  nowMs: number;
  instantPowerW?: number;
  speedMps?: number;
  cadenceRpm?: number | null;
  servoPos?: number | null;
  target?: number | null;
  mode?: TrainerMode | null;
  /** External cumulative elapsed seconds (e.g. ANT+ rollover). Ignored when integrateWallClock is true. */
  elapsedSeconds?: number;
  /** External cumulative distance in meters (e.g. ANT+ rollover). Ignored when integrateWallClock is true. */
  distanceMeters?: number;
  /** Integrate wall-clock elapsed (when speedMps > 0.25) and distance (speedMps * dtSec), clamped to 5 s/step. */
  integrateWallClock?: boolean;
  /** Bypass the 1 Hz (>= 1000 ms) sample append throttle (useful for 1 Hz BLE notifications). */
  bypassThrottle?: boolean;
}

export interface RideStatsUpdate {
  stats: RideStats;
  sampleAppended: boolean;
  sample: RideSample | null;
  samples: RideSample[];
}

export class RideStatsAccumulator {
  private powerHistory: Array<{ t: number; w: number }> = [];
  private maxPowerW = 0;
  private ergSamplesTotal = 0;
  private ergSamplesOnTarget = 0;
  private lastSampleMs: number | null = null;
  private prevWallClockMs: number | null = null;
  private elapsedSeconds = 0;
  private distanceMeters = 0;
  private samples: RideSample[] = [];
  private lastStats: RideStats = { ...EMPTY_RIDE_STATS };

  reset(): void {
    this.powerHistory = [];
    this.maxPowerW = 0;
    this.ergSamplesTotal = 0;
    this.ergSamplesOnTarget = 0;
    this.lastSampleMs = null;
    this.prevWallClockMs = null;
    this.elapsedSeconds = 0;
    this.distanceMeters = 0;
    this.samples = [];
    this.lastStats = { ...EMPTY_RIDE_STATS };
  }

  getSamples(): RideSample[] {
    return this.samples;
  }

  getStats(): RideStats {
    return this.lastStats;
  }

  push(input: RidePointInput): RideStatsUpdate {
    const now = input.nowMs;
    const powerW = input.instantPowerW ?? 0;
    const speedMps = Math.max(0, input.speedMps ?? 0);

    if (powerW > this.maxPowerW) {
      this.maxPowerW = powerW;
    }

    const hist = this.powerHistory;
    hist.push({ t: now, w: powerW });
    const cutoff30 = now - 30_000;
    while (hist.length > 0 && hist[0].t < cutoff30) {
      hist.shift();
    }

    const avgWindow = (sec: number): number => {
      const minT = now - sec * 1000;
      let sum = 0;
      let count = 0;
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].t < minT) break;
        sum += hist[i].w;
        count++;
      }
      return count > 0 ? Math.round(sum / count) : 0;
    };

    const powerAvg3s = avgWindow(3);

    if (input.integrateWallClock) {
      if (this.prevWallClockMs !== null) {
        const dtSec = Math.min(5, Math.max(0, (now - this.prevWallClockMs) / 1000));
        if (speedMps > 0.25) {
          this.elapsedSeconds += dtSec;
        }
        this.distanceMeters += speedMps * dtSec;
      }
      this.prevWallClockMs = now;
    }

    const shouldAppend =
      Boolean(input.bypassThrottle) ||
      this.lastSampleMs === null ||
      now - this.lastSampleMs >= 1000;

    let sample: RideSample | null = null;
    if (shouldAppend) {
      this.lastSampleMs = now;
      const mode = input.mode ?? null;
      const target = input.target ?? null;
      if (mode === 'erg' && target !== null && input.instantPowerW !== undefined) {
        this.ergSamplesTotal += 1;
        if (isPowerOnErgTarget(powerAvg3s, target)) {
          this.ergSamplesOnTarget += 1;
        }
      }
      sample = {
        timestampMs: now,
        powerW,
        speedMph: speedMps * MPS_TO_MPH,
        cadenceRpm: input.cadenceRpm ?? null,
        servoPos: input.servoPos ?? null,
        target,
        mode,
      };
      const next = [...this.samples, sample];
      this.samples =
        next.length > MAX_RIDE_SAMPLES ? next.slice(next.length - MAX_RIDE_SAMPLES) : next;
    }

    const stats: RideStats = {
      elapsedSeconds: input.integrateWallClock
        ? this.elapsedSeconds
        : (input.elapsedSeconds ?? this.elapsedSeconds),
      distanceMeters: input.integrateWallClock
        ? this.distanceMeters
        : (input.distanceMeters ?? this.distanceMeters),
      powerAvg3s,
      powerAvg10s: avgWindow(10),
      powerAvg30s: avgWindow(30),
      maxPowerW: this.maxPowerW,
      ergSamplesTotal: this.ergSamplesTotal,
      ergSamplesOnTarget: this.ergSamplesOnTarget,
    };
    this.lastStats = stats;

    return {
      stats,
      sampleAppended: sample !== null,
      sample,
      samples: this.samples,
    };
  }
}

export function createRideStatsAccumulator(): RideStatsAccumulator {
  return new RideStatsAccumulator();
}
