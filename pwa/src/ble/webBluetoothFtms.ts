/**
 * Web Bluetooth GATT client for Fitness Machine Service (FTMS 0x1826),
 * Cycling Power Service (CPS 0x1818) read-only fallback, and
 * Device Information Service (DIS 0x180A).
 *
 * Serializes all 0x2AD9 Control Point writes through an async FIFO queue so
 * the nRF51 S310 1-deep indication queue never drops a response.
 */

import {
  AntPage,
  decodeErgDiagF6,
  decodeErgDiagF7,
  encodeRequestDataPage,
} from '../ant/irtProtocol';
import {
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
  FTMS_CONTROL_POINT_CHAR_UUID,
  FTMS_CP_OP,
  FTMS_FEATURE_CHAR_UUID,
  FTMS_INDOOR_BIKE_DATA_CHAR_UUID,
  FTMS_POWER_RANGE_CHAR_UUID,
  FTMS_RESISTANCE_RANGE_CHAR_UUID,
  FTMS_RESULT,
  FTMS_SERVICE_UUID,
  FTMS_SPIN_DOWN_CTRL,
  FTMS_STATUS_CHAR_UUID,
  FtmsControlResponse,
  FtmsFeatures,
  FtmsPowerRange,
  FtmsResistanceRange,
  FtmsSimulationParams,
  FtmsStatusEvent,
  IndoorBikeData,
  decodeCyclingPowerMeasurement,
  decodeDisCharacteristic,
  decodeFtmsControlResponse,
  decodeFtmsFeatures,
  decodeFtmsStatus,
  decodeIndoorBikeData,
  decodePowerRange,
  decodeResistanceRange,
  encodeRequestControl,
  encodeReset,
  encodeSimulationParams,
  encodeSpinDownControl,
  encodeStartResume,
  encodeStopPause,
  encodeTargetPower,
  encodeTargetResistance,
  encodeWheelCircumference,
  formatShortUuid,
} from './bleFtmsProtocol';
import {
  IRT_ADMIN_CMD_CHAR_UUID,
  IRT_ADMIN_EVT_CHAR_UUID,
  IRT_ADMIN_SERVICE_UUID,
  IRT_ADMIN_STATUS,
  IrtAdminEvent,
  IrtAdminRawStreamPage,
  bytesToLowerHex,
  decodeAdminEvent,
  describeAdminPageId,
  encodeAdminCommand,
  isRawAdminStreamFrame,
} from './bleIrtAdminProtocol';

export type BleGattLogDirection = 'TX' | 'RX' | 'NOTIFY' | 'INDICATE' | 'READ';

export interface BleGattLogEntry {
  id: number;
  timestampMs: number;
  direction: BleGattLogDirection;
  serviceUuid: string;
  charUuid: string;
  data: Uint8Array;
  decoded?: string;
  note?: string;
}

export interface BleFtmsConnectionSnapshot {
  deviceName: string;
  deviceId: string;
  ftmsSupported: boolean;
  cpsSupported: boolean;
  adminSupported: boolean;
  disInfo: DisInfo;
  features: FtmsFeatures | null;
  resistanceRange: FtmsResistanceRange | null;
  powerRange: FtmsPowerRange | null;
  hasControl: boolean;
}

export interface RawAdminStreamPacket {
  page: IrtAdminRawStreamPage;
  raw: Uint8Array;
  hex: string;
  timestampMs: number;
}

export interface BleFtmsClientCallbacks {
  onIndoorBikeData?: (data: IndoorBikeData, raw: Uint8Array) => void;
  onCyclingPower?: (data: CyclingPowerMeasurement, raw: Uint8Array) => void;
  onStatus?: (status: FtmsStatusEvent, raw: Uint8Array) => void;
  onAdminEvent?: (event: IrtAdminEvent, raw: Uint8Array) => void;
  onRawStreamPacket?: (packet: RawAdminStreamPacket) => void;
  onControlChange?: (hasControl: boolean) => void;
  onDisconnect?: (reason?: string) => void;
  onGattLog?: (entry: BleGattLogEntry) => void;
}

export interface WebBluetoothFtmsOptions {
  commandTimeoutMs?: number;
  adminCommandTimeoutMs?: number;
  bluetooth?: Bluetooth;
}

interface PendingControlCommand {
  payload: Uint8Array;
  expectedOpCode: number;
  resolve: (rsp: FtmsControlResponse) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface PendingAdminCommand {
  payload: Uint8Array;
  mode: 'ack' | 'request_page';
  expectedPageId: number;
  expectedSubCmd?: number;
  tolerateDisconnect: boolean;
  resolve: (evt: IrtAdminEvent) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_COMMAND_TIMEOUT_MS = 3000;
const DEFAULT_ADMIN_COMMAND_TIMEOUT_MS = 2000;

const DIS_CHAR_UUIDS = [
  DIS_MANUFACTURER_NAME_CHAR_UUID,
  DIS_MODEL_NUMBER_CHAR_UUID,
  DIS_SERIAL_NUMBER_CHAR_UUID,
  DIS_HARDWARE_REV_CHAR_UUID,
  DIS_FIRMWARE_REV_CHAR_UUID,
] as const;

export function isWebBluetoothFtmsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'bluetooth' in navigator &&
    typeof navigator.bluetooth?.requestDevice === 'function'
  );
}

function copyDataView(dv: DataView): Uint8Array {
  return new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength).slice();
}

