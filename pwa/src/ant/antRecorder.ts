/**
 * Lossless ANT+ session recorder in JSON Lines (.jsonl / NDJSON) format.
 *
 * Designed for ML correlation of external Bike Power meter watts against
 * Inside Ride (IRT) eddy-current telemetry (servo position, speed, flywheel revs,
 * temperature, elapsed time, and static calibration metadata).
 *
 * Uses the File System Access API (`showSaveFilePicker`) when available to stream
 * lines directly to disk, with automatic fallback to an in-memory buffer + Blob
 * download on browsers without File System Access (e.g. Android Chrome).
 */

import { formatHex } from './framer';
import {
  AntPage,
  BatteryStatus,
  BootDiagnostics,
  DeviceType,
  FecIrtSettings,
  FecMagCal,
  FecPowerAdjustSettings,
  FecUserConfig,
  ManufacturerInfo,
  ProductInfo,
  decodeBatteryStatus,
  decodeBikePowerData,
  decodeBootDiagnostics,
  decodeCommandStatus,
  decodeErgDiagF6,
  decodeErgDiagF7,
  decodeFeCapabilities,
  decodeFecCalibrationProgress,
  decodeFecCalibrationResponse,
  decodeFecIrtSettings,
  decodeFecMagCal,
  decodeFecPowerAdjust,
  decodeFecUserConfig,
  decodeIrtExtraInfo,
  decodeManufacturerInfo,
  decodeProductInfo,
  decodeTrackResistance,
  decodeTrainerTelemetry,
  decodeWindResistance,
  detectMidSessionReboot,
} from './irtProtocol';
import { PacketLogEntry } from './webusbAnt';
import { RideMetadata, cleanRideMetadata } from './rideMetadata';

export type PacketSource = 'trainer' | 'power_meter' | 'scan' | 'other';
export type RecordingMode = 'stream' | 'memory';

export interface DeviceRef {
  deviceId: number;
  deviceType: number;
}

export interface SessionMetadata {
  transport?: 'ant' | 'ble';
  bleDeviceName?: string;
  trainer: DeviceRef | null;
  powerMeter: DeviceRef | null;
  productInfo: ProductInfo | null;
  manufacturerInfo: ManufacturerInfo | null;
  batteryStatus: BatteryStatus | null;
  fecSettings: FecIrtSettings | null;
  fecUserConfig: FecUserConfig | null;
  fecPowerAdjust: FecPowerAdjustSettings | null;
  fecMagCal?: FecMagCal | null;
  bootDiagnostics?: BootDiagnostics | null;
  rideMetadata?: RideMetadata | null;
}

export interface SessionStartRecord {
  v: 1;
  type: 'session';
  startedAt: string;
  startedMs: number;
  transport?: 'ant' | 'ble';
  bleDeviceName?: string;
  trainer: DeviceRef | null;
  powerMeter: DeviceRef | null;
  productInfo?: ProductInfo;
  manufacturerInfo?: ManufacturerInfo;
  batteryStatus?: BatteryStatus;
  fecSettings?: FecIrtSettings;
  fecUserConfig?: FecUserConfig;
  fecPowerAdjust?: FecPowerAdjustSettings;
  fecMagCal?: FecMagCal;
  bootDiagnostics?: BootDiagnostics;
  rideMetadata?: RideMetadata;
}

export interface SessionMetaRecord {
  v: 1;
  type: 'meta';
  tsMs: number;
  elapsedMs: number;
  transport?: 'ant' | 'ble';
  bleDeviceName?: string;
  trainer: DeviceRef | null;
  powerMeter: DeviceRef | null;
  productInfo?: ProductInfo;
  manufacturerInfo?: ManufacturerInfo;
  batteryStatus?: BatteryStatus;
  fecSettings?: FecIrtSettings;
  fecUserConfig?: FecUserConfig;
  fecPowerAdjust?: FecPowerAdjustSettings;
  fecMagCal?: FecMagCal;
  bootDiagnostics?: BootDiagnostics;
  rideMetadata?: RideMetadata;
}

export interface BleEventRecord {
  v: 1;
  type: 'ble';
  tsMs: number;
  elapsedMs: number;
  dir: 'TX' | 'RX' | 'NOTIFY' | 'INDICATE' | 'READ';
  serviceUuid: string;
  charUuid: string;
  hex: string;
  decoded?: string;
  note?: string;
}

