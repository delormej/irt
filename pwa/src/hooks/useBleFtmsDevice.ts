import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AntSessionRecorder,
  DeviceRef,
  RecordingMode,
  SessionMarkerRecord,
  SessionMetadata,
  buildBleEventRecord,
  buildRawStreamRecord,
  buildSessionMetaRecord,
  buildSessionStartRecord,
  isFileSystemSaveSupported,
  triggerJsonlDownload,
} from '../ant/antRecorder';
import {
  AntChannelConfig,
  AntPage,
  BatteryStatus,
  BootDiagnostics,
  DeviceType,
  ErgDiagContext,
  ErgDiagState,
  FecCalibrationProgress,
  FecCalibrationResponse,
  FecIrtSettings,
  FecMagCal,
  FecPowerAdjustSettings,
  FecUserConfig,
  IrtCalibrationMode,
  IrtExtraInfo,
  ManufacturerInfo,
  ProductInfo,
  RawStreamConfig,
  SpinDownUiStage,
  TrainerMode,
  TrainerTelemetry,
  decodeBatteryStatus,
  decodeBootDiagnostics,
  decodeErgDiagF6,
  decodeErgDiagF7,
  decodeFecCalibrationProgress,
  decodeFecCalibrationResponse,
  decodeFecIrtSettings,
  decodeFecMagCal,
  decodeFecPowerAdjust,
  decodeFecUserConfig,
  decodeIrtExtraInfo,
  deriveSpinDownUiStage,
  detectMidSessionReboot,
  encodeAntErgDiagWrite,
  encodeBlinkLed,
  encodeDeviceSleep,
  encodeFecWriteAntChannels,
  encodeFecWriteBleCps,
  encodeFecWriteGapOffset,
  encodeFecWriteIrtSettings,
  encodeFecWriteMagnetType,
  encodeFecWritePowerAdjust,
  encodeFecWriteUserConfig,
  encodeIrtCalibrationCommand,
  encodeRawStreamCmd,
  encodeSetDfuMode,
  encodeToggleBgScan,
  encodeToggleCharger,
  resistanceModeToTrainerMode,
  supportsGlobalPause,
} from '../ant/irtProtocol';
import {
  CyclingPowerMeasurement,
  DisInfo,
  FtmsFeatures,
  FtmsPowerRange,
  FtmsResistanceRange,
  FtmsSimulationParams,
  FtmsStatusEvent,
  IndoorBikeData,
  formatHexBytes,
} from '../ble/bleFtmsProtocol';
import {
  BleFtmsConnectionSnapshot,
  BleGattLogEntry,
  RawAdminStreamPacket,
  WebBluetoothFtmsClient,
  isWebBluetoothFtmsSupported,
} from '../ble/webBluetoothFtms';
import { IRT_ADMIN_STATUS, IrtAdminEvent } from '../ble/bleIrtAdminProtocol';
import { IrtSettingsBackup } from '../ant/settingsBackup';
import { RideMetadata } from '../ant/rideMetadata';
import { MagnetType } from '../model/magnetServoModel';
import {
  EMPTY_RIDE_STATS,
  RideSample,
  RideStats,
  RideStatsAccumulator,
} from './rideStats';
import {
  DeviceConnectionState,
  SpinDownMode,
  WarmupTrackerState,
  advanceWarmupTracker,
  assertCanWriteAntChannels,
  assertCanWriteBleCps,
  assertCanWriteServoOffset,
  buildMagOffSpinDownPayload,
  buildMoveServoPayloads,
  createInitialWarmupTrackerState,
  formatBackupRestoreStatus,
  getPostSpinDownRefreshPage,
  inferSpinDownModeFromProgress,
  isExpectedSleepDisconnectError,
  planSettingsBackupRestore,
} from './useAntDevice';

export async function executeBleWriteAntChannels(opts: {
  config: AntChannelConfig;
  swRevision?: string;
  sendAdminPage: (payload: Uint8Array) => Promise<unknown>;
  requestAdminPage: (pageId: number) => Promise<unknown>;
}): Promise<void> {
  assertCanWriteAntChannels(opts.swRevision);
  const payload = encodeFecWriteAntChannels(opts.config);
  await opts.sendAdminPage(payload);
  await opts.requestAdminPage(AntPage.IRT_SETTINGS).catch(() => {});
}

export async function executeBleWriteBleCps(opts: {
  enabled: boolean;
  swRevision?: string;
  sendAdminPage: (payload: Uint8Array) => Promise<unknown>;
  requestAdminPage: (pageId: number) => Promise<unknown>;
}): Promise<void> {
  assertCanWriteBleCps(opts.swRevision);
  const payload = encodeFecWriteBleCps(opts.enabled);
  await opts.sendAdminPage(payload);
  await opts.requestAdminPage(AntPage.IRT_SETTINGS).catch(() => {});
}

export async function executeBleWriteAntErgDiag(opts: {
  enabled: boolean;
  sendAdminPage: (payload: Uint8Array) => Promise<unknown>;
  requestAdminPage: (pageId: number) => Promise<unknown>;
}): Promise<void> {
  const payload = encodeAntErgDiagWrite(opts.enabled);
  await opts.sendAdminPage(payload);
  await opts.requestAdminPage(AntPage.IRT_SETTINGS).catch(() => {});
}

export async function executeBleSetRawStream(opts: {
  config: RawStreamConfig;
  sendAdminPage: (payload: Uint8Array) => Promise<unknown>;
}): Promise<void> {
  const payload = encodeRawStreamCmd(opts.config);
  await opts.sendAdminPage(payload);
}

export function formatRawStreamLabel(config: RawStreamConfig): string {
  if (!config.ticks && !config.accel) return 'Off';
  return [config.accel ? 'Accel 0xF9' : null, config.ticks ? 'Ticks 0xF8' : null]
    .filter(Boolean)
    .join(' + ');
}

export interface SetRawStreamOptions {
  silent?: boolean;
  onUnsupported?: () => void;
}

export function isUnsupportedAdminError(err: unknown): boolean {
  if (
    err &&
    typeof err === 'object' &&
    'adminStatus' in err &&
    (err as { adminStatus: unknown }).adminStatus === IRT_ADMIN_STATUS.ERR_UNSUPPORTED
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\(0x02\)/i.test(msg) || /unsupported command or page/i.test(msg);
}

/**
 * Pure helper for BLE Admin raw stream updates (`0xF0:0x67:0x25`).
 * When `silent: true` (used for connect-time `autoStreamAccel` probe), errors such as
 * `ERR_UNSUPPORTED` on pre-19B firmware fail quietly without invoking `onError` or throwing.
 */
export async function runBleSetRawStream(opts: {
  config: RawStreamConfig;
  silent?: boolean;
  sendAdminPage: (payload: Uint8Array) => Promise<unknown>;
  onSuccess: (config: RawStreamConfig, label: string) => void;
  onError: (message: string) => void;
  onUnsupported?: () => void;
}): Promise<boolean> {
  const label = formatRawStreamLabel(opts.config);
  try {
    await executeBleSetRawStream({
      config: opts.config,
      sendAdminPage: opts.sendAdminPage,
    });
    opts.onSuccess({ ticks: opts.config.ticks, accel: opts.config.accel }, label);
    return true;
  } catch (err) {
    if (isUnsupportedAdminError(err)) {
      opts.onUnsupported?.();
    }
    if (opts.silent) {
      return false;
    }
    const msg = err instanceof Error ? err.message : String(err);
    opts.onError(`Set Raw Stream (${label}) failed: ${msg}`);
    throw err;
  }
}

/**
 * Firmware auto-stops `0xF8`/`0xF9` streams when spin-down calibration starts;
 * reset UI stream flags to keep toggles synchronized with device state.
 */
export function resolveRawStreamConfigOnCalibration(
  current: RawStreamConfig,
  calibrationActive: boolean,
): RawStreamConfig {
  if (!calibrationActive) return current;
  if (!current.ticks && !current.accel) return current;
  return { ticks: false, accel: false };
}

const MAX_GATT_LOG_ENTRIES = 200;

export const DEFAULT_BLE_SIM_PARAMS: FtmsSimulationParams = {
  windSpeedMps: 0,
  gradePct: 0,
  crr: 0.004,
  cw: 0.51,
};

export interface BleSimulationCommandOpts {
  gradePct: number;
  crr?: number;
  windCoeffKgPerM?: number;
  windSpeedKmh?: number;
  draftingFactor?: number;
}

export function mapDisToProductInfo(dis: DisInfo | null): ProductInfo | null {
  if (!dis) return null;
  if (dis.fwRevision === undefined && dis.serialNumber === undefined) return null;
  return {
    swRevision: dis.fwRevision ?? '',
    serialNumber: dis.serialNumber ?? 0,
  };
}

export function mapDisToManufacturerInfo(dis: DisInfo | null): ManufacturerInfo | null {
  if (!dis) return null;
  if (dis.hwRevision === undefined && dis.modelNumber === undefined) return null;
  return {
    hwRevision: dis.hwRevision ?? 0,
    manufacturerId: 0,
    modelNumber: dis.modelNumber ?? 0,
  };
}

/**
 * Merge a grade/Crr update into the previous BLE simulation parameters without
 * clobbering wind speed or aerodynamic drag (Cw).
 */
export function mergeTrackIntoSimParams(
  prev: FtmsSimulationParams,
  gradePct: number,
  crr = 0.004,
): FtmsSimulationParams {
  return {
    windSpeedMps: prev.windSpeedMps,
    gradePct,
    crr,
    cw: prev.cw,
  };
}

/**
 * Build FTMS Op 0x11 simulation parameters from high-level simulation options,
 * converting km/h to m/s and applying standard defaults.
 *
 * BLE FTMS has no dedicated drafting factor byte, so draftingFactor is folded
 * directly into cw (effective Cw = base Cw × draftingFactor).
 */
export function buildBleSimulationParams(opts: BleSimulationCommandOpts): FtmsSimulationParams {
  const baseCw = opts.windCoeffKgPerM ?? 0.51;
  const drafting = opts.draftingFactor ?? 1.0;
  return {
    windSpeedMps: opts.windSpeedKmh !== undefined ? opts.windSpeedKmh / 3.6 : 0,
    gradePct: opts.gradePct,
    crr: opts.crr ?? 0.004,
    cw: Math.round(baseCw * drafting * 100) / 100,
  };
}

export interface BleControlStateSnapshot {
  trainerMode: TrainerMode | null;
  ergTargetW: number | null;
  trainerPaused: boolean;
  lastSimParams: FtmsSimulationParams;
  wheelCircumferenceMm: number | null;
  hasControl: boolean;
}

export interface BleStatusTransition extends BleControlStateSnapshot {
  statusMessage: string | null;
}

/**
 * Pure state reducer for FTMS Fitness Machine Status (0x2ADA) notifications.
 * Keeps PWA UI synchronized with trainer state changes, including external
 * ANT+ remote button presses while BLE is connected.
 */
export function applyFtmsStatusEvent(
  current: BleControlStateSnapshot,
  event: FtmsStatusEvent,
): BleStatusTransition {
  switch (event.kind) {
    case 'reset':
      return {
        ...current,
        trainerMode: 'standard',
        ergTargetW: null,
        trainerPaused: false,
        hasControl: false,
        statusMessage: 'Trainer reset (BLE FTMS).',
      };

    case 'stopped_or_paused':
      if (event.action === 'stop') {
        return {
          ...current,
          trainerMode: 'standard',
          ergTargetW: null,
          trainerPaused: false,
          statusMessage: 'Trainer stopped.',
        };
      }
      return {
        ...current,
        trainerPaused: true,
        statusMessage: 'Trainer paused.',
      };

    case 'started_or_resumed':
      return {
        ...current,
        trainerPaused: false,
        statusMessage: 'Trainer started / resumed.',
      };

    case 'target_resistance_changed':
      return {
        ...current,
        trainerMode: 'resistance',
        ergTargetW: null,
        trainerPaused: false,
        statusMessage: `Target resistance changed to ${event.resistanceLevel}%.`,
      };

    case 'target_power_changed':
      if (event.targetPowerW === 0) {
        return {
          ...current,
          trainerMode: 'standard',
          ergTargetW: null,
          trainerPaused: false,
          statusMessage: 'Target power set to 0 W (magnet parked).',
        };
      }
      return {
        ...current,
        trainerMode: 'erg',
        ergTargetW: event.targetPowerW,
        trainerPaused: false,
        statusMessage: `ERG target changed to ${event.targetPowerW} W.`,
      };

    case 'simulation_changed':
      return {
        ...current,
        trainerMode: 'simulation',
        ergTargetW: null,
        trainerPaused: false,
        lastSimParams: event.params,
        statusMessage: `Simulation updated (${event.params.gradePct.toFixed(1)}% grade).`,
      };

    case 'wheel_circumference_changed':
      return {
        ...current,
        wheelCircumferenceMm: event.wheelCircumferenceMm,
        statusMessage: `Wheel circumference updated to ${event.wheelCircumferenceMm.toFixed(1)} mm.`,
      };

    case 'spin_down_status':
      return {
        ...current,
        trainerPaused: false,
        statusMessage:
          event.status === 'requested'
            ? 'Spin-down calibration started.'
            : event.status === 'stop_pedaling'
              ? 'Stop pedaling and coast.'
              : event.status === 'success'
                ? 'Spin-down calibration passed.'
                : event.status === 'error'
                  ? 'Spin-down calibration failed or aborted.'
                  : null,
      };

    case 'control_permission_lost':
      return {
        ...current,
        hasControl: false,
        statusMessage: 'FTMS control permission lost. Click Request Control to resume commands.',
      };

    default:
      return {
        ...current,
        statusMessage: null,
      };
  }
}

export const EXTRA_INFO_SYNC_GUARD_MS = 1500;

export interface ExtraInfoSyncResult {
  changed: boolean;
  trainerMode: TrainerMode | null;
  ergTargetW: number | null;
}

/**
 * Reconcile BLE `trainerMode` and `ergTargetW` from 1 Hz Admin Extra Info (0xF1)
 * so external ANT+ head-unit mode/ERG changes (or missed 0x2ADA notifications)
 * stay synchronized on Live Ride without racing local BLE control commands.
 */
export function syncBleStateFromExtraInfo(
  current: { trainerMode: TrainerMode | null; ergTargetW: number | null },
  extraInfo: Pick<IrtExtraInfo, 'resistanceMode' | 'target'>,
  opts: { nowMs: number; lastLocalControlWriteMs: number; inFlightCommands: number },
): ExtraInfoSyncResult {
  if (
    opts.inFlightCommands > 0 ||
    (opts.lastLocalControlWriteMs > 0 &&
      opts.nowMs - opts.lastLocalControlWriteMs < EXTRA_INFO_SYNC_GUARD_MS)
  ) {
    return {
      changed: false,
      trainerMode: current.trainerMode,
      ergTargetW: current.ergTargetW,
    };
  }

  const nextMode = resistanceModeToTrainerMode(extraInfo.resistanceMode);
  if (nextMode === null) {
    return {
      changed: false,
      trainerMode: current.trainerMode,
      ergTargetW: current.ergTargetW,
    };
  }

  const nextErg = nextMode === 'erg' ? extraInfo.target : null;
  if (nextMode === current.trainerMode && nextErg === current.ergTargetW) {
    return {
      changed: false,
      trainerMode: current.trainerMode,
      ergTargetW: current.ergTargetW,
    };
  }

  return {
    changed: true,
    trainerMode: nextMode,
    ergTargetW: nextErg,
  };
}

export function isBlePickerCancelledError(err: unknown): boolean {
  return (
    (err instanceof DOMException || err instanceof Error) &&
    (err.name === 'NotFoundError' || err.name === 'AbortError')
  );
}

export function shouldResetRideOnBleConnect(
  prevDeviceId: string | null,
  nextDeviceId: string,
): boolean {
  return prevDeviceId !== nextDeviceId;
}

export function resolveTargetResistanceFormat(
  range: FtmsResistanceRange | null,
): 'uint8' | 'sint16' {
  if (range && (range.min < 0 || range.max > 255)) {
    return 'sint16';
  }
  return 'uint8';
}

export function scaleTargetResistanceLevel(
  pct: number,
  range: FtmsResistanceRange | null,
): number {
  if (range && range.max > range.min && (range.min !== 0 || range.max !== 100)) {
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      throw new RangeError(`Basic resistance must be 0..100%, received ${pct}`);
    }
    return range.min + (pct / 100) * (range.max - range.min);
  }
  return pct;
}

