import { FecPowerAdjustSettings, SERVO_LIMITS } from '../ant/irtProtocol';
import {
  CalibrationPhase,
  CalibrationProtocol,
  CalibrationProtocolId,
  CalibrationStep,
  MPS_TO_MPH,
} from './protocols';
import { slugifyProtocolId } from './workoutSchema';

/** ANT+ Page 0xF3 sentinel that disables the roller's internal Bike Power RX channel. */
export const ROLLER_PM_DISABLED_ID = 0xffff;

/** Minimum rounded watt change before issuing an intermediate ERG ramp command. */
export const ERG_RAMP_MIN_DELTA_W = 2;
/** Minimum interval (seconds) between intermediate ERG ramp commands. */
export const ERG_RAMP_MIN_INTERVAL_SEC = 3;
/** Seconds before step end to announce the upcoming step instruction. */
export const UPCOMING_CUE_LEAD_SEC = 5;
/** Minimum timed step duration (seconds) eligible for the 5 s upcoming heads-up cue. */
export const UPCOMING_CUE_MIN_STEP_SEC = 15;

export type TrainerCommandMode = 'servo' | 'erg' | 'grade' | 'basic';

export interface LastTrainerCommand {
  mode: TrainerCommandMode;
  value: number;
}

export interface PowerAdjustWriteParams extends FecPowerAdjustSettings {
  persist: boolean;
}

/**
 * Builds a RAM-only (`persist: false`) Page 0xF3 payload to temporarily disable
 * (or restore) the roller's internal ANT+ power-meter pass-through while
 * preserving the roller's other ERG/power-adjust parameters.
 */
export function buildRollerPmOverride(
  current: FecPowerAdjustSettings | null,
  powerMeterId: number,
): PowerAdjustWriteParams {
  return {
    powerMeterId: powerMeterId & 0xffff,
    adjustSeconds: current?.adjustSeconds ?? 3,
    averageSeconds: current?.averageSeconds ?? 3,
    servoSmoothingSteps: current?.servoSmoothingSteps ?? 4,
    minAdjustSpeedMps: current?.minAdjustSpeedMps ?? 40,
    persist: false,
  };
}

export type SessionStatus = 'idle' | 'running' | 'paused' | 'completed' | 'aborted';

export interface TelemetrySnapshot {
  actualServo: number | null;
  flywheelTicks: number | null;
  rollerSpeedMps: number | null;
  rollerWatts: number | null;
  pmWatts: number | null;
  pmCadence: number | null;
  pcbTempC: number | null;
}

export interface CalibrationSampleRow {
  timestampMs: number;
  elapsedSec: number;
  protocolId: CalibrationProtocolId;
  stepIndex: number;
  stepId: string;
  phase: CalibrationPhase;
  targetServo: number | null;
  actualServo: number | null;
  flywheelTicks: number | null;
  rollerSpeedMps: number | null;
  rollerSpeedMph: number | null;
  rollerWatts: number | null;
  pmWatts: number | null;
  pmCadence: number | null;
  pcbTempC: number | null;
  targetPowerW?: number | null;
}

export interface CalibrationSessionState {
  status: SessionStatus;
  protocol: CalibrationProtocol;
  stepIndex: number;
  startedAtMs: number | null;
  lastTickMs: number | null;
  /** Total active (non-paused) elapsed seconds for the session */
  elapsedSec: number;
  /** Active (non-paused) elapsed seconds within the current step */
  stepElapsedSec: number;
  completedSteps: number;
  skippedSteps: number;
  lastCommand: LastTrainerCommand | null;
  lastCommandedServo: number | null;
  lastCommandedPowerW: number | null;
  lastErgRampCommandStepSec: number | null;
  nextCueIndex: number;
  upcomingCountdownFired: boolean;
  samples: CalibrationSampleRow[];
}

export interface CalibrationMarker {
  label: string;
  details?: Record<string, unknown>;
}

export interface SessionTransitionResult {
  state: CalibrationSessionState;
  servoCommand: number | null;
  ergCommand: number | null;
  gradeCommand: number | null;
  basicCommand: number | null;
  marker: CalibrationMarker | null;
  cueText: string | null;
  upcomingCueText: string | null;
}

