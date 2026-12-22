/**
 * Standalone Web Bluetooth GATT client for an external Cycling Power Service
 * (CPS 0x1818 / 0x2A63) power meter (e.g., SRAM RED / Quarq AXS, Favero Assioma,
 * Garmin Rally, Stages, Wahoo).
 *
 * Manages an independent second BluetoothDevice connection so it never
 * interferes with the trainer's FTMS GATT session.
 */

import {
  BATTERY_LEVEL_CHAR_UUID,
  BATTERY_SERVICE_UUID,
  CPS_MEASUREMENT_CHAR_UUID,
  CPS_SERVICE_UUID,
  CyclingPowerMeasurement,
  DIS_FIRMWARE_REV_CHAR_UUID,
  DIS_HARDWARE_REV_CHAR_UUID,
  DIS_MANUFACTURER_NAME_CHAR_UUID,
  DIS_MODEL_NUMBER_CHAR_UUID,
  DIS_SERIAL_NUMBER_CHAR_UUID,
  DIS_SERVICE_UUID,
  DisInfo,
  decodeBatteryLevel,
  decodeCyclingPowerMeasurement,
  decodeDisCharacteristic,
  formatShortUuid,
} from './bleFtmsProtocol';
import { BleGattLogDirection, BleGattLogEntry } from './webBluetoothFtms';

export interface BleCpsConnectionSnapshot {
  deviceName: string;
  deviceId: string;
  disInfo: DisInfo;
  batteryPct: number | null;
}

export interface BleCpsClientCallbacks {
  onCyclingPower?: (data: CyclingPowerMeasurement, raw: Uint8Array) => void;
  onDisconnect?: (reason?: string) => void;
  onGattLog?: (entry: BleGattLogEntry) => void;
}

export interface WebBluetoothCpsOptions {
  bluetooth?: Bluetooth;
  excludeDeviceId?: string | null;
}

const DIS_CHAR_UUIDS = [
  DIS_MANUFACTURER_NAME_CHAR_UUID,
  DIS_MODEL_NUMBER_CHAR_UUID,
  DIS_SERIAL_NUMBER_CHAR_UUID,
  DIS_HARDWARE_REV_CHAR_UUID,
  DIS_FIRMWARE_REV_CHAR_UUID,
] as const;

export function isWebBluetoothCpsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'bluetooth' in navigator &&
    typeof navigator.bluetooth?.requestDevice === 'function'
  );
}

function copyDataView(dv: DataView): Uint8Array {
  return new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
}

export class WebBluetoothCpsClient {
  private readonly callbacks: BleCpsClientCallbacks;
  private readonly bluetoothOverride?: Bluetooth;
  private readonly excludeDeviceId?: string | null;

  private device: BluetoothDevice | null = null;
  private cpsMeasurementChar: BluetoothRemoteGATTCharacteristic | null = null;
  private _connected = false;
  private disInfo: DisInfo = {};
  private batteryPct: number | null = null;
  private logSeq = 0;
  private connectEpoch = 0;

  private readonly onGattDisconnected = (): void => {
    this.teardown({ notifyDisconnect: true, reason: 'BLE power meter disconnected' });
  };

  private readonly onCpsMeasurementNotify = (ev: Event): void => {
    const char = ev.target as BluetoothRemoteGATTCharacteristic | null;
    const dv = char?.value;
    if (!dv) return;
    const raw = copyDataView(dv);

    let data: CyclingPowerMeasurement;
    try {
      data = decodeCyclingPowerMeasurement(raw);
    } catch (err) {
      this.emitLog(
        'NOTIFY',
        CPS_SERVICE_UUID,
        CPS_MEASUREMENT_CHAR_UUID,
        raw,
        undefined,
        err instanceof Error ? err.message : 'Malformed CPS measurement',
      );
      return;
    }

    const parts = [`${data.instantPowerW} W`];
    if (data.pedalPowerBalancePct !== undefined) {
      parts.push(`${data.pedalPowerBalancePct.toFixed(1)}%`);
    }
    if (data.cumulativeCrankRevs !== undefined) {
      parts.push(`crank=${data.cumulativeCrankRevs}`);
    }

    this.emitLog(
      'NOTIFY',
      CPS_SERVICE_UUID,
      CPS_MEASUREMENT_CHAR_UUID,
      raw,
      parts.join(' · '),
    );

    this.callbacks.onCyclingPower?.(data, raw);
  };

