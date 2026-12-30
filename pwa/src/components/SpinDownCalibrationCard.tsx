import { useEffect, useRef, useState } from 'react';
import {
  FecCalibrationProgress,
  FecCalibrationResponse,
  FecIrtSettings,
  FecMagCal,
  SpinDownUiStage,
  supportsSpinDownV2,
} from '../ant/irtProtocol';
import { mpsToDisplaySpeed, SpeedUnit } from '../ant/speedUnits';
import {
  getMagnetSpec,
  LEGACY_MAG_LARGE_TARGET_TIME_MAG_ON_MS,
  LEGACY_MAG_SMALL_TARGET_TIME_MAG_ON_MS,
  MAG_LARGE_TARGET_TIME_MAG_ON_MS,
  MAG_SMALL_TARGET_TIME_MAG_ON_MS,
  MagnetType,
} from '../model/magnetServoModel';
import {
  CALIBRATION_FLYWHEEL_TICKS_PER_M,
  CALIBRATION_WARMUP_TICKS,
  SpinDownMode,
} from '../hooks/useAntDevice';
import {
  MULTI_RUN_COUNT,
  MULTI_RUN_PEDAL_MIN_SPEED_MPS,
  MultiRunPhase,
  MultiRunSample,
  PedalStartTracker,
  computeMultiRunStats,
  createPedalStartTracker,
  kGapToGapOffset,
  speakCalibrationCue,
  updatePedalStartTracker,
} from '../calibration/multiRunSpinDown';
import {
  ArrowForwardIcon,
  BoltIcon,
  CheckIcon,
  InfoIcon,
  PlayIcon,
  ReplayIcon,
  SpeedIcon,
  StopIcon,
  ThermostatIcon,
  WarningIcon,
} from './m3/Icons';

export interface SpinDownCalibrationCardProps {
  connected: boolean;
  busy: boolean;
  firmwareVersion?: string;
  unsupportedReason?: string;
  canSpinDownMagOn?: boolean;
  canSkipWarmup?: boolean;
  canReadWriteSettings?: boolean;
  hasDetailedTelemetry?: boolean;
  targetSpeedRangeKmh?: { low: number; high: number } | null;
  speedUnit: SpeedUnit;
  onSpeedUnitChange: (unit: SpeedUnit) => void;
  liveSpeedMps?: number;
  warmupTicks: number;
  fecSettings: FecIrtSettings | null;
  previousRr: number | null;
  fecMagCal: FecMagCal | null;
  previousKGap: number | null;
  magnetType?: MagnetType;
  skipWarmup: boolean;
  stage: SpinDownUiStage;
  activeMode: SpinDownMode | null;
  progress: FecCalibrationProgress | null;
  response: FecCalibrationResponse | null;
  refreshingSettings: boolean;
  onStartMagOff: (opts?: { skipWarmup?: boolean }) => Promise<void>;
  onStartMagOnKGap: (opts?: { skipWarmup?: boolean }) => Promise<void>;
  onAbort: () => Promise<void>;
  onClearResult: () => void;
  onWriteRr?: (rr: number) => Promise<void>;
  onWriteGapOffset?: (gapOffset: number) => Promise<void>;
}

export const DEFAULT_TARGET_SPEED_MAG_OFF_MPS = 11.18; // 25.0 mph
export const DEFAULT_TARGET_SPEED_MAG_ON_MPS = 12.07; // 27.0 mph (FW >= 2.6.0)
export const LEGACY_TARGET_SPEED_MAG_ON_MPS = 11.18; // 25.0 mph (FW <= 2.5.1)
const DEFAULT_WARMUP_SPEED_MPS = 6.71; // ~15.0 mph / 24.1 kph
export const COAST_STOP_SPEED_V2_MPS = 4.0; // ~8.9 mph / 14.4 kph (FW >= 2.6.0)
export const COAST_STOP_SPEED_LEGACY_MPS = 2.0; // ~4.5 mph / 7.2 kph (FW <= 2.5.1)
export const DEFAULT_MAG_OFF_TARGET_MS = 4250;
export const LEGACY_MAG_OFF_TARGET_MS = 5720;
export const DEFAULT_MAG_ON_TARGET_MS = MAG_LARGE_TARGET_TIME_MAG_ON_MS;
const MIN_ETA_SPEED_MPS = 1.0; // Avoid inflated countdowns when barely rolling/stopped

export interface ResolveSpinDownParamsInput {
  mode: SpinDownMode;
  magnetType: MagnetType;
  connected: boolean;
  firmwareVersion?: string;
  progress: FecCalibrationProgress | null;
  targetSpeedRangeKmh?: { low: number; high: number } | null;
}

export interface ResolvedSpinDownParams {
  isSpinDownV2: boolean;
  targetSpeedMps: number;
  targetSpinDownMs: number;
  coastStopSpeedMps: number;
}

/**
 * Infer whether a live Page 0x02 target spin-down time corresponds to Phase 16 (4.0 m/s floor)
 * or legacy (2.0 m/s floor) firmware:
 *   - Mag-OFF: <= 4500 ms (4250 ms) => v2, else legacy (5720 ms)
 *   - Mag-ON:  <= 1725 ms (1140 / 1380 / 1630 / 1670 ms) => v2, else legacy (1830 / 2230 / 2360 ms)
 */
export function inferSpinDownV2FromTargetTimeMs(
  mode: SpinDownMode,
  targetSpinDownTimeMs: number,
): boolean {
  return mode === 'mag_on' ? targetSpinDownTimeMs <= 1725 : targetSpinDownTimeMs <= 4500;
}

/**
 * Detect when the connected roller's reported `v_pk0` (Page 0xF5) disagrees with the
 * expected cold peak-force speed for the active magnet type (tolerance ±0.05 m/s).
 */
export function hasStaleVPk0Mismatch(
  fecMagCal: FecMagCal | null,
  magnetType?: MagnetType,
): { mismatch: boolean; expectedVPk0: number; actualVPk0: number | null } {
  const effective: MagnetType = magnetType ?? fecMagCal?.magnetType ?? 'large';
  const expectedVPk0 = getMagnetSpec(effective).vPk0Mps;
  if (fecMagCal?.vPk0Mps === undefined) {
    return { mismatch: false, expectedVPk0, actualVPk0: null };
  }
  return {
    mismatch: Math.abs(fecMagCal.vPk0Mps - expectedVPk0) > 0.05,
    expectedVPk0,
    actualVPk0: fecMagCal.vPk0Mps,
  };
}

/**
 * Resolve displayed spin-down target speed, coast floor, reference time, and UX generation
 * with explicit precedence:
 *   1. Live `progress` packet fields (inferring v2 vs legacy from `targetSpinDownTimeMs` when present)
 *   2. Connected roller with known `firmwareVersion` (`supportsSpinDownV2(firmwareVersion)`)
 *   3. Disconnected or unknown `firmwareVersion` idle preview (defaults to Phase 16 v2 UX)
 */