export const CALIBRATION_CSV_COLUMNS = [
  'timestamp_ms',
  'elapsed_s',
  'protocol_id',
  'step_index',
  'step_id',
  'phase',
  'target_servo',
  'actual_servo',
  'flywheel_ticks',
  'roller_speed_mps',
  'roller_speed_mph',
  'roller_watts',
  'pm_watts',
  'pm_cadence',
  'pcb_temp_c',
  'target_power_w',
] as const;

export const CALIBRATION_CSV_HEADER = CALIBRATION_CSV_COLUMNS.join(',');

export function getCurrentStep(state: CalibrationSessionState): CalibrationStep | null {
  if (state.stepIndex < 0 || state.stepIndex >= state.protocol.steps.length) {
    return null;
  }
  return state.protocol.steps[state.stepIndex];
}

export function getNextStep(state: CalibrationSessionState): CalibrationStep | null {
  if (state.status === 'completed' || state.stepIndex < 0) {
    return null;
  }
  return state.protocol.steps[state.stepIndex + 1] ?? null;
}

export function getStepRemainingSec(state: CalibrationSessionState): number | null {
  const step = getCurrentStep(state);
  if (!step || step.durationSec === undefined) return null;
  return Math.max(0, step.durationSec - state.stepElapsedSec);
}

export function getEffectiveTargetPowerW(
  step: CalibrationStep,
  stepElapsedSec: number,
): number | null {
  if (step.targetPowerW === undefined) return null;
  if (
    step.targetPowerEndW === undefined ||
    step.targetPowerEndW === step.targetPowerW ||
    step.durationSec === undefined ||
    step.durationSec <= 0
  ) {
    return Math.round(step.targetPowerW);
  }
  const progress = Math.min(1, Math.max(0, stepElapsedSec / step.durationSec));
  return Math.round(step.targetPowerW + (step.targetPowerEndW - step.targetPowerW) * progress);
}

export function createIdleSession(protocol: CalibrationProtocol): CalibrationSessionState {
  return {
    status: 'idle',
    protocol,
    stepIndex: 0,
    startedAtMs: null,
    lastTickMs: null,
    elapsedSec: 0,
    stepElapsedSec: 0,
    completedSteps: 0,
    skippedSteps: 0,
    lastCommand: null,
    lastCommandedServo: null,
    lastCommandedPowerW: null,
    lastErgRampCommandStepSec: null,
    nextCueIndex: 0,
    upcomingCountdownFired: false,
    samples: [],
  };
}

function noopTransition(state: CalibrationSessionState): SessionTransitionResult {
  return {
    state,
    servoCommand: null,
    ergCommand: null,
    gradeCommand: null,
    basicCommand: null,
    marker: null,
    cueText: null,
    upcomingCueText: null,
  };
}

function resolveStepCommand(step: CalibrationStep): LastTrainerCommand {
  if (step.targetPowerW !== undefined) {
    return { mode: 'erg', value: Math.round(step.targetPowerW) };
  }
  if (step.targetGradePct !== undefined) {
    return { mode: 'grade', value: step.targetGradePct };
  }
  if (step.targetBasicPct !== undefined) {
    return { mode: 'basic', value: step.targetBasicPct };
  }
  return { mode: 'servo', value: step.targetServo ?? SERVO_LIMITS.PARKED_OFF };
}

function commandOutputs(cmd: LastTrainerCommand | null): {
  servoCommand: number | null;
  ergCommand: number | null;
  gradeCommand: number | null;
  basicCommand: number | null;
} {
  return {
    servoCommand: cmd?.mode === 'servo' ? cmd.value : null,
    ergCommand: cmd?.mode === 'erg' ? cmd.value : null,
    gradeCommand: cmd?.mode === 'grade' ? cmd.value : null,
    basicCommand: cmd?.mode === 'basic' ? cmd.value : null,
  };
}

function legacyCommandFields(cmd: LastTrainerCommand | null): {
  lastCommandedServo: number | null;
  lastCommandedPowerW: number | null;
} {
  return {
    lastCommandedServo: cmd?.mode === 'servo' ? cmd.value : null,
    lastCommandedPowerW: cmd?.mode === 'erg' ? cmd.value : null,
  };
}

