import { ChangeEvent, DragEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BikePowerTelemetry,
  FecPowerAdjustSettings,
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
  CalibrationProtocolId,
  CalibrationStep,
  MPS_TO_MPH,
  PHASE_LABELS,
  formatStepSummary,
} from '../calibration/protocols';
import {
  serializeProtocolToWorkoutJson,
  slugifyProtocolId,
} from '../calibration/workoutSchema';
import {
  detectWorkoutFormat,
  loadShippedWorkouts,
  parseWorkoutFile,
} from '../calibration/workoutLoader';
import {
  FTP_MAX_W,
  FTP_MIN_W,
  StoredCustomWorkout,
  deleteStoredCustomWorkout,
  hydrateCustomWorkouts,
  loadSavedFtpW,
  loadStoredCustomWorkouts,
  saveFtpW,
  upsertStoredCustomWorkout,
} from '../calibration/workoutStorage';
import {
  CalibrationSessionState,
  PowerAdjustWriteParams,
  ROLLER_PM_DISABLED_ID,
  SessionTransitionResult,
  TelemetrySnapshot,
  abortSession,
  buildCalibrationCsv,
  buildRollerPmOverride,
  canShareCsvFiles,
  createIdleSession,
  formatCalibrationCsvFilename,
  getCurrentStep,
  getEffectiveTargetPowerW,
  getNextStep,
  getStepRemainingSec,
  nextStep,
  pauseSession,
  repeatStep,
  resumeSession,
  shareCsvFile,
  startSession,
  tickSession,
  triggerCsvDownload,
} from '../calibration/calibrationSession';
import {
  CheckIcon,
  DeleteIcon,
  DownloadIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  InfoIcon,
  PauseIcon,
  PlayIcon,
  ReplayIcon,
  ScienceIcon,
  ScreenLockLandscapeIcon,
  ScreenLockPortraitIcon,
  ScreenRotationIcon,
  ShareIcon,
  SkipNextIcon,
  StopIcon,
  UploadIcon,
  WarningIcon,
} from './m3/Icons';
import { MdSwitch } from './m3/MdSwitch';
import {
  getOrientationLockLabel,
  useFullscreenOrientation,
} from '../hooks/useFullscreenOrientation';

const SAMPLE_INTERVAL_MS = 250; // 4 Hz synchronized telemetry sampling

const EMPTY_PROTOCOL: CalibrationProtocol = {
  id: 'loading',
  name: 'Loading Workouts…',
  shortName: 'Loading…',
  estimatedMinutes: 0,
  description: 'Loading shipped calibration & verification workouts…',
  purpose: '',
  steps: [],
};

const CUE_RESET_MARKERS = new Set([
  'calibration_start',
  'calibration_step',
  'calibration_step_skipped',
  'calibration_step_repeat',
  'calibration_complete',
  'calibration_abort',
]);

const RESERVED_SHIPPED_IDS = new Set<string>([
  'full_suite',
  'verification_ride',
  'erg_pm_paired_check',
  'thermal_soak',
  'coastdown',
  'speed_sweep',
  'small_mag_sweep',
  'small_mag_inner_peak',
  'sprints',
]);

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

function formatSpeechPhrase(text: string): string {
  return text
    .replace(/\bMPH\b/gi, 'miles per hour')
    .replace(/(\d+)\s*W\b/g, '$1 watts');
}

function formatGradePct(gradePct: number): string {
  const sign = gradePct > 0 ? '+' : '';
  return `${sign}${gradePct.toFixed(1)}%`;
}

function formatBasicPct(basicPct: number): string {
  return Number.isInteger(basicPct) ? `${basicPct}%` : `${basicPct.toFixed(1)}%`;
}

export function protocolUsesServo(p: CalibrationProtocol): boolean {
  return p.steps.some(
    (s) =>
      s.targetPowerW === undefined &&
      s.targetGradePct === undefined &&
      s.targetBasicPct === undefined &&
      s.targetServo !== SERVO_LIMITS.PARKED_OFF,
  );
}

