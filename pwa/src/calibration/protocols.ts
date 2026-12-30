export const MPS_TO_MPH = 2.23693629;
export const UNTIMED_STEP_ESTIMATE_SEC = 18;
export const DEFAULT_THERMAL_SERVO = 1150;
export const DEFAULT_THERMAL_SPEED_MPH = 15;
export const DEFAULT_THERMAL_DURATION_MIN = 15;
export const DEFAULT_TIRE_WARMUP_MIN = 10;

export type CalibrationProtocolId = string;

export type ShippedProtocolId =
  | 'full_suite'
  | 'verification_ride'
  | 'erg_pm_paired_check'
  | 'erg_characterization'
  | 'thermal_soak'
  | 'coastdown'
  | 'speed_sweep'
  | 'small_mag_sweep'
  | 'small_mag_inner_peak'
  | 'sprints';

export type WorkoutSourceFormat = 'shipped' | 'json' | 'zwo' | 'mrc' | 'erg';

export type CalibrationPhase =
  | 'spinup'
  | 'coastdown'
  | 'hold'
  | 'sprint'
  | 'erg'
  | 'rest'
  | 'cooldown';

export const PHASE_LABELS: Record<CalibrationPhase, string> = {
  spinup: 'SPIN-UP',
  coastdown: 'COASTDOWN',
  hold: 'HOLD',
  sprint: 'SPRINT',
  erg: 'ERG',
  rest: 'REST',
  cooldown: 'COOLDOWN',
};

export interface StepCue {
  offsetSec: number;
  text: string;
}

export interface CalibrationStep {
  id: string;
  phase: CalibrationPhase;
  title: string;
  instruction: string;
  /** Target servo position for resistance/manual steps (800..2000; 2000 = parked OFF) */
  targetServo?: number;
  /** Target power in watts for ERG mode steps (0..1500) */
  targetPowerW?: number;
  /** Optional end target power in watts for linear ERG ramps (0..1500) */
  targetPowerEndW?: number;
  /** Plus/minus tolerance band (W) around targetPowerW */
  powerToleranceW?: number;
  /** Target simulated grade (%) for FE-C Track Resistance (-10..15) */
  targetGradePct?: number;
  /** Target basic resistance (%) for FE-C Basic Resistance (0..100) */
  targetBasicPct?: number;
  /** Optional cadence guidance target (30..180 rpm) */
  targetCadenceRpm?: number;
  /** Auto-advance threshold for `spinup` steps (mph) */
  targetMinSpeedMph?: number;
  /** Auto-advance threshold for speed-triggered `coastdown` steps (mph) */
  targetMaxSpeedMph?: number;
  /** Target steady speed (mph) for `hold` / `cooldown` / `sprint` guidance */
  targetSpeedMph?: number;
  /** Plus/minus tolerance band (mph) around `targetSpeedMph` */
  speedToleranceMph?: number;
  /** Duration in seconds for timed steps (`hold`, `sprint`, `erg`, `rest`, `cooldown`, or timed `coastdown`) */
  durationSec?: number;
  /** Optional timed cues relative to step start */
  cues?: StepCue[];
}

export interface CalibrationProtocolDefaults {
  standaloneRollerPm?: boolean;
  autoRecordAntLog?: boolean;
}

export interface CalibrationProtocol {
  id: CalibrationProtocolId;
  name: string;
  shortName: string;
  estimatedMinutes: number;
  description: string;
  purpose: string;
  steps: CalibrationStep[];
  defaults?: CalibrationProtocolDefaults;
  sourceFormat?: WorkoutSourceFormat;
}

export function estimateProtocolMinutes(steps: readonly CalibrationStep[]): number {
  if (steps.length === 0) return 0;
  let totalSec = 0;
  for (const step of steps) {
    totalSec += step.durationSec ?? UNTIMED_STEP_ESTIMATE_SEC;
  }
  return Math.max(1, Math.ceil(totalSec / 60));
}

export function formatDurationMmSs(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatStepSummary(
  step: CalibrationStep,
  opts?: { livePowerW?: number | null },
): string {
  const parts: string[] = [];

  if (step.targetPowerW !== undefined) {
    const startW = Math.round(step.targetPowerW);
    if (step.targetPowerEndW !== undefined && Math.round(step.targetPowerEndW) !== startW) {
      const endW = Math.round(step.targetPowerEndW);
      if (opts?.livePowerW !== undefined && opts.livePowerW !== null && Number.isFinite(opts.livePowerW)) {
        parts.push(`ERG ${Math.round(opts.livePowerW)} W (${startW}→${endW} W)`);
      } else {
        parts.push(`ERG ${startW}→${endW} W`);
      }
    } else {
      parts.push(`ERG ${startW} W`);
    }
  } else if (step.targetGradePct !== undefined) {
    const sign = step.targetGradePct > 0 ? '+' : '';
    parts.push(`Grade ${sign}${step.targetGradePct.toFixed(1)}%`);
  } else if (step.targetBasicPct !== undefined) {
    const pct = Number.isInteger(step.targetBasicPct)
      ? String(step.targetBasicPct)
      : step.targetBasicPct.toFixed(1);
    parts.push(`Basic ${pct}%`);
  } else if (step.targetServo !== undefined) {
    parts.push(`Servo ${Math.round(step.targetServo)}`);
  }

  if (step.durationSec !== undefined) {
    parts.push(formatDurationMmSs(step.durationSec));
  } else if (step.targetMinSpeedMph !== undefined) {
    parts.push(`≥${step.targetMinSpeedMph} mph`);
  } else if (step.targetMaxSpeedMph !== undefined) {
    parts.push(`≤${step.targetMaxSpeedMph} mph`);
  } else {
    parts.push(PHASE_LABELS[step.phase]);
  }

  if (step.targetSpeedMph !== undefined) {
    parts.push(`${step.targetSpeedMph} mph`);
  }

  if (step.targetCadenceRpm !== undefined) {
    parts.push(`${Math.round(step.targetCadenceRpm)} rpm`);
  }

  return parts.join(' · ');
}