  constructor(callbacks: BleCpsClientCallbacks = {}, options: WebBluetoothCpsOptions = {}) {
    this.callbacks = callbacks;
    this.bluetoothOverride = options.bluetooth;
    this.excludeDeviceId = options.excludeDeviceId;
  }

  get connected(): boolean {
    return this._connected;
  }

  getSnapshot(): BleCpsConnectionSnapshot | null {
    if (!this._connected || !this.device) return null;
    return {
      deviceName: this.device.name ?? 'BLE Power Meter',
      deviceId: this.device.id,
      disInfo: { ...this.disInfo },
      batteryPct: this.batteryPct,
    };
  }

  async connect(excludeDeviceId?: string | null): Promise<BleCpsConnectionSnapshot> {
    this.connectEpoch += 1;
    if (this._connected || this.device) {
      this.teardown({ notifyDisconnect: false, reason: 'Reconnecting' });
    }
    const epoch = ++this.connectEpoch;
    const blockedDeviceId = excludeDeviceId ?? this.excludeDeviceId ?? null;

    const bluetooth =
      this.bluetoothOverride ??
      (typeof navigator !== 'undefined' ? navigator.bluetooth : undefined);
    if (!bluetooth || typeof bluetooth.requestDevice !== 'function') {
      throw new Error(
        'Web Bluetooth is not supported in this browser. Use Chromium with Web Bluetooth enabled.',
      );
    }

    const device = await bluetooth.requestDevice({
      filters: [{ services: [CPS_SERVICE_UUID] }],
      optionalServices: [DIS_SERVICE_UUID, BATTERY_SERVICE_UUID],
    });

    if (this.connectEpoch !== epoch) {
      try {
        device.gatt?.disconnect();
      } catch {
        // Best-effort disconnect
      }
      throw new Error('BLE power meter connection aborted');
    }

    if (blockedDeviceId && device.id === blockedDeviceId) {
      // Do NOT call device.gatt.disconnect(): Web Bluetooth returns the same
      // underlying peripheral handle as the active FTMS trainer session.
      throw new Error(
        'Selected device is already connected as your BLE roller. Pick your bike power meter (e.g., SRAM/Quarq) instead.',
      );
    }

    let cpsChar: BluetoothRemoteGATTCharacteristic | null = null;

    const cleanupAbortedAttempt = (): void => {
      try {
        device.removeEventListener('gattserverdisconnected', this.onGattDisconnected);
      } catch {
        // Ignore
      }
      try {
        cpsChar?.removeEventListener('characteristicvaluechanged', this.onCpsMeasurementNotify);
      } catch {
        // Ignore
      }
      try {
        device.gatt?.disconnect();
      } catch {
        // Best-effort disconnect
      }
    };

    const assertConnectEpoch = (): void => {
      if (this.connectEpoch !== epoch) {
        throw new Error('BLE power meter connection aborted');
      }
    };

    this.device = device;
    device.addEventListener('gattserverdisconnected', this.onGattDisconnected);

    try {
      const server = await device.gatt?.connect();
      assertConnectEpoch();
      if (!server) {
        throw new Error('Could not connect to BLE power meter GATT server.');
      }

      // 1. Require Cycling Power Service (0x1818) & 0x2A63 Measurement
      const cpsService = await server.getPrimaryService(CPS_SERVICE_UUID);
      assertConnectEpoch();
      cpsChar = await cpsService.getCharacteristic(CPS_MEASUREMENT_CHAR_UUID);
      assertConnectEpoch();
      this.cpsMeasurementChar = cpsChar;
      cpsChar.addEventListener('characteristicvaluechanged', this.onCpsMeasurementNotify);
      await cpsChar.startNotifications();
      assertConnectEpoch();

      // 2. Best-effort Battery Service (0x180F / 0x2A19) read
      await this.readBatteryLevel(server, epoch);
      assertConnectEpoch();

      // 3. Best-effort Device Information Service (0x180A) read
      await this.readDisInfo(server, epoch);
      assertConnectEpoch();

      this._connected = true;
      const snapshot = this.getSnapshot();
      if (!snapshot) {
        throw new Error('BLE power meter disconnected during handshake.');
      }
      return snapshot;
    } catch (err) {
      if (this.connectEpoch === epoch) {
        this.teardown({ notifyDisconnect: false, reason: 'Connection failed' });
        throw err;
      }
      cleanupAbortedAttempt();
      if (err instanceof Error && err.message === 'BLE power meter connection aborted') {
        throw err;
      }
      throw new Error('BLE power meter connection aborted');
    }
  }

