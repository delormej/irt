import { useCallback, useEffect, useRef, useState } from 'react';
import { BikePowerTelemetry, DeviceType } from '../ant/irtProtocol';
import {
  CADENCE_STALE_MS,
  CrankCadenceState,
  CyclingPowerMeasurement,
  DisInfo,
  computeCadenceFromCrankRevs,
  formatPowerMeterDeviceId,
  hasRealPowerMeterSerial,
} from '../ble/bleFtmsProtocol';
import {
  BleCpsConnectionSnapshot,
  WebBluetoothCpsClient,
  isWebBluetoothCpsSupported,
} from '../ble/webBluetoothCps';
import { BleGattLogEntry } from '../ble/webBluetoothFtms';
import { ActiveDevice, DeviceConnectionState } from './useAntDevice';
import { isBlePickerCancelledError } from './useBleFtmsDevice';

const STALE_CHECK_INTERVAL_MS = 500;

export interface UseBlePowerMeterOptions {
  excludeDeviceId?: string | null;
  onGattLog?: (entry: BleGattLogEntry) => void;
}

export function mapCpsToBikePowerTelemetry(params: {
  data: CyclingPowerMeasurement;
  eventCount: number;
  cadenceRpm: number | null;
}): BikePowerTelemetry {
  const { data, eventCount, cadenceRpm } = params;
  return {
    page: 0x10,
    eventCount: eventCount & 0xff,
    instantPowerW: data.instantPowerW,
    ...(cadenceRpm !== null ? { cadenceRpm } : {}),
    ...(data.pedalPowerBalancePct !== undefined
      ? { pedalPowerPct: data.pedalPowerBalancePct }
      : {}),
    ...(data.pedalPowerBalanceRef === 'left' ? { pedalPowerRight: false } : {}),
    ...(data.cumulativeCrankRevs !== undefined
      ? { crankTicks: data.cumulativeCrankRevs & 0xff }
      : {}),
  };
}

