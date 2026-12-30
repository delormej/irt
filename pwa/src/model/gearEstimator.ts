/**
 * Pure, zero-import gear ratio, gear ID, self-calibration, and shift event
 * estimator for Phase 19A (PWA only).
 *
 * Uses roller speed (m/s) and external cadence (rpm) to compute bicycle
 * development (m/rev), gear ratio, nearest chainring x cassette combo with
 * hysteresis and front-ring continuity, rolling-median wheel circumference
 * self-calibration, and debounced front/rear shift detection.
 */

export interface GearConfig {
  /** Chainring tooth counts, e.g. [50, 34] or [42] for 1x. */
  chainrings: number[];
  /** Cassette cog tooth counts, e.g. [11, 12, 13, 14, 15, 17, 19, 21, 24, 28]. */
  cassette: number[];
  /** Nominal wheel circumference in mm (e.g. 2105 for 700x25c). */
  wheelCircumferenceMm: number;
}

export interface GearPreset<T extends readonly number[]> {
  id: string;
  label: string;
  teeth: T;
}

export const DEFAULT_WHEEL_CIRCUMFERENCE_MM = 2105;

export const CHAINRING_PRESETS: ReadonlyArray<GearPreset<readonly number[]>> = [
  { id: '50-34', label: '50/34', teeth: [50, 34] },
  { id: '52-36', label: '52/36', teeth: [52, 36] },
  { id: '53-39', label: '53/39', teeth: [53, 39] },
  { id: '1x-40', label: '1× 40', teeth: [40] },
  { id: '1x-42', label: '1× 42', teeth: [42] },
  { id: '1x-44', label: '1× 44', teeth: [44] },
];

export const CASSETTE_PRESETS: ReadonlyArray<GearPreset<readonly number[]>> = [
  { id: '11-28', label: '11-28', teeth: [11, 12, 13, 14, 15, 17, 19, 21, 24, 28] },
  { id: '11-30', label: '11-30', teeth: [11, 12, 13, 14, 15, 17, 19, 21, 24, 27, 30] },
  { id: '11-32', label: '11-32', teeth: [11, 12, 13, 14, 16, 18, 20, 22, 25, 28, 32] },
  { id: '11-34', label: '11-34', teeth: [11, 12, 13, 14, 15, 17, 19, 21, 24, 27, 30, 34] },
  { id: '10-33', label: '10-33', teeth: [10, 11, 12, 13, 14, 15, 17, 19, 21, 24, 28, 33] },
  { id: '10-36', label: '10-36', teeth: [10, 11, 12, 13, 15, 17, 19, 21, 24, 28, 32, 36] },
];

export const DEFAULT_GEAR_CONFIG: GearConfig = {
  chainrings: [...CHAINRING_PRESETS[0].teeth],
  cassette: [...CASSETTE_PRESETS[2].teeth],
  wheelCircumferenceMm: DEFAULT_WHEEL_CIRCUMFERENCE_MM,
};

export type GearGateReason =
  | 'ok'
  | 'no_cadence'
  | 'no_speed'
  | 'low_power'
  | 'cadence_range'
  | 'low_speed'
  | 'unstable_cadence'
  | 'coasting';

export type ShiftEventType = 'front' | 'rear';

export interface GearSampleInput {
  timestampMs: number;
  speedMps: number | null;
  cadenceRpm: number | null;
  powerW: number | null;
}

export interface GearCombo {
  front: number;
  rear: number;
  label: string;
  ratio: number;
  logRatio: number;
  crossChained: boolean;
}

export interface GearStats {
  totalGatedSeconds: number;
  timeInGearSec: Record<string, number>;
  crossChainSeconds: number;
  crossChainPct: number;
  frontShiftCount: number;
  rearShiftCount: number;
  scaleFactor: number;
  measuredWheelCircumferenceMm: number;
  calibrationSampleCount: number;
}

export interface GearEstimate {
  valid: boolean;
  gateReason: GearGateReason;
  developmentM: number | null;
  gearRatio: number | null;
  gearFront: number | null;
  gearRear: number | null;
  gearLabel: string | null;
  crossChained: boolean;
  shiftEvent: ShiftEventType | null;
  scaleFactor: number;
  measuredWheelCircumferenceMm: number;
  stats: GearStats;
}