export async function executeBleMoveServoSteps(opts: {
  position: number;
  currentResistanceMode?: number;
  magnetType?: MagnetType;
  resistanceRange: FtmsResistanceRange | null;
  hasControl: boolean;
  requestControl: () => Promise<unknown>;
  setTargetResistance: (level: number, format: 'uint8' | 'sint16') => Promise<unknown>;
  sendAdminPage: (payload: Uint8Array) => Promise<unknown>;
}): Promise<void> {
  // When exiting ERG/Sim, switch mode via FTMS Op 0x04 (Admin RX does not accept Page 0x30)
  const steps = buildMoveServoPayloads(
    opts.position,
    opts.currentResistanceMode,
    opts.magnetType ?? 'large',
  );
  for (const step of steps) {
    if (step.payload[0] === AntPage.BASIC_RESISTANCE) {
      if (!opts.hasControl) {
        try {
          await opts.requestControl();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(
            `Cannot exit ERG/Simulation mode before moving servo: FTMS control required (${msg}).`,
          );
        }
      }
      const pct = step.payload[7] / 2;
      const level = scaleTargetResistanceLevel(pct, opts.resistanceRange);
      const format = resolveTargetResistanceFormat(opts.resistanceRange);
      await opts.setTargetResistance(level, format);
    } else {
      await opts.sendAdminPage(step.payload);
    }
  }
}

export function reducePlainFtmsSpinDownStatus(params: {
  status: 'requested' | 'success' | 'error' | 'stop_pedaling' | 'unknown';
  expectingAbort: boolean;
  startedLocally: boolean;
  currentStage: SpinDownUiStage;
  currentResponse: FecCalibrationResponse | null;
  currentTargetRangeKmh: { low: number; high: number } | null;
}): {
  stage: SpinDownUiStage;
  response: FecCalibrationResponse | null;
  targetRangeKmh: { low: number; high: number } | null;
  expectingAbort: boolean;
  startedLocally: boolean;
  requested: boolean | null;
  recordMarkerSuccess: boolean | null;
} {
  switch (params.status) {
    case 'requested':
      return {
        stage: 'warmup',
        response: null,
        targetRangeKmh: params.startedLocally ? params.currentTargetRangeKmh : null,
        expectingAbort: false,
        startedLocally: params.startedLocally,
        requested: null,
        recordMarkerSuccess: null,
      };
    case 'stop_pedaling':
      return {
        stage: 'coast',
        response: null,
        targetRangeKmh: params.currentTargetRangeKmh,
        expectingAbort: params.expectingAbort,
        startedLocally: params.startedLocally,
        requested: null,
        recordMarkerSuccess: null,
      };
    case 'success':
      return {
        stage: 'passed',
        response: { zeroOffsetSuccess: false, spinDownSuccess: true },
        targetRangeKmh: params.currentTargetRangeKmh,
        expectingAbort: false,
        startedLocally: false,
        requested: false,
        recordMarkerSuccess: true,
      };
    case 'error':
      if (params.expectingAbort) {
        return {
          stage: 'idle',
          response: null,
          targetRangeKmh: null,
          expectingAbort: false,
          startedLocally: false,
          requested: false,
          recordMarkerSuccess: null,
        };
      }
      return {
        stage: 'failed',
        response: { zeroOffsetSuccess: false, spinDownSuccess: false },
        targetRangeKmh: params.currentTargetRangeKmh,
        expectingAbort: false,
        startedLocally: false,
        requested: false,
        recordMarkerSuccess: false,
      };
    default:
      return {
        stage: params.currentStage,
        response: params.currentResponse,
        targetRangeKmh: params.currentTargetRangeKmh,
        expectingAbort: params.expectingAbort,
        startedLocally: params.startedLocally,
        requested: null,
        recordMarkerSuccess: null,
      };
  }
}

export function classifyBleDisconnectOutcome(
  expectingDfu: boolean,
  reason?: string,
): { connectionState: DeviceConnectionState; statusMessage: string } {
  if (expectingDfu) {
    return {
      connectionState: 'disconnected',
      statusMessage:
        'Roller rebooted into BLE DFU bootloader mode. Click "2. Connect BLE & Flash" to update firmware.',
    };
  }
  return {
    connectionState: 'lost',
    statusMessage: `BLE connection lost${reason ? `: ${reason}` : ''}. Wake the roller and reconnect.`,
  };
}

