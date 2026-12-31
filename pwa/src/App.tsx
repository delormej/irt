import { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { formatHex } from './ant/framer';
import {
  AntPage,
  DeviceType,
  MIN_ANT_CHANNELS_FW,
  MIN_BLE_CPS_FW,
  RESISTANCE_MODE_LABELS,
  RawStreamConfig,
  SERVO_CALIBRATION_PRESETS,
  SERVO_LIMITS,
  SETTING_ANT_ERG_DIAG_ENABLED,
  TrainerMode,
  decodeAntChannelsFromSettings,
  decodeAntErgDiagFromSettings,
  decodeBleCpsFromSettings,
  decodeRawAccelF9,
  supportsAntChannels,
  supportsBleCps,
  supportsNegativeServoOffset,
} from './ant/irtProtocol';
import {
  StandingValidationMarkerDetails,
  StandingValidator,
  StandingValidatorSnapshot,
  loadAutoStreamAccel,
  saveAutoStreamAccel,
} from './model/standingValidator';
import {
  AutoRecordEvent,
  createInitialAutoRecordState,
  evaluateAutoRecordTransition,
  loadAutoRecordEnabled,
  saveAutoRecordEnabled,
} from './ant/autoRecord';
import {
  createInitialAutoStreamAccelState,
  evaluateAutoStreamAccelAction,
  recordAutoStreamAccelManualToggle,
  recordAutoStreamAccelPacket,
  recordAutoStreamAccelUnsupported,
} from './ant/rawStreamPolicy';
import {
  RideMetadata,
  loadRideMetadata,
  mergeRideMetadataWithTelemetry,
  normalizeRideMetadata,
  resolveLivePmAntId,
  saveRideMetadata,
} from './ant/rideMetadata';
import {
  FTMS_CONTROL_POINT_CHAR_UUID,
  FTMS_INDOOR_BIKE_DATA_CHAR_UUID,
  FTMS_STATUS_CHAR_UUID,
  FTMS_WHEEL_CIRCUMFERENCE_MAX_MM,
  FTMS_WHEEL_CIRCUMFERENCE_MIN_MM,
  CPS_MEASUREMENT_CHAR_UUID,
  formatHexBytes,
  formatShortUuid,
} from './ble/bleFtmsProtocol';
import {
  IRT_ADMIN_CMD_CHAR_UUID,
  IRT_ADMIN_EVT_CHAR_UUID,
} from './ble/bleIrtAdminProtocol';
import { ANT_CHANNEL_POWER_METER } from './ant/webusbAnt';
import {
  buildSettingsBackup,
  formatBackupSummary,
  parseSettingsBackup,
} from './ant/settingsBackup';
import { DfuPackage, parseDfuFile } from './dfu/dfuPackage';
import {
  downloadGithubDfuAsset,
  fetchGithubDfuReleases,
  formatBytes,
  GithubAssetCorsError,
  GithubDfuRelease,
  IRT_GITHUB_SLUG,
  IRT_RELEASES_PAGE_URL,
} from './dfu/githubReleases';
import {
  DfuProgress,
  flashNordicLegacyDfu,
  isWebBluetoothSupported,
} from './dfu/nordicLegacyDfu';
import {
  describeNrfErrorCode,
  describeResetReasons,
  formatBootUptime,
} from './ant/bootDiagnosticsInfo';
import { compareDiscoveredAntDevices, getAntSignalInfo } from './ant/signalQuality';
import {
  KPH_PER_MPS,
  convertSpeedInput,
  displaySpeedToMps,
  formatDeciMpsSpeed,
  mpsToDisplaySpeed,
  parseSpeedToDeciMps,
  SpeedUnit,
} from './ant/speedUnits';
import {
  convertWeightInput,
  formatWeightFromKg,
  parseWeightToKg,
  WeightUnit,
} from './ant/weightUnits';
import {
  SERVO_OFFSET_MAX,
  SERVO_OFFSET_MIN_FEC,
  PmPairingMode,
  resolvePowerAdjustWrite,
  validateAdjustSeconds,
  validateAverageSeconds,
  validateBasicPercent,
  validateBikeWeight,
  validateCrr,
  validateDrag,
  validateDraftingFactor,
  validateErgWatts,
  validateGapOffset,
  validateGradePercent,
  validateMinSpeed,
  validateNumberField,
  validatePmAntId,
  validateRiderWeight,
  validateRr,
  validateServoOffset,
  validateServoPosition,
  validateSmoothingSteps,
  validateWheelSizeMm,
  validateWindCoeff,
  validateWindSpeed,
  warnAdjustBelowAverage,
} from './ant/settingsValidation';
import { BootDiagnosticsCard } from './components/BootDiagnosticsCard';
import { CalibrationLabView } from './components/CalibrationLabView';
import { CloudConsoleView } from './components/CloudConsoleView';
import { ErgDiagnosticsCard } from './components/ErgDiagnosticsCard';
import { useCloudStream } from './cloud/useCloudStream';
import type { FirmwareRecommendedSettings } from './cloud/cloudTypes';
import { LedReferenceModal } from './components/LedReferenceCard';
import {
  RIDER_SIZE_PRESETS,
  RideView,
  RideViewProps,
  SURFACE_PRESETS,
  formatRiderWindCoeff,
  resolvePmPairedToRoller,
  resolveRideCadence,
  toggleAeroBikeWindCoeff,
} from './components/RideView';
import {
  getCurrentStep as getCalibrationCurrentStep,
  getStepRemainingSec as getCalibrationStepRemainingSec,
} from './calibration/calibrationSession';
import { useCalibrationSession } from './hooks/useCalibrationSession';
import { GearSetupCard } from './components/GearSetupCard';
import { useGearEstimator } from './hooks/useGearEstimator';
import { normalizeGearConfig } from './model/gearConfigStorage';
import { ServoModelExplorerView } from './components/ServoModelExplorerView';
import { SettingsReferenceModal } from './components/SettingsReferenceCard';
import { SpinDownCalibrationCard } from './components/SpinDownCalibrationCard';
import {
  BatteryChargingIcon,
  BikeIcon,
  BluetoothIcon,
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  InfoIcon,
  InsightsIcon,
  LightbulbIcon,
  LinkIcon,
  MemoryIcon,
  MoonIcon,
  MoreHorizIcon,
  PauseIcon,
  PlayIcon,
  PowerSettingsIcon,
  RecordDotIcon,
  ReplayIcon,
  ScienceIcon,
  SensorsIcon,
  SidebarIcon,
  SignalBarsIcon,
  SpeedIcon,
  StopIcon,
  SunIcon,
  SwapHorizIcon,
  TerminalIcon,
  TuneIcon,
  UsbIcon,
  WarningIcon,
} from './components/m3/Icons';
import { MdSwitch } from './components/m3/MdSwitch';
import { useTrainerDevice } from './hooks/useTrainerDevice';
import { shouldHoldWakeLock, useWakeLock } from './hooks/useWakeLock';

const DEVICE_TYPE_LABELS: Record<number, string> = {
  [DeviceType.BIKE_POWER]: 'Bike Power (0x0B)',
  [DeviceType.CONTROLS]: 'Controls (0x10)',
  [DeviceType.FEC]: 'FE-C Trainer (0x11)',
  [DeviceType.HEART_RATE]: 'Heart Rate (0x78)',
  [DeviceType.BIKE_SPEED_CADENCE]: 'Bike Speed & Cadence (0x79)',
  [DeviceType.BIKE_CADENCE]: 'Bike Cadence (0x7A)',
  [DeviceType.BIKE_SPEED]: 'Bike Speed (0x7B)',
  [DeviceType.STRIDE_SPEED_DISTANCE]: 'Stride Speed & Distance (0x7C)',
};

const getSignalInfo = getAntSignalInfo;

type NavTab = 'ride' | 'calibration' | 'explorer' | 'cloud' | 'bench' | 'firmware';
type ThemeMode = 'dark' | 'light';

const NAV_ITEMS: { id: NavTab; label: string; shortLabel: string; title: string }[] = [
  { id: 'ride', label: 'Live Ride', shortLabel: 'Ride', title: 'Live Ride' },
  {
    id: 'calibration',
    label: 'Calibration',
    shortLabel: 'Calibrate',
    title: 'Calibration',
  },
  {
    id: 'explorer',
    label: 'Model Explorer',
    shortLabel: 'Model',
    title: 'Magnet Servo Model Explorer',
  },
  {
    id: 'cloud',
    label: 'Cloud Console',
    shortLabel: 'Cloud',
    title: 'Cloud Telemetry & Analytics',
  },
  { id: 'bench', label: 'Bench & Settings', shortLabel: 'Bench', title: 'Bench & Settings' },
  {
    id: 'firmware',
    label: 'Firmware Update',
    shortLabel: 'Firmware',
    title: 'Firmware Update',
  },
];

const MOBILE_PRIMARY_NAV_IDS: NavTab[] = ['ride', 'calibration', 'firmware'];
const MOBILE_PRIMARY_NAV_ITEMS = MOBILE_PRIMARY_NAV_IDS.map((id) =>
  NAV_ITEMS.find((item) => item.id === id)!,
);
const MOBILE_OVERFLOW_NAV_ITEMS = NAV_ITEMS.filter(
  (item) => !MOBILE_PRIMARY_NAV_IDS.includes(item.id),
);

const WHEEL_SIZE_PRESETS = [
  { label: '700×23c', mm: 2096 },
  { label: '700×25c', mm: 2105 },
  { label: '700×28c', mm: 2136 },
  { label: '700×32c', mm: 2155 },
] as const;

function getInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem('irt-m3-theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage errors in sandboxed iframes
  }
  return 'light';
}

function getInitialWeightUnit(): WeightUnit {
  if (typeof window === 'undefined') return 'kg';
  try {
    const saved = window.localStorage.getItem('irt-weight-unit');
    if (saved === 'kg' || saved === 'lbs') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'kg';
}

function getInitialSpeedUnit(): SpeedUnit {
  if (typeof window === 'undefined') return 'mph';
  try {
    const saved = window.localStorage.getItem('irt-speed-unit');
    if (saved === 'kph' || saved === 'mph') return saved;
  } catch {
    // Ignore storage errors
  }
  return 'mph';
}

function getInitialNavHidden(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem('irt-nav-hidden') === 'true';
  } catch {
    // Ignore storage errors in sandboxed iframes
    return false;
  }
}

