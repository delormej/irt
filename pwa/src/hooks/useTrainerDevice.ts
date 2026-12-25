import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AntChannelConfig,
  DeviceType,
  SERVO_LIMITS,
  TrainerMode,
  resistanceModeToTrainerMode,
  supportsStandardWindSpeed,
} from '../ant/irtProtocol';
import { ActiveDevice, DeviceConnectionState, useAntDevice } from './useAntDevice';
import { useBleFtmsDevice } from './useBleFtmsDevice';
import { useBlePowerMeter } from './useBlePowerMeter';
import { MagnetType } from '../model/magnetServoModel';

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

export interface TrainerCapabilities {
  canControlErg: boolean;
  canControlSim: boolean;
  canControlWind: boolean;
  canControlDrafting: boolean;
  canControlBasicResistance: boolean;
  canControlPauseResume: boolean;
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
    return {
      canControlErg: true,
      canControlSim: true,
      canControlWind: windSupported,
      canControlDrafting: windSupported,
      canControlBasicResistance: true,
      canControlPauseResume: true,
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
    canControlDrafting: false,
    canControlBasicResistance: ftms,
    canControlPauseResume: ftms,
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
      blePm.connectionState === 'connected' ? blePm.activeDevice : null,
    );
    const prev = prevBlePmStateRef.current;
    prevBlePmStateRef.current = blePm.connectionState;
    if (prev !== blePm.connectionState && ble.recording) {
      if (blePm.connectionState === 'connected') {
        ble.recordMarker('ble_pm_connected', {
          ...(blePm.deviceName ? { deviceName: blePm.deviceName } : {}),
          ...(blePm.activeDevice ? { deviceId: blePm.activeDevice.deviceId } : {}),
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
  ]);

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
  const lastCommandedRef = useRef<PausedResistanceSnapshot | null>(null);
  const pausedSnapshotRef = useRef<PausedResistanceSnapshot | null>(null);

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
        setPwaPaused(false);
        showSwitchToast(
          next === 'ble' ? 'Switched to BLE FTMS mode' : 'Switched to ANT+ USB mode',
        );
      } finally {
        setSwitching(false);
      }
    },
    [ant, ble, blePm, showSwitchToast, transportMode],
  );

  const prepareForBleDfu = useCallback(async () => {
    if (ble.connectionState !== 'disconnected') {
      await ble.disconnect();
      await new Promise((resolve) => setTimeout(resolve, BLE_DFU_RELEASE_DELAY_MS));
    }
  }, [ble]);

  const isBle = transportMode === 'ble';

  const capabilities = useMemo(
    () =>
      deriveTrainerCapabilities({
        mode: transportMode,
        bleFtmsSupported: ble.ftmsSupported,
        bleAdminSupported: ble.adminSupported,
        bleSpinDownSupported: ble.features?.spinDownSupported === true,
        bleHasControl: ble.hasControl,
        swRevision: isBle ? ble.productInfo?.swRevision : ant.productInfo?.swRevision,
      }),
    [
      transportMode,
      ble.ftmsSupported,
      ble.adminSupported,
      ble.features?.spinDownSupported,
      ble.hasControl,
      ble.productInfo?.swRevision,
      ant.productInfo?.swRevision,
      isBle,
    ],
  );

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
      setPwaPaused(false);
    }
  }, [isConnected]);

  const rawSetBasicResistance = isBle ? ble.setBasicResistance : ant.setBasicResistance;
  const rawSetTargetPower = isBle ? ble.setTargetPower : ant.setTargetPower;
  const rawSetTrackResistance = isBle ? ble.setTrackResistance : ant.setTrackResistance;
  const rawSetSimulation = isBle ? ble.setSimulation : ant.setSimulation;
  const rawMoveServo = isBle ? ble.moveServo : ant.moveServo;

  const setBasicResistance = useCallback(
    async (pct: number) => {
      pausedSnapshotRef.current = null;
      setPwaPaused(false);
      lastCommandedRef.current = { mode: 'resistance', basicPct: pct };
      await rawSetBasicResistance(pct);
    },
    [rawSetBasicResistance],
  );

  const setTargetPower = useCallback(
    async (watts: number) => {
      pausedSnapshotRef.current = null;
      setPwaPaused(false);
      lastCommandedRef.current = { mode: 'erg', watts };
      await rawSetTargetPower(watts);
    },
    [rawSetTargetPower],
  );

  const setTrackResistance = useCallback(
    async (gradePct: number, crr?: number) => {
      pausedSnapshotRef.current = null;
      setPwaPaused(false);
      lastCommandedRef.current = {
        mode: 'simulation',
        gradePct,
        ...(crr !== undefined ? { crr } : {}),
      };
      await rawSetTrackResistance(gradePct, crr);
    },
    [rawSetTrackResistance],
  );

  const setSimulation = useCallback(
    async (opts: {
      gradePct: number;
      crr?: number;
      windCoeffKgPerM?: number;
      windSpeedKmh?: number;
      draftingFactor?: number;
    }) => {
      pausedSnapshotRef.current = null;
      setPwaPaused(false);
      lastCommandedRef.current = { mode: 'simulation', ...opts };
      await rawSetSimulation(opts);
    },
    [rawSetSimulation],
  );

  const moveServo = useCallback(
    async (pos: number) => {
      pausedSnapshotRef.current = null;
      setPwaPaused(false);
      lastCommandedRef.current = { mode: 'standard', servoPos: pos };
      await rawMoveServo(pos);
    },
    [rawMoveServo],
  );

  const startOrResume = useCallback(async () => {
    const snap = pausedSnapshotRef.current;
    pausedSnapshotRef.current = null;
    setPwaPaused(false);
    if (isBle && ble.trainerPaused) {
      await ble.startOrResume();
    }
    await restorePausedSnapshot(snap, {
      setTargetPower,
      setTrackResistance,
      setSimulation,
      setBasicResistance,
      moveServo,
      canMoveServo: capabilities.canMoveServo,
    });
  }, [
    ble,
    capabilities.canMoveServo,
    isBle,
    moveServo,
    setBasicResistance,
    setSimulation,
    setTargetPower,
    setTrackResistance,
  ]);

  const pauseTrainer = useCallback(async () => {
    const snap = resolvePauseSnapshot({
      lastCommanded: lastCommandedRef.current,
      trainerMode: activeTrainerMode,
      ergTargetW: activeErgTargetW,
      servoPosition: activeExtraInfo?.servoPosition ?? null,
      resistancePct: activeTelemetry.resistancePct ?? null,
    });
    pausedSnapshotRef.current = snap;
    setPwaPaused(true);
    // Park immediately to 2000 (MAGNET_POSITION_OFF) and stop ERG/SIM 5 s adjust timer on all FW versions.
    await rawSetBasicResistance(0);
  }, [
    activeErgTargetW,
    activeExtraInfo?.servoPosition,
    activeTelemetry.resistancePct,
    activeTrainerMode,
    rawSetBasicResistance,
  ]);

  const stopTrainer = useCallback(async () => {
    pausedSnapshotRef.current = null;
    lastCommandedRef.current = null;
    setPwaPaused(false);
    if (isBle) {
      await ble.stopTrainer();
    } else {
      await rawSetBasicResistance(0);
    }
  }, [ble, isBle, rawSetBasicResistance]);

  const resetTrainer = useCallback(async () => {
    pausedSnapshotRef.current = null;
    lastCommandedRef.current = null;
    setPwaPaused(false);
    if (!isBle) {
      throw new Error('Reset Trainer is only supported in BLE FTMS mode.');
    }
    await ble.resetTrainer();
  }, [ble, isBle]);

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
    powerMeterConnectionState: isBle ? blePm.connectionState : ant.powerMeterConnectionState,
    powerMeterTelemetry: isBle ? blePm.telemetry : ant.powerMeterTelemetry,
    busy: switching || (isBle ? ble.busy : ant.busy),
    statusMessage: switchStatusToast ?? (isBle ? ble.statusMessage : ant.statusMessage),
    error: isBle ? ble.error : ant.error,

    telemetry: isBle ? ble.telemetry : ant.telemetry,
    extraInfo: isBle ? ble.extraInfo : ant.extraInfo,
    trainerMode: isBle ? ble.trainerMode : antTrainerMode,
    ergTargetW: isBle ? ble.ergTargetW : antErgTargetW,
    trainerPaused: pwaPaused || (isBle && ble.trainerPaused),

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
    startMagOffSpinDown: isBle ? ble.startMagOffSpinDown : ant.startMagOffSpinDown,
    startMagOnKGapSpinDown: isBle ? ble.startMagOnKGapSpinDown : ant.startMagOnKGapSpinDown,
    abortSpinDown: isBle ? ble.abortSpinDown : ant.abortSpinDown,
    clearSpinDownResult: isBle ? ble.clearSpinDownResult : ant.clearSpinDownResult,
    readAllCalibration: isBle ? ble.readAllCalibration : ant.readAllCalibration,
    writeFecSettings: isBle ? ble.writeFecSettings : ant.writeFecSettings,
    writeFecGapOffset: isBle ? ble.writeFecGapOffset : ant.writeFecGapOffset,
    writeFecMagnetType,
    writeFecAntChannels,
    writeFecBleCps,
    writeFecPowerAdjust: isBle ? ble.writeFecPowerAdjust : ant.writeFecPowerAdjust,
    writeFecUserConfig: isBle ? ble.writeFecUserConfig : ant.writeFecUserConfig,
    restoreSettingsBackup: isBle ? ble.restoreSettingsBackup : ant.restoreSettingsBackup,
    startOrResume,
    pauseTrainer,
    stopTrainer,
    resetTrainer,
  };
}