export function resolveSpinDownParams(
  input: ResolveSpinDownParamsInput,
): ResolvedSpinDownParams {
  const { mode, magnetType, connected, firmwareVersion, progress, targetSpeedRangeKmh } = input;
  const isMagOn = mode === 'mag_on';
  const hasKnownFirmware =
    firmwareVersion !== undefined && firmwareVersion.trim().length > 0;

  let isSpinDownV2: boolean;
  if (progress?.targetSpinDownTimeMs !== undefined) {
    isSpinDownV2 = inferSpinDownV2FromTargetTimeMs(mode, progress.targetSpinDownTimeMs);
  } else if (connected && hasKnownFirmware) {
    isSpinDownV2 = supportsSpinDownV2(firmwareVersion);
  } else {
    isSpinDownV2 = true;
  }

  const coastStopSpeedMps = isSpinDownV2
    ? COAST_STOP_SPEED_V2_MPS
    : COAST_STOP_SPEED_LEGACY_MPS;

  const defaultTargetSpeedMps = isMagOn
    ? isSpinDownV2
      ? DEFAULT_TARGET_SPEED_MAG_ON_MPS
      : LEGACY_TARGET_SPEED_MAG_ON_MPS
    : DEFAULT_TARGET_SPEED_MAG_OFF_MPS;

  const targetSpeedMps =
    progress?.targetSpeedMps ??
    (targetSpeedRangeKmh
      ? (targetSpeedRangeKmh.low + targetSpeedRangeKmh.high) / 2 / 3.6
      : defaultTargetSpeedMps);

  const defaultMagOnTargetMs = isSpinDownV2
    ? magnetType === 'small'
      ? MAG_SMALL_TARGET_TIME_MAG_ON_MS
      : DEFAULT_MAG_ON_TARGET_MS
    : magnetType === 'small'
      ? LEGACY_MAG_SMALL_TARGET_TIME_MAG_ON_MS
      : LEGACY_MAG_LARGE_TARGET_TIME_MAG_ON_MS;

  const defaultMagOffTargetMs = isSpinDownV2
    ? DEFAULT_MAG_OFF_TARGET_MS
    : LEGACY_MAG_OFF_TARGET_MS;

  const targetSpinDownMs =
    progress?.targetSpinDownTimeMs ?? (isMagOn ? defaultMagOnTargetMs : defaultMagOffTargetMs);

  return {
    isSpinDownV2,
    targetSpeedMps,
    targetSpinDownMs,
    coastStopSpeedMps,
  };
}

export function getCoastDescriptionPrefix(isMagOn: boolean, isSpinDownV2: boolean): string {
  if (!isMagOn) {
    return 'Hold your feet still and let the rollers slow down on their own. ';
  }
  return isSpinDownV2
    ? 'Stop pedaling — the magnet engages once you coast. Hold your feet still and let the rollers slow down on their own. '
    : 'The magnet is engaging automatically — hold your feet still and let the rollers slow down on their own. ';
}

type StepStatus = 'pending' | 'active' | 'done' | 'error';

export function formatSpinDownSpeed(mps: number, unit: SpeedUnit): string {
  return `${mpsToDisplaySpeed(mps, unit).toFixed(1)} ${unit}`;
}

export function computeWarmupCountdown(
  warmupTicks: number,
  speedMps?: number,
): {
  progressPct: number;
  remainingTicks: number;
  remainingMeters: number;
  etaSeconds: number | null;
} {
  const safeTicks = Number.isFinite(warmupTicks) ? warmupTicks : 0;
  const clampedTicks = Math.max(0, Math.min(CALIBRATION_WARMUP_TICKS, safeTicks));
  const remainingTicks = CALIBRATION_WARMUP_TICKS - clampedTicks;
  const progressPct = Math.min(
    100,
    Math.max(0, Math.round((clampedTicks / CALIBRATION_WARMUP_TICKS) * 100)),
  );
  const remainingMeters = remainingTicks / CALIBRATION_FLYWHEEL_TICKS_PER_M;
  let etaSeconds: number | null;
  if (remainingTicks === 0) {
    etaSeconds = 0;
  } else if (speedMps === undefined || !Number.isFinite(speedMps) || speedMps < MIN_ETA_SPEED_MPS) {
    etaSeconds = null;
  } else {
    etaSeconds = remainingTicks / (speedMps * CALIBRATION_FLYWHEEL_TICKS_PER_M);
  }
  return { progressPct, remainingTicks, remainingMeters, etaSeconds };
}

