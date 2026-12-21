import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AntSessionRecorder,
  RecordingMode,
  SessionMetadata,
  isFileSystemSaveSupported,
  triggerJsonlDownload,
} from '../ant/antRecorder';
import {
  DeviceType,
  ManufacturerInfo,
  ProductInfo,
  TrainerMode,
  TrainerTelemetry,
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
  WebBluetoothFtmsClient,
  isWebBluetoothFtmsSupported,
} from '../ble/webBluetoothFtms';
import {
  EMPTY_RIDE_STATS,
  RideSample,
  RideStats,
  RideStatsAccumulator,
} from './rideStats';
import type { DeviceConnectionState } from './useAntDevice';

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
 */
export function buildBleSimulationParams(opts: BleSimulationCommandOpts): FtmsSimulationParams {
  return {
    windSpeedMps: opts.windSpeedKmh !== undefined ? opts.windSpeedKmh / 3.6 : 0,
    gradePct: opts.gradePct,
    crr: opts.crr ?? 0.004,
    cw: opts.windCoeffKgPerM ?? 0.51,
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
          trainerPaused: true,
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

export function useBleFtmsDevice() {
  const clientRef = useRef<WebBluetoothFtmsClient | null>(null);
  const recorderRef = useRef<AntSessionRecorder>(new AntSessionRecorder());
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
  const hasControlRef = useRef(false);
  const trainerPausedRef = useRef(false);
  const trainerModeRef = useRef<TrainerMode | null>(null);
  const ergTargetWRef = useRef<number | null>(null);
  const lastSimParamsRef = useRef<FtmsSimulationParams>({ ...DEFAULT_BLE_SIM_PARAMS });
  const wheelCircumferenceMmRef = useRef<number | null>(null);
  const resistanceRangeRef = useRef<FtmsResistanceRange | null>(null);
  const disInfoRef = useRef<DisInfo | null>(null);
  const productInfoRef = useRef<ProductInfo | null>(null);
  const manufacturerInfoRef = useRef<ManufacturerInfo | null>(null);
  const latestTelemetryRef = useRef<TrainerTelemetry>({});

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

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (recorderRef.current.isRecording) {
        void recorderRef.current.stop().catch(() => {});
      }
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        void client.disconnect().catch(() => {});
      }
    };
  }, []);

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
      powerMeter: null,
      productInfo: productInfoRef.current,
      manufacturerInfo: manufacturerInfoRef.current,
      batteryStatus: null,
      fecSettings: null,
      fecUserConfig: null,
      fecPowerAdjust: null,
    };
  }, []);

  const resetRide = useCallback(() => {
    rideStatsAccRef.current.reset();
    setRideSamples([]);
    setRideStats({ ...EMPTY_RIDE_STATS });
  }, []);

  const clearDeviceState = useCallback(() => {
    deviceNameRef.current = null;
    ftmsSupportedRef.current = false;
    hasControlRef.current = false;
    trainerPausedRef.current = false;
    trainerModeRef.current = null;
    ergTargetWRef.current = null;
    lastSimParamsRef.current = { ...DEFAULT_BLE_SIM_PARAMS };
    wheelCircumferenceMmRef.current = null;
    resistanceRangeRef.current = null;
    disInfoRef.current = null;
    productInfoRef.current = null;
    manufacturerInfoRef.current = null;
    latestTelemetryRef.current = {};

    setDeviceName(null);
    setDeviceId(null);
    setFtmsSupported(false);
    setCpsSupported(false);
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
    setTelemetry({});
  }, []);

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
      speedMps: data.speedMps,
      cadenceRpm: data.cadenceRpm ?? null,
      servoPos: null,
      target: ergTargetWRef.current,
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
      speedMps: nextTelemetry.speedMps,
      cadenceRpm: null,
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
  }, []);

  const handleControlChange = useCallback((nextControl: boolean) => {
    hasControlRef.current = nextControl;
    setHasControl(nextControl);
  }, []);

  const handleGattLog = useCallback((entry: BleGattLogEntry) => {
    if (recorderRef.current.isRecording) {
      recorderRef.current.recordBleEvent(
        {
          dir: entry.direction,
          serviceUuid: entry.serviceUuid,
          charUuid: entry.charUuid,
          hex: formatHexBytes(entry.data),
          decoded: entry.decoded,
          note: entry.note,
        },
        entry.timestampMs,
      );
    }
    if (logPausedRef.current) return;
    setGattLogs((prev) => {
      const next = [entry, ...prev];
      return next.length > MAX_GATT_LOG_ENTRIES ? next.slice(0, MAX_GATT_LOG_ENTRIES) : next;
    });
  }, []);

  const handleUnexpectedDisconnect = useCallback((reason?: string) => {
    hasControlRef.current = false;
    setHasControl(false);
    setConnectionState('lost');
    setStatusMessage(
      `BLE connection lost${reason ? `: ${reason}` : ''}. Wake the roller and reconnect.`,
    );
  }, []);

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
    async (preferStream = true) => {
      const rec = recorderRef.current;
      if (rec.isRecording) return;
      setError(null);
      try {
        const started = await rec.start(getSessionMetadata(), { preferStream });
        if (!started) return;
        setRecording(true);
        setRecordingMode(rec.currentMode);
        setRecordingFilename(rec.currentFilename);
        setRecordedPacketCount(0);
        const modeLabel =
          rec.currentMode === 'stream' ? 'streaming to' : 'buffering for download as';
        setStatusMessage(`Recording BLE log (${modeLabel} ${rec.currentFilename}).`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [getSessionMetadata],
  );

  const recordMarker = useCallback((label: string, details?: Record<string, unknown>) => {
    recorderRef.current.recordMarker(label, details);
  }, []);

  const connect = useCallback(async () => {
    setError(null);
    inFlightCommandsRef.current += 1;
    setBusy(true);
    setConnectionState('searching');
    setStatusMessage('Select your e-Motion roller in the Bluetooth chooser…');

    let client: WebBluetoothFtmsClient | null = null;
    try {
      if (clientRef.current) {
        await clientRef.current.disconnect().catch(() => {});
        clientRef.current = null;
      }

      client = new WebBluetoothFtmsClient({
        onIndoorBikeData: handleIndoorBikeData,
        onCyclingPower: handleCyclingPower,
        onStatus: handleStatusEvent,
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
      hasControlRef.current = snapshot.hasControl;
      resistanceRangeRef.current = snapshot.resistanceRange;
      disInfoRef.current = snapshot.disInfo;
      productInfoRef.current = prod;
      manufacturerInfoRef.current = mfg;

      setDeviceName(snapshot.deviceName);
      setDeviceId(snapshot.deviceId);
      setFtmsSupported(snapshot.ftmsSupported);
      setCpsSupported(snapshot.cpsSupported);
      setHasControl(snapshot.hasControl);
      setFeatures(snapshot.features);
      setResistanceRange(snapshot.resistanceRange);
      setPowerRange(snapshot.powerRange);
      setDisInfo(snapshot.disInfo);
      setProductInfo(prod);
      setManufacturerInfo(mfg);
      setConnectionState('connected');

      if (recorderRef.current.isRecording) {
        recorderRef.current.recordMeta(getSessionMetadata());
      }

      if (snapshot.ftmsSupported) {
        setStatusMessage(
          `Connected to ${snapshot.deviceName} via BLE FTMS${snapshot.hasControl ? ' (Control Granted)' : ''}.`,
        );
      } else {
        setStatusMessage(
          `Connected to ${snapshot.deviceName} (CPS read-only — upgrade to v2.2.0+ for BLE FTMS control).`,
        );
      }
    } catch (err) {
      if (clientRef.current === client) {
        clientRef.current = null;
      }
      setConnectionState('disconnected');
      if (isBlePickerCancelledError(err)) {
        setStatusMessage('Bluetooth device selection cancelled.');
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        setStatusMessage(null);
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
    handleControlChange,
    handleCyclingPower,
    handleGattLog,
    handleIndoorBikeData,
    handleStatusEvent,
    handleUnexpectedDisconnect,
    resetRide,
  ]);

  const disconnect = useCallback(async () => {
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

  const setBasicResistance = useCallback(
    async (pct: number) => {
      await runCommand(`Basic Resistance ${pct}%`, async (client) => {
        const range = resistanceRangeRef.current;
        let level = pct;
        if (range && range.max > range.min && (range.min !== 0 || range.max !== 100)) {
          if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
            throw new RangeError(`Basic resistance must be 0..100%, received ${pct}`);
          }
          level = range.min + (pct / 100) * (range.max - range.min);
        }
        const format = resolveTargetResistanceFormat(range);
        await client.setTargetResistance(level, format);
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
        lastSimParamsRef.current = nextParams;
        trainerModeRef.current = 'simulation';
        ergTargetWRef.current = null;
        trainerPausedRef.current = false;
        setLastSimParams(nextParams);
        setTrainerMode('simulation');
        setErgTargetW(null);
        setTrainerPaused(false);
        setStatusMessage(
          `BLE FTMS: Simulation (${nextParams.gradePct.toFixed(1)}% grade, ${(nextParams.windSpeedMps * 3.6).toFixed(0)} km/h wind).`,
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
      trainerModeRef.current = 'standard';
      ergTargetWRef.current = null;
      trainerPausedRef.current = true;
      setTrainerMode('standard');
      setErgTargetW(null);
      setTrainerPaused(true);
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

  const clearLogs = useCallback(() => setGattLogs([]), []);

  return {
    webBleSupported,
    connectionState,
    deviceName,
    deviceId,
    ftmsSupported,
    cpsSupported,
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
  };
}