export function useBlePowerMeter(options: UseBlePowerMeterOptions = {}) {
  const clientRef = useRef<WebBluetoothCpsClient | null>(null);
  const crankStateRef = useRef<CrankCadenceState | null>(null);
  const eventCountRef = useRef(0);
  const excludeDeviceIdRef = useRef<string | null>(options.excludeDeviceId ?? null);
  const onGattLogRef = useRef(options.onGattLog);

  useEffect(() => {
    excludeDeviceIdRef.current = options.excludeDeviceId ?? null;
  }, [options.excludeDeviceId]);

  useEffect(() => {
    onGattLogRef.current = options.onGattLog;
  }, [options.onGattLog]);

  const [webBleSupported] = useState(() => isWebBluetoothCpsSupported());
  const [connectionState, setConnectionState] = useState<DeviceConnectionState>('disconnected');
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [activeDevice, setActiveDevice] = useState<ActiveDevice | null>(null);
  const [telemetry, setTelemetry] = useState<BikePowerTelemetry | null>(null);
  const [batteryPct, setBatteryPct] = useState<number | null>(null);
  const [disInfo, setDisInfo] = useState<DisInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const clearState = useCallback(() => {
    crankStateRef.current = null;
    eventCountRef.current = 0;
    setDeviceName(null);
    setDeviceId(null);
    setActiveDevice(null);
    setTelemetry(null);
    setBatteryPct(null);
    setDisInfo(null);
  }, []);

  // Periodic coast / stale cadence drop-to-zero timer
  useEffect(() => {
    if (connectionState !== 'connected') return;
    const timer = setInterval(() => {
      const crank = crankStateRef.current;
      if (!crank || crank.cadenceRpm === null || crank.cadenceRpm === 0) return;
      if (Date.now() - crank.lastChangeAtMs >= CADENCE_STALE_MS) {
        crankStateRef.current = { ...crank, cadenceRpm: 0 };
        setTelemetry((prev) => (prev ? { ...prev, cadenceRpm: 0 } : prev));
      }
    }, STALE_CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [connectionState]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      const client = clientRef.current;
      clientRef.current = null;
      if (client) {
        void client.disconnect().catch(() => {});
      }
    };
  }, []);

  const handleCyclingPower = useCallback((data: CyclingPowerMeasurement) => {
    const nowMs = Date.now();
    eventCountRef.current = (eventCountRef.current + 1) & 0xff;

    let cadenceRpm: number | null = crankStateRef.current?.cadenceRpm ?? null;
    if (data.cumulativeCrankRevs !== undefined && data.lastCrankEventTime1024 !== undefined) {
      const updated = computeCadenceFromCrankRevs(
        crankStateRef.current,
        data.cumulativeCrankRevs,
        data.lastCrankEventTime1024,
        nowMs,
      );
      crankStateRef.current = updated.state;
      cadenceRpm = updated.cadenceRpm;
    }

    setTelemetry(
      mapCpsToBikePowerTelemetry({
        data,
        eventCount: eventCountRef.current,
        cadenceRpm,
      }),
    );
  }, []);

  const handleUnexpectedDisconnect = useCallback((reason?: string) => {
    crankStateRef.current = null;
    setConnectionState('lost');
    setStatusMessage(
      `BLE power meter connection lost${reason ? `: ${reason}` : ''}. Spin cranks to wake and reconnect.`,
    );
  }, []);

  const handleGattLog = useCallback((entry: BleGattLogEntry) => {
    onGattLogRef.current?.(entry);
  }, []);

  const connect = useCallback(async () => {
    setError(null);
    setBusy(true);
    setConnectionState('searching');
    setStatusMessage('Select your bike power meter (BLE CPS) in the Bluetooth chooser…');

    try {
      if (clientRef.current) {
        await clientRef.current.disconnect().catch(() => {});
        clientRef.current = null;
      }

      const client = new WebBluetoothCpsClient({
        onCyclingPower: handleCyclingPower,
        onDisconnect: handleUnexpectedDisconnect,
        onGattLog: handleGattLog,
      });
      clientRef.current = client;

      const snapshot: BleCpsConnectionSnapshot = await client.connect(excludeDeviceIdRef.current);

      clearState();
      const numericId = formatPowerMeterDeviceId(snapshot.deviceId, snapshot.disInfo);
      setDeviceName(snapshot.deviceName);
      setDeviceId(snapshot.deviceId);
      setActiveDevice({
        deviceId: numericId,
        deviceType: DeviceType.BIKE_POWER,
      });
      setBatteryPct(snapshot.batteryPct);
      setDisInfo(snapshot.disInfo);
      setConnectionState('connected');
      setStatusMessage(
        `Connected BLE power meter: ${snapshot.deviceName}${
          snapshot.batteryPct !== null ? ` (Battery ${snapshot.batteryPct}%)` : ''
        }.`,
      );
    } catch (err) {
      clientRef.current = null;
      clearState();
      setConnectionState('disconnected');
      if (isBlePickerCancelledError(err)) {
        setStatusMessage('Bluetooth power meter selection cancelled.');
        setError(null);
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        setError(msg);
        setStatusMessage(null);
      }
    } finally {
      setBusy(false);
    }
  }, [clearState, handleCyclingPower, handleGattLog, handleUnexpectedDisconnect]);

  const disconnect = useCallback(async () => {
    setError(null);
    const client = clientRef.current;
    clientRef.current = null;
    if (client) {
      await client.disconnect().catch(() => {});
    }
    clearState();
    setConnectionState('disconnected');
    setStatusMessage('Disconnected BLE power meter.');
  }, [clearState]);

  const hasRealSerial = hasRealPowerMeterSerial(disInfo);

  return {
    webBleSupported,
    connectionState,
    deviceName,
    deviceId,
    activeDevice,
    hasRealSerial,
    telemetry,
    batteryPct,
    disInfo,
    busy,
    error,
    statusMessage,
    connect,
    disconnect,
  };
}