export interface GearOverrideEvent {
  timestampMs: number;
  previousFront: number;
  previousRear: number;
  previousLabel: string;
  previousRatio: number;
  newFront: number;
  newRear: number;
  newLabel: string;
  newRatio: number;
  rawRatio: number | null;
  calibratedRatio: number | null;
  developmentM: number | null;
  speedMps: number | null;
  cadenceRpm: number | null;
  powerW: number | null;
  scaleFactor: number;
  measuredWheelCircumferenceMm: number;
  reason: 'ring_swap';
}

export interface GearEstimatorOptions {
  /** Minimum power (W) for valid drivetrain-engaged samples. Default 50. */
  minPowerW?: number;
  /** Minimum cadence (rpm). Default 40. */
  minCadenceRpm?: number;
  /** Maximum cadence (rpm). Default 150. */
  maxCadenceRpm?: number;
  /** Minimum roller speed (m/s). Default 3.0. */
  minSpeedMps?: number;
  /** Maximum allowed deceleration (m/s^2) before treating sample as coasting. Default -0.6. */
  coastingDvDtThreshold?: number;
  /** Maximum cadence coefficient of variation over recent window. Default 0.05 (5%). */
  maxCadenceCv?: number;
  /** Minimum relative cadence step for shift detection. Default 0.05 (5%). */
  shiftCadenceStepFrac?: number;
  /** Maximum relative speed change during a shift step. Default 0.05 (5%). */
  shiftMaxSpeedStepFrac?: number;
  /** Consecutive confirmation samples required to emit a shift event. Default 2. */
  shiftConfirmSamples?: number;
  /** Log-ratio hysteresis margin to prevent oscillation between adjacent cogs. Default 0.018. */
  hysteresisLogMargin?: number;
  /** Log-ratio penalty for switching front chainrings when overlapping combos exist. Default 0.06 (~6%). */
  frontSwitchLogPenalty?: number;
  /** Log-ratio jump threshold that clearly indicates a front ring change. Defaults to 72% of the configured chainring ratio step (~0.28 for 50/34, min 0.22). */
  frontJumpLogThreshold?: number;
  /** Max samples kept in the self-calibration rolling median window. Default 60. */
  calibrationWindowSize?: number;
  /** Min calibration samples before applying the median scale factor. Default 5. */
  calibrationMinSamples?: number;
}

const DEFAULT_OPTIONS: Required<GearEstimatorOptions> = {
  minPowerW: 50,
  minCadenceRpm: 40,
  maxCadenceRpm: 150,
  minSpeedMps: 3.0,
  coastingDvDtThreshold: -0.6,
  maxCadenceCv: 0.05,
  shiftCadenceStepFrac: 0.05,
  shiftMaxSpeedStepFrac: 0.05,
  shiftConfirmSamples: 2,
  hysteresisLogMargin: 0.018,
  frontSwitchLogPenalty: 0.06,
  frontJumpLogThreshold: 0.26,
  calibrationWindowSize: 60,
  calibrationMinSamples: 5,
};

const SCALE_MIN = 0.85;
const SCALE_MAX = 1.18;
const MAX_DT_SEC = 5.0;
const CADENCE_WINDOW_LEN = 3;
const CROSS_CHAIN_TIEBREAK_PENALTY = 0.025;

function computeFrontJumpThreshold(config: GearConfig | null, fallback: number): number {
  if (!config || config.chainrings.length < 2) {
    return fallback;
  }
  const rings = Array.from(
    new Set(config.chainrings.filter((t) => Number.isFinite(t) && t >= 20 && t <= 70).map(Math.round)),
  ).sort((a, b) => b - a);
  if (rings.length < 2) {
    return fallback;
  }
  let minStep = Infinity;
  for (let i = 0; i < rings.length - 1; i++) {
    const step = Math.log(rings[i] / rings[i + 1]);
    if (step > 0 && step < minStep) {
      minStep = step;
    }
  }
  if (!Number.isFinite(minStep)) {
    return fallback;
  }
  return Math.max(0.22, minStep * 0.72);
}

export function formatGearCombo(front: number, rear: number): string {
  return `${front}×${rear}`;
}