export interface BleEventInput {
  dir: BleEventRecord['dir'];
  serviceUuid: string;
  charUuid: string;
  hex: string;
  decoded?: string;
  note?: string;
}

export interface RawStreamRecord {
  v: 1;
  type: 'stream';
  src: 'trainer_admin_stream';
  t_ms: number;
  elapsedMs: number;
  page: 0xf8 | 0xf9;
  hex: string;
}

export interface PacketLogRecord {
  v: 1;
  type: 'packet';
  tsMs: number;
  elapsedMs: number;
  dir: 'TX' | 'RX';
  ch: number;
  src: PacketSource;
  deviceId?: number;
  deviceType?: number;
  page: number;
  hex: string;
  decoded?: Record<string, unknown>;
  note?: string;
}

export interface SessionEndRecord {
  v: 1;
  type: 'session_end';
  endedAt: string;
  endedMs: number;
  elapsedMs: number;
  packetCount: number;
}

export interface SessionMarkerRecord {
  v: 1;
  type: 'marker';
  tsMs: number;
  elapsedMs: number;
  label: string;
  details?: Record<string, unknown>;
}

export interface PacketRecordContext {
  source: PacketSource;
  deviceId?: number;
  deviceType?: number;
}

interface WritableFileLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

interface SaveFilePickerHandleLike {
  name?: string;
  createWritable(): Promise<WritableFileLike>;
}

interface WindowWithSavePicker {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<SaveFilePickerHandleLike>;
}

export function isFileSystemSaveSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as WindowWithSavePicker).showSaveFilePicker === 'function'
  );
}