function stepMarkerDetails(
  protocolId: CalibrationProtocolId,
  stepIndex: number,
  step: CalibrationStep,
): Record<string, unknown> {
  return {
    protocolId,
    stepIndex,
    stepId: step.id,
    phase: step.phase,
    targetServo: step.targetServo ?? null,
    targetPowerW: step.targetPowerW ?? null,
    targetGradePct: step.targetGradePct ?? null,
    targetBasicPct: step.targetBasicPct ?? null,
  };
}

export function startSession(
  protocol: CalibrationProtocol,
  nowMs: number,
): SessionTransitionResult {
  if (protocol.steps.length === 0) {
    const parkedCmd: LastTrainerCommand = { mode: 'servo', value: SERVO_LIMITS.PARKED_OFF };
    return {
      state: {
        ...createIdleSession(protocol),
        status: 'completed',
        startedAtMs: nowMs,
        lastTickMs: nowMs,
        lastCommand: parkedCmd,
        ...legacyCommandFields(parkedCmd),
      },
      ...commandOutputs(parkedCmd),
      marker: {
        label: 'calibration_complete',
        details: { protocolId: protocol.id, samples: 0 },
      },
      cueText: null,
      upcomingCueText: null,
    };
  }

  const firstStep = protocol.steps[0];
  const cmd = resolveStepCommand(firstStep);
  return {
    state: {
      status: 'running',
      protocol,
      stepIndex: 0,
      startedAtMs: nowMs,
      lastTickMs: nowMs,
      elapsedSec: 0,
      stepElapsedSec: 0,
      completedSteps: 0,
      skippedSteps: 0,
      lastCommand: cmd,
      ...legacyCommandFields(cmd),
      lastErgRampCommandStepSec: cmd.mode === 'erg' ? 0 : null,
      nextCueIndex: 0,
      upcomingCountdownFired: false,
      samples: [],
    },
    ...commandOutputs(cmd),
    marker: {
      label: 'calibration_start',
      details: stepMarkerDetails(protocol.id, 0, firstStep),
    },
    cueText: null,
    upcomingCueText: null,
  };
}

function shouldAutoAdvance(
  step: CalibrationStep,
  stepElapsedSec: number,
  speedMph: number | null,
): boolean {
  if (step.phase === 'spinup') {
    if (
      step.targetMinSpeedMph !== undefined &&
      speedMph !== null &&
      speedMph >= step.targetMinSpeedMph
    ) {
      return true;
    }
    return step.durationSec !== undefined && stepElapsedSec >= step.durationSec;
  }
  if (step.phase === 'coastdown') {
    if (step.durationSec !== undefined && stepElapsedSec >= step.durationSec) {
      return true;
    }
    if (
      step.targetMaxSpeedMph !== undefined &&
      speedMph !== null &&
      speedMph <= step.targetMaxSpeedMph
    ) {
      return true;
    }
    return false;
  }
  // hold | sprint | erg | rest | cooldown
  return step.durationSec !== undefined && stepElapsedSec >= step.durationSec;
}

function advanceToNextStep(
  state: CalibrationSessionState,
  nowMs: number,
  skipped: boolean,
): SessionTransitionResult {
  const nextIndex = state.stepIndex + 1;
  const completedSteps = skipped ? state.completedSteps : state.completedSteps + 1;
  const skippedSteps = skipped ? state.skippedSteps + 1 : state.skippedSteps;

  if (nextIndex >= state.protocol.steps.length) {
    const parkedCmd: LastTrainerCommand = { mode: 'servo', value: SERVO_LIMITS.PARKED_OFF };
    return {
      state: {
        ...state,
        status: 'completed',
        lastTickMs: nowMs,
        stepElapsedSec: 0,
        completedSteps,
        skippedSteps,
        lastCommand: parkedCmd,
        ...legacyCommandFields(parkedCmd),
        lastErgRampCommandStepSec: null,
        nextCueIndex: 0,
        upcomingCountdownFired: false,
      },
      ...commandOutputs(parkedCmd),
      marker: {
        label: 'calibration_complete',
        details: {
          protocolId: state.protocol.id,
          completedSteps,
          skippedSteps,
          samples: state.samples.length,
        },
      },
      cueText: null,
      upcomingCueText: null,
    };
  }

  const nextStepDef = state.protocol.steps[nextIndex];
  const nextCmd = resolveStepCommand(nextStepDef);
  const prevCmd = state.lastCommand;
  const shouldEmit = !prevCmd || prevCmd.mode !== nextCmd.mode || prevCmd.value !== nextCmd.value;

  return {
    state: {
      ...state,
      stepIndex: nextIndex,
      lastTickMs: nowMs,
      stepElapsedSec: 0,
      completedSteps,
      skippedSteps,
      lastCommand: nextCmd,
      ...legacyCommandFields(nextCmd),
      lastErgRampCommandStepSec: nextCmd.mode === 'erg' ? 0 : null,
      nextCueIndex: 0,
      upcomingCountdownFired: false,
    },
    ...commandOutputs(shouldEmit ? nextCmd : null),
    marker: {
      label: skipped ? 'calibration_step_skipped' : 'calibration_step',
      details: stepMarkerDetails(state.protocol.id, nextIndex, nextStepDef),
    },
    cueText: null,
    upcomingCueText: null,
  };
}