export function formatWarmupEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  const total = Math.ceil(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function formatRemainingDistance(meters: number, unit: SpeedUnit): string {
  if (unit === 'mph') {
    return `${(meters / 1609.344).toFixed(2)} mi left`;
  }
  return `${(meters / 1000).toFixed(2)} km left`;
}

export function computeValueDelta(
  before: number,
  after: number,
): { delta: number; pct: number | null } {
  const delta = after - before;
  const pct = before !== 0 ? (delta / before) * 100 : null;
  return { delta, pct };
}

export function computeCoastGaugeMetrics(
  measuredMs: number,
  targetMs: number,
): {
  measuredS: number;
  refS: number;
  diffS: number;
  diffPct: number | null;
  minS: number;
  maxS: number;
  refPct: number;
  measuredPct: number;
} {
  const measuredS = measuredMs / 1000;
  const refS = targetMs / 1000;
  const diffS = measuredS - refS;
  const diffPct = refS > 0 ? (diffS / refS) * 100 : null;
  const minS = refS * 0.72;
  const maxS = refS * 1.28;
  const span = maxS - minS;
  const clampPct = (val: number) =>
    span > 0 ? Math.max(4, Math.min(96, ((val - minS) / span) * 100)) : 50;
  return {
    measuredS,
    refS,
    diffS,
    diffPct,
    minS,
    maxS,
    refPct: clampPct(refS),
    measuredPct: clampPct(measuredS),
  };
}

function formatSigned(val: number, decimals: number): string {
  const fixed = val.toFixed(decimals);
  // Avoid displaying "-0.00"
  if (Number(fixed) === 0) return `0.${'0'.repeat(decimals)}`;
  return val > 0 ? `+${fixed}` : fixed;
}

function getStepStatuses(stage: SpinDownUiStage): [StepStatus, StepStatus, StepStatus, StepStatus] {
  switch (stage) {
    case 'idle':
      return ['pending', 'pending', 'pending', 'pending'];
    case 'starting':
    case 'warmup':
      return ['active', 'pending', 'pending', 'pending'];
    case 'accel':
      return ['done', 'active', 'pending', 'pending'];
    case 'coast':
      return ['done', 'done', 'active', 'pending'];
    case 'passed':
      return ['done', 'done', 'done', 'done'];
    case 'failed':
      return ['done', 'done', 'error', 'pending'];
  }
}

function formatCalValue(value: number, mode: SpinDownMode): string {
  return mode === 'mag_on' ? value.toFixed(3) : `${value.toFixed(2)} N`;
}

function formatSpokenCalValue(value: number, mode: SpinDownMode): string {
  return mode === 'mag_on' ? value.toFixed(3) : `${value.toFixed(2)} newtons`;
}

export function SpinDownCalibrationCard({
  connected,
  busy,
  firmwareVersion,
  unsupportedReason,
  canSpinDownMagOn = true,
  canSkipWarmup = true,
  canReadWriteSettings = false,
  hasDetailedTelemetry = true,
  targetSpeedRangeKmh = null,
  speedUnit,
  onSpeedUnitChange,
  liveSpeedMps,
  warmupTicks,
  fecSettings,
  previousRr,
  fecMagCal,
  previousKGap,
  magnetType,
  skipWarmup,
  stage,
  activeMode,
  progress,
  response,
  refreshingSettings,
  onStartMagOff,
  onStartMagOnKGap,
  onAbort,
  onClearResult,
  onWriteRr,
  onWriteGapOffset,
}: SpinDownCalibrationCardProps) {
  const [selectedMode, setSelectedMode] = useState<SpinDownMode>('mag_off');
  const [coastElapsedS, setCoastElapsedS] = useState(0);
  const [averageThree, setAverageThree] = useState(false);
  const [voiceCuesEnabled, setVoiceCuesEnabled] = useState(true);

  // Hands-free 3-run sequence state
  const [multiRunPhase, setMultiRunPhase] = useState<MultiRunPhase>('idle');
  const [multiRunMode, setMultiRunMode] = useState<SpinDownMode>('mag_off');
  const [multiRunSamples, setMultiRunSamples] = useState<MultiRunSample[]>([]);
  const [multiRunBaseline, setMultiRunBaseline] = useState<number | null>(null);
  const [multiRunLastFailed, setMultiRunLastFailed] = useState(false);
  const [multiRunNotice, setMultiRunNotice] = useState<string | null>(null);
  const [pedalHolding, setPedalHolding] = useState(false);
  const [pedalCooldownMs, setPedalCooldownMs] = useState(0);

  const prevStageRef = useRef<SpinDownUiStage>(stage);
  const liveSpeedRef = useRef<number | undefined>(liveSpeedMps);
  const pedalTrackerRef = useRef<PedalStartTracker | null>(null);
  const handledResponseRef = useRef<FecCalibrationResponse | null>(null);
  const handledFailedRef = useRef(false);
  const autoStartInFlightRef = useRef(false);

  liveSpeedRef.current = liveSpeedMps;

  // If Mag-ON becomes unavailable (e.g. switching to plain FTMS), fall back to Mag-OFF
  useEffect(() => {
    if (!canSpinDownMagOn && selectedMode === 'mag_on') {
      setSelectedMode('mag_off');
    }
  }, [canSpinDownMagOn, selectedMode]);

  // If read/write becomes unavailable (e.g. plain FTMS), turn off 3-run averaging
  useEffect(() => {
    if (!canReadWriteSettings && averageThree) {
      setAverageThree(false);
    }
  }, [canReadWriteSettings, averageThree]);

  // Track real elapsed coasting seconds while in the coast stage
  useEffect(() => {
    if (stage !== 'coast') {
      setCoastElapsedS(0);
      return;
    }
    const startedAt = Date.now();
    setCoastElapsedS(0);
    const id = window.setInterval(() => {
      setCoastElapsedS((Date.now() - startedAt) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [stage]);

  // Speak "Stop pedaling and coast" on entry to the coast stage (both single-run and 3-run modes)
  useEffect(() => {
    if (prevStageRef.current !== 'coast' && stage === 'coast') {
      speakCalibrationCue('Stop pedaling and coast', voiceCuesEnabled);
    }
    prevStageRef.current = stage;
  }, [stage, voiceCuesEnabled]);

  const isActive =
    stage === 'starting' || stage === 'warmup' || stage === 'accel' || stage === 'coast';
  const isResult = stage === 'passed' || stage === 'failed';
  const isUnsupported = Boolean(unsupportedReason);
  const isMultiRunActive = multiRunPhase !== 'idle';
  const rawSelectedMode: SpinDownMode =
    !canSpinDownMagOn && selectedMode === 'mag_on' ? 'mag_off' : selectedMode;
  const effectiveMode: SpinDownMode = isMultiRunActive
    ? multiRunMode
    : isActive || isResult
      ? (activeMode ?? rawSelectedMode)
      : rawSelectedMode;
  const isMagOn = effectiveMode === 'mag_on';
  const effectiveSkipWarmup = canSkipWarmup && skipWarmup;
  const canAverageThree =
    canReadWriteSettings &&
    (rawSelectedMode === 'mag_on' ? Boolean(onWriteGapOffset) : Boolean(onWriteRr));
  const effectiveAverageThree = averageThree && canAverageThree;

  const effectiveMagnetType: MagnetType = magnetType ?? fecMagCal?.magnetType ?? 'large';
  const vPk0Check = hasStaleVPk0Mismatch(fecMagCal, effectiveMagnetType);
  const { isSpinDownV2, targetSpeedMps, targetSpinDownMs, coastStopSpeedMps } =
    resolveSpinDownParams({
      mode: effectiveMode,
      magnetType: effectiveMagnetType,
      connected,
      firmwareVersion,
      progress,
      targetSpeedRangeKmh,
    });
  const ambientTempC = progress?.temperatureC ?? response?.temperatureC;
  const speedPct =
    liveSpeedMps !== undefined && targetSpeedMps > 0
      ? Math.min(100, Math.max(0, Math.round((liveSpeedMps / targetSpeedMps) * 100)))
      : 0;
  const warmup = computeWarmupCountdown(warmupTicks, liveSpeedMps);
  const warmupRemainingLabel = formatRemainingDistance(warmup.remainingMeters, speedUnit);

  const targetSpeedLabel = formatSpinDownSpeed(targetSpeedMps, speedUnit);
  const targetWindowLabel = targetSpeedRangeKmh
    ? `${formatSpinDownSpeed(targetSpeedRangeKmh.low / 3.6, speedUnit)}–${formatSpinDownSpeed(targetSpeedRangeKmh.high / 3.6, speedUnit)}`
    : null;
  const warmupSpeedLabel = formatSpinDownSpeed(DEFAULT_WARMUP_SPEED_MPS, speedUnit);
  const stopSpeedLabel = formatSpinDownSpeed(coastStopSpeedMps, speedUnit);
  const pedalTriggerLabel = formatSpinDownSpeed(MULTI_RUN_PEDAL_MIN_SPEED_MPS, speedUnit);
  const currentRunNumber = Math.min(MULTI_RUN_COUNT, multiRunSamples.length + 1);

  const writeCalValue = async (mode: SpinDownMode, value: number) => {
    if (mode === 'mag_on') {
      if (!onWriteGapOffset) {
        throw new Error('Magnet gap offset write is unavailable on this connection.');
      }
      await onWriteGapOffset(kGapToGapOffset(value));
    } else {
      if (!onWriteRr) {
        throw new Error('Rolling resistance write is unavailable on this connection.');
      }
      await onWriteRr(value);
    }
  };

  // Coordinate pass/fail outcomes during a 3-run sequence
  useEffect(() => {
    if (multiRunPhase !== 'running') return;

    if (stage === 'starting' || stage === 'warmup' || stage === 'accel' || stage === 'coast') {
      handledFailedRef.current = false;
      autoStartInFlightRef.current = false;
      return;
    }

    if (stage === 'failed' && !handledFailedRef.current) {
      handledFailedRef.current = true;
      autoStartInFlightRef.current = false;
      const attemptNum = Math.min(MULTI_RUN_COUNT, multiRunSamples.length + 1);
      setMultiRunLastFailed(true);
      pedalTrackerRef.current = createPedalStartTracker(Date.now());
      setPedalHolding(false);
      setMultiRunPhase('waiting_for_pedal');
      onClearResult();
      speakCalibrationCue(
        `Run ${attemptNum} didn't finish. Pedal when ready to retry run ${attemptNum} of ${MULTI_RUN_COUNT}.`,
        voiceCuesEnabled,
      );
      return;
    }

    if (stage === 'passed' && response && !refreshingSettings) {
      if (handledResponseRef.current === response) return;
      handledResponseRef.current = response;
      autoStartInFlightRef.current = false;

      const measured = multiRunMode === 'mag_on' ? fecMagCal?.kGap : fecSettings?.rr;
      if (measured === undefined || !Number.isFinite(measured)) {
        setMultiRunNotice(
          multiRunMode === 'mag_on'
            ? 'Could not read back k_gap after run — stopped 3-run average.'
            : 'Could not read back rolling resistance after run — stopped 3-run average.',
        );
        setMultiRunPhase('idle');
        setMultiRunSamples([]);
        return;
      }

      const nextSample: MultiRunSample = {
        runIndex: multiRunSamples.length + 1,
        value: measured,
        spinDownTimeMs: response.spinDownTimeMs,
        temperatureC: response.temperatureC,
      };
      const nextSamples = [...multiRunSamples, nextSample];
      setMultiRunSamples(nextSamples);
      setMultiRunLastFailed(false);

      if (nextSamples.length < MULTI_RUN_COUNT) {
        const nextRunNum = nextSamples.length + 1;
        pedalTrackerRef.current = createPedalStartTracker(Date.now());
        setPedalHolding(false);
        setMultiRunPhase('waiting_for_pedal');
        onClearResult();
        speakCalibrationCue(
          `Run ${nextSample.runIndex} complete, ${formatSpokenCalValue(measured, multiRunMode)}. Pedal when ready for run ${nextRunNum} of ${MULTI_RUN_COUNT}.`,
          voiceCuesEnabled,
        );
      } else {
        const stats = computeMultiRunStats(nextSamples.map((s) => s.value));
        if (!stats) {
          setMultiRunNotice('Failed to compute 3-run average.');
          setMultiRunPhase('idle');
          return;
        }
        setMultiRunPhase('saving');
        void writeCalValue(multiRunMode, stats.mean)
          .then(() => {
            setMultiRunPhase('complete');
            onClearResult();
            const spreadNote = stats.highSpread ? ' Note: spread is high.' : '';
            speakCalibrationCue(
              `All ${MULTI_RUN_COUNT} runs complete. Saved average ${formatSpokenCalValue(stats.mean, multiRunMode)}.${spreadNote}`,
              voiceCuesEnabled,
            );
          })
          .catch((err) => {
            setMultiRunNotice(
              err instanceof Error ? err.message : 'Failed to save averaged calibration.',
            );
            setMultiRunPhase('idle');
          });
      }
    }
  }, [
    fecMagCal?.kGap,
    fecSettings?.rr,
    multiRunMode,
    multiRunPhase,
    multiRunSamples,
    onClearResult,
    refreshingSettings,
    response,
    stage,
    voiceCuesEnabled,
  ]);

  // Hands-free pedal-start detector for runs 2 & 3 (and retries)
  useEffect(() => {
    if (multiRunPhase !== 'waiting_for_pedal' || !connected) {
      setPedalHolding(false);
      setPedalCooldownMs(0);
      return;
    }
    if (!pedalTrackerRef.current) {
      pedalTrackerRef.current = createPedalStartTracker(Date.now());
    }
    const id = window.setInterval(() => {
      if (!pedalTrackerRef.current || autoStartInFlightRef.current) return;
      const res = updatePedalStartTracker(pedalTrackerRef.current, liveSpeedRef.current, Date.now());
      pedalTrackerRef.current = res.tracker;
      setPedalHolding(res.holding);
      setPedalCooldownMs(res.remainingCooldownMs);

      if (res.triggered) {
        autoStartInFlightRef.current = true;
        const nextRunNum = Math.min(MULTI_RUN_COUNT, multiRunSamples.length + 1);
        setMultiRunLastFailed(false);
        setMultiRunPhase('running');
        handledFailedRef.current = false;
        speakCalibrationCue(
          `Starting run ${nextRunNum} of ${MULTI_RUN_COUNT}. Build up to ${targetSpeedLabel}.`,
          voiceCuesEnabled,
        );
        const starter =
          multiRunMode === 'mag_on' && canSpinDownMagOn ? onStartMagOnKGap : onStartMagOff;
        void starter({ skipWarmup: canSkipWarmup }).catch(() => {
          autoStartInFlightRef.current = false;
          setMultiRunLastFailed(true);
          pedalTrackerRef.current = createPedalStartTracker(Date.now());
          setMultiRunPhase('waiting_for_pedal');
        });
      }
    }, 150);
    return () => window.clearInterval(id);
  }, [
    canSkipWarmup,
    canSpinDownMagOn,
    connected,
    multiRunMode,
    multiRunPhase,
    multiRunSamples.length,
    onStartMagOff,
    onStartMagOnKGap,
    targetSpeedLabel,
    voiceCuesEnabled,
  ]);

  const stepStatuses = getStepStatuses(stage);
  const steps = [
    { key: 'warmup', label: 'Warm up', status: stepStatuses[0] },
    { key: 'accel', label: 'Speed up', status: stepStatuses[1] },
    { key: 'coast', label: 'Coast', status: stepStatuses[2] },
    { key: 'done', label: 'Done', status: stepStatuses[3] },
  ] as const;

  const statusChip = (() => {
    if (multiRunPhase === 'waiting_for_pedal') {
      return <span className="md-chip warn">Run {currentRunNumber} of {MULTI_RUN_COUNT} · Ready</span>;
    }
    if (multiRunPhase === 'saving') {
      return <span className="md-chip primary">Saving average…</span>;
    }
    if (multiRunPhase === 'complete') {
      return (
        <span className="md-chip ok">
          <CheckIcon size={14} /> 3-run saved
        </span>
      );
    }
    switch (stage) {
      case 'starting':
        return <span className="md-chip warn">Starting…</span>;
      case 'warmup':
        return <span className="md-chip warn">Warming up</span>;
      case 'accel':
        return <span className="md-chip primary">Speed up</span>;
      case 'coast':
        return <span className="md-chip tertiary">Coasting</span>;
      case 'passed':
        return (
          <span className="md-chip ok">
            <CheckIcon size={14} /> Saved
          </span>
        );
      case 'failed':
        return (
          <span className="md-chip danger">
            <WarningIcon size={14} /> Stopped
          </span>
        );
      default:
        return isUnsupported ? (
          <span className="md-chip warn">Unsupported on connection</span>
        ) : (
          <span className={`md-chip ${connected ? 'ok' : ''}`}>
            {connected ? 'Roller ready' : 'Roller disconnected'}
          </span>
        );
    }
  })();

  const handleStart = () => {
    setMultiRunNotice(null);
    if (effectiveAverageThree) {
      const mode = rawSelectedMode;
      const baseline =
        mode === 'mag_on' ? (fecMagCal?.kGap ?? null) : (fecSettings?.rr ?? null);
      setMultiRunMode(mode);
      setMultiRunBaseline(baseline);
      setMultiRunSamples([]);
      setMultiRunLastFailed(false);
      handledResponseRef.current = null;
      handledFailedRef.current = false;
      autoStartInFlightRef.current = false;
      setMultiRunPhase('running');
      const starter = mode === 'mag_on' && canSpinDownMagOn ? onStartMagOnKGap : onStartMagOff;
      void starter({ skipWarmup: effectiveSkipWarmup }).catch(() => {
        setMultiRunPhase('idle');
      });
      return;
    }

    if (rawSelectedMode === 'mag_on' && canSpinDownMagOn) {
      void onStartMagOnKGap({ skipWarmup: effectiveSkipWarmup }).catch(() => {});
    } else {
      void onStartMagOff({ skipWarmup: effectiveSkipWarmup }).catch(() => {});
    }
  };

  const handleCancelMultiRun = async () => {
    const hadSamples = multiRunSamples.length > 0;
    const modeToRestore = multiRunMode;
    const baselineToRestore = multiRunBaseline;
    pedalTrackerRef.current = null;
    autoStartInFlightRef.current = false;
    setPedalHolding(false);
    setMultiRunPhase('idle');
    setMultiRunSamples([]);
    setMultiRunLastFailed(false);

    if (isActive) {
      await onAbort().catch(() => {});
    }
    onClearResult();

    if (hadSamples && baselineToRestore !== null) {
      try {
        await writeCalValue(modeToRestore, baselineToRestore);
        setMultiRunNotice(
          `Sequence cancelled — restored previous value (${formatCalValue(baselineToRestore, modeToRestore)}).`,
        );
        speakCalibrationCue('Calibration cancelled. Previous value restored.', voiceCuesEnabled);
      } catch {
        setMultiRunNotice('Sequence cancelled, but could not restore previous value.');
      }
    } else {
      setMultiRunNotice('3-run sequence cancelled.');
    }
  };

  const handleDoneMultiRun = () => {
    setMultiRunPhase('idle');
    setMultiRunSamples([]);
    setMultiRunBaseline(null);
    setMultiRunLastFailed(false);
    setMultiRunNotice(null);
    onClearResult();
  };

  const handleNextMagStrength = () => {
    setMultiRunPhase('idle');
    setMultiRunSamples([]);
    setMultiRunBaseline(null);
    setMultiRunLastFailed(false);
    setMultiRunNotice(null);
    setSelectedMode('mag_on');
    onClearResult();
  };

  const renderStepper = () => (
    <div className="md-sd-stepper" aria-label="Calibration progress">
      {steps.map((step) => (
        <div key={step.key} className={`md-sd-stepper-item ${step.status}`}>
          <div className="md-sd-stepper-bar" />
          <div className="md-sd-stepper-label">
            {step.status === 'done' && <CheckIcon size={13} />}
            {step.status === 'error' && <WarningIcon size={13} />}
            <span>{step.label}</span>
          </div>
        </div>
      ))}
    </div>
  );

  const renderMultiRunBar = () => {
    if (!isMultiRunActive) return null;
    return (
      <div className="md-sd-multirun-bar" aria-label="Multi-run progress">
        <span className="md-chip primary sm tabular">
          Run {currentRunNumber} of {MULTI_RUN_COUNT}
        </span>
        {multiRunSamples.map((s) => (
          <span key={s.runIndex} className="md-chip sm tabular">
            #{s.runIndex}: {formatCalValue(s.value, multiRunMode)}
          </span>
        ))}
      </div>
    );
  };

  const renderCancelButton = () => (
    <div className="md-sd-actions">
      <button
        type="button"
        className="md-btn md-sd-cancel-btn"
        disabled={!connected || busy}
        onClick={() => {
          if (isMultiRunActive) {
            void handleCancelMultiRun();
          } else {
            void onAbort().catch(() => {});
          }
        }}
      >
        <StopIcon size={16} />
        {isMultiRunActive ? 'Cancel sequence' : 'Cancel test'}
      </button>
    </div>
  );

  const rrDelta =
    !isMagOn && previousRr !== null && fecSettings !== null
      ? computeValueDelta(previousRr, fecSettings.rr)
      : null;

  const kGapDelta =
    isMagOn && previousKGap !== null && fecMagCal !== null
      ? computeValueDelta(previousKGap, fecMagCal.kGap)
      : null;

  const gauge =
    response?.spinDownTimeMs !== undefined && targetSpinDownMs > 0
      ? computeCoastGaugeMetrics(response.spinDownTimeMs, targetSpinDownMs)
      : null;

  const multiRunStats =
    multiRunPhase === 'complete'
      ? computeMultiRunStats(multiRunSamples.map((s) => s.value))
      : null;
  const multiRunDelta =
    multiRunStats !== null && multiRunBaseline !== null
      ? computeValueDelta(multiRunBaseline, multiRunStats.mean)
      : null;

  return (
    <section className="md-card md-sd-card">
      <div className="md-sd-header">
        <h2 className="md-sd-title">Roller Calibration</h2>
        <div className="md-row">
          <div className="md-segmented" role="group" aria-label="Speed units">
            {(['mph', 'kph'] as const).map((u) => (
              <button
                key={u}
                type="button"
                className={`md-segmented-btn ${speedUnit === u ? 'selected' : ''}`}
                aria-pressed={speedUnit === u}
                onClick={() => onSpeedUnitChange(u)}
              >
                {u}
              </button>
            ))}
          </div>
          {statusChip}
        </div>
      </div>

      {unsupportedReason && (
        <div className="md-banner info" role="status">
          <span className="md-banner-icon">
            <InfoIcon size={18} />
          </span>
          <span>{unsupportedReason}</span>
        </div>
      )}

      {vPk0Check.mismatch && vPk0Check.actualVPk0 !== null && (
        <div className="md-banner warn" role="alert">
          <span className="md-banner-icon">
            <WarningIcon size={18} />
          </span>
          <span>
            Flash v_pk0 ({vPk0Check.actualVPk0.toFixed(3)} m/s) does not match expected{' '}
            {vPk0Check.expectedVPk0.toFixed(3)} m/s for {getMagnetSpec(effectiveMagnetType).label}{' '}
            — update firmware to v2.9.2+ or re-select Magnet Type before calibrating.
          </span>
        </div>
      )}

      {multiRunNotice && (
        <div className="md-banner info" role="status">
          <span className="md-banner-icon">
            <InfoIcon size={18} />
          </span>
          <span>{multiRunNotice}</span>
        </div>
      )}

      {!isMultiRunActive && stage === 'idle' && (
        <div className="md-stack" style={{ gap: 18 }}>
          <div className="md-sd-mode-grid" role="radiogroup" aria-label="Choose calibration test">
            <button
              type="button"
              role="radio"
              aria-checked={effectiveMode === 'mag_off'}
              disabled={isActive || isUnsupported}
              className={`md-sd-mode-card ${effectiveMode === 'mag_off' ? 'selected' : ''}`}
              onClick={() => setSelectedMode('mag_off')}
            >
              <div className="md-sd-mode-top">
                <div className="md-sd-mode-heading">
                  <span className="md-sd-mode-icon">
                    <SpeedIcon size={19} />
                  </span>
                  <div>
                    <div className="md-sd-mode-title">Rolling Resistance</div>
                    <div className="md-sd-mode-sub">Quick tire &amp; roller check (magnet off)</div>
                  </div>
                </div>
                <span className="md-sd-radio" aria-hidden="true">
                  {effectiveMode === 'mag_off' && <CheckIcon size={13} />}
                </span>
              </div>
              <p className="md-sd-mode-when">Run after changing tires, pressure, or season.</p>
              <div className="md-sd-mode-meta tabular">
                <span>~10 min</span>
                {fecSettings && (
                  <>
                    <span>·</span>
                    <span>Current: {fecSettings.rr.toFixed(2)} N</span>
                  </>
                )}
              </div>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={effectiveMode === 'mag_on'}
              disabled={isActive || isUnsupported || !canSpinDownMagOn}
              className={`md-sd-mode-card ${effectiveMode === 'mag_on' ? 'selected' : ''}`}
              onClick={() => setSelectedMode('mag_on')}
            >
              <div className="md-sd-mode-top">
                <div className="md-sd-mode-heading">
                  <span className="md-sd-mode-icon">
                    <BoltIcon size={19} />
                  </span>
                  <div>
                    <div className="md-sd-mode-title">Magnet Strength</div>
                    <div className="md-sd-mode-sub">
                      Checks magnetic resistance scale (magnet on)
                    </div>
                  </div>
                </div>
                <span className="md-sd-radio" aria-hidden="true">
                  {effectiveMode === 'mag_on' && <CheckIcon size={13} />}
                </span>
              </div>
              <p className="md-sd-mode-when">
                {canSpinDownMagOn
                  ? 'Run after service or if watts feel high/low.'
                  : 'Requires ANT+ USB or IRT Admin BLE.'}
              </p>
              <div className="md-sd-mode-meta tabular">
                {canSpinDownMagOn ? (
                  <>
                    <span>~10 min</span>
                    <span>·</span>
                    <span>Run after Rolling Resistance</span>
                    {fecMagCal && (
                      <>
                        <span>·</span>
                        <span>Current: {fecMagCal.kGap.toFixed(3)}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span className="md-chip warn sm">Requires ANT+ USB or IRT Admin BLE</span>
                )}
              </div>
            </button>
          </div>

          <div className="md-sd-plan">
            <div className="md-sd-plan-top">
              <h3>What happens next</h3>
              {effectiveSkipWarmup ? (
                <span className="md-chip warn">
                  <WarningIcon size={14} /> Warmup skipped (bench override)
                </span>
              ) : (
                <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                  Magnet is controlled automatically
                </span>
              )}
            </div>

            <div className="md-sd-steps-preview">
              <div className="md-sd-step-preview-item">
                <span className="md-sd-step-num">1</span>
                <div>
                  <div className="md-sd-step-preview-title">Warm up (~10 min)</div>
                  <div className="md-sd-step-preview-desc">
                    Pedal easy around {warmupSpeedLabel} until warm.
                  </div>
                </div>
              </div>
              <div className="md-sd-step-preview-item">
                <span className="md-sd-step-num">2</span>
                <div>
                  <div className="md-sd-step-preview-title">Speed up to {targetSpeedLabel}</div>
                  <div className="md-sd-step-preview-desc">
                    Smooth cadence — wait for the prompt.
                  </div>
                </div>
              </div>
              <div className="md-sd-step-preview-item">
                <span className="md-sd-step-num">3</span>
                <div>
                  <div className="md-sd-step-preview-title">Coast to {stopSpeedLabel}</div>
                  <div className="md-sd-step-preview-desc">
                    Feet still, no brakes. Saves automatically.
                  </div>
                </div>
              </div>
            </div>

            <div className="md-sd-options">
              <label className={`md-sd-option ${!canAverageThree ? 'disabled' : ''}`}>
                <input
                  type="checkbox"
                  checked={effectiveAverageThree}
                  disabled={!canAverageThree || isUnsupported}
                  onChange={(e) => setAverageThree(e.target.checked)}
                />
                <span>
                  <span className="md-sd-option-title">Average {MULTI_RUN_COUNT} roll-downs</span>
                  <span className="md-sd-option-desc">
                    {canAverageThree
                      ? 'Auto-starts runs 2 & 3 when you pedal — no need to reach for your device.'
                      : 'Requires ANT+ USB or IRT Admin BLE to read back and save the average.'}
                  </span>
                </span>
              </label>
              <label className="md-sd-option">
                <input
                  type="checkbox"
                  checked={voiceCuesEnabled}
                  onChange={(e) => setVoiceCuesEnabled(e.target.checked)}
                />
                <span>
                  <span className="md-sd-option-title">Voice cues</span>
                  <span className="md-sd-option-desc">
                    Speaks &ldquo;Stop pedaling&rdquo; and run progress.
                  </span>
                </span>
              </label>
            </div>

            <div className="md-sd-actions">
              <button
                type="button"
                className="md-btn md-btn-filled lg md-btn-primary-full"
                disabled={!connected || busy || isUnsupported}
                onClick={handleStart}
              >
                <PlayIcon size={18} />
                {effectiveAverageThree
                  ? selectedMode === 'mag_on'
                    ? `Start ${MULTI_RUN_COUNT}-Run Magnet Strength Average`
                    : `Start ${MULTI_RUN_COUNT}-Run Rolling Resistance Average`
                  : selectedMode === 'mag_on'
                    ? 'Start Magnet Strength Test'
                    : 'Start Rolling Resistance Test'}
              </button>
              <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                {isUnsupported
                  ? 'Switch to ANT+ USB or connect firmware supporting BLE spin-down.'
                  : connected
                    ? 'Screen stays awake during the test.'
                    : 'Connect a smart roller in Scan & Connect to start.'}
              </span>
            </div>
          </div>
        </div>
      )}

      {multiRunPhase === 'waiting_for_pedal' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          <div className="md-sd-hero waiting">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">
                <span className="md-pulse-dot" aria-hidden="true" />
                Run {currentRunNumber} of {MULTI_RUN_COUNT} · Hands-free
              </span>
              <span className="tabular" style={{ fontSize: '0.78rem', fontWeight: 500 }}>
                Auto-start at {pedalTriggerLabel}
              </span>
            </div>
            <div className="md-stack" style={{ gap: 6 }}>
              <h3 className="md-sd-hero-heading">
                {multiRunLastFailed ? `Pedal to retry run ${currentRunNumber}` : 'Pedal when ready'}
              </h3>
              <p className="md-sd-hero-desc">
                {multiRunLastFailed
                  ? `That attempt didn't finish — your previous ${multiRunSamples.length === 1 ? 'run is' : 'runs are'} still saved. Spin past ${pedalTriggerLabel} to automatically retry run ${currentRunNumber} of ${MULTI_RUN_COUNT}.`
                  : `No need to tap anything. Pause briefly, then spin past ${pedalTriggerLabel} to automatically start run ${currentRunNumber} of ${MULTI_RUN_COUNT} (warmup skipped).`}
              </p>
            </div>
            <div className="md-sd-tiles cols-3">
              <div className="md-sd-tile">
                <div className="md-sd-tile-label">Current speed</div>
                <div className="md-sd-tile-value">
                  {liveSpeedMps !== undefined ? formatSpinDownSpeed(liveSpeedMps, speedUnit) : '—'}
                </div>
              </div>
              <div className="md-sd-tile">
                <div className="md-sd-tile-label">Auto-start trigger</div>
                <div className="md-sd-tile-value">{pedalTriggerLabel}</div>
              </div>
              <div className="md-sd-tile span-mobile-2">
                <div className="md-sd-tile-label">Detector</div>
                <div className="md-sd-tile-value" style={{ fontSize: '1.05rem' }}>
                  {!connected
                    ? 'Disconnected'
                    : pedalCooldownMs > 0
                      ? 'Settling…'
                      : pedalHolding
                        ? 'Starting…'
                        : 'Waiting to pedal'}
                </div>
              </div>
            </div>
            {renderCancelButton()}
          </div>
        </div>
      )}

      {multiRunPhase === 'saving' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          <div className="md-sd-hero starting">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">Saving…</span>
            </div>
            <div className="md-stack" style={{ gap: 6 }}>
              <h3 className="md-sd-hero-heading">Saving {MULTI_RUN_COUNT}-run average…</h3>
              <p className="md-sd-hero-desc">
                Writing the averaged calibration value to your roller flash.
              </p>
            </div>
          </div>
        </div>
      )}

      {multiRunPhase === 'complete' && multiRunStats && (
        <div className="md-stack" style={{ gap: 16 }}>
          <div className="md-sd-result-banner passed">
            <span className="md-sd-result-badge">
              <CheckIcon size={22} />
            </span>
            <div>
              <h3>
                {multiRunMode === 'mag_on'
                  ? `${MULTI_RUN_COUNT}-run magnet strength average saved`
                  : `${MULTI_RUN_COUNT}-run rolling resistance average saved`}
              </h3>
              <p>Your roller is updated with the mean of {MULTI_RUN_COUNT} roll-downs.</p>
            </div>
          </div>

          <div className="md-sd-results-grid">
            <div className="md-sd-result-card">
              <div className="md-sd-result-top">
                <div>
                  <div className="md-sd-result-eyebrow">
                    {multiRunMode === 'mag_on'
                      ? 'Averaged magnet scale (k_gap)'
                      : 'Averaged rolling resistance (rr)'}
                  </div>
                  <div className="md-sd-delta-row">
                    {multiRunDelta !== null && multiRunBaseline !== null ? (
                      <>
                        <span className="md-sd-value-prev">
                          {formatCalValue(multiRunBaseline, multiRunMode)}
                        </span>
                        <span className="md-muted">→</span>
                        <span className="md-sd-value-now">
                          {formatCalValue(multiRunStats.mean, multiRunMode)}
                        </span>
                      </>
                    ) : (
                      <span className="md-sd-value-now">
                        {formatCalValue(multiRunStats.mean, multiRunMode)}
                      </span>
                    )}
                  </div>
                </div>
                <span className={`md-chip ${multiRunStats.highSpread ? 'warn' : 'ok'} tabular`}>
                  Spread {multiRunStats.spreadPct !== null ? `${multiRunStats.spreadPct.toFixed(1)}%` : '—'}
                </span>
              </div>
              {multiRunStats.highSpread && (
                <div className="md-sd-info-box">
                  <WarningIcon size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                  <span>
                    Spread is above 5% — consider re-running once tires are fully warm or if one
                    release felt uneven.
                  </span>
                </div>
              )}
              {!multiRunStats.highSpread && (
                <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                  Tight consistency across all {MULTI_RUN_COUNT} runs · Saved automatically to flash
                </span>
              )}
            </div>

            <div className="md-sd-result-card">
              <div className="md-sd-result-eyebrow">Individual runs</div>
              <div className="md-sd-runs-list tabular">
                {multiRunSamples.map((s) => (
                  <div key={s.runIndex} className="md-sd-run-row">
                    <span className="md-muted">Run {s.runIndex}</span>
                    <strong>{formatCalValue(s.value, multiRunMode)}</strong>
                    <span className="md-muted">
                      {s.spinDownTimeMs !== undefined
                        ? `${(s.spinDownTimeMs / 1000).toFixed(2)} s`
                        : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="md-sd-actions">
            {multiRunMode === 'mag_off' && canSpinDownMagOn ? (
              <button
                type="button"
                className="md-btn md-btn-filled md-btn-primary-full"
                disabled={busy}
                onClick={handleNextMagStrength}
              >
                Next: Magnet Strength Test
                <ArrowForwardIcon size={18} />
              </button>
            ) : (
              <button
                type="button"
                className="md-btn md-btn-filled md-btn-primary-full"
                disabled={busy}
                onClick={handleDoneMultiRun}
              >
                <CheckIcon size={18} />
                Done
              </button>
            )}
            <button
              type="button"
              className="md-btn md-btn-outlined"
              disabled={busy}
              onClick={handleDoneMultiRun}
            >
              <ReplayIcon size={16} />
              Run again
            </button>
          </div>
        </div>
      )}

      {multiRunPhase === 'running' && stage === 'idle' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          <div className="md-sd-hero starting">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">Starting run {currentRunNumber}…</span>
            </div>
            <div className="md-stack" style={{ gap: 6 }}>
              <h3 className="md-sd-hero-heading">Preparing roller…</h3>
              <p className="md-sd-hero-desc">
                Waiting for the roller to enter calibration mode.
              </p>
            </div>
            {renderCancelButton()}
          </div>
        </div>
      )}

      {stage === 'starting' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          {renderStepper()}
          <div className="md-sd-hero starting">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">Starting…</span>
            </div>
            <div className="md-stack" style={{ gap: 6 }}>
              <h3 className="md-sd-hero-heading">Preparing roller…</h3>
              <p className="md-sd-hero-desc">
                Waiting for the roller to enter calibration mode.
              </p>
            </div>
            {renderCancelButton()}
          </div>
        </div>
      )}

      {stage === 'warmup' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          {renderStepper()}
          <div className="md-sd-hero warmup">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">
                <span className="md-pulse-dot" aria-hidden="true" />
                {hasDetailedTelemetry ? 'Step 1 of 3 · Warming up' : 'Warming up & Accelerating'}
              </span>
              {hasDetailedTelemetry ? (
                <span className="tabular" style={{ fontSize: '0.78rem', fontWeight: 500 }}>
                  {speedUnit === 'mph' ? '2.50 mi total' : '4.03 km total'}
                </span>
              ) : targetWindowLabel ? (
                <span className="tabular" style={{ fontSize: '0.78rem', fontWeight: 500 }}>
                  Target: {targetWindowLabel}
                </span>
              ) : null}
            </div>
            <div className="md-stack" style={{ gap: 6 }}>
              <h3 className="md-sd-hero-heading">
                {hasDetailedTelemetry ? 'Warm up your tires' : 'Warm up & hold steady speed'}
              </h3>
              <p className="md-sd-hero-desc">
                {hasDetailedTelemetry ? (
                  <>
                    Pedal steadily at a comfortable pace (around <strong>{warmupSpeedLabel}</strong>).
                    Acceleration starts automatically once warmup completes.
                  </>
                ) : (
                  <>
                    Pedal steadily (~10 min warmup around <strong>{warmupSpeedLabel}</strong>), then
                    build to <strong>{targetWindowLabel ?? targetSpeedLabel}</strong> until the
                    screen switches to <strong>STOP PEDALING &amp; COAST</strong>. Warmup tick count
                    and temperature require ANT+ USB or IRT Admin BLE.
                  </>
                )}
              </p>
            </div>
            {hasDetailedTelemetry ? (
              <>
                <div className="md-sd-tiles cols-3">
                  <div className="md-sd-tile span-mobile-2">
                    <div className="md-sd-tile-label">Est. remaining</div>
                    <div className="md-sd-tile-value">{formatWarmupEta(warmup.etaSeconds)}</div>
                  </div>
                  <div className="md-sd-tile">
                    <div className="md-sd-tile-label">Current speed</div>
                    <div className="md-sd-tile-value">
                      {liveSpeedMps !== undefined ? formatSpinDownSpeed(liveSpeedMps, speedUnit) : '—'}
                    </div>
                  </div>
                  <div className="md-sd-tile">
                    <div className="md-sd-tile-label">Roller temp</div>
                    <div className="md-sd-tile-value">
                      {ambientTempC !== undefined ? `${ambientTempC.toFixed(1)} °C` : '—'}
                    </div>
                  </div>
                </div>
                <div>
                  <div
                    className="md-sd-progress-track"
                    role="progressbar"
                    aria-valuenow={warmup.progressPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Warmup progress from flywheel ticks"
                  >
                    <div className="md-sd-progress-fill" style={{ width: `${warmup.progressPct}%` }} />
                  </div>
                  <div className="md-sd-progress-meta tabular">
                    <span>{warmup.progressPct}% complete</span>
                    <span>{warmupRemainingLabel}</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="md-sd-tiles cols-3">
                <div className="md-sd-tile span-mobile-2">
                  <div className="md-sd-tile-label">Current speed</div>
                  <div className="md-sd-tile-value">
                    {liveSpeedMps !== undefined ? formatSpinDownSpeed(liveSpeedMps, speedUnit) : '—'}
                  </div>
                </div>
                <div className="md-sd-tile">
                  <div className="md-sd-tile-label">Target speed</div>
                  <div className="md-sd-tile-value">{targetSpeedLabel}</div>
                </div>
                <div className="md-sd-tile">
                  <div className="md-sd-tile-label">Mode</div>
                  <div className="md-sd-tile-value" style={{ fontSize: '0.95rem' }}>
                    BLE FTMS
                  </div>
                </div>
              </div>
            )}
            {renderCancelButton()}
          </div>
        </div>
      )}

      {stage === 'accel' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          {renderStepper()}
          <div className="md-sd-hero accel">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">
                <SpeedIcon size={14} />
                Step 2 of 3 · Speed up
              </span>
              <span className="tabular" style={{ fontSize: '0.78rem', fontWeight: 600 }}>
                Target: {targetSpeedLabel}
              </span>
            </div>

            <div className="md-sd-accel-row">
              <div>
                <div className="md-sd-speed-eyebrow">Live speed</div>
                <div className="md-sd-speed-big">
                  {liveSpeedMps !== undefined ? formatSpinDownSpeed(liveSpeedMps, speedUnit) : '—'}
                </div>
              </div>
              <p className="md-sd-hero-desc" style={{ maxWidth: '22rem' }}>
                Build smoothly up to <strong>{targetSpeedLabel}</strong>. Keep pedaling until the
                screen switches to <strong>COAST</strong>.
              </p>
            </div>

            <div>
              <div
                className="md-sd-progress-track"
                role="progressbar"
                aria-valuenow={speedPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Speed progress toward target"
              >
                <div className="md-sd-progress-fill" style={{ width: `${speedPct}%` }} />
              </div>
              <div className="md-sd-progress-meta tabular">
                <span>{speedPct}% of target</span>
                <span>Target {targetSpeedLabel}</span>
              </div>
            </div>

            {renderCancelButton()}
          </div>
        </div>
      )}

      {stage === 'coast' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          {renderStepper()}
          <div className="md-sd-hero coast">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">
                <span className="md-pulse-dot" aria-hidden="true" />
                Step 3 of 3 · Measuring
              </span>
              <span className="tabular" style={{ fontSize: '0.78rem', fontWeight: 500 }}>
                Expected ~{(targetSpinDownMs / 1000).toFixed(1)} s
              </span>
            </div>

            <div className="md-stack" style={{ gap: 6 }}>
              <h3 className="md-sd-hero-heading coast">STOP PEDALING &amp; COAST</h3>
              <p className="md-sd-hero-desc">
                {getCoastDescriptionPrefix(isMagOn, isSpinDownV2)}
                <strong>Do not brake</strong> or start pedaling again until done.
              </p>
            </div>

            <div className="md-sd-tiles cols-3">
              <div className="md-sd-tile">
                <div className="md-sd-tile-label">Coasting speed</div>
                <div className="md-sd-tile-value">
                  {liveSpeedMps !== undefined ? formatSpinDownSpeed(liveSpeedMps, speedUnit) : '—'}
                </div>
              </div>
              <div className="md-sd-tile">
                <div className="md-sd-tile-label">Coasting time</div>
                <div className="md-sd-tile-value">{coastElapsedS.toFixed(1)} s</div>
              </div>
              <div className="md-sd-tile span-mobile-2">
                <div className="md-sd-tile-label">Stopping at</div>
                <div className="md-sd-tile-value">{stopSpeedLabel}</div>
              </div>
            </div>

            {renderCancelButton()}
          </div>
        </div>
      )}

      {multiRunPhase === 'running' && stage === 'passed' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderMultiRunBar()}
          <div className="md-sd-hero starting">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">Reading result…</span>
            </div>
            <div className="md-stack" style={{ gap: 6 }}>
              <h3 className="md-sd-hero-heading">Run {currentRunNumber} complete</h3>
              <p className="md-sd-hero-desc">
                Reading back the measured value from your roller…
              </p>
            </div>
          </div>
        </div>
      )}

      {!isMultiRunActive && stage === 'passed' && response && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderStepper()}

          <div className="md-sd-result-banner passed">
            <span className="md-sd-result-badge">
              <CheckIcon size={22} />
            </span>
            <div>
              <h3>
                {isMagOn
                  ? 'Magnet strength calibrated & saved'
                  : 'Rolling resistance calibrated & saved'}
              </h3>
              <p>Your roller is updated and ready to ride.</p>
            </div>
          </div>

          <div className="md-sd-results-grid">
            {isMagOn ? (
              <div className="md-sd-result-card">
                <div className="md-sd-result-top">
                  <div>
                    <div className="md-sd-result-eyebrow">Magnet scale (k_gap)</div>
                    <div className="md-sd-delta-row">
                      {refreshingSettings ? (
                        <span className="md-muted" style={{ fontSize: '0.95rem' }}>
                          Refreshing…
                        </span>
                      ) : kGapDelta !== null && previousKGap !== null && fecMagCal !== null ? (
                        <>
                          <span className="md-sd-value-prev">{previousKGap.toFixed(3)}</span>
                          <span className="md-muted">→</span>
                          <span className="md-sd-value-now">{fecMagCal.kGap.toFixed(3)}</span>
                        </>
                      ) : fecMagCal !== null ? (
                        <span className="md-sd-value-now">{fecMagCal.kGap.toFixed(3)}</span>
                      ) : (
                        <span className="md-sd-value-now" style={{ fontSize: '0.95rem' }}>
                          Saved on roller
                        </span>
                      )}
                    </div>
                  </div>
                  {!refreshingSettings && kGapDelta !== null ? (
                    <span className="md-chip ok tabular">
                      {formatSigned(kGapDelta.delta, 3)}
                      {kGapDelta.pct !== null ? ` (${formatSigned(kGapDelta.pct, 1)}%)` : ''}
                    </span>
                  ) : (
                    <span className="md-chip">Magnet OFF</span>
                  )}
                </div>
                {!refreshingSettings && fecMagCal === null ? (
                  <div className="md-sd-info-box">
                    <InfoIcon size={16} style={{ flexShrink: 0, marginTop: 1 }} />
                    <span>Saved on roller (update firmware for k_gap readback)</span>
                  </div>
                ) : (
                  <div className="md-row" style={{ gap: 8 }}>
                    {fecMagCal && !fecMagCal.uninitialized && (
                      <span
                        className="md-chip tabular"
                        style={{ minHeight: 26, fontSize: '0.75rem' }}
                      >
                        gap_offset {fecMagCal.gapOffset > 0 ? `+${fecMagCal.gapOffset}` : fecMagCal.gapOffset}
                      </span>
                    )}
                    {ambientTempC !== undefined && (
                      <span
                        className="md-chip tabular"
                        style={{ minHeight: 26, fontSize: '0.75rem' }}
                      >
                        <ThermostatIcon size={13} /> {ambientTempC.toFixed(1)} °C
                      </span>
                    )}
                    <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                      Saved automatically to flash
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="md-sd-result-card">
                <div className="md-sd-result-top">
                  <div>
                    <div className="md-sd-result-eyebrow">Rolling resistance (rr)</div>
                    <div className="md-sd-delta-row">
                      {refreshingSettings ? (
                        <span className="md-muted" style={{ fontSize: '0.95rem' }}>
                          Refreshing…
                        </span>
                      ) : rrDelta !== null && previousRr !== null && fecSettings !== null ? (
                        <>
                          <span className="md-sd-value-prev">{previousRr.toFixed(2)} N</span>
                          <span className="md-muted">→</span>
                          <span className="md-sd-value-now">{fecSettings.rr.toFixed(2)} N</span>
                        </>
                      ) : fecSettings ? (
                        <span className="md-sd-value-now">{fecSettings.rr.toFixed(2)} N</span>
                      ) : (
                        <span className="md-muted" style={{ fontSize: '0.9rem' }}>
                          Read settings on Bench tab to view saved rr.
                        </span>
                      )}
                    </div>
                  </div>
                  {!refreshingSettings && rrDelta !== null && (
                    <span className="md-chip ok tabular">
                      {formatSigned(rrDelta.delta, 2)} N
                      {rrDelta.pct !== null ? ` (${formatSigned(rrDelta.pct, 1)}%)` : ''}
                    </span>
                  )}
                </div>

                <div className="md-row" style={{ gap: 8 }}>
                  {ambientTempC !== undefined && (
                    <span className="md-chip tabular" style={{ minHeight: 26, fontSize: '0.75rem' }}>
                      <ThermostatIcon size={13} /> {ambientTempC.toFixed(1)} °C
                    </span>
                  )}
                  <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                    Saved automatically to flash
                  </span>
                </div>
              </div>
            )}

            <div className="md-sd-result-card">
              <div className="md-sd-result-top">
                <div>
                  <div className="md-sd-result-eyebrow">Coastdown time</div>
                  <div className="md-sd-delta-row">
                    <span className="md-sd-value-now">
                      {gauge ? `${gauge.measuredS.toFixed(2)} s` : '—'}
                    </span>
                    <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                      {gauge
                        ? `vs. ${(targetSpinDownMs / 1000).toFixed(2)} s ref`
                        : 'Saved on roller (coast time & temp require ANT+ USB or IRT Admin BLE)'}
                    </span>
                  </div>
                </div>
                {gauge && (
                  <span className="md-chip tabular">
                    {formatSigned(gauge.diffS, 2)} s
                    {gauge.diffPct !== null ? ` (${formatSigned(gauge.diffPct, 1)}%)` : ''}
                  </span>
                )}
              </div>

              {gauge && (
                <div
                  className="md-sd-gauge"
                  aria-label="Measured coastdown time compared to reference"
                >
                  <div className="md-sd-gauge-track">
                    <div className="md-sd-gauge-band" />
                    <div className="md-sd-gauge-ref" style={{ left: `${gauge.refPct}%` }}>
                      <span className="md-sd-gauge-ref-label">Ref</span>
                    </div>
                    <div
                      className="md-sd-gauge-dot"
                      style={{ left: `${gauge.measuredPct}%` }}
                    />
                  </div>
                  <div className="md-sd-gauge-bounds">
                    <span>{gauge.minS.toFixed(1)} s</span>
                    <span>{gauge.maxS.toFixed(1)} s</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="md-sd-actions">
            {!isMagOn && canSpinDownMagOn ? (
              <button
                type="button"
                className="md-btn md-btn-filled md-btn-primary-full"
                disabled={busy}
                onClick={handleNextMagStrength}
              >
                Next: Magnet Strength Test
                <ArrowForwardIcon size={18} />
              </button>
            ) : (
              <button
                type="button"
                className="md-btn md-btn-filled md-btn-primary-full"
                disabled={busy}
                onClick={onClearResult}
              >
                <CheckIcon size={18} />
                Done
              </button>
            )}
            <button
              type="button"
              className="md-btn md-btn-outlined"
              disabled={busy}
              onClick={onClearResult}
            >
              <ReplayIcon size={16} />
              Run again
            </button>
          </div>
        </div>
      )}

      {!isMultiRunActive && stage === 'failed' && (
        <div className="md-stack" style={{ gap: 16 }}>
          {renderStepper()}

          <div className="md-sd-result-banner failed" role="alert">
            <span className="md-sd-result-badge">
              <WarningIcon size={20} />
            </span>
            <div>
              <h3>Test didn&apos;t finish</h3>
              <p>
                {fecSettings
                  ? `Nothing was overwritten — your previous calibration (${fecSettings.rr.toFixed(2)} N) is still saved.`
                  : 'Nothing was overwritten — your previous calibration values are still saved.'}
              </p>
            </div>
          </div>

          <div className="md-sd-tips">
            <h4>Quick tips before retrying</h4>
            <ul>
              <li>
                Keep pedaling until the screen switches to{' '}
                <strong>STOP PEDALING &amp; COAST</strong>.
              </li>
              <li>During coastdown, keep your feet still and don&apos;t touch the brakes.</li>
              <li>Keep your device awake and within a few feet of the roller.</li>
            </ul>
          </div>

          <div className="md-sd-actions">
            <button
              type="button"
              className="md-btn md-btn-filled md-btn-primary-full"
              disabled={busy}
              onClick={onClearResult}
            >
              <ReplayIcon size={18} />
              Try again
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