  async disconnect(): Promise<void> {
    this.connectEpoch += 1;
    this.teardown({ notifyDisconnect: false, reason: 'Disconnected' });
  }

  private async readBatteryLevel(
    server: BluetoothRemoteGATTServer,
    epoch: number,
  ): Promise<void> {
    let batteryService: BluetoothRemoteGATTService;
    try {
      batteryService = await server.getPrimaryService(BATTERY_SERVICE_UUID);
    } catch {
      return;
    }
    if (this.connectEpoch !== epoch) return;

    try {
      const char = await batteryService.getCharacteristic(BATTERY_LEVEL_CHAR_UUID);
      if (this.connectEpoch !== epoch) return;
      const dv = await char.readValue();
      if (this.connectEpoch !== epoch) return;
      const raw = copyDataView(dv);
      this.batteryPct = decodeBatteryLevel(raw);
      this.emitLog('READ', BATTERY_SERVICE_UUID, BATTERY_LEVEL_CHAR_UUID, raw, `${this.batteryPct}%`);
    } catch {
      // Optional / non-fatal
    }
  }

  private async readDisInfo(server: BluetoothRemoteGATTServer, epoch: number): Promise<void> {
    let disService: BluetoothRemoteGATTService;
    try {
      disService = await server.getPrimaryService(DIS_SERVICE_UUID);
    } catch {
      return;
    }
    if (this.connectEpoch !== epoch) return;

    for (const charUuid of DIS_CHAR_UUIDS) {
      if (this.connectEpoch !== epoch) return;
      try {
        const char = await disService.getCharacteristic(charUuid);
        if (this.connectEpoch !== epoch) return;
        const dv = await char.readValue();
        if (this.connectEpoch !== epoch) return;
        const raw = copyDataView(dv);
        const partial = decodeDisCharacteristic(charUuid, raw);
        this.disInfo = { ...this.disInfo, ...partial };
        const summary = Object.values(partial)
          .filter((v) => v !== undefined)
          .join(' / ');
        this.emitLog('READ', DIS_SERVICE_UUID, charUuid, raw, summary || undefined);
      } catch {
        // Individual DIS characteristic read failures are non-fatal
      }
    }
  }

  private emitLog(
    direction: BleGattLogDirection,
    serviceUuid: number | string,
    charUuid: number | string,
    data: Uint8Array,
    decoded?: string,
    note?: string,
  ): void {
    if (!this.callbacks.onGattLog) return;
    this.callbacks.onGattLog({
      id: ++this.logSeq,
      timestampMs: Date.now(),
      direction,
      serviceUuid: formatShortUuid(serviceUuid),
      charUuid: formatShortUuid(charUuid),
      data: new Uint8Array(data),
      decoded,
      note,
    });
  }

  private teardown(options: { notifyDisconnect: boolean; reason?: string }): void {
    this.connectEpoch += 1;
    const wasConnected = this._connected;
    const device = this.device;

    this._connected = false;

    if (device) {
      device.removeEventListener('gattserverdisconnected', this.onGattDisconnected);
    }
    if (this.cpsMeasurementChar) {
      this.cpsMeasurementChar.removeEventListener(
        'characteristicvaluechanged',
        this.onCpsMeasurementNotify,
      );
    }

    this.device = null;
    this.cpsMeasurementChar = null;
    this.disInfo = {};
    this.batteryPct = null;

    try {
      if (device?.gatt?.connected) {
        device.gatt.disconnect();
      }
    } catch {
      // Best-effort disconnect
    }

    if (options.notifyDisconnect && wasConnected) {
      this.callbacks.onDisconnect?.(options.reason);
    }
  }
}