function clampSliderValue(raw: string, min: number, max: number, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

const BLE_CONTROL_CHAR_SHORT = formatShortUuid(FTMS_CONTROL_POINT_CHAR_UUID);
const BLE_ADMIN_CHARS_SHORT = new Set([
  formatShortUuid(IRT_ADMIN_CMD_CHAR_UUID),
  formatShortUuid(IRT_ADMIN_EVT_CHAR_UUID),
]);
const BLE_TELEMETRY_CHARS_SHORT = new Set([
  formatShortUuid(FTMS_STATUS_CHAR_UUID),
  formatShortUuid(FTMS_INDOOR_BIKE_DATA_CHAR_UUID),
  formatShortUuid(CPS_MEASUREMENT_CHAR_UUID),
]);

const BLE_TRAINER_MODE_LABELS: Record<TrainerMode, string> = {
  standard: 'Standard',
  resistance: 'Basic (%)',
  erg: 'ERG',
  simulation: 'Simulation',
};

export function App() {
  const trainer = useTrainerDevice();
  const ant = trainer.ant;
  const ble = trainer.ble;
  const blePm = trainer.blePm;
  const caps = trainer.capabilities;
  const isBleMode = trainer.transportMode === 'ble';
  const isBleConnected = ble.connectionState === 'connected';
  const cloud = useCloudStream({
    transportMode: trainer.transportMode,
    isConnected: trainer.isConnected,
    recording: trainer.recording,
    magnetType: trainer.fecMagCal?.magnetType,
    subscribeRawLogLine: trainer.subscribeRawLogLine,
    getSessionMetadata: trainer.getSessionMetadata,
  });
  const handleApplyCloudSettings = async (settings: FirmwareRecommendedSettings) => {
    if (!caps.canReadWriteSettings) return;
    const patch: { drag?: number; rr?: number; persist: boolean } = { persist: true };
    if (typeof settings.drag === 'number' && Number.isFinite(settings.drag)) {
      patch.drag = settings.drag;
      setDragVal(String(settings.drag));
    }
    if (typeof settings.rr === 'number' && Number.isFinite(settings.rr)) {
      patch.rr = settings.rr;
      setRrVal(String(settings.rr));
    }
    if (patch.drag !== undefined || patch.rr !== undefined) {
      await trainer.writeFecSettings(patch);
    }
  };
  const resolvedCadence = resolveRideCadence({
    telemetry: trainer.telemetry,
    powerMeterTelemetry: trainer.powerMeterTelemetry,
    powerMeterConnectionState: trainer.powerMeterConnectionState,
  });
  const latestRideSampleTs =
    trainer.rideSamples.length > 0
      ? trainer.rideSamples[trainer.rideSamples.length - 1].timestampMs
      : 0;
  const gear = useGearEstimator({
    enabled: resolvedCadence.source !== null && trainer.activeDevice !== null,
    speedMps: trainer.telemetry.speedMps ?? null,
    cadenceRpm: resolvedCadence.cadenceRpm,
    powerW:
      trainer.powerMeterTelemetry?.instantPowerW ?? trainer.telemetry.instantPowerW ?? null,
    sampleKey: latestRideSampleTs,
    onShiftEvent: (est) => {
      if (!est.shiftEvent) return;
      if (!trainer.recording && !cloud.isStreaming) return;
      trainer.recordMarker('shift_event', {
        development_m: est.developmentM !== null ? Number(est.developmentM.toFixed(3)) : null,
        gear_ratio: est.gearRatio !== null ? Number(est.gearRatio.toFixed(3)) : null,
        gear_front: est.gearFront,
        gear_rear: est.gearRear,
        shift_event: est.shiftEvent,
      });
    },
    onGearOverride: (override) => {
      if (!trainer.recording && !cloud.isStreaming) return;
      trainer.recordMarker('gear_ring_swap', {
        reason: override.reason,
        previous_front: override.previousFront,
        previous_rear: override.previousRear,
        previous_label: override.previousLabel,
        previous_ratio: Number(override.previousRatio.toFixed(4)),
        gear_front: override.newFront,
        gear_rear: override.newRear,
        gear_label: override.newLabel,
        gear_ratio: Number(override.newRatio.toFixed(4)),
        raw_ratio: override.rawRatio !== null ? Number(override.rawRatio.toFixed(4)) : null,
        calibrated_ratio:
          override.calibratedRatio !== null ? Number(override.calibratedRatio.toFixed(4)) : null,
        development_m:
          override.developmentM !== null ? Number(override.developmentM.toFixed(3)) : null,
        speed_mps: override.speedMps !== null ? Number(override.speedMps.toFixed(3)) : null,
        cadence_rpm: override.cadenceRpm,
        power_w: override.powerW,
        scale_factor: Number(override.scaleFactor.toFixed(5)),
        measured_wheel_circumference_mm: override.measuredWheelCircumferenceMm,
      });
    },
  });
  const [activeTab, setActiveTab] = useState<NavTab>('bench');
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [navHidden, setNavHidden] = useState<boolean>(getInitialNavHidden);
  const {
    needRefresh: [pwaNeedRefresh, setPwaNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();
  const appVersionLabel = `v${__APP_VERSION__} · ${__GIT_SHA__}`;

  useEffect(() => {
    if (!mobileMoreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMoreOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMoreOpen]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('irt-m3-theme', theme);
    } catch {
      // Ignore storage errors in sandboxed iframes
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0e1416' : '#f5fafb');
    }
  }, [theme]);

  useEffect(() => {
    try {
      window.localStorage.setItem('irt-nav-hidden', String(navHidden));
    } catch {
      // Ignore storage errors in sandboxed iframes
    }
  }, [navHidden]);

  // Manual connect fields
  const [manualId, setManualId] = useState('0');
  const [manualPmId, setManualPmId] = useState('0');
  const [showAllDevices, setShowAllDevices] = useState(false);
  const [manualEntryOpen, setManualEntryOpen] = useState(false);

  // Expandable Connection card: keep open until the user clicks Hide,
  // auto-hide once per ANT+ roller connection when a power meter is already paired to the roller,
  // auto-hide once per BLE FTMS connection, and auto-expand on disconnect or transport switch.
  const isAnyDeviceConnected = isBleMode
    ? isBleConnected
    : ant.deviceConnectionState === 'connected' || ant.powerMeterConnectionState === 'connected';
  const rollerPairedPmId = ant.fecPowerAdjust?.powerMeterId ?? null;
  const isRollerPmAuto = rollerPairedPmId === 0;
  const isRollerPmSpecific =
    rollerPairedPmId !== null && rollerPairedPmId > 0 && rollerPairedPmId < 0xffff;
  const hasRollerPairedPm =
    isRollerPmSpecific || (isRollerPmAuto && Boolean(ant.extraInfo?.powerMeterConnected));
  const [scanCardExpanded, setScanCardExpanded] = useState<boolean>(!isAnyDeviceConnected);
  const prevAnyConnectedRef = useRef<boolean>(isAnyDeviceConnected);
  const autoHiddenForRollerRef = useRef<string | null>(null);
  const autoHiddenForBleRef = useRef<string | null>(null);
  const prevTransportRef = useRef(trainer.transportMode);

  useEffect(() => {
    if (prevTransportRef.current !== trainer.transportMode) {
      prevTransportRef.current = trainer.transportMode;
      autoHiddenForBleRef.current = null;
      autoHiddenForRollerRef.current = null;
      setScanCardExpanded(true);
    }
  }, [trainer.transportMode]);

  useEffect(() => {
    if (isBleMode) {
      if (!isBleConnected) {
        autoHiddenForBleRef.current = null;
        if (prevAnyConnectedRef.current) {
          setScanCardExpanded(true);
        }
      } else {
        const bleKey = ble.deviceId ?? ble.deviceName ?? 'ble-connected';
        if (autoHiddenForBleRef.current !== bleKey) {
          autoHiddenForBleRef.current = bleKey;
          setScanCardExpanded(false);
        }
      }
      prevAnyConnectedRef.current = isAnyDeviceConnected;
      return;
    }

    if (!ant.stickConnected || !ant.activeDevice) {
      autoHiddenForRollerRef.current = null;
    }
    if (!ant.stickConnected || (prevAnyConnectedRef.current && !isAnyDeviceConnected)) {
      setScanCardExpanded(true);
    } else if (
      ant.activeDevice &&
      ant.deviceConnectionState === 'connected' &&
      hasRollerPairedPm &&
      autoHiddenForRollerRef.current !== `${ant.activeDevice.deviceId}`
    ) {
      autoHiddenForRollerRef.current = `${ant.activeDevice.deviceId}`;
      setScanCardExpanded(false);
    }
    prevAnyConnectedRef.current = isAnyDeviceConnected;
  }, [
    isBleMode,
    isBleConnected,
    ble.deviceId,
    ble.deviceName,
    ant.stickConnected,
    ant.activeDevice,
    ant.deviceConnectionState,
    isAnyDeviceConnected,
    hasRollerPairedPm,
  ]);

  // Servo & trainer mode controls
  const [trainerMode, setTrainerMode] = useState<TrainerMode | null>(null);
  const liveRollerMode = trainer.trainerMode;
  useEffect(() => {
    setTrainerMode(liveRollerMode);
  }, [liveRollerMode]);
  const [servoInput, setServoInput] = useState<number>(SERVO_LIMITS.PARKED_OFF);
  const lastLiveServoRef = useRef<number | undefined>(undefined);
  const servoEditingRef = useRef(false);
  const pendingServoSyncRef = useRef(false);
  const scheduleServoSync = () => {
    servoEditingRef.current = false;
    pendingServoSyncRef.current = true;
  };
  useEffect(() => {
    if (trainer.extraInfo === null) {
      lastLiveServoRef.current = undefined;
      pendingServoSyncRef.current = false;
      return;
    }
    const pos = trainer.extraInfo.servoPosition;
    const changed = pos !== lastLiveServoRef.current;
    lastLiveServoRef.current = pos;
    if (!servoEditingRef.current && (changed || pendingServoSyncRef.current)) {
      pendingServoSyncRef.current = false;
      setServoInput(pos);
    }
  }, [trainer.extraInfo]);
  const [resInput, setResInput] = useState('25');
  const [powerInput, setPowerInput] = useState('200');
  const [gradeInput, setGradeInput] = useState('3.0');
  const [crrInput, setCrrInput] = useState('0.0040');
  const [windCoeffInput, setWindCoeffInput] = useState('0.51');
  const [windSpeedInput, setWindSpeedInput] = useState('0');
  const [draftingInput, setDraftingInput] = useState('1.00');
  const [aeroBike, setAeroBike] = useState(false);

  // Calibration & user profile form fields
  const [weightUnit, setWeightUnit] = useState<WeightUnit>(getInitialWeightUnit);
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>(getInitialSpeedUnit);
  const [weightInput, setWeightInput] = useState('');
  const [wheelMm, setWheelMm] = useState('');
  const [bleWheelMm, setBleWheelMm] = useState('2096');
  const [servoOffset, setServoOffset] = useState('');
  const [dragVal, setDragVal] = useState('');
  const [rrVal, setRrVal] = useState('');
  const [gapOffset, setGapOffset] = useState('0');
  const [persistSettings, setPersistSettings] = useState(true);
  const [showSettingsRef, setShowSettingsRef] = useState(false);
  const [showLedRef, setShowLedRef] = useState(false);
  const [showSleepConfirm, setShowSleepConfirm] = useState(false);
  const [showAdvancedCalibration, setShowAdvancedCalibration] = useState(false);

  // Phase 20.1: Persisted Ride Metadata + Auto-Record ("Always record rides")
  const [savedRideMetadata, setSavedRideMetadata] = useState<RideMetadata>(() =>
    loadRideMetadata(),
  );
  const [autoRecordEnabled, setAutoRecordEnabled] = useState<boolean>(() =>
    loadAutoRecordEnabled(),
  );
  const [autoStreamAccel, setAutoStreamAccel] = useState<boolean>(() => loadAutoStreamAccel());
  const standingValidatorRef = useRef<StandingValidator>(new StandingValidator());
  const [standingSnapshot, setStandingSnapshot] = useState<StandingValidatorSnapshot>(() =>
    standingValidatorRef.current.getSnapshot(Date.now()),
  );
  const [recentStandingConfirmation, setRecentStandingConfirmation] =
    useState<StandingValidationMarkerDetails | null>(null);
  const standingToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoStreamAccelStateRef = useRef(createInitialAutoStreamAccelState());
  const autoRecordStateRef = useRef(createInitialAutoRecordState(autoRecordEnabled));
  const rideStartDrumTempRef = useRef<number | null>(null);
  const prevTrainerConnectedForAutoRecRef = useRef<boolean>(false);
  const prevWorkoutActiveForAutoRecRef = useRef<boolean>(false);
  const prevLiveModeForAutoRecRef = useRef<TrainerMode | null>(null);

  const handleRideMetadataChange = (next: RideMetadata) => {
    setSavedRideMetadata(next);
    saveRideMetadata(next);
  };

  useEffect(() => {
    if (!showSleepConfirm) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowSleepConfirm(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showSleepConfirm]);
  const [skipWarmup, setSkipWarmup] = useState(false);
  const [calibrationLabOpen, setCalibrationLabOpen] = useState(false);

  // Weight & FE-C power meter pairing (0xF3) fields
  const [bikeWeightInput, setBikeWeightInput] = useState(() =>
    formatWeightFromKg(9.0, getInitialWeightUnit()),
  );
  const [pmMode, setPmMode] = useState<PmPairingMode>('disabled');
  const [pmIdInput, setPmIdInput] = useState('0');
  const [tempUnpairedPmId, setTempUnpairedPmId] = useState<number | null>(null);
  const [pmAdjustSec, setPmAdjustSec] = useState('3');
  const [pmAverageSec, setPmAverageSec] = useState('3');
  const [pmSmoothing, setPmSmoothing] = useState('4');
  const [pmMinSpeed, setPmMinSpeed] = useState('0.0');

  // Log filter & collapsed state
  const [logFilter, setLogFilter] = useState<'all' | 'tx' | 'irt' | 'pm'>('all');
  const [bleLogFilter, setBleLogFilter] = useState<'all' | 'control' | 'admin' | 'telemetry' | 'tx'>('all');
  const [packetLogExpanded, setPacketLogExpanded] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // BLE DFU firmware update state (bootloader v1.3+ custom Inside Ride UUID)
  const [dfuSource, setDfuSource] = useState<'local' | 'github'>('local');
  const [dfuPackage, setDfuPackage] = useState<DfuPackage | null>(null);
  const [dfuFlashing, setDfuFlashing] = useState(false);
  const [dfuProgress, setDfuProgress] = useState<DfuProgress | null>(null);
  const [dfuError, setDfuError] = useState<string | null>(null);
  const [dfuFallbackUrl, setDfuFallbackUrl] = useState<string | null>(null);
  const [ghReleases, setGhReleases] = useState<GithubDfuRelease[]>([]);
  const [ghReleasesLoaded, setGhReleasesLoaded] = useState(false);
  const [ghLoadingList, setGhLoadingList] = useState(false);
  const [ghDownloading, setGhDownloading] = useState(false);
  const [ghWarning, setGhWarning] = useState<string | null>(null);
  const [selectedReleaseTag, setSelectedReleaseTag] = useState('');
  const [selectedAssetName, setSelectedAssetName] = useState('');
  const webBleSupported = trainer.webBleSupported || isWebBluetoothSupported();

  const calibration = useCalibrationSession({
    transportMode: trainer.transportMode,
    canMoveServo: caps.canMoveServo,
    canReadWriteSettings: caps.canReadWriteSettings,
    bleFtmsSupported: !isBleMode || ble.ftmsSupported,
    bleHasControl: !isBleMode || ble.hasControl,
    activeDevice: trainer.activeDevice,
    connectionState: trainer.deviceConnectionState,
    powerMeterTelemetry: trainer.powerMeterTelemetry,
    recording: trainer.recording,
    extraInfo: trainer.extraInfo,
    telemetry: trainer.telemetry,
    fecPowerAdjust: caps.canReadWriteSettings ? trainer.fecPowerAdjust : null,
    onMoveServo: async (pos) => {
      if (caps.canMoveServo) {
        setTrainerMode('resistance');
        setServoInput(pos);
        await trainer.moveServo(pos);
      }
    },
    onSetTargetPower: async (watts) => {
      setTrainerMode(watts === 0 && isBleMode && !caps.canMoveServo ? 'standard' : 'erg');
      setPowerInput(String(watts));
      await trainer.setTargetPower(watts);
    },
    onSetTrackResistance: async (gradePct) => {
      setTrainerMode('simulation');
      setGradeInput(String(gradePct));
      await trainer.setTrackResistance(gradePct);
    },
    onSetBasicResistance: async (basicPct) => {
      setTrainerMode('resistance');
      setResInput(String(basicPct));
      await trainer.setBasicResistance(basicPct);
    },
    onWritePowerAdjust: caps.canReadWriteSettings ? trainer.writeFecPowerAdjust : undefined,
    onStartRecording: async () => {
      await trainer.startRecording(false);
    },
    onStopRecording: trainer.stopRecording,
    onRecordMarker: trainer.recordMarker,
  });

  // Capture ride-start drum temperature once per connected session
  useEffect(() => {
    if (!trainer.isConnected) {
      rideStartDrumTempRef.current = null;
      return;
    }
    if (rideStartDrumTempRef.current === null && trainer.extraInfo?.temperature !== undefined) {
      rideStartDrumTempRef.current = trainer.extraInfo.temperature;
    }
  }, [trainer.isConnected, trainer.extraInfo?.temperature]);

  const spinDownSummaryLabel = trainer.spinDownResponse
    ? `${trainer.spinDownResponse.spinDownSuccess ? 'Pass' : 'Fail'}${
        trainer.spinDownResponse.spinDownTimeMs !== undefined
          ? ` (${trainer.spinDownResponse.spinDownTimeMs} ms)`
          : ''
      }`
    : null;

  const effectiveRideMetadata = mergeRideMetadataWithTelemetry(savedRideMetadata, {
    rollerFirmware: trainer.productInfo?.swRevision ?? null,
    magnetType: trainer.fecMagCal?.magnetType ?? null,
    servoOffset: trainer.fecSettings?.servoOffset ?? null,
    kGap: trainer.fecMagCal?.kGap ?? null,
    spinDownResult: spinDownSummaryLabel,
    drumTempC: rideStartDrumTempRef.current ?? trainer.extraInfo?.temperature ?? null,
    powerAdjustSeconds: trainer.fecPowerAdjust?.adjustSeconds ?? null,
    powerAverageSeconds: trainer.fecPowerAdjust?.averageSeconds ?? null,
    smoothingSteps: trainer.fecPowerAdjust?.servoSmoothingSteps ?? null,
    pmAntId: resolveLivePmAntId({
      fecPowerAdjustId: trainer.fecPowerAdjust?.powerMeterId ?? null,
      powerMeterDeviceId: trainer.powerMeterDevice?.deviceId ?? null,
      isBleMode,
      powerMeterHasRealId: trainer.powerMeterHasRealId,
    }),
    riderWeightKg: trainer.fecUserConfig?.userWeightKg ?? null,
  });

  useEffect(() => {
    trainer.setRideMetadata(effectiveRideMetadata);
  }, [trainer.setRideMetadata, effectiveRideMetadata]);

  const dispatchAutoRecord = (event: AutoRecordEvent) => {
    autoRecordStateRef.current = {
      ...autoRecordStateRef.current,
      isRecording: trainer.recording,
    };
    const decision = evaluateAutoRecordTransition(autoRecordStateRef.current, event);
    autoRecordStateRef.current = decision.nextState;
    if (decision.action === 'start') {
      void trainer
        .startRecording(decision.preferStream, { fallbackToMemoryOnNoGesture: true })
        .then((ok) => {
          if (!ok) {
            autoRecordStateRef.current = evaluateAutoRecordTransition(autoRecordStateRef.current, {
              type: 'start_cancelled',
            }).nextState;
          }
        });
    } else if (decision.action === 'stop') {
      void trainer.stopRecording();
    }
  };

  const handleAutoRecordToggle = (enabled: boolean) => {
    setAutoRecordEnabled(enabled);
    saveAutoRecordEnabled(enabled);
    dispatchAutoRecord({ type: 'toggle_changed', enabled });
  };

  const isSpinDownActive =
    trainer.spinDownStage !== 'idle' &&
    trainer.spinDownStage !== 'passed' &&
    trainer.spinDownStage !== 'failed';

  const makeOnUnsupported = (capturedKey: string | null) => () => {
    if (capturedKey !== null && autoStreamAccelStateRef.current.connectedKey === capturedKey) {
      autoStreamAccelStateRef.current = recordAutoStreamAccelUnsupported(
        autoStreamAccelStateRef.current,
      );
    }
  };

  const autoStreamContextRef = useRef({
    isBleMode,
    isBleConnected,
    adminSupported: ble.adminSupported,
    deviceKey: ble.deviceId ?? ble.deviceName ?? null,
    autoStreamAccel,
    rawStreamConfig: ble.rawStreamConfig,
    speedMps: trainer.telemetry.speedMps ?? null,
    calibrationActive: isSpinDownActive,
    setRawStream: trainer.setRawStream,
  });
  autoStreamContextRef.current = {
    isBleMode,
    isBleConnected,
    adminSupported: ble.adminSupported,
    deviceKey: ble.deviceId ?? ble.deviceName ?? null,
    autoStreamAccel,
    rawStreamConfig: ble.rawStreamConfig,
    speedMps: trainer.telemetry.speedMps ?? null,
    calibrationActive: isSpinDownActive,
    setRawStream: trainer.setRawStream,
  };

  const evaluateAutoStreamAccelRef = useRef<(nowMs: number) => void>(() => {});
  evaluateAutoStreamAccelRef.current = (nowMs: number) => {
    const ctx = autoStreamContextRef.current;
    const decision = evaluateAutoStreamAccelAction(autoStreamAccelStateRef.current, {
      isBleConnected: ctx.isBleMode && ctx.isBleConnected,
      adminSupported: ctx.adminSupported,
      deviceKey: ctx.deviceKey,
      autoStreamAccel: ctx.autoStreamAccel,
      rawStreamAccelConfig: ctx.rawStreamConfig.accel,
      speedMps: ctx.speedMps,
      calibrationActive: ctx.calibrationActive,
      nowMs,
    });
    autoStreamAccelStateRef.current = decision.nextState;
    if (decision.action === 'start_initial' || decision.action === 'restart_silent') {
      const capturedKey = autoStreamAccelStateRef.current.connectedKey;
      void ctx.setRawStream(
        { ticks: ctx.rawStreamConfig.ticks, accel: true },
        {
          silent: true,
          onUnsupported: makeOnUnsupported(capturedKey),
        },
      );
    }
  };

  const handleManualSetRawStream = (next: RawStreamConfig) => {
    if (next.accel !== trainer.rawStreamConfig.accel) {
      autoStreamAccelStateRef.current = recordAutoStreamAccelManualToggle(
        autoStreamAccelStateRef.current,
        next.accel,
        Date.now(),
      );
    }
    const capturedKey = autoStreamAccelStateRef.current.connectedKey;
    void trainer
      .setRawStream(next, {
        onUnsupported: makeOnUnsupported(capturedKey),
      })
      .catch(() => {});
  };

  const handleAutoStreamAccelChange = (enabled: boolean) => {
    setAutoStreamAccel(enabled);
    saveAutoStreamAccel(enabled);
    if (enabled && caps.canStreamRaw && trainer.isConnected) {
      autoStreamAccelStateRef.current = recordAutoStreamAccelManualToggle(
        autoStreamAccelStateRef.current,
        true,
        Date.now(),
      );
      if (!trainer.rawStreamConfig.accel && !autoStreamAccelStateRef.current.unsupported) {
        const capturedKey = autoStreamAccelStateRef.current.connectedKey;
        void trainer
          .setRawStream(
            { ticks: trainer.rawStreamConfig.ticks, accel: true },
            {
              onUnsupported: makeOnUnsupported(capturedKey),
            },
          )
          .catch(() => {});
      }
    }
  };

  const recordStandingValidationRef = useRef<(details: StandingValidationMarkerDetails) => void>(
    () => {},
  );
  recordStandingValidationRef.current = (details: StandingValidationMarkerDetails) => {
    trainer.recordMarker('standing_validation', { ...details });
    setRecentStandingConfirmation(details);
    if (standingToastTimerRef.current !== null) {
      clearTimeout(standingToastTimerRef.current);
    }
    standingToastTimerRef.current = setTimeout(() => {
      standingToastTimerRef.current = null;
      setRecentStandingConfirmation(null);
    }, 3000);
  };

  const handleRejectStanding = () => {
    const now = Date.now();
    const details = standingValidatorRef.current.rejectActiveEpisode(now);
    setStandingSnapshot(standingValidatorRef.current.getSnapshot(now));
    if (details) {
      recordStandingValidationRef.current(details);
    }
  };

  // Subscribe directly to raw 0xF9 accel stream packets with zero per-packet React state churn
  useEffect(() => {
    trainer.setRawStreamListener((pkt) => {
      if (pkt.page === AntPage.IRT_RAW_ACCEL) {
        try {
          const decoded = decodeRawAccelF9(pkt.raw);
          if (decoded.samplesG.length > 0) {
            autoStreamAccelStateRef.current = recordAutoStreamAccelPacket(
              autoStreamAccelStateRef.current,
              pkt.timestampMs,
            );
          }
          const verdict = standingValidatorRef.current.pushAccelPacket(decoded, pkt.timestampMs);
          if (verdict) {
            recordStandingValidationRef.current(verdict);
          }
        } catch {
          // Ignore malformed 0xF9 frame safely
        }
      }
    });
    return () => {
      trainer.setRawStreamListener(null);
    };
  }, [trainer.setRawStreamListener]);

  // Feed trainer speed and cadence into StandingValidator
  useEffect(() => {
    if (!trainer.isConnected) {
      standingValidatorRef.current.reset();
      setStandingSnapshot(standingValidatorRef.current.getSnapshot(Date.now()));
      return;
    }
    const now = Date.now();
    const verdict = standingValidatorRef.current.pushTelemetry(
      {
        speedMps: trainer.telemetry.speedMps ?? null,
        cadenceRpm: resolvedCadence.cadenceRpm,
      },
      now,
    );
    if (verdict) {
      recordStandingValidationRef.current(verdict);
    }
  }, [
    trainer.isConnected,
    trainer.telemetry.speedMps,
    resolvedCadence.cadenceRpm,
  ]);

  // Refresh observe-only 0xF7 standing flag on every incoming 0xF7 frame so stale flags can expire
  useEffect(() => {
    if (!trainer.isConnected) return;
    const now = Date.now();
    const verdict = standingValidatorRef.current.pushTelemetry(
      { fwStandingFlag: Boolean(trainer.ergDiagF7?.standingFreeze) },
      now,
    );
    if (verdict) {
      recordStandingValidationRef.current(verdict);
    }
  }, [trainer.isConnected, trainer.ergDiagF7]);

  // 4 Hz UI snapshot & release-hold timer tick while connected
  useEffect(() => {
    if (!trainer.isConnected) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      evaluateAutoStreamAccelRef.current(now);
      const verdict = standingValidatorRef.current.tick(now);
      if (verdict) {
        recordStandingValidationRef.current(verdict);
      }
      setStandingSnapshot(standingValidatorRef.current.getSnapshot(now));
    }, 250);
    return () => window.clearInterval(id);
  }, [trainer.isConnected]);

  // Cleanup standing toast timer on unmount
  useEffect(() => {
    return () => {
      if (standingToastTimerRef.current !== null) {
        clearTimeout(standingToastTimerRef.current);
      }
    };
  }, []);

  // Auto-start 0xF9 accel stream when BLE Admin connects (and reset state on disconnect)
  useEffect(() => {
    evaluateAutoStreamAccelRef.current(Date.now());
  }, [
    autoStreamAccel,
    ble.adminSupported,
    ble.deviceId,
    ble.deviceName,
    isBleConnected,
    isBleMode,
  ]);

  const handleManualStartRecording = () => {
    void trainer.startRecording(true).then((ok) => {
      if (ok) {
        autoRecordStateRef.current = evaluateAutoRecordTransition(autoRecordStateRef.current, {
          type: 'manual_start',
        }).nextState;
      }
    });
  };

  const handleManualStopRecording = () => {
    autoRecordStateRef.current = evaluateAutoRecordTransition(autoRecordStateRef.current, {
      type: 'manual_stop',
    }).nextState;
    void trainer.stopRecording();
  };

  useEffect(() => {
    const prev = prevTrainerConnectedForAutoRecRef.current;
    prevTrainerConnectedForAutoRecRef.current = trainer.isConnected;
    if (!prev && trainer.isConnected) {
      dispatchAutoRecord({ type: 'trainer_connected' });
    } else if (prev && !trainer.isConnected) {
      dispatchAutoRecord({ type: 'trainer_disconnected' });
    }
  }, [trainer.isConnected]);

  useEffect(() => {
    const active = calibration.session.status === 'running';
    const prev = prevWorkoutActiveForAutoRecRef.current;
    prevWorkoutActiveForAutoRecRef.current = active;
    if (!prev && active) {
      dispatchAutoRecord({ type: 'workout_started' });
    } else if (prev && !active && calibration.session.status !== 'paused') {
      dispatchAutoRecord({ type: 'workout_ended' });
    }
  }, [calibration.session.status]);

  useEffect(() => {
    const prev = prevLiveModeForAutoRecRef.current;
    prevLiveModeForAutoRecRef.current = liveRollerMode;
    if (
      prev !== liveRollerMode &&
      (liveRollerMode === 'erg' || liveRollerMode === 'simulation')
    ) {
      dispatchAutoRecord({ type: 'mode_activated', mode: liveRollerMode });
    }
  }, [liveRollerMode]);

  const wakeLock = useWakeLock(
    shouldHoldWakeLock({
      activeTab,
      dfuFlashing,
      spinDownStage: trainer.spinDownStage,
      calibrationRunning: calibration.session.status === 'running',
    }),
  );

  const selectedGhRelease =
    ghReleases.find((r) => r.tagName === selectedReleaseTag) ?? ghReleases[0] ?? null;
  const selectedGhAsset =
    selectedGhRelease?.assets.find((a) => a.name === selectedAssetName) ??
    selectedGhRelease?.assets[0] ??
    null;

  const loadGithubReleases = async () => {
    setGhLoadingList(true);
    setDfuError(null);
    setDfuFallbackUrl(null);
    setGhWarning(null);
    try {
      const result = await fetchGithubDfuReleases();
      setGhReleases(result.releases);
      setGhReleasesLoaded(true);
      if (result.warning) setGhWarning(result.warning);
      if (result.releases.length > 0) {
        const firstRel = result.releases[0];
        setSelectedReleaseTag((prev) =>
          result.releases.some((r) => r.tagName === prev) ? prev : firstRel.tagName,
        );
        setSelectedAssetName((prev) => {
          const activeRel = result.releases.find((r) => r.tagName === selectedReleaseTag) ?? firstRel;
          return activeRel.assets.some((a) => a.name === prev)
            ? prev
            : (activeRel.assets[0]?.name ?? '');
        });
      }
    } catch (err) {
      setGhReleasesLoaded(true);
      setDfuError(err instanceof Error ? err.message : String(err));
    } finally {
      setGhLoadingList(false);
    }
  };

  useEffect(() => {
    if (dfuSource === 'github' && !ghReleasesLoaded && !ghLoadingList) {
      void loadGithubReleases();
    }
  }, [dfuSource, ghReleasesLoaded, ghLoadingList]);

  const handleLoadGithubAsset = async () => {
    if (!selectedGhRelease || !selectedGhAsset) return;
    setDfuError(null);
    setDfuFallbackUrl(null);
    setDfuProgress(null);
    setGhDownloading(true);
    try {
      const parsed = await downloadGithubDfuAsset(selectedGhRelease, selectedGhAsset);
      setDfuPackage(parsed);
    } catch (err) {
      setDfuPackage(null);
      if (err instanceof GithubAssetCorsError) {
        setDfuFallbackUrl(err.browserDownloadUrl);
      }
      setDfuError(err instanceof Error ? err.message : String(err));
    } finally {
      setGhDownloading(false);
    }
  };

  const handleDfuFileChange = async (file: File | null) => {
    setDfuError(null);
    setDfuFallbackUrl(null);
    setDfuProgress(null);
    if (!file) {
      setDfuPackage(null);
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const parsed = parseDfuFile(file.name, buf);
      setDfuPackage(parsed);
    } catch (err) {
      setDfuPackage(null);
      setDfuError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFlashDfu = async () => {
    if (!dfuPackage) return;
    setDfuError(null);
    setDfuFlashing(true);
    try {
      await trainer.prepareForBleDfu();
      await flashNordicLegacyDfu(dfuPackage, setDfuProgress);
    } catch (err) {
      setDfuError(err instanceof Error ? err.message : String(err));
    } finally {
      setDfuFlashing(false);
    }
  };

  const handleWeightUnitChange = (nextUnit: WeightUnit) => {
    if (nextUnit === weightUnit) return;
    setWeightInput((prev) => convertWeightInput(prev, weightUnit, nextUnit));
    setBikeWeightInput((prev) => convertWeightInput(prev, weightUnit, nextUnit));
    setWeightUnit(nextUnit);
    try {
      window.localStorage.setItem('irt-weight-unit', nextUnit);
    } catch {
      // Ignore storage errors
    }
  };

  const handleSpeedUnitChange = (nextUnit: SpeedUnit) => {
    if (nextUnit === speedUnit) return;
    setPmMinSpeed((prev) => convertSpeedInput(prev, speedUnit, nextUnit));
    setWindSpeedInput((prev) => convertSpeedInput(prev, speedUnit, nextUnit));
    setSpeedUnit(nextUnit);
    try {
      window.localStorage.setItem('irt-speed-unit', nextUnit);
    } catch {
      // Ignore storage errors
    }
  };

  // Sync calibration inputs when device responds
  useEffect(() => {
    if (trainer.fecSettings) {
      setDragVal(String(trainer.fecSettings.drag));
      setRrVal(String(trainer.fecSettings.rr));
      setServoOffset(String(trainer.fecSettings.servoOffset));
    }
  }, [trainer.fecSettings]);

  useEffect(() => {
    if (ble.wheelCircumferenceMm !== null) {
      setBleWheelMm(String(Math.round(ble.wheelCircumferenceMm)));
    }
  }, [ble.wheelCircumferenceMm]);

  useEffect(() => {
    if (trainer.fecUserConfig) {
      setWeightInput(formatWeightFromKg(trainer.fecUserConfig.userWeightKg, weightUnit));
      setBikeWeightInput(formatWeightFromKg(trainer.fecUserConfig.bikeWeightKg, weightUnit));
      if (trainer.fecUserConfig.wheelSizeMm !== undefined) {
        setWheelMm(String(trainer.fecUserConfig.wheelSizeMm));
      }
    }
  }, [trainer.fecUserConfig, weightUnit]);

  const speedUnitRef = useRef<SpeedUnit>(speedUnit);
  speedUnitRef.current = speedUnit;

  useEffect(() => {
    if (trainer.fecPowerAdjust) {
      const id = trainer.fecPowerAdjust.powerMeterId;
      if (id === 0) {
        setPmMode('auto');
        setTempUnpairedPmId(null);
      } else if (id === 0xffff) {
        setPmMode('disabled');
      } else {
        setPmMode('specific');
        setPmIdInput(String(id));
        setTempUnpairedPmId(null);
      }
      setPmAdjustSec(String(trainer.fecPowerAdjust.adjustSeconds));
      setPmAverageSec(String(trainer.fecPowerAdjust.averageSeconds));
      setPmSmoothing(String(trainer.fecPowerAdjust.servoSmoothingSteps));
      setPmMinSpeed(
        formatDeciMpsSpeed(trainer.fecPowerAdjust.minAdjustSpeedMps, speedUnitRef.current),
      );
    } else {
      setPmMode('disabled');
      setPmIdInput('0');
      setPmAdjustSec('3');
      setPmAverageSec('3');
      setPmSmoothing('4');
      setPmMinSpeed('0.0');
    }
  }, [trainer.fecPowerAdjust]);

  useEffect(() => {
    setTempUnpairedPmId(null);
    setGapOffset('0');
    setDragVal('');
    setRrVal('');
    setServoOffset('');
    setGradeInput('3.0');
    setCrrInput('0.0040');
    setWindCoeffInput('0.51');
    setWindSpeedInput('0');
    setDraftingInput('1.00');
  }, [trainer.activeDevice]);

  useEffect(() => {
    if (trainer.fecMagCal) {
      setGapOffset(trainer.fecMagCal.uninitialized ? '0' : String(trainer.fecMagCal.gapOffset));
    }
  }, [trainer.fecMagCal]);

  useEffect(() => {
    if (ant.fecTrackResistance) {
      if (ant.fecTrackResistance.gradePct !== undefined) {
        setGradeInput(ant.fecTrackResistance.gradePct.toFixed(1));
      }
      if (ant.fecTrackResistance.crr !== undefined) {
        setCrrInput(ant.fecTrackResistance.crr.toFixed(4));
      }
    }
  }, [ant.fecTrackResistance]);

  useEffect(() => {
    if (ant.fecWindResistance) {
      if (ant.fecWindResistance.windCoeffKgPerM !== undefined) {
        setWindCoeffInput(ant.fecWindResistance.windCoeffKgPerM.toFixed(2));
      }
      if (ant.fecWindResistance.windSpeedKmh !== undefined) {
        const displaySpeed = mpsToDisplaySpeed(
          ant.fecWindResistance.windSpeedKmh / KPH_PER_MPS,
          speedUnit,
        );
        setWindSpeedInput(
          speedUnit === 'kph' ? String(Math.round(displaySpeed)) : displaySpeed.toFixed(1),
        );
      }
      if (ant.fecWindResistance.draftingFactor !== undefined) {
        setDraftingInput(ant.fecWindResistance.draftingFactor.toFixed(2));
      }
    }
  }, [ant.fecWindResistance, speedUnit]);

  const hasSettingsToBackup = Boolean(
    trainer.activeDevice &&
      (trainer.fecSettings || trainer.fecUserConfig || trainer.fecPowerAdjust || trainer.fecMagCal),
  );

  const handleBackupSettings = () => {
    if (!trainer.activeDevice) return;
    const backup = buildSettingsBackup({
      deviceId: trainer.activeDevice.deviceId,
      productInfo: trainer.productInfo,
      manufacturerInfo: trainer.manufacturerInfo,
      fecSettings: trainer.fecSettings,
      fecUserConfig: trainer.fecUserConfig,
      fecPowerAdjust: trainer.fecPowerAdjust,
      fecMagCal: trainer.fecMagCal,
      gearConfig: gear.gearConfig,
      rideMetadata: savedRideMetadata,
    });
    const json = JSON.stringify(backup, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const dateTag = new Date().toISOString().slice(0, 10);
    const a = document.createElement('a');
    a.href = url;
    a.download = `irt-settings-${trainer.activeDevice.deviceId || 'device'}-${dateTag}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRestoreFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const backup = parseSettingsBackup(text);
      const summary = formatBackupSummary(backup);
      const ok = window.confirm(
        `Restore these settings to the connected roller?${persistSettings ? ' (Will persist to flash)' : ' (RAM only — Persist to Flash is unchecked)'}\n\n${summary}`,
      );
      if (ok) {
        await trainer.restoreSettingsBackup(backup, persistSettings);
        const restoredGear = normalizeGearConfig(backup.gearConfig);
        if (restoredGear) {
          gear.setGearConfig(restoredGear);
        }
        const restoredRideMeta = normalizeRideMetadata(backup.rideMetadata);
        if (restoredRideMeta && Object.keys(restoredRideMeta).length > 0) {
          handleRideMetadataChange({ ...savedRideMetadata, ...restoredRideMeta });
        }
      }
    } catch (err) {
      window.alert(err instanceof Error ? err.message : String(err));
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const nearbyDevices = ant.discovered
    .filter((d) =>
      showAllDevices
        ? true
        : d.deviceType === DeviceType.FEC || d.deviceType === DeviceType.BIKE_POWER,
    )
    .filter((d) => {
      const isActiveRoller =
        ant.activeDevice?.deviceId === d.deviceId &&
        ant.activeDevice?.deviceType === d.deviceType;
      const isActivePm =
        ant.powerMeterDevice?.deviceId === d.deviceId &&
        ant.powerMeterDevice?.deviceType === d.deviceType;
      return !isActiveRoller && !isActivePm;
    })
    .sort(compareDiscoveredAntDevices);

  const appPmId = ant.powerMeterDevice?.deviceId ?? null;
  const isPmLinkedToRoller = Boolean(
    ant.activeDevice &&
      ant.powerMeterDevice &&
      appPmId !== null &&
      appPmId > 0 &&
      rollerPairedPmId === appPmId,
  );
  const canQuickPairAppPm = Boolean(
    ant.activeDevice &&
      ant.powerMeterDevice &&
      appPmId !== null &&
      appPmId > 0 &&
      !isPmLinkedToRoller,
  );
  const getFriendlyDeviceName = (deviceType: number) => {
    if (deviceType === DeviceType.FEC) return 'Smart Roller';
    if (deviceType === DeviceType.BIKE_POWER) return 'Bike Power Meter';
    return DEVICE_TYPE_LABELS[deviceType] ?? `ANT+ 0x${deviceType.toString(16)}`;
  };

  const devicePillClass =
    ant.deviceConnectionState === 'connected'
      ? 'ok'
      : ant.deviceConnectionState === 'searching'
        ? 'warn'
        : 'danger';

  const devicePillStatus =
    ant.deviceConnectionState === 'connected'
      ? ''
      : ant.deviceConnectionState === 'searching'
        ? ' · Searching…'
        : ' · Disconnected';

  // Input validation (red outlines + disabled Write/Set buttons on invalid values)
  const windSupported = caps.canControlWind;
  const draftingSupported = caps.canControlDrafting;
  const negServoOffsetSupported = supportsNegativeServoOffset(trainer.productInfo?.swRevision);

  const blePowerMinW = ble.powerRange?.minW ?? 0;
  const blePowerMaxW = ble.powerRange?.maxW ?? 2000;
  const servoErr = validateServoPosition(servoInput);
  const ergErr = isBleMode
    ? validateNumberField(powerInput, {
        min: blePowerMinW,
        max: blePowerMaxW,
        unit: 'W',
      })
    : validateErgWatts(powerInput);
  const basicErr = isBleMode
    ? validateNumberField(resInput, {
        min: 0,
        max: 100,
        integer: true,
        unit: '%',
      })
    : validateBasicPercent(resInput);
  const bleWheelErr = validateNumberField(bleWheelMm, {
    min: FTMS_WHEEL_CIRCUMFERENCE_MIN_MM,
    max: FTMS_WHEEL_CIRCUMFERENCE_MAX_MM,
    integer: true,
    unit: 'mm',
  });
  const gradeErr = validateGradePercent(gradeInput);
  const crrErr = validateCrr(crrInput);
  const windCoeffErr = validateWindCoeff(windCoeffInput);
  const windSpeedErr = validateWindSpeed(windSpeedInput, speedUnit);
  const draftingErr = draftingSupported ? validateDraftingFactor(draftingInput) : null;
  const simTrackValid = gradeErr === null && crrErr === null;
  const simWindValid =
    windCoeffErr === null && windSpeedErr === null && (!draftingSupported || draftingErr === null);
  const parsedWindSpeedKmh =
    windSpeedErr === null
      ? Math.round(displaySpeedToMps(Number(windSpeedInput), speedUnit) * KPH_PER_MPS)
      : 0;

  const fecSettingsLoaded = trainer.fecSettings !== null;
  const fecDragErr = fecSettingsLoaded ? validateDrag(dragVal, true) : null;
  const fecRrErr = fecSettingsLoaded ? validateRr(rrVal, true) : null;
  const fecServoOffsetErr = fecSettingsLoaded ? validateServoOffset(servoOffset, true) : null;
  const parsedServoOffsetNum =
    servoOffset.trim() !== '' && Number.isFinite(Number(servoOffset))
      ? Number(servoOffset)
      : null;
  const fecServoOffsetFwErr =
    fecSettingsLoaded &&
    !fecServoOffsetErr &&
    parsedServoOffsetNum !== null &&
    parsedServoOffsetNum < 0 &&
    !negServoOffsetSupported
      ? trainer.productInfo?.swRevision
        ? `Negative servo_offset requires FW >= 2.1.5 (connected: v${trainer.productInfo.swRevision})`
        : 'Waiting for firmware version — negative servo_offset requires FW >= 2.1.5'
      : null;
  const fecServoOffsetClipWarning =
    fecSettingsLoaded &&
    !fecServoOffsetErr &&
    !fecServoOffsetFwErr &&
    parsedServoOffsetNum !== null &&
    parsedServoOffsetNum < -101
      ? `Values below -101 clip at the 699 µs PWM floor (min user pos ≈ ${699 - parsedServoOffsetNum}).`
      : null;
  const fecSettingsValid =
    !fecDragErr && !fecRrErr && !fecServoOffsetErr && !fecServoOffsetFwErr;

  const fecUserLoaded = trainer.fecUserConfig !== null;
  const fecRiderWeightErr = fecUserLoaded ? validateRiderWeight(weightInput, weightUnit, true) : null;
  const fecBikeWeightErr = fecUserLoaded ? validateBikeWeight(bikeWeightInput, weightUnit, true) : null;
  const fecWheelErr = fecUserLoaded ? validateWheelSizeMm(wheelMm, true) : null;
  const fecUserCanWrite =
    fecUserLoaded &&
    !fecRiderWeightErr &&
    !fecBikeWeightErr &&
    !fecWheelErr &&
    Boolean(weightInput.trim() || bikeWeightInput.trim() || wheelMm.trim());

  const fecGapErr = trainer.activeDevice ? validateGapOffset(gapOffset) : null;
  const fecGapStrengthPct =
    gapOffset.trim() !== '' && Number.isFinite(Number(gapOffset))
      ? (100 + Number(gapOffset) * 0.1).toFixed(1)
      : '100.0';

  const fecPaLoaded = trainer.fecPowerAdjust !== null;
  const pmIdErr = fecPaLoaded ? validatePmAntId(pmIdInput, pmMode === 'specific') : null;
  const pmAdjustErr = fecPaLoaded ? validateAdjustSeconds(pmAdjustSec) : null;
  const pmAverageErr = fecPaLoaded ? validateAverageSeconds(pmAverageSec) : null;
  const pmAdjustAvgWarning = fecPaLoaded
    ? warnAdjustBelowAverage(pmAdjustSec, pmAverageSec)
    : null;
  const pmSmoothingErr = fecPaLoaded ? validateSmoothingSteps(pmSmoothing) : null;
  const pmMinSpeedErr = fecPaLoaded ? validateMinSpeed(pmMinSpeed, speedUnit) : null;
  const fecPaCanWrite =
    fecPaLoaded && !pmIdErr && !pmAdjustErr && !pmAverageErr && !pmSmoothingErr && !pmMinSpeedErr;

  const visibleLogs = ant.packetLogs.filter((entry) => {
    if (logFilter === 'tx') return entry.direction === 'TX';
    if (logFilter === 'pm') return entry.channel === ANT_CHANNEL_POWER_METER;
    if (logFilter === 'irt') {
      return (
        entry.channel !== ANT_CHANNEL_POWER_METER &&
        (entry.direction === 'TX' ||
          entry.page === AntPage.CALIBRATION_REQUEST_RESPONSE ||
          entry.page === AntPage.CALIBRATION_IN_PROGRESS ||
          entry.page === AntPage.WIND_RESISTANCE ||
          entry.page === AntPage.TRACK_RESISTANCE ||
          entry.page === AntPage.FE_CAPABILITIES ||
          entry.page === AntPage.COMMAND_STATUS ||
          entry.page === AntPage.IRT_EXTRA_INFO ||
          entry.page === AntPage.IRT_SETTINGS ||
          entry.page === AntPage.IRT_POWER_ADJUST ||
          entry.page === AntPage.IRT_DIAGNOSTICS ||
          entry.page === AntPage.IRT_MAG_CAL ||
          entry.page === AntPage.IRT_ERG_DIAG ||
          entry.page === AntPage.IRT_ERG_CONTEXT ||
          entry.page === AntPage.PRODUCT_INFO ||
          entry.page === AntPage.MANUFACTURER_INFO ||
          entry.page === AntPage.BATTERY_STATUS)
      );
    }
    return true;
  });

  const visibleBleLogs = ble.gattLogs.filter((entry) => {
    if (bleLogFilter === 'tx') return entry.direction === 'TX';
    if (bleLogFilter === 'control') return entry.charUuid === BLE_CONTROL_CHAR_SHORT;
    if (bleLogFilter === 'admin') return BLE_ADMIN_CHARS_SHORT.has(entry.charUuid);
    if (bleLogFilter === 'telemetry') return BLE_TELEMETRY_CHARS_SHORT.has(entry.charUuid);
    return true;
  });

  const renderNavIcon = (id: NavTab) => {
    if (id === 'ride') return <BikeIcon size={22} />;
    if (id === 'calibration') return <ScienceIcon size={22} />;
    if (id === 'explorer') return <InsightsIcon size={22} />;
    if (id === 'cloud') return <CloudIcon size={22} />;
    if (id === 'firmware') return <MemoryIcon size={22} />;
    return <TuneIcon size={22} />;
  };

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) ?? NAV_ITEMS[4];

  const usbWasDisconnected = ant.statusMessage
    .toLowerCase()
    .startsWith('usb stick disconnected');
  const usbDisconnectDetail =
    usbWasDisconnected && ant.statusMessage.includes(':')
      ? ant.statusMessage.slice(ant.statusMessage.indexOf(':') + 1).trim()
      : null;

  const rawStatusMessage = trainer.statusMessage ?? '';
  const trimmedStatusMessage = rawStatusMessage.trim();
  const isRedundantScanMessage =
    !isBleMode &&
    ((ant.scanning && /scanning for ant\+ devices/i.test(rawStatusMessage)) ||
      (rawStatusMessage === 'Scan stopped.' &&
        !ant.activeDevice &&
        !ant.powerMeterDevice &&
        scanCardExpanded));
  const isStaleSearchingMessage =
    !isBleMode &&
    ((ant.powerMeterConnectionState === 'connected' &&
      /^searching for power meter/i.test(rawStatusMessage)) ||
      (ant.deviceConnectionState === 'connected' &&
        /^searching for fe-c roller/i.test(rawStatusMessage)));
  const isSearchingPowerMeter =
    !isBleMode &&
    Boolean(ant.powerMeterDevice && ant.powerMeterConnectionState === 'searching');
  const isTransientStatusMessage =
    /^(finished calibration readout|reconnected to |paired roller |unpaired power meter |roller set to |ack:|connected to |disconnected from |power meter search cancelled|scan stopped|spin-down calibration passed|spin-down calibration failed|charger toggle sent|sleep command sent|pm background scan toggle sent|switched to |ble |ftms |control granted|wheel circumference|target power|target resistance|erg target|simulation|trainer started|trainer paused|trainer stopped|trainer reset|paused|resumed|stopped|reset|bluetooth device selection cancelled|saved ble log|saved ant log)/i.test(
      trimmedStatusMessage,
    );
  const [dismissedStatusMsg, setDismissedStatusMsg] = useState<string | null>(null);
  useEffect(() => {
    setDismissedStatusMsg(null);
    if (!trimmedStatusMessage || !isTransientStatusMessage) return;
    const timer = setTimeout(() => {
      setDismissedStatusMsg(trimmedStatusMessage);
    }, 4000);
    return () => clearTimeout(timer);
  }, [trimmedStatusMessage, isTransientStatusMessage]);

  const showStatusBanner =
    Boolean(trimmedStatusMessage) &&
    (isBleMode ||
      (ant.webUsbSupported && ant.stickConnected) ||
      /^switched to /i.test(trimmedStatusMessage)) &&
    !isRedundantScanMessage &&
    !isStaleSearchingMessage &&
    dismissedStatusMsg !== trimmedStatusMessage;

  const antRollerLost = Boolean(ant.activeDevice && ant.deviceConnectionState === 'lost');
  const antPmLost = Boolean(ant.powerMeterDevice && ant.powerMeterConnectionState === 'lost');
  const antPmOnlyLost = antPmLost && ant.deviceConnectionState === 'connected';
  const anyDeviceLost = isBleMode
    ? ble.connectionState === 'lost'
    : antRollerLost || (antPmLost && !antPmOnlyLost);
  const anyDeviceSearching = isBleMode
    ? ble.connectionState === 'searching'
    : Boolean(
        (ant.activeDevice && ant.deviceConnectionState === 'searching') ||
          (ant.powerMeterDevice && ant.powerMeterConnectionState === 'searching'),
      );
  const connPillTone = isBleMode
    ? ble.connectionState === 'lost'
      ? 'danger'
      : ble.connectionState === 'searching'
        ? 'warn'
        : isBleConnected
          ? ble.ftmsSupported && !ble.hasControl
            ? 'warn'
            : 'ok'
          : 'neutral'
    : anyDeviceLost
      ? 'danger'
      : antPmOnlyLost || anyDeviceSearching
        ? 'warn'
        : ant.deviceConnectionState === 'connected'
          ? 'ok'
          : ant.powerMeterConnectionState === 'connected'
            ? 'tertiary'
            : 'neutral';
  const rollerShortId = ant.activeDevice ? `${ant.activeDevice.deviceId || 'Any'}` : null;
  const pmShortId = ant.powerMeterDevice ? `${ant.powerMeterDevice.deviceId || 'Any'}` : null;
  const connPillTitleParts: string[] = isBleMode
    ? [
        'BLE FTMS',
        isBleConnected
          ? `${ble.deviceName ?? 'E-Motion'} (${
              !ble.ftmsSupported
                ? 'CPS Read-Only'
                : ble.hasControl
                  ? 'Control Granted'
                  : 'Control Lost'
            })`
          : ble.connectionState,
        ...(blePm.connectionState !== 'disconnected'
          ? [
              `PM ${blePm.deviceName ?? 'BLE CPS'} (${blePm.connectionState})`,
            ]
          : []),
      ]
    : [ant.stickName];
  if (!isBleMode && ant.activeDevice) {
    connPillTitleParts.push(`Roller #${rollerShortId} (${ant.deviceConnectionState})`);
  }
  if (!isBleMode && ant.powerMeterDevice) {
    connPillTitleParts.push(
      `PM #${pmShortId} (${ant.powerMeterConnectionState}${isPmLinkedToRoller ? ', paired' : ''})`,
    );
  }
  const connPillTitle = `${connPillTitleParts.join(' · ')} — tap to ${
    scanCardExpanded ? 'hide' : 'manage'
  } connections`;

  const canRecord = (!isBleMode && ant.stickConnected) || (isBleMode && isBleConnected);
  const bleControlsLocked = isBleMode && (!isBleConnected || !ble.ftmsSupported || !ble.hasControl);
  const nativePauseLocked = caps.supportsNativePause && trainer.trainerPaused;

  const renderBlePowerMeterTile = () => (
    <div
      className={`md-setup-tile ${
        blePm.connectionState === 'connected'
          ? 'tone-pm'
          : blePm.connectionState === 'searching'
            ? 'tone-warn'
            : blePm.connectionState === 'lost'
              ? 'tone-danger'
              : 'empty'
      }`}
    >
      <div className="md-setup-tile-top">
        <div className="md-list-leading">
          <span className="md-list-avatar pm">
            <BoltIcon size={20} />
          </span>
          <div className="md-list-text">
            <span className="md-list-headline">
              {blePm.deviceName ?? 'External Power Meter (BLE CPS)'}
            </span>
            <span className="md-list-supporting">
              {blePm.connectionState === 'connected' ? (
                <>
                  {blePm.telemetry?.cadenceRpm !== undefined && (
                    <span>{blePm.telemetry.cadenceRpm} rpm</span>
                  )}
                  {blePm.telemetry?.cadenceRpm !== undefined &&
                    blePm.batteryPct !== null && <span>·</span>}
                  {blePm.batteryPct !== null && <span>Battery {blePm.batteryPct}%</span>}
                  {blePm.telemetry?.cadenceRpm === undefined &&
                    blePm.batteryPct === null && (
                      <span>App-side comparison &amp; logging</span>
                    )}
                </>
              ) : blePm.connectionState === 'searching' ? (
                <span>Choose your bike power meter (not E-Motion)…</span>
              ) : blePm.connectionState === 'lost' ? (
                <span>Connection lost — spin cranks to wake</span>
              ) : (
                <span>
                  Pick your bike power meter (e.g., SRAM/Quarq — not E-Motion)
                </span>
              )}
            </span>
          </div>
        </div>
        <div className="md-row">
          {blePm.connectionState === 'connected' &&
          blePm.telemetry?.instantPowerW !== undefined ? (
            <span className="md-setup-watts mono">
              {blePm.telemetry.instantPowerW} W
            </span>
          ) : (
            <span
              className={`md-chip sm ${
                blePm.connectionState === 'connected'
                  ? 'tertiary'
                  : blePm.connectionState === 'searching'
                    ? 'warn'
                    : blePm.connectionState === 'lost'
                      ? 'danger'
                      : 'neutral'
              }`}
            >
              {blePm.connectionState === 'connected'
                ? 'Connected'
                : blePm.connectionState === 'searching'
                  ? 'Searching…'
                  : blePm.connectionState === 'lost'
                    ? 'No signal'
                    : 'Optional'}
            </span>
          )}
        </div>
      </div>

      {blePm.error && (
        <span className="md-usb-card-error" role="alert">
          {blePm.error}
        </span>
      )}

      <div className="md-setup-tile-actions">
        {blePm.connectionState === 'connected' && (
          <span className="md-muted" style={{ fontSize: '0.78rem' }}>
            App-side only · ANT+ head unit still works
          </span>
        )}
        {blePm.connectionState === 'connected' || blePm.connectionState === 'lost' ? (
          <div className="md-row md-push-end">
            {blePm.connectionState === 'lost' && (
              <button
                type="button"
                className="md-btn md-btn-filled sm"
                disabled={blePm.busy}
                onClick={() => void blePm.connect()}
              >
                Reconnect
              </button>
            )}
            <button
              type="button"
              className="md-btn md-btn-outlined sm"
              disabled={blePm.busy}
              onClick={() => void blePm.disconnect()}
            >
              Disconnect
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="md-btn md-btn-tonal sm md-push-end"
            disabled={blePm.busy || blePm.connectionState === 'searching'}
            onClick={() => void blePm.connect()}
          >
            {blePm.busy || blePm.connectionState === 'searching' ? (
              <>
                <span className="md-spinner sm" aria-hidden="true" />
                Connecting…
              </>
            ) : (
              <>
                <BoltIcon size={16} />
                Connect Power Meter (BLE)
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );

  const renderTransportSwitcher = () => (
    <div className="md-segmented" role="group" aria-label="Trainer transport mode">
      <button
        type="button"
        className={`md-segmented-btn ${!isBleMode ? 'selected' : ''}`}
        aria-pressed={!isBleMode}
        disabled={trainer.busy}
        onClick={() => void trainer.switchTransportMode('ant')}
      >
        <UsbIcon size={15} />
        ANT+ USB
      </button>
      <button
        type="button"
        className={`md-segmented-btn ${isBleMode ? 'selected' : ''}`}
        aria-pressed={isBleMode}
        disabled={trainer.busy}
        onClick={() => void trainer.switchTransportMode('ble')}
      >
        <BluetoothIcon size={15} />
        BLE FTMS
      </button>
    </div>
  );

  const rideViewProps: Omit<RideViewProps, 'headerBanner'> = {
    transportMode: trainer.transportMode,
    activeDevice: trainer.activeDevice,
    connectionState: trainer.deviceConnectionState,
    powerMeterDevice: trainer.powerMeterDevice,
    powerMeterConnectionState: trainer.powerMeterConnectionState,
    powerMeterTelemetry: trainer.powerMeterTelemetry,
    powerMeterLabel: isBleMode ? (blePm.deviceName ?? undefined) : undefined,
    pmPairedToRoller: resolvePmPairedToRoller({
      extraInfo: trainer.extraInfo,
      isPmLinkedToRoller: !isBleMode && isPmLinkedToRoller,
    }),
    rollerPmUnpaired: trainer.fecPowerAdjust?.powerMeterId === 0xffff,
    busy: trainer.busy,
    screenAwake: wakeLock.active,
    extraInfo: trainer.extraInfo,
    telemetry: trainer.telemetry,
    rideSamples: trainer.rideSamples,
    rideStats: trainer.rideStats,
    trainerMode: liveRollerMode,
    ergTargetW: trainer.ergTargetW,
    hasExtraInfo: caps.hasExtraInfo,
    canMoveServo: caps.canMoveServo,
    draftingSupported: caps.canControlDrafting,
    canControlErg: caps.canControlErg,
    canControlSim: caps.canControlSim,
    canControlBasicResistance: caps.canControlBasicResistance,
    canControlPauseResume: caps.canControlPauseResume,
    trainerPaused: trainer.trainerPaused,
    supportsNativePause: caps.supportsNativePause,
    bleFtmsSupported: !isBleMode || ble.ftmsSupported,
    bleHasControl: !isBleMode || ble.hasControl,
    ergWatts: Number(powerInput) || 0,
    gradePct: Number(gradeInput) || 0,
    basicPct: Number(resInput) || 0,
    speedUnit,
    crrInput,
    windCoeffInput,
    windSpeedInput,
    draftingInput,
    aeroBike,
    windSupported,
    calibrationActive: isSpinDownActive,
    onErgWattsChange: (w) => setPowerInput(String(w)),
    onGradePctChange: (g) => setGradeInput(String(g)),
    onBasicPctChange: (p) => setResInput(String(p)),
    onCrrInputChange: setCrrInput,
    onWindCoeffInputChange: setWindCoeffInput,
    onWindSpeedInputChange: setWindSpeedInput,
    onDraftingInputChange: setDraftingInput,
    onAeroBikeChange: setAeroBike,
    onResetRide: () => {
      trainer.resetRide();
      gear.resetGearStats();
    },
    onSetTargetPower: async (w) => {
      setTrainerMode(w === 0 && isBleMode ? 'standard' : 'erg');
      setPowerInput(String(w));
      await trainer.setTargetPower(w).catch(() => {});
    },
    onSetTrackResistance: async (g, crr) => {
      setTrainerMode('simulation');
      setGradeInput(String(g));
      if (crr !== undefined) setCrrInput(crr.toFixed(4));
      await trainer.setTrackResistance(g, crr).catch(() => {});
    },
    onSetSimulation: async (opts) => {
      setTrainerMode('simulation');
      setGradeInput(String(opts.gradePct));
      await trainer.setSimulation(opts).catch(() => {});
    },
    onSetBasicResistance: async (p) => {
      setTrainerMode('resistance');
      setResInput(String(p));
      await trainer.setBasicResistance(p).catch(() => {});
    },
    onMoveServo: async (pos) => {
      setTrainerMode('resistance');
      setServoInput(pos);
      await trainer.moveServo(pos).catch(() => {});
    },
    onPauseTrainer: () => void trainer.pauseTrainer().catch(() => {}),
    onResumeTrainer: () => void trainer.startOrResume().catch(() => {}),
    onRequestBleControl: () => void ble.requestControl().catch(() => {}),
    gearConfig: gear.gearConfig,
    gearEstimate: gear.gearEstimate,
    gearCanExportCsv: gear.csvSampleCount > 0,
    onExportGearCsv: gear.exportGearCsv,
    onSwapGearRing: gear.swapFrontRing,
    cloudStreaming: cloud.isStreaming,
    cloudAnalysis: cloud.latestSnapshot,
    recording: trainer.recording,
    canRecord,
    autoRecordEnabled,
    onAutoRecordChange: handleAutoRecordToggle,
    onStartRecording: handleManualStartRecording,
    onStopRecording: handleManualStopRecording,
    onRecordMarker: trainer.recordMarker,
    savedRideMetadata,
    effectiveRideMetadata,
    onRideMetadataChange: handleRideMetadataChange,
    ergDiagF6: trainer.ergDiagF6,
    ergDiagF7: trainer.ergDiagF7,
    standingSnapshot,
    recentStandingConfirmation,
    onRejectStanding: handleRejectStanding,
    canStreamRaw: caps.canStreamRaw,
    rawStreamConfig: trainer.rawStreamConfig,
    onSetRawStream: handleManualSetRawStream,
    autoStreamAccel,
    onAutoStreamAccelChange: handleAutoStreamAccelChange,
  };

  const isCalibrationLabAlwaysShown = isBleMode && !caps.canMoveServo && !caps.canSkipWarmup;
  const isCalibrationLabVisible =
    activeTab === 'calibration' &&
    (isCalibrationLabAlwaysShown || (showAdvancedCalibration && calibrationLabOpen));
  const bgCalStep = getCalibrationCurrentStep(calibration.session);
  const bgCalRemainingSec = getCalibrationStepRemainingSec(calibration.session);
  const bgCalRemainingLabel =
    bgCalRemainingSec !== null
      ? `${String(Math.floor(Math.max(0, Math.ceil(bgCalRemainingSec)) / 60)).padStart(2, '0')}:${String(Math.max(0, Math.ceil(bgCalRemainingSec)) % 60).padStart(2, '0')}`
      : null;

  const bleModeTargetSummary = (() => {
    if (!trainer.isConnected) return '—';
    const modeLabel = trainer.trainerMode ? BLE_TRAINER_MODE_LABELS[trainer.trainerMode] : 'Ready';
    if (trainer.trainerPaused) return `${modeLabel} · Paused`;
    if (trainer.trainerMode === 'erg' && trainer.ergTargetW !== null) {
      return `ERG · ${trainer.ergTargetW} W`;
    }
    if (trainer.trainerMode === 'simulation') {
      return `Sim · ${ble.lastSimParams.gradePct.toFixed(1)}%`;
    }
    return modeLabel;
  })();

  return (
    <div className={`md-shell ${navHidden ? 'nav-hidden' : ''}`}>
      {/* Adaptive Navigation Rail (Tablet) / Standard Drawer (Desktop >= 1200px) */}
      <aside className="md-nav-rail" aria-label="Primary navigation">
        <div className="md-rail-brand">
          <span className="md-brand-mark" aria-hidden="true">
            <BikeIcon size={22} />
          </span>
          <div className="md-brand-text">
            <span className="md-brand-title">Inside Ride</span>
            <span className="md-brand-sub">ANT+ Bench</span>
          </div>
        </div>

        <nav className="md-rail-destinations" role="tablist" aria-orientation="vertical">
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`md-rail-item ${active ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
              >
                <span className="md-rail-indicator">{renderNavIcon(item.id)}</span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="md-rail-footer">
          {isBleMode ? (
            (ble.connectionState !== 'disconnected' ||
              blePm.connectionState !== 'disconnected') && (
              <div className="md-rail-status-card">
                {ble.connectionState !== 'disconnected' && (
                  <>
                    <div className="md-rail-status-row">
                      <span className={`md-status-dot ${connPillTone}`} />
                      <span>{ble.deviceName ?? 'E-Motion'}</span>
                    </div>
                    {isBleConnected && (
                      <div className="md-rail-status-row">
                        <span
                          className={`md-status-dot ${
                            ble.ftmsSupported && ble.hasControl ? 'ok' : 'warn'
                          }`}
                        />
                        <span>
                          {!ble.ftmsSupported
                            ? 'CPS Read-Only'
                            : ble.hasControl
                              ? 'Control Granted'
                              : 'Control Lost'}
                        </span>
                      </div>
                    )}
                    {isBleConnected && trainer.productInfo?.swRevision && (
                      <div className="md-rail-status-row">
                        <span className="md-muted">FW v{trainer.productInfo.swRevision}</span>
                      </div>
                    )}
                  </>
                )}
                {blePm.connectionState !== 'disconnected' && (
                  <div className="md-rail-status-row">
                    <span
                      className={`md-status-dot ${
                        blePm.connectionState === 'connected'
                          ? 'ok'
                          : blePm.connectionState === 'searching'
                            ? 'warn'
                            : 'danger'
                      }`}
                    />
                    <span>
                      {blePm.deviceName ?? 'BLE PM'}
                      {blePm.connectionState === 'connected' &&
                      blePm.telemetry?.instantPowerW !== undefined
                        ? ` · ${blePm.telemetry.instantPowerW} W`
                        : ''}
                    </span>
                  </div>
                )}
              </div>
            )
          ) : (
            ant.stickConnected && (
              <div className="md-rail-status-card">
                <div className="md-rail-status-row">
                  <span className="md-status-dot ok" />
                  <span>{ant.stickName}</span>
                </div>
                {ant.activeDevice && (
                  <div className="md-rail-status-row">
                    <span className={`md-status-dot ${devicePillClass}`} />
                    <span>
                      Roller {ant.activeDevice.deviceId || 'Any'}
                      {devicePillStatus}
                    </span>
                  </div>
                )}
                {ant.powerMeterDevice && (
                  <div className="md-rail-status-row">
                    <span
                      className={`md-status-dot ${
                        ant.powerMeterConnectionState === 'connected'
                          ? 'ok'
                          : ant.powerMeterConnectionState === 'searching'
                            ? 'warn'
                            : 'danger'
                      }`}
                    />
                    <span>
                      PM {ant.powerMeterDevice.deviceId || 'Any'}
                      {ant.powerMeterConnectionState === 'connected' &&
                      ant.powerMeterTelemetry?.instantPowerW !== undefined
                        ? ` · ${ant.powerMeterTelemetry.instantPowerW} W`
                        : ''}
                    </span>
                  </div>
                )}
              </div>
            )
          )}

          <div className="md-rail-footer-bar">
            <span className="md-rail-version" title={`Inside Ride ANT+ Bench ${appVersionLabel}`}>
              {appVersionLabel}
            </span>
            <button
              type="button"
              className="md-icon-btn"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <SunIcon size={20} /> : <MoonIcon size={20} />}
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="md-main-wrap">
        {/* M3 Top App Bar */}
        <header className="md-top-app-bar">
          <div className="md-top-bar-leading">
            <button
              type="button"
              className="md-icon-btn md-nav-toggle-btn"
              onClick={() => setNavHidden((prev) => !prev)}
              aria-label={navHidden ? 'Show side panel' : 'Hide side panel'}
              aria-pressed={navHidden}
              title={navHidden ? 'Show side panel' : 'Hide side panel'}
            >
              <SidebarIcon size={22} />
            </button>
            <span className="md-brand-mark md-mobile-brand" aria-hidden="true">
              <BikeIcon size={20} />
            </span>
            <h1 className="md-top-bar-title">{currentNav.title}</h1>
          </div>

          <div className="md-top-bar-actions">
            {caps.canReadBootDiag &&
              trainer.activeDevice &&
              trainer.bootDiagnostics &&
              (trainer.rebootDetectedInSession ||
                trainer.bootDiagnostics.bootCount > 1 ||
                trainer.bootDiagnostics.hasErrorReset) && (
                <span
                  className={`md-chip sm ${
                    trainer.bootDiagnostics.hasErrorReset || trainer.rebootDetectedInSession
                      ? 'danger'
                      : 'warn'
                  }`}
                  title={`Boot #${trainer.bootDiagnostics.bootCount} · ${describeResetReasons(
                    trainer.bootDiagnostics.resetReasonMask,
                  )
                    .map((r) => `${r.title} (${r.code})`)
                    .join(' + ')} · ${
                    trainer.bootDiagnostics.lastErrorCode !== 0 || trainer.bootDiagnostics.lastLine !== 0
                      ? `${describeNrfErrorCode(trainer.bootDiagnostics.lastErrorCode).name} (${
                          describeNrfErrorCode(trainer.bootDiagnostics.lastErrorCode).hex
                        }${trainer.bootDiagnostics.lastLine > 0 ? ` @ line ${trainer.bootDiagnostics.lastLine}` : ''})`
                      : 'No firmware fault'
                  } · Uptime: ${formatBootUptime(
                    trainer.bootDiagnostics.uptimeS,
                    trainer.bootDiagnostics.uptimeSaturated,
                  )}`}
                >
                  <WarningIcon size={14} />
                  <span className="md-boot-chip-mobile-compact">
                    {trainer.rebootDetectedInSession
                      ? 'Rebooted'
                      : `Boot #${trainer.bootDiagnostics.bootCount}`}
                    {trainer.bootDiagnostics.hasErrorReset
                      ? ` · ${describeNrfErrorCode(trainer.bootDiagnostics.lastErrorCode).name}`
                      : ''}
                  </span>
                </span>
              )}

            {trainer.transportMode === 'ant' &&
              ant.stickConnected &&
              !scanCardExpanded &&
              canQuickPairAppPm &&
              appPmId !== null && (
                <button
                  type="button"
                  className="md-btn md-btn-filled sm md-desktop-only-btn"
                  onClick={() => void ant.pairRollerPowerMeter(appPmId, true)}
                  disabled={ant.busy}
                  title="Pair this power meter to your roller (saved to roller, preserves smoothing settings)"
                >
                  <LinkIcon size={15} />
                  {isRollerPmSpecific ? `Pair #${appPmId}` : 'Pair'}
                </button>
              )}

            {(isBleMode || ant.stickConnected) && (
              <button
                type="button"
                className={`md-conn-pill ${connPillTone}${scanCardExpanded ? ' expanded' : ''}`}
                aria-expanded={scanCardExpanded}
                aria-controls="scan-connect-panel"
                aria-label={connPillTitle}
                title={connPillTitle}
                onClick={() => setScanCardExpanded((v) => !v)}
              >
                <span className={`md-status-dot ${connPillTone}`} aria-hidden="true" />
                <span className="md-conn-pill-transport">{isBleMode ? 'BLE' : 'ANT+'}</span>
                {isBleMode ? (
                  <>
                    <span>
                      {isBleConnected
                        ? (ble.deviceName ?? 'E-Motion')
                        : ble.connectionState === 'searching'
                          ? 'Searching…'
                          : ble.connectionState === 'lost'
                            ? 'Lost'
                            : 'Connect'}
                    </span>
                    {isBleConnected && !ble.ftmsSupported && (
                      <span className="md-conn-pill-extra">· CPS</span>
                    )}
                    {isBleConnected && ble.ftmsSupported && !ble.hasControl && (
                      <span className="md-conn-pill-extra">· No Ctrl</span>
                    )}
                    {blePm.connectionState === 'connected' &&
                      activeTab !== 'ride' &&
                      blePm.telemetry?.instantPowerW !== undefined && (
                        <span className="md-conn-pill-extra">
                          · PM {blePm.telemetry.instantPowerW} W
                        </span>
                      )}
                  </>
                ) : (
                  <>
                    {rollerShortId && pmShortId ? (
                      <>
                        <span>{rollerShortId}</span>
                        {isPmLinkedToRoller ? (
                          <SwapHorizIcon size={13} className="md-conn-pill-link" />
                        ) : (
                          <span>·</span>
                        )}
                        <span>{pmShortId}</span>
                      </>
                    ) : rollerShortId ? (
                      <span>{rollerShortId}</span>
                    ) : pmShortId ? (
                      <span>PM {pmShortId}</span>
                    ) : (
                      <span>Connect</span>
                    )}
                    {activeTab !== 'ride' &&
                      ant.powerMeterConnectionState === 'connected' &&
                      ant.powerMeterTelemetry?.instantPowerW !== undefined && (
                        <span className="md-conn-pill-extra">
                          · {ant.powerMeterTelemetry.instantPowerW} W
                        </span>
                      )}
                    {anyDeviceLost && <span className="md-conn-pill-extra">· Lost</span>}
                    {!anyDeviceLost && antPmOnlyLost && (
                      <span className="md-conn-pill-extra">· PM lost</span>
                    )}
                    {!anyDeviceLost && !antPmOnlyLost && anyDeviceSearching && (
                      <span className="md-conn-pill-extra">· …</span>
                    )}
                  </>
                )}
                <span className={`md-scan-chevron ${scanCardExpanded ? 'expanded' : ''}`}>
                  <ChevronDownIcon size={15} />
                </span>
              </button>
            )}

            <button
              type="button"
              className={`md-conn-pill ${
                cloud.status === 'streaming'
                  ? 'ok'
                  : cloud.status === 'reconnecting' || cloud.status === 'connecting'
                    ? 'warn'
                    : cloud.status === 'error'
                      ? 'danger'
                      : cloud.isConfigured
                        ? 'tertiary'
                        : ''
              }`}
              title={`Cloud Console: ${cloud.status}`}
              onClick={() => setActiveTab('cloud')}
            >
              <span
                className={`md-status-dot ${
                  cloud.status === 'streaming'
                    ? 'ok'
                    : cloud.status === 'reconnecting' || cloud.status === 'connecting'
                      ? 'warn'
                      : cloud.status === 'error'
                        ? 'danger'
                        : cloud.isConfigured
                          ? 'tertiary'
                          : ''
                }`}
                aria-hidden="true"
              />
              <span>
                {cloud.status === 'streaming'
                  ? 'Cloud Live'
                  : cloud.status === 'reconnecting'
                    ? 'Cloud Retry'
                    : cloud.isConfigured
                      ? 'Cloud'
                      : 'Cloud Off'}
              </span>
            </button>

            {(canRecord || trainer.recording) &&
              (!trainer.recording ? (
                <button
                  type="button"
                  className="md-rec-btn"
                  onClick={handleManualStartRecording}
                  aria-label={isBleMode ? 'Record BLE Log' : 'Record ANT Log'}
                  title={
                    trainer.fileSystemSaveSupported
                      ? `Stream all ${isBleMode ? 'BLE GATT' : 'ANT+'} messages to a .jsonl file on disk`
                      : `Record all ${isBleMode ? 'BLE GATT' : 'ANT+'} messages and download as .jsonl when stopped`
                  }
                >
                  <RecordDotIcon size={12} />
                  <span className="md-rec-label">
                    {isBleMode ? 'Record BLE Log' : 'Record ANT Log'}
                    {autoRecordEnabled ? ' · Auto' : ''}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  className="md-rec-btn recording"
                  onClick={handleManualStopRecording}
                  aria-label={`Stop recording (${trainer.recordedPacketCount.toLocaleString()} packets)`}
                  title={`Recording to ${trainer.recordingFilename}`}
                >
                  <StopIcon size={12} />
                  <span>{trainer.recordedPacketCount.toLocaleString()}</span>
                </button>
              ))}

            <button
              type="button"
              className="md-icon-btn md-mobile-only-btn"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <SunIcon size={19} /> : <MoonIcon size={19} />}
            </button>
          </div>
        </header>

        <main className="md-content">
          {calibration.isSessionActive && !isCalibrationLabVisible && (
            <div className="md-banner info" role="status" aria-live="polite">
              <span className="md-banner-icon">
                <ScienceIcon size={18} />
              </span>
              <span>
                <strong>
                  {calibration.session.status === 'paused' ? 'Workout paused' : 'Workout running'}:
                </strong>{' '}
                {calibration.session.protocol.shortName}
                {bgCalStep ? ` · ${bgCalStep.title}` : ''}
                {bgCalRemainingLabel ? ` · ${bgCalRemainingLabel}` : ''}
              </span>
              <div className="md-banner-actions">
                <button
                  type="button"
                  className="md-btn md-btn-tonal sm"
                  onClick={calibration.handlePauseResume}
                >
                  {calibration.session.status === 'running' ? (
                    <>
                      <PauseIcon size={15} />
                      Pause
                    </>
                  ) : (
                    <>
                      <PlayIcon size={15} />
                      Resume
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="md-btn md-btn-filled sm"
                  onClick={() => {
                    setActiveTab('calibration');
                    if (!isCalibrationLabAlwaysShown) {
                      setShowAdvancedCalibration(true);
                      setCalibrationLabOpen(true);
                    }
                  }}
                >
                  Open Lab
                </button>
              </div>
            </div>
          )}

          {(isBleMode || ant.stickConnected) && trainer.error && (
            <div className="md-banner error" role="alert">
              <span className="md-banner-icon">
                <WarningIcon size={20} />
              </span>
              <span>{trainer.error}</span>
            </div>
          )}

          {pwaNeedRefresh && (
            <div className="md-banner update" role="status" aria-live="polite">
              <span className="md-banner-icon">
                <InfoIcon size={18} />
              </span>
              <span>A new version of Inside Ride ANT+ Bench is ready.</span>
              <div className="md-banner-actions">
                <button
                  type="button"
                  className="md-btn md-btn-filled sm"
                  onClick={() => void updateServiceWorker(true)}
                >
                  Reload to update
                </button>
                <button
                  type="button"
                  className="md-btn md-btn-text sm"
                  onClick={() => setPwaNeedRefresh(false)}
                >
                  Later
                </button>
              </div>
            </div>
          )}

          {showStatusBanner && (
            <div
              className={`md-banner info${isSearchingPowerMeter ? ' with-action' : ''}`}
              role="status"
              aria-live="polite"
            >
              <span className="md-banner-icon">
                <InfoIcon size={18} />
              </span>
              <span>{trimmedStatusMessage}</span>
              {isSearchingPowerMeter && (
                <div className="md-banner-actions">
                  <button
                    type="button"
                    className="md-btn md-btn-outlined sm"
                    onClick={() => void ant.disconnectPowerMeter()}
                    title="Cancel power meter search and close ANT+ Ch 1"
                  >
                    {/^searching for power meter/i.test(trimmedStatusMessage)
                      ? 'Cancel'
                      : 'Cancel PM Search'}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Progressive connection slot: Dual-transport (ANT+ USB | BLE FTMS) */}
          {!trainer.anyTransportSupported ? (
            <section className="md-card md-usb-card error" role="alert">
              <div className="md-usb-card-leading">
                <span className="md-usb-card-icon error" aria-hidden="true">
                  <WarningIcon size={20} />
                </span>
                <div className="md-usb-card-copy">
                  <h2>Browser Not Supported</h2>
                  <p>
                    Neither WebUSB (ANT+) nor Web Bluetooth (BLE FTMS) is available in this
                    browser. Open this app in Chrome, Chromium, Edge, or Brave (desktop or Android)
                    to connect a roller. Model Explorer still works offline.
                  </p>
                </div>
              </div>
            </section>
          ) : isBleMode ? (
            !isBleConnected || scanCardExpanded ? (
              <section id="scan-connect-panel" className="md-card md-scan-card expanded">
                <div className="md-scan-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <BluetoothIcon size={22} />
                    </span>
                    <h2>BLE FTMS Connection</h2>
                    {isBleConnected && (
                      <span className="md-scan-summary-chips">
                        <span className={`md-chip sm ${ble.ftmsSupported ? 'ok' : 'warn'}`}>
                          {ble.ftmsSupported ? 'FTMS 0x1826' : 'CPS Read-Only'}
                        </span>
                        {ble.ftmsSupported && (
                          <span className={`md-chip sm ${ble.hasControl ? 'ok' : 'warn'}`}>
                            {ble.hasControl ? 'Control Granted' : 'Control Lost'}
                          </span>
                        )}
                        {blePm.connectionState === 'connected' && (
                          <span className="md-chip sm tertiary">
                            PM
                            {blePm.telemetry?.instantPowerW !== undefined
                              ? ` · ${blePm.telemetry.instantPowerW} W`
                              : ''}
                          </span>
                        )}
                      </span>
                    )}
                  </div>

                  <div className="md-row">
                    {renderTransportSwitcher()}
                    {isBleConnected && (
                      <button
                        type="button"
                        className="md-btn md-btn-text sm"
                        aria-expanded={scanCardExpanded}
                        aria-controls="scan-connect-panel"
                        aria-label="Collapse BLE Connection"
                        onClick={() => setScanCardExpanded(false)}
                      >
                        <span>Hide</span>
                        <span className="md-scan-chevron expanded">
                          <ChevronDownIcon size={18} />
                        </span>
                      </button>
                    )}
                  </div>
                </div>

                {!trainer.webBleSupported ? (
                  <div className="md-banner info" role="status">
                    <span className="md-banner-icon">
                      <InfoIcon size={18} />
                    </span>
                    <span>
                      Web Bluetooth is not available in this browser. Switch to ANT+ USB to use an
                      ANT+ dongle, or enable Web Bluetooth in browser settings.
                    </span>
                    {trainer.webUsbSupported && (
                      <div className="md-banner-actions">
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          disabled={trainer.busy}
                          onClick={() => void trainer.switchTransportMode('ant')}
                        >
                          Switch to ANT+ USB
                        </button>
                      </div>
                    )}
                  </div>
                ) : !isBleConnected ? (
                  <div className="md-scan-panel">
                    <div className="md-row" style={{ justifyContent: 'space-between', gap: 12 }}>
                      <div className="md-usb-card-copy" style={{ flex: '1 1 260px' }}>
                        <h2>
                          {ble.connectionState === 'searching'
                            ? 'Connecting to Roller (BLE FTMS)…'
                            : ble.connectionState === 'lost'
                              ? 'BLE Connection Lost'
                              : 'Connect Inside Ride Roller via BLE FTMS'}
                        </h2>
                        <p>
                          {ble.connectionState === 'searching'
                            ? 'Choose your E-Motion roller in the browser Bluetooth picker.'
                            : 'Dongle-free riding, ERG/Simulation/Basic resistance, and structured workouts.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="md-btn md-btn-filled"
                        disabled={ble.busy || ble.connectionState === 'searching'}
                        onClick={() => void ble.connect()}
                      >
                        {ble.busy || ble.connectionState === 'searching' ? (
                          <>
                            <span className="md-spinner sm" aria-hidden="true" />
                            Connecting…
                          </>
                        ) : (
                          <>
                            <BluetoothIcon size={18} />
                            Connect Roller (BLE FTMS)
                          </>
                        )}
                      </button>
                    </div>
                    <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                      Roller not appearing? The roller accepts only 1 BLE connection at a time
                      (close Zwift/TrainerRoad/other apps) and stops BLE advertising after 180 s
                      idle — wake by spinning or pressing a button.
                    </p>
                    {renderBlePowerMeterTile()}
                  </div>
                ) : (
                  <div className="md-scan-panel">
                    <div
                      className={`md-setup-tile ${
                        ble.ftmsSupported && ble.hasControl ? 'tone-ok' : 'tone-warn'
                      }`}
                    >
                      <div className="md-setup-tile-top">
                        <div className="md-list-leading">
                          <span className="md-list-avatar">
                            <BluetoothIcon size={20} />
                          </span>
                          <div className="md-list-text">
                            <span className="md-list-headline">
                              {ble.deviceName ?? 'E-Motion'}
                            </span>
                            <span className="md-list-supporting">
                              <span>
                                FW {trainer.productInfo?.swRevision || '—'}
                              </span>
                              {trainer.manufacturerInfo && (
                                <>
                                  <span>·</span>
                                  <span>
                                    HW {trainer.manufacturerInfo.hwRevision} / Model{' '}
                                    {trainer.manufacturerInfo.modelNumber}
                                  </span>
                                </>
                              )}
                              {trainer.productInfo?.serialNumber ? (
                                <>
                                  <span>·</span>
                                  <span className="mono">
                                    SN {trainer.productInfo.serialNumber}
                                  </span>
                                </>
                              ) : null}
                            </span>
                          </div>
                        </div>
                        <div className="md-row">
                          <span className={`md-chip sm ${ble.ftmsSupported ? 'ok' : 'warn'}`}>
                            {ble.ftmsSupported ? 'FTMS 0x1826' : 'CPS Read-Only'}
                          </span>
                          {ble.adminSupported && (
                            <span className="md-chip sm ok">Admin BLE</span>
                          )}
                          {ble.ftmsSupported && (
                            <span className={`md-chip sm ${ble.hasControl ? 'ok' : 'warn'}`}>
                              {ble.hasControl ? 'Control Granted' : 'Control Lost'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="md-setup-tile-actions">
                        {ble.adminSupported && (
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            disabled={ble.busy}
                            onClick={() => void ble.blinkLed().catch(() => {})}
                            title="Blink the status LED on this roller to identify it"
                          >
                            Blink LED
                          </button>
                        )}
                        {ble.ftmsSupported && !ble.hasControl && (
                          <button
                            type="button"
                            className="md-btn md-btn-filled sm"
                            disabled={ble.busy}
                            onClick={() => void ble.requestControl().catch(() => {})}
                          >
                            Request Control
                          </button>
                        )}
                        <button
                          type="button"
                          className="md-btn md-btn-outlined sm md-push-end"
                          disabled={ble.busy}
                          onClick={() => void ble.disconnect()}
                        >
                          Disconnect
                        </button>
                      </div>
                    </div>

                    {!ble.ftmsSupported && (
                      <div className="md-banner info" role="status">
                        <span className="md-banner-icon">
                          <InfoIcon size={18} />
                        </span>
                        <span>
                          Connected to pre-v2.2.0 E-Motion (CPS read-only). Update firmware to
                          v2.2.0+ in the Firmware tab for BLE FTMS resistance control.
                        </span>
                      </div>
                    )}

                    {renderBlePowerMeterTile()}
                    <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                      External PM not appearing? Wake by spinning the cranks; close SRAM AXS or
                      other BLE apps connected to the PM (ANT+ bike computers continue receiving
                      normally).
                    </p>
                  </div>
                )}
              </section>
            ) : null
          ) : !ant.webUsbSupported ? (
            <section className="md-card md-usb-card" role="status">
              <div className="md-usb-card-leading">
                <span className="md-usb-card-icon" aria-hidden="true">
                  <UsbIcon size={20} />
                </span>
                <div className="md-usb-card-copy">
                  <h2>WebUSB (ANT+) not available in this browser</h2>
                  <p>
                    Switch to <strong>BLE FTMS</strong> to connect your e-Motion roller over Web
                    Bluetooth without an ANT+ USB dongle.
                  </p>
                </div>
              </div>
              <div className="md-row">
                {renderTransportSwitcher()}
                {trainer.webBleSupported && (
                  <button
                    type="button"
                    className="md-btn md-btn-filled sm"
                    disabled={trainer.busy}
                    onClick={() => void trainer.switchTransportMode('ble')}
                  >
                    <BluetoothIcon size={16} />
                    Switch to BLE FTMS
                  </button>
                )}
              </div>
            </section>
          ) : !ant.stickConnected ? (
            <section className="md-card md-usb-card" aria-live="polite">
              <div className="md-usb-card-leading">
                <span className="md-usb-card-icon" aria-hidden="true">
                  {ant.busy ? <span className="md-spinner" /> : <UsbIcon size={20} />}
                </span>
                <div className="md-usb-card-copy">
                  <h2>
                    {ant.busy
                      ? 'Connecting to ANT+ USB Stick…'
                      : usbWasDisconnected
                        ? 'USB Stick Disconnected'
                        : 'Connect ANT+ USB Stick'}
                  </h2>
                  <p>
                    {ant.busy
                      ? 'Select your ANT+ receiver in the browser prompt.'
                      : usbDisconnectDetail
                        ? `Disconnected (${usbDisconnectDetail}). Plug it back in to scan for devices.`
                        : 'Plug in your receiver to scan for rollers and power meters, or switch to BLE FTMS.'}
                  </p>
                  {ant.error && !ant.busy && (
                    <span className="md-usb-card-error" role="alert">
                      {ant.error}
                    </span>
                  )}
                </div>
              </div>
              <div className="md-row">
                {renderTransportSwitcher()}
                <button
                  type="button"
                  className="md-btn md-btn-filled"
                  onClick={() => void ant.connectStick()}
                  disabled={ant.busy}
                >
                  {ant.busy ? (
                    <>
                      <span className="md-spinner sm" aria-hidden="true" />
                      Connecting…
                    </>
                  ) : (
                    <>
                      <UsbIcon size={18} />
                      {usbWasDisconnected ? 'Reconnect USB' : 'Connect USB'}
                    </>
                  )}
                </button>
              </div>
            </section>
          ) : scanCardExpanded ? (
          <section className="md-card md-scan-card expanded">
            <div className="md-scan-card-header">
              <button
                type="button"
                className="md-scan-card-toggle"
                aria-expanded={scanCardExpanded}
                aria-controls="scan-connect-panel"
                onClick={() => setScanCardExpanded(false)}
              >
                <span className="md-card-icon">
                  <SensorsIcon size={22} />
                </span>
                <h2>Scan &amp; Connect</h2>
                <span className="md-scan-summary-chips">
                  <span className="md-chip ok sm">
                    <UsbIcon size={14} />
                    {ant.stickName}
                  </span>

                  {ant.scanning && (
                    <span className="md-chip primary sm">
                      <span className="md-pulse-dot" aria-hidden="true" />
                      Listening…
                    </span>
                  )}

                  {ant.activeDevice ? (
                    <span
                      className={`md-chip ${
                        ant.deviceConnectionState === 'connected'
                          ? 'ok'
                          : ant.deviceConnectionState === 'searching'
                            ? 'warn'
                            : 'danger'
                      }`}
                    >
                      Roller #{ant.activeDevice.deviceId || 'Any'}
                      {ant.deviceConnectionState === 'searching'
                        ? ' · Searching…'
                        : ant.deviceConnectionState === 'lost'
                          ? ' · No signal'
                          : ''}
                    </span>
                  ) : null}

                  {isPmLinkedToRoller && (
                    <span
                      className="md-scan-link-indicator"
                      title="Roller is paired to this power meter"
                      aria-label="Linked to roller"
                    >
                      <SwapHorizIcon size={16} />
                    </span>
                  )}

                  {ant.powerMeterDevice ? (
                    <span
                      className={`md-chip ${
                        isPmLinkedToRoller
                          ? 'ok'
                          : ant.powerMeterConnectionState === 'connected'
                            ? 'tertiary'
                            : ant.powerMeterConnectionState === 'searching'
                              ? 'warn'
                              : 'danger'
                      }`}
                    >
                      PM #{ant.powerMeterDevice.deviceId || 'Any'}
                      {ant.powerMeterConnectionState === 'connected' &&
                      ant.powerMeterTelemetry?.instantPowerW !== undefined
                        ? ` · ${ant.powerMeterTelemetry.instantPowerW} W`
                        : ant.powerMeterConnectionState === 'searching'
                          ? ' · Searching…'
                          : ant.powerMeterConnectionState === 'lost'
                            ? ' · No signal'
                            : ''}
                    </span>
                  ) : ant.activeDevice && (isRollerPmAuto || isRollerPmSpecific) ? (
                    <span className="md-chip primary">
                      Roller PM: {isRollerPmAuto ? 'Auto-pair' : `#${rollerPairedPmId}`}
                    </span>
                  ) : null}
                </span>
              </button>

              <div className="md-row">
                {renderTransportSwitcher()}
                {!ant.scanning ? (
                  <button
                    type="button"
                    className="md-btn md-btn-filled sm"
                    onClick={() => void ant.startScan()}
                    disabled={ant.busy}
                  >
                    Scan
                  </button>
                ) : (
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    onClick={() => void ant.stopScan()}
                  >
                    Stop Scan
                  </button>
                )}

                <button
                  type="button"
                  className="md-btn md-btn-outlined sm"
                  onClick={() => void ant.disconnectStick()}
                  disabled={ant.busy}
                  title="Disconnect ANT+ USB Stick"
                >
                  Disconnect USB
                </button>

                <button
                  type="button"
                  className="md-btn md-btn-text sm"
                  aria-expanded={scanCardExpanded}
                  aria-controls="scan-connect-panel"
                  aria-label="Collapse Scan & Connect"
                  onClick={() => setScanCardExpanded(false)}
                >
                  <span>Hide</span>
                  <span className="md-scan-chevron expanded">
                    <ChevronDownIcon size={18} />
                  </span>
                </button>
              </div>
            </div>

            {scanCardExpanded && (
              <div id="scan-connect-panel" className="md-scan-panel">
                {/* Zone A: Your Setup (Smart Roller <-> Link Bridge <-> Power Meter) */}
                {(ant.activeDevice || ant.powerMeterDevice) && (
                  <div className="md-scan-section">
                    <div className="md-scan-section-header">
                      <span className="md-scan-section-title">Your Setup</span>
                      <span className="md-muted md-scan-section-hint">
                        {isPmLinkedToRoller
                          ? 'ERG & hills match your bike power meter'
                          : canQuickPairAppPm
                            ? 'Tap Pair to Roller so ERG matches your power meter'
                            : ''}
                      </span>
                    </div>

                    <div className="md-setup-grid">
                      {/* Left Tile: Smart Roller */}
                      {ant.activeDevice ? (
                        <div
                          className={`md-setup-tile ${
                            ant.deviceConnectionState === 'connected'
                              ? 'tone-ok'
                              : ant.deviceConnectionState === 'searching'
                                ? 'tone-warn'
                                : 'tone-danger'
                          }`}
                        >
                          <div className="md-setup-tile-top">
                            <div className="md-list-leading">
                              <span className="md-list-avatar">
                                <SensorsIcon size={20} />
                              </span>
                              <div className="md-list-text">
                                <span className="md-list-headline">Smart Roller</span>
                                <span className="md-list-supporting mono">
                                  ID #{ant.activeDevice.deviceId || 'Any'}
                                </span>
                              </div>
                            </div>
                            <span
                              className={`md-chip sm ${
                                ant.deviceConnectionState === 'connected'
                                  ? 'ok'
                                  : ant.deviceConnectionState === 'searching'
                                    ? 'warn'
                                    : 'danger'
                              }`}
                            >
                              {ant.deviceConnectionState === 'connected'
                                ? 'Connected'
                                : ant.deviceConnectionState === 'searching'
                                  ? 'Searching…'
                                  : 'No signal'}
                            </span>
                          </div>
                          <div className="md-setup-tile-actions">
                            {ant.deviceConnectionState === 'connected' && (
                              <button
                                type="button"
                                className="md-btn md-btn-tonal sm"
                                onClick={() => void ant.blinkLed()}
                                disabled={ant.busy}
                                title="Blink the status LED on this roller to identify it"
                              >
                                Blink LED
                              </button>
                            )}
                            <button
                              type="button"
                              className="md-btn md-btn-text sm"
                              onClick={() => setShowLedRef(true)}
                              title="Open visual guide to roller LED colors, blink rates, front/back orientation, and button press durations"
                            >
                              <LightbulbIcon size={15} />
                              LED &amp; Button Guide
                            </button>
                            {ant.deviceConnectionState === 'lost' && (
                              <button
                                type="button"
                                className="md-btn md-btn-filled sm"
                                onClick={() => void ant.connectDevice(ant.activeDevice!.deviceId)}
                                disabled={ant.busy}
                              >
                                Reconnect
                              </button>
                            )}
                            <button
                              type="button"
                              className="md-btn md-btn-outlined sm md-push-end"
                              onClick={() => void ant.disconnectDevice()}
                              disabled={ant.busy}
                            >
                              Disconnect
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="md-setup-tile empty">
                          <div className="md-list-headline">Smart Roller</div>
                          <p className="md-muted" style={{ fontSize: '0.8rem', margin: 0 }}>
                            Not connected yet. Tap <strong>Scan</strong> above to find your Inside
                            Ride roller.
                          </p>
                        </div>
                      )}

                      {/* Center Link Bridge: One-click Roller <-> Power Meter pairing */}
                      <div className="md-setup-bridge">
                        {!ant.activeDevice ? (
                          <span className="md-setup-bridge-arrow" aria-hidden="true">
                            <SwapHorizIcon size={18} />
                          </span>
                        ) : isPmLinkedToRoller ? (
                          <>
                            <span className="md-chip ok">
                              <SwapHorizIcon size={15} />
                              Linked to Roller
                            </span>
                            <button
                              type="button"
                              className="md-btn md-btn-text sm"
                              onClick={() => void ant.pairRollerPowerMeter(0xffff, true)}
                              disabled={ant.busy}
                              title="Disable external power meter pairing on the roller (saved)"
                            >
                              Unpair
                            </button>
                          </>
                        ) : canQuickPairAppPm && appPmId !== null ? (
                          <>
                            {isRollerPmSpecific && (
                              <span className="md-chip warn">Paired to #{rollerPairedPmId}</span>
                            )}
                            {isRollerPmAuto && (
                              <span className="md-chip primary">Auto-pair ON</span>
                            )}
                            <button
                              type="button"
                              className="md-btn md-btn-filled sm"
                              onClick={() => void ant.pairRollerPowerMeter(appPmId, true)}
                              disabled={ant.busy}
                              title="Save this power meter ID to your roller so ERG & hills match it (preserves smoothing settings)"
                            >
                              <LinkIcon size={16} />
                              {isRollerPmSpecific ? `Pair #${appPmId}` : 'Pair to Roller'}
                            </button>
                            {(isRollerPmSpecific || isRollerPmAuto) && (
                              <button
                                type="button"
                                className="md-btn md-btn-text sm"
                                onClick={() => void ant.pairRollerPowerMeter(0xffff, true)}
                                disabled={ant.busy}
                              >
                                Unpair
                              </button>
                            )}
                            {!isRollerPmSpecific && !isRollerPmAuto && (
                              <span className="md-setup-bridge-note">1 click · saved</span>
                            )}
                          </>
                        ) : isRollerPmAuto ? (
                          <>
                            <span className="md-chip primary">Auto-pair ON</span>
                            <button
                              type="button"
                              className="md-btn md-btn-text sm"
                              onClick={() => void ant.pairRollerPowerMeter(0xffff, true)}
                              disabled={ant.busy}
                            >
                              Turn off
                            </button>
                          </>
                        ) : isRollerPmSpecific ? (
                          <>
                            <span className="md-chip primary">Roller PM #{rollerPairedPmId}</span>
                            <button
                              type="button"
                              className="md-btn md-btn-text sm"
                              onClick={() => void ant.pairRollerPowerMeter(0xffff, true)}
                              disabled={ant.busy}
                            >
                              Unpair
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="md-btn md-btn-tonal sm"
                              onClick={() => void ant.pairRollerPowerMeter(0, true)}
                              disabled={ant.busy}
                              title="Let the roller automatically connect to any nearby ANT+ power meter (ID 0)"
                            >
                              Auto-pair any PM
                            </button>
                            <a
                              href="#nearby-devices"
                              className="md-setup-bridge-note md-setup-bridge-link"
                              onClick={(e) => {
                                e.preventDefault();
                                document
                                  .getElementById('nearby-devices')
                                  ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                              }}
                            >
                              or pick below
                            </a>
                          </>
                        )}
                      </div>

                      {/* Right Tile: Power Meter */}
                      {ant.powerMeterDevice ? (
                        <div
                          className={`md-setup-tile ${
                            isPmLinkedToRoller
                              ? 'tone-ok'
                              : ant.powerMeterConnectionState === 'connected'
                                ? 'tone-pm'
                                : ant.powerMeterConnectionState === 'searching'
                                  ? 'tone-warn'
                                  : 'tone-danger'
                          }`}
                        >
                          <div className="md-setup-tile-top">
                            <div className="md-list-leading">
                              <span className="md-list-avatar pm">
                                <BoltIcon size={20} />
                              </span>
                              <div className="md-list-text">
                                <span className="md-list-headline">Power Meter</span>
                                <span className="md-list-supporting">
                                  <span className="mono">
                                    ID #{ant.powerMeterDevice.deviceId || 'Any'}
                                  </span>
                                  <span>·</span>
                                  <span>
                                    {isPmLinkedToRoller ? 'App & Roller' : 'View only'}
                                  </span>
                                </span>
                              </div>
                            </div>
                            {ant.powerMeterConnectionState === 'connected' &&
                            ant.powerMeterTelemetry?.instantPowerW !== undefined ? (
                              <span className="md-setup-watts mono">
                                {ant.powerMeterTelemetry.instantPowerW} W
                              </span>
                            ) : (
                              <span
                                className={`md-chip sm ${
                                  ant.powerMeterConnectionState === 'connected'
                                    ? 'tertiary'
                                    : ant.powerMeterConnectionState === 'searching'
                                      ? 'warn'
                                      : 'danger'
                                }`}
                              >
                                {ant.powerMeterConnectionState === 'connected'
                                  ? 'Connected'
                                  : ant.powerMeterConnectionState === 'searching'
                                    ? 'Searching…'
                                    : 'No signal'}
                              </span>
                            )}
                          </div>
                          <div className="md-setup-tile-actions">
                            {ant.powerMeterConnectionState === 'connected' && (
                              <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                                {isPmLinkedToRoller
                                  ? 'Paired to roller'
                                  : 'Showing live watts in app'}
                              </span>
                            )}
                            {ant.powerMeterConnectionState === 'lost' && (
                              <button
                                type="button"
                                className="md-btn md-btn-filled sm"
                                onClick={() =>
                                  void ant.connectPowerMeter(ant.powerMeterDevice!.deviceId)
                                }
                                disabled={ant.busy}
                              >
                                Reconnect
                              </button>
                            )}
                            <button
                              type="button"
                              className="md-btn md-btn-outlined sm md-push-end"
                              onClick={() => void ant.disconnectPowerMeter()}
                              disabled={
                                ant.busy && ant.powerMeterConnectionState !== 'searching'
                              }
                              title={
                                ant.powerMeterConnectionState === 'searching'
                                  ? 'Cancel power meter search and close ANT+ Ch 1'
                                  : 'Disconnect from Power Meter'
                              }
                            >
                              {ant.powerMeterConnectionState === 'searching'
                                ? 'Cancel'
                                : 'Disconnect'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="md-setup-tile empty">
                          <div className="md-list-headline">
                            Power Meter <span className="md-muted">(Optional)</span>
                          </div>
                          <p className="md-muted" style={{ fontSize: '0.8rem', margin: 0 }}>
                            Pair your bike’s power meter so ERG workouts match it, or connect it
                            for live watts comparison.
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Zone B: Nearby Devices (discovered via Scan) */}
                <div
                  id="nearby-devices"
                  className={`md-scan-section ${
                    ant.activeDevice || ant.powerMeterDevice ? 'with-divider' : ''
                  }`}
                >
                  <div className="md-scan-section-header">
                    <span className="md-scan-section-title">Nearby Devices</span>
                    <MdSwitch
                      checked={showAllDevices}
                      onChange={setShowAllDevices}
                      label="All ANT+"
                    />
                  </div>

                  <div className="md-list">
                    {nearbyDevices.length === 0 ? (
                      <div className="md-muted" style={{ fontSize: '0.85rem' }}>
                        {ant.scanning
                          ? 'Listening for ANT+ broadcasts… spin your rollers or pedals to wake them.'
                          : ant.activeDevice || ant.powerMeterDevice
                            ? 'No other nearby devices found. Tap Scan to search again.'
                            : 'Tap Scan to discover nearby rollers and power meters, or enter an ID manually below.'}
                      </div>
                    ) : (
                      nearbyDevices.map((d) => {
                        const isPm = d.deviceType === DeviceType.BIKE_POWER;
                        const isRoller = d.deviceType === DeviceType.FEC;
                        const sig = getSignalInfo(d);
                        const isAlreadyPairedToRoller = isPm && rollerPairedPmId === d.deviceId;
                        return (
                          <div className="md-list-item" key={`${d.deviceId}-${d.deviceType}`}>
                            <div className="md-list-leading">
                              <span className={`md-list-avatar ${isPm ? 'pm' : ''}`}>
                                {isPm ? <BoltIcon size={20} /> : <SensorsIcon size={20} />}
                              </span>
                              <div className="md-list-text">
                                <span className="md-list-headline">
                                  {getFriendlyDeviceName(d.deviceType)}
                                </span>
                                <span className="md-list-supporting">
                                  <span className="mono">ID #{d.deviceId || 'Wildcard'}</span>
                                  {sig && (
                                    <>
                                      <span>·</span>
                                      <span
                                        className={`md-signal-badge level-${sig.level}`}
                                        title={sig.title}
                                        aria-label={sig.title}
                                      >
                                        <SignalBarsIcon level={sig.level} size={14} />
                                        <span className="md-signal-tier">{sig.tier}</span>
                                      </span>
                                    </>
                                  )}
                                </span>
                              </div>
                            </div>

                            <div className="md-row">
                              {isAlreadyPairedToRoller && (
                                <span className="md-chip ok sm">Paired to Roller</span>
                              )}

                              {isRoller && !ant.activeDevice && (
                                <button
                                  type="button"
                                  className="md-btn md-btn-filled sm"
                                  onClick={() => void ant.connectDevice(d.deviceId)}
                                  disabled={ant.busy}
                                >
                                  Connect
                                </button>
                              )}

                              {isPm && !ant.powerMeterDevice && (
                                <>
                                  {ant.activeDevice && (
                                    <button
                                      type="button"
                                      className="md-btn md-btn-filled sm"
                                      onClick={() =>
                                        void ant.pairAndConnectPowerMeter(d.deviceId, true)
                                      }
                                      disabled={ant.busy}
                                      title="Pair this power meter to your roller (saved) and connect live watts to the app"
                                    >
                                      Pair
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className={`md-btn sm ${
                                      ant.activeDevice ? 'md-btn-outlined' : 'md-btn-tonal'
                                    }`}
                                    onClick={() => void ant.connectPowerMeter(d.deviceId)}
                                    disabled={ant.busy}
                                    title="Connect to the app for live watts only (does not change roller pairing)"
                                  >
                                    Connect
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Zone C: Progressive disclosure for manual ANT+ ID entry */}
                <div className="md-scan-manual-wrap">
                  <button
                    type="button"
                    className="md-scan-manual-toggle"
                    aria-expanded={manualEntryOpen}
                    onClick={() => setManualEntryOpen((v) => !v)}
                  >
                    <span className={`md-scan-chevron ${manualEntryOpen ? 'expanded' : ''}`}>
                      <ChevronDownIcon size={16} />
                    </span>
                    <span>Enter ANT+ ID manually</span>
                  </button>

                  {manualEntryOpen && (
                    <div className="md-scan-manual-grid">
                      <div className="md-field-group">
                        <span className="md-field-label">Roller ANT+ ID (FE-C)</span>
                        <div className="md-field-row">
                          <input
                            type="number"
                            className="md-input"
                            value={manualId}
                            onChange={(e) => setManualId(e.target.value)}
                            placeholder="e.g. 12345 (0=any)"
                            style={{ width: 150 }}
                          />
                          <button
                            type="button"
                            className="md-btn md-btn-tonal sm"
                            onClick={() => void ant.connectDevice(Number(manualId) || 0)}
                            disabled={!ant.stickConnected || ant.busy || Boolean(ant.activeDevice)}
                            title={
                              ant.activeDevice
                                ? 'Disconnect the current roller before connecting another'
                                : 'Connect to an ANT+ FE-C roller'
                            }
                          >
                            Connect
                          </button>
                        </div>
                      </div>

                      <div className="md-field-group">
                        <span className="md-field-label">Power Meter ANT+ ID</span>
                        <div className="md-field-row">
                          <input
                            type="number"
                            className="md-input"
                            value={manualPmId}
                            onChange={(e) => setManualPmId(e.target.value)}
                            placeholder="e.g. 54321 (0=any)"
                            style={{ width: 150 }}
                          />
                          {ant.activeDevice && (
                            <button
                              type="button"
                              className="md-btn md-btn-filled sm"
                              onClick={() =>
                                void ant.pairAndConnectPowerMeter(Number(manualPmId) || 0, true)
                              }
                              disabled={!ant.stickConnected || ant.busy}
                              title="Pair this power meter to your roller (saved) and connect live watts to the app"
                            >
                              Pair
                            </button>
                          )}
                          <button
                            type="button"
                            className={`md-btn sm ${
                              ant.activeDevice ? 'md-btn-outlined' : 'md-btn-tonal'
                            }`}
                            onClick={() => void ant.connectPowerMeter(Number(manualPmId) || 0)}
                            disabled={
                              !ant.stickConnected || ant.busy || Boolean(ant.powerMeterDevice)
                            }
                            title="Connect to the app for live watts only (does not change roller pairing)"
                          >
                            Connect
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
          ) : null}

          {activeTab === 'calibration' ? (
            <div className="md-stack">
              <SpinDownCalibrationCard
                connected={Boolean(trainer.activeDevice && trainer.deviceConnectionState === 'connected')}
                busy={trainer.busy}
                firmwareVersion={trainer.productInfo?.swRevision}
                unsupportedReason={
                  !caps.canSpinDown
                    ? isBleMode &&
                      ble.ftmsSupported &&
                      ble.features?.spinDownSupported &&
                      !ble.hasControl &&
                      !ble.adminSupported
                      ? 'Request FTMS control to start spin-down calibration.'
                      : 'Spin-down calibration requires ANT+ USB or firmware with BLE spin-down support. Structured workouts below work over BLE FTMS!'
                    : undefined
                }
                canSpinDownMagOn={caps.canSpinDownMagOn}
                canSkipWarmup={caps.canSkipWarmup}
                canReadWriteSettings={caps.canReadWriteSettings}
                hasDetailedTelemetry={caps.hasExtraInfo}
                targetSpeedRangeKmh={trainer.spinDownTargetSpeedRangeKmh}
                speedUnit={speedUnit}
                onSpeedUnitChange={handleSpeedUnitChange}
                liveSpeedMps={trainer.telemetry.speedMps}
                warmupTicks={trainer.warmupTicks}
                fecSettings={trainer.fecSettings}
                previousRr={trainer.spinDownPreviousRr}
                fecMagCal={trainer.fecMagCal}
                previousKGap={trainer.spinDownPreviousKGap}
                magnetType={trainer.fecMagCal?.magnetType}
                skipWarmup={caps.canSkipWarmup && skipWarmup}
                stage={trainer.spinDownStage}
                activeMode={trainer.spinDownMode}
                progress={trainer.spinDownProgress}
                response={trainer.spinDownResponse}
                refreshingSettings={trainer.spinDownRefreshingSettings}
                onStartMagOff={trainer.startMagOffSpinDown}
                onStartMagOnKGap={trainer.startMagOnKGapSpinDown}
                onAbort={trainer.abortSpinDown}
                onClearResult={trainer.clearSpinDownResult}
                onWriteRr={(rr) => trainer.writeFecSettings({ rr, persist: true })}
                onWriteGapOffset={(offset) => trainer.writeFecGapOffset(offset)}
              />

              {isCalibrationLabAlwaysShown ? (
                <CalibrationLabView
                  calibration={calibration}
                  rideViewProps={rideViewProps}
                  transportMode={trainer.transportMode}
                  canMoveServo={caps.canMoveServo}
                  hasExtraInfo={caps.hasExtraInfo}
                  canReadWriteSettings={caps.canReadWriteSettings}
                  activeDevice={trainer.activeDevice}
                  connectionState={trainer.deviceConnectionState}
                  powerMeterDevice={trainer.powerMeterDevice}
                  powerMeterConnectionState={trainer.powerMeterConnectionState}
                  powerMeterTelemetry={trainer.powerMeterTelemetry}
                  busy={trainer.busy}
                  screenAwake={wakeLock.active}
                  recording={trainer.recording}
                  extraInfo={trainer.extraInfo}
                  telemetry={trainer.telemetry}
                  onStopRecording={trainer.stopRecording}
                  onRequestBleControl={() => void ble.requestControl().catch(() => {})}
                  cloudConfigured={cloud.isConfigured}
                  cloudBusy={cloud.calBusy}
                  cloudCalResult={cloud.calResult}
                  cloudCalError={cloud.calError}
                  onAnalyzeCloud={() => cloud.analyzeRide()}
                  onApplyCloudSettings={handleApplyCloudSettings}
                />
              ) : (
                <section className="md-cal-advanced" aria-label="Advanced calibration tools">
                  <div className="md-cal-advanced-header">
                    <button
                      type="button"
                      className="md-cal-advanced-trigger"
                      onClick={() => setShowAdvancedCalibration((prev) => !prev)}
                      aria-expanded={showAdvancedCalibration}
                    >
                      <span className="md-cal-advanced-icon">
                        <TuneIcon size={18} />
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div className="md-cal-advanced-title">Show advanced</div>
                        <div className="md-cal-advanced-sub">
                          Warmup override and Calibration Lab tools
                        </div>
                      </div>
                    </button>
                    <MdSwitch
                      checked={showAdvancedCalibration}
                      onChange={setShowAdvancedCalibration}
                      ariaLabel="Show advanced calibration options"
                    />
                  </div>

                  {showAdvancedCalibration && (
                    <div className="md-cal-advanced-body">
                      {caps.canSkipWarmup && (
                        <div className="md-cal-advanced-row">
                          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                            <div className="md-cal-advanced-row-title">
                              Skip warmup (bench override)
                            </div>
                            <div className="md-cal-advanced-row-desc">
                              Bypasses the ~10 min tire warmup requirement. Use only when rollers are
                              already warm or on a test bench.
                            </div>
                          </div>
                          <MdSwitch
                            checked={skipWarmup}
                            onChange={setSkipWarmup}
                            ariaLabel="Skip warmup bench override"
                            disabled={
                              trainer.spinDownStage === 'starting' ||
                              trainer.spinDownStage === 'warmup' ||
                              trainer.spinDownStage === 'accel' ||
                              trainer.spinDownStage === 'coast'
                            }
                          />
                        </div>
                      )}

                      <div className="md-cal-advanced-row">
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 12,
                            flex: '1 1 240px',
                            minWidth: 0,
                          }}
                        >
                          <span className="md-cal-lab-icon">
                            <ScienceIcon size={18} />
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div className="md-cal-advanced-row-title">
                              Calibration Lab &amp; Workout Player
                            </div>
                            <div className="md-cal-advanced-row-desc">
                              Power-meter sweeps, ERG/SIM verification rides, .zwo/.mrc/.erg import,
                              CSV &amp; .jsonl logging, roller PM pass-through.
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="md-btn md-btn-tonal sm"
                          aria-expanded={calibrationLabOpen}
                          onClick={() => setCalibrationLabOpen((prev) => !prev)}
                        >
                          <span>{calibrationLabOpen ? 'Hide Lab' : 'Open Lab'}</span>
                          <span
                            className={`md-scan-chevron ${calibrationLabOpen ? 'expanded' : ''}`}
                          >
                            <ChevronDownIcon size={16} />
                          </span>
                        </button>
                      </div>

                      {calibrationLabOpen && (
                        <CalibrationLabView
                          calibration={calibration}
                          rideViewProps={rideViewProps}
                          transportMode={trainer.transportMode}
                          canMoveServo={caps.canMoveServo}
                          hasExtraInfo={caps.hasExtraInfo}
                          canReadWriteSettings={caps.canReadWriteSettings}
                          activeDevice={trainer.activeDevice}
                          connectionState={trainer.deviceConnectionState}
                          powerMeterDevice={trainer.powerMeterDevice}
                          powerMeterConnectionState={trainer.powerMeterConnectionState}
                          powerMeterTelemetry={trainer.powerMeterTelemetry}
                          busy={trainer.busy}
                          screenAwake={wakeLock.active}
                          recording={trainer.recording}
                          extraInfo={trainer.extraInfo}
                          telemetry={trainer.telemetry}
                          hasWritePowerAdjust={caps.canReadWriteSettings}
                          onStopRecording={trainer.stopRecording}
                          onRequestBleControl={() => void ble.requestControl().catch(() => {})}
                          cloudConfigured={cloud.isConfigured}
                          cloudBusy={cloud.calBusy}
                          cloudCalResult={cloud.calResult}
                          cloudCalError={cloud.calError}
                          onAnalyzeCloud={() => cloud.analyzeRide()}
                          onApplyCloudSettings={handleApplyCloudSettings}
                        />
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          ) : activeTab === 'ride' ? (
            <RideView {...rideViewProps} />
          ) : activeTab === 'explorer' ? (
            <ServoModelExplorerView
              activeDevice={trainer.activeDevice}
              extraInfo={trainer.extraInfo}
              telemetry={trainer.telemetry}
              fecSettings={trainer.fecSettings}
              fecUserConfig={trainer.fecUserConfig}
              fecPowerAdjust={trainer.fecPowerAdjust}
              fecMagCal={trainer.fecMagCal}
              weightUnit={weightUnit}
              onWeightUnitChange={handleWeightUnitChange}
            />
          ) : activeTab === 'cloud' ? (
            <CloudConsoleView
              config={cloud.config}
              isConfigured={cloud.isConfigured}
              status={cloud.status}
              streamState={cloud.streamState}
              isStreaming={cloud.isStreaming}
              verifyBusy={cloud.verifyBusy}
              verifyNotice={cloud.verifyNotice}
              cloudError={cloud.cloudError}
              latestSnapshot={cloud.latestSnapshot}
              recentRides={cloud.recentRides}
              loadingRides={cloud.loadingRides}
              fleetAnalytics={cloud.fleetAnalytics}
              loadingFleet={cloud.loadingFleet}
              selectedRideId={cloud.selectedRideId}
              selectedRideSummary={cloud.selectedRideSummary}
              selectedRideLive={cloud.selectedRideLive}
              loadingRideDetail={cloud.loadingRideDetail}
              rideDetailError={cloud.rideDetailError}
              calBusy={cloud.calBusy}
              calResult={cloud.calResult}
              calError={cloud.calError}
              uploadingLogs={cloud.uploadingLogs}
              uploadProgress={cloud.uploadProgress}
              uploadSummary={cloud.uploadSummary}
              canApplySettings={caps.canReadWriteSettings}
              onSaveAndVerify={cloud.saveAndVerify}
              onClearCredentials={cloud.clearCredentials}
              onAutoStreamChange={cloud.setAutoStreamEnabled}
              onMetadataChange={cloud.setRideMetadata}
              onStartStream={cloud.startStream}
              onStopStream={() => cloud.stopStream(true)}
              onSendMarker={(label, details) => {
                trainer.recordMarker(label, details);
                cloud.sendMarker(label, details);
              }}
              onRefreshRides={cloud.refreshRides}
              onSelectRide={cloud.selectRide}
              onImportRideFiles={cloud.importRideFiles}
              onClearUploadSummary={cloud.clearUploadSummary}
              onDownloadRide={cloud.downloadRide}
              onAnalyzeRide={(rideId) => cloud.analyzeRide(rideId)}
              onApplyCloudSettings={handleApplyCloudSettings}
              onClearError={cloud.clearCloudError}
            />
          ) : activeTab === 'firmware' ? (
            <div className="md-stack">
              <section className="md-card">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <BluetoothIcon size={22} />
                    </span>
                    <h2>Firmware Update (BLE DFU · Bootloader v1.3+)</h2>
                  </div>
                  <div className="md-row">
                    {dfuFlashing && wakeLock.active && (
                      <span className="md-chip ok">Screen Awake</span>
                    )}
                    <span className={`md-chip ${webBleSupported ? 'ok' : 'warn'}`}>
                      <BluetoothIcon size={16} />
                      {webBleSupported ? 'Web Bluetooth Ready' : 'Web Bluetooth Unavailable'}
                    </span>
                  </div>
                </div>

                <div className="md-metrics">
                  <div className="md-metric">
                    <div className="md-metric-label">Current Firmware</div>
                    <div className="md-metric-value">{trainer.productInfo?.swRevision || '—'}</div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">Serial</div>
                    <div className="md-metric-value">
                      {trainer.productInfo?.serialNumber ? trainer.productInfo.serialNumber : '—'}
                    </div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">HW / Model</div>
                    <div className="md-metric-value">
                      {trainer.manufacturerInfo
                        ? `${trainer.manufacturerInfo.hwRevision} / ${trainer.manufacturerInfo.modelNumber}`
                        : '—'}
                    </div>
                  </div>
                </div>

                {!caps.canTriggerDfuOverTransport ? (
                  <div className="md-banner info" role="status">
                    <span className="md-banner-icon">
                      <InfoIcon size={18} />
                    </span>
                    <span>
                      Connected over BLE FTMS — hold the roller&apos;s side button for ~8 seconds
                      (until the LED enters DFU blink) to put it in DFU mode, then click{' '}
                      <strong>2. Connect BLE &amp; Flash</strong> below. Any active BLE FTMS link
                      will disconnect automatically before flashing.
                    </span>
                  </div>
                ) : (
                  <p className="md-muted" style={{ margin: 0, fontSize: '0.875rem' }}>
                    Step 1 uses the ANT+ connection above to reboot the roller into DFU mode. Step 2
                    flashes over Web Bluetooth and works without ANT+ if the roller is already in
                    DFU mode.
                  </p>
                )}

                {!webBleSupported && (
                  <div className="md-banner error">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <span>
                      Web Bluetooth is disabled in this browser. On Linux Chromium, enable{' '}
                      <code>chrome://flags/#enable-web-bluetooth</code> and restart (on Android
                      Chrome it works out of the box).
                    </span>
                  </div>
                )}

                {dfuError && (
                  <div className="md-banner error">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <div>
                      <div>{dfuError}</div>
                      {dfuFallbackUrl && (
                        <div style={{ marginTop: 6 }}>
                          <a
                            href={dfuFallbackUrl}
                            target="_blank"
                            rel="noreferrer"
                            style={{ fontWeight: 600 }}
                          >
                            Download .zip directly from GitHub
                          </a>{' '}
                          and then switch to <strong>Local File</strong> to load it.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {ghWarning && dfuSource === 'github' && (
                  <div className="md-banner warn">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <span>{ghWarning}</span>
                  </div>
                )}

                <div className="md-row">
                  <div className="md-segmented" role="group" aria-label="DFU firmware source">
                    <button
                      type="button"
                      className={`md-segmented-btn ${dfuSource === 'local' ? 'selected' : ''}`}
                      disabled={dfuFlashing || ghDownloading}
                      onClick={() => {
                        setDfuSource('local');
                        setDfuError(null);
                        setDfuFallbackUrl(null);
                      }}
                    >
                      {dfuSource === 'local' && <CheckIcon size={16} />}
                      Local File
                    </button>
                    <button
                      type="button"
                      className={`md-segmented-btn ${dfuSource === 'github' ? 'selected' : ''}`}
                      disabled={dfuFlashing || ghDownloading}
                      onClick={() => setDfuSource('github')}
                    >
                      {dfuSource === 'github' && <CheckIcon size={16} />}
                      GitHub Releases ({IRT_GITHUB_SLUG})
                    </button>
                  </div>

                  {dfuSource === 'github' && (
                    <>
                      <button
                        type="button"
                        className="md-btn md-btn-tonal sm"
                        disabled={ghLoadingList || ghDownloading || dfuFlashing}
                        onClick={() => void loadGithubReleases()}
                      >
                        {ghLoadingList ? 'Checking…' : 'Refresh'}
                      </button>
                      <a
                        href={IRT_RELEASES_PAGE_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="md-btn md-btn-text sm"
                      >
                        View releases ↗
                      </a>
                    </>
                  )}
                </div>

                {dfuSource === 'local' ? (
                  <div className="md-row">
                    <input
                      type="file"
                      className="md-file-input"
                      accept=".zip,.bin"
                      disabled={dfuFlashing}
                      onChange={(e) => void handleDfuFileChange(e.target.files?.[0] ?? null)}
                    />
                  </div>
                ) : ghLoadingList && ghReleases.length === 0 ? (
                  <div className="md-muted">
                    Fetching releases from github.com/{IRT_GITHUB_SLUG}…
                  </div>
                ) : ghReleases.length === 0 ? (
                  <div className="md-muted">
                    No published releases with <code>.zip</code> DFU binaries found in{' '}
                    <a href={IRT_RELEASES_PAGE_URL} target="_blank" rel="noreferrer">
                      github.com/{IRT_GITHUB_SLUG}/releases
                    </a>
                    .
                  </div>
                ) : (
                  <div className="md-row">
                    <select
                      className="md-select"
                      value={selectedGhRelease?.tagName ?? ''}
                      disabled={ghDownloading || dfuFlashing}
                      onChange={(e) => {
                        const nextTag = e.target.value;
                        setSelectedReleaseTag(nextTag);
                        const nextRel = ghReleases.find((r) => r.tagName === nextTag);
                        setSelectedAssetName(nextRel?.assets[0]?.name ?? '');
                      }}
                    >
                      {ghReleases.map((rel) => {
                        const dateTag = rel.publishedAt ? ` · ${rel.publishedAt.slice(0, 10)}` : '';
                        const preTag = rel.prerelease ? ' (pre-release)' : '';
                        const label =
                          rel.name && rel.name !== rel.tagName
                            ? `${rel.tagName} — ${rel.name}${dateTag}${preTag}`
                            : `${rel.tagName}${dateTag}${preTag}`;
                        return (
                          <option key={rel.tagName} value={rel.tagName}>
                            {label}
                          </option>
                        );
                      })}
                    </select>

                    {selectedGhRelease && selectedGhRelease.assets.length > 1 ? (
                      <select
                        className="md-select"
                        value={selectedGhAsset?.name ?? ''}
                        disabled={ghDownloading || dfuFlashing}
                        onChange={(e) => setSelectedAssetName(e.target.value)}
                      >
                        {selectedGhRelease.assets.map((asset) => (
                          <option key={asset.name} value={asset.name}>
                            {asset.name} ({formatBytes(asset.size)})
                          </option>
                        ))}
                      </select>
                    ) : selectedGhAsset ? (
                      <span className="md-muted">
                        <code>{selectedGhAsset.name}</code> ({formatBytes(selectedGhAsset.size)})
                      </span>
                    ) : null}

                    <button
                      type="button"
                      className="md-btn md-btn-tonal sm"
                      disabled={!selectedGhAsset || ghDownloading || dfuFlashing}
                      onClick={() => void handleLoadGithubAsset()}
                    >
                      {ghDownloading ? 'Downloading…' : 'Load .zip'}
                    </button>
                  </div>
                )}

                <div className="md-row">
                  <button
                    type="button"
                    className="md-btn md-btn-danger"
                    disabled={
                      !caps.canTriggerDfuOverTransport ||
                      !trainer.activeDevice ||
                      trainer.busy ||
                      dfuFlashing ||
                      ghDownloading
                    }
                    title={
                      !caps.canTriggerDfuOverTransport
                        ? 'Remote reboot trigger requires ANT+ USB or IRT Admin BLE (v2.3.0+) — hold roller side button ~8 s instead'
                        : undefined
                    }
                    onClick={() => {
                      if (
                        window.confirm(
                          isBleMode
                            ? 'Reboot the roller into BLE DFU bootloader mode? (BLE FTMS/Admin will disconnect — then click "2. Connect BLE & Flash".)'
                            : 'Reboot the roller into BLE DFU bootloader mode? (ANT+ will disconnect while in DFU mode.)',
                        )
                      ) {
                        void trainer.enterDfu();
                      }
                    }}
                  >
                    {isBleMode ? '1. Reboot to DFU (BLE)' : '1. Reboot to DFU (ANT+)'}
                  </button>
                  <button
                    type="button"
                    className="md-btn md-btn-filled"
                    disabled={!dfuPackage || !webBleSupported || dfuFlashing || ghDownloading}
                    onClick={() => void handleFlashDfu()}
                  >
                    <BluetoothIcon size={18} />
                    {dfuFlashing ? 'Flashing…' : '2. Connect BLE & Flash'}
                  </button>
                </div>

                {dfuPackage && (
                  <div className="md-muted">
                    Loaded <strong>{dfuPackage.fileName}</strong> ({dfuPackage.source.toUpperCase()}
                    ) · Firmware: <code>{dfuPackage.firmware.length.toLocaleString()} bytes</code> ·
                    Init packet: <code>{dfuPackage.initPacket.length} bytes</code> · CRC16:{' '}
                    <code>0x{dfuPackage.crc16.toString(16).toUpperCase().padStart(4, '0')}</code>
                  </div>
                )}

                {dfuProgress && (
                  <div className="md-stack" style={{ gap: 8 }}>
                    <div
                      className="md-progress-track"
                      role="progressbar"
                      aria-valuenow={dfuProgress.percent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="md-progress-fill"
                        style={{ width: `${dfuProgress.percent}%` }}
                      />
                    </div>
                    <div className="md-muted">{dfuProgress.message}</div>
                  </div>
                )}
              </section>
            </div>
          ) : (
            <div className="md-grid">
              {/* 1. Servo & Resistance Mode */}
              <section className="md-card">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <SpeedIcon size={22} />
                    </span>
                    <h2>
                      {caps.canMoveServo ? 'Servo & Resistance Mode' : 'Resistance Mode (BLE FTMS)'}
                    </h2>
                  </div>
                  {(trainer.trainerPaused || (isBleMode && isBleConnected && ble.ftmsSupported)) && (
                    <div className="md-row">
                      {trainer.trainerPaused && <span className="md-chip warn sm">Paused</span>}
                      {isBleMode && isBleConnected && ble.ftmsSupported && (
                        <span className={`md-chip sm ${ble.hasControl ? 'ok' : 'warn'}`}>
                          {ble.hasControl ? 'Control Granted' : 'Control Lost'}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {nativePauseLocked && (
                  <div className="md-banner warn" role="status">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <span>
                      Trainer is paused (magnet parked at 2000). Resistance and servo commands are
                      locked out until resumed.
                    </span>
                    <div className="md-banner-actions">
                      <button
                        type="button"
                        className="md-btn md-btn-filled sm"
                        disabled={!trainer.activeDevice || bleControlsLocked || trainer.busy}
                        onClick={() => void trainer.startOrResume().catch(() => {})}
                      >
                        <PlayIcon size={15} />
                        Resume
                      </button>
                    </div>
                  </div>
                )}

                {isBleMode && isBleConnected && ble.ftmsSupported && !ble.hasControl && (
                  <div className="md-banner warn" role="status">
                    <span className="md-banner-icon">
                      <WarningIcon size={18} />
                    </span>
                    <span>
                      FTMS control is not granted. Request control to send resistance or session
                      commands.
                    </span>
                    <div className="md-banner-actions">
                      <button
                        type="button"
                        className="md-btn md-btn-filled sm"
                        disabled={ble.busy}
                        onClick={() => void ble.requestControl().catch(() => {})}
                      >
                        Request Control
                      </button>
                    </div>
                  </div>
                )}

                {isBleMode && isBleConnected && !ble.ftmsSupported && (
                  <div className="md-banner info" role="status">
                    <span className="md-banner-icon">
                      <InfoIcon size={18} />
                    </span>
                    <span>
                      CPS read-only connection — update roller firmware to v2.2.0+ in the Firmware
                      tab for BLE FTMS resistance control.
                    </span>
                  </div>
                )}

                {caps.hasExtraInfo ? (
                  <div className="md-metrics">
                    <div className="md-metric hero-card">
                      <div className="md-metric-label">Servo Pos</div>
                      <div className="md-metric-value hero">
                        {trainer.extraInfo ? trainer.extraInfo.servoPosition : '—'}
                      </div>
                    </div>
                    <div className="md-metric">
                      <div className="md-metric-label">Temp</div>
                      <div className="md-metric-value">
                        {trainer.extraInfo ? `${trainer.extraInfo.temperature}°C` : '—'}
                      </div>
                    </div>
                    <div className="md-metric">
                      <div className="md-metric-label">Mode / Target</div>
                      <div className="md-metric-value" style={{ fontSize: '1.05rem' }}>
                        {trainer.extraInfo
                          ? `${RESISTANCE_MODE_LABELS[trainer.extraInfo.resistanceMode] ?? trainer.extraInfo.resistanceMode} (${trainer.extraInfo.target})`
                          : '—'}
                      </div>
                    </div>
                    <div className="md-metric">
                      <div className="md-metric-label">Power</div>
                      <div className="md-metric-value tone-primary">
                        {trainer.telemetry.instantPowerW !== undefined
                          ? `${trainer.telemetry.instantPowerW}W`
                          : '—'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="md-metrics">
                    <div className="md-metric hero-card">
                      <div className="md-metric-label">Resistance %</div>
                      <div className="md-metric-value hero">
                        {trainer.telemetry.resistancePct !== undefined
                          ? `${Math.round(trainer.telemetry.resistancePct)}%`
                          : '—'}
                      </div>
                    </div>
                    <div className="md-metric">
                      <div className="md-metric-label">Mode / Target</div>
                      <div className="md-metric-value" style={{ fontSize: '1.05rem' }}>
                        {bleModeTargetSummary}
                      </div>
                    </div>
                    <div className="md-metric">
                      <div className="md-metric-label">Power (W)</div>
                      <div className="md-metric-value tone-primary">
                        {trainer.telemetry.instantPowerW !== undefined
                          ? `${trainer.telemetry.instantPowerW}W`
                          : '—'}
                      </div>
                    </div>
                    <div className="md-metric">
                      <div className="md-metric-label">Speed</div>
                      <div className="md-metric-value tone-success">
                        {trainer.telemetry.speedMps !== undefined
                          ? `${mpsToDisplaySpeed(trainer.telemetry.speedMps, speedUnit).toFixed(1)} ${speedUnit}`
                          : '—'}
                      </div>
                    </div>
                  </div>
                )}

                {caps.canMoveServo && (
                  <div className="md-field-group">
                    <span className="md-field-label">Direct Servo Position</span>
                    <input
                      type="range"
                      className="md-slider"
                      min={SERVO_LIMITS.MAX_RESISTANCE}
                      max={SERVO_LIMITS.PARKED_OFF}
                      step={10}
                      value={Math.min(
                        SERVO_LIMITS.PARKED_OFF,
                        Math.max(SERVO_LIMITS.MAX_RESISTANCE, servoInput),
                      )}
                      onPointerDown={() => {
                        servoEditingRef.current = true;
                      }}
                      onPointerUp={() => {
                        servoEditingRef.current = false;
                      }}
                      onPointerCancel={() => {
                        servoEditingRef.current = false;
                      }}
                      onLostPointerCapture={() => {
                        servoEditingRef.current = false;
                      }}
                      onBlur={() => {
                        servoEditingRef.current = false;
                      }}
                      onChange={(e) => setServoInput(Number(e.target.value))}
                      aria-label="Servo target position"
                    />
                    <div className="md-row">
                      <input
                        type="number"
                        className={`md-input ${servoErr ? 'invalid' : ''}`}
                        aria-invalid={servoErr ? true : undefined}
                        min={699}
                        max={2107}
                        value={servoInput}
                        onFocus={() => {
                          servoEditingRef.current = true;
                        }}
                        onBlur={() => {
                          servoEditingRef.current = false;
                        }}
                        onChange={(e) => setServoInput(Number(e.target.value))}
                        style={{ width: 108 }}
                      />
                      <button
                        type="button"
                        className="md-btn md-btn-filled"
                        onClick={() => {
                          servoEditingRef.current = false;
                          void trainer.moveServo(servoInput).then(scheduleServoSync, () => {});
                        }}
                        disabled={
                          !trainer.activeDevice ||
                          trainer.busy ||
                          nativePauseLocked ||
                          servoErr !== null
                        }
                      >
                        Move Servo
                      </button>
                    </div>
                    <div className="md-row" aria-label="Calibration servo presets">
                      {SERVO_CALIBRATION_PRESETS.map((preset) => (
                        <button
                          key={preset.position}
                          type="button"
                          className={`md-btn md-btn-${preset.variant} sm`}
                          onClick={() => {
                            servoEditingRef.current = false;
                            setServoInput(preset.position);
                            void trainer
                              .moveServo(preset.position)
                              .then(scheduleServoSync, () => {});
                          }}
                          disabled={!trainer.activeDevice || trainer.busy || nativePauseLocked}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    {servoErr && <span className="md-field-error">{servoErr}</span>}
                  </div>
                )}

                {caps.canControlPauseResume && (
                  <div className="md-field-group">
                    <span className="md-field-label">
                      {isBleMode
                        ? 'BLE Session Controls (0x2AD9)'
                        : caps.supportsNativePause
                          ? 'Session Controls (ANT+ Pause 0xF0:0x67:0x24)'
                          : 'Session Controls (Park & Restore)'}
                    </span>
                    <div className="md-row">
                      <button
                        type="button"
                        className="md-btn md-btn-filled sm"
                        disabled={!trainer.activeDevice || bleControlsLocked || trainer.busy}
                        onClick={() => void trainer.startOrResume().catch(() => {})}
                      >
                        <PlayIcon size={15} />
                        Start / Resume
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn-tonal sm"
                        disabled={!trainer.activeDevice || bleControlsLocked || trainer.busy}
                        onClick={() => void trainer.pauseTrainer().catch(() => {})}
                      >
                        <PauseIcon size={15} />
                        Pause
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn-outlined sm"
                        disabled={!trainer.activeDevice || bleControlsLocked || trainer.busy}
                        onClick={() => void trainer.stopTrainer().catch(() => {})}
                      >
                        <StopIcon size={14} />
                        Stop
                      </button>
                      {isBleMode && (
                        <button
                          type="button"
                          className="md-btn md-btn-outlined sm"
                          disabled={!trainer.activeDevice || bleControlsLocked || trainer.busy}
                          onClick={() => void trainer.resetTrainer().catch(() => {})}
                        >
                          <ReplayIcon size={15} />
                          Reset
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="md-field-group">
                  <span className="md-field-label">Trainer Mode</span>
                  <div className="md-segmented" role="group" aria-label="Trainer control mode">
                    {(isBleMode
                      ? ([
                          ['resistance', 'Basic (%)'],
                          ['erg', 'ERG (W)'],
                          ['simulation', 'Simulation'],
                        ] as const)
                      : ([
                          ['standard', 'Standard'],
                          ['resistance', 'Basic (%)'],
                          ['erg', 'ERG (W)'],
                          ['simulation', 'Simulation'],
                        ] as const)
                    ).map(([mode, label]) => {
                      const selected = trainerMode === mode;
                      const isLive = liveRollerMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          className={`md-segmented-btn ${selected ? 'selected' : ''}`}
                          aria-pressed={selected}
                          onClick={() => setTrainerMode(mode)}
                          title={
                            isLive
                              ? `${label} is currently active on the roller`
                              : `Show ${label} controls`
                          }
                        >
                          {isLive && <CheckIcon size={16} />}
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  {trainerMode === null && (
                    <span className="md-muted">
                      {trainer.activeDevice
                        ? 'Waiting for roller mode telemetry, or choose a mode above to send a command.'
                        : 'Connect a roller to sync its active mode, or choose a mode above.'}
                    </span>
                  )}

                  {trainerMode === 'standard' && (
                    <span className="md-muted">
                      {isBleMode
                        ? 'Standard / parked mode active. Choose Basic (%), ERG (W), or Simulation above to send a BLE FTMS resistance command.'
                        : liveRollerMode === 'standard'
                          ? `Standard mode active (Level ${ant.extraInfo?.target ?? 0}) — default boot / ANT+ remote mode. Use Direct Servo Position above to move the magnet, or pick Basic (%), ERG (W), or Simulation to switch.`
                          : 'Standard mode (levels 0–9) is set on boot or via the ANT+ remote / BLE and cannot be selected over ANT+ FE-C. Use Direct Servo Position above or Basic (%) for static resistance.'}
                    </span>
                  )}

                  {trainerMode === 'erg' && (
                    <div className="md-stack" style={{ gap: 4 }}>
                      <div className="md-field-row">
                        <input
                          type="number"
                          className={`md-input md-input-flex ${ergErr ? 'invalid' : ''}`}
                          aria-invalid={ergErr ? true : undefined}
                          min={isBleMode ? blePowerMinW : 0}
                          max={isBleMode ? blePowerMaxW : 4000}
                          step={5}
                          value={powerInput}
                          onChange={(e) => setPowerInput(e.target.value)}
                          placeholder="Watts"
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled"
                          onClick={() => {
                            servoEditingRef.current = false;
                            void trainer
                              .setTargetPower(Number(powerInput))
                              .then(scheduleServoSync, () => {});
                          }}
                          disabled={
                            !trainer.activeDevice ||
                            !caps.canControlErg ||
                            bleControlsLocked ||
                            nativePauseLocked ||
                            trainer.busy ||
                            ergErr !== null
                          }
                        >
                          Set ERG ({powerInput} W)
                        </button>
                      </div>
                      {ergErr && <span className="md-field-error">{ergErr}</span>}
                    </div>
                  )}

                  {trainerMode === 'resistance' && (
                    <div className="md-stack" style={{ gap: 4 }}>
                      <div className="md-field-row">
                        <input
                          type="number"
                          className={`md-input md-input-flex ${basicErr ? 'invalid' : ''}`}
                          aria-invalid={basicErr ? true : undefined}
                          min={0}
                          max={100}
                          step={isBleMode ? 1 : 0.5}
                          value={resInput}
                          onChange={(e) => setResInput(e.target.value)}
                          placeholder="0..100%"
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled"
                          onClick={() => {
                            servoEditingRef.current = false;
                            void trainer
                              .setBasicResistance(Number(resInput))
                              .then(scheduleServoSync, () => {});
                          }}
                          disabled={
                            !trainer.activeDevice ||
                            !caps.canControlBasicResistance ||
                            bleControlsLocked ||
                            nativePauseLocked ||
                            trainer.busy ||
                            basicErr !== null
                          }
                        >
                          Set Resistance ({resInput}%)
                        </button>
                      </div>
                      {basicErr && <span className="md-field-error">{basicErr}</span>}
                    </div>
                  )}

                  {trainerMode === 'simulation' && (
                    <div className="md-stack" style={{ gap: 10 }}>
                      {/* Track Resistance */}
                      <div className="md-stack" style={{ gap: 6 }}>
                        <div className="md-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <span className="md-field-label" style={{ margin: 0 }}>
                            {isBleMode ? 'Track Resistance' : 'Track Resistance (Page 0x33)'}
                          </span>
                          {!isBleMode && ant.fecTrackResistance && (
                            <span className="md-chip sm mono">
                              Roller:{' '}
                              {ant.fecTrackResistance.gradePct !== undefined
                                ? `${ant.fecTrackResistance.gradePct.toFixed(2)}%`
                                : 'Default'}{' '}
                              · Crr{' '}
                              {ant.fecTrackResistance.crr !== undefined
                                ? ant.fecTrackResistance.crr.toFixed(4)
                                : '0.0040'}
                            </span>
                          )}
                        </div>
                        <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                            <span className="md-muted">Grade (%)</span>
                            <input
                              type="number"
                              className={`md-input ${gradeErr ? 'invalid' : ''}`}
                              aria-invalid={gradeErr ? true : undefined}
                              min={-200}
                              max={200}
                              step={0.5}
                              value={gradeInput}
                              onChange={(e) => setGradeInput(e.target.value)}
                              style={{ width: 100 }}
                            />
                          </label>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                            <span className="md-muted">Rolling Res. (Crr)</span>
                            <input
                              type="number"
                              className={`md-input ${crrErr ? 'invalid' : ''}`}
                              aria-invalid={crrErr ? true : undefined}
                              min={0}
                              max={0.0127}
                              step={0.0005}
                              value={crrInput}
                              onChange={(e) => setCrrInput(e.target.value)}
                              style={{ width: 108 }}
                            />
                          </label>
                        </div>
                        <div className="md-preset-chips" role="group" aria-label="Road surface presets">
                          {SURFACE_PRESETS.map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              className={`md-filter-chip md-preset-chip ${
                                crrInput.trim() === preset.crr ? 'selected' : ''
                              }`}
                              title={preset.title}
                              onClick={() => setCrrInput(preset.crr)}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                        {(gradeErr || crrErr) && (
                          <span className="md-field-error">{gradeErr || crrErr}</span>
                        )}
                      </div>

                      {/* Wind Resistance */}
                      <div className="md-stack" style={{ gap: 6 }}>
                        <div className="md-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                          <span className="md-field-label" style={{ margin: 0 }}>
                            {isBleMode ? 'Wind Resistance (FTMS 0x11)' : 'Wind Resistance (Page 0x32)'}
                          </span>
                          {!isBleMode && ant.fecWindResistance && (
                            <span className="md-chip sm mono">
                              Roller: Coeff{' '}
                              {ant.fecWindResistance.windCoeffKgPerM !== undefined
                                ? ant.fecWindResistance.windCoeffKgPerM.toFixed(2)
                                : '0.51'}{' '}
                              · Wind{' '}
                              {ant.fecWindResistance.windSpeedKmh !== undefined
                                ? `${ant.fecWindResistance.windSpeedKmh} km/h`
                                : '0 km/h'}{' '}
                              · Draft{' '}
                              {ant.fecWindResistance.draftingFactor !== undefined
                                ? ant.fecWindResistance.draftingFactor.toFixed(2)
                                : '1.00'}
                            </span>
                          )}
                        </div>
                        {!isBleMode && !windSupported && (
                          <span className="md-muted" style={{ fontSize: '0.8rem' }}>
                            Wind Resistance (0x32) requires FW &gt;= 2.1.5
                            {ant.productInfo?.swRevision
                              ? ` (connected: v${ant.productInfo.swRevision})`
                              : ' (waiting for Page 0x51)'}
                            . Track Resistance (Grade &amp; Crr) remains enabled.
                          </span>
                        )}
                        <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                            <span className="md-muted">Wind Coeff (CdA·ρ, kg/m)</span>
                            <input
                              type="number"
                              className={`md-input ${windSupported && windCoeffErr ? 'invalid' : ''}`}
                              aria-invalid={windSupported && windCoeffErr ? true : undefined}
                              min={0}
                              max={1.86}
                              step={0.01}
                              disabled={!windSupported}
                              value={windCoeffInput}
                              onChange={(e) => setWindCoeffInput(e.target.value)}
                              style={{ width: 112 }}
                            />
                          </label>
                          <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                            <span className="md-muted">
                              Wind Speed ({speedUnit}, + head / − tail)
                            </span>
                            <input
                              type="number"
                              className={`md-input ${windSupported && windSpeedErr ? 'invalid' : ''}`}
                              aria-invalid={windSupported && windSpeedErr ? true : undefined}
                              step={1}
                              disabled={!windSupported}
                              value={windSpeedInput}
                              onChange={(e) => setWindSpeedInput(e.target.value)}
                              style={{ width: 112 }}
                            />
                          </label>
                          <label
                            style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}
                            title={
                              !draftingSupported && isBleMode
                                ? '1.00 fixed on BLE FTMS'
                                : isBleMode
                                  ? 'Simulated on BLE FTMS by scaling Cw'
                                  : undefined
                            }
                          >
                            <span className="md-muted">Drafting (0–1)</span>
                            <input
                              type="number"
                              className={`md-input ${draftingSupported && draftingErr ? 'invalid' : ''}`}
                              aria-invalid={draftingSupported && draftingErr ? true : undefined}
                              min={0}
                              max={1}
                              step={0.05}
                              disabled={!draftingSupported}
                              value={!draftingSupported && isBleMode ? '1.00' : draftingInput}
                              onChange={(e) => setDraftingInput(e.target.value)}
                              style={{ width: 96 }}
                            />
                          </label>
                        </div>
                        <div
                          className="md-row"
                          style={{ flexWrap: 'wrap', gap: 8, alignItems: 'center' }}
                        >
                          <div className="md-preset-chips" role="group" aria-label="Rider size presets">
                            {RIDER_SIZE_PRESETS.map((preset) => {
                              const targetVal = formatRiderWindCoeff(preset, aeroBike);
                              return (
                                <button
                                  key={preset.label}
                                  type="button"
                                  disabled={!windSupported}
                                  className={`md-filter-chip md-preset-chip ${
                                    windCoeffInput.trim() === targetVal ? 'selected' : ''
                                  }`}
                                  title={`${preset.label}${aeroBike ? ' + Aero bike' : ''} (CdA·ρ ${targetVal} kg/m)`}
                                  onClick={() => setWindCoeffInput(targetVal)}
                                >
                                  {preset.label}
                                </button>
                              );
                            })}
                          </div>
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: '0.78rem',
                              cursor: windSupported ? 'pointer' : 'default',
                            }}
                            title="Apply −10% aerodynamic bike factor to wind coefficient"
                          >
                            <input
                              type="checkbox"
                              disabled={!windSupported}
                              checked={aeroBike}
                              onChange={(e) => {
                                const next = e.target.checked;
                                setAeroBike(next);
                                setWindCoeffInput(toggleAeroBikeWindCoeff(windCoeffInput, next));
                              }}
                            />
                            <span className="md-muted">Aero bike (−10%)</span>
                          </label>
                        </div>
                        <div className="md-preset-chips" role="group" aria-label="Drafting presets">
                          {(
                            [
                              ['Solo 1.00', '1.00'],
                              ['Pack 0.65', '0.65'],
                              ['Deep Draft 0.40', '0.40'],
                            ] as const
                          ).map(([label, val]) => (
                            <button
                              key={label}
                              type="button"
                              disabled={!draftingSupported}
                              className={`md-filter-chip md-preset-chip ${
                                draftingInput.trim() === val ? 'selected' : ''
                              }`}
                              onClick={() => setDraftingInput(val)}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        {isBleMode && draftingSupported && !windCoeffErr && !draftingErr && (
                          <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                            BLE FTMS has no drafting field; scales Cw to{' '}
                            {(Number(windCoeffInput) * Number(draftingInput)).toFixed(2)} kg/m on the wire.
                          </span>
                        )}
                        {windSupported && (windCoeffErr || windSpeedErr || draftingErr) && (
                          <span className="md-field-error">
                            {windCoeffErr || windSpeedErr || draftingErr}
                          </span>
                        )}
                      </div>

                      {/* Action Buttons */}
                      <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          disabled={
                            !trainer.activeDevice ||
                            !caps.canControlSim ||
                            bleControlsLocked ||
                            nativePauseLocked ||
                            trainer.busy ||
                            isSpinDownActive ||
                            !simTrackValid ||
                            (windSupported && !simWindValid)
                          }
                          onClick={() => {
                            servoEditingRef.current = false;
                            void trainer
                              .setSimulation({
                                gradePct: Number(gradeInput),
                                crr: Number(crrInput),
                                ...(windSupported
                                  ? {
                                      windCoeffKgPerM: Number(windCoeffInput),
                                      windSpeedKmh: parsedWindSpeedKmh,
                                      ...(draftingSupported
                                        ? { draftingFactor: Number(draftingInput) }
                                        : {}),
                                    }
                                  : {}),
                              })
                              .then(scheduleServoSync, () => {});
                          }}
                        >
                          Apply Simulation
                        </button>
                        {!isBleMode && (
                          <>
                            <button
                              type="button"
                              className="md-btn md-btn-tonal sm"
                              disabled={
                                !ant.activeDevice ||
                                ant.busy ||
                                nativePauseLocked ||
                                isSpinDownActive ||
                                !simTrackValid
                              }
                              onClick={() => {
                                servoEditingRef.current = false;
                                void ant
                                  .setTrackResistance(Number(gradeInput), Number(crrInput))
                                  .then(scheduleServoSync, () => {});
                              }}
                            >
                              Set Track (0x33)
                            </button>
                            <button
                              type="button"
                              className="md-btn md-btn-tonal sm"
                              disabled={
                                !ant.activeDevice ||
                                ant.busy ||
                                nativePauseLocked ||
                                isSpinDownActive ||
                                !windSupported ||
                                !simWindValid
                              }
                              onClick={() => {
                                servoEditingRef.current = false;
                                void ant
                                  .setWindResistance({
                                    windCoeffKgPerM: Number(windCoeffInput),
                                    windSpeedKmh: parsedWindSpeedKmh,
                                    draftingFactor: Number(draftingInput),
                                  })
                                  .then(scheduleServoSync, () => {});
                              }}
                            >
                              Set Wind (0x32)
                            </button>
                            {windSupported && (
                              <button
                                type="button"
                                className="md-btn md-btn-outlined sm"
                                disabled={!ant.activeDevice || ant.busy || isSpinDownActive}
                                onClick={() => void ant.requestSimulationPages()}
                              >
                                Read Sim
                              </button>
                            )}
                          </>
                        )}
                      </div>
                      {isSpinDownActive && (
                        <span className="md-muted" style={{ fontSize: '0.78rem' }}>
                          Simulation controls are disabled while spin-down calibration is active.
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </section>

              {/* 2. Boot & System Diagnostics (Page 0xF4 / 0x36 / 0x47) */}
              {caps.canReadBootDiag ? (
                <BootDiagnosticsCard
                  bootDiagnostics={trainer.bootDiagnostics}
                  rebootDetectedInSession={trainer.rebootDetectedInSession}
                  fecCapabilities={isBleMode ? null : ant.fecCapabilities}
                  fecCommandStatus={isBleMode ? null : ant.fecCommandStatus}
                  onRequestCommandStatus={() => void ant.requestCommandStatus()}
                  canRequestStatus={
                    !isBleMode && Boolean(ant.activeDevice) && !ant.busy && !isSpinDownActive
                  }
                />
              ) : (
                <section className="md-card" aria-label="Boot and System Diagnostics">
                  <div className="md-card-header">
                    <div className="md-card-title-group">
                      <span className="md-card-icon">
                        <WarningIcon size={22} />
                      </span>
                      <h2>Boot &amp; System Diagnostics</h2>
                    </div>
                    <span className="md-chip sm">Requires ANT+ / Admin BLE</span>
                  </div>
                  <p className="md-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                    Boot counters, reset reasons, and fault codes (Page 0xF4) require ANT+ USB or
                    IRT Admin BLE (firmware v2.3.0+).
                  </p>
                </section>
              )}

              {/* 2b. Live ERG Diagnostics (Phase 20.2: Pages 0xF6 & 0xF7) */}
              <ErgDiagnosticsCard
                className="md-span-2"
                ergDiagF6={trainer.ergDiagF6}
                ergDiagF7={trainer.ergDiagF7}
                speedUnit={speedUnit}
              />

              {/* 2c. Phase 19B / 20.3 Raw Capture Stream Controls (BLE Admin 0xF0:0x67:0x25) */}
              {caps.canStreamRaw && (
                <section
                  className="md-card md-span-2"
                  aria-label="Raw Dynamics Capture Stream"
                >
                  <div className="md-card-header">
                    <div className="md-card-title-group">
                      <span className="md-card-icon">
                        <SensorsIcon size={20} />
                      </span>
                      <div>
                        <h2>Raw Dynamics Capture Stream (0xF8 / 0xF9)</h2>
                        <p className="md-muted" style={{ margin: 0, fontSize: '0.78rem' }}>
                          BLE Admin command 0xF0:0x67:0x25 · Logs raw hex to BLE .jsonl &amp; drives
                          live standing validation
                        </p>
                      </div>
                    </div>
                    <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <span className={`md-chip sm ${standingSnapshot.accelLive ? 'ok' : ''}`}>
                        Surge: {standingSnapshot.surgeRmsG.toFixed(2)} g
                      </span>
                      <button
                        type="button"
                        className={`md-btn sm ${
                          trainer.rawStreamConfig.accel ? 'md-btn-filled' : 'md-btn-outlined'
                        }`}
                        disabled={trainer.busy || !trainer.isConnected}
                        onClick={() =>
                          handleManualSetRawStream({
                            ticks: trainer.rawStreamConfig.ticks,
                            accel: !trainer.rawStreamConfig.accel,
                          })
                        }
                      >
                        Accel 0xF9 {trainer.rawStreamConfig.accel ? 'ON' : 'OFF'}
                      </button>
                      <button
                        type="button"
                        className={`md-btn sm ${
                          trainer.rawStreamConfig.ticks ? 'md-btn-tonal' : 'md-btn-outlined'
                        }`}
                        disabled={trainer.busy || !trainer.isConnected}
                        onClick={() =>
                          handleManualSetRawStream({
                            ticks: !trainer.rawStreamConfig.ticks,
                            accel: trainer.rawStreamConfig.accel,
                          })
                        }
                      >
                        Ticks 0xF8 {trainer.rawStreamConfig.ticks ? 'ON' : 'OFF'}
                      </button>
                      <MdSwitch
                        checked={autoStreamAccel}
                        label="Auto-stream accel"
                        onChange={handleAutoStreamAccelChange}
                      />
                    </div>
                  </div>
                </section>
              )}

              {/* 3. Device Settings */}
              <section className="md-card md-span-2">
                <div className="md-card-header">
                  <div className="md-card-title-group">
                    <span className="md-card-icon">
                      <MemoryIcon size={22} />
                    </span>
                    <h2>Device Settings</h2>
                  </div>
                  <div className="md-row">
                    <button
                      type="button"
                      className="md-btn md-btn-outlined sm"
                      onClick={() => setShowSettingsRef(true)}
                    >
                      <InfoIcon size={16} />
                      Settings Reference
                    </button>
                    <button
                      type="button"
                      className="md-btn md-btn-outlined sm"
                      onClick={() => setShowLedRef(true)}
                    >
                      <LightbulbIcon size={16} />
                      LED &amp; Button Guide
                    </button>
                    {caps.canReadWriteSettings && (
                      <>
                        <MdSwitch
                          checked={persistSettings}
                          onChange={setPersistSettings}
                          label="Persist to Flash"
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          onClick={() => void trainer.readAllCalibration()}
                          disabled={!trainer.activeDevice || trainer.busy}
                        >
                          Read All from Device
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn-tonal sm"
                          onClick={handleBackupSettings}
                          disabled={!hasSettingsToBackup || trainer.busy}
                          title="Download current device settings as JSON"
                        >
                          Backup JSON
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn-outlined sm"
                          onClick={() => restoreInputRef.current?.click()}
                          disabled={!trainer.activeDevice || trainer.busy}
                          title="Load and write settings from a JSON backup file"
                        >
                          Restore JSON
                        </button>
                        <input
                          ref={restoreInputRef}
                          type="file"
                          accept=".json,application/json"
                          style={{ display: 'none' }}
                          onChange={(e) => void handleRestoreFile(e.target.files?.[0] ?? null)}
                        />
                      </>
                    )}
                  </div>
                </div>

                <div className="md-metrics">
                  <div className="md-metric">
                    <div className="md-metric-label">Firmware</div>
                    <div className="md-metric-value">{trainer.productInfo?.swRevision || '—'}</div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">Serial</div>
                    <div className="md-metric-value">
                      {trainer.productInfo?.serialNumber ? trainer.productInfo.serialNumber : '—'}
                    </div>
                  </div>
                  <div className="md-metric">
                    <div className="md-metric-label">HW / Model</div>
                    <div className="md-metric-value">
                      {trainer.manufacturerInfo
                        ? `${trainer.manufacturerInfo.hwRevision} / ${trainer.manufacturerInfo.modelNumber}`
                        : '—'}
                    </div>
                  </div>
                  {(!isBleMode || trainer.batteryStatus !== null) && (
                    <div className="md-metric">
                      <div className="md-metric-label">Battery</div>
                      <div className="md-metric-value">
                        {trainer.batteryStatus
                          ? `${trainer.batteryStatus.voltage.toFixed(2)}V (${trainer.batteryStatus.statusLabel})`
                          : '—'}
                      </div>
                    </div>
                  )}
                </div>

                {!caps.canReadWriteSettings ? (
                  <div className="md-stack" style={{ gap: 14 }}>
                    <fieldset
                      className="md-field-group"
                      disabled={!trainer.isConnected || !caps.canSetWheelCircumference || bleControlsLocked || trainer.busy}
                    >
                      <div className="md-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                        <label className="md-field-label" htmlFor="ble-wheel-mm-input">
                          Wheel Circumference (FTMS 0x2AD9 Op 0x12 · {FTMS_WHEEL_CIRCUMFERENCE_MIN_MM}–
                          {FTMS_WHEEL_CIRCUMFERENCE_MAX_MM} mm)
                        </label>
                        {ble.wheelCircumferenceMm !== null && (
                          <span className="md-chip ok sm mono">
                            Current: {ble.wheelCircumferenceMm.toFixed(1)} mm
                          </span>
                        )}
                      </div>
                      <div className="md-field-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                        <input
                          id="ble-wheel-mm-input"
                          type="number"
                          className={`md-input ${bleWheelErr ? 'invalid' : ''}`}
                          aria-invalid={bleWheelErr ? true : undefined}
                          min={FTMS_WHEEL_CIRCUMFERENCE_MIN_MM}
                          max={FTMS_WHEEL_CIRCUMFERENCE_MAX_MM}
                          step={1}
                          placeholder="e.g. 2096"
                          value={bleWheelMm}
                          onChange={(e) => setBleWheelMm(e.target.value)}
                          style={{ width: 140 }}
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          disabled={
                            !trainer.isConnected ||
                            !caps.canSetWheelCircumference ||
                            bleControlsLocked ||
                            trainer.busy ||
                            bleWheelErr !== null
                          }
                          onClick={() => void trainer.setWheelCircumference(Number(bleWheelMm)).catch(() => {})}
                        >
                          Apply Wheel Size (Saves to Flash)
                        </button>
                      </div>
                      <div className="md-preset-chips" role="group" aria-label="Common 700c wheel sizes">
                        {WHEEL_SIZE_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            className={`md-filter-chip md-preset-chip ${
                              bleWheelMm.trim() === String(preset.mm) ? 'selected' : ''
                            }`}
                            title={`Set ${preset.label} (${preset.mm} mm)`}
                            onClick={() => setBleWheelMm(String(preset.mm))}
                          >
                            {preset.label} ({preset.mm})
                          </button>
                        ))}
                      </div>
                      {bleWheelErr && <span className="md-field-error">{bleWheelErr}</span>}
                    </fieldset>

                    <div className="md-banner info" role="status">
                      <span className="md-banner-icon">
                        <InfoIcon size={18} />
                      </span>
                      <span>
                        Switch to ANT+ USB or connect firmware with IRT Admin BLE (v2.3.0+) for
                        full roller settings &amp; calibration (Servo Offset, Drag/RR{' '}
                        <code>0xF2</code>, Mag Cal <code>0xF5</code>, Power Adjust{' '}
                        <code>0xF3</code>, User/Bike Weight <code>0x37</code>, and JSON
                        Backup/Restore).
                      </span>
                    </div>
                  </div>
                ) : (
                <div className="md-form-grid">
                    <fieldset
                      className="md-field-group"
                      disabled={!trainer.activeDevice || trainer.busy || trainer.fecSettings === null}
                    >
                      <label className="md-field-label">
                        FE-C IRT Settings (Page 0xF2)
                        {trainer.fecSettings === null ? ' — Select Read All' : ''}
                      </label>
                      <div className="md-cal-slider-grid">
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">Drag</span>
                          <input
                            type="number"
                            className={`md-input ${fecDragErr ? 'invalid' : ''}`}
                            aria-invalid={fecDragErr ? true : undefined}
                            step="0.0001"
                            placeholder="Drag"
                            value={dragVal}
                            onChange={(e) => setDragVal(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          {fecDragErr && <span className="md-field-error">{fecDragErr}</span>}
                        </div>
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">RR</span>
                          <input
                            type="number"
                            className={`md-input ${fecRrErr ? 'invalid' : ''}`}
                            aria-invalid={fecRrErr ? true : undefined}
                            step="0.0001"
                            placeholder="RR"
                            value={rrVal}
                            onChange={(e) => setRrVal(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          {fecRrErr && <span className="md-field-error">{fecRrErr}</span>}
                        </div>
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">
                            Servo Offset ({SERVO_OFFSET_MIN_FEC}–{SERVO_OFFSET_MAX})
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="-?[0-9]*"
                            className={`md-input ${
                              fecServoOffsetErr || fecServoOffsetFwErr ? 'invalid' : ''
                            }`}
                            aria-invalid={
                              fecServoOffsetErr || fecServoOffsetFwErr ? true : undefined
                            }
                            placeholder="0"
                            value={servoOffset}
                            onChange={(e) =>
                              setServoOffset(
                                e.target.value.replace(/[^0-9-]/g, '').replace(/(?!^)-/g, ''),
                              )
                            }
                            style={{ width: '100%' }}
                          />
                          {(fecServoOffsetErr || fecServoOffsetFwErr) && (
                            <span className="md-field-error">
                              {fecServoOffsetErr || fecServoOffsetFwErr}
                            </span>
                          )}
                          {fecServoOffsetClipWarning && (
                            <span
                              className="md-muted"
                              style={{
                                fontSize: '0.75rem',
                                color: 'var(--md-ext-color-warning, var(--md-sys-color-error))',
                              }}
                            >
                              {fecServoOffsetClipWarning}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="md-row">
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          disabled={!fecSettingsValid}
                          onClick={() =>
                            void trainer.writeFecSettings({
                              drag: dragVal.trim() ? Number(dragVal) : undefined,
                              rr: rrVal.trim() ? Number(rrVal) : undefined,
                              servoOffset: servoOffset.trim() ? Number(servoOffset) : undefined,
                              persist: persistSettings,
                            })
                          }
                        >
                          Write 0xF2
                        </button>
                      </div>
                    </fieldset>

                    <fieldset
                      className="md-field-group"
                      disabled={!trainer.activeDevice || trainer.busy || trainer.fecUserConfig === null}
                    >
                      <div className="md-row" style={{ justifyContent: 'space-between' }}>
                        <label className="md-field-label">
                          FE-C User Config (Page 0x37)
                          {trainer.fecUserConfig === null ? ' — Select Read All' : ''}
                        </label>
                        <div className="md-row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className={`md-filter-chip ${weightUnit === 'kg' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleWeightUnitChange('kg')}
                          >
                            kg
                          </button>
                          <button
                            type="button"
                            className={`md-filter-chip ${weightUnit === 'lbs' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleWeightUnitChange('lbs')}
                          >
                            lbs
                          </button>
                        </div>
                      </div>
                      <div className="md-cal-slider-grid">
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">Rider Weight ({weightUnit})</span>
                          <input
                            type="number"
                            className={`md-input ${fecRiderWeightErr ? 'invalid' : ''}`}
                            aria-invalid={fecRiderWeightErr ? true : undefined}
                            step="0.1"
                            placeholder={`Rider ${weightUnit}`}
                            value={weightInput}
                            onChange={(e) => setWeightInput(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          {fecRiderWeightErr && (
                            <span className="md-field-error">{fecRiderWeightErr}</span>
                          )}
                        </div>
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">Bike Weight ({weightUnit})</span>
                          <input
                            type="number"
                            className={`md-input ${fecBikeWeightErr ? 'invalid' : ''}`}
                            aria-invalid={fecBikeWeightErr ? true : undefined}
                            step="0.1"
                            placeholder={`Bike ${weightUnit}`}
                            value={bikeWeightInput}
                            onChange={(e) => setBikeWeightInput(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          {fecBikeWeightErr && (
                            <span className="md-field-error">{fecBikeWeightErr}</span>
                          )}
                        </div>
                        <div className="md-cal-slider-item">
                          <span className="md-field-label md-field-label-with-tip">
                            <span>Wheel Size (mm)</span>
                            <span
                              className="md-tooltip-wrap"
                              tabIndex={0}
                              role="button"
                              aria-label="Wheel size guidance"
                              aria-describedby="wheel-size-tooltip"
                            >
                              <InfoIcon size={15} />
                              <span
                                id="wheel-size-tooltip"
                                role="tooltip"
                                className="md-tooltip-card"
                              >
                                <strong>Outer tire circumference (1 wheel revolution)</strong>
                                <span>
                                  700c is a 622 mm rim — add tire height and multiply by &pi; to
                                  get circumference in mm:
                                </span>
                                <span className="md-tooltip-list">
                                  <span>700×23c → 2096</span>
                                  <span>700×25c → 2105</span>
                                  <span>700×28c → 2136</span>
                                  <span>700×30c → 2145</span>
                                  <span>700×32c → 2155</span>
                                  <span>700×35c → 2168</span>
                                  <span>650b×42 → 2110</span>
                                  <span>29″×2.1″ → 2288</span>
                                </span>
                                <span>
                                  For exact accuracy, roll the bike one full valve-to-valve
                                  revolution and measure the distance in mm.
                                </span>
                              </span>
                            </span>
                          </span>
                          <input
                            type="number"
                            className={`md-input ${fecWheelErr ? 'invalid' : ''}`}
                            aria-invalid={fecWheelErr ? true : undefined}
                            min={1000}
                            max={3000}
                            step={1}
                            placeholder="e.g. 2105 (700×25c)"
                            value={wheelMm}
                            onChange={(e) => setWheelMm(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          <span className="md-field-hint">
                            Circumference (1 rev). Common 700c road:
                          </span>
                          <div className="md-preset-chips" role="group" aria-label="Common 700c wheel sizes">
                            {WHEEL_SIZE_PRESETS.map((preset) => (
                              <button
                                key={preset.label}
                                type="button"
                                className={`md-filter-chip md-preset-chip ${
                                  wheelMm.trim() === String(preset.mm) ? 'selected' : ''
                                }`}
                                title={`Set ${preset.label} (${preset.mm} mm)`}
                                onClick={() => setWheelMm(String(preset.mm))}
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                          {fecWheelErr && <span className="md-field-error">{fecWheelErr}</span>}
                        </div>
                      </div>
                      <div className="md-row">
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          disabled={!fecUserCanWrite}
                          onClick={() =>
                            void trainer.writeFecUserConfig({
                              userWeightKg: parseWeightToKg(weightInput, weightUnit),
                              bikeWeightKg: parseWeightToKg(bikeWeightInput, weightUnit),
                              wheelSizeMm: wheelMm.trim() ? Number(wheelMm) : undefined,
                            })
                          }
                        >
                          Write 0x37
                        </button>
                      </div>
                    </fieldset>

                    <fieldset
                      className="md-field-group"
                      style={{ gridColumn: '1 / -1' }}
                      disabled={!trainer.activeDevice || trainer.busy || !caps.canReadWriteSettings}
                    >
                      <div className="md-row" style={{ justifyContent: 'space-between', gap: 8 }}>
                        <label className="md-field-label">
                          Magnet Gap Offset (Page 0xF5 / 0xF0:0x67 · {fecGapStrengthPct}% strength)
                        </label>
                        <span className="md-muted tabular" style={{ fontSize: '0.78rem' }}>
                          {trainer.fecMagCal !== null ? (
                            <>
                              {trainer.fecMagCal.uninitialized
                                ? 'Uncalibrated (1.000)'
                                : `k_gap = ${trainer.fecMagCal.kGap.toFixed(3)}, gap_offset = ${trainer.fecMagCal.gapOffset > 0 ? `+${trainer.fecMagCal.gapOffset}` : trainer.fecMagCal.gapOffset}`}
                              {trainer.fecMagCal.magnetType === 'large'
                                ? ' · Large (30 mm)'
                                : trainer.fecMagCal.magnetType === 'small'
                                  ? ' · Small (17 mm)'
                                  : ' · Legacy / unknown magnet'}
                              {trainer.fecMagCal.version !== undefined
                                ? ` · Eddy v${trainer.fecMagCal.version}`
                                : ''}
                              {trainer.fecMagCal.drumDeltaTC !== undefined
                                ? ` · ΔT = ${trainer.fecMagCal.drumDeltaTC.toFixed(1)} °C`
                                : ''}
                            </>
                          ) : (
                            'Write-only on FW <= 2.1.3 (persists to flash)'
                          )}
                        </span>
                      </div>
                      <div className="md-field-row" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <input
                          type="number"
                          className={`md-input ${fecGapErr ? 'invalid' : ''}`}
                          aria-invalid={fecGapErr ? true : undefined}
                          min={-500}
                          max={1000}
                          step={1}
                          placeholder="0 (0.1% steps)"
                          value={gapOffset}
                          onChange={(e) => setGapOffset(e.target.value)}
                          style={{ width: 120 }}
                        />
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          onClick={() => void trainer.writeFecGapOffset(Number(gapOffset))}
                          disabled={!gapOffset.trim() || fecGapErr !== null}
                        >
                          Write Gap Offset
                        </button>
                        <div className="md-segmented" role="group" aria-label="Magnet type (0xF0:0x67:0x21)">
                          {(['large', 'small'] as const).map((mt) => {
                            const selected = trainer.fecMagCal?.magnetType === mt;
                            return (
                              <button
                                key={mt}
                                type="button"
                                className={`md-segmented-btn ${selected ? 'selected' : ''}`}
                                aria-pressed={selected}
                                disabled={
                                  !trainer.activeDevice ||
                                  trainer.busy ||
                                  !caps.canReadWriteSettings
                                }
                                onClick={() => void trainer.writeFecMagnetType(mt).catch(() => {})}
                              >
                                {mt === 'large' ? 'Large (30 mm)' : 'Small (17 mm)'}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <span className="md-muted" style={{ fontSize: '0.76rem' }}>
                        Standard resistance levels:{' '}
                        <code>2000, 1300, 1200, 1100, 1000, 900, 800</code> span 11%–100% of
                        small-magnet braking cleanly across the full <code>800..1600</code> LUT
                        (switching magnet type leaves saved <code>servo_positions_t</code>{' '}
                        untouched).
                      </span>
                      {fecGapErr && <span className="md-field-error">{fecGapErr}</span>}
                    </fieldset>

                    {(() => {
                      const antChannelsSupported = supportsAntChannels(
                        trainer.productInfo?.swRevision,
                      );
                      const bleCpsSupported = supportsBleCps(trainer.productInfo?.swRevision);
                      const antChannels = trainer.fecSettings
                        ? decodeAntChannelsFromSettings(trainer.fecSettings.settingsFlags)
                        : { bikeSpeedEnabled: true, remoteCtrlEnabled: true };
                      const bleCpsEnabled = trainer.fecSettings
                        ? decodeBleCpsFromSettings(trainer.fecSettings.settingsFlags)
                        : false;
                      const antErgDiagEnabled = trainer.fecSettings
                        ? decodeAntErgDiagFromSettings(trainer.fecSettings.settingsFlags)
                        : false;
                      const antErgDiagDisabled =
                        !trainer.activeDevice ||
                        trainer.busy ||
                        !caps.canReadWriteSettings ||
                        trainer.fecSettings === null;
                      const antChannelsDisabled =
                        !trainer.activeDevice ||
                        trainer.busy ||
                        !caps.canReadWriteSettings ||
                        trainer.fecSettings === null ||
                        !antChannelsSupported;
                      const bleCpsDisabled =
                        !trainer.activeDevice ||
                        trainer.busy ||
                        !caps.canReadWriteSettings ||
                        trainer.fecSettings === null ||
                        !bleCpsSupported;
                      const antChannelsHint = !antChannelsSupported
                        ? `Requires FW >= ${MIN_ANT_CHANNELS_FW}${trainer.productInfo?.swRevision ? ` (connected: v${trainer.productInfo.swRevision})` : ''}`
                        : trainer.fecSettings === null
                          ? 'Select Read All'
                          : 'Persists to flash (0xF0:0x67:0x22 / 0x23)';

                      return (
                        <fieldset
                          className="md-field-group"
                          style={{ gridColumn: '1 / -1' }}
                          disabled={antChannelsDisabled && bleCpsDisabled}
                        >
                          <div
                            className="md-row"
                            style={{ justifyContent: 'space-between', gap: 8 }}
                          >
                            <label className="md-field-label">
                              Optional Radio Profiles &amp; Channels (Page 0xF2 Byte 7)
                            </label>
                            <span className="md-muted tabular" style={{ fontSize: '0.78rem' }}>
                              {antChannelsHint}
                            </span>
                          </div>
                          <div
                            className="md-stack"
                            style={{ gap: 10 }}
                          >
                            <div className="md-stack" style={{ gap: 2 }}>
                              <MdSwitch
                                checked={antChannels.bikeSpeedEnabled}
                                disabled={antChannelsDisabled}
                                label="ANT+ Bike Speed Broadcast (Ch 3 · 247.7 ms)"
                                onChange={(checked) => {
                                  if (!trainer.fecSettings) return;
                                  void trainer
                                    .writeFecAntChannels({
                                      bikeSpeedEnabled: checked,
                                      remoteCtrlEnabled: antChannels.remoteCtrlEnabled,
                                    })
                                    .catch(() => {});
                                }}
                              />
                              <span className="md-field-hint">
                                Default On for legacy watches/computers; Off removes the 27.43 s
                                beat against FE-C and reduces battery draw.
                              </span>
                            </div>
                            <div className="md-stack" style={{ gap: 2 }}>
                              <MdSwitch
                                checked={antChannels.remoteCtrlEnabled}
                                disabled={antChannelsDisabled}
                                label="ANT+ Handlebar Remote (Ch 2 · 250 ms)"
                                onChange={(checked) => {
                                  if (!trainer.fecSettings) return;
                                  void trainer
                                    .writeFecAntChannels({
                                      bikeSpeedEnabled: antChannels.bikeSpeedEnabled,
                                      remoteCtrlEnabled: checked,
                                    })
                                    .catch(() => {});
                                }}
                              />
                              <span className="md-field-hint">
                                Default On for o-synce ANT+ remotes; Off reduces idle radio wakeups
                                and battery draw.
                              </span>
                            </div>
                            <div className="md-stack" style={{ gap: 2 }}>
                              <MdSwitch
                                checked={bleCpsEnabled}
                                disabled={bleCpsDisabled}
                                label="BLE Cycling Power Service (0x1818 · Legacy Power Meter)"
                                onChange={(checked) => {
                                  if (!trainer.fecSettings) return;
                                  void trainer.writeFecBleCps(checked).catch(() => {});
                                }}
                              />
                              <span className="md-field-hint">
                                {!bleCpsSupported
                                  ? `Requires FW >= ${MIN_BLE_CPS_FW}${trainer.productInfo?.swRevision ? ` (connected: v${trainer.productInfo.swRevision})` : ''}.`
                                  : 'Default Off for cleaner FTMS-first discovery in Zwift. Enable only for legacy BLE-only watches/computers without FTMS (0x1826). Advertising updates immediately; full GATT removal after switching Off completes on next sleep/reboot.'}
                              </span>
                            </div>
                            <div className="md-stack" style={{ gap: 2 }}>
                              <MdSwitch
                                checked={antErgDiagEnabled}
                                disabled={antErgDiagDisabled}
                                label={`ANT+ FE-C ERG Diagnostics Broadcast (0xF6 / 0xF7 · 0xF2 Bit 5 / 0x${SETTING_ANT_ERG_DIAG_ENABLED.toString(16).toUpperCase().padStart(2, '0')})`}
                                onChange={(checked) => {
                                  if (!trainer.fecSettings) return;
                                  void trainer.writeAntErgDiag(checked).catch(() => {});
                                }}
                              />
                              <span className="md-field-hint">
                                Opt-in broadcast of ERG diagnostic pages 0xF6/0xF7 over ANT+ FE-C
                                (Read 0xF2 Byte 7 Bit 5 / 0x20 · Write 0xF0:0x67:0x26; persists to
                                flash, takes effect immediately). BLE Admin (e8990001) notifies
                                0xF6/0xF7 automatically at 1 Hz and on each adjust.
                              </span>
                            </div>
                          </div>
                          <span className="md-muted" style={{ fontSize: '0.76rem' }}>
                            <strong>ANT+ FE-C</strong> (Ch 4) and <strong>BLE FTMS</strong> (0x1826)
                            stay always on as the primary trainer, config, and DFU channels.
                          </span>
                        </fieldset>
                      );
                    })()}

                    <fieldset
                      className="md-field-group"
                      style={{ gridColumn: '1 / -1' }}
                      disabled={!trainer.activeDevice || trainer.busy || trainer.fecPowerAdjust === null}
                    >
                      <div
                        className="md-row"
                        style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
                      >
                        <div className="md-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <label className="md-field-label">
                            FE-C Power Meter Pairing &amp; Adjust (Page 0xF3)
                          </label>
                          {(() => {
                            if (trainer.fecPowerAdjust === null) {
                              return <span className="md-chip sm">Select Read All</span>;
                            }
                            const reportedId = trainer.fecPowerAdjust.powerMeterId;
                            const hasSpecificId = reportedId > 0 && reportedId < 0xffff;
                            const isTempUnpaired =
                              tempUnpairedPmId !== null && pmMode === 'disabled';
                            const canTempUnpair =
                              !isTempUnpaired &&
                              (Boolean(trainer.extraInfo?.powerMeterConnected) ||
                                reportedId !== 0xffff);
                            const savedLabel =
                              tempUnpairedPmId !== null &&
                              tempUnpairedPmId > 0 &&
                              tempUnpairedPmId < 0xffff
                                ? `#${tempUnpairedPmId}`
                                : tempUnpairedPmId === 0
                                  ? 'Auto-pair'
                                  : null;
                            return (
                              <>
                                {isTempUnpaired ? (
                                  <span className="md-chip sm warn">
                                    Roller ANT+ PM: Temporarily Unpaired
                                    {savedLabel ? ` (saved: ${savedLabel})` : ''}
                                  </span>
                                ) : trainer.extraInfo?.powerMeterConnected ? (
                                  <span className="md-chip sm ok">
                                    Roller ANT+ PM: Connected
                                    {hasSpecificId ? ` (#${reportedId})` : ''}
                                  </span>
                                ) : reportedId === 0xffff ? (
                                  <span className="md-chip sm">Roller ANT+ PM: Disabled</span>
                                ) : (
                                  <span className="md-chip sm warn">
                                    Roller ANT+ PM: Not Connected
                                    {hasSpecificId ? ` (target #${reportedId})` : ''}
                                  </span>
                                )}
                                {canTempUnpair && (
                                  <button
                                    type="button"
                                    className="md-btn md-btn-outlined sm"
                                    style={{ minHeight: 26, padding: '0 10px', fontSize: '0.75rem' }}
                                    disabled={
                                      !trainer.activeDevice ||
                                      trainer.busy ||
                                      trainer.fecPowerAdjust === null
                                    }
                                    title="Disconnect the external power meter for this session only without changing your saved pairing (restores automatically on roller reboot)"
                                    onClick={() => {
                                      const cur = trainer.fecPowerAdjust;
                                      if (!cur) return;
                                      const priorId =
                                        cur.powerMeterId !== 0xffff
                                          ? cur.powerMeterId
                                          : pmMode === 'auto'
                                            ? 0
                                            : pmMode === 'specific'
                                              ? Number(pmIdInput)
                                              : 0xffff;
                                      setTempUnpairedPmId(
                                        Number.isFinite(priorId) ? priorId : 0xffff,
                                      );
                                      setPmMode('disabled');
                                      void trainer.writeFecPowerAdjust({
                                        powerMeterId: 0xffff,
                                        adjustSeconds: cur.adjustSeconds,
                                        averageSeconds: cur.averageSeconds,
                                        servoSmoothingSteps: cur.servoSmoothingSteps,
                                        minAdjustSpeedMps: cur.minAdjustSpeedMps,
                                        persist: false,
                                      });
                                    }}
                                  >
                                    Unpair temporarily
                                  </button>
                                )}
                                {isTempUnpaired &&
                                  tempUnpairedPmId !== null &&
                                  tempUnpairedPmId !== 0xffff && (
                                    <button
                                      type="button"
                                      className="md-btn md-btn-tonal sm"
                                      style={{
                                        minHeight: 26,
                                        padding: '0 10px',
                                        fontSize: '0.75rem',
                                      }}
                                      disabled={
                                        !trainer.activeDevice ||
                                        trainer.busy ||
                                        trainer.fecPowerAdjust === null
                                      }
                                      title="Restore your external power meter pairing for this session"
                                      onClick={() => {
                                        const cur = trainer.fecPowerAdjust;
                                        if (!cur) return;
                                        const restoreId = tempUnpairedPmId;
                                        setTempUnpairedPmId(null);
                                        if (restoreId === 0) {
                                          setPmMode('auto');
                                        } else {
                                          setPmMode('specific');
                                          setPmIdInput(String(restoreId));
                                        }
                                        void trainer.writeFecPowerAdjust({
                                          powerMeterId: restoreId,
                                          adjustSeconds: cur.adjustSeconds,
                                          averageSeconds: cur.averageSeconds,
                                          servoSmoothingSteps: cur.servoSmoothingSteps,
                                          minAdjustSpeedMps: cur.minAdjustSpeedMps,
                                          persist: false,
                                        });
                                      }}
                                    >
                                      {tempUnpairedPmId === 0
                                        ? 'Restore Auto-pair'
                                        : `Re-pair #${tempUnpairedPmId}`}
                                    </button>
                                  )}
                              </>
                            );
                          })()}
                        </div>
                        <div className="md-row" style={{ gap: 4 }}>
                          <button
                            type="button"
                            className={`md-filter-chip ${speedUnit === 'kph' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleSpeedUnitChange('kph')}
                          >
                            kph
                          </button>
                          <button
                            type="button"
                            className={`md-filter-chip ${speedUnit === 'mph' ? 'selected' : ''}`}
                            style={{ minHeight: 26, padding: '0 8px', fontSize: '0.75rem' }}
                            onClick={() => handleSpeedUnitChange('mph')}
                          >
                            mph
                          </button>
                        </div>
                      </div>
                      <span className="md-field-hint">
                        Status reflects the roller&apos;s internal ANT+ Bike Power link (Page
                        0xF1), separate from any BLE power meter connected to the PWA. Quick
                        one-click pairing is available in <strong>Scan &amp; Connect</strong> above.
                      </span>
                      <div className="md-row">
                        <label className="md-choice-item">
                          <input
                            type="radio"
                            name="pmMode"
                            checked={pmMode === 'auto'}
                            onChange={() => setPmMode('auto')}
                          />
                          Auto-connect any (ID 0)
                        </label>
                        <label className="md-choice-item">
                          <input
                            type="radio"
                            name="pmMode"
                            checked={pmMode === 'specific'}
                            onChange={() => setPmMode('specific')}
                          />
                          Specific ID
                        </label>
                        <div className="md-stack" style={{ gap: 4 }}>
                          <input
                            type="number"
                            className={`md-input ${pmIdErr ? 'invalid' : ''}`}
                            aria-invalid={pmIdErr ? true : undefined}
                            min={1}
                            max={65534}
                            step={1}
                            disabled={pmMode !== 'specific'}
                            value={pmIdInput}
                            onChange={(e) => setPmIdInput(e.target.value)}
                            placeholder="PM ANT+ ID"
                            style={{ width: 120 }}
                          />
                          {pmIdErr && <span className="md-field-error">{pmIdErr}</span>}
                        </div>
                        <label className="md-choice-item">
                          <input
                            type="radio"
                            name="pmMode"
                            checked={pmMode === 'disabled'}
                            onChange={() => setPmMode('disabled')}
                          />
                          Disabled (65535)
                        </label>
                      </div>
                      <div className="md-cal-slider-grid">
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">Adjust (s)</span>
                          <input
                            type="number"
                            className={`md-input ${pmAdjustErr ? 'invalid' : pmAdjustAvgWarning ? 'warning' : ''}`}
                            aria-invalid={pmAdjustErr ? true : undefined}
                            min={0}
                            max={254}
                            step={1}
                            value={pmAdjustSec}
                            onChange={(e) => setPmAdjustSec(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          <input
                            type="range"
                            className="md-slider"
                            min={0}
                            max={30}
                            step={1}
                            value={clampSliderValue(pmAdjustSec, 0, 30, 3)}
                            onChange={(e) =>
                              setPmAdjustSec(String(Math.round(Number(e.target.value))))
                            }
                            aria-label="Power adjust interval slider (seconds)"
                          />
                          {pmAdjustErr && <span className="md-field-error">{pmAdjustErr}</span>}
                        </div>
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">Average (1–4 s)</span>
                          <input
                            type="number"
                            className={`md-input ${pmAverageErr ? 'invalid' : pmAdjustAvgWarning ? 'warning' : ''}`}
                            aria-invalid={pmAverageErr ? true : undefined}
                            min={1}
                            max={4}
                            step={1}
                            value={pmAverageSec}
                            onChange={(e) => setPmAverageSec(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          <input
                            type="range"
                            className="md-slider"
                            min={1}
                            max={4}
                            step={1}
                            value={clampSliderValue(pmAverageSec, 1, 4, 3)}
                            onChange={(e) =>
                              setPmAverageSec(String(Math.round(Number(e.target.value))))
                            }
                            aria-label="Power averaging window slider (seconds)"
                          />
                          {pmAverageErr && <span className="md-field-error">{pmAverageErr}</span>}
                        </div>
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">Smoothing (0–20)</span>
                          <input
                            type="number"
                            className={`md-input ${pmSmoothingErr ? 'invalid' : ''}`}
                            aria-invalid={pmSmoothingErr ? true : undefined}
                            min={0}
                            max={20}
                            step={1}
                            value={pmSmoothing}
                            onChange={(e) => setPmSmoothing(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          <input
                            type="range"
                            className="md-slider"
                            min={0}
                            max={20}
                            step={1}
                            value={clampSliderValue(pmSmoothing, 0, 20, 5)}
                            onChange={(e) =>
                              setPmSmoothing(String(Math.round(Number(e.target.value))))
                            }
                            aria-label="Servo smoothing steps slider"
                          />
                          {pmSmoothingErr && (
                            <span className="md-field-error">{pmSmoothingErr}</span>
                          )}
                        </div>
                        <div className="md-cal-slider-item">
                          <span className="md-field-label">Min Speed ({speedUnit})</span>
                          <input
                            type="number"
                            className={`md-input ${pmMinSpeedErr ? 'invalid' : ''}`}
                            aria-invalid={pmMinSpeedErr ? true : undefined}
                            min={0}
                            max={speedUnit === 'mph' ? 56.8 : 91.4}
                            step="0.1"
                            value={pmMinSpeed}
                            onChange={(e) => setPmMinSpeed(e.target.value)}
                            style={{ width: '100%' }}
                          />
                          <input
                            type="range"
                            className="md-slider"
                            min={0}
                            max={speedUnit === 'mph' ? 20 : 32}
                            step={0.5}
                            value={clampSliderValue(
                              pmMinSpeed,
                              0,
                              speedUnit === 'mph' ? 20 : 32,
                              speedUnit === 'mph' ? 9.0 : 14.4,
                            )}
                            onChange={(e) => setPmMinSpeed(Number(e.target.value).toFixed(1))}
                            aria-label={`Minimum adjust speed slider (${speedUnit})`}
                          />
                          {pmMinSpeedErr && (
                            <span className="md-field-error">{pmMinSpeedErr}</span>
                          )}
                        </div>
                      </div>
                      {tempUnpairedPmId !== null && pmMode === 'disabled' && (
                        <div className="md-banner warn" role="status" aria-live="polite">
                          <span className="md-banner-icon">
                            <WarningIcon size={18} />
                          </span>
                          <span>
                            External power meter is temporarily unpaired for this session
                            {tempUnpairedPmId > 0 && tempUnpairedPmId < 0xffff
                              ? ` (saved #${tempUnpairedPmId} restores on reboot)`
                              : tempUnpairedPmId === 0
                                ? ' (saved Auto-pair restores on reboot)'
                                : ''}
                            . Clicking <strong>Write 0xF3</strong> applies adjust/smoothing changes
                            for this session while keeping it unpaired without overwriting your
                            saved pairing.
                          </span>
                        </div>
                      )}
                      {tempUnpairedPmId === null &&
                        pmMode !== 'disabled' &&
                        trainer.fecPowerAdjust !== null &&
                        trainer.extraInfo?.powerMeterConnected === false && (
                          <div className="md-banner warn" role="status" aria-live="polite">
                            <span className="md-banner-icon">
                              <WarningIcon size={18} />
                            </span>
                            <span>
                              Roller power meter is currently disconnected — clicking{' '}
                              <strong>Write 0xF3</strong> will re-send{' '}
                              {pmMode === 'auto'
                                ? 'Auto-pair (ID 0)'
                                : `target #${pmIdInput}`}
                              . Use <strong>Unpair temporarily</strong> above first if you want to
                              keep it unpaired while changing adjust/average settings.
                            </span>
                          </div>
                        )}
                      {pmAdjustAvgWarning && (
                        <div className="md-banner warn" role="status" aria-live="polite">
                          <span className="md-banner-icon">
                            <WarningIcon size={18} />
                          </span>
                          <span>{pmAdjustAvgWarning}</span>
                        </div>
                      )}
                      <div className="md-row">
                        <button
                          type="button"
                          className="md-btn md-btn-filled sm"
                          disabled={!fecPaCanWrite}
                          onClick={() => {
                            const minSpeedDeciMps = parseSpeedToDeciMps(pmMinSpeed, speedUnit);
                            if (minSpeedDeciMps === undefined) return;
                            const resolved = resolvePowerAdjustWrite({
                              pmMode,
                              pmIdInput,
                              persistSettings,
                              tempUnpairedPmId,
                            });
                            if (!resolved.keptTemporarilyUnpaired) {
                              setTempUnpairedPmId(null);
                            }
                            void trainer.writeFecPowerAdjust({
                              powerMeterId: resolved.powerMeterId,
                              adjustSeconds: Number(pmAdjustSec),
                              averageSeconds: Number(pmAverageSec),
                              servoSmoothingSteps: Number(pmSmoothing),
                              minAdjustSpeedMps: minSpeedDeciMps,
                              persist: resolved.persist,
                            });
                          }}
                        >
                          {tempUnpairedPmId !== null && pmMode === 'disabled'
                            ? 'Write 0xF3 (Keep Unpaired)'
                            : 'Write 0xF3'}
                        </button>
                      </div>
                    </fieldset>
                  </div>
                )}
              </section>

              <SettingsReferenceModal
                open={showSettingsRef}
                onClose={() => setShowSettingsRef(false)}
              />

              {/* 4. Gearing Setup (local browser config for Gear Ratio & Shift Stats) */}
              <GearSetupCard
                className="md-span-2"
                config={gear.gearConfig}
                measuredWheelMm={gear.gearEstimate?.measuredWheelCircumferenceMm ?? null}
                calibrationSamples={gear.gearEstimate?.stats.calibrationSampleCount ?? 0}
                onChange={gear.setGearConfig}
              />

              {/* 5. Power Controls (Battery Charger & Deep Sleep) */}
              {caps.canPowerControl ? (
                <section className="md-card md-span-2" aria-label="Power Controls">
                  <div className="md-card-header">
                    <div className="md-card-title-group">
                      <span className="md-card-icon">
                        <PowerSettingsIcon size={22} />
                      </span>
                      <div>
                        <h2>Power Controls</h2>
                        <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                          One-shot roller hardware power actions (not affected by Persist to Flash)
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="md-list">
                    <div className="md-list-item md-action-list-item">
                      <div className="md-list-leading">
                        <span className="md-list-avatar">
                          <BatteryChargingIcon size={20} />
                        </span>
                        <div className="md-list-text">
                          <span className="md-list-headline">Battery Charger</span>
                          <span className="md-list-supporting">
                            Sends a blind toggle (0xF0/0x67/0x15). Charger state is not reported
                            back; no-op on rollers without charger hardware.
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="md-btn md-btn-tonal sm"
                        onClick={() => void trainer.toggleBatteryCharger()}
                        disabled={
                          !trainer.activeDevice ||
                          trainer.deviceConnectionState !== 'connected' ||
                          trainer.busy ||
                          isSpinDownActive
                        }
                      >
                        Toggle Charger
                      </button>
                    </div>

                    <div className="md-list-item md-action-list-item">
                      <div className="md-list-leading">
                        <span className="md-list-avatar danger">
                          <PowerSettingsIcon size={20} />
                        </span>
                        <div className="md-list-text">
                          <span className="md-list-headline">Deep Sleep</span>
                          <span className="md-list-supporting">
                            Powers the roller down (0xF0/0x67/0x1B). Accelerometer wake is disabled
                            — press the physical board button to wake it back up.
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="md-btn md-btn-danger sm"
                        onClick={() => setShowSleepConfirm(true)}
                        disabled={
                          !trainer.activeDevice ||
                          trainer.deviceConnectionState !== 'connected' ||
                          trainer.busy ||
                          isSpinDownActive
                        }
                      >
                        Sleep
                      </button>
                    </div>
                  </div>

                  {(!trainer.activeDevice || trainer.deviceConnectionState !== 'connected') && (
                    <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                      Connect to a roller to send power commands.
                    </p>
                  )}
                  {isSpinDownActive && (
                    <p className="md-muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                      Power controls are disabled while spin-down calibration is active.
                    </p>
                  )}
                </section>
              ) : (
                <section className="md-card md-span-2" aria-label="Power Controls">
                  <div className="md-card-header">
                    <div className="md-card-title-group">
                      <span className="md-card-icon">
                        <PowerSettingsIcon size={22} />
                      </span>
                      <h2>Power Controls</h2>
                    </div>
                    <span className="md-chip sm">Requires ANT+ / Admin BLE</span>
                  </div>
                  <p className="md-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                    Battery charger toggle and deep sleep commands require ANT+ USB or IRT Admin
                    BLE (firmware v2.3.0+).
                  </p>
                </section>
              )}

              {showSleepConfirm && (
                <div
                  className="md-modal-backdrop"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setShowSleepConfirm(false);
                  }}
                >
                  <section
                    className="md-dialog"
                    role="alertdialog"
                    aria-modal="true"
                    aria-labelledby="sleep-dialog-title"
                    aria-describedby="sleep-dialog-desc"
                  >
                    <div className="md-dialog-icon" aria-hidden="true">
                      <PowerSettingsIcon size={22} />
                    </div>
                    <h2 id="sleep-dialog-title" className="md-dialog-title">
                      Put roller to sleep?
                    </h2>
                    <p id="sleep-dialog-desc" className="md-dialog-content">
                      This sends the deep sleep command to{' '}
                      <strong>
                        {trainer.activeDevice?.deviceId
                          ? `Roller #${trainer.activeDevice.deviceId}`
                          : 'the connected roller'}
                      </strong>
                      . Accelerometer wake is disabled on e-Motion firmware — you will need to
                      press the physical button on the roller board to wake it back up.
                    </p>
                    <div className="md-dialog-actions">
                      <button
                        type="button"
                        className="md-btn md-btn-text"
                        onClick={() => setShowSleepConfirm(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="md-btn md-btn-danger"
                        onClick={() => {
                          setShowSleepConfirm(false);
                          void trainer.putDeviceToSleep();
                        }}
                      >
                        Put to Sleep
                      </button>
                    </div>
                  </section>
                </div>
              )}

              {/* 6. Advanced Debug (collapsed by default) */}
              {caps.canPowerControl ? (
                <section className="md-card md-span-2">
                  <details>
                    <summary
                      style={{
                        cursor: 'pointer',
                        fontWeight: 600,
                        fontSize: '0.95rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <WarningIcon size={18} />
                      Advanced Debug
                    </summary>
                    <div className="md-stack" style={{ gap: 10, marginTop: 12 }}>
                      <div className="md-banner info">
                        <span className="md-banner-icon">
                          <WarningIcon size={18} />
                        </span>
                        <div>
                          <strong>Power Meter Background Scan (0xF0 / 0x65):</strong> Toggling
                          background scan drops the roller&apos;s active Bike Power meter connection
                          and logs discovered ANT+ IDs only to the roller&apos;s UART/RTT debug
                          console (results are not transmitted over ANT+).
                        </div>
                      </div>
                      <div className="md-row">
                        <button
                          type="button"
                          className="md-btn md-btn-outlined sm"
                          disabled={!trainer.activeDevice || trainer.busy || isSpinDownActive}
                          onClick={() => void trainer.toggleBgScanning()}
                        >
                          Toggle PM Background Scan (0xF0/0x65)
                        </button>
                      </div>
                    </div>
                  </details>
                </section>
              ) : (
                <section className="md-card md-span-2" aria-label="Advanced Debug">
                  <div className="md-card-header">
                    <div className="md-card-title-group">
                      <span className="md-card-icon">
                        <WarningIcon size={22} />
                      </span>
                      <h2>Advanced Debug</h2>
                    </div>
                    <span className="md-chip sm">Requires ANT+ / Admin BLE</span>
                  </div>
                  <p className="md-muted" style={{ margin: 0, fontSize: '0.84rem' }}>
                    ANT+ Power Meter background scan debugging (0xF0/0x65) requires ANT+ USB or
                    IRT Admin BLE (firmware v2.3.0+).
                  </p>
                </section>
              )}

              {/* 7. Raw Packet / BLE GATT Log (collapsed by default) */}
              <section className="md-card md-span-2">
                <div className="md-card-header">
                  <button
                    type="button"
                    className="md-scan-card-toggle"
                    aria-expanded={packetLogExpanded}
                    aria-controls="raw-packet-log-panel"
                    onClick={() => setPacketLogExpanded((prev) => !prev)}
                  >
                    <span className="md-card-icon">
                      <TerminalIcon size={22} />
                    </span>
                    <h2>{isBleMode ? 'BLE GATT Log' : 'Raw ANT+ Packet Log'}</h2>
                    {trainer.recording && (
                      <span className="md-chip danger">
                        REC · {trainer.recordedPacketCount.toLocaleString()}{' '}
                        {isBleMode ? 'evts' : 'pkts'} ·{' '}
                        {trainer.recordingMode === 'stream' ? 'Streaming' : 'Buffered'}
                      </span>
                    )}
                    {!packetLogExpanded && (isBleMode ? ble.logPaused : ant.logPaused) && (
                      <span className="md-chip warn">Paused</span>
                    )}
                    <span
                      className={`md-scan-chevron ${packetLogExpanded ? 'expanded' : ''}`}
                    >
                      <ChevronDownIcon size={18} />
                    </span>
                  </button>
                  <div className="md-row">
                    {!trainer.recording ? (
                      <button
                        type="button"
                        className="md-btn md-btn-filled sm"
                        onClick={() => void trainer.startRecording(true)}
                        disabled={!canRecord}
                      >
                        <RecordDotIcon size={14} />
                        Record .jsonl
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="md-btn md-btn-danger sm"
                        onClick={() => void trainer.stopRecording()}
                      >
                        <StopIcon size={14} />
                        Stop &amp; Save
                      </button>
                    )}
                    {packetLogExpanded && (
                      <>
                        <button
                          type="button"
                          className="md-btn md-btn-tonal sm"
                          onClick={() =>
                            isBleMode
                              ? ble.setLogPaused(!ble.logPaused)
                              : ant.setLogPaused(!ant.logPaused)
                          }
                        >
                          {(isBleMode ? ble.logPaused : ant.logPaused) ? 'Resume' : 'Pause'}
                        </button>
                        <button
                          type="button"
                          className="md-btn md-btn-text sm"
                          onClick={isBleMode ? ble.clearLogs : ant.clearLogs}
                        >
                          Clear
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {packetLogExpanded && (
                  <div id="raw-packet-log-panel" className="md-stack" style={{ gap: 12 }}>
                    {isBleMode ? (
                      <>
                        <div className="md-row" role="group" aria-label="Filter BLE GATT log">
                          {(
                            [
                              ['all', 'All'],
                              ['control', 'FTMS Control (0x2AD9)'],
                              ['admin', 'IRT Admin'],
                              ['telemetry', 'Status / Telemetry'],
                              ['tx', 'TX only'],
                            ] as const
                          ).map(([value, label]) => {
                            const selected = bleLogFilter === value;
                            return (
                              <button
                                key={value}
                                type="button"
                                className={`md-filter-chip ${selected ? 'selected' : ''}`}
                                aria-pressed={selected}
                                onClick={() => setBleLogFilter(value)}
                              >
                                {selected && <CheckIcon size={16} />}
                                {label}
                              </button>
                            );
                          })}
                        </div>

                        <div className="md-log-box">
                          {visibleBleLogs.length === 0 ? (
                            <div className="md-muted">No BLE GATT events logged yet.</div>
                          ) : (
                            visibleBleLogs.map((entry) => (
                              <div className="md-log-line" key={entry.id}>
                                <span className="md-muted">
                                  {new Date(entry.timestampMs).toISOString().slice(11, 23)}
                                </span>
                                <span
                                  className={entry.direction === 'TX' ? 'md-log-tx' : 'md-log-rx'}
                                >
                                  {entry.direction}
                                </span>
                                <span className="md-muted">{entry.charUuid}</span>
                                <span>[{formatHexBytes(entry.data)}]</span>
                                {entry.decoded && <span>{entry.decoded}</span>}
                                {entry.note && <span className="md-muted">— {entry.note}</span>}
                              </div>
                            ))
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        {/* M3 Filter Chips for Packet Log */}
                        <div className="md-row" role="group" aria-label="Filter packet log">
                          {(
                            [
                              ['all', 'All packets'],
                              ['irt', 'IRT & Calibration'],
                              ['pm', 'Power Meter (Ch 1)'],
                              ['tx', 'TX only'],
                            ] as const
                          ).map(([value, label]) => {
                            const selected = logFilter === value;
                            return (
                              <button
                                key={value}
                                type="button"
                                className={`md-filter-chip ${selected ? 'selected' : ''}`}
                                aria-pressed={selected}
                                onClick={() => setLogFilter(value)}
                              >
                                {selected && <CheckIcon size={16} />}
                                {label}
                              </button>
                            );
                          })}
                        </div>

                        <div className="md-log-box">
                          {visibleLogs.length === 0 ? (
                            <div className="md-muted">No packets logged yet.</div>
                          ) : (
                            visibleLogs.map((entry) => (
                              <div className="md-log-line" key={entry.id}>
                                <span className="md-muted">
                                  {new Date(entry.timestampMs).toISOString().slice(11, 23)}
                                </span>
                                <span
                                  className={entry.direction === 'TX' ? 'md-log-tx' : 'md-log-rx'}
                                >
                                  {entry.direction}
                                </span>
                                <span className="md-muted">
                                  {entry.channel === ANT_CHANNEL_POWER_METER ? 'PM' : 'IRT'}
                                </span>
                                <span>
                                  p=0x{entry.page.toString(16).toUpperCase().padStart(2, '0')}
                                </span>
                                <span>[{formatHex(entry.data)}]</span>
                                {entry.note && <span className="md-muted">— {entry.note}</span>}
                              </div>
                            ))
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}

          <footer className="md-app-footer">
            Inside Ride ANT+ Bench · {appVersionLabel}
          </footer>
        </main>
      </div>

      {/* Bottom Navigation Bar (Mobile / Compact < 600px) */}
      {mobileMoreOpen && (
        <>
          <div
            className="md-nav-more-backdrop"
            aria-hidden="true"
            onClick={() => setMobileMoreOpen(false)}
          />
          <div
            className="md-nav-more-menu"
            role="menu"
            aria-label="More navigation options"
          >
            {MOBILE_OVERFLOW_NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  aria-current={active ? 'page' : undefined}
                  className={`md-nav-more-item ${active ? 'active' : ''}`}
                  onClick={() => {
                    setActiveTab(item.id);
                    setMobileMoreOpen(false);
                  }}
                >
                  <span className="md-nav-more-item-icon">{renderNavIcon(item.id)}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </>
      )}
      <nav className="md-nav-bar" role="tablist" aria-label="Mobile navigation">
        {MOBILE_PRIMARY_NAV_ITEMS.map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`md-nav-bar-item ${active ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(item.id);
                setMobileMoreOpen(false);
              }}
            >
              <span className="md-nav-bar-pill">{renderNavIcon(item.id)}</span>
              <span>{item.shortLabel}</span>
            </button>
          );
        })}
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={mobileMoreOpen}
          className={`md-nav-bar-item ${
            mobileMoreOpen || !MOBILE_PRIMARY_NAV_IDS.includes(activeTab) ? 'active' : ''
          }`}
          onClick={() => setMobileMoreOpen((open) => !open)}
        >
          <span className="md-nav-bar-pill">
            <MoreHorizIcon size={22} />
          </span>
          <span>More</span>
        </button>
      </nav>

      <LedReferenceModal open={showLedRef} onClose={() => setShowLedRef(false)} />
    </div>
  );
}