async function writeControlPointValue(
  char: BluetoothRemoteGATTCharacteristic,
  payload: Uint8Array,
): Promise<void> {
  if (typeof char.writeValueWithResponse === 'function') {
    await char.writeValueWithResponse(payload as BufferSource);
  } else {
    await char.writeValue(payload as BufferSource);
  }
}

function describeControlPointTx(payload: Uint8Array): string {
  const op = payload[0];
  switch (op) {
    case FTMS_CP_OP.REQUEST_CONTROL:
      return 'Request Control (0x00)';
    case FTMS_CP_OP.RESET:
      return 'Reset (0x01)';
    case FTMS_CP_OP.SET_TARGET_RESISTANCE:
      return `Set Target Resistance (0x04)`;
    case FTMS_CP_OP.SET_TARGET_POWER:
      return `Set Target Power (0x05)`;
    case FTMS_CP_OP.START_OR_RESUME:
      return 'Start or Resume (0x07)';
    case FTMS_CP_OP.STOP_OR_PAUSE:
      return payload[1] === 0x01 ? 'Stop (0x08 0x01)' : 'Pause (0x08 0x02)';
    case FTMS_CP_OP.SET_SIMULATION:
      return 'Set Indoor Bike Simulation (0x11)';
    case FTMS_CP_OP.SET_WHEEL_CIRCUMFERENCE:
      return 'Set Wheel Circumference (0x12)';
    case FTMS_CP_OP.SPIN_DOWN_CONTROL:
      return payload[1] === FTMS_SPIN_DOWN_CTRL.START
        ? 'Start Spin-Down (0x13 0x01)'
        : payload[1] === FTMS_SPIN_DOWN_CTRL.IGNORE
          ? 'Ignore Spin-Down (0x13 0x02)'
          : 'Spin-Down Control (0x13)';
    default:
      return `Control Op 0x${op.toString(16).toUpperCase().padStart(2, '0')}`;
  }
}

function describeStatusEvent(status: FtmsStatusEvent): string {
  switch (status.kind) {
    case 'reset':
      return 'Reset';
    case 'stopped_or_paused':
      return `Stopped/Paused (${status.action})`;
    case 'started_or_resumed':
      return 'Started/Resumed';
    case 'target_resistance_changed':
      return `Target Resistance ${status.resistanceLevel}`;
    case 'target_power_changed':
      return `Target Power ${status.targetPowerW} W`;
    case 'simulation_changed':
      return `Sim grade=${status.params.gradePct.toFixed(2)}% wind=${status.params.windSpeedMps.toFixed(2)} m/s`;
    case 'wheel_circumference_changed':
      return `Wheel Circumference ${status.wheelCircumferenceMm} mm`;
    case 'spin_down_status':
      return `Spin-Down Status: ${status.status}`;
    case 'control_permission_lost':
      return 'Control Permission Lost';
    default:
      return `Status Op 0x${status.opCode.toString(16).toUpperCase().padStart(2, '0')}`;
  }
}

function describeAdminPayload(page: Uint8Array): string {
  const pageId = page[0];
  if (pageId === AntPage.REQUEST_DATA) {
    return describeAdminPageId(pageId, page[6]);
  }
  if (pageId === AntPage.IRT_SPECIFIC) {
    return describeAdminPageId(pageId, page[1], page[2]);
  }
  if (pageId === AntPage.IRT_ERG_DIAG && page.byteLength >= 8) {
    try {
      const f6 = decodeErgDiagF6(page);
      const pmStr = f6.avgPmWatts !== null ? `${f6.avgPmWatts}W` : 'inv';
      const offSign = f6.pmOffsetWatts >= 0 ? '+' : '';
      return `ERG Diag (0xF6) seq=${f6.adjustSeq} model=${f6.modelSteadyWatts}W pm=${pmStr} off=${offSign}${f6.pmOffsetWatts}W flags=0x${f6.gateFlags.toString(16).toUpperCase().padStart(2, '0')}`;
    } catch {
      return describeAdminPageId(pageId);
    }
  }
  if (pageId === AntPage.IRT_ERG_CONTEXT && page.byteLength >= 8) {
    try {
      const f7 = decodeErgDiagF7(page);
      const freezeStr = f7.standingFreeze ? ' FREEZE' : '';
      return `ERG Context (0xF7) seq=${f7.adjustSeq} servo=${f7.targetServoPos} dT=${f7.drumDeltaTC.toFixed(1)}C v=${f7.adjustSpeedMps.toFixed(2)}m/s ${f7.ergPath}${freezeStr}`;
    } catch {
      return describeAdminPageId(pageId);
    }
  }
  return describeAdminPageId(pageId);
}

function formatAdminError(evt: IrtAdminEvent, requestPayload: Uint8Array): Error {
  const pageHex = `0x${requestPayload[0].toString(16).toUpperCase().padStart(2, '0')}`;
  const statusHex = `0x${evt.status.toString(16).toUpperCase().padStart(2, '0')}`;
  return new Error(`IRT Admin ${pageHex} failed: ${evt.statusLabel} (${statusHex}).`);
}

export function isExpectedDfuDisconnectError(err: unknown): boolean {
  if (err instanceof RangeError || err instanceof TypeError) return false;
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name: unknown }).name);
    if (name === 'NotSupportedError' || name === 'SecurityError') {
      return false;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/not supported|security|permission|denied|unauthorized/i.test(msg)) {
    return false;
  }
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name: unknown }).name);
    if (name === 'NetworkError' || name === 'AbortError') {
      return true;
    }
  }
  return /disconnect|network|abort|closed|connection lost|gatt operation failed|no longer connected/i.test(
    msg,
  );
}

