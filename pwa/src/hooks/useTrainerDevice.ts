import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AntChannelConfig,
  DeviceType,
  FecFeState,
  RawStreamConfig,
  SERVO_LIMITS,
  TrainerMode,
  resistanceModeToTrainerMode,
  supportsGlobalPause,
  supportsStandardWindSpeed,
} from '../ant/irtProtocol';
import { ActiveDevice, DeviceConnectionState, useAntDevice } from './useAntDevice';
import { SetRawStreamOptions, useBleFtmsDevice } from './useBleFtmsDevice';
import { useBlePowerMeter } from './useBlePowerMeter';
import { MagnetType } from '../model/magnetServoModel';
import { RideMetadata } from '../ant/rideMetadata';

export type TransportMode = 'ant' | 'ble';

export const TRANSPORT_STORAGE_KEY = 'irt-transport-mode';

const BLE_DFU_RELEASE_DELAY_MS = 300;
const SWITCH_TOAST_DURATION_MS = 4000;

export type PausedResistanceSnapshot =
  | { mode: 'erg'; watts: number }
  | {
      mode: 'simulation';
      gradePct: number;
      crr?: number;
      windCoeffKgPerM?: number;
      windSpeedKmh?: number;
      draftingFactor?: number;
    }
  | { mode: 'resistance'; basicPct: number }
  | { mode: 'standard'; servoPos: number };

/**
 * Determine the best mode/target snapshot to restore after a park-and-restore Pause.
 * Prefers the last command sent from this session; otherwise falls back to live telemetry.
 */
export function resolvePauseSnapshot(params: {
  lastCommanded: PausedResistanceSnapshot | null;
  trainerMode: TrainerMode | null;
  ergTargetW: number | null;
  servoPosition?: number | null;
  resistancePct?: number | null;
}): PausedResistanceSnapshot | null {
  if (params.lastCommanded) {
    return params.lastCommanded;
  }
  if (params.trainerMode === 'erg' && params.ergTargetW !== null && params.ergTargetW > 0) {
    return { mode: 'erg', watts: Math.round(params.ergTargetW) };
  }
  if (
    params.servoPosition !== undefined &&
    params.servoPosition !== null &&
    params.servoPosition < SERVO_LIMITS.PARKED_OFF
  ) {
    return { mode: 'standard', servoPos: Math.round(params.servoPosition) };
  }
  if (
    params.resistancePct !== undefined &&
    params.resistancePct !== null &&
    params.resistancePct > 0
  ) {
    return { mode: 'resistance', basicPct: params.resistancePct };
  }
  return null;
}

export async function restorePausedSnapshot(
  snapshot: PausedResistanceSnapshot | null,
  senders: {
    setTargetPower: (watts: number) => Promise<void>;
    setTrackResistance: (gradePct: number, crr?: number) => Promise<void>;
    setSimulation: (opts: {
      gradePct: number;
      crr?: number;
      windCoeffKgPerM?: number;
      windSpeedKmh?: number;
      draftingFactor?: number;
    }) => Promise<void>;
    setBasicResistance: (pct: number) => Promise<void>;
    moveServo: (pos: number) => Promise<void>;
    canMoveServo: boolean;
  },
): Promise<void> {
  if (!snapshot) return;
  switch (snapshot.mode) {
    case 'erg':
      await senders.setTargetPower(snapshot.watts);
      return;
    case 'simulation':
      if (
        snapshot.windCoeffKgPerM !== undefined ||
        snapshot.windSpeedKmh !== undefined ||
        snapshot.draftingFactor !== undefined
      ) {
        await senders.setSimulation({
          gradePct: snapshot.gradePct,
          ...(snapshot.crr !== undefined ? { crr: snapshot.crr } : {}),
          ...(snapshot.windCoeffKgPerM !== undefined
            ? { windCoeffKgPerM: snapshot.windCoeffKgPerM }
            : {}),
          ...(snapshot.windSpeedKmh !== undefined ? { windSpeedKmh: snapshot.windSpeedKmh } : {}),
          ...(snapshot.draftingFactor !== undefined
            ? { draftingFactor: snapshot.draftingFactor }
            : {}),
        });
      } else {
        await senders.setTrackResistance(snapshot.gradePct, snapshot.crr);
      }
      return;
    case 'resistance':
      await senders.setBasicResistance(snapshot.basicPct);
      return;
    case 'standard':
      if (senders.canMoveServo) {
        await senders.moveServo(snapshot.servoPos);
      }
      return;
  }
}

export const ANT_PAUSE_SYNC_GUARD_MS = 2_000;

export function initSawAntPausedFeState(feState?: number): boolean {
  return feState === FecFeState.FINISHED_PAUSED;
}

/**
 * Reconcile PWA pause state from incoming ANT+ Page 0x10 `feState` / `speedMps` on FW >= 2.9.0.
 * - `FE_FINISHED_PAUSED` (4) while moving (`speedMps > 1.0`) latches paused state (e.g. remote Middle press).
 * - `FE_READY` (2) or `FE_IN_USE` (3) clears paused state once firmware has either previously confirmed
 *   `FE_FINISHED_PAUSED` or the post-command guard window has elapsed (e.g. remote 2nd press Resume).
 */