export function tickSession(
  state: CalibrationSessionState,
  nowMs: number,
  telemetry: TelemetrySnapshot,
  options?: { recordSample?: boolean },
): SessionTransitionResult {
  if (state.status !== 'running') {
    return noopTransition(state);
  }

  const step = getCurrentStep(state);
  if (!step) {
    const parkedCmd: LastTrainerCommand = { mode: 'servo', value: SERVO_LIMITS.PARKED_OFF };
    return {
      state: {
        ...state,
        status: 'completed',
        lastTickMs: nowMs,
        lastCommand: parkedCmd,
        ...legacyCommandFields(parkedCmd),
        lastErgRampCommandStepSec: null,
        nextCueIndex: 0,
        upcomingCountdownFired: false,
      },
      ...commandOutputs(parkedCmd),
      marker: null,
      cueText: null,
      upcomingCueText: null,
    };
  }

  const dtSec = state.lastTickMs !== null ? Math.max(0, (nowMs - state.lastTickMs) / 1000) : 0;
  const elapsedSec = state.elapsedSec + dtSec;
  const stepElapsedSec = state.stepElapsedSec + dtSec;
  const speedMph =
    telemetry.rollerSpeedMps !== null ? telemetry.rollerSpeedMps * MPS_TO_MPH : null;
  const effectiveTargetPowerW = getEffectiveTargetPowerW(step, stepElapsedSec);

  const recordSample = options?.recordSample ?? true;
  let samples = state.samples;
  if (recordSample) {
    const row: CalibrationSampleRow = {
      timestampMs: nowMs,
      elapsedSec,
      protocolId: state.protocol.id,
      stepIndex: state.stepIndex,
      stepId: step.id,
      phase: step.phase,
      targetServo: step.targetServo ?? null,
      actualServo: telemetry.actualServo,
      flywheelTicks: telemetry.flywheelTicks,
      rollerSpeedMps: telemetry.rollerSpeedMps,
      rollerSpeedMph: speedMph,
      rollerWatts: telemetry.rollerWatts,
      pmWatts: telemetry.pmWatts,
      pmCadence: telemetry.pmCadence,
      pcbTempC: telemetry.pcbTempC,
      targetPowerW: effectiveTargetPowerW,
    };
    samples = [...state.samples, row];
  }

  const updatedState: CalibrationSessionState = {
    ...state,
    lastTickMs: nowMs,
    elapsedSec,
    stepElapsedSec,
    samples,
  };

  if (shouldAutoAdvance(step, stepElapsedSec, speedMph)) {
    return advanceToNextStep(updatedState, nowMs, false);
  }

  // Linear ERG ramp interpolation & ANT+ command throttling
  let ergCommand: number | null = null;
  let lastCommand = updatedState.lastCommand;
  let lastCommandedServo = updatedState.lastCommandedServo;
  let lastCommandedPowerW = updatedState.lastCommandedPowerW;
  let lastErgRampCommandStepSec = updatedState.lastErgRampCommandStepSec;

  if (
    step.targetPowerW !== undefined &&
    step.targetPowerEndW !== undefined &&
    step.targetPowerEndW !== step.targetPowerW &&
    step.durationSec !== undefined &&
    step.durationSec > 0 &&
    effectiveTargetPowerW !== null
  ) {
    const effW = effectiveTargetPowerW;
    const lastW = lastCommand?.mode === 'erg' ? lastCommand.value : null;
    const sinceSec =
      lastErgRampCommandStepSec !== null ? stepElapsedSec - lastErgRampCommandStepSec : Infinity;
    const shouldEmitRamp =
      lastW === null ||
      (Math.abs(effW - lastW) >= ERG_RAMP_MIN_DELTA_W &&
        sinceSec >= ERG_RAMP_MIN_INTERVAL_SEC) ||
      (stepElapsedSec >= step.durationSec - 0.5 && effW !== lastW);

    if (shouldEmitRamp) {
      ergCommand = effW;
      lastCommand = { mode: 'erg', value: effW };
      lastCommandedServo = null;
      lastCommandedPowerW = effW;
      lastErgRampCommandStepSec = stepElapsedSec;
    }
  }

  // Timed step cues (join all cues crossed on this tick so none are dropped)
  let nextCueIndex = updatedState.nextCueIndex;
  let cueText: string | null = null;
  if (step.cues && step.cues.length > 0) {
    const crossedCues: string[] = [];
    while (nextCueIndex < step.cues.length && step.cues[nextCueIndex].offsetSec <= stepElapsedSec) {
      crossedCues.push(step.cues[nextCueIndex].text);
      nextCueIndex++;
    }
    if (crossedCues.length > 0) {
      cueText = crossedCues.join(' · ');
    }
  }

  // Upcoming step heads-up voice cue (within 5 s of step end on >=15 s steps)
  let upcomingCountdownFired = updatedState.upcomingCountdownFired;
  let upcomingCueText: string | null = null;
  if (
    !upcomingCountdownFired &&
    step.durationSec !== undefined &&
    step.durationSec >= UPCOMING_CUE_MIN_STEP_SEC
  ) {
    const remaining = step.durationSec - stepElapsedSec;
    if (remaining > 0 && remaining <= UPCOMING_CUE_LEAD_SEC) {
      const upcoming = getNextStep(updatedState);
      if (upcoming) {
        upcomingCountdownFired = true;
        const secLeft = Math.max(1, Math.round(remaining));
        upcomingCueText = `Next in ${secLeft} seconds: ${upcoming.instruction}`;
      }
    }
  }

  return {
    state: {
      ...updatedState,
      lastCommand,
      lastCommandedServo,
      lastCommandedPowerW,
      lastErgRampCommandStepSec,
      nextCueIndex,
      upcomingCountdownFired,
    },
    servoCommand: null,
    ergCommand,
    gradeCommand: null,
    basicCommand: null,
    marker: null,
    cueText,
    upcomingCueText,
  };
}