export function resolveNoServoAutoSwitch(params: {
  canMoveServo: boolean;
  didAutoSwitchForNoServo: boolean;
  isUiLocked: boolean;
  loadingShipped: boolean;
  allProtocols: CalibrationProtocol[];
  selectedProtocolId: CalibrationProtocolId;
}): { nextDidAutoSwitch: boolean; nextProtocol: CalibrationProtocol | null } {
  if (params.canMoveServo) {
    return { nextDidAutoSwitch: false, nextProtocol: null };
  }
  if (
    params.didAutoSwitchForNoServo ||
    params.isUiLocked ||
    params.loadingShipped ||
    params.allProtocols.length === 0
  ) {
    return { nextDidAutoSwitch: params.didAutoSwitchForNoServo, nextProtocol: null };
  }
  const current = params.allProtocols.find((p) => p.id === params.selectedProtocolId);
  if (!current || !protocolUsesServo(current)) {
    return { nextDidAutoSwitch: true, nextProtocol: null };
  }
  const nextProtocol =
    params.allProtocols.find((p) => p.id === 'erg_pm_paired_check' && !protocolUsesServo(p)) ??
    params.allProtocols.find((p) => !protocolUsesServo(p)) ??
    null;
  return { nextDidAutoSwitch: true, nextProtocol };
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

export interface CalibrationBleReadiness {
  bleCpsReadOnly: boolean;
  bleControlLost: boolean;
  startBlockedByBleControl: boolean;
  chipTone: 'ok' | 'warn';
  chipLabel: string;
}

export function getCalibrationBleReadiness(params: {
  isBle: boolean;
  trainerConnected: boolean;
  bleFtmsSupported: boolean;
  bleHasControl: boolean;
}): CalibrationBleReadiness {
  const bleCpsReadOnly = params.isBle && params.trainerConnected && !params.bleFtmsSupported;
  const bleControlLost =
    params.isBle && params.trainerConnected && params.bleFtmsSupported && !params.bleHasControl;
  const startBlockedByBleControl = bleCpsReadOnly || bleControlLost;
  const chipTone: 'ok' | 'warn' = bleCpsReadOnly || bleControlLost ? 'warn' : 'ok';
  const chipLabel = bleCpsReadOnly
    ? 'CPS Read-Only (FW < 2.2.0)'
    : bleControlLost
      ? 'BLE Control Lost'
      : 'Connected (BLE FTMS)';
  return {
    bleCpsReadOnly,
    bleControlLost,
    startBlockedByBleControl,
    chipTone,
    chipLabel,
  };
}

export interface CalibrationLabViewProps {
  transportMode?: 'ant' | 'ble';
  canMoveServo?: boolean;
  hasExtraInfo?: boolean;
  canReadWriteSettings?: boolean;
  bleFtmsSupported?: boolean;
  bleHasControl?: boolean;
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
  fecPowerAdjust?: FecPowerAdjustSettings | null;
  onMoveServo: (pos: number) => Promise<void>;
  onSetTargetPower?: (watts: number) => Promise<void>;
  onSetTrackResistance?: (gradePct: number) => Promise<void>;
  onSetBasicResistance?: (basicPct: number) => Promise<void>;
  onWritePowerAdjust?: (opts: PowerAdjustWriteParams) => Promise<void>;
  onStartRecording?: () => Promise<void>;
  onStopRecording?: () => Promise<void>;
  onRecordMarker?: (label: string, details?: Record<string, unknown>) => void;
  onRequestBleControl?: () => void;
  cloudConfigured?: boolean;
  cloudBusy?: boolean;
  cloudCalResult?: CalibrationAnalyzeResponse | null;
  cloudCalError?: string | null;
  onAnalyzeCloud?: () => Promise<unknown>;
  onApplyCloudSettings?: (settings: FirmwareRecommendedSettings) => Promise<void>;
}

export function CalibrationLabView({
  transportMode = 'ant',
  canMoveServo = true,
  hasExtraInfo = true,
  canReadWriteSettings = true,
  bleFtmsSupported = true,
  bleHasControl = true,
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
  fecPowerAdjust = null,
  onMoveServo,
  onSetTargetPower,
  onSetTrackResistance,
  onSetBasicResistance,
  onWritePowerAdjust,
  onStartRecording,
  onStopRecording,
  onRecordMarker,
  onRequestBleControl,
  cloudConfigured = false,
  cloudBusy = false,
  cloudCalResult = null,
  cloudCalError = null,
  onAnalyzeCloud,
  onApplyCloudSettings,
}: CalibrationLabViewProps) {
  // Shipped & custom workout catalog state
  const [shippedProtocols, setShippedProtocols] = useState<CalibrationProtocol[]>([]);
  const [loadingShipped, setLoadingShipped] = useState(true);
  const [shippedLoadError, setShippedLoadError] = useState<string | null>(null);

  const [ftpW, setFtpW] = useState<number>(() => loadSavedFtpW());
  const [ftpInput, setFtpInput] = useState<string>(() => String(loadSavedFtpW()));
  const [storedCustomWorkouts, setStoredCustomWorkouts] = useState<StoredCustomWorkout[]>(() =>
    loadStoredCustomWorkouts(),
  );
  const [importError, setImportError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedProtocolId, setSelectedProtocolId] = useState<CalibrationProtocolId>('full_suite');

  const [voiceCues, setVoiceCues] = useState(true);
  const [disableRollerPm, setDisableRollerPm] = useState(true);
  const [autoRecordAntLog, setAutoRecordAntLog] = useState(true);
  const [preparingSession, setPreparingSession] = useState(false);
  const [servoError, setServoError] = useState<string | null>(null);
  const [activeCueText, setActiveCueText] = useState<string | null>(null);

  const voiceCuesRef = useRef(voiceCues);
  voiceCuesRef.current = voiceCues;
  const savedRollerPmIdRef = useRef<number | null>(null);
  const fecPowerAdjustRef = useRef(fecPowerAdjust);
  fecPowerAdjustRef.current = fecPowerAdjust;
  const onWritePowerAdjustRef = useRef(onWritePowerAdjust);
  onWritePowerAdjustRef.current = onWritePowerAdjust;
  const initialDefaultsAppliedRef = useRef(false);
  const sessionCardRef = useRef<HTMLElement | null>(null);
  const {
    isFullscreen,
    orientationLock,
    orientationLockAvailable,
    orientationNotice,
    toggleFullscreen: handleToggleFullscreen,
    cycleOrientationLock: handleCycleOrientationLock,
  } = useFullscreenOrientation(sessionCardRef);

  const applyProtocolDefaults = useCallback((proto: CalibrationProtocol | null | undefined) => {
    if (!proto?.defaults) return;
    if (typeof proto.defaults.standaloneRollerPm === 'boolean') {
      setDisableRollerPm(proto.defaults.standaloneRollerPm);
    }
    if (typeof proto.defaults.autoRecordAntLog === 'boolean') {
      setAutoRecordAntLog(proto.defaults.autoRecordAntLog);
    }
  }, []);

  const fetchShippedCatalog = useCallback(async () => {
    setLoadingShipped(true);
    setShippedLoadError(null);
    try {
      const loaded = await loadShippedWorkouts();
      setShippedProtocols(loaded);
    } catch (err) {
      setShippedLoadError(
        err instanceof Error ? err.message : `Failed to load shipped workouts: ${String(err)}`,
      );
    } finally {
      setLoadingShipped(false);
    }
  }, []);

  useEffect(() => {
    void fetchShippedCatalog();
  }, [fetchShippedCatalog]);

  const { protocols: customProtocols, errors: customHydrationErrors } = useMemo(
    () => hydrateCustomWorkouts(storedCustomWorkouts, ftpW),
    [storedCustomWorkouts, ftpW],
  );

  const allProtocols = useMemo(
    () => [...shippedProtocols, ...customProtocols],
    [shippedProtocols, customProtocols],
  );

  const selectedProtocol = useMemo(() => {
    if (allProtocols.length === 0) return null;
    const exact = allProtocols.find((p) => p.id === selectedProtocolId);
    if (exact) return exact;
    if (loadingShipped && shippedProtocols.length === 0) return null;
    return allProtocols[0];
  }, [allProtocols, selectedProtocolId, loadingShipped, shippedProtocols.length]);

  // Ensure selectedProtocolId points to an available protocol and apply initial defaults once
  useEffect(() => {
    if (loadingShipped) return;
    if (!selectedProtocol) return;
    if (selectedProtocol.id !== selectedProtocolId) {
      setSelectedProtocolId(selectedProtocol.id);
    }
    if (!initialDefaultsAppliedRef.current) {
      initialDefaultsAppliedRef.current = true;
      applyProtocolDefaults(selectedProtocol);
    }
  }, [loadingShipped, selectedProtocol, selectedProtocolId, applyProtocolDefaults]);

  const [session, setSession] = useState<CalibrationSessionState>(() =>
    createIdleSession(EMPTY_PROTOCOL),
  );
  const sessionRef = useRef(session);
  sessionRef.current = session;

  // Keep latest telemetry & callbacks in refs so the 4 Hz interval never resets
  const telemetryRef = useRef<TelemetrySnapshot>({
    actualServo: null,
    flywheelTicks: null,
    rollerSpeedMps: null,
    rollerWatts: null,
    pmWatts: null,
    pmCadence: null,
    pcbTempC: null,
  });

  telemetryRef.current = {
    actualServo: extraInfo?.servoPosition ?? null,
    flywheelTicks: extraInfo?.flywheelRevs ?? null,
    rollerSpeedMps: telemetry.speedMps ?? null,
    rollerWatts: telemetry.instantPowerW ?? null,
    pmWatts: powerMeterTelemetry?.instantPowerW ?? null,
    pmCadence: powerMeterTelemetry?.cadenceRpm ?? null,
    pcbTempC: extraInfo?.temperature ?? null,
  };

  const activeDeviceRef = useRef(activeDevice);
  activeDeviceRef.current = activeDevice;

  const canMoveServoRef = useRef(canMoveServo);
  canMoveServoRef.current = canMoveServo;

  const canReadWriteSettingsRef = useRef(canReadWriteSettings);
  canReadWriteSettingsRef.current = canReadWriteSettings;

  const onMoveServoRef = useRef(onMoveServo);
  onMoveServoRef.current = onMoveServo;

  const onSetTargetPowerRef = useRef(onSetTargetPower);
  onSetTargetPowerRef.current = onSetTargetPower;

  const onSetTrackResistanceRef = useRef(onSetTrackResistance);
  onSetTrackResistanceRef.current = onSetTrackResistance;

  const onSetBasicResistanceRef = useRef(onSetBasicResistance);
  onSetBasicResistanceRef.current = onSetBasicResistance;

  const onRecordMarkerRef = useRef(onRecordMarker);
  onRecordMarkerRef.current = onRecordMarker;

  const isSessionActive = session.status === 'running' || session.status === 'paused';
  const isUiLocked = isSessionActive || preparingSession;

  const didAutoSwitchForNoServoRef = useRef(false);

  // When entering non-servo mode (initial load or ANT+ -> BLE transition) while idle,
  // auto-select a BLE-compatible workout once without preventing manual browsing afterward.
  useEffect(() => {
    const { nextDidAutoSwitch, nextProtocol } = resolveNoServoAutoSwitch({
      canMoveServo,
      didAutoSwitchForNoServo: didAutoSwitchForNoServoRef.current,
      isUiLocked,
      loadingShipped,
      allProtocols,
      selectedProtocolId,
    });
    didAutoSwitchForNoServoRef.current = nextDidAutoSwitch;
    if (nextProtocol) {
      setSelectedProtocolId(nextProtocol.id);
      applyProtocolDefaults(nextProtocol);
    }
  }, [
    canMoveServo,
    isUiLocked,
    loadingShipped,
    allProtocols,
    selectedProtocolId,
    applyProtocolDefaults,
  ]);

  // Keep idle session synced with selected protocol changes
  useEffect(() => {
    if (sessionRef.current.status === 'idle') {
      const nextIdle = createIdleSession(selectedProtocol ?? EMPTY_PROTOCOL);
      sessionRef.current = nextIdle;
      setSession(nextIdle);
    }
  }, [selectedProtocol]);

  const applyTransition = useCallback((result: SessionTransitionResult) => {
    sessionRef.current = result.state;
    setSession(result.state);

    if (result.marker && onRecordMarkerRef.current) {
      onRecordMarkerRef.current(result.marker.label, result.marker.details);
    }

    if (result.marker && CUE_RESET_MARKERS.has(result.marker.label)) {
      setActiveCueText(null);
    }
    if (result.cueText) {
      setActiveCueText(result.cueText);
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        if (result.marker?.label === 'calibration_abort') {
          window.speechSynthesis.cancel();
        } else if (voiceCuesRef.current) {
          if (result.marker) {
            const nextStepObj = getCurrentStep(result.state);
            let phrase: string | null = null;
            if (result.marker.label === 'calibration_complete') {
              phrase = 'Calibration complete. Magnet parked.';
            } else if (
              (result.marker.label === 'calibration_start' ||
                result.marker.label === 'calibration_step' ||
                result.marker.label === 'calibration_step_skipped' ||
                result.marker.label === 'calibration_step_repeat') &&
              nextStepObj
            ) {
              phrase = formatSpeechPhrase(nextStepObj.instruction);
            }
            if (phrase) {
              window.speechSynthesis.cancel();
              window.speechSynthesis.speak(new SpeechSynthesisUtterance(phrase));
            }
          }
          if (result.cueText) {
            window.speechSynthesis.speak(
              new SpeechSynthesisUtterance(formatSpeechPhrase(result.cueText)),
            );
          }
          if (result.upcomingCueText) {
            window.speechSynthesis.speak(
              new SpeechSynthesisUtterance(formatSpeechPhrase(result.upcomingCueText)),
            );
          }
        }
      } catch {
        // Ignore speech synthesis errors on unsupported browsers
      }
    }

    if (result.servoCommand !== null) {
      if (activeDeviceRef.current) {
        const target = result.servoCommand;
        if (canMoveServoRef.current) {
          setServoError(null);
          void onMoveServoRef.current(target).catch((err) => {
            setServoError(
              `Servo ${target} command failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        } else if (target === SERVO_LIMITS.PARKED_OFF && onSetTargetPowerRef.current) {
          setServoError(null);
          void onSetTargetPowerRef.current(0).catch((err) => {
            setServoError(
              `Park magnet (0 W) command failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        }
      }
    }

    if (result.ergCommand !== null) {
      if (activeDeviceRef.current && onSetTargetPowerRef.current) {
        const watts = result.ergCommand;
        setServoError(null);
        void onSetTargetPowerRef.current(watts).catch((err) => {
          setServoError(
            `ERG ${watts} W command failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }

    if (result.gradeCommand !== null) {
      if (activeDeviceRef.current && onSetTrackResistanceRef.current) {
        const gradePct = result.gradeCommand;
        setServoError(null);
        void onSetTrackResistanceRef.current(gradePct).catch((err) => {
          setServoError(
            `SIM Grade ${formatGradePct(gradePct)} command failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }

    if (result.basicCommand !== null) {
      if (activeDeviceRef.current && onSetBasicResistanceRef.current) {
        const basicPct = result.basicCommand;
        setServoError(null);
        void onSetBasicResistanceRef.current(basicPct).catch((err) => {
          setServoError(
            `Basic Resistance ${formatBasicPct(basicPct)} command failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
      }
    }

    // Restore the roller's original PM pairing (RAM-only) when a session ends.
    if (
      canReadWriteSettingsRef.current &&
      (result.state.status === 'completed' || result.state.status === 'aborted') &&
      savedRollerPmIdRef.current !== null &&
      activeDeviceRef.current &&
      onWritePowerAdjustRef.current
    ) {
      const restoreId = savedRollerPmIdRef.current;
      savedRollerPmIdRef.current = null;
      const params = buildRollerPmOverride(fecPowerAdjustRef.current, restoreId);
      void onWritePowerAdjustRef.current(params).catch((err) => {
        setServoError(
          `Restore roller PM (${restoreId}) failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  }, []);

  // Restore the roller's original PM pairing (RAM-only) if unmounted mid-session.
  useEffect(() => {
    return () => {
      if (
        canReadWriteSettingsRef.current &&
        savedRollerPmIdRef.current !== null &&
        activeDeviceRef.current &&
        onWritePowerAdjustRef.current
      ) {
        const restoreId = savedRollerPmIdRef.current;
        savedRollerPmIdRef.current = null;
        const params = buildRollerPmOverride(fecPowerAdjustRef.current, restoreId);
        void onWritePowerAdjustRef.current(params).catch(() => {});
      }
    };
  }, []);

  // 4 Hz sampling & auto-transition tick loop while running
  useEffect(() => {
    if (session.status !== 'running') return;
    const timer = setInterval(() => {
      const current = sessionRef.current;
      if (current.status !== 'running') return;
      const result = tickSession(current, Date.now(), telemetryRef.current, {
        recordSample: true,
      });
      applyTransition(result);
    }, SAMPLE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [session.status, applyTransition]);

  const disableRollerPowerMeterNow = useCallback(async () => {
    if (!activeDeviceRef.current || !onWritePowerAdjustRef.current) return;
    const cur = fecPowerAdjustRef.current;
    if (
      savedRollerPmIdRef.current === null &&
      cur &&
      cur.powerMeterId !== ROLLER_PM_DISABLED_ID
    ) {
      savedRollerPmIdRef.current = cur.powerMeterId;
    }
    const params = buildRollerPmOverride(cur, ROLLER_PM_DISABLED_ID);
    await onWritePowerAdjustRef.current(params);
  }, []);

  const handleSelectProtocol = (proto: CalibrationProtocol) => {
    if (isUiLocked) return;
    setSelectedProtocolId(proto.id);
    setActiveCueText(null);
    applyProtocolDefaults(proto);
    if (
      !isSessionActive &&
      sessionRef.current.status !== 'idle' &&
      sessionRef.current.samples.length === 0
    ) {
      const nextIdle = createIdleSession(proto);
      sessionRef.current = nextIdle;
      setSession(nextIdle);
    }
  };

  const handleFtpInputChange = (raw: string) => {
    if (isUiLocked) return;
    setFtpInput(raw);
    const num = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(num) && num >= FTP_MIN_W && num <= FTP_MAX_W) {
      const saved = saveFtpW(num);
      setFtpW(saved);
    }
  };

  const handleFtpInputBlur = () => {
    if (isUiLocked) return;
    const num = Number(ftpInput);
    const saved = saveFtpW(Number.isFinite(num) ? num : ftpW);
    setFtpW(saved);
    setFtpInput(String(saved));
  };

  const handleImportFile = async (file: File | null) => {
    if (!file || isUiLocked) return;
    setImportError(null);
    try {
      const text = await file.text();
      const format = detectWorkoutFormat(file.name, text);
      const parsed = parseWorkoutFile(text, file.name, { ftpW, format });

      const shippedIds = new Set<string>([
        ...RESERVED_SHIPPED_IDS,
        ...shippedProtocols.map((p) => p.id),
      ]);
      const existingById = new Map(storedCustomWorkouts.map((w) => [w.id, w]));

      const identicalExisting = storedCustomWorkouts.find(
        (w) => w.filename === file.name && w.rawText === text,
      );
      let stableId: string;
      if (identicalExisting) {
        stableId = identicalExisting.id;
      } else {
        const rawSlug = slugifyProtocolId(parsed.id || file.name);
        const baseId = shippedIds.has(rawSlug) ? `custom_${rawSlug}` : rawSlug;
        stableId = baseId;
        let suffix = 2;
        while (shippedIds.has(stableId) || existingById.has(stableId)) {
          stableId = `${baseId}_${suffix++}`;
        }
      }

      const nextEntries = upsertStoredCustomWorkout({
        id: stableId,
        filename: file.name,
        format,
        rawText: text,
        importedAtIso: new Date().toISOString(),
      });
      setStoredCustomWorkouts(nextEntries);
      setSelectedProtocolId(stableId);
      setActiveCueText(null);
      applyProtocolDefaults(parsed);
      if (
        !isSessionActive &&
        sessionRef.current.status !== 'idle' &&
        sessionRef.current.samples.length === 0
      ) {
        const nextIdle = createIdleSession({ ...parsed, id: stableId });
        sessionRef.current = nextIdle;
        setSession(nextIdle);
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : `Failed to import "${file.name}"`);
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    void handleImportFile(file);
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

  const handleDeleteCustomWorkout = (id: string) => {
    if (isUiLocked) return;
    const nextEntries = deleteStoredCustomWorkout(id);
    setStoredCustomWorkouts(nextEntries);
    if (selectedProtocolId === id) {
      const remaining = allProtocols.filter((p) => p.id !== id);
      const fallback = remaining[0] ?? null;
      setActiveCueText(null);
      if (fallback) {
        setSelectedProtocolId(fallback.id);
        applyProtocolDefaults(fallback);
        if (
          !isSessionActive &&
          sessionRef.current.status !== 'idle' &&
          sessionRef.current.samples.length === 0
        ) {
          const nextIdle = createIdleSession(fallback);
          sessionRef.current = nextIdle;
          setSession(nextIdle);
        }
      } else if (!isSessionActive && sessionRef.current.samples.length === 0) {
        const nextIdle = createIdleSession(EMPTY_PROTOCOL);
        sessionRef.current = nextIdle;
        setSession(nextIdle);
      }
    }
  };

  const handleExportJson = () => {
    if (isUiLocked || !selectedProtocol) return;
    const json = serializeProtocolToWorkoutJson(selectedProtocol);
    const filename = `${slugifyProtocolId(selectedProtocol.id)}.json`;
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isBle = transportMode === 'ble';
  const trainerConnected = Boolean(activeDevice && connectionState === 'connected');
  const bleReadiness = getCalibrationBleReadiness({
    isBle,
    trainerConnected,
    bleFtmsSupported,
    bleHasControl,
  });

  const handleStart = async () => {
    if (!selectedProtocol || selectedProtocol.steps.length === 0) return;
    if (!canMoveServo && protocolUsesServo(selectedProtocol)) return;
    if (bleReadiness.startBlockedByBleControl) return;
    setServoError(null);
    setActiveCueText(null);
    setPreparingSession(true);
    try {
      if (
        canReadWriteSettings &&
        disableRollerPm &&
        activeDeviceRef.current &&
        onWritePowerAdjustRef.current &&
        (extraInfo?.powerMeterConnected ||
          fecPowerAdjustRef.current?.powerMeterId !== ROLLER_PM_DISABLED_ID)
      ) {
        try {
          await disableRollerPowerMeterNow();
        } catch (err) {
          setServoError(
            `Disable roller PM pass-through failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (autoRecordAntLog && !recording && onStartRecording) {
        try {
          await onStartRecording();
        } catch (err) {
          setServoError(
            `Auto-record ${transportMode === 'ble' ? 'BLE' : 'ANT+'} log failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      applyTransition(startSession(selectedProtocol, Date.now()));
      if (
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(orientation: landscape) and (max-height: 500px) and (max-width: 1024px)')
          .matches
      ) {
        requestAnimationFrame(() => {
          sessionCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      }
    } finally {
      setPreparingSession(false);
    }
  };

  const handlePauseResume = () => {
    const now = Date.now();
    if (session.status === 'running') {
      applyTransition(pauseSession(sessionRef.current, now));
    } else if (session.status === 'paused') {
      applyTransition(resumeSession(sessionRef.current, now));
    }
  };

  const handleNext = () => {
    applyTransition(nextStep(sessionRef.current, Date.now(), false));
  };

  const handleSkip = () => {
    applyTransition(nextStep(sessionRef.current, Date.now(), true));
  };

  const handleRepeat = () => {
    applyTransition(repeatStep(sessionRef.current, Date.now()));
  };

  const handleAbort = () => {
    applyTransition(abortSession(sessionRef.current, Date.now()));
  };

  const handleDownloadCsv = () => {
    if (session.samples.length === 0) return;
    const csv = buildCalibrationCsv(session.samples);
    const filename = formatCalibrationCsvFilename(session.protocol.id);
    triggerCsvDownload(filename, csv);
  };

  const canShareCsv = useMemo(() => canShareCsvFiles(), []);

  const handleShareCsv = async () => {
    if (session.samples.length === 0) return;
    const csv = buildCalibrationCsv(session.samples);
    const filename = formatCalibrationCsvFilename(session.protocol.id);
    try {
      const result = await shareCsvFile(filename, csv, `IRT ${session.protocol.shortName}`);
      if (result === 'unsupported') {
        triggerCsvDownload(filename, csv);
      }
    } catch (err) {
      setServoError(`Share CSV failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const activeProtocol =
    isSessionActive || session.samples.length > 0
      ? session.protocol
      : (selectedProtocol ?? EMPTY_PROTOCOL);
  const currentStep = getCurrentStep(session);
  const nextStepObj = getNextStep(session);
  const remainingSec = getStepRemainingSec(session);

  const effectiveTargetPowerW = currentStep
    ? getEffectiveTargetPowerW(currentStep, session.stepElapsedSec)
    : null;
  const isErgRamp = Boolean(
    currentStep &&
      currentStep.targetPowerW !== undefined &&
      currentStep.targetPowerEndW !== undefined &&
      Math.round(currentStep.targetPowerEndW) !== Math.round(currentStep.targetPowerW),
  );

  const liveSpeedMph = telemetry.speedMps !== undefined ? telemetry.speedMps * MPS_TO_MPH : null;
  const liveCadenceRpm = powerMeterTelemetry?.cadenceRpm ?? telemetry.cadenceRpm ?? null;
  const pmConnected = Boolean(powerMeterDevice && powerMeterConnectionState === 'connected');
  const selectedUsesServo = Boolean(selectedProtocol && protocolUsesServo(selectedProtocol));
  const startBlockedByTransport = !canMoveServo && selectedUsesServo;

  const isCountdownSoon =
    session.status === 'running' &&
    remainingSec !== null &&
    remainingSec > 0 &&
    remainingSec <= 10;

  // Speed band evaluation for `hold` / `cooldown` steps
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
    const liveWatts = telemetry.instantPowerW;
    if (liveWatts === undefined) return null;
    const tol = currentStep.powerToleranceW ?? 15;
    const low = effectiveTargetPowerW - tol;
    const high = effectiveTargetPowerW + tol;
    if (liveWatts < low) return 'low';
    if (liveWatts > high) return 'high';
    return 'in';
  })();

  const totalSteps = activeProtocol.steps.length;
  const progressPct =
    session.status === 'completed'
      ? 100
      : totalSteps > 0
        ? Math.round(((session.stepIndex + (isSessionActive ? 0.5 : 0)) / totalSteps) * 100)
        : 0;

  const servoDelta =
    currentStep &&
    currentStep.targetPowerW === undefined &&
    currentStep.targetGradePct === undefined &&
    currentStep.targetBasicPct === undefined &&
    currentStep.targetServo !== undefined &&
    extraInfo
      ? Math.abs(extraInfo.servoPosition - currentStep.targetServo)
      : null;

  const wattsDelta =
    powerMeterTelemetry?.instantPowerW !== undefined && telemetry.instantPowerW !== undefined
      ? powerMeterTelemetry.instantPowerW - telemetry.instantPowerW
      : null;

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

  const heroTargetLabel = formatCalibrationHeroTargetLabel({
    step: currentStep,
    canMoveServo,
    effectiveTargetPowerW,
    isErgRamp,
  });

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
            {recording && <span className="md-chip ok">{isBle ? 'BLE Log Active' : 'ANT+ Log Active'}</span>}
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
            {onWritePowerAdjust && !isSessionActive && (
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
            <label className="md-ftp-field" htmlFor="workout-ftp-input" title="FTP in watts used to scale %FTP .zwo and .mrc workouts live">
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

      {/* Active Bike-Readable Instruction Hero & Controls */}
      <section
        ref={sessionCardRef}
        className={`md-card md-cal-session-card${isFullscreen ? ' is-fullscreen' : ''}`}
      >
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

        {/* Big Bike-Readable Instruction Banner + Live Telemetry Cockpit */}
        <div className="md-cal-live-cockpit">
          <div className="md-cal-cockpit-primary">
            <div className={`md-cal-hero ${heroPhaseClass}`}>
          {session.status === 'completed' ? (
            <>
              <div className="md-cal-hero-phase">
                PROTOCOL COMPLETE · MAGNET PARKED ({canMoveServo ? '2000' : '0 W'})
              </div>
              <div className="md-cal-hero-instruction">DONE! READY TO EXPORT CSV</div>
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
              <div className="md-cal-hero-instruction">PARTIAL DATA PRESERVED</div>
              <div className="md-cal-hero-sub">
                {session.samples.length.toLocaleString()} samples captured — you can still download
                the CSV or start again.
              </div>
            </>
          ) : currentStep ? (
            <>
              <div className="md-cal-hero-phase">
                {session.status === 'paused' ? 'PAUSED · ' : ''}
                {currentStep.title} · {heroTargetLabel}
              </div>
              <div className="md-cal-hero-instruction">{currentStep.instruction}</div>

              {activeCueText && (
                <div className="md-cal-hero-cue" role="status" aria-live="polite">
                  {activeCueText}
                </div>
              )}

              <div className="md-cal-hero-target-row">
                {remainingSec !== null && (
                  <div className="md-cal-hero-timer">{formatClock(remainingSec)}</div>
                )}

                {currentStep.targetPowerW !== undefined && effectiveTargetPowerW !== null && (
                  <div
                    className={`md-cal-hero-badge ${
                      powerBandStatus === 'in'
                        ? 'band-ok'
                        : powerBandStatus === 'low' || powerBandStatus === 'high'
                          ? 'band-warn'
                          : ''
                    }`}
                  >
                    ERG {effectiveTargetPowerW} W
                    {isErgRamp && currentStep.targetPowerEndW !== undefined
                      ? ` (${Math.round(currentStep.targetPowerW)}→${Math.round(currentStep.targetPowerEndW)} W)`
                      : ''}{' '}
                    · Now{' '}
                    {telemetry.instantPowerW !== undefined ? `${telemetry.instantPowerW} W` : '—'}
                    {powerBandStatus === 'in'
                      ? ' · ON TARGET'
                      : powerBandStatus === 'low'
                        ? ' · PUSH HARDER ↑'
                        : powerBandStatus === 'high'
                          ? ' · EASE OFF ↓'
                          : ''}
                  </div>
                )}

                {currentStep.targetGradePct !== undefined && (
                  <div className="md-cal-hero-badge">
                    SIM GRADE {formatGradePct(currentStep.targetGradePct)}
                  </div>
                )}

                {currentStep.targetBasicPct !== undefined && (
                  <div className="md-cal-hero-badge">
                    BASIC RES {formatBasicPct(currentStep.targetBasicPct)}
                  </div>
                )}

                {currentStep.targetCadenceRpm !== undefined && (
                  <div className="md-cal-hero-badge">
                    Target {Math.round(currentStep.targetCadenceRpm)} rpm · Now{' '}
                    {liveCadenceRpm !== null ? `${Math.round(liveCadenceRpm)} rpm` : '—'}
                  </div>
                )}

                {currentStep.phase === 'spinup' && currentStep.targetMinSpeedMph !== undefined && (
                  <div className="md-cal-hero-badge">
                    Target ≥ {currentStep.targetMinSpeedMph} mph · Now{' '}
                    {liveSpeedMph !== null ? `${liveSpeedMph.toFixed(1)} mph` : '—'}
                  </div>
                )}

                {currentStep.phase === 'coastdown' &&
                  currentStep.targetMaxSpeedMph !== undefined && (
                    <div className="md-cal-hero-badge">
                      Coast to ≤ {currentStep.targetMaxSpeedMph} mph · Now{' '}
                      {liveSpeedMph !== null ? `${liveSpeedMph.toFixed(1)} mph` : '—'}
                    </div>
                  )}

                {currentStep.targetSpeedMph !== undefined &&
                  currentStep.speedToleranceMph !== undefined && (
                    <div
                      className={`md-cal-hero-badge ${
                        speedBandStatus === 'in'
                          ? 'band-ok'
                          : speedBandStatus === 'low' || speedBandStatus === 'high'
                            ? 'band-warn'
                            : ''
                      }`}
                    >
                      Target {currentStep.targetSpeedMph} ± {currentStep.speedToleranceMph} mph
                      {speedBandStatus === 'in'
                        ? ' · ON TARGET'
                        : speedBandStatus === 'low'
                          ? ' · SPEED UP ↑'
                          : speedBandStatus === 'high'
                            ? ' · EASE OFF ↓'
                            : ''}
                    </div>
                  )}
              </div>

              {/* Always-Visible "Up Next" Preview Strip */}
              <div className={`md-cal-upnext ${isCountdownSoon ? 'countdown-soon' : ''}`}>
                {nextStepObj ? (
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
                    <div className="md-cal-upnext-body">
                      <span className="md-cal-upnext-title">{nextStepObj.title}</span>
                      <span className="md-cal-upnext-action">{nextStepObj.instruction}</span>
                    </div>
                    <div className="md-cal-upnext-meta">{formatStepSummary(nextStepObj)}</div>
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
                    <div className="md-cal-upnext-body">
                      <span className="md-cal-upnext-title">Protocol Complete</span>
                      <span className="md-cal-upnext-action">
                        Magnet Parked ({canMoveServo ? '2000' : '0 W'})
                      </span>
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
          </div>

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

            <div className="md-cal-fs-group">
              {orientationLockAvailable && (
                <button
                  type="button"
                  className={`md-btn ${orientationLock !== 'unlocked' ? 'md-btn-tonal' : 'md-btn-outlined'} lg md-cal-orient-btn`}
                  onClick={() => void handleCycleOrientationLock()}
                  aria-pressed={orientationLock !== 'unlocked'}
                  aria-label={`Orientation lock: ${getOrientationLockLabel(orientationLock)}`}
                  title={
                    orientationNotice ??
                    `Orientation: ${getOrientationLockLabel(orientationLock)} (tap to cycle Unlocked → Landscape → Portrait)`
                  }
                >
                  {orientationLock === 'landscape' ? (
                    <ScreenLockLandscapeIcon size={18} />
                  ) : orientationLock === 'portrait' ? (
                    <ScreenLockPortraitIcon size={18} />
                  ) : (
                    <ScreenRotationIcon size={18} />
                  )}
                  <span className="md-cal-orient-label">
                    {getOrientationLockLabel(orientationLock)}
                  </span>
                </button>
              )}
              <button
                type="button"
                className={`md-btn ${isFullscreen ? 'md-btn-tonal' : 'md-btn-outlined'} lg md-cal-fullscreen-btn`}
                onClick={() => void handleToggleFullscreen()}
                aria-pressed={isFullscreen}
                aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                title={
                  isFullscreen
                    ? 'Exit fullscreen calibration cockpit (Esc)'
                    : 'Expand calibration cockpit to fullscreen'
                }
              >
                {isFullscreen ? <FullscreenExitIcon size={18} /> : <FullscreenIcon size={18} />}
                <span className="md-cal-fullscreen-label">
                  {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                </span>
              </button>
            </div>
          </div>

          {/* Bike-Readable Live Telemetry */}
          <div className="md-cal-telemetry-grid">
          <div className="md-metric md-cal-tile-speed">
            <div className="md-metric-label">Live Speed</div>
            <div className="md-metric-value md-cal-metric-xl tone-success">
              {liveSpeedMph !== null ? liveSpeedMph.toFixed(1) : '—'}
              <span className="md-unit"> mph</span>
            </div>
            <div className="md-metric-sub">
              {telemetry.speedMps !== undefined ? `${telemetry.speedMps.toFixed(2)} m/s` : '—'}
              {currentStep?.targetSpeedMph !== undefined
                ? ` · Target ${currentStep.targetSpeedMph} mph`
                : currentStep?.targetMinSpeedMph !== undefined
                  ? ` · Goal ≥${currentStep.targetMinSpeedMph} mph`
                  : currentStep?.targetMaxSpeedMph !== undefined
                    ? ` · Goal ≤${currentStep.targetMaxSpeedMph} mph`
                    : ''}
            </div>
          </div>

          <div className="md-metric md-cal-tile-trainer-watts">
            <div className="md-metric-label">Trainer Watts</div>
            <div className="md-metric-value md-cal-metric-xl tone-primary">
              {telemetry.instantPowerW !== undefined ? telemetry.instantPowerW : '—'}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">
              {wattsDelta !== null
                ? `PM Δ ${wattsDelta >= 0 ? '+' : ''}${wattsDelta} W`
                : isBle
                  ? 'BLE FTMS power'
                  : 'Roller reported power'}
            </div>
          </div>

          {hasExtraInfo ? (
            <>
              <div className="md-metric md-cal-tile-pm-watts">
                <div className="md-metric-label">Reference PM Watts</div>
                <div className="md-metric-value md-cal-metric-xl tone-tertiary">
                  {powerMeterTelemetry?.instantPowerW !== undefined
                    ? powerMeterTelemetry.instantPowerW
                    : '—'}
                  <span className="md-unit"> W</span>
                </div>
                <div className="md-metric-sub">
                  Cadence:{' '}
                  {liveCadenceRpm !== null ? `${Math.round(liveCadenceRpm)} rpm` : '—'}
                </div>
              </div>

              <div className="md-metric md-cal-tile-servo">
                <div className="md-metric-label">Servo (Actual / Target)</div>
                <div className="md-metric-value md-cal-metric-xl tone-warning">
                  {extraInfo ? extraInfo.servoPosition : '—'}
                  <span className="md-unit">
                    {' '}
                    /{' '}
                    {currentStep
                      ? currentStep.targetPowerW !== undefined
                        ? 'ERG'
                        : currentStep.targetGradePct !== undefined
                          ? 'SIM'
                          : currentStep.targetBasicPct !== undefined
                            ? 'BASIC'
                            : (currentStep.targetServo ?? SERVO_LIMITS.PARKED_OFF)
                      : '—'}
                  </span>
                </div>
                <div className="md-metric-sub">
                  {currentStep?.targetPowerW !== undefined && effectiveTargetPowerW !== null
                    ? isErgRamp && currentStep.targetPowerEndW !== undefined
                      ? `ERG ${effectiveTargetPowerW} W (${Math.round(currentStep.targetPowerW)}→${Math.round(currentStep.targetPowerEndW)} W)`
                      : `ERG target ${effectiveTargetPowerW} W`
                    : currentStep?.targetGradePct !== undefined
                      ? `SIM grade ${formatGradePct(currentStep.targetGradePct)}`
                      : currentStep?.targetBasicPct !== undefined
                        ? `Basic resistance ${formatBasicPct(currentStep.targetBasicPct)}`
                        : servoDelta === null
                          ? 'Waiting for extra info'
                          : servoDelta <= 15
                            ? 'Servo on target'
                            : `Moving (Δ ${servoDelta})`}
                </div>
              </div>

              <div className="md-metric md-cal-tile-temp">
                <div className="md-metric-label">PCB Temp &amp; Ticks</div>
                <div className="md-metric-value md-cal-metric-xl">
                  {extraInfo ? `${extraInfo.temperature}` : '—'}
                  <span className="md-unit"> °C</span>
                </div>
                <div className="md-metric-sub">
                  Flywheel: {extraInfo ? extraInfo.flywheelRevs : '—'}
                </div>
              </div>
            </>
          ) : (
            <>
              {pmConnected && (
                <div className="md-metric md-cal-tile-pm-watts">
                  <div className="md-metric-label">Reference PM Watts</div>
                  <div className="md-metric-value md-cal-metric-xl tone-tertiary">
                    {powerMeterTelemetry?.instantPowerW !== undefined
                      ? powerMeterTelemetry.instantPowerW
                      : '—'}
                    <span className="md-unit"> W</span>
                  </div>
                  <div className="md-metric-sub">
                    Cadence:{' '}
                    {liveCadenceRpm !== null ? `${Math.round(liveCadenceRpm)} rpm` : '—'}
                  </div>
                </div>
              )}
              <div className="md-metric md-cal-tile-servo">
                <div className="md-metric-label">Resistance / Mode</div>
                <div className="md-metric-value md-cal-metric-xl tone-warning">
                  {telemetry.resistancePct !== undefined
                    ? `${Math.round(telemetry.resistancePct)}%`
                    : '—'}
                </div>
                <div className="md-metric-sub">
                  {currentStep?.targetPowerW !== undefined && effectiveTargetPowerW !== null
                    ? `BLE FTMS · ERG ${effectiveTargetPowerW} W`
                    : currentStep?.targetGradePct !== undefined
                      ? `BLE FTMS · SIM ${formatGradePct(currentStep.targetGradePct)}`
                      : currentStep?.targetBasicPct !== undefined
                        ? `BLE FTMS · Basic ${formatBasicPct(currentStep.targetBasicPct)}`
                        : 'BLE FTMS'}
                </div>
              </div>
            </>
          )}
        </div>
        </div>
      </section>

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