export function reconcileAntPauseFromTelemetry(opts: {
  feState?: number;
  speedMps?: number;
  currentPwaPaused: boolean;
  sawPausedFeState: boolean;
  nowMs: number;
  lastAntPauseCmdMs: number;
}): { pwaPaused: boolean; sawPausedFeState: boolean } {
  if (opts.feState === FecFeState.FINISHED_PAUSED) {
    if ((opts.speedMps ?? 0) > 1.0 || opts.currentPwaPaused) {
      return { pwaPaused: true, sawPausedFeState: true };
    }
    return { pwaPaused: false, sawPausedFeState: false };
  }

  if (opts.feState === FecFeState.READY || opts.feState === FecFeState.IN_USE) {
    if (!opts.currentPwaPaused) {
      return { pwaPaused: false, sawPausedFeState: false };
    }
    if (opts.sawPausedFeState || opts.nowMs - opts.lastAntPauseCmdMs >= ANT_PAUSE_SYNC_GUARD_MS) {
      return { pwaPaused: false, sawPausedFeState: false };
    }
    return { pwaPaused: true, sawPausedFeState: false };
  }

  return { pwaPaused: opts.currentPwaPaused, sawPausedFeState: opts.sawPausedFeState };
}

export function resolveEffectiveTrainerPaused(opts: {
  isBle: boolean;
  supportsNativePause: boolean;
  pwaPaused: boolean;
  bleTrainerPaused: boolean;
  antFeState?: number;
  antSpeedMps?: number;
}): boolean {
  if (opts.isBle) {
    return opts.supportsNativePause
      ? opts.bleTrainerPaused
      : opts.pwaPaused || opts.bleTrainerPaused;
  }
  const antTelemetryPaused =
    opts.supportsNativePause &&
    opts.antFeState === FecFeState.FINISHED_PAUSED &&
    (opts.antSpeedMps ?? 0) > 1.0;
  return opts.pwaPaused || antTelemetryPaused;
}

export function shouldClearPauseOnResistanceCommand(opts: {
  supportsNativePause: boolean;
  trainerPaused: boolean;
}): boolean {
  return !(opts.supportsNativePause && opts.trainerPaused);
}

export async function executePauseTrainer(opts: {
  isBle: boolean;
  supportsNativePause: boolean;
  blePause: () => Promise<void>;
  antPause: () => Promise<void>;
  rawSetBasicResistance: (pct: number) => Promise<void>;
  resolveSnapshot: () => PausedResistanceSnapshot | null;
  setPausedSnapshot: (snap: PausedResistanceSnapshot | null) => void;
  setPwaPaused: (paused: boolean) => void;
  onAntNativePaused?: () => void;
}): Promise<void> {
  if (opts.supportsNativePause) {
    if (opts.isBle) {
      await opts.blePause();
      return;
    }
    await opts.antPause();
    opts.onAntNativePaused?.();
    opts.setPwaPaused(true);
    return;
  }

  const snap = opts.resolveSnapshot();
  opts.setPausedSnapshot(snap);
  opts.setPwaPaused(true);
  // Park immediately to 2000 (MAGNET_POSITION_OFF) and stop ERG/SIM 5 s adjust timer on legacy FW (< 2.9.0).
  await opts.rawSetBasicResistance(0);
}

export async function executeStartOrResume(opts: {
  isBle: boolean;
  supportsNativePause: boolean;
  bleTrainerPaused: boolean;
  bleStartOrResume: () => Promise<void>;
  antResume: () => Promise<void>;
  takePausedSnapshot: () => PausedResistanceSnapshot | null;
  setPwaPaused: (paused: boolean) => void;
  onAntNativeResumed?: () => void;
  restoreSnapshot: (snap: PausedResistanceSnapshot | null) => Promise<void>;
}): Promise<void> {
  if (opts.supportsNativePause) {
    if (opts.isBle) {
      opts.setPwaPaused(false);
      await opts.bleStartOrResume();
      return;
    }
    await opts.antResume();
    opts.onAntNativeResumed?.();
    opts.setPwaPaused(false);
    return;
  }

  const snap = opts.takePausedSnapshot();
  opts.setPwaPaused(false);
  if (opts.isBle && opts.bleTrainerPaused) {
    await opts.bleStartOrResume();
  }
  await opts.restoreSnapshot(snap);
}

export async function executeStopTrainer(opts: {
  isBle: boolean;
  supportsNativePause: boolean;
  isPaused: boolean;
  bleStop: () => Promise<void>;
  antResume: () => Promise<void>;
  rawSetBasicResistance: (pct: number) => Promise<void>;
  clearLocalState: () => void;
}): Promise<void> {
  opts.clearLocalState();
  if (opts.isBle) {
    await opts.bleStop();
    return;
  }
  if (opts.supportsNativePause && opts.isPaused) {
    await opts.antResume();
  }
  await opts.rawSetBasicResistance(0);
}

export async function executeStartSpinDown(opts: {
  clearPauseState: () => void;
  startSpinDown: (spinDownOpts?: { skipWarmup?: boolean }) => Promise<void>;
  spinDownOpts?: { skipWarmup?: boolean };
}): Promise<void> {
  opts.clearPauseState();
  await opts.startSpinDown(opts.spinDownOpts);
}

export interface TrainerCapabilities {
  canControlErg: boolean;
  canControlSim: boolean;
  canControlWind: boolean;
  canControlDrafting: boolean;
  canControlBasicResistance: boolean;
  canControlPauseResume: boolean;
  supportsNativePause: boolean;
  canSetWheelCircumference: boolean;
  canMoveServo: boolean;
  hasExtraInfo: boolean;
  canSpinDown: boolean;
  canSpinDownMagOn: boolean;
  canSkipWarmup: boolean;
  canReadWriteSettings: boolean;
  canReadBootDiag: boolean;
  canPowerControl: boolean;
  canTriggerDfuOverTransport: boolean;
  canStreamRaw: boolean;
}

