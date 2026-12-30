import { ChangeEvent, DragEvent, useRef, useState } from 'react';
import {
  BikePowerTelemetry,
  IrtExtraInfo,
  SERVO_LIMITS,
  TrainerTelemetry,
} from '../ant/irtProtocol';
import { ActiveDevice, DeviceConnectionState } from '../hooks/useAntDevice';
import type {
  CalibrationAnalyzeResponse,
  FirmwareRecommendedSettings,
} from '../cloud/cloudTypes';
import {
  CalibrationProtocol,
  CalibrationStep,
  MPS_TO_MPH,
  PHASE_LABELS,
  formatDurationMmSs,
  formatStepSummary,
} from '../calibration/protocols';
import { FTP_MAX_W, FTP_MIN_W } from '../calibration/workoutStorage';
import {
  getCurrentStep,
  getEffectiveTargetPowerW,
  getNextStep,
  getStepRemainingSec,
} from '../calibration/calibrationSession';
import {
  CalibrationSessionController,
  EMPTY_CALIBRATION_PROTOCOL,
  getCalibrationBleReadiness,
  protocolUsesServo,
  resolveNoServoAutoSwitch,
} from '../hooks/useCalibrationSession';
import { RideView, RideViewProps } from './RideView';
import {
  CheckIcon,
  DeleteIcon,
  DownloadIcon,
  InfoIcon,
  PauseIcon,
  PlayIcon,
  ReplayIcon,
  ScienceIcon,
  ShareIcon,
  SkipNextIcon,
  StopIcon,
  UploadIcon,
  WarningIcon,
} from './m3/Icons';
import { MdSwitch } from './m3/MdSwitch';

export {
  getCalibrationBleReadiness,
  protocolUsesServo,
  resolveNoServoAutoSwitch,
};
export type { CalibrationBleReadiness } from '../hooks/useCalibrationSession';

