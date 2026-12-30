import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BikePowerTelemetry,
  FecPowerAdjustSettings,
  IrtExtraInfo,
  SERVO_LIMITS,
  TrainerTelemetry,
} from '../ant/irtProtocol';
import {
  CalibrationProtocol,
  CalibrationProtocolId,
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
  HydrateCustomWorkoutsResult,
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
  nextStep,
  pauseSession,
  repeatStep,
  resumeSession,
  shareCsvFile,
  startSession,
  tickSession,
  triggerCsvDownload,
} from '../calibration/calibrationSession';
import { ActiveDevice, DeviceConnectionState } from './useAntDevice';

const SAMPLE_INTERVAL_MS = 250; // 4 Hz synchronized telemetry sampling

export const EMPTY_CALIBRATION_PROTOCOL: CalibrationProtocol = {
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
  'erg_characterization',
  'thermal_soak',
  'coastdown',
  'speed_sweep',
  'small_mag_sweep',
  'small_mag_inner_peak',
  'sprints',
]);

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

export interface UseCalibrationSessionParams {
  transportMode: 'ant' | 'ble';
  canMoveServo: boolean;
  canReadWriteSettings: boolean;
  bleFtmsSupported: boolean;
  bleHasControl: boolean;
  activeDevice: ActiveDevice | null;
  connectionState: DeviceConnectionState;
  powerMeterTelemetry: BikePowerTelemetry | null;
  recording: boolean;
  extraInfo: IrtExtraInfo | null;
  telemetry: TrainerTelemetry;
  fecPowerAdjust: FecPowerAdjustSettings | null;
  onMoveServo: (pos: number) => Promise<void>;
  onSetTargetPower?: (watts: number) => Promise<void>;
  onSetTrackResistance?: (gradePct: number) => Promise<void>;
  onSetBasicResistance?: (basicPct: number) => Promise<void>;
  onWritePowerAdjust?: (opts: PowerAdjustWriteParams) => Promise<void>;
  onStartRecording?: () => Promise<void>;
  onStopRecording?: () => Promise<void>;
  onRecordMarker?: (label: string, details?: Record<string, unknown>) => void;
}

export interface CalibrationSessionController {
  // Catalog
  loadingShipped: boolean;
  shippedLoadError: string | null;
  fetchShippedCatalog: () => Promise<void>;
  ftpInput: string;
  handleFtpInputChange: (raw: string) => void;
  handleFtpInputBlur: () => void;
  importError: string | null;
  customHydrationErrors: HydrateCustomWorkoutsResult['errors'];
  allProtocols: CalibrationProtocol[];
  selectedProtocol: CalibrationProtocol | null;
  handleSelectProtocol: (proto: CalibrationProtocol) => void;
  handleImportFile: (file: File | null) => Promise<void>;
  handleDeleteCustomWorkout: (id: string) => void;
  handleExportJson: () => void;

  // Options & status
  voiceCues: boolean;
  setVoiceCues: (next: boolean) => void;
  disableRollerPm: boolean;
  setDisableRollerPm: (next: boolean) => void;
  autoRecordAntLog: boolean;
  setAutoRecordAntLog: (next: boolean) => void;
  preparingSession: boolean;
  servoError: string | null;
  activeCueText: string | null;
  session: CalibrationSessionState;
  isSessionActive: boolean;
  isUiLocked: boolean;
  bleReadiness: CalibrationBleReadiness;
  canShareCsv: boolean;

  // Actions
  disableRollerPowerMeterNow: () => Promise<void>;
  handleStart: () => Promise<void>;
  handlePauseResume: () => void;
  handleNext: () => void;
  handleSkip: () => void;
  handleRepeat: () => void;
  handleAbort: () => void;
  handleDownloadCsv: () => void;
  handleShareCsv: () => Promise<void>;
}