export function pauseSession(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'running') {
    return noopTransition(state);
  }
  const dtSec = state.lastTickMs !== null ? Math.max(0, (nowMs - state.lastTickMs) / 1000) : 0;
  return {
    state: {
      ...state,
      status: 'paused',
      lastTickMs: nowMs,
      elapsedSec: state.elapsedSec + dtSec,
      stepElapsedSec: state.stepElapsedSec + dtSec,
    },
    servoCommand: null,
    ergCommand: null,
    gradeCommand: null,
    basicCommand: null,
    marker: {
      label: 'calibration_pause',
      details: { protocolId: state.protocol.id, stepIndex: state.stepIndex },
    },
    cueText: null,
    upcomingCueText: null,
  };
}

export function resumeSession(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'paused') {
    return noopTransition(state);
  }
  return {
    state: {
      ...state,
      status: 'running',
      lastTickMs: nowMs,
    },
    servoCommand: null,
    ergCommand: null,
    gradeCommand: null,
    basicCommand: null,
    marker: {
      label: 'calibration_resume',
      details: { protocolId: state.protocol.id, stepIndex: state.stepIndex },
    },
    cueText: null,
    upcomingCueText: null,
  };
}

export function nextStep(
  state: CalibrationSessionState,
  nowMs: number,
  skipped = false,
): SessionTransitionResult {
  if (state.status !== 'running' && state.status !== 'paused') {
    return noopTransition(state);
  }
  return advanceToNextStep(state, nowMs, skipped);
}