function formatClock(totalSeconds: number): string {
  const sec = Math.max(0, Math.ceil(totalSeconds));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatElapsed(totalSeconds: number): string {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatGradePct(gradePct: number): string {
  const sign = gradePct > 0 ? '+' : '';
  return `${sign}${gradePct.toFixed(1)}%`;
}

function formatBasicPct(basicPct: number): string {
  return Number.isInteger(basicPct) ? `${basicPct}%` : `${basicPct.toFixed(1)}%`;
}

export function formatCalibrationHeroTargetLabel(params: {
  step: CalibrationStep | null;
  canMoveServo: boolean;
  effectiveTargetPowerW: number | null;
  isErgRamp: boolean;
}): string {
  const { step, canMoveServo, effectiveTargetPowerW, isErgRamp } = params;
  if (!step) return '';
  if (step.targetPowerW !== undefined && effectiveTargetPowerW !== null) {
    if (isErgRamp && step.targetPowerEndW !== undefined) {
      return `ERG TARGET ${effectiveTargetPowerW} W (${Math.round(step.targetPowerW)}→${Math.round(step.targetPowerEndW)} W)`;
    }
    return `ERG TARGET ${effectiveTargetPowerW} W`;
  }
  if (step.targetGradePct !== undefined) {
    return `SIM GRADE ${formatGradePct(step.targetGradePct)}`;
  }
  if (step.targetBasicPct !== undefined) {
    return `BASIC RES ${formatBasicPct(step.targetBasicPct)}`;
  }
  const targetServo = step.targetServo ?? SERVO_LIMITS.PARKED_OFF;
  if (!canMoveServo && targetServo === SERVO_LIMITS.PARKED_OFF) {
    return 'MAGNET PARKED (0 W)';
  }
  return `TARGET SERVO ${targetServo}`;
}

export interface StepDisplayDetails {
  durationLabel: string | null;
  targetKind: string;
  targetValue: string;
  speedTarget: string | null;
  cadenceTarget: string | null;
  description: string;
}

export function getStepDisplayDetails(
  step: CalibrationStep,
  opts?: {
    canMoveServo?: boolean;
    remainingSec?: number | null;
    effectiveTargetPowerW?: number | null;
  },
): StepDisplayDetails {
  const canMoveServo = opts?.canMoveServo ?? true;

  let durationLabel: string | null = null;
  if (opts?.remainingSec !== undefined) {
    durationLabel = opts.remainingSec !== null ? formatClock(opts.remainingSec) : null;
  } else if (step.durationSec !== undefined) {
    durationLabel = formatDurationMmSs(step.durationSec);
  }

  let targetKind = 'Target';
  let targetValue = '—';
  if (step.targetPowerW !== undefined) {
    targetKind = 'ERG';
    const startW = Math.round(step.targetPowerW);
    const hasRamp =
      step.targetPowerEndW !== undefined && Math.round(step.targetPowerEndW) !== startW;
    if (hasRamp && step.targetPowerEndW !== undefined) {
      const endW = Math.round(step.targetPowerEndW);
      if (opts?.effectiveTargetPowerW !== undefined && opts.effectiveTargetPowerW !== null) {
        targetValue = `${Math.round(opts.effectiveTargetPowerW)} W (${startW}→${endW})`;
      } else {
        targetValue = `${startW}→${endW} W`;
      }
    } else {
      targetValue = `${Math.round(opts?.effectiveTargetPowerW ?? startW)} W`;
    }
  } else if (step.targetGradePct !== undefined) {
    targetKind = 'Grade';
    targetValue = formatGradePct(step.targetGradePct);
  } else if (step.targetBasicPct !== undefined) {
    targetKind = 'Basic';
    targetValue = formatBasicPct(step.targetBasicPct);
  } else {
    const targetServo = step.targetServo ?? SERVO_LIMITS.PARKED_OFF;
    if (!canMoveServo && targetServo === SERVO_LIMITS.PARKED_OFF) {
      targetKind = 'Target';
      targetValue = 'Parked (0 W)';
    } else {
      targetKind = 'Servo';
      targetValue = String(Math.round(targetServo));
    }
  }

  let speedTarget: string | null = null;
  if (step.phase === 'spinup' && step.targetMinSpeedMph !== undefined) {
    speedTarget = `≥ ${step.targetMinSpeedMph} mph`;
  } else if (step.phase === 'coastdown' && step.targetMaxSpeedMph !== undefined) {
    speedTarget = `≤ ${step.targetMaxSpeedMph} mph`;
  } else if (step.targetSpeedMph !== undefined && step.speedToleranceMph !== undefined) {
    speedTarget = `${step.targetSpeedMph} ± ${step.speedToleranceMph} mph`;
  } else if (step.targetSpeedMph !== undefined) {
    speedTarget = `${step.targetSpeedMph} mph`;
  }

  const cadenceTarget =
    step.targetCadenceRpm !== undefined ? `${Math.round(step.targetCadenceRpm)} rpm` : null;

  return {
    durationLabel,
    targetKind,
    targetValue,
    speedTarget,
    cadenceTarget,
    description: step.instruction,
  };
}

export interface CalibrationLabViewProps {
  calibration: CalibrationSessionController;
  rideViewProps: Omit<RideViewProps, 'headerBanner'>;
  transportMode?: 'ant' | 'ble';
  canMoveServo?: boolean;
  hasExtraInfo?: boolean;
  canReadWriteSettings?: boolean;
  activeDevice: ActiveDevice | null;
  connectionState: DeviceConnectionState;
  powerMeterDevice: ActiveDevice | null;
  powerMeterConnectionState: DeviceConnectionState;
  powerMeterTelemetry: BikePowerTelemetry | null;
  busy: boolean;
  screenAwake?: boolean;
  recording?: boolean;
  extraInfo: IrtExtraInfo | null;
  telemetry: TrainerTelemetry;
  onStopRecording?: () => Promise<void>;
  onRequestBleControl?: () => void;
  hasWritePowerAdjust?: boolean;
  cloudConfigured?: boolean;
  cloudBusy?: boolean;
  cloudCalResult?: CalibrationAnalyzeResponse | null;
  cloudCalError?: string | null;
  onAnalyzeCloud?: () => Promise<unknown>;
  onApplyCloudSettings?: (settings: FirmwareRecommendedSettings) => Promise<void>;
}

export function CalibrationLabView({
  calibration,
  rideViewProps,
  transportMode = 'ant',
  canMoveServo = true,
  hasExtraInfo = true,
  canReadWriteSettings = true,
  activeDevice,
  connectionState,
  powerMeterDevice,
  powerMeterConnectionState,
  powerMeterTelemetry,
  busy,
  screenAwake = false,
  recording = false,
  extraInfo,
  telemetry,
  onStopRecording,
  onRequestBleControl,
  hasWritePowerAdjust = false,
  cloudConfigured = false,
  cloudBusy = false,
  cloudCalResult = null,
  cloudCalError = null,
  onAnalyzeCloud,
  onApplyCloudSettings,
}: CalibrationLabViewProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const {
    loadingShipped,
    shippedLoadError,
    fetchShippedCatalog,
    ftpInput,
    handleFtpInputChange,
    handleFtpInputBlur,
    importError,
    customHydrationErrors,
    allProtocols,
    selectedProtocol,
    handleSelectProtocol,
    handleImportFile,
    handleDeleteCustomWorkout,
    handleExportJson,
    voiceCues,
    setVoiceCues,
    disableRollerPm,
    setDisableRollerPm,
    autoRecordAntLog,
    setAutoRecordAntLog,
    preparingSession,
    servoError,
    activeCueText,
    session,
    isSessionActive,
    isUiLocked,
    bleReadiness,
    canShareCsv,
    disableRollerPowerMeterNow,
    handleStart,
    handlePauseResume,
    handleNext,
    handleSkip,
    handleRepeat,
    handleAbort,
    handleDownloadCsv,
    handleShareCsv,
  } = calibration;

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    void handleImportFile(file).finally(() => {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    });
  };

  const handleGridDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (isUiLocked) return;
    e.preventDefault();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleGridDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  };

  const handleGridDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (isUiLocked) return;
    const file = e.dataTransfer.files?.[0] ?? null;
    void handleImportFile(file);
  };

  const isBle = transportMode === 'ble';
  const trainerConnected = Boolean(activeDevice && connectionState === 'connected');
  const pmConnected = Boolean(powerMeterDevice && powerMeterConnectionState === 'connected');
  const selectedUsesServo = Boolean(selectedProtocol && protocolUsesServo(selectedProtocol));
  const startBlockedByTransport = !canMoveServo && selectedUsesServo;

  const activeProtocol: CalibrationProtocol =
    isSessionActive || session.samples.length > 0
      ? session.protocol
      : (selectedProtocol ?? EMPTY_CALIBRATION_PROTOCOL);
  const currentStep = getCurrentStep(session);
  const nextStepObj = getNextStep(session);
  const remainingSec = getStepRemainingSec(session);

  const effectiveTargetPowerW = currentStep
    ? getEffectiveTargetPowerW(currentStep, session.stepElapsedSec)
    : null;

  const liveSpeedMph = telemetry.speedMps !== undefined ? telemetry.speedMps * MPS_TO_MPH : null;

  const isCountdownSoon =
    session.status === 'running' &&
    remainingSec !== null &&
    remainingSec > 0 &&
    remainingSec <= 10;

  const speedBandStatus = (() => {
    if (!currentStep || liveSpeedMph === null) return null;
    if (currentStep.targetSpeedMph !== undefined && currentStep.speedToleranceMph !== undefined) {
      const low = currentStep.targetSpeedMph - currentStep.speedToleranceMph;
      const high = currentStep.targetSpeedMph + currentStep.speedToleranceMph;
      if (liveSpeedMph < low) return 'low';
      if (liveSpeedMph > high) return 'high';
      return 'in';
    }
    if (currentStep.targetMinSpeedMph !== undefined) {
      return liveSpeedMph >= currentStep.targetMinSpeedMph ? 'in' : 'low';
    }
    if (currentStep.targetMaxSpeedMph !== undefined) {
      return liveSpeedMph <= currentStep.targetMaxSpeedMph ? 'in' : 'high';
    }
    return null;
  })();

  const powerBandStatus = (() => {
    if (!currentStep || effectiveTargetPowerW === null) return null;
    const liveWatts =
      pmConnected && powerMeterTelemetry?.instantPowerW !== undefined
        ? powerMeterTelemetry.instantPowerW
        : telemetry.instantPowerW;
    if (liveWatts === undefined) return null;
    const tol = currentStep.powerToleranceW ?? 15;
    const low = effectiveTargetPowerW - tol;
    const high = effectiveTargetPowerW + tol;
    if (liveWatts < low) return 'low';
    if (liveWatts > high) return 'high';
    return 'in';
  })();

  const currentDetails = currentStep
    ? getStepDisplayDetails(currentStep, {
        canMoveServo,
        remainingSec,
        effectiveTargetPowerW,
      })
    : null;
  const nextDetails = nextStepObj
    ? getStepDisplayDetails(nextStepObj, { canMoveServo })
    : null;

  const totalSteps = activeProtocol.steps.length;
  const progressPct =
    session.status === 'completed'
      ? 100
      : totalSteps > 0
        ? Math.round(((session.stepIndex + (isSessionActive ? 0.5 : 0)) / totalSteps) * 100)
        : 0;

  const heroPhaseClass =
    session.status === 'completed'
      ? 'phase-done'
      : session.status === 'aborted'
        ? 'phase-aborted'
        : session.status === 'paused'
          ? 'phase-paused'
          : currentStep
            ? `phase-${currentStep.phase}`
            : '';

  const workoutBannerCard = (
    <section className="md-card md-cal-session-card">
      <div className="md-card-header">
        <div className="md-card-title-group">
          <h2>{activeProtocol.name}</h2>
          <span className="md-chip">
            Step {totalSteps > 0 ? Math.min(session.stepIndex + 1, totalSteps) : 0} / {totalSteps}
          </span>
          <span className="md-chip">Elapsed {formatElapsed(session.elapsedSec)}</span>
          <span className="md-chip">{session.samples.length.toLocaleString()} rows</span>
        </div>
        <span
          className={`md-chip ${
            session.status === 'running'
              ? 'ok'
              : session.status === 'paused'
                ? 'warn'
                : session.status === 'aborted'
                  ? 'danger'
                  : ''
          }`}
        >
          {session.status.toUpperCase()}
        </span>
      </div>

      <div
        className="md-progress-track"
        role="progressbar"
        aria-valuenow={progressPct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="md-progress-fill" style={{ width: `${progressPct}%` }} />
      </div>

      <div className={`md-cal-hero ${heroPhaseClass}`}>
        {session.status === 'completed' ? (
          <>
            <div className="md-cal-hero-phase">
              PROTOCOL COMPLETE · MAGNET PARKED ({canMoveServo ? '2000' : '0 W'})
            </div>
            <div className="md-cal-hero-description">DONE! READY TO EXPORT CSV</div>
            <div className="md-cal-hero-sub">
              {session.completedSteps} completed · {session.skippedSteps} skipped ·{' '}
              {session.samples.length.toLocaleString()} synchronized samples recorded
            </div>
          </>
        ) : session.status === 'aborted' ? (
          <>
            <div className="md-cal-hero-phase">
              SESSION ABORTED · MAGNET PARKED ({canMoveServo ? '2000' : '0 W'})
            </div>
            <div className="md-cal-hero-description">PARTIAL DATA PRESERVED</div>
            <div className="md-cal-hero-sub">
              {session.samples.length.toLocaleString()} samples captured — you can still download
              the CSV or start again.
            </div>
          </>
        ) : currentStep && currentDetails ? (
          <>
            <div className="md-cal-hero-phase">
              {session.status === 'paused' ? 'PAUSED · ' : ''}
              {PHASE_LABELS[currentStep.phase]} · {currentStep.title}
            </div>

            <div className="md-cal-step-metrics">
              {currentDetails.durationLabel !== null && (
                <div className="md-cal-step-stat">
                  <span className="md-cal-step-stat-label">Duration</span>
                  <span className="md-cal-step-stat-value md-cal-mono">
                    {currentDetails.durationLabel}
                  </span>
                </div>
              )}

              <div
                className={`md-cal-step-stat ${
                  powerBandStatus === 'in'
                    ? 'band-ok'
                    : powerBandStatus === 'low' || powerBandStatus === 'high'
                      ? 'band-warn'
                      : ''
                }`}
              >
                <span className="md-cal-step-stat-label">Target · {currentDetails.targetKind}</span>
                <span className="md-cal-step-stat-value md-cal-mono">
                  {currentDetails.targetValue}
                </span>
                {powerBandStatus !== null && (
                  <span className="md-cal-step-stat-hint">
                    {powerBandStatus === 'in'
                      ? 'On target'
                      : powerBandStatus === 'low'
                        ? 'Push harder ↑'
                        : 'Ease off ↓'}
                  </span>
                )}
              </div>

              {currentDetails.speedTarget !== null && (
                <div
                  className={`md-cal-step-stat ${
                    speedBandStatus === 'in'
                      ? 'band-ok'
                      : speedBandStatus === 'low' || speedBandStatus === 'high'
                        ? 'band-warn'
                        : ''
                  }`}
                >
                  <span className="md-cal-step-stat-label">Speed Target</span>
                  <span className="md-cal-step-stat-value md-cal-mono">
                    {currentDetails.speedTarget}
                  </span>
                  {speedBandStatus !== null && (
                    <span className="md-cal-step-stat-hint">
                      {speedBandStatus === 'in'
                        ? 'On target'
                        : speedBandStatus === 'low'
                          ? 'Speed up ↑'
                          : 'Ease off ↓'}
                    </span>
                  )}
                </div>
              )}

              {currentDetails.cadenceTarget !== null && (
                <div className="md-cal-step-stat">
                  <span className="md-cal-step-stat-label">Cadence Target</span>
                  <span className="md-cal-step-stat-value md-cal-mono">
                    {currentDetails.cadenceTarget}
                  </span>
                </div>
              )}
            </div>

            <div className="md-cal-hero-description">{currentDetails.description}</div>

            {activeCueText && (
              <div className="md-cal-hero-cue" role="status" aria-live="polite">
                {activeCueText}
              </div>
            )}

            {/* Always-Visible "Up Next" Preview Strip (same structured fields, no description) */}
            <div className={`md-cal-upnext ${isCountdownSoon ? 'countdown-soon' : ''}`}>
              {nextStepObj && nextDetails ? (
                <>
                  <div className="md-cal-upnext-leading">
                    <span className="md-cal-upnext-label">
                      {isCountdownSoon && remainingSec !== null
                        ? `UP NEXT IN ${formatClock(remainingSec)}`
                        : 'UP NEXT'}
                    </span>
                    <span className={`md-cal-upnext-pill phase-${nextStepObj.phase}`}>
                      {PHASE_LABELS[nextStepObj.phase]}
                    </span>
                  </div>

                  <div className="md-cal-upnext-metrics">
                    {nextDetails.durationLabel !== null && (
                      <div className="md-cal-upnext-stat">
                        <span className="md-cal-upnext-stat-label">Duration</span>
                        <span className="md-cal-upnext-stat-value md-cal-mono">
                          {nextDetails.durationLabel}
                        </span>
                      </div>
                    )}

                    <div className="md-cal-upnext-stat">
                      <span className="md-cal-upnext-stat-label">{nextDetails.targetKind}</span>
                      <span className="md-cal-upnext-stat-value md-cal-mono">
                        {nextDetails.targetValue}
                      </span>
                    </div>

                    {nextDetails.speedTarget !== null && (
                      <div className="md-cal-upnext-stat">
                        <span className="md-cal-upnext-stat-label">Speed</span>
                        <span className="md-cal-upnext-stat-value md-cal-mono">
                          {nextDetails.speedTarget}
                        </span>
                      </div>
                    )}

                    {nextDetails.cadenceTarget !== null && (
                      <div className="md-cal-upnext-stat">
                        <span className="md-cal-upnext-stat-label">Cadence</span>
                        <span className="md-cal-upnext-stat-value md-cal-mono">
                          {nextDetails.cadenceTarget}
                        </span>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="md-cal-upnext-leading">
                    <span className="md-cal-upnext-label">
                      {isCountdownSoon && remainingSec !== null
                        ? `FINISH IN ${formatClock(remainingSec)}`
                        : 'UP NEXT · FINISH'}
                    </span>
                    <span className="md-cal-upnext-pill phase-done">FINISH</span>
                  </div>
                  <div className="md-cal-upnext-metrics">
                    <div className="md-cal-upnext-stat">
                      <span className="md-cal-upnext-stat-label">Target</span>
                      <span className="md-cal-upnext-stat-value md-cal-mono">
                        Parked ({canMoveServo ? '2000' : '0 W'})
                      </span>
                    </div>
                  </div>
                </>
              )}
            </div>
          </>
        ) : null}
      </div>

      {startBlockedByTransport && !isSessionActive && (
        <div className="md-banner warn" role="status">
          <span className="md-banner-icon">
            <WarningIcon size={18} />
          </span>
          <span>
            <strong>ANT+ USB or IRT Admin BLE required:</strong> This protocol uses direct servo
            positioning and cannot run over plain BLE FTMS. Select an ERG, Simulation, or Basic
            Resistance workout above, or connect via ANT+ USB / IRT Admin BLE.
          </span>
        </div>
      )}

      {/* Session Control Buttons */}
      <div className="md-cal-controls">
        {!isSessionActive ? (
          <button
            type="button"
            className="md-btn md-btn-filled lg md-cal-start-btn"
            onClick={() => void handleStart()}
            disabled={
              busy ||
              preparingSession ||
              startBlockedByTransport ||
              bleReadiness.startBlockedByBleControl ||
              !selectedProtocol ||
              selectedProtocol.steps.length === 0
            }
          >
            <PlayIcon size={20} />
            <span className="md-cal-start-btn-label">
              {preparingSession
                ? 'Preparing Roller…'
                : !selectedProtocol
                  ? loadingShipped
                    ? 'Loading Workouts…'
                    : 'No Workout Selected'
                  : session.status === 'completed' || session.status === 'aborted'
                    ? `Restart ${selectedProtocol.shortName}`
                    : `Start ${selectedProtocol.shortName}`}
            </span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className="md-btn md-btn-filled lg md-cal-primary-action"
              onClick={handlePauseResume}
            >
              {session.status === 'running' ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
              {session.status === 'running' ? 'Pause' : 'Resume'}
            </button>
            <button
              type="button"
              className="md-btn md-btn-tonal lg md-cal-secondary-action"
              onClick={handleNext}
            >
              <SkipNextIcon size={20} />
              Next Step
            </button>
            <button type="button" className="md-btn md-btn-outlined lg" onClick={handleSkip}>
              Skip Step
            </button>
            <button type="button" className="md-btn md-btn-outlined lg" onClick={handleRepeat}>
              <ReplayIcon size={18} />
              Repeat Step
            </button>
            <button type="button" className="md-btn md-btn-danger lg" onClick={handleAbort}>
              <StopIcon size={18} />
              Abort
            </button>
          </>
        )}

        {session.samples.length > 0 && canShareCsv && (
          <button
            type="button"
            className="md-btn md-btn-filled lg"
            onClick={() => void handleShareCsv()}
          >
            <ShareIcon size={18} />
            Share CSV ({session.samples.length.toLocaleString()})
          </button>
        )}

        {session.samples.length > 0 && (
          <button type="button" className="md-btn md-btn-tonal lg" onClick={handleDownloadCsv}>
            <DownloadIcon size={18} />
            Download CSV ({session.samples.length.toLocaleString()})
          </button>
        )}

        {!isSessionActive && recording && onStopRecording && (
          <button
            type="button"
            className="md-btn md-btn-outlined lg"
            onClick={() => void onStopRecording()}
          >
            <DownloadIcon size={18} />
            Stop &amp; Save {isBle ? 'BLE' : 'ANT+'} Log (.jsonl)
          </button>
        )}
      </div>
    </section>
  );

  return (
    <div className="md-stack">
      {/* Connection Readiness & Status */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <ScienceIcon size={22} />
            </span>
            <h2>Calibration Readiness</h2>
            <span
              className={`md-chip ${
                trainerConnected
                  ? isBle
                    ? bleReadiness.chipTone
                    : 'ok'
                  : connectionState === 'searching'
                    ? 'warn'
                    : 'danger'
              }`}
            >
              Trainer:{' '}
              {trainerConnected
                ? isBle
                  ? bleReadiness.chipLabel
                  : `Connected (ID ${activeDevice?.deviceId || 'Any'})`
                : connectionState === 'searching'
                  ? 'Searching…'
                  : 'Disconnected'}
            </span>
            {(hasExtraInfo || pmConnected) && (
              <span className={`md-chip ${pmConnected ? 'tertiary' : 'warn'}`}>
                Reference PM:{' '}
                {pmConnected
                  ? `Connected${powerMeterTelemetry?.instantPowerW !== undefined ? ` · ${powerMeterTelemetry.instantPowerW} W` : ''}`
                  : powerMeterConnectionState === 'searching'
                    ? 'Searching…'
                    : 'Not Connected'}
              </span>
            )}
            {hasExtraInfo && trainerConnected && extraInfo && (
              <span className={`md-chip ${extraInfo.powerMeterConnected ? 'warn' : 'ok'}`}>
                Roller PM:{' '}
                {extraInfo.powerMeterConnected ? 'Pass-Through ON' : 'Standalone (Disabled)'}
              </span>
            )}
            {screenAwake && <span className="md-chip ok">Screen Awake</span>}
            {recording && (
              <span className="md-chip ok">{isBle ? 'BLE Log Active' : 'ANT+ Log Active'}</span>
            )}
          </div>

          <div className="md-row">
            {canReadWriteSettings && (
              <MdSwitch
                checked={disableRollerPm}
                disabled={isUiLocked}
                onChange={setDisableRollerPm}
                label="Standalone Roller (Disable Roller PM)"
                title="Automatically writes Page 0xF3 PM=0xFFFF (RAM-only) on Start so roller_watts reports standalone model power instead of echoing the external power meter, and restores pairing when done"
              />
            )}
            <MdSwitch
              checked={autoRecordAntLog}
              disabled={isUiLocked}
              onChange={setAutoRecordAntLog}
              label="Auto-Record .jsonl"
              title={
                isBle
                  ? 'Automatically start BLE GATT JSONL log & step marker recording on Start'
                  : 'Automatically start ANT+ JSONL packet & Page 0xF4 boot diagnostic recording on Start'
              }
            />
            <MdSwitch
              checked={voiceCues}
              onChange={setVoiceCues}
              label="Voice Cues"
              title="Speak step transitions, timed workout cues, and 5 s heads-up notices aloud"
            />
            {canShareCsv && (
              <button
                type="button"
                className="md-btn md-btn-filled sm"
                onClick={() => void handleShareCsv()}
                disabled={session.samples.length === 0}
                title="Share CSV via Android/mobile Share Sheet (Google Drive, Syncthing, email, etc.)"
              >
                <ShareIcon size={16} />
                Share CSV
              </button>
            )}
            <button
              type="button"
              className="md-btn md-btn-tonal sm"
              onClick={handleDownloadCsv}
              disabled={session.samples.length === 0}
              title="Export collected synchronized calibration telemetry as CSV"
            >
              <DownloadIcon size={16} />
              Download CSV ({session.samples.length.toLocaleString()})
            </button>
          </div>
        </div>

        {isBle && pmConnected && !canReadWriteSettings && (
          <div className="md-banner info" role="status">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <span>
              <strong>App-side comparison only:</strong> Ensure your roller isn&apos;t also paired
              to this power meter over ANT+ during standalone accuracy sweeps.
            </span>
          </div>
        )}

        {hasExtraInfo && !pmConnected && (
          <div className="md-banner warn">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              Reference Power Meter is not connected. You can still run any protocol, but{' '}
              <code>pm_watts</code> and <code>pm_cadence</code> will be blank in the exported CSV.
              Pair an external ANT+ Bike Power meter in <strong>Scan &amp; Connect</strong> for
              model fitting.
            </span>
          </div>
        )}

        {hasExtraInfo && trainerConnected && extraInfo?.powerMeterConnected && (
          <div className="md-banner warn">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              <strong>Roller PM Pass-Through is ON:</strong> The roller is currently paired to an
              external ANT+ power meter, so <code>roller_watts</code> echoes the power meter instead
              of the standalone model.{' '}
              {disableRollerPm
                ? 'This will be disabled automatically (RAM-only 0xFFFF) when you click Start.'
                : 'Enable "Standalone Roller" above or disable it now to measure standalone accuracy.'}
            </span>
            {hasWritePowerAdjust && !isSessionActive && (
              <button
                type="button"
                className="md-btn md-btn-outlined sm"
                disabled={busy || preparingSession}
                onClick={() => void disableRollerPowerMeterNow()}
              >
                Disable Roller PM Now
              </button>
            )}
          </div>
        )}

        {selectedProtocol?.defaults?.autoRecordAntLog && !recording && !autoRecordAntLog && (
          <div className="md-banner info">
            <span className="md-banner-icon">
              <ScienceIcon size={18} />
            </span>
            <span>
              <strong>Logging Tip:</strong> Enable <strong>Auto-Record .jsonl</strong> above (or{' '}
              <strong>{isBle ? 'Record BLE Log' : 'Record ANT+ Log'}</strong> in the top bar) so{' '}
              {isBle ? (
                <>BLE GATT events and step markers</>
              ) : (
                <>
                  Page <code>0xF4</code> boot diagnostics and step markers
                </>
              )}{' '}
              are saved alongside the 4 Hz CSV.
            </span>
          </div>
        )}

        {bleReadiness.bleCpsReadOnly && (
          <div className="md-banner info" role="status">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <span>
              Connected to pre-v2.2.0 E-Motion (CPS read-only). Update firmware to v2.2.0+ for BLE
              FTMS workout &amp; resistance control.
            </span>
          </div>
        )}

        {bleReadiness.bleControlLost && (
          <div className="md-banner warn" role="status">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              BLE FTMS control is not granted. Request control before starting a workout so
              resistance commands succeed.
            </span>
            {onRequestBleControl && (
              <div className="md-banner-actions">
                <button
                  type="button"
                  className="md-btn md-btn-filled sm"
                  disabled={busy}
                  onClick={() => onRequestBleControl()}
                >
                  Request Control
                </button>
              </div>
            )}
          </div>
        )}

        {!trainerConnected && (
          <div className="md-banner warn">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              Trainer is not connected. Automatic {canMoveServo ? 'servo/' : ''}ERG/grade commands
              will be skipped until you connect a roller in{' '}
              <strong>{isBle ? 'the Connection Card above' : 'Scan & Connect'}</strong>.
            </span>
          </div>
        )}

        {servoError && (
          <div className="md-banner error" role="alert">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>{servoError}</span>
          </div>
        )}

        {cloudConfigured && onAnalyzeCloud && (
          <div className="md-cloud-cal-lab-bar">
            <div className="md-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div className="md-muted">
                <strong>Cloud Phase 12 Calibration</strong> — run coastdown/eddy fit on the backend
              </div>
              <button
                type="button"
                className="md-btn md-btn-tonal sm"
                disabled={cloudBusy}
                onClick={() => void onAnalyzeCloud()}
              >
                <ScienceIcon size={16} />
                {cloudBusy ? 'Analyzing…' : 'Analyze on Cloud (Phase 12)'}
              </button>
            </div>
            {cloudCalError && (
              <div className="md-banner error" role="alert" style={{ marginTop: 8 }}>
                <span className="md-banner-icon">
                  <WarningIcon size={16} />
                </span>
                <span>{cloudCalError}</span>
              </div>
            )}
            {cloudCalResult && (
              <div className="md-cloud-cal-result" style={{ marginTop: 8 }}>
                <div className="md-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <span className="mono md-cloud-cal-values">
                    drag={cloudCalResult.recommended_settings.drag ?? '—'} · rr=
                    {cloudCalResult.recommended_settings.rr ?? '—'} · gap_offset=
                    {cloudCalResult.recommended_settings.gap_offset ?? '—'} · k_gap=
                    {cloudCalResult.recommended_settings.k_gap ?? '—'}
                  </span>
                  {canReadWriteSettings &&
                    onApplyCloudSettings &&
                    (cloudCalResult.recommended_settings.drag != null ||
                      cloudCalResult.recommended_settings.rr != null) && (
                      <button
                        type="button"
                        className="md-btn md-btn-filled sm"
                        disabled={!trainerConnected || busy}
                        onClick={() =>
                          void onApplyCloudSettings(cloudCalResult.recommended_settings)
                        }
                      >
                        <CheckIcon size={15} />
                        Apply Drag/RR
                      </button>
                    )}
                </div>
                {cloudCalResult.warnings.length > 0 && (
                  <div className="md-muted">Warnings: {cloudCalResult.warnings.join(' · ')}</div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Protocol & Workout Selector Cards */}
      <section className="md-card">
        <div className="md-card-header">
          <div>
            <h2>1. Select Workout / Calibration Protocol</h2>
            <span className="md-muted">
              {isSessionActive
                ? 'Workout locked while session is active — Abort to switch.'
                : preparingSession
                  ? 'Preparing roller…'
                  : 'Choose a shipped suite or import .json, .zwo, .mrc, or .erg files (drag & drop supported).'}
            </span>
          </div>

          <div className="md-workout-toolbar">
            <label
              className="md-ftp-field"
              htmlFor="workout-ftp-input"
              title="FTP in watts used to scale %FTP .zwo and .mrc workouts live"
            >
              <span>FTP</span>
              <input
                id="workout-ftp-input"
                type="number"
                className="md-input md-ftp-input"
                min={FTP_MIN_W}
                max={FTP_MAX_W}
                step={1}
                value={ftpInput}
                disabled={isUiLocked}
                onChange={(e) => handleFtpInputChange(e.target.value)}
                onBlur={handleFtpInputBlur}
              />
              <span>W</span>
            </label>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.zwo,.mrc,.erg"
              style={{ display: 'none' }}
              onChange={handleFileInputChange}
            />
            <button
              type="button"
              className="md-btn md-btn-tonal sm"
              disabled={isUiLocked}
              onClick={() => fileInputRef.current?.click()}
              title="Import an irt-workout/v1 .json, Zwift .zwo, .mrc, or .erg workout file"
            >
              <UploadIcon size={16} />
              Import Workout
            </button>

            <button
              type="button"
              className="md-btn md-btn-outlined sm"
              disabled={isUiLocked || !selectedProtocol}
              onClick={handleExportJson}
              title="Export the currently selected workout as an irt-workout/v1 .json file"
            >
              <DownloadIcon size={16} />
              Export JSON
            </button>
          </div>
        </div>

        {shippedLoadError && (
          <div className="md-banner error" role="alert">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>Failed to load shipped workouts: {shippedLoadError}</span>
            <button
              type="button"
              className="md-btn md-btn-outlined sm"
              disabled={isUiLocked}
              onClick={() => void fetchShippedCatalog()}
            >
              Retry
            </button>
          </div>
        )}

        {importError && (
          <div className="md-banner error" role="alert">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>Import failed: {importError}</span>
          </div>
        )}

        {customHydrationErrors.length > 0 && (
          <div className="md-banner error" role="alert">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <div className="md-stack" style={{ gap: 6, flex: 1 }}>
              <span>
                Could not load {customHydrationErrors.length} saved custom workout(s):
              </span>
              {customHydrationErrors.map((err) => (
                <div
                  key={err.id}
                  className="md-row"
                  style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}
                >
                  <span>
                    <strong>{err.filename}</strong> ({err.error})
                  </span>
                  <button
                    type="button"
                    className="md-btn md-btn-outlined sm"
                    disabled={isUiLocked}
                    onClick={() => handleDeleteCustomWorkout(err.id)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {loadingShipped && allProtocols.length === 0 ? (
          <div className="md-muted" role="status">
            Loading shipped calibration &amp; verification workouts…
          </div>
        ) : (
          <div
            className={`md-protocol-grid ${isDragOver ? 'drag-over' : ''}`}
            onDragOver={handleGridDragOver}
            onDragLeave={handleGridDragLeave}
            onDrop={handleGridDrop}
          >
            {allProtocols.map((proto) => {
              const isSelected = selectedProtocol?.id === proto.id;
              const isCustom = proto.sourceFormat !== undefined && proto.sourceFormat !== 'shipped';
              const formatTag = proto.sourceFormat?.toUpperCase();
              const requiresAntServo = !canMoveServo && protocolUsesServo(proto);

              const cardButton = (
                <button
                  key={proto.id}
                  type="button"
                  className={`md-protocol-card ${isSelected ? 'selected' : ''} ${isCustom ? 'has-delete' : ''}`}
                  onClick={() => handleSelectProtocol(proto)}
                  disabled={isUiLocked}
                >
                  <div className="md-protocol-top">
                    <span className="md-row" style={{ gap: 6 }}>
                      {isSelected && <CheckIcon size={18} />}
                      <strong>{proto.shortName}</strong>
                      {requiresAntServo && (
                        <span className="md-chip warn sm">ANT+ USB / Admin BLE</span>
                      )}
                      {isCustom && (
                        <>
                          <span className="md-chip tertiary">Custom</span>
                          {formatTag && <span className="md-chip">{formatTag}</span>}
                        </>
                      )}
                    </span>
                    <span className="md-chip">
                      ~{proto.estimatedMinutes} min · {proto.steps.length} steps
                    </span>
                  </div>
                  {proto.description && <div className="md-protocol-desc">{proto.description}</div>}
                  {proto.purpose && <div className="md-protocol-purpose">{proto.purpose}</div>}
                </button>
              );

              if (!isCustom) {
                return cardButton;
              }

              return (
                <div key={proto.id} className="md-protocol-card-wrap">
                  {cardButton}
                  <button
                    type="button"
                    className="md-protocol-delete-btn"
                    disabled={isUiLocked}
                    onClick={() => handleDeleteCustomWorkout(proto.id)}
                    aria-label={`Delete custom workout ${proto.name}`}
                    title={`Delete ${proto.name}`}
                  >
                    <DeleteIcon size={16} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Big Step Banner + Reused Live Ride Telemetry, Chart & Quick Resistance Controls */}
      <RideView {...rideViewProps} headerBanner={workoutBannerCard} />

      {/* Step Schedule */}
      <section className="md-card">
        <div className="md-card-header">
          <h2>Protocol Steps ({totalSteps})</h2>
          <span className="md-muted">
            {canMoveServo
              ? 'Automatic servo, ERG, grade & basic resistance control with phase-labeled 4 Hz CSV logging'
              : 'Automatic ERG, grade & basic resistance control over BLE FTMS with phase-labeled 4 Hz CSV logging'}
          </span>
        </div>

        <div className="md-step-list">
          {activeProtocol.steps.map((step, idx) => {
            const isCurrent = isSessionActive && idx === session.stepIndex;
            const isDone =
              session.status === 'completed' || (isSessionActive && idx < session.stepIndex);
            return (
              <div
                key={step.id}
                className={`md-step-row ${isCurrent ? 'active' : isDone ? 'done' : ''}`}
              >
                <span className="md-step-num">{idx + 1}</span>
                <span className="md-step-title">{step.title}</span>
                <span className="md-step-meta">{formatStepSummary(step)}</span>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