export function useCalibrationSession({
  transportMode,
  canMoveServo,
  canReadWriteSettings,
  bleFtmsSupported,
  bleHasControl,
  activeDevice,
  connectionState,
  powerMeterTelemetry,
  recording,
  extraInfo,
  telemetry,
  fecPowerAdjust,
  onMoveServo,
  onSetTargetPower,
  onSetTrackResistance,
  onSetBasicResistance,
  onWritePowerAdjust,
  onStartRecording,
  onRecordMarker,
}: UseCalibrationSessionParams): CalibrationSessionController {
  const [shippedProtocols, setShippedProtocols] = useState<CalibrationProtocol[]>([]);
  const [loadingShipped, setLoadingShipped] = useState(true);
  const [shippedLoadError, setShippedLoadError] = useState<string | null>(null);

  const [ftpW, setFtpW] = useState<number>(() => loadSavedFtpW());
  const [ftpInput, setFtpInput] = useState<string>(() => String(loadSavedFtpW()));
  const [storedCustomWorkouts, setStoredCustomWorkouts] = useState<StoredCustomWorkout[]>(() =>
    loadStoredCustomWorkouts(),
  );
  const [importError, setImportError] = useState<string | null>(null);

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
    createIdleSession(EMPTY_CALIBRATION_PROTOCOL),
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

  useEffect(() => {
    if (sessionRef.current.status === 'idle') {
      const nextIdle = createIdleSession(selectedProtocol ?? EMPTY_CALIBRATION_PROTOCOL);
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

  // Restore the roller's original PM pairing (RAM-only) only if the entire app unmounts mid-session.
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

  // 4 Hz sampling & auto-transition tick loop while running (persists across tabs)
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

  const handleSelectProtocol = useCallback(
    (proto: CalibrationProtocol) => {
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
    },
    [isUiLocked, isSessionActive, applyProtocolDefaults],
  );

  const handleFtpInputChange = useCallback(
    (raw: string) => {
      if (isUiLocked) return;
      setFtpInput(raw);
      const num = Number(raw);
      if (raw.trim() !== '' && Number.isFinite(num) && num >= FTP_MIN_W && num <= FTP_MAX_W) {
        const saved = saveFtpW(num);
        setFtpW(saved);
      }
    },
    [isUiLocked],
  );

  const handleFtpInputBlur = useCallback(() => {
    if (isUiLocked) return;
    const num = Number(ftpInput);
    const saved = saveFtpW(Number.isFinite(num) ? num : ftpW);
    setFtpW(saved);
    setFtpInput(String(saved));
  }, [isUiLocked, ftpInput, ftpW]);

  const handleImportFile = useCallback(
    async (file: File | null) => {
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
      }
    },
    [isUiLocked, ftpW, shippedProtocols, storedCustomWorkouts, isSessionActive, applyProtocolDefaults],
  );

  const handleDeleteCustomWorkout = useCallback(
    (id: string) => {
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
          const nextIdle = createIdleSession(EMPTY_CALIBRATION_PROTOCOL);
          sessionRef.current = nextIdle;
          setSession(nextIdle);
        }
      }
    },
    [isUiLocked, selectedProtocolId, allProtocols, isSessionActive, applyProtocolDefaults],
  );

  const handleExportJson = useCallback(() => {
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
  }, [isUiLocked, selectedProtocol]);

  const isBle = transportMode === 'ble';
  const trainerConnected = Boolean(activeDevice && connectionState === 'connected');
  const bleReadiness = getCalibrationBleReadiness({
    isBle,
    trainerConnected,
    bleFtmsSupported,
    bleHasControl,
  });

  const handleStart = useCallback(async () => {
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
    } finally {
      setPreparingSession(false);
    }
  }, [
    selectedProtocol,
    canMoveServo,
    bleReadiness.startBlockedByBleControl,
    canReadWriteSettings,
    disableRollerPm,
    extraInfo?.powerMeterConnected,
    disableRollerPowerMeterNow,
    autoRecordAntLog,
    recording,
    onStartRecording,
    transportMode,
    applyTransition,
  ]);

  const handlePauseResume = useCallback(() => {
    const now = Date.now();
    if (sessionRef.current.status === 'running') {
      applyTransition(pauseSession(sessionRef.current, now));
    } else if (sessionRef.current.status === 'paused') {
      applyTransition(resumeSession(sessionRef.current, now));
    }
  }, [applyTransition]);

  const handleNext = useCallback(() => {
    applyTransition(nextStep(sessionRef.current, Date.now(), false));
  }, [applyTransition]);

  const handleSkip = useCallback(() => {
    applyTransition(nextStep(sessionRef.current, Date.now(), true));
  }, [applyTransition]);

  const handleRepeat = useCallback(() => {
    applyTransition(repeatStep(sessionRef.current, Date.now()));
  }, [applyTransition]);

  const handleAbort = useCallback(() => {
    applyTransition(abortSession(sessionRef.current, Date.now()));
  }, [applyTransition]);

  const handleDownloadCsv = useCallback(() => {
    if (sessionRef.current.samples.length === 0) return;
    const csv = buildCalibrationCsv(sessionRef.current.samples);
    const filename = formatCalibrationCsvFilename(sessionRef.current.protocol.id);
    triggerCsvDownload(filename, csv);
  }, []);

  const canShareCsv = useMemo(() => canShareCsvFiles(), []);

  const handleShareCsv = useCallback(async () => {
    if (sessionRef.current.samples.length === 0) return;
    const csv = buildCalibrationCsv(sessionRef.current.samples);
    const filename = formatCalibrationCsvFilename(sessionRef.current.protocol.id);
    try {
      const result = await shareCsvFile(
        filename,
        csv,
        `IRT ${sessionRef.current.protocol.shortName}`,
      );
      if (result === 'unsupported') {
        triggerCsvDownload(filename, csv);
      }
    } catch (err) {
      setServoError(`Share CSV failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  return {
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
  };
}
