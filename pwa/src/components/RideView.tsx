import type { ReactNode, RefObject, TouchEvent } from 'react';
import { useCallback, useRef, useState } from 'react';
import {
  BikePowerTelemetry,
  ErgDiagContext,
  ErgDiagState,
  IrtExtraInfo,
  RESISTANCE_MODE_LABELS,
  RawStreamConfig,
  SERVO_CALIBRATION_PRESETS,
  TargetPowerLimit,
  TrainerMode,
  TrainerTelemetry,
  getErgOnTargetToleranceW,
} from '../ant/irtProtocol';
import {
  QUICK_RIDE_MARKERS,
  QuickMarkerKind,
  buildQuickMarkerPayload,
} from '../ant/rideMarkers';
import { RideMetadata } from '../ant/rideMetadata';
import {
  validateCrr,
  validateDraftingFactor,
  validateWindCoeff,
  validateWindSpeed,
} from '../ant/settingsValidation';
import { displaySpeedToMps, KPH_PER_MPS, SpeedUnit } from '../ant/speedUnits';
import {
  ActiveDevice,
  DeviceConnectionState,
  RideSample,
  RideStats,
} from '../hooks/useAntDevice';
import type { LiveAnalysisSnapshot } from '../cloud/cloudTypes';
import { LiveErgAnalysisCard } from './LiveErgAnalysisCard';

export const SURFACE_PRESETS = [
  { label: 'Road', crr: '0.0040', title: 'Road (Crr 0.0040)' },
  { label: 'Gravel', crr: '0.0070', title: 'Gravel (Crr 0.0070)' },
  { label: 'Cobble', crr: '0.0100', title: 'Cobble (Crr 0.0100)' },
] as const;

export const AERO_BIKE_FACTOR = 0.9;

export const RIDER_SIZE_PRESETS = [
  { label: 'Small', coeff: 0.42, aeroCoeff: 0.38 },
  { label: 'Medium', coeff: 0.51, aeroCoeff: 0.46 },
  { label: 'Large', coeff: 0.6, aeroCoeff: 0.54 },
] as const;

export function formatRiderWindCoeff(
  preset: (typeof RIDER_SIZE_PRESETS)[number],
  aeroBike: boolean,
): string {
  return (aeroBike ? preset.aeroCoeff : preset.coeff).toFixed(2);
}

export function toggleAeroBikeWindCoeff(currentInput: string, nextAeroBike: boolean): string {
  const trimmed = currentInput.trim();
  for (const preset of RIDER_SIZE_PRESETS) {
    const fromVal = (nextAeroBike ? preset.coeff : preset.aeroCoeff).toFixed(2);
    if (trimmed === fromVal) {
      return formatRiderWindCoeff(preset, nextAeroBike);
    }
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num <= 0) {
    return currentInput;
  }
  const scaled = nextAeroBike ? num * AERO_BIKE_FACTOR : num / AERO_BIKE_FACTOR;
  return Math.min(1.86, Math.max(0, Math.round(scaled * 100) / 100)).toFixed(2);
}
import { LiveRideChart } from './LiveRideChart';
import { GearInsightsCard } from './GearInsightsCard';
import { ErgDiagnosticsCard } from './ErgDiagnosticsCard';
import { RideMetadataCard } from './RideMetadataCard';
import { StandingValidationPill } from './StandingValidationPill';
import { MdSwitch } from './m3/MdSwitch';
import type {
  StandingValidationMarkerDetails,
  StandingValidatorSnapshot,
} from '../model/standingValidator';
import {
  GearConfig,
  GearEstimate,
  GearGateReason,
} from '../model/gearEstimator';

function formatGearGateHint(reason: GearGateReason | undefined): string {
  switch (reason) {
    case 'no_cadence':
      return 'Waiting for cadence';
    case 'no_speed':
      return 'Waiting for speed';
    case 'low_speed':
      return 'Speed > 3 m/s';
    case 'low_power':
      return 'Power > 50 W';
    case 'cadence_range':
      return 'Cadence 40–150 rpm';
    case 'unstable_cadence':
      return 'Stabilizing…';
    case 'coasting':
      return 'Coasting';
    default:
      return 'Pedal to detect';
  }
}
import {
  BikeIcon,
  CheckIcon,
  FullscreenExitIcon,
  FullscreenIcon,
  InfoIcon,
  PauseIcon,
  PlayIcon,
  RecordDotIcon,
  ReplayIcon,
  ScreenLockLandscapeIcon,
  ScreenLockPortraitIcon,
  ScreenRotationIcon,
  SpeedIcon,
  StopIcon,
  SunIcon,
  TuneIcon,
  WarningIcon,
} from './m3/Icons';
import {
  getOrientationLockLabel,
  useFullscreenOrientation,
} from '../hooks/useFullscreenOrientation';
import {
  FULLSCREEN_VIEW_MODES,
  FULLSCREEN_VIEW_MODE_LABELS,
  type FullscreenViewMode,
  detectFullscreenSwipe,
  loadFullscreenViewMode,
  saveFullscreenViewMode,
  shouldIgnoreSwipeTarget,
  stepFullscreenViewMode,
} from './fullscreenLayout';

const MPS_TO_MPH = 2.23693629;
const METERS_TO_MILES = 0.000621371;