export function repeatStep(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'running' && state.status !== 'paused') {
    return noopTransition(state);
  }
  const step = getCurrentStep(state);
  if (!step) {
    return noopTransition(state);
  }
  const cmd = resolveStepCommand(step);
  return {
    state: {
      ...state,
      lastTickMs: nowMs,
      stepElapsedSec: 0,
      lastCommand: cmd,
      ...legacyCommandFields(cmd),
      lastErgRampCommandStepSec: cmd.mode === 'erg' ? 0 : null,
      nextCueIndex: 0,
      upcomingCountdownFired: false,
    },
    ...commandOutputs(cmd),
    marker: {
      label: 'calibration_step_repeat',
      details: stepMarkerDetails(state.protocol.id, state.stepIndex, step),
    },
    cueText: null,
    upcomingCueText: null,
  };
}

export function abortSession(
  state: CalibrationSessionState,
  nowMs: number,
): SessionTransitionResult {
  if (state.status !== 'running' && state.status !== 'paused') {
    return noopTransition(state);
  }
  const parkedCmd: LastTrainerCommand = { mode: 'servo', value: SERVO_LIMITS.PARKED_OFF };
  return {
    state: {
      ...state,
      status: 'aborted',
      lastTickMs: nowMs,
      lastCommand: parkedCmd,
      ...legacyCommandFields(parkedCmd),
      lastErgRampCommandStepSec: null,
      nextCueIndex: 0,
      upcomingCountdownFired: false,
    },
    ...commandOutputs(parkedCmd),
    marker: {
      label: 'calibration_abort',
      details: {
        protocolId: state.protocol.id,
        stepIndex: state.stepIndex,
        samples: state.samples.length,
      },
    },
    cueText: null,
    upcomingCueText: null,
  };
}

export function escapeCsvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function fmtFloat(val: number | null | undefined, digits: number): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return val.toFixed(digits);
}

function fmtInt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return String(Math.round(val));
}

export function formatCalibrationCsvRow(row: CalibrationSampleRow): string {
  const fields = [
    fmtInt(row.timestampMs),
    fmtFloat(row.elapsedSec, 3),
    row.protocolId,
    fmtInt(row.stepIndex),
    row.stepId,
    row.phase,
    fmtInt(row.targetServo),
    fmtInt(row.actualServo),
    fmtInt(row.flywheelTicks),
    fmtFloat(row.rollerSpeedMps, 4),
    fmtFloat(row.rollerSpeedMph, 3),
    fmtInt(row.rollerWatts),
    fmtInt(row.pmWatts),
    fmtInt(row.pmCadence),
    fmtInt(row.pcbTempC),
    fmtInt(row.targetPowerW),
  ];
  return fields.map(escapeCsvField).join(',');
}

export function buildCalibrationCsv(samples: CalibrationSampleRow[]): string {
  const lines = [CALIBRATION_CSV_HEADER, ...samples.map(formatCalibrationCsvRow)];
  return lines.join('\n') + '\n';
}

export function formatCalibrationCsvFilename(
  protocolId: CalibrationProtocolId,
  date = new Date(),
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp =
    [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    '_' +
    [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join('-');
  const safeId =
    slugifyProtocolId(protocolId, 'workout')
      .slice(0, 48)
      .replace(/^[_-]+|[_-]+$/g, '') || 'workout';
  return `irt-cal-${safeId}-${stamp}.csv`;
}

export function triggerCsvDownload(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export type ShareCsvResult = 'shared' | 'cancelled' | 'unsupported';

export function canShareCsvFiles(): boolean {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.share !== 'function' ||
    typeof File === 'undefined'
  ) {
    return false;
  }
  if (typeof navigator.canShare === 'function') {
    try {
      const probe = new File([''], 'probe.csv', { type: 'text/csv' });
      return navigator.canShare({ files: [probe] });
    } catch {
      return false;
    }
  }
  return true;
}

export async function shareCsvFile(
  filename: string,
  csvContent: string,
  title = 'IRT Calibration Data',
): Promise<ShareCsvResult> {
  if (!canShareCsvFiles()) {
    return 'unsupported';
  }
  const file = new File([csvContent], filename, { type: 'text/csv;charset=utf-8' });
  try {
    await navigator.share({
      title,
      text: filename,
      files: [file],
    });
    return 'shared';
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return 'cancelled';
    }
    throw err;
  }
}