function makeSyntheticDfuAck(payload: Uint8Array): IrtAdminEvent {
  const page = payload.slice(0, 8);
  return {
    status: IRT_ADMIN_STATUS.ACK_OK,
    statusKind: 'ack_ok',
    statusLabel: 'OK (device rebooted to DFU)',
    isError: false,
    seq: 0,
    pageId: page[0] ?? 0,
    page,
  };
}

function isEnterDfuPayload(payload: Uint8Array): boolean {
  return payload.byteLength >= 2 && payload[0] === AntPage.IRT_SPECIFIC && payload[1] === 0x64;
}

function formatControlError(response: FtmsControlResponse): Error {
  const opHex = `0x${response.requestOpCode.toString(16).toUpperCase().padStart(2, '0')}`;
  const resHex = `0x${response.resultCode.toString(16).toUpperCase().padStart(2, '0')}`;

  switch (response.resultCode) {
    case FTMS_RESULT.CONTROL_NOT_PERMITTED:
      return new Error(
        `FTMS command ${opHex} failed: Control Not Permitted (${resHex}) — request control first.`,
      );
    case FTMS_RESULT.OPERATION_FAILED:
      return new Error(
        `FTMS command ${opHex} failed: Operation Failed (${resHex}) — calibration may be active via ANT+.`,
      );
    case FTMS_RESULT.INVALID_PARAMETER:
      return new Error(`FTMS command ${opHex} failed: Invalid Parameter (${resHex}).`);
    case FTMS_RESULT.OP_CODE_NOT_SUPPORTED:
      return new Error(`FTMS command ${opHex} failed: Op Code Not Supported (${resHex}).`);
    default:
      return new Error(
        `FTMS command ${opHex} failed: ${response.resultLabel} (${resHex}).`,
      );
  }
}

export class WebBluetoothFtmsClient {
  private readonly callbacks: BleFtmsClientCallbacks;
  private readonly commandTimeoutMs: number;
  private readonly adminCommandTimeoutMs: number;
  private readonly bluetoothOverride?: Bluetooth;

  private device: BluetoothDevice | null = null;
  private controlPointChar: BluetoothRemoteGATTCharacteristic | null = null;
  private statusChar: BluetoothRemoteGATTCharacteristic | null = null;
  private indoorBikeDataChar: BluetoothRemoteGATTCharacteristic | null = null;
  private cpsMeasurementChar: BluetoothRemoteGATTCharacteristic | null = null;
  private adminCmdChar: BluetoothRemoteGATTCharacteristic | null = null;
  private adminEvtChar: BluetoothRemoteGATTCharacteristic | null = null;

  private _connected = false;
  private _hasControl = false;
  private ftmsSupported = false;
  private cpsSupported = false;
  private _adminSupported = false;
  private disInfo: DisInfo = {};
  private features: FtmsFeatures | null = null;
  private resistanceRange: FtmsResistanceRange | null = null;
  private powerRange: FtmsPowerRange | null = null;

  private commandQueue: PendingControlCommand[] = [];
  private activeCommand: PendingControlCommand | null = null;
  private adminCommandQueue: PendingAdminCommand[] = [];
  private activeAdminCommand: PendingAdminCommand | null = null;
  private logSeq = 0;
  private connectEpoch = 0;

  private readonly onGattDisconnected = (): void => {
    this.teardown({ notifyDisconnect: true, reason: 'BLE device disconnected' });
  };

  private readonly onControlPointIndicate = (ev: Event): void => {
    const char = ev.target as BluetoothRemoteGATTCharacteristic | null;
    const dv = char?.value;
    if (!dv) return;
    const raw = copyDataView(dv);

    let rsp: FtmsControlResponse;
    try {
      rsp = decodeFtmsControlResponse(raw);
    } catch (err) {
      this.emitLog(
        'INDICATE',
        FTMS_SERVICE_UUID,
        FTMS_CONTROL_POINT_CHAR_UUID,
        raw,
        undefined,
        err instanceof Error ? err.message : 'Malformed control response',
      );
      return;
    }

    const opHex = `0x${rsp.requestOpCode.toString(16).toUpperCase().padStart(2, '0')}`;
    const speedWindow =
      rsp.targetSpeedLowKmh !== undefined && rsp.targetSpeedHighKmh !== undefined
        ? ` (${rsp.targetSpeedLowKmh.toFixed(2)}–${rsp.targetSpeedHighKmh.toFixed(2)} km/h)`
        : '';
    this.emitLog(
      'INDICATE',
      FTMS_SERVICE_UUID,
      FTMS_CONTROL_POINT_CHAR_UUID,
      raw,
      `Rsp ${opHex}: ${rsp.resultLabel}${speedWindow}`,
    );

    if (rsp.requestOpCode === FTMS_CP_OP.REQUEST_CONTROL && rsp.success) {
      this.setHasControl(true);
    } else if (rsp.requestOpCode === FTMS_CP_OP.RESET && rsp.success) {
      this.setHasControl(false);
    } else if (rsp.resultCode === FTMS_RESULT.CONTROL_NOT_PERMITTED) {
      this.setHasControl(false);
    }

    if (this.activeCommand && this.activeCommand.expectedOpCode === rsp.requestOpCode) {
      const completed = this.activeCommand;
      this.activeCommand = null;
      if (completed.timer !== undefined) {
        clearTimeout(completed.timer);
      }
      completed.resolve(rsp);
      this.drainQueue();
    }
  };