export function isCrossChained(
  chainrings: readonly number[],
  cassette: readonly number[],
  front: number,
  rear: number,
): boolean {
  if (chainrings.length < 2 || cassette.length < 2) {
    return false;
  }
  const bigRing = Math.max(...chainrings);
  const smallRing = Math.min(...chainrings);
  const bigCog = Math.max(...cassette);
  const smallCog = Math.min(...cassette);
  return (front === bigRing && rear === bigCog) || (front === smallRing && rear === smallCog);
}

export function buildGearCombos(config: GearConfig | null): GearCombo[] {
  if (!config || config.chainrings.length === 0 || config.cassette.length === 0) {
    return [];
  }
  const uniqueRings = Array.from(
    new Set(config.chainrings.filter((t) => Number.isFinite(t) && t >= 20 && t <= 70).map(Math.round)),
  ).sort((a, b) => b - a);
  const uniqueCogs = Array.from(
    new Set(config.cassette.filter((t) => Number.isFinite(t) && t >= 8 && t <= 55).map(Math.round)),
  ).sort((a, b) => a - b);

  const combos: GearCombo[] = [];
  for (const front of uniqueRings) {
    for (const rear of uniqueCogs) {
      const ratio = front / rear;
      combos.push({
        front,
        rear,
        label: formatGearCombo(front, rear),
        ratio,
        logRatio: Math.log(ratio),
        crossChained: isCrossChained(uniqueRings, uniqueCogs, front, rear),
      });
    }
  }
  return combos;
}

export function parseTeethList(text: string, min = 8, max = 70): number[] | null {
  const parts = text
    .split(/[\s,;/]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const values: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < min || n > max) return null;
    values.push(n);
  }
  return Array.from(new Set(values));
}

export function formatGearChipText(estimate: {
  gearLabel: string | null;
  gearRatio: number | null;
  developmentM: number | null;
}): string | null {
  if (estimate.gearRatio === null || estimate.developmentM === null) {
    return null;
  }
  const ratioStr = estimate.gearRatio.toFixed(2);
  const devStr = `${estimate.developmentM.toFixed(1)} m/rev`;
  if (estimate.gearLabel) {
    return `${estimate.gearLabel} · ${ratioStr} · ${devStr}`;
  }
  return `${ratioStr} · ${devStr}`;
}