/**
 * Resolve initial transport mode on app boot:
 * 1. Honor saved preference if valid and supported by the current browser.
 * 2. Fall back to BLE FTMS when WebUSB is unavailable and Web Bluetooth is available.
 * 3. Default to ANT+ USB otherwise.
 */
export function resolveInitialTransportMode(opts: {
  saved: string | null;
  webUsbSupported: boolean;
  webBleSupported: boolean;
}): TransportMode {
  if (opts.saved === 'ant' && opts.webUsbSupported) return 'ant';
  if (opts.saved === 'ble' && opts.webBleSupported) return 'ble';
  if (!opts.webUsbSupported && opts.webBleSupported) return 'ble';
  return 'ant';
}

/**
 * Derive explicit UI & control capability flags for the active transport and firmware.
 */
export function deriveTrainerCapabilities(opts: {
  mode: TransportMode;
  bleFtmsSupported: boolean;
  bleAdminSupported?: boolean;
  bleSpinDownSupported?: boolean;
  bleHasControl?: boolean;
  swRevision?: string;
}): TrainerCapabilities {
  if (opts.mode === 'ant') {
    const windSupported = supportsStandardWindSpeed(opts.swRevision);
    const nativePauseSupported = supportsGlobalPause(opts.swRevision);
    return {
      canControlErg: true,
      canControlSim: true,
      canControlWind: windSupported,
      canControlDrafting: windSupported,
      canControlBasicResistance: true,
      canControlPauseResume: true,
      supportsNativePause: nativePauseSupported,
      canSetWheelCircumference: true,
      canMoveServo: true,
      hasExtraInfo: true,
      canSpinDown: true,
      canSpinDownMagOn: true,
      canSkipWarmup: true,
      canReadWriteSettings: true,
      canReadBootDiag: true,
      canPowerControl: true,
      canTriggerDfuOverTransport: true,
      canStreamRaw: false,
    };
  }

  const ftms = opts.bleFtmsSupported;
  const admin = Boolean(opts.bleAdminSupported);
  const hasFtmsControl = opts.bleHasControl ?? false;
  const ftmsSpinDown = ftms && Boolean(opts.bleSpinDownSupported) && hasFtmsControl;
  return {
    canControlErg: ftms,
    canControlSim: ftms,
    canControlWind: ftms,
    canControlDrafting: ftms,
    canControlBasicResistance: ftms,
    canControlPauseResume: ftms,
    supportsNativePause: ftms && supportsGlobalPause(opts.swRevision),
    canSetWheelCircumference: ftms,
    canMoveServo: admin,
    hasExtraInfo: admin,
    canSpinDown: admin || ftmsSpinDown,
    canSpinDownMagOn: admin,
    canSkipWarmup: admin,
    canReadWriteSettings: admin,
    canReadBootDiag: admin,
    canPowerControl: admin,
    canTriggerDfuOverTransport: admin,
    canStreamRaw: admin,
  };
}

export function selectWriteFecMagnetType(opts: {
  mode: TransportMode;
  canReadWriteSettings: boolean;
  antWrite: (type: MagnetType) => Promise<void>;
  bleWrite: (type: MagnetType) => Promise<void>;
}): (type: MagnetType) => Promise<void> {
  if (!opts.canReadWriteSettings) {
    return async () => {
      throw new Error(
        opts.mode === 'ble'
          ? 'Writing magnet type requires IRT Admin BLE or ANT+ USB.'
          : 'Writing magnet type is unavailable for the current connection.',
      );
    };
  }
  return opts.mode === 'ble' ? opts.bleWrite : opts.antWrite;
}

export function selectWriteFecAntChannels(opts: {
  mode: TransportMode;
  canReadWriteSettings: boolean;
  antWrite: (config: AntChannelConfig) => Promise<void>;
  bleWrite: (config: AntChannelConfig) => Promise<void>;
}): (config: AntChannelConfig) => Promise<void> {
  if (!opts.canReadWriteSettings) {
    return async () => {
      throw new Error(
        opts.mode === 'ble'
          ? 'Writing ANT+ channel settings requires IRT Admin BLE or ANT+ USB.'
          : 'Writing ANT+ channel settings is unavailable for the current connection.',
      );
    };
  }
  return opts.mode === 'ble' ? opts.bleWrite : opts.antWrite;
}

export function selectWriteFecBleCps(opts: {
  mode: TransportMode;
  canReadWriteSettings: boolean;
  antWrite: (enabled: boolean) => Promise<void>;
  bleWrite: (enabled: boolean) => Promise<void>;
}): (enabled: boolean) => Promise<void> {
  if (!opts.canReadWriteSettings) {
    return async () => {
      throw new Error(
        opts.mode === 'ble'
          ? 'Writing BLE CPS setting requires IRT Admin BLE or ANT+ USB.'
          : 'Writing BLE CPS setting is unavailable for the current connection.',
      );
    };
  }
  return opts.mode === 'ble' ? opts.bleWrite : opts.antWrite;
}

export function selectWriteAntErgDiag(opts: {
  mode: TransportMode;
  canReadWriteSettings: boolean;
  antWrite: (enabled: boolean) => Promise<void>;
  bleWrite: (enabled: boolean) => Promise<void>;
}): (enabled: boolean) => Promise<void> {
  if (!opts.canReadWriteSettings) {
    return async () => {
      throw new Error(
        opts.mode === 'ble'
          ? 'Writing ANT+ ERG Diagnostics setting requires IRT Admin BLE or ANT+ USB.'
          : 'Writing ANT+ ERG Diagnostics setting is unavailable for the current connection.',
      );
    };
  }
  return opts.mode === 'ble' ? opts.bleWrite : opts.antWrite;
}