  private readonly onStatusNotify = (ev: Event): void => {
    const char = ev.target as BluetoothRemoteGATTCharacteristic | null;
    const dv = char?.value;
    if (!dv) return;
    const raw = copyDataView(dv);

    let status: FtmsStatusEvent;
    try {
      status = decodeFtmsStatus(raw);
    } catch (err) {
      this.emitLog(
        'NOTIFY',
        FTMS_SERVICE_UUID,
        FTMS_STATUS_CHAR_UUID,
        raw,
        undefined,
        err instanceof Error ? err.message : 'Malformed FTMS status',
      );
      return;
    }

    this.emitLog(
      'NOTIFY',
      FTMS_SERVICE_UUID,
      FTMS_STATUS_CHAR_UUID,
      raw,
      describeStatusEvent(status),
    );

    if (status.kind === 'reset' || status.kind === 'control_permission_lost') {
      this.setHasControl(false);
    }

    this.callbacks.onStatus?.(status, raw);
  };

  private readonly onIndoorBikeDataNotify = (ev: Event): void => {
    const char = ev.target as BluetoothRemoteGATTCharacteristic | null;
    const dv = char?.value;
    if (!dv) return;
    const raw = copyDataView(dv);

    let data: IndoorBikeData;
    try {
      data = decodeIndoorBikeData(raw, this.resistanceRange ?? undefined);
    } catch (err) {
      this.emitLog(
        'NOTIFY',
        FTMS_SERVICE_UUID,
        FTMS_INDOOR_BIKE_DATA_CHAR_UUID,
        raw,
        undefined,
        err instanceof Error ? err.message : 'Malformed Indoor Bike Data',
      );
      return;
    }

    const parts: string[] = [];
    if (data.instantPowerW !== undefined) parts.push(`${data.instantPowerW} W`);
    if (data.speedKmh !== undefined) parts.push(`${data.speedKmh.toFixed(1)} km/h`);
    if (data.resistancePct !== undefined) parts.push(`${Math.round(data.resistancePct)}%`);
    if (data.cadenceRpm !== undefined) parts.push(`${data.cadenceRpm.toFixed(0)} rpm`);

    this.emitLog(
      'NOTIFY',
      FTMS_SERVICE_UUID,
      FTMS_INDOOR_BIKE_DATA_CHAR_UUID,
      raw,
      parts.length > 0 ? parts.join(' · ') : undefined,
    );

    this.callbacks.onIndoorBikeData?.(data, raw);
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

    this.emitLog(
      'NOTIFY',
      CPS_SERVICE_UUID,
      CPS_MEASUREMENT_CHAR_UUID,
      raw,
      `${data.instantPowerW} W`,
    );

    this.callbacks.onCyclingPower?.(data, raw);
  };

  private readonly onAdminEventNotify = (ev: Event): void => {
    const char = ev.target as BluetoothRemoteGATTCharacteristic | null;
    const dv = char?.value;
    if (!dv) return;
    const raw = copyDataView(dv);

    // Phase 19B / 20.3: Discriminate raw 0xF8 (ticks) & 0xF9 (accel) frames BEFORE decodeAdminEvent()
    if (isRawAdminStreamFrame(raw)) {
      this.callbacks.onRawStreamPacket?.({
        page: raw[0] as IrtAdminRawStreamPage,
        raw,
        hex: bytesToLowerHex(raw),
        timestampMs: Date.now(),
      });
      return;
    }

    let evt: IrtAdminEvent;
    try {
      evt = decodeAdminEvent(raw);
    } catch (err) {
      this.emitLog(
        'NOTIFY',
        IRT_ADMIN_SERVICE_UUID,
        IRT_ADMIN_EVT_CHAR_UUID,
        raw,
        undefined,
        err instanceof Error ? err.message : 'Malformed IRT Admin event',
      );
      return;
    }

    this.emitLog(
      'NOTIFY',
      IRT_ADMIN_SERVICE_UUID,
      IRT_ADMIN_EVT_CHAR_UUID,
      raw,
      `${evt.statusLabel} #${evt.seq} · ${describeAdminPayload(evt.page)}`,
    );

    const pending = this.activeAdminCommand;
    if (pending) {
      let matched = false;
      let shouldReject: Error | null = null;

      if (evt.isError) {
        if (pending.mode === 'request_page') {
          matched = evt.pageId === AntPage.REQUEST_DATA || evt.pageId === pending.expectedPageId;
        } else {
          matched = evt.pageId === pending.expectedPageId || evt.pageId === pending.payload[0];
        }
        if (matched) {
          shouldReject = formatAdminError(evt, pending.payload);
        }
      } else if (pending.mode === 'request_page') {
        matched =
          evt.status === IRT_ADMIN_STATUS.DATA_PAGE && evt.pageId === pending.expectedPageId;
      } else {
        matched =
          evt.status === IRT_ADMIN_STATUS.ACK_OK &&
          evt.pageId === pending.expectedPageId &&
          (pending.expectedSubCmd === undefined || evt.page[1] === pending.expectedSubCmd);
      }

      if (matched) {
        this.activeAdminCommand = null;
        if (pending.timer !== undefined) {
          clearTimeout(pending.timer);
        }
        if (shouldReject) {
          pending.reject(shouldReject);
        } else {
          pending.resolve(evt);
        }
        this.drainAdminQueue();
      }
    }

    this.callbacks.onAdminEvent?.(evt, raw);
  };