export function computeMedian(values: readonly number[]): number {
  if (values.length === 0) return 1.0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function computeCv(values: readonly number[]): number {
  if (values.length < 2) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / values.length;
  if (mean <= 0) return Infinity;
  let sq = 0;
  for (const v of values) {
    const d = v - mean;
    sq += d * d;
  }
  const std = Math.sqrt(sq / values.length);
  return std / mean;
}

interface PendingShift {
  type: ShiftEventType;
  count: number;
  targetCombo: GearCombo | null;
}

export class GearEstimator {
  private config: GearConfig | null;
  private combos: GearCombo[];
  private readonly opts: Required<GearEstimatorOptions>;
  private readonly hasExplicitFrontJumpThreshold: boolean;
  private effectiveFrontJumpLogThreshold: number;

  private cadenceWindow: number[] = [];
  private prevTimestampMs: number | null = null;
  private prevSpeedMps: number | null = null;
  private baselineCadenceRpm: number | null = null;
  private baselineSpeedMps: number | null = null;

  private currentCombo: GearCombo | null = null;
  private activeFrontRing: number | null = null;
  private pendingShift: PendingShift | null = null;
  private requireResumeConfirm = false;

  private calRatios: number[] = [];
  private scaleFactor = 1.0;
  private lastSample: {
    speedMps: number | null;
    cadenceRpm: number | null;
    powerW: number | null;
    developmentM: number | null;
    rawRatio: number | null;
    calibratedRatio: number | null;
  } | null = null;

  private totalGatedSeconds = 0;
  private timeInGearSec: Record<string, number> = {};
  private crossChainSeconds = 0;
  private frontShiftCount = 0;
  private rearShiftCount = 0;

  constructor(config: GearConfig | null, options: GearEstimatorOptions = {}) {
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.hasExplicitFrontJumpThreshold = options.frontJumpLogThreshold !== undefined;
    this.config = config ? { ...config, chainrings: [...config.chainrings], cassette: [...config.cassette] } : null;
    this.combos = buildGearCombos(this.config);
    this.effectiveFrontJumpLogThreshold = this.hasExplicitFrontJumpThreshold
      ? this.opts.frontJumpLogThreshold
      : computeFrontJumpThreshold(this.config, this.opts.frontJumpLogThreshold);
  }

  setConfig(config: GearConfig | null): void {
    this.config = config ? { ...config, chainrings: [...config.chainrings], cassette: [...config.cassette] } : null;
    this.combos = buildGearCombos(this.config);
    this.effectiveFrontJumpLogThreshold = this.hasExplicitFrontJumpThreshold
      ? this.opts.frontJumpLogThreshold
      : computeFrontJumpThreshold(this.config, this.opts.frontJumpLogThreshold);
    this.currentCombo = null;
    this.activeFrontRing = null;
    this.pendingShift = null;
    this.requireResumeConfirm = false;
    this.calRatios = [];
    this.scaleFactor = 1.0;
    this.lastSample = null;
  }

  reset(): void {
    this.cadenceWindow = [];
    this.prevTimestampMs = null;
    this.prevSpeedMps = null;
    this.baselineCadenceRpm = null;
    this.baselineSpeedMps = null;
    this.currentCombo = null;
    this.activeFrontRing = null;
    this.pendingShift = null;
    this.requireResumeConfirm = false;
    this.calRatios = [];
    this.scaleFactor = 1.0;
    this.lastSample = null;
    this.totalGatedSeconds = 0;
    this.timeInGearSec = {};
    this.crossChainSeconds = 0;
    this.frontShiftCount = 0;
    this.rearShiftCount = 0;
  }

  /**
   * Manually swap the active front chainring (e.g. little <-> big ring) to the
   * closest matching ratio on a different chainring and lock ring continuity
   * onto it. Does not increment frontShiftCount.
   */
  swapFrontRing(
    timestampMs = Date.now(),
  ): { estimate: GearEstimate; override: GearOverrideEvent } | null {
    const previous = this.currentCombo;
    if (!previous || this.combos.length === 0) {
      return null;
    }

    const lastCal = this.lastSample?.calibratedRatio ?? null;
    const targetLogRatio =
      lastCal !== null && Number.isFinite(lastCal) && lastCal > 0
        ? Math.log(lastCal)
        : previous.logRatio;

    let best: GearCombo | null = null;
    let bestDist = Infinity;
    for (const combo of this.combos) {
      if (combo.front === previous.front) continue;
      const dist = Math.abs(targetLogRatio - combo.logRatio);
      if (dist < bestDist) {
        bestDist = dist;
        best = combo;
      }
    }
    if (!best) {
      return null;
    }

    this.currentCombo = best;
    this.activeFrontRing = best.front;
    this.pendingShift = null;

    const wheelMm = this.getWheelCircumferenceMm();
    const measuredWheelCircumferenceMm = Math.round(wheelMm * this.scaleFactor);
    const override: GearOverrideEvent = {
      timestampMs,
      previousFront: previous.front,
      previousRear: previous.rear,
      previousLabel: previous.label,
      previousRatio: previous.ratio,
      newFront: best.front,
      newRear: best.rear,
      newLabel: best.label,
      newRatio: best.ratio,
      rawRatio: this.lastSample?.rawRatio ?? null,
      calibratedRatio: lastCal,
      developmentM: this.lastSample?.developmentM ?? null,
      speedMps: this.lastSample?.speedMps ?? null,
      cadenceRpm: this.lastSample?.cadenceRpm ?? null,
      powerW: this.lastSample?.powerW ?? null,
      scaleFactor: this.scaleFactor,
      measuredWheelCircumferenceMm,
      reason: 'ring_swap',
    };

    const estimate: GearEstimate = {
      valid: lastCal !== null,
      gateReason: 'ok',
      developmentM: this.lastSample?.developmentM ?? null,
      gearRatio: lastCal ?? best.ratio,
      gearFront: best.front,
      gearRear: best.rear,
      gearLabel: best.label,
      crossChained: best.crossChained,
      shiftEvent: null,
      scaleFactor: this.scaleFactor,
      measuredWheelCircumferenceMm,
      stats: this.getStats(),
    };

    return { estimate, override };
  }

  getWheelCircumferenceMm(): number {
    const mm = this.config?.wheelCircumferenceMm;
    return mm !== undefined && Number.isFinite(mm) && mm > 0 ? mm : DEFAULT_WHEEL_CIRCUMFERENCE_MM;
  }

  getStats(): GearStats {
    const wheelMm = this.getWheelCircumferenceMm();
    return {
      totalGatedSeconds: this.totalGatedSeconds,
      timeInGearSec: { ...this.timeInGearSec },
      crossChainSeconds: this.crossChainSeconds,
      crossChainPct:
        this.totalGatedSeconds > 0 ? (this.crossChainSeconds / this.totalGatedSeconds) * 100 : 0,
      frontShiftCount: this.frontShiftCount,
      rearShiftCount: this.rearShiftCount,
      scaleFactor: this.scaleFactor,
      measuredWheelCircumferenceMm: Math.round(wheelMm * this.scaleFactor),
      calibrationSampleCount: this.calRatios.length,
    };
  }

  update(sample: GearSampleInput): GearEstimate {
    const { timestampMs, speedMps, cadenceRpm, powerW } = sample;
    const rawDtSec =
      this.prevTimestampMs !== null ? Math.max(0, (timestampMs - this.prevTimestampMs) / 1000) : 0;
    const dtSec = Math.min(MAX_DT_SEC, rawDtSec);
    const dvDt =
      dtSec > 0 && speedMps !== null && this.prevSpeedMps !== null
        ? (speedMps - this.prevSpeedMps) / dtSec
        : 0;

    // Clear stale shift baseline after a long dropout/pause gap so resume cannot trigger a false shift
    if (rawDtSec >= MAX_DT_SEC) {
      this.clearShiftBaseline();
      if (this.currentCombo !== null) {
        this.requireResumeConfirm = true;
      }
    }

    this.prevTimestampMs = timestampMs;
    this.prevSpeedMps = speedMps;

    const wheelMm = this.getWheelCircumferenceMm();
    const wheelM = wheelMm / 1000;

    // Basic presence / range checks
    if (cadenceRpm === null || !Number.isFinite(cadenceRpm) || cadenceRpm <= 0) {
      this.clearShiftBaseline();
      if (this.currentCombo !== null) this.requireResumeConfirm = true;
      return this.makeInvalid('no_cadence');
    }
    if (speedMps === null || !Number.isFinite(speedMps) || speedMps <= 0) {
      this.clearShiftBaseline();
      if (this.currentCombo !== null) this.requireResumeConfirm = true;
      return this.makeInvalid('no_speed');
    }

    const isCoasting = dvDt < this.opts.coastingDvDtThreshold;
    if (isCoasting) {
      this.clearShiftBaseline();
      if (this.currentCombo !== null) this.requireResumeConfirm = true;
      return this.makeInvalid('coasting');
    }

    if (speedMps <= this.opts.minSpeedMps) {
      this.clearShiftBaseline();
      if (this.currentCombo !== null) this.requireResumeConfirm = true;
      return this.makeInvalid('low_speed');
    }
    if (cadenceRpm < this.opts.minCadenceRpm || cadenceRpm > this.opts.maxCadenceRpm) {
      this.clearShiftBaseline();
      if (this.currentCombo !== null) this.requireResumeConfirm = true;
      return this.makeInvalid('cadence_range');
    }
    if (powerW === null || !Number.isFinite(powerW) || powerW <= this.opts.minPowerW) {
      this.clearShiftBaseline();
      if (this.currentCombo !== null) this.requireResumeConfirm = true;
      return this.makeInvalid('low_power');
    }

    // Track rolling cadence window for stability CV
    this.cadenceWindow.push(cadenceRpm);
    if (this.cadenceWindow.length > CADENCE_WINDOW_LEN) {
      this.cadenceWindow.shift();
    }

    const developmentM = (speedMps * 60) / cadenceRpm;
    const rawRatio = developmentM / wheelM;
    const calibratedRatio = rawRatio / this.scaleFactor;
    const logCalRatio = Math.log(calibratedRatio);
    this.lastSample = {
      speedMps,
      cadenceRpm,
      powerW,
      developmentM,
      rawRatio,
      calibratedRatio,
    };

    // Check for shift candidate via cadence step with near-continuous speed
    let shiftEvent: ShiftEventType | null = null;
    if (
      this.baselineCadenceRpm !== null &&
      this.baselineSpeedMps !== null &&
      this.baselineCadenceRpm > 0 &&
      this.baselineSpeedMps > 0
    ) {
      const cadStepFrac = Math.abs(cadenceRpm - this.baselineCadenceRpm) / this.baselineCadenceRpm;
      const spdStepFrac = Math.abs(speedMps - this.baselineSpeedMps) / this.baselineSpeedMps;
      if (
        cadStepFrac >= this.opts.shiftCadenceStepFrac &&
        spdStepFrac <= this.opts.shiftMaxSpeedStepFrac
      ) {
        const candidateCombo = this.findNearestCombo(logCalRatio);
        const sameGear =
          this.combos.length > 0 &&
          this.currentCombo !== null &&
          candidateCombo !== null &&
          candidateCombo.label === this.currentCombo.label;
        if (sameGear) {
          this.pendingShift = null;
        } else {
          const shiftType: ShiftEventType = this.classifyShift(candidateCombo, cadStepFrac);
          if (this.pendingShift && this.pendingShift.type === shiftType) {
            this.pendingShift.count += 1;
            this.pendingShift.targetCombo = candidateCombo;
          } else {
            this.pendingShift = { type: shiftType, count: 1, targetCombo: candidateCombo };
          }
          if (this.pendingShift.count >= this.opts.shiftConfirmSamples) {
            shiftEvent = this.pendingShift.type;
            if (shiftEvent === 'front') {
              this.frontShiftCount += 1;
            } else {
              this.rearShiftCount += 1;
            }
            if (this.pendingShift.targetCombo) {
              this.currentCombo = this.pendingShift.targetCombo;
              this.activeFrontRing = this.pendingShift.targetCombo.front;
            }
            this.baselineCadenceRpm = cadenceRpm;
            this.baselineSpeedMps = speedMps;
            this.pendingShift = null;
            this.cadenceWindow = [cadenceRpm];
          }
        }
      } else {
        this.pendingShift = null;
      }
    }

    const cv = computeCv(this.cadenceWindow);
    if (this.requireResumeConfirm && this.cadenceWindow.length < 2) {
      return {
        valid: false,
        gateReason: 'unstable_cadence',
        developmentM,
        gearRatio: calibratedRatio,
        gearFront: this.currentCombo?.front ?? null,
        gearRear: this.currentCombo?.rear ?? null,
        gearLabel: this.currentCombo?.label ?? null,
        crossChained: this.currentCombo?.crossChained ?? false,
        shiftEvent: null,
        scaleFactor: this.scaleFactor,
        measuredWheelCircumferenceMm: Math.round(wheelMm * this.scaleFactor),
        stats: this.getStats(),
      };
    }

    if (this.pendingShift !== null && shiftEvent === null) {
      return {
        valid: false,
        gateReason: 'unstable_cadence',
        developmentM,
        gearRatio: calibratedRatio,
        gearFront: this.currentCombo?.front ?? null,
        gearRear: this.currentCombo?.rear ?? null,
        gearLabel: this.currentCombo?.label ?? null,
        crossChained: this.currentCombo?.crossChained ?? false,
        shiftEvent: null,
        scaleFactor: this.scaleFactor,
        measuredWheelCircumferenceMm: Math.round(wheelMm * this.scaleFactor),
        stats: this.getStats(),
      };
    }

    if (cv >= this.opts.maxCadenceCv && shiftEvent === null) {
      return {
        valid: false,
        gateReason: 'unstable_cadence',
        developmentM,
        gearRatio: calibratedRatio,
        gearFront: this.currentCombo?.front ?? null,
        gearRear: this.currentCombo?.rear ?? null,
        gearLabel: this.currentCombo?.label ?? null,
        crossChained: this.currentCombo?.crossChained ?? false,
        shiftEvent: null,
        scaleFactor: this.scaleFactor,
        measuredWheelCircumferenceMm: Math.round(wheelMm * this.scaleFactor),
        stats: this.getStats(),
      };
    }

    // Valid steady gated sample!
    this.requireResumeConfirm = false;
    const matched = this.matchComboWithHysteresis(logCalRatio);
    if (matched) {
      this.currentCombo = matched;
      this.activeFrontRing = matched.front;

      // Update rolling-median self-calibration factor from steady matched samples
      const observedScale = rawRatio / matched.ratio;
      if (observedScale >= SCALE_MIN && observedScale <= SCALE_MAX) {
        this.calRatios.push(observedScale);
        if (this.calRatios.length > this.opts.calibrationWindowSize) {
          this.calRatios.shift();
        }
        if (this.calRatios.length >= this.opts.calibrationMinSamples) {
          const med = computeMedian(this.calRatios);
          this.scaleFactor = Math.max(SCALE_MIN, Math.min(SCALE_MAX, med));
        }
      }
    }

    // Update baseline for future shift step detection
    this.baselineCadenceRpm = cadenceRpm;
    this.baselineSpeedMps = speedMps;

    // Accumulate time-in-gear stats
    if (dtSec > 0) {
      this.totalGatedSeconds += dtSec;
      if (matched) {
        this.timeInGearSec[matched.label] = (this.timeInGearSec[matched.label] ?? 0) + dtSec;
        if (matched.crossChained) {
          this.crossChainSeconds += dtSec;
        }
      }
    }

    return {
      valid: true,
      gateReason: 'ok',
      developmentM,
      gearRatio: rawRatio / this.scaleFactor,
      gearFront: matched?.front ?? null,
      gearRear: matched?.rear ?? null,
      gearLabel: matched?.label ?? null,
      crossChained: matched?.crossChained ?? false,
      shiftEvent,
      scaleFactor: this.scaleFactor,
      measuredWheelCircumferenceMm: Math.round(wheelMm * this.scaleFactor),
      stats: this.getStats(),
    };
  }

  private clearShiftBaseline(): void {
    this.cadenceWindow = [];
    this.pendingShift = null;
    this.baselineCadenceRpm = null;
    this.baselineSpeedMps = null;
  }

  private classifyShift(candidate: GearCombo | null, cadStepFrac: number): ShiftEventType {
    if (this.currentCombo && candidate) {
      if (candidate.front !== this.currentCombo.front) {
        return 'front';
      }
      return 'rear';
    }
    return cadStepFrac >= 0.2 ? 'front' : 'rear';
  }

  private findNearestCombo(logCalRatio: number): GearCombo | null {
    if (this.combos.length === 0) return null;

    let best: GearCombo | null = null;
    let bestCost = Infinity;

    for (const combo of this.combos) {
      let cost = Math.abs(logCalRatio - combo.logRatio);
      if (this.activeFrontRing === null && combo.crossChained) {
        // Tie-breaker: avoid initial lock onto a cross-chained combo when a valid overlap exists
        cost += this.opts.frontSwitchLogPenalty;
      } else if (this.activeFrontRing !== null && combo.front !== this.activeFrontRing) {
        const jumpFromCurrent = this.currentCombo
          ? Math.abs(logCalRatio - this.currentCombo.logRatio)
          : Infinity;
        if (jumpFromCurrent < this.effectiveFrontJumpLogThreshold) {
          cost += this.opts.frontSwitchLogPenalty;
        } else if (combo.crossChained) {
          // Even on a large ratio jump, avoid landing on an opposite-ring cross-chained overlap
          cost += CROSS_CHAIN_TIEBREAK_PENALTY;
        }
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = combo;
      }
    }
    return best;
  }

  private matchComboWithHysteresis(logCalRatio: number): GearCombo | null {
    const candidate = this.findNearestCombo(logCalRatio);
    if (!candidate) return null;
    if (!this.currentCombo) return candidate;
    if (candidate.label === this.currentCombo.label) return this.currentCombo;

    const currDist = Math.abs(logCalRatio - this.currentCombo.logRatio);
    const candDist = Math.abs(logCalRatio - candidate.logRatio);
    if (currDist - candDist < this.opts.hysteresisLogMargin) {
      return this.currentCombo;
    }
    return candidate;
  }

  private makeInvalid(gateReason: GearGateReason): GearEstimate {
    const wheelMm = this.getWheelCircumferenceMm();
    return {
      valid: false,
      gateReason,
      developmentM: null,
      gearRatio: null,
      gearFront: null,
      gearRear: null,
      gearLabel: null,
      crossChained: false,
      shiftEvent: null,
      scaleFactor: this.scaleFactor,
      measuredWheelCircumferenceMm: Math.round(wheelMm * this.scaleFactor),
      stats: this.getStats(),
    };
  }
}

export function createGearEstimator(
  config: GearConfig | null,
  options?: GearEstimatorOptions,
): GearEstimator {
  return new GearEstimator(config, options);
}