export function useBleFtmsDevice() {
  const clientRef = useRef<WebBluetoothFtmsClient | null>(null);
  const recorderRef = useRef<AntSessionRecorder>(new AntSessionRecorder());
  const rawLogListenersRef = useRef<Set<(line: string) => void>>(new Set());
  const rawStreamStartedMsRef = useRef<number>(Date.now());
  const rideStatsAccRef = useRef<RideStatsAccumulator>(new RideStatsAccumulator());
  const logPausedRef = useRef(false);
  const inFlightCommandsRef = useRef(0);
  const lastConnectedDeviceIdRef = useRef<string | null>(null);

  const [webBleSupported] = useState(() => isWebBluetoothFtmsSupported());
  const [fileSystemSaveSupported] = useState(() => isFileSystemSaveSupported());
  const [connectionState, setConnectionState] = useState<DeviceConnectionState>('disconnected');
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [ftmsSupported, setFtmsSupported] = useState(false);
  const [cpsSupported, setCpsSupported] = useState(false);
  const [adminSupported, setAdminSupported] = useState(false);
  const [hasControl, setHasControl] = useState(false);
  const [trainerPaused, setTrainerPaused] = useState(false);
  const [trainerMode, setTrainerMode] = useState<TrainerMode | null>(null);
  const [ergTargetW, setErgTargetW] = useState<number | null>(null);
  const [lastSimParams, setLastSimParams] = useState<FtmsSimulationParams>({
    ...DEFAULT_BLE_SIM_PARAMS,
  });
  const [wheelCircumferenceMm, setWheelCircumferenceMm] = useState<number | null>(null);
  const [features, setFeatures] = useState<FtmsFeatures | null>(null);
  const [resistanceRange, setResistanceRange] = useState<FtmsResistanceRange | null>(null);
  const [powerRange, setPowerRange] = useState<FtmsPowerRange | null>(null);
  const [disInfo, setDisInfo] = useState<DisInfo | null>(null);
  const [productInfo, setProductInfo] = useState<ProductInfo | null>(null);
  const [manufacturerInfo, setManufacturerInfo] = useState<ManufacturerInfo | null>(null);
  const [extraInfo, setExtraInfo] = useState<IrtExtraInfo | null>(null);
  const [batteryStatus, setBatteryStatus] = useState<BatteryStatus | null>(null);
  const [fecSettings, setFecSettings] = useState<FecIrtSettings | null>(null);
  const [fecUserConfig, setFecUserConfig] = useState<FecUserConfig | null>(null);
  const [fecPowerAdjust, setFecPowerAdjust] = useState<FecPowerAdjustSettings | null>(null);
  const [fecMagCal, setFecMagCal] = useState<FecMagCal | null>(null);
  const [bootDiagnostics, setBootDiagnostics] = useState<BootDiagnostics | null>(null);
  const [ergDiagF6, setErgDiagF6] = useState<ErgDiagState | null>(null);
  const [ergDiagF7, setErgDiagF7] = useState<ErgDiagContext | null>(null);
  const [rawStreamConfig, setRawStreamConfig] = useState<RawStreamConfig>({
    ticks: false,
    accel: false,
  });
  const [rebootDetectedInSession, setRebootDetectedInSession] = useState(false);
  const [spinDownMode, setSpinDownMode] = useState<SpinDownMode | null>(null);
  const [spinDownRequested, setSpinDownRequested] = useState(false);
  const [spinDownProgress, setSpinDownProgress] = useState<FecCalibrationProgress | null>(null);
  const [spinDownResponse, setSpinDownResponse] = useState<FecCalibrationResponse | null>(null);
  const [spinDownRefreshingSettings, setSpinDownRefreshingSettings] = useState(false);
  const [spinDownPreviousRr, setSpinDownPreviousRr] = useState<number | null>(null);
  const [spinDownPreviousKGap, setSpinDownPreviousKGap] = useState<number | null>(null);
  const [spinDownTargetSpeedRangeKmh, setSpinDownTargetSpeedRangeKmh] = useState<{
    low: number;
    high: number;
  } | null>(null);
  const [ftmsSpinDownStage, setFtmsSpinDownStage] = useState<SpinDownUiStage>('idle');
  const [warmupTicks, setWarmupTicks] = useState(0);
  const [telemetry, setTelemetry] = useState<TrainerTelemetry>({});
  const [rideSamples, setRideSamples] = useState<RideSample[]>([]);
  const [rideStats, setRideStats] = useState<RideStats>({ ...EMPTY_RIDE_STATS });
  const [gattLogs, setGattLogs] = useState<BleGattLogEntry[]>([]);
  const [logPaused, setLogPaused] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingMode, setRecordingMode] = useState<RecordingMode | null>(null);
  const [recordingFilename, setRecordingFilename] = useState('');
  const [recordedPacketCount, setRecordedPacketCount] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Refs for synchronous access inside GATT callbacks and command helpers
  const deviceNameRef = useRef<string | null>(null);
  const ftmsSupportedRef = useRef(false);
  const adminSupportedRef = useRef(false);
  const hasControlRef = useRef(false);
  const trainerPausedRef = useRef(false);
  const trainerModeRef = useRef<TrainerMode | null>(null);
  const ergTargetWRef = useRef<number | null>(null);
  const lastLocalControlWriteMsRef = useRef<number>(0);
  const lastSimParamsRef = useRef<FtmsSimulationParams>({ ...DEFAULT_BLE_SIM_PARAMS });
  const wheelCircumferenceMmRef = useRef<number | null>(null);
  const resistanceRangeRef = useRef<FtmsResistanceRange | null>(null);
  const disInfoRef = useRef<DisInfo | null>(null);
  const productInfoRef = useRef<ProductInfo | null>(null);
  const manufacturerInfoRef = useRef<ManufacturerInfo | null>(null);
  const latestExtraRef = useRef<IrtExtraInfo | null>(null);
  const batteryStatusRef = useRef<BatteryStatus | null>(null);
  const fecSettingsRef = useRef<FecIrtSettings | null>(null);
  const fecUserConfigRef = useRef<FecUserConfig | null>(null);
  const fecPowerAdjustRef = useRef<FecPowerAdjustSettings | null>(null);
  const fecMagCalRef = useRef<FecMagCal | null>(null);
  const bootDiagnosticsRef = useRef<BootDiagnostics | null>(null);
  const rideMetadataRef = useRef<RideMetadata | null>(null);
  const rawStreamListenerRef = useRef<((pkt: RawAdminStreamPacket) => void) | null>(null);
  const spinDownModeRef = useRef<SpinDownMode | null>(null);
  const spinDownRequestedRef = useRef(false);
  const spinDownProgressRef = useRef<FecCalibrationProgress | null>(null);
  const spinDownResponseRef = useRef<FecCalibrationResponse | null>(null);
  const spinDownRespHandledRef = useRef(false);
  const spinDownPreviousRrRef = useRef<number | null>(null);
  const spinDownPreviousKGapRef = useRef<number | null>(null);
  const warmupTrackerRef = useRef<WarmupTrackerState>(createInitialWarmupTrackerState());
  const spinDownRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spinDownRefreshFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const spinDownRefreshTargetPageRef = useRef<number | null>(null);
  const expectingSpinDownAbortRef = useRef(false);
  const ftmsSpinDownStartedLocallyRef = useRef(false);
  const ftmsSpinDownStageRef = useRef<SpinDownUiStage>('idle');
  const spinDownTargetSpeedRangeKmhRef = useRef<{ low: number; high: number } | null>(null);
  const expectingDfuDisconnectRef = useRef(false);
  const readingCalRef = useRef(false);
  const latestTelemetryRef = useRef<TrainerTelemetry>({});
  const externalPowerMeterRef = useRef<DeviceRef | null>(null);
  const externalPowerMeterPowerRef = useRef<number | undefined>(undefined);
  const externalPowerMeterCadenceRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    logPausedRef.current = logPaused;
  }, [logPaused]);

  // Periodically sync recorded event count to UI
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      setRecordedPacketCount(recorderRef.current.count);
      const writeErr = recorderRef.current.writeError;
      if (writeErr) {
        setError(`BLE log write error: ${writeErr}`);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [recording]);

  const clearSpinDownRefreshTimers = useCallback(() => {
    if (spinDownRefreshTimerRef.current !== null) {
      clearTimeout(spinDownRefreshTimerRef.current);
      spinDownRefreshTimerRef.current = null;
    }
    if (spinDownRefreshFallbackTimerRef.current !== null) {
      clearTimeout(spinDownRefreshFallbackTimerRef.current);
      spinDownRefreshFallbackTimerRef.current = null;
    }
    spinDownRefreshTargetPageRef.current = null;
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      clearSpinDownRefreshTimers();
      if (recorderRef.current.isRecording) {
        void recorderRef.current.stop().catch(() => {});
      }
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        void client.disconnect().catch(() => {});
      }
    };
  }, [clearSpinDownRefreshTimers]);

  const getSessionMetadata = useCallback((): SessionMetadata => {
    const serial = disInfoRef.current?.serialNumber;
    const isConnectedNow = Boolean(clientRef.current?.connected);
    return {
      transport: 'ble',
      ...(deviceNameRef.current ? { bleDeviceName: deviceNameRef.current } : {}),
      trainer: isConnectedNow
        ? {
            deviceId: serial !== undefined ? serial & 0xffff : 0,
            deviceType: DeviceType.FEC,
          }
        : null,
      powerMeter: externalPowerMeterRef.current,
      productInfo: productInfoRef.current,
      manufacturerInfo: manufacturerInfoRef.current,
      batteryStatus: batteryStatusRef.current,
      fecSettings: fecSettingsRef.current,
      fecUserConfig: fecUserConfigRef.current,
      fecPowerAdjust: fecPowerAdjustRef.current,
      fecMagCal: fecMagCalRef.current,
      bootDiagnostics: bootDiagnosticsRef.current,
      rideMetadata: rideMetadataRef.current,
    };
  }, []);

  const emitRawLogLine = useCallback((line: string) => {
    for (const listener of rawLogListenersRef.current) {
      try {
        listener(line);
      } catch {
        // Never allow a stream subscriber to interrupt BLE processing
      }
    }
  }, []);

  const emitMetaIfActive = useCallback(() => {
    const rec = recorderRef.current;
    if (rec.isRecording) {
      rec.recordMeta(getSessionMetadata());
    } else if (rawLogListenersRef.current.size > 0) {
      emitRawLogLine(
        JSON.stringify(
          buildSessionMetaRecord(getSessionMetadata(), Date.now(), rawStreamStartedMsRef.current),
        ),
      );
    }
  }, [emitRawLogLine, getSessionMetadata]);

  const subscribeRawLogLine = useCallback(
    (listener: (line: string) => void) => {
      if (rawLogListenersRef.current.size === 0) {
        rawStreamStartedMsRef.current = recorderRef.current.isRecording
          ? recorderRef.current.startTimestampMs
          : Date.now();
      }
      rawLogListenersRef.current.add(listener);
      try {
        listener(
          JSON.stringify(
            buildSessionStartRecord(getSessionMetadata(), rawStreamStartedMsRef.current),
          ),
        );
      } catch {
        // Ignore subscriber errors
      }
      return () => {
        rawLogListenersRef.current.delete(listener);
      };
    },
    [getSessionMetadata],
  );

  const setRideMetadata = useCallback(
    (meta: RideMetadata | null) => {
      const prevJson = JSON.stringify(rideMetadataRef.current ?? null);
      const nextJson = JSON.stringify(meta ?? null);
      rideMetadataRef.current = meta;
      if (prevJson !== nextJson) {
        emitMetaIfActive();
      }
    },
    [emitMetaIfActive],
  );

  useEffect(() => {
    return recorderRef.current.subscribeLines(emitRawLogLine);
  }, [emitRawLogLine]);
  const resetSpinDownState = useCallback(() => {
    clearSpinDownRefreshTimers();
    spinDownRequestedRef.current = false;
    setSpinDownRequested(false);
    spinDownModeRef.current = null;
    setSpinDownMode(null);
    spinDownProgressRef.current = null;
    setSpinDownProgress(null);
    spinDownResponseRef.current = null;
    setSpinDownResponse(null);
    spinDownRespHandledRef.current = false;
    spinDownPreviousRrRef.current = null;
    setSpinDownPreviousRr(null);
    spinDownPreviousKGapRef.current = null;
    setSpinDownPreviousKGap(null);
    expectingSpinDownAbortRef.current = false;
    ftmsSpinDownStartedLocallyRef.current = false;
    ftmsSpinDownStageRef.current = 'idle';
    spinDownTargetSpeedRangeKmhRef.current = null;
    setSpinDownTargetSpeedRangeKmh(null);
    setFtmsSpinDownStage('idle');
    setSpinDownRefreshingSettings(false);
  }, [clearSpinDownRefreshTimers]);

  const resetWarmupTracker = useCallback(() => {
    warmupTrackerRef.current = createInitialWarmupTrackerState();
    setWarmupTicks(0);
  }, []);

  const resetRide = useCallback(() => {
    rideStatsAccRef.current.reset();
    setRideSamples([]);
    setRideStats({ ...EMPTY_RIDE_STATS });
  }, []);

  const clearDeviceState = useCallback(() => {
    deviceNameRef.current = null;
    ftmsSupportedRef.current = false;
    adminSupportedRef.current = false;
    hasControlRef.current = false;
    trainerPausedRef.current = false;
    trainerModeRef.current = null;
    ergTargetWRef.current = null;
    lastLocalControlWriteMsRef.current = 0;
    lastSimParamsRef.current = { ...DEFAULT_BLE_SIM_PARAMS };
    wheelCircumferenceMmRef.current = null;
    resistanceRangeRef.current = null;
    disInfoRef.current = null;
    productInfoRef.current = null;
    manufacturerInfoRef.current = null;
    latestExtraRef.current = null;
    batteryStatusRef.current = null;
    fecSettingsRef.current = null;
    fecUserConfigRef.current = null;
    fecPowerAdjustRef.current = null;
    fecMagCalRef.current = null;
    bootDiagnosticsRef.current = null;
    latestTelemetryRef.current = {};

    setDeviceName(null);
    setDeviceId(null);
    setFtmsSupported(false);
    setCpsSupported(false);
    setAdminSupported(false);
    setHasControl(false);
    setTrainerPaused(false);
    setTrainerMode(null);
    setErgTargetW(null);
    setLastSimParams({ ...DEFAULT_BLE_SIM_PARAMS });
    setWheelCircumferenceMm(null);
    setFeatures(null);
    setResistanceRange(null);
    setPowerRange(null);
    setDisInfo(null);
    setProductInfo(null);
    setManufacturerInfo(null);
    setExtraInfo(null);
    setBatteryStatus(null);
    setFecSettings(null);
    setFecUserConfig(null);
    setFecPowerAdjust(null);
    setFecMagCal(null);
    setBootDiagnostics(null);
    setErgDiagF6(null);
    setErgDiagF7(null);
    setRawStreamConfig({ ticks: false, accel: false });
    setRebootDetectedInSession(false);
    resetSpinDownState();
    resetWarmupTracker();
    setTelemetry({});
  }, [resetSpinDownState, resetWarmupTracker]);

  const handleIndoorBikeData = useCallback((data: IndoorBikeData) => {
    const nextTelemetry: TrainerTelemetry = {
      ...latestTelemetryRef.current,
      ...(data.instantPowerW !== undefined ? { instantPowerW: data.instantPowerW } : {}),
      ...(data.speedMps !== undefined ? { speedMps: data.speedMps } : {}),
      ...(data.cadenceRpm !== undefined ? { cadenceRpm: data.cadenceRpm } : {}),
      ...(data.resistancePct !== undefined ? { resistancePct: data.resistancePct } : {}),
    };
    latestTelemetryRef.current = nextTelemetry;
    setTelemetry(nextTelemetry);

    const update = rideStatsAccRef.current.push({
      nowMs: Date.now(),
      instantPowerW: data.instantPowerW,
      pmPowerW: externalPowerMeterPowerRef.current,
      speedMps: data.speedMps,
      cadenceRpm: externalPowerMeterCadenceRef.current ?? data.cadenceRpm ?? null,
      servoPos: latestExtraRef.current?.servoPosition ?? null,
      target: ergTargetWRef.current ?? latestExtraRef.current?.target ?? null,
      mode: trainerModeRef.current,
      integrateWallClock: true,
      bypassThrottle: true,
    });
    if (update.sampleAppended) {
      setRideSamples(update.samples);
    }
    setRideStats(update.stats);
  }, []);

  const handleCyclingPower = useCallback((data: CyclingPowerMeasurement) => {
    if (ftmsSupportedRef.current) return;
    const nextTelemetry: TrainerTelemetry = {
      ...latestTelemetryRef.current,
      instantPowerW: data.instantPowerW,
    };
    latestTelemetryRef.current = nextTelemetry;
    setTelemetry(nextTelemetry);

    const update = rideStatsAccRef.current.push({
      nowMs: Date.now(),
      instantPowerW: data.instantPowerW,
      pmPowerW: externalPowerMeterPowerRef.current,
      speedMps: nextTelemetry.speedMps,
      cadenceRpm: externalPowerMeterCadenceRef.current ?? null,
      servoPos: null,
      target: null,
      mode: null,
      integrateWallClock: true,
      bypassThrottle: true,
    });
    if (update.sampleAppended) {
      setRideSamples(update.samples);
    }
    setRideStats(update.stats);
  }, []);

  const handleStatusEvent = useCallback((event: FtmsStatusEvent) => {
    const next = applyFtmsStatusEvent(
      {
        trainerMode: trainerModeRef.current,
        ergTargetW: ergTargetWRef.current,
        trainerPaused: trainerPausedRef.current,
        lastSimParams: lastSimParamsRef.current,
        wheelCircumferenceMm: wheelCircumferenceMmRef.current,
        hasControl: hasControlRef.current,
      },
      event,
    );

    trainerModeRef.current = next.trainerMode;
    ergTargetWRef.current = next.ergTargetW;
    trainerPausedRef.current = next.trainerPaused;
    lastSimParamsRef.current = next.lastSimParams;
    wheelCircumferenceMmRef.current = next.wheelCircumferenceMm;
    hasControlRef.current = next.hasControl;

    setTrainerMode(next.trainerMode);
    setErgTargetW(next.ergTargetW);
    setTrainerPaused(next.trainerPaused);
    setLastSimParams(next.lastSimParams);
    setWheelCircumferenceMm(next.wheelCircumferenceMm);
    setHasControl(next.hasControl);
    if (next.statusMessage) {
      setStatusMessage(next.statusMessage);
    }

    // Plain FTMS spin-down status (when Admin Service is absent; Admin 0x01/0x02 is richer).
    if (event.kind === 'spin_down_status' && !adminSupportedRef.current) {
      const reduced = reducePlainFtmsSpinDownStatus({
        status: event.status,
        expectingAbort: expectingSpinDownAbortRef.current,
        startedLocally: ftmsSpinDownStartedLocallyRef.current,
        currentStage: ftmsSpinDownStageRef.current,
        currentResponse: spinDownResponseRef.current,
        currentTargetRangeKmh: spinDownTargetSpeedRangeKmhRef.current,
      });
      expectingSpinDownAbortRef.current = reduced.expectingAbort;
      ftmsSpinDownStartedLocallyRef.current = reduced.startedLocally;
      ftmsSpinDownStageRef.current = reduced.stage;
      spinDownTargetSpeedRangeKmhRef.current = reduced.targetRangeKmh;
      spinDownResponseRef.current = reduced.response;
      setFtmsSpinDownStage(reduced.stage);
      setSpinDownTargetSpeedRangeKmh(reduced.targetRangeKmh);
      setSpinDownResponse(reduced.response);
      if (reduced.requested !== null) {
        spinDownRequestedRef.current = reduced.requested;
        setSpinDownRequested(reduced.requested);
      }
      if (reduced.recordMarkerSuccess !== null) {
        recorderRef.current.recordMarker('spindown_result', {
          mode: 'mag_off',
          transport: 'ftms',
          spinDownSuccess: reduced.recordMarkerSuccess,
        });
      }
    }
  }, []);

  const handleAdminEvent = useCallback(
    (evt: IrtAdminEvent) => {
      if (evt.status !== IRT_ADMIN_STATUS.DATA_PAGE) return;
      const data = evt.page;
      const page = evt.pageId;
      try {
        if (page === AntPage.IRT_EXTRA_INFO) {
          const decoded = decodeIrtExtraInfo(data);
          const now = Date.now();
          latestExtraRef.current = decoded;
          setExtraInfo(decoded);
          const synced = syncBleStateFromExtraInfo(
            {
              trainerMode: trainerModeRef.current,
              ergTargetW: ergTargetWRef.current,
            },
            decoded,
            {
              nowMs: now,
              lastLocalControlWriteMs: lastLocalControlWriteMsRef.current,
              inFlightCommands: inFlightCommandsRef.current,
            },
          );
          if (synced.changed) {
            trainerModeRef.current = synced.trainerMode;
            ergTargetWRef.current = synced.ergTargetW;
            setTrainerMode(synced.trainerMode);
            setErgTargetW(synced.ergTargetW);
          }
          const nextWarmup = advanceWarmupTracker(warmupTrackerRef.current, decoded.flywheelRevs, now);
          warmupTrackerRef.current = nextWarmup;
          setWarmupTicks(Math.round(nextWarmup.warmupTicks));
          return;
        }
        if (page === AntPage.CALIBRATION_IN_PROGRESS) {
          const decoded = decodeFecCalibrationProgress(data);
          if (decoded.spinDownPending) {
            setRawStreamConfig((prev) => resolveRawStreamConfigOnCalibration(prev, true));
          }
          if (decoded.spinDownPending && spinDownResponseRef.current !== null) {
            clearSpinDownRefreshTimers();
            spinDownResponseRef.current = null;
            setSpinDownResponse(null);
            spinDownModeRef.current = null;
            spinDownRespHandledRef.current = false;
            spinDownPreviousRrRef.current = null;
            setSpinDownPreviousRr(null);
            spinDownPreviousKGapRef.current = null;
            setSpinDownPreviousKGap(null);
            setSpinDownRefreshingSettings(false);
          }
          if (decoded.spinDownPending && spinDownModeRef.current === null) {
            const inferred = inferSpinDownModeFromProgress(decoded);
            spinDownModeRef.current = inferred;
            setSpinDownMode(inferred);
            if (inferred === 'mag_off' && spinDownPreviousRrRef.current === null) {
              const prevRr = fecSettingsRef.current?.rr ?? null;
              spinDownPreviousRrRef.current = prevRr;
              setSpinDownPreviousRr(prevRr);
            } else if (inferred === 'mag_on' && spinDownPreviousKGapRef.current === null) {
              const prevKGap = fecMagCalRef.current?.kGap ?? null;
              spinDownPreviousKGapRef.current = prevKGap;
              setSpinDownPreviousKGap(prevKGap);
            }
          }
          spinDownProgressRef.current = decoded;
          setSpinDownProgress(decoded);
          return;
        }
        if (page === AntPage.CALIBRATION_REQUEST_RESPONSE) {
          const decoded = decodeFecCalibrationResponse(data);
          if (spinDownRespHandledRef.current) return;
          spinDownRespHandledRef.current = true;
          spinDownRequestedRef.current = false;
          setSpinDownRequested(false);
          spinDownResponseRef.current = decoded;
          setSpinDownResponse(decoded);

          const activeMode = spinDownModeRef.current;
          const lastProgress = spinDownProgressRef.current;
          recorderRef.current.recordMarker('spindown_result', {
            mode: activeMode ?? 'external',
            transport: 'ble_admin',
            spinDownSuccess: decoded.spinDownSuccess,
            ...(decoded.spinDownTimeMs !== undefined
              ? { spinDownTimeMs: decoded.spinDownTimeMs }
              : {}),
            ...(decoded.temperatureC !== undefined ? { temperatureC: decoded.temperatureC } : {}),
          });

          if (decoded.spinDownSuccess) {
            const timeLabel =
              decoded.spinDownTimeMs !== undefined ? ` (${decoded.spinDownTimeMs} ms)` : '';
            setStatusMessage(`Spin-down calibration passed${timeLabel}.`);
            const refreshPage = getPostSpinDownRefreshPage(decoded, activeMode, lastProgress);
            if (refreshPage !== null) {
              clearSpinDownRefreshTimers();
              spinDownRefreshTargetPageRef.current = refreshPage;
              setSpinDownRefreshingSettings(true);
              const targetClient = clientRef.current;
              spinDownRefreshTimerRef.current = setTimeout(() => {
                spinDownRefreshTimerRef.current = null;
                if (!targetClient || clientRef.current !== targetClient || !targetClient.connected) {
                  spinDownRefreshTargetPageRef.current = null;
                  setSpinDownRefreshingSettings(false);
                  return;
                }
                spinDownRefreshFallbackTimerRef.current = setTimeout(() => {
                  spinDownRefreshFallbackTimerRef.current = null;
                  spinDownRefreshTargetPageRef.current = null;
                  setSpinDownRefreshingSettings(false);
                }, 3000);
                void targetClient.requestAdminPage(refreshPage).catch(() => {
                  if (spinDownRefreshFallbackTimerRef.current !== null) {
                    clearTimeout(spinDownRefreshFallbackTimerRef.current);
                    spinDownRefreshFallbackTimerRef.current = null;
                  }
                  spinDownRefreshTargetPageRef.current = null;
                  setSpinDownRefreshingSettings(false);
                });
              }, 850);
            }
          } else {
            setStatusMessage('Spin-down calibration failed or aborted.');
          }
          return;
        }
        if (page === AntPage.BATTERY_STATUS) {
          const decoded = decodeBatteryStatus(data);
          batteryStatusRef.current = decoded;
          setBatteryStatus(decoded);
          return;
        }
        if (page === AntPage.IRT_SETTINGS) {
          const decoded = decodeFecIrtSettings(data);
          fecSettingsRef.current = decoded;
          setFecSettings(decoded);
          if (
            spinDownRefreshTimerRef.current === null &&
            spinDownRefreshTargetPageRef.current === AntPage.IRT_SETTINGS
          ) {
            if (spinDownRefreshFallbackTimerRef.current !== null) {
              clearTimeout(spinDownRefreshFallbackTimerRef.current);
              spinDownRefreshFallbackTimerRef.current = null;
            }
            spinDownRefreshTargetPageRef.current = null;
            setSpinDownRefreshingSettings(false);
          }
          emitMetaIfActive();
          return;
        }
        if (page === AntPage.USER_CONFIGURATION) {
          const decoded = decodeFecUserConfig(data);
          fecUserConfigRef.current = decoded;
          setFecUserConfig(decoded);
          if (decoded.wheelSizeMm !== undefined) {
            wheelCircumferenceMmRef.current = decoded.wheelSizeMm;
            setWheelCircumferenceMm(decoded.wheelSizeMm);
          }
          emitMetaIfActive();
          return;
        }
        if (page === AntPage.IRT_POWER_ADJUST) {
          const decoded = decodeFecPowerAdjust(data);
          fecPowerAdjustRef.current = decoded;
          setFecPowerAdjust(decoded);
          emitMetaIfActive();
          return;
        }
        if (page === AntPage.IRT_MAG_CAL) {
          const decoded = decodeFecMagCal(data);
          fecMagCalRef.current = decoded;
          setFecMagCal(decoded);
          if (
            spinDownRefreshTimerRef.current === null &&
            spinDownRefreshTargetPageRef.current === AntPage.IRT_MAG_CAL
          ) {
            if (spinDownRefreshFallbackTimerRef.current !== null) {
              clearTimeout(spinDownRefreshFallbackTimerRef.current);
              spinDownRefreshFallbackTimerRef.current = null;
            }
            spinDownRefreshTargetPageRef.current = null;
            setSpinDownRefreshingSettings(false);
          }
          emitMetaIfActive();
          return;
        }
        if (page === AntPage.IRT_DIAGNOSTICS) {
          const decoded = decodeBootDiagnostics(data);
          const prev = bootDiagnosticsRef.current;
          const reboot = detectMidSessionReboot(prev, decoded);
          if (reboot.rebooted && prev) {
            setRebootDetectedInSession(true);
            recorderRef.current.recordMarker('device_reboot', {
              detectionReason: reboot.reason,
              prevBootCount: prev.bootCount,
              bootCount: decoded.bootCount,
              resetReasonMask: decoded.resetReasonMask,
              resetReasons: decoded.resetReasons,
              lastErrorCode: decoded.lastErrorCode,
              lastLine: decoded.lastLine,
              prevUptimeS: prev.uptimeS,
              uptimeS: decoded.uptimeS,
            });
          }
          const metaChanged =
            !prev ||
            prev.bootCount !== decoded.bootCount ||
            prev.resetReasonMask !== decoded.resetReasonMask ||
            prev.lastErrorCode !== decoded.lastErrorCode ||
            prev.lastLine !== decoded.lastLine;
          bootDiagnosticsRef.current = decoded;
          setBootDiagnostics(decoded);
          if (metaChanged) {
            emitMetaIfActive();
          }
          return;
        }
        if (page === AntPage.IRT_ERG_DIAG) {
          setErgDiagF6(decodeErgDiagF6(data));
          return;
        }
        if (page === AntPage.IRT_ERG_CONTEXT) {
          setErgDiagF7(decodeErgDiagF7(data));
        }
      } catch {
        // Ignore malformed Admin payload frames safely
      }
    },
    [clearSpinDownRefreshTimers, emitMetaIfActive],
  );

  const handleControlChange = useCallback((nextControl: boolean) => {
    hasControlRef.current = nextControl;
    setHasControl(nextControl);
  }, []);

  const handleRawStreamPacket = useCallback(
    (pkt: RawAdminStreamPacket) => {
      if (recorderRef.current.isRecording) {
        recorderRef.current.recordRawStream(pkt.page, pkt.hex, pkt.timestampMs);
      } else if (rawLogListenersRef.current.size > 0) {
        emitRawLogLine(
          JSON.stringify(
            buildRawStreamRecord(pkt.page, pkt.hex, pkt.timestampMs, rawStreamStartedMsRef.current),
          ),
        );
      }
      rawStreamListenerRef.current?.(pkt);
    },
    [emitRawLogLine],
  );

  const setRawStreamListener = useCallback(
    (fn: ((pkt: RawAdminStreamPacket) => void) | null) => {
      rawStreamListenerRef.current = fn;
    },
    [],
  );

  const handleGattLog = useCallback(
    (entry: BleGattLogEntry) => {
      const bleEvent = {
        dir: entry.direction,
        serviceUuid: entry.serviceUuid,
        charUuid: entry.charUuid,
        hex: formatHexBytes(entry.data),
        decoded: entry.decoded,
        note: entry.note,
      };
      if (recorderRef.current.isRecording) {
        recorderRef.current.recordBleEvent(bleEvent, entry.timestampMs);
      } else if (rawLogListenersRef.current.size > 0) {
        emitRawLogLine(
          JSON.stringify(
            buildBleEventRecord(bleEvent, entry.timestampMs, rawStreamStartedMsRef.current),
          ),
        );
      }
      if (logPausedRef.current) return;
      setGattLogs((prev) => {
        const next = [entry, ...prev];
        return next.length > MAX_GATT_LOG_ENTRIES ? next.slice(0, MAX_GATT_LOG_ENTRIES) : next;
      });
    },
    [emitRawLogLine],
  );

  const handleUnexpectedDisconnect = useCallback(
    (reason?: string) => {
      const expectingDfu = expectingDfuDisconnectRef.current;
      expectingDfuDisconnectRef.current = false;
      clientRef.current = null;
      clearDeviceState();
      const outcome = classifyBleDisconnectOutcome(expectingDfu, reason);
      setConnectionState(outcome.connectionState);
      setStatusMessage(outcome.statusMessage);
    },
    [clearDeviceState],
  );

  const stopRecording = useCallback(async () => {
    const rec = recorderRef.current;
    if (!rec.isRecording) return;
    setError(null);
    try {
      const res = await rec.stop();
      setRecording(false);
      setRecordingMode(null);
      setRecordedPacketCount(res.packetCount);
      if (res.mode === 'memory' && res.jsonlContent) {
        triggerJsonlDownload(res.filename, res.jsonlContent);
      }
      setStatusMessage(
        `Saved BLE log (${res.packetCount.toLocaleString()} events) to ${res.filename}.`,
      );
    } catch (err) {
      setRecording(false);
      setRecordingMode(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const startRecording = useCallback(
    async (preferStream = true, opts?: { fallbackToMemoryOnNoGesture?: boolean }): Promise<boolean> => {
      const rec = recorderRef.current;
      if (rec.isRecording) return true;
      setError(null);
      try {
        const started = await rec.start(getSessionMetadata(), {
          preferStream,
          fallbackToMemoryOnNoGesture: opts?.fallbackToMemoryOnNoGesture,
        });
        if (!started) return false;
        setRecording(true);
        setRecordingMode(rec.currentMode);
        setRecordingFilename(rec.currentFilename);
        setRecordedPacketCount(0);
        const modeLabel =
          rec.currentMode === 'stream' ? 'streaming to' : 'buffering for download as';
        setStatusMessage(`Recording BLE log (${modeLabel} ${rec.currentFilename}).`);
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    [getSessionMetadata],
  );

  const recordMarker = useCallback(
    (label: string, details?: Record<string, unknown>) => {
      if (recorderRef.current.isRecording) {
        recorderRef.current.recordMarker(label, details);
      } else if (rawLogListenersRef.current.size > 0) {
        const nowMs = Date.now();
        const rec: SessionMarkerRecord = {
          v: 1,
          type: 'marker',
          tsMs: nowMs,
          elapsedMs: Math.max(0, nowMs - rawStreamStartedMsRef.current),
          label,
          ...(details && Object.keys(details).length > 0 ? { details } : {}),
        };
        emitRawLogLine(JSON.stringify(rec));
      }
    },
    [emitRawLogLine],
  );

  const recordExternalBleEvent = useCallback(
    (entry: BleGattLogEntry) => {
      const bleEvent = {
        dir: entry.direction,
        serviceUuid: entry.serviceUuid,
        charUuid: entry.charUuid,
        hex: formatHexBytes(entry.data),
        decoded: entry.decoded,
        note: entry.note,
      };
      if (recorderRef.current.isRecording) {
        recorderRef.current.recordBleEvent(bleEvent, entry.timestampMs);
      } else if (rawLogListenersRef.current.size > 0) {
        emitRawLogLine(
          JSON.stringify(
            buildBleEventRecord(bleEvent, entry.timestampMs, rawStreamStartedMsRef.current),
          ),
        );
      }
    },
    [emitRawLogLine],
  );

  const setExternalPowerMeter = useCallback(
    (pm: DeviceRef | null) => {
      const prev = externalPowerMeterRef.current;
      const changed =
        prev?.deviceId !== pm?.deviceId || prev?.deviceType !== pm?.deviceType;
      externalPowerMeterRef.current = pm;
      if (changed) {
        emitMetaIfActive();
      }
    },
    [emitMetaIfActive],
  );

  const setExternalPowerMeterPower = useCallback(
    (powerW: number | undefined, cadenceRpm?: number | undefined) => {
      externalPowerMeterPowerRef.current = powerW;
      externalPowerMeterCadenceRef.current = cadenceRpm;
    },
    [],
  );

  const connect = useCallback(async () => {
    expectingDfuDisconnectRef.current = false;
    setError(null);
    inFlightCommandsRef.current += 1;
    setBusy(true);
    setConnectionState('searching');
    setStatusMessage('Select your e-Motion roller in the Bluetooth chooser…');

    let client: WebBluetoothFtmsClient | null = null;
    const earlyAdminEvents: IrtAdminEvent[] = [];
    let handshakeComplete = false;
    try {
      if (clientRef.current) {
        await clientRef.current.disconnect().catch(() => {});
        clientRef.current = null;
      }

      client = new WebBluetoothFtmsClient({
        onIndoorBikeData: handleIndoorBikeData,
        onCyclingPower: handleCyclingPower,
        onStatus: handleStatusEvent,
        onAdminEvent: (evt) => {
          if (!handshakeComplete) {
            earlyAdminEvents.push(evt);
            return;
          }
          handleAdminEvent(evt);
        },
        onRawStreamPacket: handleRawStreamPacket,
        onControlChange: handleControlChange,
        onDisconnect: handleUnexpectedDisconnect,
        onGattLog: handleGattLog,
      });
      clientRef.current = client;

      const snapshot: BleFtmsConnectionSnapshot = await client.connect();

      clearDeviceState();
      if (shouldResetRideOnBleConnect(lastConnectedDeviceIdRef.current, snapshot.deviceId)) {
        resetRide();
      }
      lastConnectedDeviceIdRef.current = snapshot.deviceId;

      const prod = mapDisToProductInfo(snapshot.disInfo);
      const mfg = mapDisToManufacturerInfo(snapshot.disInfo);

      deviceNameRef.current = snapshot.deviceName;
      ftmsSupportedRef.current = snapshot.ftmsSupported;
      adminSupportedRef.current = snapshot.adminSupported;
      hasControlRef.current = snapshot.hasControl;
      resistanceRangeRef.current = snapshot.resistanceRange;
      disInfoRef.current = snapshot.disInfo;
      productInfoRef.current = prod;
      manufacturerInfoRef.current = mfg;

      setDeviceName(snapshot.deviceName);
      setDeviceId(snapshot.deviceId);
      setFtmsSupported(snapshot.ftmsSupported);
      setCpsSupported(snapshot.cpsSupported);
      setAdminSupported(snapshot.adminSupported);
      setHasControl(snapshot.hasControl);
      setFeatures(snapshot.features);
      setResistanceRange(snapshot.resistanceRange);
      setPowerRange(snapshot.powerRange);
      setDisInfo(snapshot.disInfo);
      setProductInfo(prod);
      setManufacturerInfo(mfg);
      setConnectionState('connected');

      handshakeComplete = true;
      for (const evt of earlyAdminEvents) {
        handleAdminEvent(evt);
      }

      if (recorderRef.current.isRecording) {
        recorderRef.current.recordMeta(getSessionMetadata());
      }

      if (snapshot.ftmsSupported) {
        const suffix = snapshot.adminSupported ? ' + IRT Admin' : '';
        setStatusMessage(
          `Connected to ${snapshot.deviceName} via BLE FTMS${suffix}${snapshot.hasControl ? ' (Control Granted)' : ''}.`,
        );
      } else {
        setStatusMessage(
          `Connected to ${snapshot.deviceName} (CPS read-only — upgrade to v2.2.0+ for BLE FTMS control).`,
        );
      }

      if (snapshot.adminSupported) {
        const connectedClient = client;
        void (async () => {
          if (readingCalRef.current) return;
          readingCalRef.current = true;
          try {
            const pages = [
              AntPage.BATTERY_STATUS,
              AntPage.IRT_SETTINGS,
              AntPage.USER_CONFIGURATION,
              AntPage.IRT_POWER_ADJUST,
              AntPage.IRT_DIAGNOSTICS,
              AntPage.IRT_MAG_CAL,
            ];
            for (const pageId of pages) {
              if (clientRef.current !== connectedClient || !connectedClient.connected) return;
              try {
                await connectedClient.requestAdminPage(pageId);
              } catch {
                // Non-fatal if a specific page is unsupported or times out
              }
            }
          } finally {
            readingCalRef.current = false;
          }
        })();
      }
    } catch (err) {
      if (clientRef.current === client) {
        clientRef.current = null;
        clearDeviceState();
        setConnectionState('disconnected');
        if (isBlePickerCancelledError(err)) {
          setStatusMessage('Bluetooth device selection cancelled.');
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          setError(msg);
          setStatusMessage(null);
        }
      }
    } finally {
      inFlightCommandsRef.current = Math.max(0, inFlightCommandsRef.current - 1);
      if (inFlightCommandsRef.current === 0) {
        setBusy(false);
      }
    }
  }, [
    clearDeviceState,
    getSessionMetadata,
    handleAdminEvent,
    handleControlChange,
    handleCyclingPower,
    handleGattLog,
    handleIndoorBikeData,
    handleRawStreamPacket,
    handleStatusEvent,
    handleUnexpectedDisconnect,
    resetRide,
  ]);

  const disconnect = useCallback(async () => {
    expectingDfuDisconnectRef.current = false;
    inFlightCommandsRef.current += 1;
    setBusy(true);
    setError(null);
    try {
      if (recorderRef.current.isRecording) {
        await stopRecording();
      }
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        await client.disconnect();
      }
      clearDeviceState();
      setConnectionState('disconnected');
      setStatusMessage('Disconnected from BLE roller.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightCommandsRef.current = Math.max(0, inFlightCommandsRef.current - 1);
      if (inFlightCommandsRef.current === 0) {
        setBusy(false);
      }
    }
  }, [clearDeviceState, stopRecording]);

  const requireConnectedClient = useCallback((): WebBluetoothFtmsClient => {
    const client = clientRef.current;
    if (!client || !client.connected) {
      throw new Error('BLE FTMS roller is not connected.');
    }
    return client;
  }, []);

  const runCommand = useCallback(
    async (label: string, fn: (client: WebBluetoothFtmsClient) => Promise<void>) => {
      setError(null);
      inFlightCommandsRef.current += 1;
      setBusy(true);
      try {
        const client = requireConnectedClient();
        await fn(client);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(`${label} failed: ${msg}`);
        throw err;
      } finally {
        inFlightCommandsRef.current = Math.max(0, inFlightCommandsRef.current - 1);
        if (inFlightCommandsRef.current === 0) {
          setBusy(false);
        }
      }
    },
    [requireConnectedClient],
  );

  const requestControl = useCallback(async () => {
    await runCommand('Request Control', async (client) => {
      await client.requestControl();
      hasControlRef.current = true;
      setHasControl(true);
      setStatusMessage('BLE FTMS control granted.');
    });
  }, [runCommand]);

  const resetTrainer = useCallback(async () => {
    await runCommand('Reset Trainer', async (client) => {
      await client.reset();
      lastLocalControlWriteMsRef.current = Date.now();
      trainerModeRef.current = 'standard';
      ergTargetWRef.current = null;
      trainerPausedRef.current = false;
      hasControlRef.current = false;
      setTrainerMode('standard');
      setErgTargetW(null);
      setTrainerPaused(false);
      setHasControl(false);
      setStatusMessage('BLE FTMS trainer reset.');
    });
  }, [runCommand]);

  const isNativePauseLocked = () =>
    trainerPausedRef.current &&
    supportsGlobalPause(productInfoRef.current?.swRevision ?? disInfoRef.current?.fwRevision);

  const setBasicResistance = useCallback(
    async (pct: number) => {
      await runCommand(`Basic Resistance ${pct}%`, async (client) => {
        const range = resistanceRangeRef.current;
        const level = scaleTargetResistanceLevel(pct, range);
        const format = resolveTargetResistanceFormat(range);
        await client.setTargetResistance(level, format);
        if (isNativePauseLocked()) return;
        lastLocalControlWriteMsRef.current = Date.now();
        trainerModeRef.current = 'resistance';
        ergTargetWRef.current = null;
        trainerPausedRef.current = false;
        setTrainerMode('resistance');
        setErgTargetW(null);
        setTrainerPaused(false);
        setStatusMessage(`BLE FTMS: Basic Resistance ${pct}%.`);
      });
    },
    [runCommand],
  );

  const setTargetPower = useCallback(
    async (watts: number) => {
      await runCommand(`Target Power ${watts} W`, async (client) => {
        await client.setTargetPower(watts);
        if (isNativePauseLocked()) return;
        lastLocalControlWriteMsRef.current = Date.now();
        if (watts === 0) {
          trainerModeRef.current = 'standard';
          ergTargetWRef.current = null;
          trainerPausedRef.current = false;
          setTrainerMode('standard');
          setErgTargetW(null);
          setTrainerPaused(false);
          setStatusMessage('BLE FTMS: Target Power 0 W (magnet parked).');
        } else {
          trainerModeRef.current = 'erg';
          ergTargetWRef.current = watts;
          trainerPausedRef.current = false;
          setTrainerMode('erg');
          setErgTargetW(watts);
          setTrainerPaused(false);
          setStatusMessage(`BLE FTMS: ERG Target ${watts} W.`);
        }
      });
    },
    [runCommand],
  );

  const setTrackResistance = useCallback(
    async (gradePct: number, crr = 0.004) => {
      await runCommand(`Track Grade ${gradePct}%`, async (client) => {
        const nextParams = mergeTrackIntoSimParams(lastSimParamsRef.current, gradePct, crr);
        await client.setSimulationParams(nextParams);
        if (isNativePauseLocked()) return;
        lastLocalControlWriteMsRef.current = Date.now();
        lastSimParamsRef.current = nextParams;
        trainerModeRef.current = 'simulation';
        ergTargetWRef.current = null;
        trainerPausedRef.current = false;
        setLastSimParams(nextParams);
        setTrainerMode('simulation');
        setErgTargetW(null);
        setTrainerPaused(false);
        setStatusMessage(
          `BLE FTMS: Grade ${gradePct.toFixed(1)}% (Crr ${crr.toFixed(4)}).`,
        );
      });
    },
    [runCommand],
  );

  const setSimulation = useCallback(
    async (opts: BleSimulationCommandOpts) => {
      await runCommand(`Simulation ${opts.gradePct}%`, async (client) => {
        const nextParams = buildBleSimulationParams(opts);
        await client.setSimulationParams(nextParams);
        if (isNativePauseLocked()) return;
        lastLocalControlWriteMsRef.current = Date.now();
        lastSimParamsRef.current = nextParams;
        trainerModeRef.current = 'simulation';
        ergTargetWRef.current = null;
        trainerPausedRef.current = false;
        setLastSimParams(nextParams);
        setTrainerMode('simulation');
        setErgTargetW(null);
        setTrainerPaused(false);
        const draftLabel =
          opts.draftingFactor !== undefined && opts.draftingFactor < 1
            ? `, draft ${opts.draftingFactor.toFixed(2)} → Cw ${nextParams.cw.toFixed(2)}`
            : '';
        setStatusMessage(
          `BLE FTMS: Simulation (${nextParams.gradePct.toFixed(1)}% grade, ${(nextParams.windSpeedMps * 3.6).toFixed(0)} km/h wind${draftLabel}).`,
        );
      });
    },
    [runCommand],
  );

  const startOrResume = useCallback(async () => {
    await runCommand('Start / Resume', async (client) => {
      await client.startOrResume();
      trainerPausedRef.current = false;
      setTrainerPaused(false);
      setStatusMessage('BLE FTMS: Trainer started / resumed.');
    });
  }, [runCommand]);

  const pauseTrainer = useCallback(async () => {
    await runCommand('Pause Trainer', async (client) => {
      await client.stopOrPause('pause');
      trainerPausedRef.current = true;
      setTrainerPaused(true);
      setStatusMessage('BLE FTMS: Trainer paused.');
    });
  }, [runCommand]);

  const stopTrainer = useCallback(async () => {
    await runCommand('Stop Trainer', async (client) => {
      await client.stopOrPause('stop');
      lastLocalControlWriteMsRef.current = Date.now();
      trainerModeRef.current = 'standard';
      ergTargetWRef.current = null;
      trainerPausedRef.current = false;
      setTrainerMode('standard');
      setErgTargetW(null);
      setTrainerPaused(false);
      setStatusMessage('BLE FTMS: Trainer stopped.');
    });
  }, [runCommand]);

  const setWheelCircumference = useCallback(
    async (mm: number) => {
      await runCommand(`Wheel Circumference ${mm} mm`, async (client) => {
        await client.setWheelCircumference(mm);
        wheelCircumferenceMmRef.current = mm;
        setWheelCircumferenceMm(mm);
        setStatusMessage(`BLE FTMS: Wheel circumference saved (${mm} mm).`);
      });
    },
    [runCommand],
  );

  // --- Phase 10C / 10D: Spin-Down & IRT Admin Service actions ---

  const requestAdminDataPage = useCallback(
    async (pageId: number, label: string) => {
      await runCommand(label, async (client) => {
        await client.requestAdminPage(pageId);
      });
    },
    [runCommand],
  );

  const requestFecSettings = useCallback(
    () => requestAdminDataPage(AntPage.IRT_SETTINGS, 'Read IRT Settings (0xF2)'),
    [requestAdminDataPage],
  );

  const requestFecUserConfig = useCallback(
    () => requestAdminDataPage(AntPage.USER_CONFIGURATION, 'Read User Config (0x37)'),
    [requestAdminDataPage],
  );

  const requestFecPowerAdjust = useCallback(
    () => requestAdminDataPage(AntPage.IRT_POWER_ADJUST, 'Read Power Adjust (0xF3)'),
    [requestAdminDataPage],
  );

  const requestFecMagCal = useCallback(
    () => requestAdminDataPage(AntPage.IRT_MAG_CAL, 'Read Mag Cal (0xF5)'),
    [requestAdminDataPage],
  );

  const requestBootDiagnostics = useCallback(
    () => requestAdminDataPage(AntPage.IRT_DIAGNOSTICS, 'Read Boot Diagnostics (0xF4)'),
    [requestAdminDataPage],
  );

  const readAllCalibration = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !client.connected || !adminSupportedRef.current || readingCalRef.current) {
      return;
    }
    readingCalRef.current = true;
    inFlightCommandsRef.current += 1;
    setError(null);
    setBusy(true);
    setStatusMessage('Reading device info & calibration via BLE…');
    try {
      try {
        const refreshed = await client.refreshDisInfo();
        if (clientRef.current !== client || !client.connected) return;
        disInfoRef.current = refreshed;
        setDisInfo(refreshed);
        const prod = mapDisToProductInfo(refreshed);
        const mfg = mapDisToManufacturerInfo(refreshed);
        if (prod) {
          productInfoRef.current = prod;
          setProductInfo(prod);
        }
        if (mfg) {
          manufacturerInfoRef.current = mfg;
          setManufacturerInfo(mfg);
        }
      } catch {
        // DIS refresh failures are non-fatal
      }
      const pages = [
        AntPage.BATTERY_STATUS,
        AntPage.IRT_SETTINGS,
        AntPage.USER_CONFIGURATION,
        AntPage.IRT_POWER_ADJUST,
        AntPage.IRT_DIAGNOSTICS,
        AntPage.IRT_MAG_CAL,
      ];
      for (const pageId of pages) {
        if (clientRef.current !== client || !client.connected) return;
        try {
          await client.requestAdminPage(pageId);
        } catch {
          // Ignore unsupported pages on partial firmware
        }
      }
      if (clientRef.current === client) {
        setStatusMessage('Finished calibration readout.');
      }
    } finally {
      readingCalRef.current = false;
      inFlightCommandsRef.current = Math.max(0, inFlightCommandsRef.current - 1);
      if (inFlightCommandsRef.current === 0) {
        setBusy(false);
      }
    }
  }, []);

  const moveServo = useCallback(
    async (position: number) => {
      await runCommand(`Set Servo ${position}`, async (client) => {
        await executeBleMoveServoSteps({
          position,
          currentResistanceMode: latestExtraRef.current?.resistanceMode,
          magnetType: fecMagCalRef.current?.magnetType ?? 'large',
          resistanceRange: resistanceRangeRef.current,
          hasControl: hasControlRef.current,
          requestControl: async () => {
            await client.requestControl();
            hasControlRef.current = true;
            setHasControl(true);
          },
          setTargetResistance: (level, format) => client.setTargetResistance(level, format),
          sendAdminPage: (payload) => client.sendAdminPage(payload),
        });
        lastLocalControlWriteMsRef.current = Date.now();
        setStatusMessage(`BLE Admin: Set Servo ${position}.`);
      });
    },
    [runCommand],
  );

  const writeFecSettings = useCallback(
    async (opts: {
      drag?: number;
      rr?: number;
      servoOffset?: number;
      settingsFlags?: number;
      persist: boolean;
    }) => {
      await runCommand('Write IRT Settings (0xF2)', async (client) => {
        assertCanWriteServoOffset(opts.servoOffset, productInfoRef.current?.swRevision);
        const payload = encodeFecWriteIrtSettings({
          ...opts,
          settingsFlags: opts.settingsFlags ?? fecSettingsRef.current?.settingsFlags ?? 0x00,
        });
        await client.sendAdminPage(payload);
        await client.requestAdminPage(AntPage.IRT_SETTINGS).catch(() => {});
        setStatusMessage('BLE Admin: Saved IRT Settings (0xF2).');
      });
    },
    [runCommand],
  );

  const writeFecUserConfig = useCallback(
    async (opts: { userWeightKg?: number; bikeWeightKg?: number; wheelSizeMm?: number }) => {
      await runCommand('Write User Config (0x37)', async (client) => {
        const payload = encodeFecWriteUserConfig(opts);
        await client.sendAdminPage(payload);
        await client.requestAdminPage(AntPage.USER_CONFIGURATION).catch(() => {});
        setStatusMessage('BLE Admin: Saved User Config (0x37).');
      });
    },
    [runCommand],
  );

  const writeFecPowerAdjust = useCallback(
    async (opts: {
      powerMeterId: number;
      adjustSeconds: number;
      averageSeconds: number;
      servoSmoothingSteps: number;
      minAdjustSpeedMps: number;
      persist: boolean;
    }) => {
      await runCommand(`Write Power Adjust (0xF3, PM=${opts.powerMeterId})`, async (client) => {
        const payload = encodeFecWritePowerAdjust(opts);
        await client.sendAdminPage(payload);
        let readbackOk = true;
        await client.requestAdminPage(AntPage.IRT_POWER_ADJUST).catch(() => {
          readbackOk = false;
        });
        const baseMsg = opts.persist
          ? 'BLE Admin: Saved Power Adjust (0xF3).'
          : 'BLE Admin: Updated Power Adjust (0xF3, RAM only).';
        setStatusMessage(
          readbackOk ? baseMsg : `${baseMsg} Readback failed — select Read All to verify.`,
        );
      });
    },
    [runCommand],
  );

  const writeFecGapOffset = useCallback(
    async (gapOffset: number) => {
      await runCommand(`Write Magnet Gap Offset (${gapOffset} × 0.1%)`, async (client) => {
        const payload = encodeFecWriteGapOffset(gapOffset);
        await client.sendAdminPage(payload);
        await client.requestAdminPage(AntPage.IRT_MAG_CAL).catch(() => {});
        setStatusMessage('BLE Admin: Saved Magnet Gap Offset (0xF5).');
      });
    },
    [runCommand],
  );

  const writeFecMagnetType = useCallback(
    async (magnetType: MagnetType) => {
      const label = magnetType === 'small' ? 'Small 17 mm' : 'Large 30 mm';
      await runCommand(`Write Magnet Type (${label})`, async (client) => {
        const payload = encodeFecWriteMagnetType(magnetType);
        await client.sendAdminPage(payload);
        await client.requestAdminPage(AntPage.IRT_MAG_CAL).catch(() => {});
        setStatusMessage(`BLE Admin: Saved Magnet Type (${label}, 0xF5).`);
      });
    },
    [runCommand],
  );

  const writeFecAntChannels = useCallback(
    async (opts: AntChannelConfig) => {
      const speedLabel = opts.bikeSpeedEnabled ? 'On' : 'Off';
      const remoteLabel = opts.remoteCtrlEnabled ? 'On' : 'Off';
      await runCommand(
        `Write ANT+ Channels (Speed=${speedLabel}, Remote=${remoteLabel})`,
        async (client) => {
          await executeBleWriteAntChannels({
            config: opts,
            swRevision: productInfoRef.current?.swRevision,
            sendAdminPage: (payload) => client.sendAdminPage(payload),
            requestAdminPage: (pageId) => client.requestAdminPage(pageId),
          });
          setStatusMessage(
            `BLE Admin: Saved ANT+ Channels (Speed=${speedLabel}, Remote=${remoteLabel}, 0xF2).`,
          );
        },
      );
    },
    [runCommand],
  );

  const writeFecBleCps = useCallback(
    async (enabled: boolean) => {
      const label = enabled ? 'On' : 'Off';
      await runCommand(`Write BLE CPS (0x1818=${label})`, async (client) => {
        await executeBleWriteBleCps({
          enabled,
          swRevision: productInfoRef.current?.swRevision,
          sendAdminPage: (payload) => client.sendAdminPage(payload),
          requestAdminPage: (pageId) => client.requestAdminPage(pageId),
        });
        setStatusMessage(`BLE Admin: Saved BLE CPS 0x1818 (${label}, 0xF2).`);
      });
    },
    [runCommand],
  );

  const writeAntErgDiag = useCallback(
    async (enabled: boolean) => {
      const label = enabled ? 'On' : 'Off';
      await runCommand(`Write ANT+ ERG Diagnostics (0xF6/0xF7=${label})`, async (client) => {
        await executeBleWriteAntErgDiag({
          enabled,
          sendAdminPage: (payload) => client.sendAdminPage(payload),
          requestAdminPage: (pageId) => client.requestAdminPage(pageId),
        });
        setStatusMessage(`BLE Admin: Saved ANT+ ERG Diagnostics (${label}, 0xF2).`);
      });
    },
    [runCommand],
  );

  const setRawStream = useCallback(
    async (config: RawStreamConfig, opts?: SetRawStreamOptions) => {
      const label = formatRawStreamLabel(config);
      if (opts?.silent) {
        const client = clientRef.current;
        if (!client || !client.connected || !adminSupportedRef.current) return;
        await runBleSetRawStream({
          config,
          silent: true,
          sendAdminPage: (payload) => client.sendAdminPage(payload),
          onSuccess: (nextCfg) => {
            setRawStreamConfig(nextCfg);
          },
          onError: () => {},
          onUnsupported: opts.onUnsupported,
        });
        return;
      }

      await runCommand(`Set Raw Stream (${label})`, async (client) => {
        try {
          await executeBleSetRawStream({
            config,
            sendAdminPage: (payload) => client.sendAdminPage(payload),
          });
        } catch (err) {
          if (isUnsupportedAdminError(err)) {
            opts?.onUnsupported?.();
          }
          throw err;
        }
        setRawStreamConfig({ ticks: config.ticks, accel: config.accel });
        setStatusMessage(`BLE Admin: Raw capture stream → ${label}.`);
      });
    },
    [runCommand],
  );

  const startMagOffSpinDown = useCallback(
    async (opts?: { skipWarmup?: boolean }) => {
      const skipWarmup = Boolean(opts?.skipWarmup);
      clearSpinDownRefreshTimers();
      spinDownModeRef.current = 'mag_off';
      setSpinDownMode('mag_off');
      spinDownProgressRef.current = null;
      setSpinDownProgress(null);
      spinDownResponseRef.current = null;
      setSpinDownResponse(null);
      spinDownRespHandledRef.current = false;
      const prevRr = fecSettingsRef.current?.rr ?? null;
      spinDownPreviousRrRef.current = prevRr;
      setSpinDownPreviousRr(prevRr);
      spinDownPreviousKGapRef.current = null;
      setSpinDownPreviousKGap(null);
      expectingSpinDownAbortRef.current = false;
      ftmsSpinDownStartedLocallyRef.current = !adminSupportedRef.current;
      ftmsSpinDownStageRef.current = 'idle';
      spinDownTargetSpeedRangeKmhRef.current = null;
      setSpinDownTargetSpeedRangeKmh(null);
      setFtmsSpinDownStage('idle');
      setSpinDownRefreshingSettings(false);
      spinDownRequestedRef.current = true;
      setSpinDownRequested(true);

      try {
        await runCommand('Start Mag-OFF Spin-Down', async (client) => {
          if (adminSupportedRef.current) {
            const { payload } = buildMagOffSpinDownPayload(skipWarmup);
            await client.sendAdminPage(payload);
            setRawStreamConfig((prev) => resolveRawStreamConfigOnCalibration(prev, true));
            trainerPausedRef.current = false;
            setTrainerPaused(false);
            recorderRef.current.recordMarker('spindown_start', {
              mode: 'mag_off',
              transport: 'ble_admin',
              skipWarmup,
            });
            setStatusMessage('BLE Admin: Mag-OFF spin-down calibration started.');
          } else {
            if (skipWarmup) {
              throw new Error('Skip warmup requires ANT+ USB or IRT Admin BLE.');
            }
            const rsp = await client.startSpinDown();
            setRawStreamConfig((prev) => resolveRawStreamConfigOnCalibration(prev, true));
            trainerPausedRef.current = false;
            setTrainerPaused(false);
            if (
              rsp.targetSpeedLowKmh !== undefined &&
              rsp.targetSpeedHighKmh !== undefined
            ) {
              const range = {
                low: rsp.targetSpeedLowKmh,
                high: rsp.targetSpeedHighKmh,
              };
              spinDownTargetSpeedRangeKmhRef.current = range;
              setSpinDownTargetSpeedRangeKmh(range);
            }
            if (ftmsSpinDownStageRef.current === 'idle') {
              ftmsSpinDownStageRef.current = 'starting';
              setFtmsSpinDownStage('starting');
            }
            recorderRef.current.recordMarker('spindown_start', {
              mode: 'mag_off',
              transport: 'ftms',
              skipWarmup: false,
            });
            setStatusMessage('BLE FTMS: Mag-OFF spin-down calibration started.');
          }
        });
      } catch (err) {
        spinDownRequestedRef.current = false;
        setSpinDownRequested(false);
        spinDownModeRef.current = null;
        setSpinDownMode(null);
        spinDownPreviousRrRef.current = null;
        setSpinDownPreviousRr(null);
        ftmsSpinDownStartedLocallyRef.current = false;
        ftmsSpinDownStageRef.current = 'idle';
        spinDownTargetSpeedRangeKmhRef.current = null;
        setSpinDownTargetSpeedRangeKmh(null);
        setFtmsSpinDownStage('idle');
        throw err;
      }
    },
    [clearSpinDownRefreshTimers, runCommand],
  );

  const startMagOnKGapSpinDown = useCallback(
    async (opts?: { skipWarmup?: boolean }) => {
      const skipWarmup = Boolean(opts?.skipWarmup);
      clearSpinDownRefreshTimers();
      spinDownModeRef.current = 'mag_on';
      setSpinDownMode('mag_on');
      spinDownProgressRef.current = null;
      setSpinDownProgress(null);
      spinDownResponseRef.current = null;
      setSpinDownResponse(null);
      spinDownRespHandledRef.current = false;
      spinDownPreviousRrRef.current = null;
      setSpinDownPreviousRr(null);
      const prevKGap = fecMagCalRef.current?.kGap ?? null;
      spinDownPreviousKGapRef.current = prevKGap;
      setSpinDownPreviousKGap(prevKGap);
      setSpinDownTargetSpeedRangeKmh(null);
      setSpinDownRefreshingSettings(false);
      spinDownRequestedRef.current = true;
      setSpinDownRequested(true);

      try {
        await runCommand('Start Mag-ON k_gap Spin-Down', async (client) => {
          if (!adminSupportedRef.current) {
            throw new Error('Mag-ON k_gap calibration requires ANT+ USB or IRT Admin BLE.');
          }
          const payload = encodeIrtCalibrationCommand(IrtCalibrationMode.MAG_ON_KGAP, {
            skipWarmup,
          });
          await client.sendAdminPage(payload);
          setRawStreamConfig((prev) => resolveRawStreamConfigOnCalibration(prev, true));
          trainerPausedRef.current = false;
          setTrainerPaused(false);
          recorderRef.current.recordMarker('spindown_start', {
            mode: 'mag_on',
            transport: 'ble_admin',
            skipWarmup,
          });
          setStatusMessage('BLE Admin: Mag-ON k_gap spin-down calibration started.');
        });
      } catch (err) {
        spinDownRequestedRef.current = false;
        setSpinDownRequested(false);
        spinDownModeRef.current = null;
        setSpinDownMode(null);
        spinDownPreviousKGapRef.current = null;
        setSpinDownPreviousKGap(null);
        throw err;
      }
    },
    [clearSpinDownRefreshTimers, runCommand],
  );

  const abortSpinDown = useCallback(async () => {
    const isPlainFtms = !adminSupportedRef.current;
    if (isPlainFtms) {
      expectingSpinDownAbortRef.current = true;
    }
    try {
      await runCommand('Abort Spin-Down', async (client) => {
        if (adminSupportedRef.current) {
          await client.sendAdminPage(encodeIrtCalibrationCommand(IrtCalibrationMode.ABORT));
        } else {
          await client.abortSpinDown();
        }
        spinDownRequestedRef.current = false;
        setSpinDownRequested(false);
        if (isPlainFtms) {
          ftmsSpinDownStartedLocallyRef.current = false;
          ftmsSpinDownStageRef.current = 'idle';
          spinDownTargetSpeedRangeKmhRef.current = null;
          spinDownResponseRef.current = null;
          setFtmsSpinDownStage('idle');
          setSpinDownTargetSpeedRangeKmh(null);
          setSpinDownResponse(null);
        }
        if (spinDownProgressRef.current === null) {
          spinDownModeRef.current = null;
          setSpinDownMode(null);
          spinDownPreviousRrRef.current = null;
          setSpinDownPreviousRr(null);
          spinDownPreviousKGapRef.current = null;
          setSpinDownPreviousKGap(null);
        }
        recorderRef.current.recordMarker('spindown_abort', {
          transport: adminSupportedRef.current ? 'ble_admin' : 'ftms',
        });
        setStatusMessage('Spin-down calibration aborted.');
      });
    } catch (err) {
      if (isPlainFtms) {
        expectingSpinDownAbortRef.current = false;
      }
      throw err;
    }
  }, [runCommand]);

  const clearSpinDownResult = useCallback(() => {
    resetSpinDownState();
  }, [resetSpinDownState]);

  const blinkLed = useCallback(async () => {
    await runCommand('Blink LED', async (client) => {
      await client.sendAdminPage(encodeBlinkLed());
      setStatusMessage('BLE Admin: Blink LED command sent.');
    });
  }, [runCommand]);

  const toggleBgScanning = useCallback(async () => {
    await runCommand('Toggle PM Background Scan', async (client) => {
      await client.sendAdminPage(encodeToggleBgScan());
      setStatusMessage(
        'PM background scan toggle sent (logs discovered IDs to UART/RTT).',
      );
    });
  }, [runCommand]);

  const toggleBatteryCharger = useCallback(async () => {
    await runCommand('Toggle Battery Charger', async (client) => {
      await client.sendAdminPage(encodeToggleCharger());
      setStatusMessage(
        'Charger toggle sent (blind toggle — no-op without battery charger hardware).',
      );
    });
  }, [runCommand]);

  const putDeviceToSleep = useCallback(async () => {
    inFlightCommandsRef.current += 1;
    setError(null);
    setBusy(true);
    try {
      const client = requireConnectedClient();
      try {
        await client.sendAdminPage(encodeDeviceSleep());
      } catch (err) {
        if (!isExpectedSleepDisconnectError(err)) {
          const msg = err instanceof Error ? err.message : String(err);
          setError(`Put Device to Sleep failed: ${msg}`);
          throw err;
        }
      }
      clientRef.current = null;
      await client.disconnect().catch(() => {});
      clearDeviceState();
      setConnectionState('disconnected');
      setStatusMessage(
        'Sleep command sent — roller powering down (press board button to wake).',
      );
    } finally {
      inFlightCommandsRef.current = Math.max(0, inFlightCommandsRef.current - 1);
      if (inFlightCommandsRef.current === 0) {
        setBusy(false);
      }
    }
  }, [clearDeviceState, requireConnectedClient]);

  const enterDfu = useCallback(async () => {
    expectingDfuDisconnectRef.current = true;
    try {
      await runCommand('Enter DFU Mode', async (client) => {
        await client.sendAdminPage(encodeSetDfuMode(), { tolerateDisconnect: true });
        setStatusMessage(
          'DFU reboot command sent — roller entering BLE DFU bootloader mode.',
        );
      });
    } catch (err) {
      expectingDfuDisconnectRef.current = false;
      throw err;
    }
  }, [runCommand]);

  const restoreSettingsBackup = useCallback(
    async (backup: IrtSettingsBackup, persist: boolean) => {
      const client = clientRef.current;
      if (!client || !client.connected || !adminSupportedRef.current) {
        throw new Error('Connect to a roller with IRT Admin BLE before restoring settings.');
      }

      inFlightCommandsRef.current += 1;
      setError(null);
      setBusy(true);
      setStatusMessage('Restoring settings from backup…');

      try {
        const plan = planSettingsBackupRestore(
          backup,
          persist,
          fecSettingsRef.current?.settingsFlags ?? 0x00,
          productInfoRef.current?.swRevision,
        );

        for (const step of plan.steps) {
          await client.sendAdminPage(step.payload);
        }

        const status = formatBackupRestoreStatus(plan);
        if (plan.steps.length === 0) {
          if (status) {
            setStatusMessage(status);
            return;
          }
          throw new Error('No applicable settings found in backup file.');
        }

        setStatusMessage(status ?? 'Restored settings.');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setError(`Restore failed: ${msg}`);
        return;
      } finally {
        inFlightCommandsRef.current = Math.max(0, inFlightCommandsRef.current - 1);
        if (inFlightCommandsRef.current === 0) {
          setBusy(false);
        }
      }

      await readAllCalibration();
    },
    [readAllCalibration],
  );

  const clearLogs = useCallback(() => setGattLogs([]), []);

  const spinDownStage: SpinDownUiStage = adminSupported
    ? deriveSpinDownUiStage({
        requested: spinDownRequested,
        progress: spinDownProgress,
        response: spinDownResponse,
      })
    : ftmsSpinDownStage !== 'idle'
      ? ftmsSpinDownStage
      : spinDownRequested
        ? 'starting'
        : 'idle';

  return {
    webBleSupported,
    connectionState,
    deviceName,
    deviceId,
    ftmsSupported,
    cpsSupported,
    adminSupported,
    hasControl,
    trainerPaused,
    trainerMode,
    ergTargetW,
    lastSimParams,
    wheelCircumferenceMm,
    features,
    resistanceRange,
    powerRange,
    disInfo,
    productInfo,
    manufacturerInfo,
    extraInfo,
    batteryStatus,
    fecSettings,
    fecUserConfig,
    fecPowerAdjust,
    fecMagCal,
    bootDiagnostics,
    ergDiagF6,
    ergDiagF7,
    rawStreamConfig,
    rebootDetectedInSession,
    spinDownStage,
    spinDownMode,
    spinDownProgress,
    spinDownResponse,
    spinDownRefreshingSettings,
    spinDownPreviousRr,
    spinDownPreviousKGap,
    spinDownTargetSpeedRangeKmh,
    warmupTicks,
    telemetry,
    rideSamples,
    rideStats,
    resetRide,
    gattLogs,
    logPaused,
    setLogPaused,
    clearLogs,
    recording,
    recordingMode,
    recordingFilename,
    recordedPacketCount,
    fileSystemSaveSupported,
    startRecording,
    stopRecording,
    recordMarker,
    subscribeRawLogLine,
    getSessionMetadata,
    setRideMetadata,
    recordExternalBleEvent,
    setExternalPowerMeter,
    setExternalPowerMeterPower,
    statusMessage,
    error,
    busy,
    connect,
    disconnect,
    requestControl,
    resetTrainer,
    setBasicResistance,
    setTargetPower,
    setTrackResistance,
    setSimulation,
    startOrResume,
    pauseTrainer,
    stopTrainer,
    setWheelCircumference,
    requestFecSettings,
    requestFecUserConfig,
    requestFecPowerAdjust,
    requestFecMagCal,
    requestBootDiagnostics,
    readAllCalibration,
    moveServo,
    writeFecSettings,
    writeFecUserConfig,
    writeFecPowerAdjust,
    writeFecGapOffset,
    writeFecMagnetType,
    writeFecAntChannels,
    writeFecBleCps,
    writeAntErgDiag,
    setRawStream,
    setRawStreamListener,
    startMagOffSpinDown,
    startMagOnKGapSpinDown,
    abortSpinDown,
    clearSpinDownResult,
    blinkLed,
    toggleBgScanning,
    toggleBatteryCharger,
    putDeviceToSleep,
    enterDfu,
    restoreSettingsBackup,
  };
}