  constructor(callbacks: BleFtmsClientCallbacks = {}, options: WebBluetoothFtmsOptions = {}) {
    this.callbacks = callbacks;
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.adminCommandTimeoutMs = options.adminCommandTimeoutMs ?? DEFAULT_ADMIN_COMMAND_TIMEOUT_MS;
    this.bluetoothOverride = options.bluetooth;
  }

  get connected(): boolean {
    return this._connected;
  }

  get isConnected(): boolean {
    return this._connected;
  }

  get hasControl(): boolean {
    return this._hasControl;
  }

  get adminSupported(): boolean {
    return this._adminSupported;
  }

  getSnapshot(): BleFtmsConnectionSnapshot | null {
    if (!this._connected || !this.device) return null;
    return {
      deviceName: this.device.name ?? 'BLE Trainer',
      deviceId: this.device.id,
      ftmsSupported: this.ftmsSupported,
      cpsSupported: this.cpsSupported,
      adminSupported: this._adminSupported,
      disInfo: { ...this.disInfo },
      features: this.features ? { ...this.features } : null,
      resistanceRange: this.resistanceRange ? { ...this.resistanceRange } : null,
      powerRange: this.powerRange ? { ...this.powerRange } : null,
      hasControl: this._hasControl,
    };
  }

  async connect(): Promise<BleFtmsConnectionSnapshot> {
    this.connectEpoch += 1;
    if (this._connected || this.device) {
      this.teardown({ notifyDisconnect: false, reason: 'Reconnecting' });
    }
    const epoch = ++this.connectEpoch;

    const bluetooth =
      this.bluetoothOverride ??
      (typeof navigator !== 'undefined' ? navigator.bluetooth : undefined);
    if (!bluetooth || typeof bluetooth.requestDevice !== 'function') {
      throw new Error(
        'Web Bluetooth is not supported in this browser. Use Chromium with Web Bluetooth enabled.',
      );
    }

    const device = await bluetooth.requestDevice({
      filters: [{ services: [FTMS_SERVICE_UUID] }, { namePrefix: 'E-Motion' }],
      optionalServices: [
        FTMS_SERVICE_UUID,
        CPS_SERVICE_UUID,
        DIS_SERVICE_UUID,
        IRT_ADMIN_SERVICE_UUID,
      ],
    });

    if (this.connectEpoch !== epoch) {
      try {
        device.gatt?.disconnect();
      } catch {
        // Best-effort disconnect
      }
      throw new Error('BLE connection aborted');
    }

    let ctrlChar: BluetoothRemoteGATTCharacteristic | null = null;
    let statusChar: BluetoothRemoteGATTCharacteristic | null = null;
    let ibdChar: BluetoothRemoteGATTCharacteristic | null = null;
    let cpsChar: BluetoothRemoteGATTCharacteristic | null = null;
    let adminEvtChar: BluetoothRemoteGATTCharacteristic | null = null;

    const cleanupAbortedAttempt = (): void => {
      try {
        device.removeEventListener('gattserverdisconnected', this.onGattDisconnected);
      } catch {
        // Ignore
      }
      try {
        ctrlChar?.removeEventListener('characteristicvaluechanged', this.onControlPointIndicate);
      } catch {
        // Ignore
      }
      try {
        statusChar?.removeEventListener('characteristicvaluechanged', this.onStatusNotify);
      } catch {
        // Ignore
      }
      try {
        ibdChar?.removeEventListener('characteristicvaluechanged', this.onIndoorBikeDataNotify);
      } catch {
        // Ignore
      }
      try {
        cpsChar?.removeEventListener('characteristicvaluechanged', this.onCpsMeasurementNotify);
      } catch {
        // Ignore
      }
      try {
        adminEvtChar?.removeEventListener('characteristicvaluechanged', this.onAdminEventNotify);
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
        throw new Error('BLE connection aborted');
      }
    };

    this.device = device;
    device.addEventListener('gattserverdisconnected', this.onGattDisconnected);

    try {
      const server = await device.gatt?.connect();
      assertConnectEpoch();
      if (!server) {
        throw new Error('Could not connect to BLE GATT server.');
      }

      // 1. Read Device Information Service (0x180A) gracefully
      await this.readDisInfo(server, epoch);
      assertConnectEpoch();

      // 2. Try FTMS (0x1826), else fall back to CPS (0x1818)
      let ftmsService: BluetoothRemoteGATTService | null = null;
      try {
        ftmsService = await server.getPrimaryService(FTMS_SERVICE_UUID);
      } catch {
        ftmsService = null;
      }
      assertConnectEpoch();

      if (ftmsService) {
        this.ftmsSupported = true;
        this.cpsSupported = false;

        await this.readFtmsCapabilities(ftmsService, epoch);
        assertConnectEpoch();

        // Subscribe to 0x2AD9 Control Point indications FIRST before any other subscribe/write
        ctrlChar = await ftmsService.getCharacteristic(FTMS_CONTROL_POINT_CHAR_UUID);
        assertConnectEpoch();
        this.controlPointChar = ctrlChar;
        ctrlChar.addEventListener('characteristicvaluechanged', this.onControlPointIndicate);
        await ctrlChar.startNotifications();
        assertConnectEpoch();

        // Subscribe to 0x2ADA Fitness Machine Status notifications
        try {
          const foundStatusChar = await ftmsService.getCharacteristic(FTMS_STATUS_CHAR_UUID);
          if (this.connectEpoch === epoch) {
            statusChar = foundStatusChar;
            this.statusChar = statusChar;
            statusChar.addEventListener('characteristicvaluechanged', this.onStatusNotify);
            await statusChar.startNotifications();
          }
        } catch {
          // Optional on some third-party trainers
        }
        assertConnectEpoch();

        // Subscribe to 0x2AD2 Indoor Bike Data notifications
        ibdChar = await ftmsService.getCharacteristic(FTMS_INDOOR_BIKE_DATA_CHAR_UUID);
        assertConnectEpoch();
        this.indoorBikeDataChar = ibdChar;
        ibdChar.addEventListener('characteristicvaluechanged', this.onIndoorBikeDataNotify);
        await ibdChar.startNotifications();
        assertConnectEpoch();

        this._connected = true;

        // Request FTMS control (0x00) through the serialized queue
        await this.sendControlPoint(encodeRequestControl());
        assertConnectEpoch();
      } else {
        let cpsService: BluetoothRemoteGATTService | null = null;
        try {
          cpsService = await server.getPrimaryService(CPS_SERVICE_UUID);
        } catch {
          cpsService = null;
        }
        assertConnectEpoch();

        if (!cpsService) {
          throw new Error(
            'Selected BLE device does not expose Fitness Machine Service (0x1826) or Cycling Power Service (0x1818).',
          );
        }

        this.ftmsSupported = false;
        this.cpsSupported = true;

        cpsChar = await cpsService.getCharacteristic(CPS_MEASUREMENT_CHAR_UUID);
        assertConnectEpoch();
        this.cpsMeasurementChar = cpsChar;
        cpsChar.addEventListener('characteristicvaluechanged', this.onCpsMeasurementNotify);
        await cpsChar.startNotifications();
        assertConnectEpoch();

        this._connected = true;
      }

      // 3. Optionally discover & subscribe to IRT Admin Service (fail-closed if absent)
      adminEvtChar = await this.setupAdminService(server, epoch);
      assertConnectEpoch();

      const snapshot = this.getSnapshot();
      if (!snapshot) {
        throw new Error('BLE device disconnected during handshake.');
      }
      return snapshot;
    } catch (err) {
      if (this.connectEpoch === epoch) {
        this.teardown({ notifyDisconnect: false, reason: 'Connection failed' });
        throw err;
      }
      cleanupAbortedAttempt();
      if (err instanceof Error && err.message === 'BLE connection aborted') {
        throw err;
      }
      throw new Error('BLE connection aborted');
    }
  }