export async function teardownActiveTransportForSwitch(opts: {
  currentMode: TransportMode;
  ant: {
    stickConnected: boolean;
    activeDevice: ActiveDevice | null;
    recording: boolean;
    disconnectStick: () => Promise<void>;
    disconnectDevice: () => Promise<void>;
    stopRecording: () => Promise<void>;
  };
  ble: {
    connectionState: DeviceConnectionState;
    recording: boolean;
    disconnect: () => Promise<void>;
    stopRecording: () => Promise<void>;
  };
  blePm?: {
    connectionState: DeviceConnectionState;
    disconnect: () => Promise<void>;
  };
}): Promise<void> {
  if (opts.currentMode === 'ant') {
    if (opts.ant.stickConnected) {
      await opts.ant.disconnectStick();
    } else {
      if (opts.ant.activeDevice) {
        await opts.ant.disconnectDevice();
      }
      if (opts.ant.recording) {
        await opts.ant.stopRecording();
      }
    }
  } else {
    if (opts.ble.connectionState !== 'disconnected' || opts.ble.recording) {
      await opts.ble.disconnect();
      if (opts.ble.recording) {
        await opts.ble.stopRecording();
      }
    }
    if (opts.blePm && opts.blePm.connectionState !== 'disconnected') {
      await opts.blePm.disconnect();
    }
  }
}