export function formatRecordingFilename(
  date = new Date(),
  prefix = 'irt-ant-log',
): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-') +
    '_' +
    [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join('-');
  return `${prefix}-${stamp}.jsonl`;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Decode an 8-byte ANT+ payload into structured fields for JSONL logging.
 * Always returns `undefined` if the page is unrecognized or not decodable,
 * while the raw `hex` payload is still logged losslessly.
 */
export function decodeAntPacketForLog(
  data: Uint8Array,
  deviceType?: number,
  source?: PacketSource,
): Record<string, unknown> | undefined {
  if (data.length < 8) return undefined;
  const page = data[0];

  try {
    if (source === 'power_meter' || deviceType === DeviceType.BIKE_POWER) {
      const bp = decodeBikePowerData(data);
      if (bp) {
        return stripUndefined(bp as unknown as Record<string, unknown>);
      }
    }

    if (page === AntPage.IRT_EXTRA_INFO) {
      return stripUndefined(decodeIrtExtraInfo(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.PRODUCT_INFO) {
      return stripUndefined(decodeProductInfo(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.MANUFACTURER_INFO) {
      return stripUndefined(decodeManufacturerInfo(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.BATTERY_STATUS) {
      return stripUndefined(decodeBatteryStatus(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.IRT_SETTINGS) {
      return stripUndefined(decodeFecIrtSettings(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.USER_CONFIGURATION) {
      return stripUndefined(decodeFecUserConfig(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.IRT_POWER_ADJUST) {
      return stripUndefined(decodeFecPowerAdjust(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.IRT_DIAGNOSTICS && source !== 'power_meter') {
      return stripUndefined(decodeBootDiagnostics(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.IRT_MAG_CAL && source !== 'power_meter') {
      return stripUndefined(decodeFecMagCal(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.IRT_ERG_DIAG && source !== 'power_meter') {
      return stripUndefined(decodeErgDiagF6(data) as unknown as Record<string, unknown>);
    }
    if (page === AntPage.IRT_ERG_CONTEXT && source !== 'power_meter') {
      return stripUndefined(decodeErgDiagF7(data) as unknown as Record<string, unknown>);
    }
    if (
      page === AntPage.WIND_RESISTANCE &&
      source !== 'power_meter' &&
      deviceType !== DeviceType.BIKE_POWER
    ) {
      return stripUndefined(decodeWindResistance(data) as unknown as Record<string, unknown>);
    }
    if (
      page === AntPage.TRACK_RESISTANCE &&
      source !== 'power_meter' &&
      deviceType !== DeviceType.BIKE_POWER
    ) {
      return stripUndefined(decodeTrackResistance(data) as unknown as Record<string, unknown>);
    }
    if (
      page === AntPage.FE_CAPABILITIES &&
      source !== 'power_meter' &&
      deviceType !== DeviceType.BIKE_POWER
    ) {
      return stripUndefined(decodeFeCapabilities(data) as unknown as Record<string, unknown>);
    }
    if (
      page === AntPage.COMMAND_STATUS &&
      source !== 'power_meter' &&
      deviceType !== DeviceType.BIKE_POWER
    ) {
      return stripUndefined(decodeCommandStatus(data) as unknown as Record<string, unknown>);
    }
    if (
      page === AntPage.CALIBRATION_IN_PROGRESS &&
      source !== 'power_meter' &&
      deviceType !== DeviceType.BIKE_POWER
    ) {
      return stripUndefined(
        decodeFecCalibrationProgress(data) as unknown as Record<string, unknown>,
      );
    }
    if (
      page === AntPage.CALIBRATION_REQUEST_RESPONSE &&
      source !== 'power_meter' &&
      deviceType !== DeviceType.BIKE_POWER
    ) {
      return stripUndefined(
        decodeFecCalibrationResponse(data) as unknown as Record<string, unknown>,
      );
    }

    if (deviceType !== undefined) {
      const t = decodeTrainerTelemetry(data, deviceType);
      if (Object.keys(t).length > 0) {
        return stripUndefined(t as unknown as Record<string, unknown>);
      }
    }
  } catch {
    return undefined;
  }

  return undefined;
}

function packOptionalMeta(meta: SessionMetadata) {
  const cleanedRideMeta = cleanRideMetadata(meta.rideMetadata);
  return {
    trainer: meta.trainer,
    powerMeter: meta.powerMeter,
    ...(meta.transport !== undefined ? { transport: meta.transport } : {}),
    ...(meta.bleDeviceName !== undefined ? { bleDeviceName: meta.bleDeviceName } : {}),
    ...(meta.productInfo ? { productInfo: meta.productInfo } : {}),
    ...(meta.manufacturerInfo ? { manufacturerInfo: meta.manufacturerInfo } : {}),
    ...(meta.batteryStatus ? { batteryStatus: meta.batteryStatus } : {}),
    ...(meta.fecSettings ? { fecSettings: meta.fecSettings } : {}),
    ...(meta.fecUserConfig ? { fecUserConfig: meta.fecUserConfig } : {}),
    ...(meta.fecPowerAdjust ? { fecPowerAdjust: meta.fecPowerAdjust } : {}),
    ...(meta.fecMagCal ? { fecMagCal: meta.fecMagCal } : {}),
    ...(meta.bootDiagnostics ? { bootDiagnostics: meta.bootDiagnostics } : {}),
    ...(cleanedRideMeta ? { rideMetadata: cleanedRideMeta } : {}),
  };
}

export function buildSessionStartRecord(
  meta: SessionMetadata,
  startedMs: number,
): SessionStartRecord {
  return {
    v: 1,
    type: 'session',
    startedAt: new Date(startedMs).toISOString(),
    startedMs,
    ...packOptionalMeta(meta),
  };
}

export function buildSessionMetaRecord(
  meta: SessionMetadata,
  tsMs: number,
  startedMs: number,
): SessionMetaRecord {
  return {
    v: 1,
    type: 'meta',
    tsMs,
    elapsedMs: Math.max(0, tsMs - startedMs),
    ...packOptionalMeta(meta),
  };
}

export function buildPacketLogRecord(
  entry: PacketLogEntry,
  startedMs: number,
  ctx: PacketRecordContext,
): PacketLogRecord {
  const decoded =
    entry.direction === 'RX'
      ? decodeAntPacketForLog(entry.data, ctx.deviceType, ctx.source)
      : undefined;

  const rec: PacketLogRecord = {
    v: 1,
    type: 'packet',
    tsMs: entry.timestampMs,
    elapsedMs: Math.max(0, entry.timestampMs - startedMs),
    dir: entry.direction,
    ch: entry.channel,
    src: ctx.source,
    page: entry.page,
    hex: formatHex(entry.data),
  };
  if (ctx.deviceId !== undefined) rec.deviceId = ctx.deviceId;
  if (ctx.deviceType !== undefined) rec.deviceType = ctx.deviceType;
  if (decoded && Object.keys(decoded).length > 0) rec.decoded = decoded;
  if (entry.note) rec.note = entry.note;
  return rec;
}

export function buildBleEventRecord(
  event: BleEventInput,
  tsMs: number,
  startedMs: number,
): BleEventRecord {
  const rec: BleEventRecord = {
    v: 1,
    type: 'ble',
    tsMs,
    elapsedMs: Math.max(0, tsMs - startedMs),
    dir: event.dir,
    serviceUuid: event.serviceUuid,
    charUuid: event.charUuid,
    hex: event.hex,
  };
  if (event.decoded) rec.decoded = event.decoded;
  if (event.note) rec.note = event.note;
  return rec;
}

export function buildRawStreamRecord(
  page: 0xf8 | 0xf9,
  hex: string,
  tMs: number,
  startedMs: number,
): RawStreamRecord {
  return {
    v: 1,
    type: 'stream',
    src: 'trainer_admin_stream',
    t_ms: tMs,
    elapsedMs: Math.max(0, tMs - startedMs),
    page,
    hex,
  };
}

export function buildSessionEndRecord(
  endedMs: number,
  startedMs: number,
  packetCount: number,
): SessionEndRecord {
  return {
    v: 1,
    type: 'session_end',
    endedAt: new Date(endedMs).toISOString(),
    endedMs,
    elapsedMs: Math.max(0, endedMs - startedMs),
    packetCount,
  };
}

export interface RecorderStopResult {
  filename: string;
  mode: RecordingMode;
  packetCount: number;
  jsonlContent?: string;
}

export class AntSessionRecorder {
  private active = false;
  private mode: RecordingMode = 'memory';
  private filename = '';
  private startedMs = 0;
  private packetCount = 0;
  private lines: string[] = [];
  private writable: WritableFileLike | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private lastWriteError: string | null = null;
  private lastBootDiag: BootDiagnostics | null = null;
  private lineListeners: Set<(line: string) => void> = new Set();

  subscribeLines(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => {
      this.lineListeners.delete(listener);
    };
  }

  get isRecording(): boolean {
    return this.active;
  }

  get currentMode(): RecordingMode {
    return this.mode;
  }

  get currentFilename(): string {
    return this.filename;
  }

  get count(): number {
    return this.packetCount;
  }

  get startTimestampMs(): number {
    return this.startedMs;
  }

  get writeError(): string | null {
    return this.lastWriteError;
  }

  /**
   * Start a new recording session.
   * When `preferStream` is true and `showSaveFilePicker` is available, prompts the user
   * to choose a `.jsonl` file and streams directly to disk.
   * Returns `false` if the user cancelled the file picker dialog.
   */
  async start(
    meta: SessionMetadata,
    options?: {
      preferStream?: boolean;
      fallbackToMemoryOnNoGesture?: boolean;
      nowMs?: number;
      filenamePrefix?: string;
    },
  ): Promise<boolean> {
    if (this.active) {
      throw new Error('Recording is already active');
    }

    const preferStream = options?.preferStream ?? true;
    const fallbackToMemoryOnNoGesture = options?.fallbackToMemoryOnNoGesture ?? false;
    const nowMs = options?.nowMs ?? Date.now();
    const prefix =
      options?.filenamePrefix ?? (meta.transport === 'ble' ? 'irt-ble-log' : 'irt-ant-log');
    const suggestedName = formatRecordingFilename(new Date(nowMs), prefix);

    let writable: WritableFileLike | null = null;
    let filename = suggestedName;
    let mode: RecordingMode = 'memory';

    if (preferStream && isFileSystemSaveSupported()) {
      const picker = (window as unknown as WindowWithSavePicker).showSaveFilePicker!;
      try {
        const handle = await picker({
          suggestedName,
          types: [
            {
              description:
                meta.transport === 'ble'
                  ? 'BLE FTMS JSON Lines Log (.jsonl)'
                  : 'ANT+ JSON Lines Log (.jsonl)',
              accept: { 'application/x-ndjson': ['.jsonl', '.ndjson'] },
            },
          ],
        });
        writable = await handle.createWritable();
        filename = handle.name || suggestedName;
        mode = 'stream';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return false;
        }
        if (
          fallbackToMemoryOnNoGesture &&
          err instanceof DOMException &&
          (err.name === 'SecurityError' || err.name === 'NotAllowedError')
        ) {
          writable = null;
          mode = 'memory';
        } else {
          throw err;
        }
      }
    }

    this.active = true;
    this.mode = mode;
    this.filename = filename;
    this.startedMs = nowMs;
    this.packetCount = 0;
    this.lines = [];
    this.writable = writable;
    this.writeQueue = Promise.resolve();
    this.lastWriteError = null;
    this.lastBootDiag = meta.bootDiagnostics ?? null;

    this.enqueueLine(JSON.stringify(buildSessionStartRecord(meta, nowMs)));
    return true;
  }

  recordMeta(meta: SessionMetadata, nowMs = Date.now()): void {
    if (!this.active) return;
    this.enqueueLine(JSON.stringify(buildSessionMetaRecord(meta, nowMs, this.startedMs)));
  }

  recordPacket(entry: PacketLogEntry, ctx: PacketRecordContext): void {
    if (!this.active) return;
    this.packetCount += 1;
    this.enqueueLine(JSON.stringify(buildPacketLogRecord(entry, this.startedMs, ctx)));

    if (
      ctx.source === 'trainer' &&
      entry.direction === 'RX' &&
      entry.page === AntPage.IRT_DIAGNOSTICS &&
      entry.data.length >= 8 &&
      entry.data[0] === AntPage.IRT_DIAGNOSTICS
    ) {
      const next = decodeBootDiagnostics(entry.data);
      const reboot = detectMidSessionReboot(this.lastBootDiag, next);
      if (reboot.rebooted && this.lastBootDiag) {
        this.recordMarker(
          'device_reboot',
          {
            detectionReason: reboot.reason,
            prevBootCount: this.lastBootDiag.bootCount,
            bootCount: next.bootCount,
            resetReasonMask: next.resetReasonMask,
            resetReasons: next.resetReasons,
            lastErrorCode: next.lastErrorCode,
            lastLine: next.lastLine,
            prevUptimeS: this.lastBootDiag.uptimeS,
            uptimeS: next.uptimeS,
          },
          entry.timestampMs,
        );
      }
      this.lastBootDiag = next;
    }
  }

  recordBleEvent(event: BleEventInput, nowMs = Date.now()): void {
    if (!this.active) return;
    this.packetCount += 1;
    this.enqueueLine(JSON.stringify(buildBleEventRecord(event, nowMs, this.startedMs)));
  }

  recordRawStream(page: 0xf8 | 0xf9, hex: string, tMs = Date.now()): void {
    if (!this.active) return;
    this.packetCount += 1;
    this.enqueueLine(JSON.stringify(buildRawStreamRecord(page, hex, tMs, this.startedMs)));
  }

  recordMarker(label: string, details?: Record<string, unknown>, nowMs = Date.now()): void {
    if (!this.active) return;
    const rec: SessionMarkerRecord = {
      v: 1,
      type: 'marker',
      tsMs: nowMs,
      elapsedMs: Math.max(0, nowMs - this.startedMs),
      label,
      ...(details && Object.keys(details).length > 0 ? { details } : {}),
    };
    this.enqueueLine(JSON.stringify(rec));
  }

  /**
   * Stop recording, flush any pending writes, close the file stream (in stream mode)
   * or return the buffered JSONL content (in memory mode).
   */
  async stop(nowMs = Date.now()): Promise<RecorderStopResult> {
    if (!this.active) {
      throw new Error('No active recording to stop');
    }

    const endRec = buildSessionEndRecord(nowMs, this.startedMs, this.packetCount);
    this.enqueueLine(JSON.stringify(endRec));
    this.active = false;
    this.lastBootDiag = null;

    const filename = this.filename;
    const mode = this.mode;
    const packetCount = this.packetCount;

    if (mode === 'stream' && this.writable) {
      const stream = this.writable;
      this.writable = null;
      await this.writeQueue;
      await stream.close();
      return { filename, mode, packetCount };
    }

    const jsonlContent = this.lines.join('\n') + '\n';
    this.lines = [];
    return { filename, mode, packetCount, jsonlContent };
  }

  private enqueueLine(jsonLine: string): void {
    for (const listener of this.lineListeners) {
      try {
        listener(jsonLine);
      } catch {
        // Never allow a stream subscriber to interrupt local recording
      }
    }
    if (this.mode === 'stream' && this.writable) {
      const stream = this.writable;
      const chunk = jsonLine + '\n';
      this.writeQueue = this.writeQueue
        .then(() => stream.write(chunk))
        .catch((err) => {
          this.lastWriteError = err instanceof Error ? err.message : String(err);
        });
    } else {
      this.lines.push(jsonLine);
    }
  }
}

export function triggerJsonlDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