  async disconnect(): Promise<void> {
    this.connectEpoch += 1;
    this.teardown({ notifyDisconnect: false, reason: 'Disconnected' });
  }

  async sendControlPoint(payload: Uint8Array): Promise<FtmsControlResponse> {
    if (!this._connected || !this.controlPointChar) {
      throw new Error('FTMS Control Point is not available (not connected or FTMS unsupported).');
    }
    if (payload.byteLength === 0) {
      throw new RangeError('FTMS Control Point payload must not be empty.');
    }

    const copy = new Uint8Array(payload);
    return new Promise<FtmsControlResponse>((resolve, reject) => {
      this.commandQueue.push({
        payload: copy,
        expectedOpCode: copy[0],
        resolve,
        reject,
      });
      this.drainQueue();
    });
  }

  async requestControl(): Promise<FtmsControlResponse> {
    const rsp = await this.sendControlPoint(encodeRequestControl());
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async reset(): Promise<FtmsControlResponse> {
    const rsp = await this.sendControlPoint(encodeReset());
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async setTargetResistance(
    level: number,
    format?: 'uint8' | 'sint16',
  ): Promise<FtmsControlResponse> {
    const resolvedFormat: 'uint8' | 'sint16' =
      format ??
      (this.resistanceRange && (this.resistanceRange.min < 0 || this.resistanceRange.max > 255)
        ? 'sint16'
        : 'uint8');
    const payload = encodeTargetResistance(level, this.resistanceRange ?? undefined, resolvedFormat);
    const rsp = await this.sendControlPoint(payload);
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async setTargetPower(watts: number): Promise<FtmsControlResponse> {
    const payload = encodeTargetPower(watts, this.powerRange ?? undefined);
    const rsp = await this.sendControlPoint(payload);
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async startOrResume(): Promise<FtmsControlResponse> {
    const rsp = await this.sendControlPoint(encodeStartResume());
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async stopOrPause(action: 'stop' | 'pause'): Promise<FtmsControlResponse> {
    const rsp = await this.sendControlPoint(encodeStopPause(action));
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async setSimulationParams(params: FtmsSimulationParams): Promise<FtmsControlResponse> {
    const payload = encodeSimulationParams(params);
    const rsp = await this.sendControlPoint(payload);
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async setWheelCircumference(mm: number): Promise<FtmsControlResponse> {
    const payload = encodeWheelCircumference(mm);
    const rsp = await this.sendControlPoint(payload);
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async startSpinDown(): Promise<FtmsControlResponse> {
    const rsp = await this.sendControlPoint(encodeSpinDownControl('start'));
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async abortSpinDown(): Promise<FtmsControlResponse> {
    const rsp = await this.sendControlPoint(encodeSpinDownControl('ignore'));
    if (!rsp.success) throw formatControlError(rsp);
    return rsp;
  }

  async sendAdminPage(
    page: ArrayLike<number>,
    opts?: { tolerateDisconnect?: boolean },
  ): Promise<IrtAdminEvent> {
    if (!this._connected || !this._adminSupported || !this.adminCmdChar) {
      throw new Error('IRT Admin Service is not available on this connection.');
    }
    const payload = encodeAdminCommand(page);
    const isRequestPage = payload[0] === AntPage.REQUEST_DATA;
    const isIrtCmd = payload[0] === AntPage.IRT_SPECIFIC;
    const tolerateDisconnect = Boolean(opts?.tolerateDisconnect) || isEnterDfuPayload(payload);

    return new Promise<IrtAdminEvent>((resolve, reject) => {
      this.adminCommandQueue.push({
        payload,
        mode: isRequestPage ? 'request_page' : 'ack',
        expectedPageId: isRequestPage ? payload[6] : payload[0],
        expectedSubCmd: isIrtCmd ? payload[1] : undefined,
        tolerateDisconnect,
        resolve,
        reject,
      });
      this.drainAdminQueue();
    });
  }

  async requestAdminPage(pageId: number, subpage = 0xff): Promise<IrtAdminEvent> {
    return this.sendAdminPage(encodeRequestDataPage(pageId, subpage));
  }

  async refreshDisInfo(): Promise<DisInfo> {
    const server = this.device?.gatt;
    if (!server || !server.connected) {
      return { ...this.disInfo };
    }
    await this.readDisInfo(server, this.connectEpoch);
    return { ...this.disInfo };
  }

  private async setupAdminService(
    server: BluetoothRemoteGATTServer,
    epoch: number,
  ): Promise<BluetoothRemoteGATTCharacteristic | null> {
    let adminService: BluetoothRemoteGATTService;
    try {
      adminService = await server.getPrimaryService(IRT_ADMIN_SERVICE_UUID);
    } catch {
      this._adminSupported = false;
      return null;
    }
    if (this.connectEpoch !== epoch) return null;

    let cmdChar: BluetoothRemoteGATTCharacteristic;
    let evtChar: BluetoothRemoteGATTCharacteristic;
    try {
      cmdChar = await adminService.getCharacteristic(IRT_ADMIN_CMD_CHAR_UUID);
      if (this.connectEpoch !== epoch) return null;
      evtChar = await adminService.getCharacteristic(IRT_ADMIN_EVT_CHAR_UUID);
      if (this.connectEpoch !== epoch) return null;
    } catch {
      this._adminSupported = false;
      return null;
    }

    this.adminCmdChar = cmdChar;
    this.adminEvtChar = evtChar;
    evtChar.addEventListener('characteristicvaluechanged', this.onAdminEventNotify);
    try {
      await evtChar.startNotifications();
    } catch {
      evtChar.removeEventListener('characteristicvaluechanged', this.onAdminEventNotify);
      this.adminCmdChar = null;
      this.adminEvtChar = null;
      this._adminSupported = false;
      return null;
    }
    if (this.connectEpoch !== epoch) return evtChar;

    this._adminSupported = true;
    return evtChar;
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

  private async readFtmsCapabilities(
    ftmsService: BluetoothRemoteGATTService,
    epoch: number,
  ): Promise<void> {
    if (this.connectEpoch !== epoch) return;
    try {
      const char = await ftmsService.getCharacteristic(FTMS_FEATURE_CHAR_UUID);
      if (this.connectEpoch !== epoch) return;
      const raw = copyDataView(await char.readValue());
      if (this.connectEpoch !== epoch) return;
      this.features = decodeFtmsFeatures(raw);
      this.emitLog(
        'READ',
        FTMS_SERVICE_UUID,
        FTMS_FEATURE_CHAR_UUID,
        raw,
        `Features=0x${this.features.machineFeaturesRaw.toString(16).toUpperCase().padStart(8, '0')} Targets=0x${this.features.targetFeaturesRaw.toString(16).toUpperCase().padStart(8, '0')}`,
      );
    } catch {
      // Optional / non-fatal
    }

    if (this.connectEpoch !== epoch) return;
    try {
      const char = await ftmsService.getCharacteristic(FTMS_RESISTANCE_RANGE_CHAR_UUID);
      if (this.connectEpoch !== epoch) return;
      const raw = copyDataView(await char.readValue());
      if (this.connectEpoch !== epoch) return;
      this.resistanceRange = decodeResistanceRange(raw);
      this.emitLog(
        'READ',
        FTMS_SERVICE_UUID,
        FTMS_RESISTANCE_RANGE_CHAR_UUID,
        raw,
        `Resistance ${this.resistanceRange.min}..${this.resistanceRange.max} (inc ${this.resistanceRange.increment})`,
      );
    } catch {
      // Optional / non-fatal
    }

    if (this.connectEpoch !== epoch) return;
    try {
      const char = await ftmsService.getCharacteristic(FTMS_POWER_RANGE_CHAR_UUID);
      if (this.connectEpoch !== epoch) return;
      const raw = copyDataView(await char.readValue());
      if (this.connectEpoch !== epoch) return;
      this.powerRange = decodePowerRange(raw);
      this.emitLog(
        'READ',
        FTMS_SERVICE_UUID,
        FTMS_POWER_RANGE_CHAR_UUID,
        raw,
        `Power ${this.powerRange.minW}..${this.powerRange.maxW} W (inc ${this.powerRange.incrementW})`,
      );
    } catch {
      // Optional / non-fatal
    }
  }

  private drainQueue(): void {
    if (this.activeCommand !== null) return;
    const next = this.commandQueue.shift();
    if (!next) return;

    const char = this.controlPointChar;
    if (!this._connected || !char) {
      next.reject(new Error('FTMS Control Point disconnected.'));
      this.drainQueue();
      return;
    }

    this.activeCommand = next;
    const opHex = `0x${next.expectedOpCode.toString(16).toUpperCase().padStart(2, '0')}`;
    next.timer = setTimeout(() => {
      if (this.activeCommand !== next) return;
      this.activeCommand = null;
      next.reject(
        new Error(
          `FTMS Control Point command ${opHex} timed out after ${this.commandTimeoutMs} ms.`,
        ),
      );
      this.drainQueue();
    }, this.commandTimeoutMs);

    this.emitLog(
      'TX',
      FTMS_SERVICE_UUID,
      FTMS_CONTROL_POINT_CHAR_UUID,
      next.payload,
      describeControlPointTx(next.payload),
    );

    void writeControlPointValue(char, next.payload).catch((err) => {
      if (this.activeCommand !== next) return;
      this.activeCommand = null;
      if (next.timer !== undefined) {
        clearTimeout(next.timer);
      }
      next.reject(err instanceof Error ? err : new Error(String(err)));
      this.drainQueue();
    });
  }

  private drainAdminQueue(): void {
    if (this.activeAdminCommand !== null) return;
    const next = this.adminCommandQueue.shift();
    if (!next) return;

    const char = this.adminCmdChar;
    if (!this._connected || !char) {
      next.reject(new Error('IRT Admin Service disconnected.'));
      this.drainAdminQueue();
      return;
    }

    this.activeAdminCommand = next;
    const desc = describeAdminPayload(next.payload);
    next.timer = setTimeout(() => {
      if (this.activeAdminCommand !== next) return;
      this.activeAdminCommand = null;
      next.reject(
        new Error(
          `IRT Admin command ${desc} timed out after ${this.adminCommandTimeoutMs} ms.`,
        ),
      );
      this.drainAdminQueue();
    }, this.adminCommandTimeoutMs);

    this.emitLog(
      'TX',
      IRT_ADMIN_SERVICE_UUID,
      IRT_ADMIN_CMD_CHAR_UUID,
      next.payload,
      desc,
    );

    void writeControlPointValue(char, next.payload).catch((err) => {
      if (this.activeAdminCommand !== next) return;
      this.activeAdminCommand = null;
      if (next.timer !== undefined) {
        clearTimeout(next.timer);
      }
      if (next.tolerateDisconnect && isExpectedDfuDisconnectError(err)) {
        next.resolve(makeSyntheticDfuAck(next.payload));
      } else {
        next.reject(err instanceof Error ? err : new Error(String(err)));
      }
      this.drainAdminQueue();
    });
  }

  private setHasControl(next: boolean): void {
    if (this._hasControl === next) return;
    this._hasControl = next;
    this.callbacks.onControlChange?.(next);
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
    const hadControl = this._hasControl;
    const device = this.device;

    this._connected = false;
    this._hasControl = false;

    if (device) {
      device.removeEventListener('gattserverdisconnected', this.onGattDisconnected);
    }
    if (this.controlPointChar) {
      this.controlPointChar.removeEventListener(
        'characteristicvaluechanged',
        this.onControlPointIndicate,
      );
    }
    if (this.statusChar) {
      this.statusChar.removeEventListener('characteristicvaluechanged', this.onStatusNotify);
    }
    if (this.indoorBikeDataChar) {
      this.indoorBikeDataChar.removeEventListener(
        'characteristicvaluechanged',
        this.onIndoorBikeDataNotify,
      );
    }
    if (this.cpsMeasurementChar) {
      this.cpsMeasurementChar.removeEventListener(
        'characteristicvaluechanged',
        this.onCpsMeasurementNotify,
      );
    }
    if (this.adminEvtChar) {
      this.adminEvtChar.removeEventListener(
        'characteristicvaluechanged',
        this.onAdminEventNotify,
      );
    }

    this.device = null;
    this.controlPointChar = null;
    this.statusChar = null;
    this.indoorBikeDataChar = null;
    this.cpsMeasurementChar = null;
    this.adminCmdChar = null;
    this.adminEvtChar = null;
    this.ftmsSupported = false;
    this.cpsSupported = false;
    this._adminSupported = false;
    this.disInfo = {};
    this.features = null;
    this.resistanceRange = null;
    this.powerRange = null;

    const disconnectErr = new Error(options.reason ?? 'BLE FTMS client disconnected');
    if (this.activeCommand) {
      const pending = this.activeCommand;
      this.activeCommand = null;
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      pending.reject(disconnectErr);
    }
    if (this.commandQueue.length > 0) {
      const queued = this.commandQueue.splice(0);
      for (const item of queued) {
        item.reject(disconnectErr);
      }
    }
    if (this.activeAdminCommand) {
      const pending = this.activeAdminCommand;
      this.activeAdminCommand = null;
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
      }
      if (pending.tolerateDisconnect && options.notifyDisconnect) {
        pending.resolve(makeSyntheticDfuAck(pending.payload));
      } else {
        pending.reject(disconnectErr);
      }
    }
    if (this.adminCommandQueue.length > 0) {
      const queued = this.adminCommandQueue.splice(0);
      for (const item of queued) {
        item.reject(disconnectErr);
      }
    }

    try {
      if (device?.gatt?.connected) {
        device.gatt.disconnect();
      }
    } catch {
      // Best-effort disconnect
    }

    if (hadControl) {
      this.callbacks.onControlChange?.(false);
    }
    if (options.notifyDisconnect && wasConnected) {
      this.callbacks.onDisconnect?.(options.reason);
    }
  }
}