function readSavedTransportMode(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(TRANSPORT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveTransportMode(mode: TransportMode): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(TRANSPORT_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage quota / private-browsing errors
  }
}

export function useTrainerDevice() {
  const ant = useAntDevice();
  const ble = useBleFtmsDevice();
  const blePm = useBlePowerMeter({
    excludeDeviceId: ble.deviceId,
    onGattLog: ble.recordExternalBleEvent,
  });

  const prevBlePmStateRef = useRef<DeviceConnectionState>('disconnected');
  useEffect(() => {
    ble.setExternalPowerMeter(
      blePm.connectionState === 'connected' && blePm.activeDevice
        ? {
            deviceId: blePm.hasRealSerial ? blePm.activeDevice.deviceId : 0,
            deviceType: blePm.activeDevice.deviceType,
          }
        : null,
    );
    const prev = prevBlePmStateRef.current;
    prevBlePmStateRef.current = blePm.connectionState;
    if (prev !== blePm.connectionState && ble.recording) {
      if (blePm.connectionState === 'connected') {
        ble.recordMarker('ble_pm_connected', {
          ...(blePm.deviceName ? { deviceName: blePm.deviceName } : {}),
          ...(blePm.activeDevice && blePm.hasRealSerial
            ? { deviceId: blePm.activeDevice.deviceId }
            : {}),
          ...(blePm.batteryPct !== null ? { batteryPct: blePm.batteryPct } : {}),
        });
      } else if (prev === 'connected') {
        ble.recordMarker('ble_pm_disconnected', {
          reason: blePm.connectionState,
        });
      }
    }
  }, [
    ble.recording,
    ble.recordMarker,
    ble.setExternalPowerMeter,
    blePm.activeDevice,
    blePm.batteryPct,
    blePm.connectionState,
    blePm.deviceName,
    blePm.hasRealSerial,
  ]);

  const blePmPowerW =
    blePm.connectionState === 'connected' ? blePm.telemetry?.instantPowerW : undefined;
  const blePmCadenceRpm =
    blePm.connectionState === 'connected' ? blePm.telemetry?.cadenceRpm : undefined;
  useEffect(() => {
    ble.setExternalPowerMeterPower(blePmPowerW, blePmCadenceRpm);
  }, [ble.setExternalPowerMeterPower, blePmCadenceRpm, blePmPowerW]);

  const [transportMode, setTransportMode] = useState<TransportMode>(() =>
    resolveInitialTransportMode({
      saved: readSavedTransportMode(),
      webUsbSupported: ant.webUsbSupported,
      webBleSupported: ble.webBleSupported,
    }),
  );
  const [switching, setSwitching] = useState(false);
  const [switchStatusToast, setSwitchStatusToast] = useState<string | null>(null);
  const switchToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pwaPaused, setPwaPaused] = useState(false);
  const pwaPausedRef = useRef(false);
  const sawAntPausedFeStateRef = useRef(false);
  const lastAntPauseCmdMsRef = useRef(0);
  const lastCommandedRef = useRef<PausedResistanceSnapshot | null>(null);
  const pausedSnapshotRef = useRef<PausedResistanceSnapshot | null>(null);

  const updatePwaPaused = useCallback((paused: boolean) => {
    pwaPausedRef.current = paused;
    setPwaPaused(paused);
  }, []);

  useEffect(() => {
    return () => {
      if (switchToastTimerRef.current !== null) {
        clearTimeout(switchToastTimerRef.current);
        switchToastTimerRef.current = null;
      }
    };
  }, []);

  const showSwitchToast = useCallback((message: string) => {
    if (switchToastTimerRef.current !== null) {
      clearTimeout(switchToastTimerRef.current);
    }
    setSwitchStatusToast(message);
    switchToastTimerRef.current = setTimeout(() => {
      switchToastTimerRef.current = null;
      setSwitchStatusToast(null);
    }, SWITCH_TOAST_DURATION_MS);
  }, []);

  const switchTransportMode = useCallback(
    async (next: TransportMode) => {
      if (next === transportMode) return;
      setSwitching(true);
      try {
        await teardownActiveTransportForSwitch({
          currentMode: transportMode,
          ant,
          ble,
          blePm,
        });
        setTransportMode(next);
        saveTransportMode(next);
        lastCommandedRef.current = null;
        pausedSnapshotRef.current = null;
        sawAntPausedFeStateRef.current = false;
        lastAntPauseCmdMsRef.current = 0;
        updatePwaPaused(false);
        showSwitchToast(
          next === 'ble' ? 'Switched to BLE FTMS mode' : 'Switched to ANT+ USB mode',
        );
      } finally {
        setSwitching(false);
      }
    },
    [ant, ble, blePm, showSwitchToast, transportMode, updatePwaPaused],
  );

  const prepareForBleDfu = useCallback(async () => {
    if (ble.connectionState !== 'disconnected') {
      await ble.disconnect();
      await new Promise((resolve) => setTimeout(resolve, BLE_DFU_RELEASE_DELAY_MS));
    }
  }, [ble]);

  const isBle = transportMode === 'ble';
  const swRevision = isBle
    ? (ble.productInfo?.swRevision ?? ble.disInfo?.fwRevision)
    : ant.productInfo?.swRevision;

  const capabilities = useMemo(
    () =>
      deriveTrainerCapabilities({
        mode: transportMode,
        bleFtmsSupported: ble.ftmsSupported,
        bleAdminSupported: ble.adminSupported,
        bleSpinDownSupported: ble.features?.spinDownSupported === true,
        bleHasControl: ble.hasControl,
        swRevision,
      }),
    [
      transportMode,
      ble.ftmsSupported,
      ble.adminSupported,
      ble.features?.spinDownSupported,
      ble.hasControl,
      swRevision,
    ],
  );
  const supportsNativePause = capabilities.supportsNativePause;

  const bleActiveDevice = useMemo<ActiveDevice | null>(() => {
    if (ble.connectionState !== 'connected') return null;
    const serial = ble.disInfo?.serialNumber;
    return {
      deviceId: serial ? serial & 0xffff : 0,
      deviceType: DeviceType.FEC,
    };
  }, [ble.connectionState, ble.disInfo?.serialNumber]);

  const antTrainerMode: TrainerMode | null = resistanceModeToTrainerMode(
    ant.extraInfo?.resistanceMode,
  );
  const antErgTargetW: number | null =
    antTrainerMode === 'erg' ? (ant.extraInfo?.target ?? null) : null;

  const setWheelCircumference = useCallback(
    async (mm: number) => {
      if (isBle) {
        await ble.setWheelCircumference(mm);
      } else {
        await ant.writeFecUserConfig({ wheelSizeMm: mm });
      }
    },
    [ant, ble, isBle],
  );

  const activeDevice = isBle ? bleActiveDevice : ant.activeDevice;
  const deviceConnectionState = isBle ? ble.connectionState : ant.deviceConnectionState;
  const isConnected = deviceConnectionState === 'connected';
  const webUsbSupported = ant.webUsbSupported;
  const webBleSupported = ble.webBleSupported;
  const anyTransportSupported = webUsbSupported || webBleSupported;
  const activeTrainerMode = isBle ? ble.trainerMode : antTrainerMode;
  const activeErgTargetW = isBle ? ble.ergTargetW : antErgTargetW;
  const activeExtraInfo = isBle ? ble.extraInfo : ant.extraInfo;
  const activeTelemetry = isBle ? ble.telemetry : ant.telemetry;

  useEffect(() => {
    if (!isConnected) {
      lastCommandedRef.current = null;
      pausedSnapshotRef.current = null;
      sawAntPausedFeStateRef.current = false;
      lastAntPauseCmdMsRef.current = 0;
      updatePwaPaused(false);
    }
  }, [isConnected, updatePwaPaused]);

  // Keep ANT+ UI pause state synchronized with firmware fe_state (remote Pause / remote 2nd-press Resume) on FW >= 2.9.0.
  useEffect(() => {
    if (isBle || !supportsNativePause || !isConnected) return;
    const next = reconcileAntPauseFromTelemetry({
      feState: ant.telemetry.feState,
      speedMps: ant.telemetry.speedMps,
      currentPwaPaused: pwaPausedRef.current,
      sawPausedFeState: sawAntPausedFeStateRef.current,
      nowMs: Date.now(),
      lastAntPauseCmdMs: lastAntPauseCmdMsRef.current,
    });
    sawAntPausedFeStateRef.current = next.sawPausedFeState;
    if (next.pwaPaused !== pwaPausedRef.current) {
      updatePwaPaused(next.pwaPaused);
    }
  }, [
    ant.telemetry,
    ant.telemetry.feState,
    ant.telemetry.speedMps,
    isBle,
    isConnected,
    pwaPaused,
    supportsNativePause,
    updatePwaPaused,
  ]);

  const trainerPaused = resolveEffectiveTrainerPaused({
    isBle,
    supportsNativePause,
    pwaPaused,
    bleTrainerPaused: ble.trainerPaused,
    antFeState: ant.telemetry.feState,
    antSpeedMps: ant.telemetry.speedMps,
  });

  const rawSetBasicResistance = isBle ? ble.setBasicResistance : ant.setBasicResistance;
  const rawSetTargetPower = isBle ? ble.setTargetPower : ant.setTargetPower;
  const rawSetTrackResistance = isBle ? ble.setTrackResistance : ant.setTrackResistance;
  const rawSetSimulation = isBle ? ble.setSimulation : ant.setSimulation;
  const rawMoveServo = isBle ? ble.moveServo : ant.moveServo;

  const setBasicResistance = useCallback(
    async (pct: number) => {
      if (shouldClearPauseOnResistanceCommand({ supportsNativePause, trainerPaused })) {
        pausedSnapshotRef.current = null;
        updatePwaPaused(false);
        lastCommandedRef.current = { mode: 'resistance', basicPct: pct };
      }
      await rawSetBasicResistance(pct);
    },
    [rawSetBasicResistance, supportsNativePause, trainerPaused, updatePwaPaused],
  );

  const setTargetPower = useCallback(
    async (watts: number) => {
      if (shouldClearPauseOnResistanceCommand({ supportsNativePause, trainerPaused })) {
        pausedSnapshotRef.current = null;
        updatePwaPaused(false);
        lastCommandedRef.current = { mode: 'erg', watts };
      }
      await rawSetTargetPower(watts);
    },
    [rawSetTargetPower, supportsNativePause, trainerPaused, updatePwaPaused],
  );

  const setTrackResistance = useCallback(
    async (gradePct: number, crr?: number) => {
      if (shouldClearPauseOnResistanceCommand({ supportsNativePause, trainerPaused })) {
        pausedSnapshotRef.current = null;
        updatePwaPaused(false);
        lastCommandedRef.current = {
          mode: 'simulation',
          gradePct,
          ...(crr !== undefined ? { crr } : {}),
        };
      }
      await rawSetTrackResistance(gradePct, crr);
    },
    [rawSetTrackResistance, supportsNativePause, trainerPaused, updatePwaPaused],
  );

  const setSimulation = useCallback(
    async (opts: {
      gradePct: number;
      crr?: number;
      windCoeffKgPerM?: number;
      windSpeedKmh?: number;
      draftingFactor?: number;
    }) => {
      if (shouldClearPauseOnResistanceCommand({ supportsNativePause, trainerPaused })) {
        pausedSnapshotRef.current = null;
        updatePwaPaused(false);
        lastCommandedRef.current = { mode: 'simulation', ...opts };
      }
      await rawSetSimulation(opts);
    },
    [rawSetSimulation, supportsNativePause, trainerPaused, updatePwaPaused],
  );

  const moveServo = useCallback(
    async (pos: number) => {
      if (shouldClearPauseOnResistanceCommand({ supportsNativePause, trainerPaused })) {
        pausedSnapshotRef.current = null;
        updatePwaPaused(false);
        lastCommandedRef.current = { mode: 'standard', servoPos: pos };
      }
      await rawMoveServo(pos);
    },
    [rawMoveServo, supportsNativePause, trainerPaused, updatePwaPaused],
  );

  const startOrResume = useCallback(async () => {
    await executeStartOrResume({
      isBle,
      supportsNativePause,
      bleTrainerPaused: ble.trainerPaused,
      bleStartOrResume: ble.startOrResume,
      antResume: ant.resumeTrainer,
      takePausedSnapshot: () => {
        const snap = pausedSnapshotRef.current;
        pausedSnapshotRef.current = null;
        return snap;
      },
      setPwaPaused: updatePwaPaused,
      onAntNativeResumed: () => {
        sawAntPausedFeStateRef.current = false;
        lastAntPauseCmdMsRef.current = 0;
      },
      restoreSnapshot: (snap) =>
        restorePausedSnapshot(snap, {
          setTargetPower,
          setTrackResistance,
          setSimulation,
          setBasicResistance,
          moveServo,
          canMoveServo: capabilities.canMoveServo,
        }),
    });
  }, [
    ant.resumeTrainer,
    ble.startOrResume,
    ble.trainerPaused,
    capabilities.canMoveServo,
    isBle,
    moveServo,
    setBasicResistance,
    setSimulation,
    setTargetPower,
    setTrackResistance,
    supportsNativePause,
    updatePwaPaused,
  ]);

  const pauseTrainer = useCallback(async () => {
    await executePauseTrainer({
      isBle,
      supportsNativePause,
      blePause: ble.pauseTrainer,
      antPause: ant.pauseTrainer,
      rawSetBasicResistance,
      resolveSnapshot: () =>
        resolvePauseSnapshot({
          lastCommanded: lastCommandedRef.current,
          trainerMode: activeTrainerMode,
          ergTargetW: activeErgTargetW,
          servoPosition: activeExtraInfo?.servoPosition ?? null,
          resistancePct: activeTelemetry.resistancePct ?? null,
        }),
      setPausedSnapshot: (snap) => {
        pausedSnapshotRef.current = snap;
      },
      setPwaPaused: updatePwaPaused,
      onAntNativePaused: () => {
        lastAntPauseCmdMsRef.current = Date.now();
        sawAntPausedFeStateRef.current = initSawAntPausedFeState(ant.telemetry.feState);
      },
    });
  }, [
    activeErgTargetW,
    activeExtraInfo?.servoPosition,
    activeTelemetry.resistancePct,
    activeTrainerMode,
    ant.pauseTrainer,
    ant.telemetry.feState,
    ble.pauseTrainer,
    isBle,
    rawSetBasicResistance,
    supportsNativePause,
    updatePwaPaused,
  ]);

  const stopTrainer = useCallback(async () => {
    await executeStopTrainer({
      isBle,
      supportsNativePause,
      isPaused: trainerPaused,
      bleStop: ble.stopTrainer,
      antResume: ant.resumeTrainer,
      rawSetBasicResistance,
      clearLocalState: () => {
        pausedSnapshotRef.current = null;
        lastCommandedRef.current = null;
        sawAntPausedFeStateRef.current = false;
        lastAntPauseCmdMsRef.current = 0;
        updatePwaPaused(false);
      },
    });
  }, [
    ant.resumeTrainer,
    ble.stopTrainer,
    isBle,
    rawSetBasicResistance,
    supportsNativePause,
    trainerPaused,
    updatePwaPaused,
  ]);

  const resetTrainer = useCallback(async () => {
    pausedSnapshotRef.current = null;
    lastCommandedRef.current = null;
    sawAntPausedFeStateRef.current = false;
    lastAntPauseCmdMsRef.current = 0;
    updatePwaPaused(false);
    if (!isBle) {
      throw new Error('Reset Trainer is only supported in BLE FTMS mode.');
    }
    await ble.resetTrainer();
  }, [ble, isBle, updatePwaPaused]);

  const clearPauseStateForCalibration = useCallback(() => {
    pausedSnapshotRef.current = null;
    sawAntPausedFeStateRef.current = false;
    lastAntPauseCmdMsRef.current = 0;
    updatePwaPaused(false);
  }, [updatePwaPaused]);

  const startMagOffSpinDown = useCallback(
    async (opts?: { skipWarmup?: boolean }) => {
      await executeStartSpinDown({
        clearPauseState: clearPauseStateForCalibration,
        startSpinDown: isBle ? ble.startMagOffSpinDown : ant.startMagOffSpinDown,
        spinDownOpts: opts,
      });
    },
    [ant.startMagOffSpinDown, ble.startMagOffSpinDown, clearPauseStateForCalibration, isBle],
  );

  const startMagOnKGapSpinDown = useCallback(
    async (opts?: { skipWarmup?: boolean }) => {
      await executeStartSpinDown({
        clearPauseState: clearPauseStateForCalibration,
        startSpinDown: isBle ? ble.startMagOnKGapSpinDown : ant.startMagOnKGapSpinDown,
        spinDownOpts: opts,
      });
    },
    [ant.startMagOnKGapSpinDown, ble.startMagOnKGapSpinDown, clearPauseStateForCalibration, isBle],
  );

  const writeFecMagnetType = useMemo(
    () =>
      selectWriteFecMagnetType({
        mode: transportMode,
        canReadWriteSettings: capabilities.canReadWriteSettings,
        antWrite: ant.writeFecMagnetType,
        bleWrite: ble.writeFecMagnetType,
      }),
    [
      transportMode,
      capabilities.canReadWriteSettings,
      ant.writeFecMagnetType,
      ble.writeFecMagnetType,
    ],
  );

  const writeFecAntChannels = useMemo(
    () =>
      selectWriteFecAntChannels({
        mode: transportMode,
        canReadWriteSettings: capabilities.canReadWriteSettings,
        antWrite: ant.writeFecAntChannels,
        bleWrite: ble.writeFecAntChannels,
      }),
    [
      transportMode,
      capabilities.canReadWriteSettings,
      ant.writeFecAntChannels,
      ble.writeFecAntChannels,
    ],
  );

  const writeFecBleCps = useMemo(
    () =>
      selectWriteFecBleCps({
        mode: transportMode,
        canReadWriteSettings: capabilities.canReadWriteSettings,
        antWrite: ant.writeFecBleCps,
        bleWrite: ble.writeFecBleCps,
      }),
    [
      transportMode,
      capabilities.canReadWriteSettings,
      ant.writeFecBleCps,
      ble.writeFecBleCps,
    ],
  );

  const writeAntErgDiag = useMemo(
    () =>
      selectWriteAntErgDiag({
        mode: transportMode,
        canReadWriteSettings: capabilities.canReadWriteSettings,
        antWrite: ant.writeAntErgDiag,
        bleWrite: ble.writeAntErgDiag,
      }),
    [
      transportMode,
      capabilities.canReadWriteSettings,
      ant.writeAntErgDiag,
      ble.writeAntErgDiag,
    ],
  );

  const setRawStream = useCallback(
    async (config: RawStreamConfig, opts?: SetRawStreamOptions) => {
      if (!isBle || !capabilities.canStreamRaw) {
        if (opts?.silent) return;
        throw new Error('Raw capture stream (0xF8/0xF9) requires a BLE Admin connection.');
      }
      await ble.setRawStream(config, opts);
    },
    [ble.setRawStream, capabilities.canStreamRaw, isBle],
  );

  const setRideMetadata = useCallback(
    (meta: RideMetadata | null) => {
      ant.setRideMetadata(meta);
      ble.setRideMetadata(meta);
    },
    [ant.setRideMetadata, ble.setRideMetadata],
  );

  return {
    transportMode,
    switchTransportMode,
    capabilities,
    prepareForBleDfu,

    webUsbSupported,
    webBleSupported,
    anyTransportSupported,

    ant,
    ble,
    blePm,

    isConnected,
    activeDevice,
    deviceConnectionState,
    powerMeterDevice: isBle ? blePm.activeDevice : ant.powerMeterDevice,
    powerMeterHasRealId: isBle ? blePm.hasRealSerial : true,
    powerMeterConnectionState: isBle ? blePm.connectionState : ant.powerMeterConnectionState,
    powerMeterTelemetry: isBle ? blePm.telemetry : ant.powerMeterTelemetry,
    busy: switching || (isBle ? ble.busy : ant.busy),
    statusMessage: switchStatusToast ?? (isBle ? ble.statusMessage : ant.statusMessage),
    error: isBle ? ble.error : ant.error,

    telemetry: isBle ? ble.telemetry : ant.telemetry,
    extraInfo: isBle ? ble.extraInfo : ant.extraInfo,
    trainerMode: isBle ? ble.trainerMode : antTrainerMode,
    ergTargetW: isBle ? ble.ergTargetW : antErgTargetW,
    trainerPaused,
    supportsNativePause,

    rideSamples: isBle ? ble.rideSamples : ant.rideSamples,
    rideStats: isBle ? ble.rideStats : ant.rideStats,
    resetRide: isBle ? ble.resetRide : ant.resetRide,

    productInfo: isBle ? ble.productInfo : ant.productInfo,
    manufacturerInfo: isBle ? ble.manufacturerInfo : ant.manufacturerInfo,
    batteryStatus: isBle ? ble.batteryStatus : ant.batteryStatus,
    fecSettings: isBle ? ble.fecSettings : ant.fecSettings,
    fecUserConfig: isBle ? ble.fecUserConfig : ant.fecUserConfig,
    fecPowerAdjust: isBle ? ble.fecPowerAdjust : ant.fecPowerAdjust,
    fecMagCal: isBle ? ble.fecMagCal : ant.fecMagCal,
    bootDiagnostics: isBle ? ble.bootDiagnostics : ant.bootDiagnostics,
    ergDiagF6: isBle ? ble.ergDiagF6 : ant.ergDiagF6,
    ergDiagF7: isBle ? ble.ergDiagF7 : ant.ergDiagF7,
    rawStreamConfig: isBle ? ble.rawStreamConfig : { ticks: false, accel: false },
    rebootDetectedInSession: isBle ? ble.rebootDetectedInSession : ant.rebootDetectedInSession,

    spinDownStage: isBle ? ble.spinDownStage : ant.spinDownStage,
    spinDownMode: isBle ? ble.spinDownMode : ant.spinDownMode,
    spinDownProgress: isBle ? ble.spinDownProgress : ant.spinDownProgress,
    spinDownResponse: isBle ? ble.spinDownResponse : ant.spinDownResponse,
    spinDownRefreshingSettings: isBle
      ? ble.spinDownRefreshingSettings
      : ant.spinDownRefreshingSettings,
    spinDownPreviousRr: isBle ? ble.spinDownPreviousRr : ant.spinDownPreviousRr,
    spinDownPreviousKGap: isBle ? ble.spinDownPreviousKGap : ant.spinDownPreviousKGap,
    spinDownTargetSpeedRangeKmh: isBle ? ble.spinDownTargetSpeedRangeKmh : null,
    warmupTicks: isBle ? ble.warmupTicks : ant.warmupTicks,

    recording: isBle ? ble.recording : ant.recording,
    recordingMode: isBle ? ble.recordingMode : ant.recordingMode,
    recordingFilename: isBle ? ble.recordingFilename : ant.recordingFilename,
    recordedPacketCount: isBle ? ble.recordedPacketCount : ant.recordedPacketCount,
    fileSystemSaveSupported: isBle ? ble.fileSystemSaveSupported : ant.fileSystemSaveSupported,
    startRecording: isBle ? ble.startRecording : ant.startRecording,
    stopRecording: isBle ? ble.stopRecording : ant.stopRecording,
    recordMarker: isBle ? ble.recordMarker : ant.recordMarker,
    subscribeRawLogLine: isBle ? ble.subscribeRawLogLine : ant.subscribeRawLogLine,
    getSessionMetadata: isBle ? ble.getSessionMetadata : ant.getSessionMetadata,
    setRideMetadata,

    setBasicResistance,
    setTargetPower,
    setTrackResistance,
    setSimulation,
    setWheelCircumference,
    moveServo,
    blinkLed: isBle ? ble.blinkLed : ant.blinkLed,
    enterDfu: isBle ? ble.enterDfu : ant.enterDfu,
    putDeviceToSleep: isBle ? ble.putDeviceToSleep : ant.putDeviceToSleep,
    toggleBatteryCharger: isBle ? ble.toggleBatteryCharger : ant.toggleBatteryCharger,
    toggleBgScanning: isBle ? ble.toggleBgScanning : ant.toggleBgScanning,
    startMagOffSpinDown,
    startMagOnKGapSpinDown,
    abortSpinDown: isBle ? ble.abortSpinDown : ant.abortSpinDown,
    clearSpinDownResult: isBle ? ble.clearSpinDownResult : ant.clearSpinDownResult,
    readAllCalibration: isBle ? ble.readAllCalibration : ant.readAllCalibration,
    writeFecSettings: isBle ? ble.writeFecSettings : ant.writeFecSettings,
    writeFecGapOffset: isBle ? ble.writeFecGapOffset : ant.writeFecGapOffset,
    writeFecMagnetType,
    writeFecAntChannels,
    writeFecBleCps,
    writeAntErgDiag,
    setRawStream,
    setRawStreamListener: ble.setRawStreamListener,
    writeFecPowerAdjust: isBle ? ble.writeFecPowerAdjust : ant.writeFecPowerAdjust,
    writeFecUserConfig: isBle ? ble.writeFecUserConfig : ant.writeFecUserConfig,
    restoreSettingsBackup: isBle ? ble.restoreSettingsBackup : ant.restoreSettingsBackup,
    startOrResume,
    pauseTrainer,
    stopTrainer,
    resetTrainer,
  };
}
