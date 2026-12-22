import { useEffect, useState } from 'react';
import {
  FecCalibrationProgress,
  FecCalibrationResponse,
  FecIrtSettings,
  FecMagCal,
  SpinDownUiStage,
} from '../ant/irtProtocol';
import { mpsToDisplaySpeed, SpeedUnit } from '../ant/speedUnits';
import {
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
  unsupportedReason?: string;
  canSpinDownMagOn?: boolean;
  canSkipWarmup?: boolean;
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
}

const DEFAULT_TARGET_SPEED_MPS = 11.18;
const DEFAULT_WARMUP_SPEED_MPS = 6.71; // ~15.0 mph / 24.1 kph
const COAST_STOP_SPEED_MPS = 2.0; // ~4.5 mph / 7.2 kph
export const DEFAULT_MAG_OFF_TARGET_MS = 5720;
export const DEFAULT_MAG_ON_TARGET_MS = MAG_LARGE_TARGET_TIME_MAG_ON_MS;
const MIN_ETA_SPEED_MPS = 1.0; // Avoid inflated countdowns when barely rolling/stopped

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

export function SpinDownCalibrationCard({
  connected,
  busy,
  unsupportedReason,
  canSpinDownMagOn = true,
  canSkipWarmup = true,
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
}: SpinDownCalibrationCardProps) {
  const [selectedMode, setSelectedMode] = useState<SpinDownMode>('mag_off');
  const [coastElapsedS, setCoastElapsedS] = useState(0);

  // If Mag-ON becomes unavailable (e.g. switching to plain FTMS), fall back to Mag-OFF
  useEffect(() => {
    if (!canSpinDownMagOn && selectedMode === 'mag_on') {
      setSelectedMode('mag_off');
    }
  }, [canSpinDownMagOn, selectedMode]);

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

  const isActive =
    stage === 'starting' || stage === 'warmup' || stage === 'accel' || stage === 'coast';
  const isResult = stage === 'passed' || stage === 'failed';
  const isUnsupported = Boolean(unsupportedReason);
  const rawSelectedMode: SpinDownMode =
    !canSpinDownMagOn && selectedMode === 'mag_on' ? 'mag_off' : selectedMode;
  const effectiveMode: SpinDownMode =
    isActive || isResult ? (activeMode ?? rawSelectedMode) : rawSelectedMode;
  const isMagOn = effectiveMode === 'mag_on';
  const effectiveSkipWarmup = canSkipWarmup && skipWarmup;

  const targetSpeedMps =
    progress?.targetSpeedMps ??
    (targetSpeedRangeKmh
      ? (targetSpeedRangeKmh.low + targetSpeedRangeKmh.high) / 2 / 3.6
      : DEFAULT_TARGET_SPEED_MPS);
  const effectiveMagnetType: MagnetType = magnetType ?? fecMagCal?.magnetType ?? 'large';
  const defaultMagOnTargetMs =
    effectiveMagnetType === 'small' ? MAG_SMALL_TARGET_TIME_MAG_ON_MS : DEFAULT_MAG_ON_TARGET_MS;
  const targetSpinDownMs =
    progress?.targetSpinDownTimeMs ??
    (isMagOn ? defaultMagOnTargetMs : DEFAULT_MAG_OFF_TARGET_MS);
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
  const stopSpeedLabel = formatSpinDownSpeed(COAST_STOP_SPEED_MPS, speedUnit);

  const stepStatuses = getStepStatuses(stage);
  const steps = [
    { key: 'warmup', label: 'Warm up', status: stepStatuses[0] },
    { key: 'accel', label: 'Speed up', status: stepStatuses[1] },
    { key: 'coast', label: 'Coast', status: stepStatuses[2] },
    { key: 'done', label: 'Done', status: stepStatuses[3] },
  ] as const;

  const statusChip = (() => {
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
    if (rawSelectedMode === 'mag_on' && canSpinDownMagOn) {
      void onStartMagOnKGap({ skipWarmup: effectiveSkipWarmup }).catch(() => {});
    } else {
      void onStartMagOff({ skipWarmup: effectiveSkipWarmup }).catch(() => {});
    }
  };

  const handleNextMagStrength = () => {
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

  const renderCancelButton = () => (
    <div className="md-sd-actions">
      <button
        type="button"
        className="md-btn md-sd-cancel-btn"
        disabled={!connected || busy}
        onClick={() => void onAbort().catch(() => {})}
      >
        <StopIcon size={16} />
        Cancel test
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

      {stage === 'idle' && (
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
                <span>~5 min</span>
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
                    <span>~5 min</span>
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
                  <div className="md-sd-step-preview-title">Warm up (~5 min)</div>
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
                  <div className="md-sd-step-preview-title">Coast to a stop</div>
                  <div className="md-sd-step-preview-desc">
                    Feet still, no brakes. Saves automatically.
                  </div>
                </div>
              </div>
            </div>

            <div className="md-sd-actions">
              <button
                type="button"
                className="md-btn md-btn-filled lg md-btn-primary-full"
                disabled={!connected || busy || isUnsupported}
                onClick={handleStart}
              >
                <PlayIcon size={18} />
                {selectedMode === 'mag_on'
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

      {stage === 'starting' && (
        <div className="md-stack" style={{ gap: 16 }}>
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
          {renderStepper()}
          <div className="md-sd-hero warmup">
            <div className="md-sd-hero-top">
              <span className="md-sd-hero-pill">
                <span className="md-pulse-dot" aria-hidden="true" />
                {hasDetailedTelemetry ? 'Step 1 of 3 · Warming up' : 'Warming up & Accelerating'}
              </span>
              {hasDetailedTelemetry ? (
                <span className="tabular" style={{ fontSize: '0.78rem', fontWeight: 500 }}>
                  {speedUnit === 'mph' ? '1.25 mi total' : '2.01 km total'}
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
                    Pedal steadily (~5 min warmup around <strong>{warmupSpeedLabel}</strong>), then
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
                {isMagOn
                  ? 'The magnet is engaging automatically — hold your feet still and let the rollers slow down on their own. '
                  : 'Hold your feet still and let the rollers slow down on their own. '}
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

      {stage === 'passed' && response && (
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

      {stage === 'failed' && (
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