function formatElapsed(totalSeconds: number): string {
  const sec = Math.floor(totalSeconds);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export type ErgTrackingStatus =
  | 'waiting'
  | 'speed_too_low'
  | 'speed_too_high'
  | 'on_target'
  | 'low'
  | 'high'
  | 'far_low'
  | 'far_high';

export interface ErgTrackingInfo {
  targetW: number;
  actualW: number | null;
  deltaW: number | null;
  deltaPct: number | null;
  /** Tolerance in watts around targetW considered "on target" (±max(5 W, 5%)). */
  onTargetTolW: number;
  /** Half-span of the deviation bar in watts (±max(25 W, 25%)). */
  halfSpanW: number;
  /** Half-width of the green "on target" band as a fraction of halfSpanW (0..1). */
  onTargetZoneFrac: number;
  /** Normalized marker position in [-1, 1], where 0 is exactly on target. */
  meterNorm: number;
  status: ErgTrackingStatus;
  tone: 'neutral' | 'success' | 'warning' | 'danger';
  badgeLabel: string;
}

export function computeErgTracking(params: {
  targetW: number;
  actualW: number | null;
  targetPowerLimit?: TargetPowerLimit;
}): ErgTrackingInfo {
  const targetW = Math.max(0, Math.round(params.targetW));
  const onTargetTolW = getErgOnTargetToleranceW(targetW);
  const warnTolW = Math.max(15, Math.round(targetW * 0.12));
  const halfSpanW = Math.max(25, Math.round(targetW * 0.25));
  const onTargetZoneFrac = Math.min(1, onTargetTolW / halfSpanW);

  if (params.actualW === null) {
    return {
      targetW,
      actualW: null,
      deltaW: null,
      deltaPct: null,
      onTargetTolW,
      halfSpanW,
      onTargetZoneFrac,
      meterNorm: 0,
      status: 'waiting',
      tone: 'neutral',
      badgeLabel: 'Waiting',
    };
  }

  const actualW = Math.round(params.actualW);
  const deltaW = actualW - targetW;
  const deltaPct = targetW > 0 ? Math.round((deltaW / targetW) * 100) : null;
  const meterNorm = Math.max(-1, Math.min(1, deltaW / halfSpanW));

  let status: ErgTrackingStatus;
  let tone: ErgTrackingInfo['tone'];
  let badgeLabel: string;

  if (params.targetPowerLimit === 'speed_too_low') {
    status = 'speed_too_low';
    tone = 'warning';
    badgeLabel = 'Speed low';
  } else if (params.targetPowerLimit === 'speed_too_high') {
    status = 'speed_too_high';
    tone = 'warning';
    badgeLabel = 'Speed high';
  } else if (Math.abs(deltaW) <= onTargetTolW) {
    status = 'on_target';
    tone = 'success';
    badgeLabel = 'On target';
  } else if (deltaW < 0) {
    const isFar = Math.abs(deltaW) > warnTolW;
    status = isFar ? 'far_low' : 'low';
    tone = isFar ? 'danger' : 'warning';
    badgeLabel = 'Low';
  } else {
    const isFar = deltaW > warnTolW;
    status = isFar ? 'far_high' : 'high';
    tone = isFar ? 'danger' : 'warning';
    badgeLabel = 'High';
  }

  return {
    targetW,
    actualW,
    deltaW,
    deltaPct,
    onTargetTolW,
    halfSpanW,
    onTargetZoneFrac,
    meterNorm,
    status,
    tone,
    badgeLabel,
  };
}

export function formatErgDelta(deltaW: number, deltaPct: number | null): string {
  const sign = deltaW > 0 ? '+' : '';
  const pct =
    deltaPct !== null ? ` (${deltaPct > 0 ? '+' : ''}${deltaPct}%)` : '';
  return `Δ ${sign}${deltaW} W${pct}`;
}

export function resolveRideCadence(params: {
  telemetry: TrainerTelemetry;
  powerMeterTelemetry?: BikePowerTelemetry | null;
  powerMeterConnectionState?: DeviceConnectionState;
}): { cadenceRpm: number | null; source: 'pm' | 'roller' | null } {
  const pmCadence =
    params.powerMeterConnectionState === 'connected'
      ? params.powerMeterTelemetry?.cadenceRpm
      : undefined;
  if (pmCadence !== undefined) {
    return { cadenceRpm: pmCadence, source: 'pm' };
  }
  if (params.telemetry.cadenceRpm !== undefined) {
    return { cadenceRpm: params.telemetry.cadenceRpm, source: 'roller' };
  }
  return { cadenceRpm: null, source: null };
}

export function resolveErgTargetW(
  ergTargetW: number | null | undefined,
  extraInfo: IrtExtraInfo | null,
): number | null {
  return ergTargetW ?? extraInfo?.target ?? null;
}

export function resolvePmPairedToRoller(params: {
  extraInfo: IrtExtraInfo | null;
  isPmLinkedToRoller?: boolean;
}): boolean {
  if (params.extraInfo !== null) {
    return params.extraInfo.powerMeterConnected;
  }
  return Boolean(params.isPmLinkedToRoller);
}

export function resolveRideAvgPower(params: {
  avgWindow: 3 | 10 | 30;
  rideStats: RideStats;
  pmConnected: boolean;
}): { avgPowerW: number; rollerAvgPowerW: number; source: 'pm' | 'roller' } {
  const rollerAvgPowerW =
    params.avgWindow === 3
      ? params.rideStats.powerAvg3s
      : params.avgWindow === 10
        ? params.rideStats.powerAvg10s
        : params.rideStats.powerAvg30s;
  const pmAvgPowerW =
    params.avgWindow === 3
      ? params.rideStats.pmPowerAvg3s
      : params.avgWindow === 10
        ? params.rideStats.pmPowerAvg10s
        : params.rideStats.pmPowerAvg30s;

  if (params.pmConnected && pmAvgPowerW !== null) {
    return { avgPowerW: pmAvgPowerW, rollerAvgPowerW, source: 'pm' };
  }
  return { avgPowerW: rollerAvgPowerW, rollerAvgPowerW, source: 'roller' };
}

export type RideBleControlBannerState = 'none' | 'cps_read_only' | 'needs_control';

export function getRideBleControlBannerState(params: {
  isBle: boolean;
  hasActiveDevice: boolean;
  connectionState: DeviceConnectionState;
  bleFtmsSupported: boolean;
  bleHasControl: boolean;
}): RideBleControlBannerState {
  if (!params.isBle || !params.hasActiveDevice || params.connectionState !== 'connected') {
    return 'none';
  }
  if (!params.bleFtmsSupported) {
    return 'cps_read_only';
  }
  if (!params.bleHasControl) {
    return 'needs_control';
  }
  return 'none';
}

export function clampRideGradePct(gradePct: number): number {
  const safe = Number.isFinite(gradePct) ? gradePct : 0;
  const clamped = Number(Math.max(-200, Math.min(200, safe)).toFixed(1));
  return Object.is(clamped, -0) ? 0 : clamped;
}

export function clampRideErgWatts(watts: number, maxW = 2000): number {
  const safe = Number.isFinite(watts) ? watts : 0;
  return Math.max(0, Math.min(maxW, Math.round(safe)));
}

export function clampRideBasicPct(pct: number): number {
  const safe = Number.isFinite(pct) ? pct : 0;
  return Math.max(0, Math.min(100, safe));
}

const TRAINER_MODE_LABELS: Record<TrainerMode, string> = {
  standard: 'Standard',
  resistance: 'Basic / %',
  erg: 'ERG',
  simulation: 'Simulation',
};

export interface RideViewProps {
  headerBanner?: ReactNode;
  transportMode?: 'ant' | 'ble';
  activeDevice: ActiveDevice | null;
  connectionState?: DeviceConnectionState;
  powerMeterDevice?: ActiveDevice | null;
  powerMeterConnectionState?: DeviceConnectionState;
  powerMeterTelemetry?: BikePowerTelemetry | null;
  powerMeterLabel?: string;
  pmPairedToRoller?: boolean;
  rollerPmUnpaired?: boolean;
  busy: boolean;
  screenAwake?: boolean;
  extraInfo: IrtExtraInfo | null;
  telemetry: TrainerTelemetry;
  rideSamples: RideSample[];
  rideStats: RideStats;
  trainerMode: TrainerMode | null;
  ergTargetW?: number | null;
  hasExtraInfo?: boolean;
  canMoveServo?: boolean;
  draftingSupported?: boolean;
  canControlErg?: boolean;
  canControlSim?: boolean;
  canControlBasicResistance?: boolean;
  canControlPauseResume?: boolean;
  trainerPaused?: boolean;
  supportsNativePause?: boolean;
  bleFtmsSupported?: boolean;
  bleHasControl?: boolean;
  ergWatts: number;
  gradePct: number;
  basicPct: number;
  speedUnit?: SpeedUnit;
  crrInput?: string;
  windCoeffInput?: string;
  windSpeedInput?: string;
  draftingInput?: string;
  aeroBike?: boolean;
  windSupported?: boolean;
  calibrationActive?: boolean;
  onErgWattsChange: (watts: number) => void;
  onGradePctChange: (grade: number) => void;
  onBasicPctChange: (pct: number) => void;
  onCrrInputChange?: (crr: string) => void;
  onWindCoeffInputChange?: (coeff: string) => void;
  onWindSpeedInputChange?: (speed: string) => void;
  onDraftingInputChange?: (draft: string) => void;
  onAeroBikeChange?: (aero: boolean) => void;
  onResetRide: () => void;
  onSetTargetPower: (watts: number) => Promise<void>;
  onSetTrackResistance: (gradePct: number, crr?: number) => Promise<void>;
  onSetSimulation?: (opts: {
    gradePct: number;
    crr?: number;
    windCoeffKgPerM?: number;
    windSpeedKmh?: number;
    draftingFactor?: number;
  }) => Promise<void>;
  onSetBasicResistance: (pct: number) => Promise<void>;
  onMoveServo: (pos: number) => Promise<void>;
  onPauseTrainer?: () => void;
  onResumeTrainer?: () => void;
  onRequestBleControl?: () => void;
  gearConfig?: GearConfig;
  gearEstimate?: GearEstimate | null;
  gearCanExportCsv?: boolean;
  onExportGearCsv?: () => void;
  onSwapGearRing?: () => void;
  cloudStreaming?: boolean;
  cloudAnalysis?: LiveAnalysisSnapshot | null;
  recording?: boolean;
  canRecord?: boolean;
  autoRecordEnabled?: boolean;
  onAutoRecordChange?: (enabled: boolean) => void;
  onStartRecording?: () => void;
  onStopRecording?: () => void;
  onRecordMarker?: (label: string, details?: Record<string, unknown>) => void;
  savedRideMetadata?: RideMetadata;
  effectiveRideMetadata?: RideMetadata;
  onRideMetadataChange?: (next: RideMetadata) => void;
  ergDiagF6?: ErgDiagState | null;
  ergDiagF7?: ErgDiagContext | null;
  standingSnapshot?: StandingValidatorSnapshot;
  recentStandingConfirmation?: StandingValidationMarkerDetails | null;
  onRejectStanding?: () => void;
  canStreamRaw?: boolean;
  rawStreamConfig?: RawStreamConfig;
  onSetRawStream?: (next: RawStreamConfig) => void;
  autoStreamAccel?: boolean;
  onAutoStreamAccelChange?: (enabled: boolean) => void;
}

export function RideView({
  headerBanner,
  transportMode = 'ant',
  activeDevice,
  connectionState = 'disconnected',
  powerMeterDevice = null,
  powerMeterConnectionState = 'disconnected',
  powerMeterTelemetry = null,
  powerMeterLabel,
  pmPairedToRoller,
  rollerPmUnpaired = false,
  busy,
  screenAwake = false,
  extraInfo,
  telemetry,
  rideSamples,
  rideStats,
  trainerMode,
  ergTargetW,
  hasExtraInfo = true,
  canMoveServo = true,
  draftingSupported,
  canControlErg = true,
  canControlSim = true,
  canControlBasicResistance = true,
  canControlPauseResume = false,
  trainerPaused = false,
  supportsNativePause = false,
  bleFtmsSupported = true,
  bleHasControl = true,
  ergWatts,
  gradePct,
  basicPct,
  speedUnit = 'mph',
  crrInput = '0.0040',
  windCoeffInput = '0.51',
  windSpeedInput = '0',
  draftingInput = '1.00',
  aeroBike = false,
  windSupported = false,
  calibrationActive = false,
  onErgWattsChange,
  onGradePctChange,
  onBasicPctChange,
  onCrrInputChange,
  onWindCoeffInputChange,
  onWindSpeedInputChange,
  onDraftingInputChange,
  onAeroBikeChange,
  onResetRide,
  onSetTargetPower,
  onSetTrackResistance,
  onSetSimulation,
  onSetBasicResistance,
  onMoveServo,
  onPauseTrainer,
  onResumeTrainer,
  onRequestBleControl,
  gearConfig,
  gearEstimate = null,
  gearCanExportCsv = false,
  onExportGearCsv,
  onSwapGearRing,
  cloudStreaming = false,
  cloudAnalysis = null,
  recording = false,
  canRecord = false,
  autoRecordEnabled = false,
  onAutoRecordChange,
  onStartRecording,
  onStopRecording,
  onRecordMarker,
  savedRideMetadata,
  effectiveRideMetadata,
  onRideMetadataChange,
  ergDiagF6 = null,
  ergDiagF7 = null,
  standingSnapshot,
  recentStandingConfirmation = null,
  onRejectStanding,
  canStreamRaw = false,
  rawStreamConfig = { ticks: false, accel: false },
  onSetRawStream,
  autoStreamAccel = true,
  onAutoStreamAccelChange,
}: RideViewProps) {
  const [avgWindow, setAvgWindow] = useState<3 | 10 | 30>(3);
  const [showPower, setShowPower] = useState(true);
  const [showSpeed, setShowSpeed] = useState(true);
  const [showCadence, setShowCadence] = useState(true);
  const [showServo, setShowServo] = useState(true);
  const [showTarget, setShowTarget] = useState(true);
  const [showPmPower, setShowPmPower] = useState(true);
  const [noteInput, setNoteInput] = useState('');
  const [lastMarkerStatus, setLastMarkerStatus] = useState<string | null>(null);
  const [fsViewMode, setFsViewMode] = useState<FullscreenViewMode>(() =>
    loadFullscreenViewMode(),
  );
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const rideCardRef = useRef<HTMLElement | null>(null);
  const {
    isFullscreen,
    orientationLock,
    orientationLockAvailable,
    orientationNotice,
    toggleFullscreen: handleToggleFullscreen,
    cycleOrientationLock: handleCycleOrientationLock,
  } = useFullscreenOrientation(rideCardRef);

  const setAndPersistFsViewMode = useCallback((next: FullscreenViewMode) => {
    setFsViewMode(next);
    saveFullscreenViewMode(next);
  }, []);

  const handleCockpitTouchStart = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      if (!isFullscreen || e.touches.length !== 1) {
        swipeStartRef.current = null;
        return;
      }
      if (shouldIgnoreSwipeTarget(e.target)) {
        swipeStartRef.current = null;
        return;
      }
      const touch = e.touches[0];
      swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
    },
    [isFullscreen],
  );

  const handleCockpitTouchCancel = useCallback(() => {
    swipeStartRef.current = null;
  }, []);

  const handleCockpitTouchEnd = useCallback(
    (e: TouchEvent<HTMLDivElement>) => {
      const start = swipeStartRef.current;
      swipeStartRef.current = null;
      if (!isFullscreen || !start || e.changedTouches.length === 0) return;
      const touch = e.changedTouches[0];
      const dir = detectFullscreenSwipe({
        startX: start.x,
        startY: start.y,
        endX: touch.clientX,
        endY: touch.clientY,
      });
      if (!dir) return;
      setFsViewMode((prev) => {
        const next = stepFullscreenViewMode(prev, dir);
        if (next !== prev) {
          saveFullscreenViewMode(next);
        }
        return next;
      });
    },
    [isFullscreen],
  );

  const speedMph = telemetry.speedMps !== undefined ? telemetry.speedMps * MPS_TO_MPH : null;
  const speedKph = telemetry.speedMps !== undefined ? telemetry.speedMps * 3.6 : null;
  const distMiles = rideStats.distanceMeters * METERS_TO_MILES;
  const cadence = resolveRideCadence({
    telemetry,
    powerMeterTelemetry,
    powerMeterConnectionState,
  });
  const cadenceSub = !hasExtraInfo
    ? cadence.source === 'pm'
      ? 'BLE PM'
      : cadence.cadenceRpm !== null
        ? 'BLE FTMS'
        : 'No cadence sensor'
    : cadence.source === 'pm'
      ? extraInfo?.powerMeterConnected
        ? 'PM: Connected'
        : 'App PM · Roller PM: Off'
      : powerMeterConnectionState === 'connected' && !extraInfo?.powerMeterConnected
        ? 'Roller PM: Off'
        : `PM: ${extraInfo?.powerMeterConnected ? 'Connected' : 'Off'}`;
  const pmConnected =
    powerMeterConnectionState === 'connected' && Boolean(powerMeterDevice);
  const effectivePmPairedToRoller =
    pmPairedToRoller ?? resolvePmPairedToRoller({ extraInfo });
  const hasPmSamples = rideSamples.some(
    (s) => s.pmPowerW !== undefined && s.pmPowerW !== null,
  );
  const hasCadenceSamples = rideSamples.some((s) => s.cadenceRpm !== null);
  const showPmSeries = !effectivePmPairedToRoller && hasPmSamples;
  const resolvedAvgPower = resolveRideAvgPower({
    avgWindow,
    rideStats,
    pmConnected,
  });
  const usingPmPower = resolvedAvgPower.source === 'pm';
  const avgPower = resolvedAvgPower.avgPowerW;
  const resolvedErgTargetW = resolveErgTargetW(ergTargetW, extraInfo);
  const isErgMode = trainerMode === 'erg' && resolvedErgTargetW !== null;
  const hasErgSamples = rideSamples.some((s) => s.mode === 'erg' && s.target !== null);
  const ergOnTargetPct =
    rideStats.ergSamplesTotal > 0
      ? Math.round((rideStats.ergSamplesOnTarget / rideStats.ergSamplesTotal) * 100)
      : null;
  const hasActualPower = usingPmPower || telemetry.instantPowerW !== undefined;
  const ergTracking =
    isErgMode && resolvedErgTargetW !== null
      ? computeErgTracking({
          targetW: resolvedErgTargetW,
          actualW: hasActualPower ? avgPower : null,
          targetPowerLimit: telemetry.targetPowerLimit,
        })
      : null;
  const ergBadgeClass =
    ergTracking?.tone === 'success'
      ? 'ok'
      : ergTracking?.tone === 'warning'
        ? 'warn'
        : ergTracking?.tone === 'danger'
          ? 'danger'
          : '';

  const isBle = transportMode === 'ble';
  const effectiveDraftingSupported = draftingSupported ?? windSupported;
  const bleBannerState = getRideBleControlBannerState({
    isBle,
    hasActiveDevice: Boolean(activeDevice),
    connectionState,
    bleFtmsSupported,
    bleHasControl,
  });
  const bleCpsReadOnly = bleBannerState === 'cps_read_only';
  const bleNeedsControl = bleBannerState === 'needs_control';
  const controlsDisabled =
    !activeDevice || busy || calibrationActive || (isBle && (!bleFtmsSupported || !bleHasControl));
  const pauseLocked = supportsNativePause && trainerPaused;
  const resistanceControlsDisabled = controlsDisabled || pauseLocked;
  const crrErr = validateCrr(crrInput);
  const windCoeffErr = windSupported ? validateWindCoeff(windCoeffInput) : null;
  const windSpeedErr = windSupported ? validateWindSpeed(windSpeedInput, speedUnit) : null;
  const draftingErr = effectiveDraftingSupported ? validateDraftingFactor(draftingInput) : null;
  const simValid = !crrErr && !windCoeffErr && !windSpeedErr && !draftingErr;

  const parsedCrr = crrErr === null ? Number(crrInput) : 0.004;
  const handleApplySimulation = () => {
    const clampedGrade = clampRideGradePct(gradePct);
    if (clampedGrade !== gradePct) {
      onGradePctChange(clampedGrade);
    }
    if (!onSetSimulation) {
      void onSetTrackResistance(clampedGrade, parsedCrr).catch(() => {});
      return;
    }
    const windSpeedKmh = windSupported
      ? Math.round(displaySpeedToMps(Number(windSpeedInput), speedUnit) * KPH_PER_MPS)
      : undefined;
    void onSetSimulation({
      gradePct: clampedGrade,
      crr: parsedCrr,
      ...(windSupported
        ? {
            windCoeffKgPerM: Number(windCoeffInput),
            windSpeedKmh,
            ...(effectiveDraftingSupported ? { draftingFactor: Number(draftingInput) } : {}),
          }
        : {}),
    }).catch(() => {});
  };

  const bleModeLabel = trainerMode ? TRAINER_MODE_LABELS[trainerMode] : '—';
  const showQuickSim = trainerMode === 'simulation';
  const showQuickBasic = trainerMode === 'resistance';

  const handleQuickStepDown = () => {
    if (showQuickSim) {
      const next = clampRideGradePct(gradePct - 1);
      onGradePctChange(next);
      void onSetTrackResistance(next, parsedCrr).catch(() => {});
    } else if (showQuickBasic) {
      const next = clampRideBasicPct(basicPct - 5);
      onBasicPctChange(next);
      void onSetBasicResistance(next).catch(() => {});
    } else {
      const next = clampRideErgWatts(ergWatts - 10);
      onErgWattsChange(next);
      void onSetTargetPower(next).catch(() => {});
    }
  };

  const handleQuickStepUp = () => {
    if (showQuickSim) {
      const next = clampRideGradePct(gradePct + 1);
      onGradePctChange(next);
      void onSetTrackResistance(next, parsedCrr).catch(() => {});
    } else if (showQuickBasic) {
      const next = clampRideBasicPct(basicPct + 5);
      onBasicPctChange(next);
      void onSetBasicResistance(next).catch(() => {});
    } else {
      const next = clampRideErgWatts(ergWatts + 10);
      onErgWattsChange(next);
      void onSetTargetPower(next).catch(() => {});
    }
  };

  const quickControlDisabled =
    resistanceControlsDisabled ||
    (showQuickSim ? !canControlSim : showQuickBasic ? !canControlBasicResistance : !canControlErg);
  const quickModeLabel = showQuickSim ? 'SIM' : showQuickBasic ? 'RES' : 'ERG';
  const quickValueLabel = showQuickSim
    ? `${gradePct > 0 ? '+' : ''}${gradePct.toFixed(1)}%`
    : showQuickBasic
      ? `${Math.round(basicPct)}%`
      : `${ergWatts} W`;
  const quickDownLabel = showQuickSim ? '−1%' : showQuickBasic ? '−5%' : '−10W';
  const quickUpLabel = showQuickSim ? '+1%' : showQuickBasic ? '+5%' : '+10W';

  const handleEmitQuickMarker = (kind: QuickMarkerKind, customNote?: string) => {
    const payload = buildQuickMarkerPayload(kind, {
      noteText: customNote,
      context: {
        rollerPowerW: telemetry.instantPowerW ?? null,
        pmPowerW: powerMeterTelemetry?.instantPowerW ?? null,
        speedMps: telemetry.speedMps ?? null,
        cadenceRpm: cadence.cadenceRpm,
        servoPosition: extraInfo?.servoPosition ?? null,
        ergTargetW: resolvedErgTargetW,
      },
    });
    if (!payload) return;
    onRecordMarker?.(payload.label, payload.details);
    const stamp = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const displayLabel =
      kind === 'note'
        ? `Note: "${String(payload.details.text)}"`
        : QUICK_RIDE_MARKERS.find((m) => m.id === kind)?.label ?? payload.label;
    setLastMarkerStatus(`${displayLabel} · ${stamp}`);
    if (kind === 'note') {
      setNoteInput('');
    }
  };

  const fsPowerDisplay =
    usingPmPower && powerMeterTelemetry?.instantPowerW !== undefined
      ? powerMeterTelemetry.instantPowerW
      : telemetry.instantPowerW !== undefined
        ? telemetry.instantPowerW
        : null;
  const fsTargetDisplay = ergTracking ? ergTracking.targetW : null;

  return (
    <div className="md-stack">
      <div
        ref={rideCardRef as RefObject<HTMLDivElement>}
        className={`md-ride-cockpit${isFullscreen ? ' is-fullscreen' : ''}`}
        data-fs-view={fsViewMode}
        onTouchStart={handleCockpitTouchStart}
        onTouchEnd={handleCockpitTouchEnd}
        onTouchCancel={handleCockpitTouchCancel}
      >
      {headerBanner}
      {isFullscreen && (
        <header className="md-ride-fs-topbar" data-no-swipe="">
          <div className="md-ride-fs-topbar-left">
            {fsViewMode === 'chart' ? (
              <div className="md-ride-fs-hud" aria-label="Live telemetry summary">
                <span className="md-ride-fs-hud-item primary">
                  <span className="md-ride-fs-hud-val">
                    {fsPowerDisplay !== null ? `${fsPowerDisplay}` : '—'}
                  </span>
                  <span className="md-ride-fs-hud-unit">W</span>
                </span>
                {fsTargetDisplay !== null && (
                  <>
                    <span className="md-ride-fs-hud-sep" aria-hidden="true">·</span>
                    <span className="md-ride-fs-hud-item secondary">
                      <span className="md-ride-fs-hud-lbl">TGT</span>
                      <span className="md-ride-fs-hud-val">{fsTargetDisplay}</span>
                      <span className="md-ride-fs-hud-unit">W</span>
                    </span>
                  </>
                )}
                <span className="md-ride-fs-hud-sep" aria-hidden="true">·</span>
                <span className="md-ride-fs-hud-item">
                  <span className="md-ride-fs-hud-val">
                    {cadence.cadenceRpm !== null ? cadence.cadenceRpm : '—'}
                  </span>
                  <span className="md-ride-fs-hud-unit">rpm</span>
                </span>
                <span className="md-ride-fs-hud-sep" aria-hidden="true">·</span>
                <span className="md-ride-fs-hud-item success">
                  <span className="md-ride-fs-hud-val">
                    {speedMph !== null ? speedMph.toFixed(1) : '—'}
                  </span>
                  <span className="md-ride-fs-hud-unit">mph</span>
                </span>
              </div>
            ) : (
              <div className="md-ride-fs-title">
                <BikeIcon size={18} />
                <span>Live Ride</span>
                {connectionState === 'searching' && (
                  <span className="md-chip warn sm">Searching…</span>
                )}
                {connectionState === 'lost' && (
                  <span className="md-chip danger sm">No signal</span>
                )}
                {trainerPaused && <span className="md-chip warn sm">Paused</span>}
                {screenAwake && (
                  <span
                    className="md-wake-badge"
                    title="Screen awake"
                    aria-label="Screen awake"
                    role="img"
                  >
                    <SunIcon size={12} />
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="md-ride-fs-topbar-right">
            <div
              className="md-segmented md-ride-fs-switcher"
              role="group"
              aria-label="Fullscreen view mode"
              data-no-swipe=""
            >
              {FULLSCREEN_VIEW_MODES.map((mode) => {
                const selected = fsViewMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    className={`md-segmented-btn${selected ? ' selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() => setAndPersistFsViewMode(mode)}
                  >
                    {FULLSCREEN_VIEW_MODE_LABELS[mode]}
                  </button>
                );
              })}
            </div>

            {canControlPauseResume &&
              (trainerPaused ? (
                <button
                  type="button"
                  className="md-btn md-btn-filled sm md-ride-icon-btn"
                  disabled={controlsDisabled}
                  onClick={() => void Promise.resolve(onResumeTrainer?.()).catch(() => {})}
                  aria-label="Resume trainer"
                  title="Resume trainer"
                >
                  <PlayIcon size={15} />
                </button>
              ) : (
                <button
                  type="button"
                  className="md-btn md-btn-tonal sm md-ride-icon-btn"
                  disabled={controlsDisabled}
                  onClick={() => void Promise.resolve(onPauseTrainer?.()).catch(() => {})}
                  aria-label="Pause trainer"
                  title="Pause trainer"
                >
                  <PauseIcon size={15} />
                </button>
              ))}

            {orientationLockAvailable && (
              <button
                type="button"
                className={`md-btn ${orientationLock !== 'unlocked' ? 'md-btn-tonal' : 'md-btn-outlined'} sm md-ride-icon-btn`}
                onClick={() => void handleCycleOrientationLock()}
                aria-pressed={orientationLock !== 'unlocked'}
                aria-label={`Orientation lock: ${getOrientationLockLabel(orientationLock)}`}
                title={
                  orientationNotice ??
                  `Orientation: ${getOrientationLockLabel(orientationLock)}`
                }
              >
                {orientationLock === 'landscape' ? (
                  <ScreenLockLandscapeIcon size={15} />
                ) : orientationLock === 'portrait' ? (
                  <ScreenLockPortraitIcon size={15} />
                ) : (
                  <ScreenRotationIcon size={15} />
                )}
              </button>
            )}

            <button
              type="button"
              className="md-btn md-btn-tonal sm md-ride-icon-btn"
              onClick={() => void handleToggleFullscreen()}
              aria-pressed={true}
              aria-label="Exit Fullscreen"
              title="Exit fullscreen ride display (Esc)"
            >
              <FullscreenExitIcon size={16} />
            </button>
          </div>
        </header>
      )}
      {/* Ergonomic Live Standing Validation Pill & Accel Status Strip */}
      {standingSnapshot && onRejectStanding && (
        <StandingValidationPill
          snapshot={standingSnapshot}
          cadenceRpm={cadence.cadenceRpm}
          recentConfirmation={recentStandingConfirmation}
          onRejectNotStanding={onRejectStanding}
          canStreamRaw={canStreamRaw && Boolean(activeDevice)}
          rawStreamConfig={rawStreamConfig}
          rawStreamBusy={busy}
          onSetRawStream={onSetRawStream}
          autoStreamAccel={autoStreamAccel}
          onAutoStreamAccelChange={onAutoStreamAccelChange}
        />
      )}
      <div className="md-ride-fs-main">
      {/* Hero Ride Metrics */}
      <section className="md-card md-ride-hero-section">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <BikeIcon size={22} />
            </span>
            <h2>Live Ride Telemetry</h2>
            {connectionState === 'searching' && <span className="md-chip warn sm">Searching…</span>}
            {connectionState === 'lost' && <span className="md-chip danger sm">No signal</span>}
            {trainerPaused && <span className="md-chip warn sm">Paused</span>}
            {rollerPmUnpaired && (
              <span
                className="md-chip warn sm"
                title="Roller internal ANT+ PM pairing is disabled (0xFFFF); using model power"
              >
                PM unpaired (0xFFFF)
              </span>
            )}
            {screenAwake && (
              <span
                className="md-wake-badge"
                title="Screen awake"
                aria-label="Screen awake"
                role="img"
              >
                <SunIcon size={14} />
              </span>
            )}
          </div>

          <div className="md-ride-header-controls">
            <div className="md-segmented" role="group" aria-label="Power average window">
              {([3, 10, 30] as const).map((sec) => {
                const selected = avgWindow === sec;
                return (
                  <button
                    key={sec}
                    type="button"
                    className={`md-segmented-btn ${selected ? 'selected' : ''}`}
                    onClick={() => setAvgWindow(sec)}
                  >
                    {selected && <CheckIcon size={14} />}
                    {sec}s
                  </button>
                );
              })}
            </div>
            {canControlPauseResume &&
              (trainerPaused ? (
                <button
                  type="button"
                  className="md-btn md-btn-filled sm"
                  disabled={controlsDisabled}
                  onClick={() => void Promise.resolve(onResumeTrainer?.()).catch(() => {})}
                  aria-label="Resume trainer"
                  title="Resume trainer and restore previous resistance mode"
                >
                  <PlayIcon size={15} />
                  <span className="md-ride-btn-label">Resume</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="md-btn md-btn-tonal sm"
                  disabled={controlsDisabled}
                  onClick={() => void Promise.resolve(onPauseTrainer?.()).catch(() => {})}
                  aria-label="Pause trainer"
                  title="Pause trainer and drop resistance"
                >
                  <PauseIcon size={15} />
                  <span className="md-ride-btn-label">Pause</span>
                </button>
              ))}
            <button
              type="button"
              className="md-btn md-btn-outlined sm"
              onClick={onResetRide}
              aria-label="Reset ride"
              title="Reset ride stats and chart"
            >
              <ReplayIcon size={15} />
              <span className="md-ride-btn-label">Reset</span>
            </button>
            {orientationLockAvailable && (
              <button
                type="button"
                className={`md-btn ${orientationLock !== 'unlocked' ? 'md-btn-tonal' : 'md-btn-outlined'} sm md-ride-icon-btn`}
                onClick={() => void handleCycleOrientationLock()}
                aria-pressed={orientationLock !== 'unlocked'}
                aria-label={`Orientation lock: ${getOrientationLockLabel(orientationLock)}`}
                title={
                  orientationNotice ??
                  `Orientation: ${getOrientationLockLabel(orientationLock)} (tap to cycle Unlocked → Landscape → Portrait)`
                }
              >
                {orientationLock === 'landscape' ? (
                  <ScreenLockLandscapeIcon size={16} />
                ) : orientationLock === 'portrait' ? (
                  <ScreenLockPortraitIcon size={16} />
                ) : (
                  <ScreenRotationIcon size={16} />
                )}
              </button>
            )}
            <button
              type="button"
              className={`md-btn ${isFullscreen ? 'md-btn-tonal' : 'md-btn-outlined'} sm md-ride-icon-btn`}
              onClick={() => void handleToggleFullscreen()}
              aria-pressed={isFullscreen}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              title={
                isFullscreen
                  ? 'Exit fullscreen ride display (Esc)'
                  : 'Expand live ride metrics to fullscreen'
              }
            >
              {isFullscreen ? <FullscreenExitIcon size={16} /> : <FullscreenIcon size={16} />}
            </button>
          </div>
        </div>

        <div className="md-ride-metrics">
          <div className="md-metric hero-card">
            <div className="md-metric-label">{powerMeterDevice ? 'Roller Power' : 'Power'}</div>
            <div className="md-metric-value hero">
              {telemetry.instantPowerW !== undefined ? `${telemetry.instantPowerW}` : '—'}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">Max {rideStats.maxPowerW} W</div>
          </div>

          {powerMeterDevice && (
            <div className="md-metric pm-card">
              <div className="md-metric-label">
                {powerMeterLabel
                  ? `Power Meter (${powerMeterLabel})`
                  : `Power Meter (ID ${powerMeterDevice.deviceId || 'Any'})`}
              </div>
              <div className="md-metric-value hero">
                {powerMeterTelemetry?.instantPowerW !== undefined
                  ? `${powerMeterTelemetry.instantPowerW}`
                  : '—'}
                <span className="md-unit"> W</span>
              </div>
              <div className="md-metric-sub">
                {powerMeterConnectionState === 'connected' &&
                powerMeterTelemetry?.instantPowerW !== undefined &&
                telemetry.instantPowerW !== undefined
                  ? `Δ ${powerMeterTelemetry.instantPowerW - telemetry.instantPowerW >= 0 ? '+' : ''}${powerMeterTelemetry.instantPowerW - telemetry.instantPowerW} W vs Roller${
                      powerMeterTelemetry.pedalPowerPct !== undefined
                        ? ` · ${powerMeterTelemetry.pedalPowerRight === false ? 'L ' : ''}${Math.round(powerMeterTelemetry.pedalPowerPct)}%`
                        : ''
                    }`
                  : powerMeterConnectionState === 'searching'
                    ? 'Searching…'
                    : powerMeterConnectionState === 'lost'
                      ? 'No signal'
                      : 'Waiting for data'}
              </div>
            </div>
          )}

          {ergTracking && (
            <div className="md-metric erg-card">
              <div className="md-metric-header-row">
                <div className="md-metric-label">ERG Target</div>
                <span className={`md-chip sm ${ergBadgeClass}`}>{ergTracking.badgeLabel}</span>
              </div>
              <div className="md-metric-value hero">
                {ergTracking.targetW}
                <span className="md-unit"> W</span>
              </div>
              <div
                className="md-erg-track"
                role="meter"
                aria-label="ERG power tracking deviation"
                aria-valuemin={Math.max(0, ergTracking.targetW - ergTracking.halfSpanW)}
                aria-valuemax={ergTracking.targetW + ergTracking.halfSpanW}
                aria-valuenow={Math.max(
                  Math.max(0, ergTracking.targetW - ergTracking.halfSpanW),
                  Math.min(
                    ergTracking.targetW + ergTracking.halfSpanW,
                    ergTracking.actualW ?? ergTracking.targetW,
                  ),
                )}
              >
                <div
                  className="md-erg-track-zone"
                  style={{
                    left: `${50 - ergTracking.onTargetZoneFrac * 50}%`,
                    width: `${ergTracking.onTargetZoneFrac * 100}%`,
                  }}
                />
                <div className="md-erg-track-center" />
                {ergTracking.deltaW !== null && (
                  <>
                    <div
                      className={`md-erg-track-fill tone-${ergTracking.tone}`}
                      style={{
                        left: `${Math.min(50, 50 + ergTracking.meterNorm * 50)}%`,
                        width: `${Math.abs(ergTracking.meterNorm * 50)}%`,
                      }}
                    />
                    <div
                      className={`md-erg-track-marker tone-${ergTracking.tone}`}
                      style={{ left: `${50 + ergTracking.meterNorm * 50}%` }}
                    />
                  </>
                )}
              </div>
              <div className="md-metric-sub">
                {ergTracking.deltaW === null
                  ? 'Waiting for power'
                  : ergTracking.status === 'speed_too_low'
                    ? `Speed up · ${formatErgDelta(ergTracking.deltaW, ergTracking.deltaPct)}`
                    : ergTracking.status === 'speed_too_high'
                      ? `Slow down · ${formatErgDelta(ergTracking.deltaW, ergTracking.deltaPct)}`
                      : `${formatErgDelta(ergTracking.deltaW, ergTracking.deltaPct)} · ${usingPmPower ? 'PM ' : powerMeterDevice ? 'Roller ' : ''}${avgWindow}s avg`}
              </div>
              {ergOnTargetPct !== null && (
                <div
                  className="md-metric-sub"
                  title={`${rideStats.ergSamplesOnTarget} of ${rideStats.ergSamplesTotal} ERG seconds within ±max(5 W, 5%) (${usingPmPower ? 'PM 3s avg' : powerMeterDevice ? 'roller 3s avg' : '3s avg'})`}
                >
                  On target: {ergOnTargetPct}% ({rideStats.ergSamplesOnTarget}/
                  {rideStats.ergSamplesTotal}s)
                </div>
              )}
            </div>
          )}

          <div className="md-metric">
            <div className="md-metric-label">
              {avgWindow}s Avg Power{usingPmPower ? ' (PM)' : powerMeterDevice ? ' (Roller)' : ''}
            </div>
            <div className={`md-metric-value ${usingPmPower ? 'tone-tertiary' : 'tone-primary'}`}>
              {avgPower}
              <span className="md-unit"> W</span>
            </div>
            <div className="md-metric-sub">
              {ergTracking
                ? `Band: ${Math.max(0, ergTracking.targetW - ergTracking.onTargetTolW)}–${ergTracking.targetW + ergTracking.onTargetTolW} W`
                : trainerMode === 'standard' && extraInfo
                  ? `Level: ${extraInfo.target}`
                  : 'Target: —'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Speed</div>
            <div className="md-metric-value tone-success">
              {speedMph !== null ? speedMph.toFixed(1) : '—'}
              <span className="md-unit"> mph</span>
            </div>
            <div className="md-metric-sub">
              {speedKph !== null ? `${speedKph.toFixed(1)} km/h` : '—'}
            </div>
          </div>

          <div className="md-metric">
            <div className="md-metric-label">Cadence</div>
            <div className="md-metric-value">
              {cadence.cadenceRpm !== null ? cadence.cadenceRpm : '—'}
              <span className="md-unit"> rpm</span>
            </div>
            <div className="md-metric-sub">{cadenceSub}</div>
          </div>

          {(() => {
            const hasMultipleRings =
              new Set(gearConfig?.chainrings ?? []).size >= 2;
            const canSwapGearRing = Boolean(
              onSwapGearRing &&
                cadence.source !== null &&
                hasMultipleRings &&
                gearEstimate?.gearFront !== null &&
                gearEstimate?.gearFront !== undefined &&
                gearEstimate?.gearRear !== null &&
                gearEstimate?.gearRear !== undefined,
            );
            const gearContent = (
              <>
                <div className="md-metric-header-row">
                  <div className="md-metric-label">Gear</div>
                  {cadence.source !== null && gearEstimate?.crossChained ? (
                    <span
                      className="md-chip warn sm"
                      title="Cross-chained (big-big or small-small)"
                    >
                      <WarningIcon size={12} /> Cross
                    </span>
                  ) : (
                    canSwapGearRing && (
                      <span className="md-metric-tap-hint" aria-hidden="true">
                        ⇄ Ring
                      </span>
                    )
                  )}
                </div>
                <div
                  className={`md-metric-value ${cadence.source !== null && gearEstimate?.crossChained ? 'tone-warning' : ''}`}
                >
                  {cadence.source !== null && gearEstimate?.gearLabel
                    ? gearEstimate.gearLabel
                    : cadence.source !== null &&
                        gearEstimate?.gearRatio !== null &&
                        gearEstimate?.gearRatio !== undefined
                      ? gearEstimate.gearRatio.toFixed(2)
                      : '—'}
                </div>
                <div className="md-metric-sub">
                  {cadence.source === null
                    ? 'No cadence sensor'
                    : gearEstimate?.gearRatio !== null &&
                        gearEstimate?.gearRatio !== undefined &&
                        gearEstimate?.developmentM !== null &&
                        gearEstimate?.developmentM !== undefined
                      ? gearEstimate.gearLabel
                        ? `${gearEstimate.gearRatio.toFixed(2)} · ${gearEstimate.developmentM.toFixed(1)} m/rev`
                        : `${gearEstimate.developmentM.toFixed(1)} m/rev`
                      : formatGearGateHint(gearEstimate?.gateReason)}
                </div>
              </>
            );
            return canSwapGearRing ? (
              <button
                type="button"
                className="md-metric md-metric-btn"
                onClick={onSwapGearRing}
                aria-label={`Gear ${gearEstimate?.gearLabel ?? ''}. Tap to swap chainring to closest match on opposite ring.`}
                title="Tap to swap chainring (match closest gear on opposite ring)"
              >
                {gearContent}
              </button>
            ) : (
              <div className="md-metric">{gearContent}</div>
            );
          })()}

          <div className="md-metric">
            <div className="md-metric-label">Elapsed Time</div>
            <div className="md-metric-value">{formatElapsed(rideStats.elapsedSeconds)}</div>
            <div className="md-metric-sub">
              Dist: {distMiles.toFixed(2)} mi ({(rideStats.distanceMeters / 1000).toFixed(2)} km)
            </div>
          </div>

          {hasExtraInfo ? (
            <div className="md-metric">
              <div className="md-metric-label">Servo / Mode</div>
              <div className="md-metric-value tone-warning">
                {extraInfo ? extraInfo.servoPosition : '—'}
              </div>
              <div className="md-metric-sub">
                {extraInfo
                  ? `${RESISTANCE_MODE_LABELS[extraInfo.resistanceMode] ?? extraInfo.resistanceMode} · ${extraInfo.temperature}°C`
                  : '—'}
                {telemetry.resistancePct !== undefined
                  ? ` · ${Math.round(telemetry.resistancePct)}%`
                  : ''}
              </div>
            </div>
          ) : (
            <div className="md-metric">
              <div className="md-metric-label">Resistance / Mode</div>
              <div className="md-metric-value tone-warning">
                {telemetry.resistancePct !== undefined
                  ? `${Math.round(telemetry.resistancePct)}%`
                  : '—'}
              </div>
              <div className="md-metric-sub">
                {bleModeLabel}
                {trainerPaused ? ' (Paused)' : ''}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Live Chart */}
      <section className="md-card md-ride-chart-section">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <SpeedIcon size={22} />
            </span>
            <h2>Realtime Chart (5 min window)</h2>
          </div>

          <div className="md-row md-ride-chart-chips" data-no-swipe="">
            <button
              type="button"
              className={`md-filter-chip primary ${showPower ? 'selected' : ''}`}
              aria-pressed={showPower}
              onClick={() => setShowPower((prev) => !prev)}
            >
              {showPower && <CheckIcon size={16} />}
              <span className="md-legend-swatch" aria-hidden="true" />
              {showPmSeries ? 'Roller (W)' : 'Power (W)'}
            </button>
            {showPmSeries && (
              <button
                type="button"
                className={`md-filter-chip tertiary ${showPmPower ? 'selected' : ''}`}
                aria-pressed={showPmPower}
                onClick={() => setShowPmPower((prev) => !prev)}
              >
                {showPmPower && <CheckIcon size={16} />}
                <span className="md-legend-swatch" aria-hidden="true" />
                PM (W)
              </button>
            )}
            <button
              type="button"
              className={`md-filter-chip ok ${showSpeed ? 'selected' : ''}`}
              aria-pressed={showSpeed}
              onClick={() => setShowSpeed((prev) => !prev)}
            >
              {showSpeed && <CheckIcon size={16} />}
              <span className="md-legend-swatch" aria-hidden="true" />
              Speed (mph)
            </button>
            {hasCadenceSamples && (
              <button
                type="button"
                className={`md-filter-chip cadence ${showCadence ? 'selected' : ''}`}
                aria-pressed={showCadence}
                onClick={() => setShowCadence((prev) => !prev)}
              >
                {showCadence && <CheckIcon size={16} />}
                <span className="md-legend-swatch" aria-hidden="true" />
                Cadence (rpm)
              </button>
            )}
            {hasExtraInfo && (
              <button
                type="button"
                className={`md-filter-chip warn ${showServo ? 'selected' : ''}`}
                aria-pressed={showServo}
                onClick={() => setShowServo((prev) => !prev)}
              >
                {showServo && <CheckIcon size={16} />}
                <span className="md-legend-swatch dashed" aria-hidden="true" />
                Servo
              </button>
            )}
            {hasErgSamples && (
              <button
                type="button"
                className={`md-filter-chip secondary ${showTarget ? 'selected' : ''}`}
                aria-pressed={showTarget}
                onClick={() => setShowTarget((prev) => !prev)}
              >
                {showTarget && <CheckIcon size={16} />}
                <span className="md-legend-swatch dashed" aria-hidden="true" />
                ERG Target
              </button>
            )}
          </div>
        </div>

        <LiveRideChart
          samples={rideSamples}
          showPower={showPower}
          showSpeed={showSpeed}
          showCadence={hasCadenceSamples && showCadence}
          showServo={hasExtraInfo && showServo}
          showTarget={showTarget}
          showPmPower={showPmSeries && showPmPower}
          fillContainer={isFullscreen}
        />
      </section>

      {/* Compact Fullscreen Quick Resistance Bar (visible only in fullscreen) */}
      <div
        className="md-ride-fs-quickbar"
        aria-label="Fullscreen quick resistance controls"
        data-no-swipe=""
      >
        <div className="md-ride-fs-quick-group">
          <span className="md-chip sm primary">{quickModeLabel}</span>
          <button
            type="button"
            className="md-btn md-btn-tonal sm"
            disabled={quickControlDisabled}
            onClick={handleQuickStepDown}
            aria-label={`Decrease ${quickModeLabel} target`}
          >
            {quickDownLabel}
          </button>
          <span className="md-ride-fs-quick-value">{quickValueLabel}</span>
          <button
            type="button"
            className="md-btn md-btn-tonal sm"
            disabled={quickControlDisabled}
            onClick={handleQuickStepUp}
            aria-label={`Increase ${quickModeLabel} target`}
          >
            {quickUpLabel}
          </button>
        </div>

        <div className="md-ride-fs-quick-group md-ride-fs-quick-actions">
          <div className="md-segmented md-ride-fs-avg" role="group" aria-label="Power average window">
            {([3, 10, 30] as const).map((sec) => {
              const selected = avgWindow === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  className={`md-segmented-btn${selected ? ' selected' : ''}`}
                  aria-pressed={selected}
                  onClick={() => setAvgWindow(sec)}
                >
                  {sec}s
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="md-btn md-btn-outlined sm md-ride-icon-btn"
            onClick={onResetRide}
            aria-label="Reset ride"
            title="Reset ride stats and chart"
          >
            <ReplayIcon size={15} />
          </button>
          {canControlPauseResume &&
            (trainerPaused ? (
              <button
                type="button"
                className="md-btn md-btn-filled sm"
                disabled={controlsDisabled}
                onClick={() => void Promise.resolve(onResumeTrainer?.()).catch(() => {})}
              >
                <PlayIcon size={15} />
                <span className="md-ride-fs-btn-text">Resume</span>
              </button>
            ) : (
              <button
                type="button"
                className="md-btn md-btn-outlined sm"
                disabled={controlsDisabled}
                onClick={() => void Promise.resolve(onPauseTrainer?.()).catch(() => {})}
              >
                <PauseIcon size={15} />
                <span className="md-ride-fs-btn-text">Pause</span>
              </button>
            ))}
        </div>
      </div>
      </div>

      {isFullscreen && (
        <div
          className="md-ride-fs-dots"
          aria-label="Fullscreen view swipe indicator"
          data-no-swipe=""
        >
          {FULLSCREEN_VIEW_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className={`md-ride-fs-dot${fsViewMode === mode ? ' active' : ''}`}
              aria-label={`Switch to ${FULLSCREEN_VIEW_MODE_LABELS[mode]} view`}
              aria-pressed={fsViewMode === mode}
              onClick={() => setAndPersistFsViewMode(mode)}
            />
          ))}
        </div>
      )}
      </div>

      {/* Quick In-Ride Resistance Controls */}
      <section className="md-card">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <TuneIcon size={22} />
            </span>
            <h2>Quick Resistance Controls</h2>
          </div>
          <div className="md-row">
            {canControlPauseResume && (
              <>
                {trainerPaused && <span className="md-chip warn sm">Paused</span>}
                {trainerPaused ? (
                  <button
                    type="button"
                    className="md-btn md-btn-filled sm"
                    disabled={controlsDisabled}
                    onClick={() => void Promise.resolve(onResumeTrainer?.()).catch(() => {})}
                  >
                    <PlayIcon size={15} />
                    Resume
                  </button>
                ) : (
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={controlsDisabled}
                    onClick={() => void Promise.resolve(onPauseTrainer?.()).catch(() => {})}
                  >
                    <PauseIcon size={15} />
                    Pause
                  </button>
                )}
              </>
            )}
            <span className="md-muted">
              {calibrationActive
                ? 'Disabled during active spin-down calibration'
                : pauseLocked
                  ? 'Paused — click Resume to adjust resistance'
                  : isBle
                    ? bleCpsReadOnly
                      ? 'CPS read-only (FW < v2.2.0)'
                      : 'BLE FTMS active (ERG / Simulation / Basic)'
                    : 'FE-C active (ERG / Simulation / Basic / Servo)'}
            </span>
          </div>
        </div>

        {pauseLocked && (
          <div className="md-banner warn" role="status">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              Trainer is paused (magnet parked at 2000). Resistance commands are locked out until
              resumed.
            </span>
            {canControlPauseResume && onResumeTrainer && (
              <div className="md-banner-actions">
                <button
                  type="button"
                  className="md-btn md-btn-filled sm"
                  disabled={controlsDisabled}
                  onClick={() => void Promise.resolve(onResumeTrainer()).catch(() => {})}
                >
                  <PlayIcon size={15} />
                  Resume
                </button>
              </div>
            )}
          </div>
        )}

        {bleCpsReadOnly && (
          <div className="md-banner info" role="status">
            <span className="md-banner-icon">
              <InfoIcon size={18} />
            </span>
            <span>
              Connected to pre-v2.2.0 E-Motion (CPS read-only). Update firmware to v2.2.0+ for BLE
              FTMS resistance control.
            </span>
          </div>
        )}

        {bleNeedsControl && (
          <div className="md-banner warn" role="status">
            <span className="md-banner-icon">
              <WarningIcon size={18} />
            </span>
            <span>
              BLE FTMS control is not granted. Request control to send resistance commands.
            </span>
            {onRequestBleControl && (
              <div className="md-banner-actions">
                <button
                  type="button"
                  className="md-btn md-btn-filled sm"
                  disabled={busy}
                  onClick={() => void Promise.resolve(onRequestBleControl()).catch(() => {})}
                >
                  Request Control
                </button>
              </div>
            )}
          </div>
        )}

        <div className="md-form-grid">
          <div className="md-field-group">
                <label className="md-field-label">
                  ERG Target Power (Watts){trainerMode === 'erg' ? ' · Active' : ''}
                </label>
                <div className="md-row">
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={resistanceControlsDisabled || !canControlErg}
                    onClick={() => {
                      const next = clampRideErgWatts(ergWatts - 10);
                      onErgWattsChange(next);
                      void onSetTargetPower(next).catch(() => {});
                    }}
                  >
                    −10W
                  </button>
                  <input
                    type="number"
                    className="md-input"
                    min={0}
                    max={2000}
                    step={5}
                    value={ergWatts}
                    onChange={(e) => onErgWattsChange(Number(e.target.value))}
                    style={{ width: 96 }}
                  />
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={resistanceControlsDisabled || !canControlErg}
                    onClick={() => {
                      const next = clampRideErgWatts(ergWatts + 10);
                      onErgWattsChange(next);
                      void onSetTargetPower(next).catch(() => {});
                    }}
                  >
                    +10W
                  </button>
                  <button
                    type="button"
                    className={`md-btn sm ${
                      trainerMode === 'erg' ? 'md-btn-filled' : 'md-btn-outlined'
                    }`}
                    disabled={resistanceControlsDisabled || !canControlErg}
                    onClick={() => {
                      const clamped = clampRideErgWatts(ergWatts);
                      if (clamped !== ergWatts) onErgWattsChange(clamped);
                      void onSetTargetPower(clamped).catch(() => {});
                    }}
                  >
                    Set ERG
                  </button>
                </div>
              </div>

              <div className="md-field-group">
                <label className="md-field-label">
                  Simulation{trainerMode === 'simulation' ? ' · Active' : ''}
                </label>
                <div className="md-row">
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={resistanceControlsDisabled || !canControlSim}
                    onClick={() => {
                      const next = clampRideGradePct(gradePct - 1);
                      onGradePctChange(next);
                      void onSetTrackResistance(next, parsedCrr).catch(() => {});
                    }}
                  >
                    −1%
                  </button>
                  <input
                    type="number"
                    className="md-input"
                    min={-20}
                    max={25}
                    step={0.5}
                    value={gradePct}
                    onChange={(e) => onGradePctChange(Number(e.target.value))}
                    style={{ width: 92 }}
                  />
                  <button
                    type="button"
                    className="md-btn md-btn-tonal sm"
                    disabled={resistanceControlsDisabled || !canControlSim}
                    onClick={() => {
                      const next = clampRideGradePct(gradePct + 1);
                      onGradePctChange(next);
                      void onSetTrackResistance(next, parsedCrr).catch(() => {});
                    }}
                  >
                    +1%
                  </button>
                  <button
                    type="button"
                    className={`md-btn sm ${
                      trainerMode === 'simulation' ? 'md-btn-filled' : 'md-btn-outlined'
                    }`}
                    disabled={resistanceControlsDisabled || !canControlSim || crrErr !== null}
                    onClick={() => {
                      const clamped = clampRideGradePct(gradePct);
                      if (clamped !== gradePct) onGradePctChange(clamped);
                      void onSetTrackResistance(clamped, parsedCrr).catch(() => {});
                    }}
                  >
                    Set
                  </button>
                </div>

                <details style={{ marginTop: 8 }}>
                  <summary
                    className="md-muted"
                    style={{ cursor: 'pointer', fontSize: '0.82rem', fontWeight: 600 }}
                  >
                    Road &amp; Wind
                  </summary>
                  <div className="md-stack" style={{ gap: 8, marginTop: 8 }}>
                    <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                        <span className="md-muted">Crr</span>
                        <input
                          type="number"
                          className={`md-input ${crrErr ? 'invalid' : ''}`}
                          min={0}
                          max={0.0127}
                          step={0.0005}
                          value={crrInput}
                          onChange={(e) => onCrrInputChange?.(e.target.value)}
                          style={{ width: 92 }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                        <span className="md-muted">Wind ({speedUnit})</span>
                        <input
                          type="number"
                          className={`md-input ${windSpeedErr ? 'invalid' : ''}`}
                          step={1}
                          disabled={!windSupported}
                          value={windSpeedInput}
                          onChange={(e) => onWindSpeedInputChange?.(e.target.value)}
                          style={{ width: 84 }}
                        />
                      </label>
                      <label style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}>
                        <span className="md-muted">Wind Coeff</span>
                        <input
                          type="number"
                          className={`md-input ${windCoeffErr ? 'invalid' : ''}`}
                          min={0}
                          max={1.86}
                          step={0.01}
                          disabled={!windSupported}
                          value={windCoeffInput}
                          onChange={(e) => onWindCoeffInputChange?.(e.target.value)}
                          style={{ width: 84 }}
                        />
                      </label>
                      <label
                        style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: '0.75rem' }}
                        title={
                          !effectiveDraftingSupported && isBle
                            ? 'Fixed at 1.00 on BLE FTMS'
                            : isBle
                              ? 'Simulated on BLE FTMS by scaling Cw'
                              : undefined
                        }
                      >
                        <span className="md-muted">Drafting</span>
                        <input
                          type="number"
                          className={`md-input ${draftingErr ? 'invalid' : ''}`}
                          min={0}
                          max={1}
                          step={0.05}
                          disabled={!effectiveDraftingSupported}
                          title={
                            !effectiveDraftingSupported && isBle
                              ? 'Fixed at 1.00 on BLE FTMS'
                              : isBle
                                ? 'Simulated on BLE FTMS by scaling Cw'
                                : undefined
                          }
                          value={isBle && !effectiveDraftingSupported ? '1.00' : draftingInput}
                          onChange={(e) => onDraftingInputChange?.(e.target.value)}
                          style={{ width: 80 }}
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
                          onClick={() => onCrrInputChange?.(preset.crr)}
                        >
                          {preset.label}
                        </button>
                      ))}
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
                              onClick={() => onWindCoeffInputChange?.(targetVal)}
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
                            onAeroBikeChange?.(next);
                            onWindCoeffInputChange?.(toggleAeroBikeWindCoeff(windCoeffInput, next));
                          }}
                        />
                        <span className="md-muted">Aero bike (−10%)</span>
                      </label>
                    </div>
                    {isBle && effectiveDraftingSupported && !windCoeffErr && !draftingErr && (
                      <span className="md-muted" style={{ fontSize: '0.75rem' }}>
                        BLE FTMS folds drafting into Cw:{' '}
                        {(Number(windCoeffInput) * Number(draftingInput)).toFixed(2)} kg/m
                      </span>
                    )}
                    {!isBle && !windSupported && (
                      <span className="md-muted" style={{ fontSize: '0.75rem' }}>
                        Wind Resistance (0x32) requires FW &gt;= 2.1.5
                      </span>
                    )}
                    {(crrErr || windCoeffErr || windSpeedErr || draftingErr) && (
                      <span className="md-field-error">
                        {crrErr || windCoeffErr || windSpeedErr || draftingErr}
                      </span>
                    )}
                    <div className="md-row">
                      <button
                        type="button"
                        className="md-btn md-btn-tonal sm"
                        disabled={resistanceControlsDisabled || !canControlSim || !simValid}
                        onClick={handleApplySimulation}
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                </details>
              </div>

              <div className="md-field-group">
                <label className="md-field-label">
                  Basic Resistance (%){trainerMode === 'resistance' ? ' · Active' : ''}
                </label>
                <div className="md-row">
                  <input
                    type="number"
                    className="md-input"
                    min={0}
                    max={100}
                    step={isBle ? 1 : 0.5}
                    value={basicPct}
                    onChange={(e) => onBasicPctChange(Number(e.target.value))}
                    style={{ width: 96 }}
                  />
                  <button
                    type="button"
                    className={`md-btn sm ${
                      trainerMode === 'resistance' ? 'md-btn-filled' : 'md-btn-outlined'
                    }`}
                    disabled={resistanceControlsDisabled || !canControlBasicResistance}
                    onClick={() => {
                      const clamped = clampRideBasicPct(basicPct);
                      if (clamped !== basicPct) onBasicPctChange(clamped);
                      void onSetBasicResistance(clamped).catch(() => {});
                    }}
                  >
                    Set %
                  </button>
                </div>
              </div>

          {canMoveServo && (
            <div className="md-field-group">
              <label className="md-field-label">
                Quick Servo Stops{trainerMode === 'standard' ? ' · Standard Active' : ''}
              </label>
              <div className="md-row" aria-label="Calibration servo presets">
                {SERVO_CALIBRATION_PRESETS.map((preset) => (
                  <button
                    key={preset.position}
                    type="button"
                    className={`md-btn md-btn-${preset.variant} sm`}
                    disabled={resistanceControlsDisabled}
                    onClick={() => void onMoveServo(preset.position).catch(() => {})}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {cadence.source !== null && gearConfig && gearEstimate && (
        <GearInsightsCard
          config={gearConfig}
          stats={gearEstimate.stats}
          onExportCsv={onExportGearCsv}
          canExportCsv={gearCanExportCsv}
        />
      )}

      {/* Unified Quick Markers & Auto-Record (Phase 20.1 + Phase 19 §4) */}
      <section className="md-card" aria-label="Quick Markers and Ride Logging">
        <div className="md-card-header">
          <div className="md-card-title-group">
            <span className="md-card-icon">
              <RecordDotIcon size={18} />
            </span>
            <div>
              <h2>Quick Markers &amp; Ride Log</h2>
              <p className="md-muted" style={{ margin: 0, fontSize: '0.78rem' }}>
                Stamp posture &amp; event markers into the active {isBle ? 'BLE' : 'ANT+'} .jsonl
                log or Cloud stream (automatic shift markers remain active)
              </p>
            </div>
          </div>
          <div className="md-row" style={{ flexWrap: 'wrap', gap: 10 }}>
            {cloudStreaming && <span className="md-chip ok sm">Cloud Live</span>}
            {onAutoRecordChange && (
              <MdSwitch
                checked={autoRecordEnabled}
                label="Always record rides"
                onChange={onAutoRecordChange}
              />
            )}
            {recording ? (
              <button
                type="button"
                className="md-btn md-btn-tonal sm"
                onClick={onStopRecording}
              >
                <StopIcon size={14} />
                Stop Log
              </button>
            ) : (
              canRecord &&
              onStartRecording && (
                <button
                  type="button"
                  className="md-btn md-btn-outlined sm"
                  onClick={onStartRecording}
                >
                  <RecordDotIcon size={12} />
                  Start Log
                </button>
              )
            )}
          </div>
        </div>

        <div className="md-stack" style={{ gap: 10 }}>
          {!recording && !cloudStreaming && (
            <span className="md-muted" style={{ fontSize: '0.78rem' }}>
              Start recording, enable <strong>Always record rides</strong>, or stream to Cloud to
              capture quick markers.
            </span>
          )}

          <div className="md-row" style={{ flexWrap: 'wrap', gap: 8 }} role="group" aria-label="Quick marker buttons">
            {QUICK_RIDE_MARKERS.map((marker) => (
              <button
                key={marker.id}
                type="button"
                className={`md-btn sm ${
                  marker.category === 'posture' ? 'md-btn-tonal' : 'md-btn-outlined'
                }`}
                disabled={!(recording || cloudStreaming) || !onRecordMarker}
                onClick={() => handleEmitQuickMarker(marker.id)}
              >
                {marker.label}
              </button>
            ))}
          </div>

          <form
            className="md-row"
            style={{ flexWrap: 'wrap', gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!(recording || cloudStreaming) || !onRecordMarker) return;
              handleEmitQuickMarker('note', noteInput);
            }}
          >
            <input
              type="text"
              className="md-input"
              aria-label="Ride marker note"
              placeholder="Note (e.g. felt slip, stood for 30s, tire check)…"
              disabled={!(recording || cloudStreaming) || !onRecordMarker}
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              style={{ flex: '1 1 220px', minWidth: 180 }}
            />
            <button
              type="submit"
              className="md-btn md-btn-filled sm"
              disabled={!(recording || cloudStreaming) || !onRecordMarker || !noteInput.trim()}
            >
              Note
            </button>
            {lastMarkerStatus && (
              <span className="md-chip ok sm" role="status" aria-live="polite">
                Logged: {lastMarkerStatus}
              </span>
            )}
          </form>
        </div>
      </section>

      {(cloudStreaming || cloudAnalysis) && (
        <LiveErgAnalysisCard snapshot={cloudAnalysis} streaming={cloudStreaming} />
      )}

      {/* Collapsible Ride Metadata Card (Phase 20.1) */}
      {savedRideMetadata && effectiveRideMetadata && onRideMetadataChange && (
        <RideMetadataCard
          savedMetadata={savedRideMetadata}
          effectiveMetadata={effectiveRideMetadata}
          onChange={onRideMetadataChange}
        />
      )}

      {/* Live ERG Diagnostics Panel (Phase 20.2: Pages 0xF6 & 0xF7) */}
      <ErgDiagnosticsCard
        ergDiagF6={ergDiagF6}
        ergDiagF7={ergDiagF7}
        speedUnit={speedUnit}
      />
    </div>
  );
}
