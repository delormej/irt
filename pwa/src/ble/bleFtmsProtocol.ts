/**
 * Pure, zero-import Bluetooth SIG FTMS (0x1826), CPS (0x1818), and DIS (0x180A)
 * wire protocol encoders & decoders targeting Inside Ride e-Motion v2.2.0+
 * and generic FTMS Indoor Bike smart trainers.
 */

// ---------------------------------------------------------------------------
// 16-bit Bluetooth SIG UUIDs
// ---------------------------------------------------------------------------

export const FTMS_SERVICE_UUID = 0x1826;
export const CPS_SERVICE_UUID = 0x1818;
export const DIS_SERVICE_UUID = 0x180a;
export const BATTERY_SERVICE_UUID = 0x180f;

export const FTMS_FEATURE_CHAR_UUID = 0x2acc;
export const FTMS_INDOOR_BIKE_DATA_CHAR_UUID = 0x2ad2;
export const FTMS_RESISTANCE_RANGE_CHAR_UUID = 0x2ad6;
export const FTMS_POWER_RANGE_CHAR_UUID = 0x2ad8;
export const FTMS_CONTROL_POINT_CHAR_UUID = 0x2ad9;
export const FTMS_STATUS_CHAR_UUID = 0x2ada;

export const CPS_MEASUREMENT_CHAR_UUID = 0x2a63;
export const BATTERY_LEVEL_CHAR_UUID = 0x2a19;

export const CADENCE_STALE_MS = 3000;
export const MAX_PLAUSIBLE_CADENCE_RPM = 250;

export const DIS_MANUFACTURER_NAME_CHAR_UUID = 0x2a29;
export const DIS_MODEL_NUMBER_CHAR_UUID = 0x2a24;
export const DIS_SERIAL_NUMBER_CHAR_UUID = 0x2a25;
export const DIS_HARDWARE_REV_CHAR_UUID = 0x2a27;
export const DIS_FIRMWARE_REV_CHAR_UUID = 0x2a26;

// ---------------------------------------------------------------------------
// FTMS Protocol Constants
// ---------------------------------------------------------------------------

export const FTMS_CP_OP = {
  REQUEST_CONTROL: 0x00,
  RESET: 0x01,
  SET_TARGET_RESISTANCE: 0x04,
  SET_TARGET_POWER: 0x05,
  START_OR_RESUME: 0x07,
  STOP_OR_PAUSE: 0x08,
  SET_SIMULATION: 0x11,
  SET_WHEEL_CIRCUMFERENCE: 0x12,
  SPIN_DOWN_CONTROL: 0x13,
  RESPONSE_CODE: 0x80,
} as const;

export const FTMS_SPIN_DOWN_CTRL = {
  START: 0x01,
  IGNORE: 0x02,
} as const;

export const FTMS_SPIN_DOWN_STATUS = {
  REQUESTED: 0x01,
  SUCCESS: 0x02,
  ERROR: 0x03,
  STOP_PEDALING: 0x04,
} as const;

export type FtmsSpinDownStatus = 'requested' | 'success' | 'error' | 'stop_pedaling' | 'unknown';

export const FTMS_RESULT = {
  SUCCESS: 0x01,
  OP_CODE_NOT_SUPPORTED: 0x02,
  INVALID_PARAMETER: 0x03,
  OPERATION_FAILED: 0x04,
  CONTROL_NOT_PERMITTED: 0x05,
} as const;

export const FTMS_RESULT_LABELS: Record<number, string> = {
  [FTMS_RESULT.SUCCESS]: 'Success',
  [FTMS_RESULT.OP_CODE_NOT_SUPPORTED]: 'Op Code Not Supported',
  [FTMS_RESULT.INVALID_PARAMETER]: 'Invalid Parameter',
  [FTMS_RESULT.OPERATION_FAILED]: 'Operation Failed',
  [FTMS_RESULT.CONTROL_NOT_PERMITTED]: 'Control Not Permitted',
};

export const FTMS_STATUS_OP = {
  RESET: 0x01,
  STOPPED_OR_PAUSED: 0x02,
  STARTED_OR_RESUMED: 0x04,
  TARGET_RESISTANCE_CHANGED: 0x07,
  TARGET_POWER_CHANGED: 0x08,
  SIMULATION_CHANGED: 0x12,
  WHEEL_CIRCUMFERENCE_CHANGED: 0x13,
  SPIN_DOWN_STATUS: 0x14,
  CONTROL_PERMISSION_LOST: 0xff,
} as const;

export const FTMS_STOP_PAUSE = {
  STOP: 0x01,
  PAUSE: 0x02,
} as const;

export const FTMS_WHEEL_CIRCUMFERENCE_MIN_MM = 1801;
export const FTMS_WHEEL_CIRCUMFERENCE_MAX_MM = 2540;

const DEFAULT_RESISTANCE_RANGE: FtmsResistanceRange = {
  min: 0,
  max: 100,
  increment: 1,
};

const DEFAULT_POWER_RANGE: FtmsPowerRange = {
  minW: 0,
  maxW: 2000,
  incrementW: 1,
};

const GRADE_PCT_MIN = -200;
const GRADE_PCT_MAX = 200;
const GRADE_RAW_MIN = -20000;
const GRADE_RAW_MAX = 20000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface FtmsFeatures {
  machineFeaturesRaw: number;
  targetFeaturesRaw: number;
  cadenceSupported: boolean;
  resistanceLevelSupported: boolean;
  powerMeasurementSupported: boolean;
  resistanceTargetSupported: boolean;
  powerTargetSupported: boolean;
  simulationSupported: boolean;
  wheelCircumferenceSupported: boolean;
  spinDownSupported: boolean;
}

export interface FtmsResistanceRange {
  min: number;
  max: number;
  increment: number;
}

export interface FtmsPowerRange {
  minW: number;
  maxW: number;
  incrementW: number;
}

export interface IndoorBikeData {
  flags: number;
  speedMps?: number;
  speedKmh?: number;
  avgSpeedKmh?: number;
  cadenceRpm?: number;
  avgCadenceRpm?: number;
  totalDistanceM?: number;
  resistanceLevel?: number;
  resistancePct?: number;
  instantPowerW?: number;
  avgPowerW?: number;
  totalEnergyKcal?: number;
  heartRateBpm?: number;
  elapsedTimeSec?: number;
  remainingTimeSec?: number;
}

export interface FtmsControlResponse {
  requestOpCode: number;
  resultCode: number;
  resultLabel: string;
  success: boolean;
  targetSpeedLowKmh?: number;
  targetSpeedHighKmh?: number;
}

export interface FtmsSimulationParams {
  windSpeedMps: number;
  gradePct: number;
  crr: number;
  cw: number;
}

export type FtmsStatusEvent =
  | { kind: 'reset'; opCode: 0x01 }
  | {
      kind: 'stopped_or_paused';
      opCode: 0x02;
      action: 'stop' | 'pause' | 'unknown';
      rawParam: number;
    }
  | { kind: 'started_or_resumed'; opCode: 0x04 }
  | { kind: 'target_resistance_changed'; opCode: 0x07; resistanceLevel: number }
  | { kind: 'target_power_changed'; opCode: 0x08; targetPowerW: number }
  | { kind: 'simulation_changed'; opCode: 0x12; params: FtmsSimulationParams }
  | {
      kind: 'wheel_circumference_changed';
      opCode: 0x13;
      wheelCircumferenceMm: number;
      rawTenthMm: number;
    }
  | {
      kind: 'spin_down_status';
      opCode: 0x14;
      status: FtmsSpinDownStatus;
      rawStatus: number;
    }
  | { kind: 'control_permission_lost'; opCode: 0xff }
  | { kind: 'unknown'; opCode: number; raw: Uint8Array };

export interface CyclingPowerMeasurement {
  flags: number;
  instantPowerW: number;
  pedalPowerBalancePct?: number;
  pedalPowerBalanceRef?: 'unknown' | 'left';
  cumulativeWheelRevs?: number;
  lastWheelEventTime2048?: number;
  cumulativeCrankRevs?: number;
  lastCrankEventTime1024?: number;
}

export interface CrankCadenceState {
  prevRevs: number;
  prevTime1024: number;
  lastChangeAtMs: number;
  cadenceRpm: number | null;
}

export interface CrankCadenceUpdate {
  state: CrankCadenceState;
  cadenceRpm: number | null;
}

export interface DisInfo {
  manufacturerName?: string;
  modelNumber?: number;
  modelNumberText?: string;
  serialNumber?: number;
  serialNumberText?: string;
  hwRevision?: number;
  hwRevisionText?: string;
  fwRevision?: string;
}

// ---------------------------------------------------------------------------
// Internal Helpers
// ---------------------------------------------------------------------------

function makeView(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

function assertMinLength(data: Uint8Array, minBytes: number, label: string): void {
  if (data.byteLength < minBytes) {
    throw new RangeError(
      `${label} requires at least ${minBytes} bytes, received ${data.byteLength}`,
    );
  }
}

function decodeUtf8String(data: Uint8Array): string {
  const decoder = new TextDecoder('utf-8');
  return decoder.decode(data).replace(/\0+$/g, '').trim();
}

function parseOptionalInt(text: string): number | undefined {
  if (/^0x[0-9a-f]+$/i.test(text)) {
    const parsed = Number.parseInt(text, 16);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  if (/^\d+$/.test(text)) {
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  }
  return undefined;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

// ---------------------------------------------------------------------------
// Decoders
// ---------------------------------------------------------------------------

export function decodeFtmsFeatures(data: Uint8Array): FtmsFeatures {
  assertMinLength(data, 8, 'FTMS Features (0x2ACC)');
  const view = makeView(data);
  const machineFeaturesRaw = view.getUint32(0, true);
  const targetFeaturesRaw = view.getUint32(4, true);

  return {
    machineFeaturesRaw,
    targetFeaturesRaw,
    cadenceSupported: (machineFeaturesRaw & (1 << 1)) !== 0,
    resistanceLevelSupported: (machineFeaturesRaw & (1 << 7)) !== 0,
    powerMeasurementSupported: (machineFeaturesRaw & (1 << 14)) !== 0,
    resistanceTargetSupported: (targetFeaturesRaw & (1 << 2)) !== 0,
    powerTargetSupported: (targetFeaturesRaw & (1 << 3)) !== 0,
    simulationSupported: (targetFeaturesRaw & (1 << 13)) !== 0,
    wheelCircumferenceSupported: (targetFeaturesRaw & (1 << 14)) !== 0,
    spinDownSupported: (targetFeaturesRaw & (1 << 15)) !== 0,
  };
}

export function decodeResistanceRange(data: Uint8Array): FtmsResistanceRange {
  assertMinLength(data, 6, 'FTMS Supported Resistance Level Range (0x2AD6)');
  const view = makeView(data);
  return {
    min: view.getInt16(0, true),
    max: view.getInt16(2, true),
    increment: view.getUint16(4, true),
  };
}

export function decodePowerRange(data: Uint8Array): FtmsPowerRange {
  assertMinLength(data, 6, 'FTMS Supported Power Range (0x2AD8)');
  const view = makeView(data);
  return {
    minW: view.getInt16(0, true),
    maxW: view.getInt16(2, true),
    incrementW: view.getUint16(4, true),
  };
}

/**
 * Full Bluetooth SIG FTMS Table 4.9 flag-driven Indoor Bike Data (0x2AD2) decoder.
 */
export function decodeIndoorBikeData(
  data: Uint8Array,
  resistanceRange?: FtmsResistanceRange,
): IndoorBikeData {
  assertMinLength(data, 2, 'FTMS Indoor Bike Data (0x2AD2)');
  const view = makeView(data);
  const flags = view.getUint16(0, true);
  const len = data.byteLength;
  let offset = 2;

  const result: IndoorBikeData = { flags };

  // Bit 0 == 0: More Data is 0 -> Instantaneous Speed present (uint16, 0.01 km/h)
  if ((flags & 0x0001) === 0) {
    if (offset + 2 > len) return result;
    const rawSpeed = view.getUint16(offset, true);
    offset += 2;
    const speedKmh = rawSpeed * 0.01;
    result.speedKmh = speedKmh;
    result.speedMps = speedKmh / 3.6;
  }

  // Bit 1: Average Speed present (uint16, 0.01 km/h)
  if ((flags & 0x0002) !== 0) {
    if (offset + 2 > len) return result;
    result.avgSpeedKmh = view.getUint16(offset, true) * 0.01;
    offset += 2;
  }

  // Bit 2: Instantaneous Cadence present (uint16, 0.5 rpm)
  if ((flags & 0x0004) !== 0) {
    if (offset + 2 > len) return result;
    result.cadenceRpm = view.getUint16(offset, true) * 0.5;
    offset += 2;
  }

  // Bit 3: Average Cadence present (uint16, 0.5 rpm)
  if ((flags & 0x0008) !== 0) {
    if (offset + 2 > len) return result;
    result.avgCadenceRpm = view.getUint16(offset, true) * 0.5;
    offset += 2;
  }

  // Bit 4: Total Distance present (uint24 LE, 1 m)
  if ((flags & 0x0010) !== 0) {
    if (offset + 3 > len) return result;
    result.totalDistanceM =
      data[offset] | (data[offset + 1] << 8) | (data[offset + 2] << 16);
    offset += 3;
  }

  // Bit 5: Resistance Level present (sint16 LE, unitless)
  if ((flags & 0x0020) !== 0) {
    if (offset + 2 > len) return result;
    const level = view.getInt16(offset, true);
    offset += 2;
    result.resistanceLevel = level;
    if (resistanceRange && resistanceRange.max > resistanceRange.min) {
      const normalized =
        ((level - resistanceRange.min) / (resistanceRange.max - resistanceRange.min)) * 100;
      result.resistancePct = clamp(normalized, 0, 100);
    } else {
      result.resistancePct = clamp(level, 0, 100);
    }
  }

  // Bit 6: Instantaneous Power present (sint16 LE, 1 W)
  if ((flags & 0x0040) !== 0) {
    if (offset + 2 > len) return result;
    result.instantPowerW = view.getInt16(offset, true);
    offset += 2;
  }

  // Bit 7: Average Power present (sint16 LE, 1 W)
  if ((flags & 0x0080) !== 0) {
    if (offset + 2 > len) return result;
    result.avgPowerW = view.getInt16(offset, true);
    offset += 2;
  }

  // Bit 8: Expended Energy present (uint16 total kcal + uint16/hr + uint8/min = 5 bytes)
  if ((flags & 0x0100) !== 0) {
    if (offset + 5 > len) return result;
    result.totalEnergyKcal = view.getUint16(offset, true);
    offset += 5;
  }

  // Bit 9: Heart Rate present (uint8, 1 bpm)
  if ((flags & 0x0200) !== 0) {
    if (offset + 1 > len) return result;
    result.heartRateBpm = view.getUint8(offset);
    offset += 1;
  }

  // Bit 10: Metabolic Equivalent present (uint8, 0.1 MET)
  if ((flags & 0x0400) !== 0) {
    if (offset + 1 > len) return result;
    offset += 1;
  }

  // Bit 11: Elapsed Time present (uint16, 1 s)
  if ((flags & 0x0800) !== 0) {
    if (offset + 2 > len) return result;
    result.elapsedTimeSec = view.getUint16(offset, true);
    offset += 2;
  }

  // Bit 12: Remaining Time present (uint16, 1 s)
  if ((flags & 0x1000) !== 0) {
    if (offset + 2 > len) return result;
    result.remainingTimeSec = view.getUint16(offset, true);
    offset += 2;
  }

  return result;
}

export function decodeFtmsControlResponse(data: Uint8Array): FtmsControlResponse {
  assertMinLength(data, 3, 'FTMS Control Point Response (0x2AD9)');
  if (data[0] !== FTMS_CP_OP.RESPONSE_CODE) {
    throw new RangeError(
      `Expected FTMS Response Code 0x80, received 0x${data[0].toString(16).toUpperCase().padStart(2, '0')}`,
    );
  }
  const requestOpCode = data[1];
  const resultCode = data[2];
  const resultLabel =
    FTMS_RESULT_LABELS[resultCode] ??
    `Unknown (0x${resultCode.toString(16).toUpperCase().padStart(2, '0')})`;

  const success = resultCode === FTMS_RESULT.SUCCESS;
  if (requestOpCode === FTMS_CP_OP.SPIN_DOWN_CONTROL && success && data.byteLength >= 7) {
    const view = makeView(data);
    return {
      requestOpCode,
      resultCode,
      resultLabel,
      success,
      targetSpeedLowKmh: view.getUint16(3, true) / 100,
      targetSpeedHighKmh: view.getUint16(5, true) / 100,
    };
  }

  return {
    requestOpCode,
    resultCode,
    resultLabel,
    success,
  };
}

export function decodeFtmsStatus(data: Uint8Array): FtmsStatusEvent {
  assertMinLength(data, 1, 'FTMS Status (0x2ADA)');
  const view = makeView(data);
  const opCode = data[0];

  switch (opCode) {
    case FTMS_STATUS_OP.RESET:
      return { kind: 'reset', opCode: 0x01 };

    case FTMS_STATUS_OP.STOPPED_OR_PAUSED: {
      const rawParam = data.byteLength >= 2 ? data[1] : 0;
      const action =
        rawParam === FTMS_STOP_PAUSE.STOP
          ? 'stop'
          : rawParam === FTMS_STOP_PAUSE.PAUSE
            ? 'pause'
            : 'unknown';
      return { kind: 'stopped_or_paused', opCode: 0x02, action, rawParam };
    }

    case FTMS_STATUS_OP.STARTED_OR_RESUMED:
      return { kind: 'started_or_resumed', opCode: 0x04 };

    case FTMS_STATUS_OP.TARGET_RESISTANCE_CHANGED: {
      // e-Motion v2.2.0 sends 2-byte [0x07, uint8]; defensively accept 3-byte [0x07, sint16 LE]
      if (data.byteLength >= 3) {
        return {
          kind: 'target_resistance_changed',
          opCode: 0x07,
          resistanceLevel: view.getInt16(1, true),
        };
      }
      assertMinLength(data, 2, 'FTMS Status Target Resistance Changed (0x07)');
      return {
        kind: 'target_resistance_changed',
        opCode: 0x07,
        resistanceLevel: data[1],
      };
    }

    case FTMS_STATUS_OP.TARGET_POWER_CHANGED: {
      assertMinLength(data, 3, 'FTMS Status Target Power Changed (0x08)');
      return {
        kind: 'target_power_changed',
        opCode: 0x08,
        targetPowerW: view.getInt16(1, true),
      };
    }

    case FTMS_STATUS_OP.SIMULATION_CHANGED: {
      assertMinLength(data, 7, 'FTMS Status Simulation Changed (0x12)');
      return {
        kind: 'simulation_changed',
        opCode: 0x12,
        params: {
          windSpeedMps: view.getInt16(1, true) * 0.001,
          gradePct: view.getInt16(3, true) * 0.01,
          crr: data[5] * 0.0001,
          cw: data[6] * 0.01,
        },
      };
    }

    case FTMS_STATUS_OP.WHEEL_CIRCUMFERENCE_CHANGED: {
      assertMinLength(data, 3, 'FTMS Status Wheel Circumference Changed (0x13)');
      const rawTenthMm = view.getUint16(1, true);
      return {
        kind: 'wheel_circumference_changed',
        opCode: 0x13,
        wheelCircumferenceMm: rawTenthMm / 10,
        rawTenthMm,
      };
    }

    case FTMS_STATUS_OP.SPIN_DOWN_STATUS: {
      assertMinLength(data, 2, 'FTMS Status Spin Down Status (0x14)');
      const rawStatus = data[1];
      let status: FtmsSpinDownStatus;
      switch (rawStatus) {
        case FTMS_SPIN_DOWN_STATUS.REQUESTED:
          status = 'requested';
          break;
        case FTMS_SPIN_DOWN_STATUS.SUCCESS:
          status = 'success';
          break;
        case FTMS_SPIN_DOWN_STATUS.ERROR:
          status = 'error';
          break;
        case FTMS_SPIN_DOWN_STATUS.STOP_PEDALING:
          status = 'stop_pedaling';
          break;
        default:
          status = 'unknown';
          break;
      }
      return {
        kind: 'spin_down_status',
        opCode: 0x14,
        status,
        rawStatus,
      };
    }

    case FTMS_STATUS_OP.CONTROL_PERMISSION_LOST:
      return { kind: 'control_permission_lost', opCode: 0xff };

    default:
      return { kind: 'unknown', opCode, raw: new Uint8Array(data) };
  }
}

export function decodeCyclingPowerMeasurement(data: Uint8Array): CyclingPowerMeasurement {
  assertMinLength(data, 4, 'CPS Measurement (0x2A63)');
  const view = makeView(data);
  const flags = view.getUint16(0, true);
  const instantPowerW = view.getInt16(2, true);
  const len = data.byteLength;
  let offset = 4;

  const result: CyclingPowerMeasurement = {
    flags,
    instantPowerW,
  };

  // Bit 0: Pedal Power Balance Present (uint8, 0.5%)
  if ((flags & 0x0001) !== 0) {
    if (offset + 1 > len) return result;
    result.pedalPowerBalancePct = data[offset] * 0.5;
    result.pedalPowerBalanceRef = (flags & 0x0002) !== 0 ? 'left' : 'unknown';
    offset += 1;
  }

  // Bit 2: Accumulated Torque Present (uint16 LE, 2 B)
  if ((flags & 0x0004) !== 0) {
    if (offset + 2 > len) return result;
    offset += 2;
  }

  // Bit 4: Wheel Revolution Data Present (uint32 cumulative revs + uint16 last event time 1/2048 s)
  if ((flags & 0x0010) !== 0) {
    if (offset + 6 > len) return result;
    result.cumulativeWheelRevs = view.getUint32(offset, true);
    result.lastWheelEventTime2048 = view.getUint16(offset + 4, true);
    offset += 6;
  }

  // Bit 5: Crank Revolution Data Present (uint16 cumulative revs + uint16 last event time 1/1024 s)
  if ((flags & 0x0020) !== 0) {
    if (offset + 4 > len) return result;
    result.cumulativeCrankRevs = view.getUint16(offset, true);
    result.lastCrankEventTime1024 = view.getUint16(offset + 2, true);
    offset += 4;
  }

  return result;
}

export function decodeBatteryLevel(data: Uint8Array): number {
  assertMinLength(data, 1, 'Battery Level (0x2A19)');
  return clamp(data[0], 0, 100);
}

/**
 * Rollover-safe crank revolution cadence derivation for CPS (0x2A63) bit 5.
 * Handles uint16 wrap on both revolution count and 1/1024 s event timestamp.
 */
export function computeCadenceFromCrankRevs(
  prev: CrankCadenceState | null,
  currRevs: number,
  currTime1024: number,
  nowMs: number,
  staleMs = CADENCE_STALE_MS,
  maxRpm = MAX_PLAUSIBLE_CADENCE_RPM,
): CrankCadenceUpdate {
  const revs = currRevs & 0xffff;
  const time1024 = currTime1024 & 0xffff;

  if (!prev) {
    const state: CrankCadenceState = {
      prevRevs: revs,
      prevTime1024: time1024,
      lastChangeAtMs: nowMs,
      cadenceRpm: null,
    };
    return { state, cadenceRpm: null };
  }

  const dRevs = (revs - prev.prevRevs) & 0xffff;
  const dTime1024 = (time1024 - prev.prevTime1024) & 0xffff;

  if (dRevs === 0 || dTime1024 === 0) {
    if (nowMs - prev.lastChangeAtMs >= staleMs) {
      const state: CrankCadenceState = {
        ...prev,
        cadenceRpm: 0,
      };
      return { state, cadenceRpm: 0 };
    }
    return { state: prev, cadenceRpm: prev.cadenceRpm };
  }

  const rawRpm = (dRevs * 60 * 1024) / dTime1024;
  if (!Number.isFinite(rawRpm) || rawRpm <= 0 || rawRpm > maxRpm) {
    const state: CrankCadenceState = {
      prevRevs: revs,
      prevTime1024: time1024,
      lastChangeAtMs: nowMs,
      cadenceRpm: prev.cadenceRpm,
    };
    return { state, cadenceRpm: prev.cadenceRpm };
  }

  const cadenceRpm = Math.round(rawRpm);
  const state: CrankCadenceState = {
    prevRevs: revs,
    prevTime1024: time1024,
    lastChangeAtMs: nowMs,
    cadenceRpm,
  };
  return { state, cadenceRpm };
}

/**
 * Returns true when DIS reports a valid non-zero 16-bit serial number
 * (i.e. not a synthetic FNV-1a hash fallback from `formatPowerMeterDeviceId`).
 */
export function hasRealPowerMeterSerial(dis?: DisInfo | null): boolean {
  const serial = dis?.serialNumber;
  return (
    typeof serial === 'number' &&
    Number.isInteger(serial) &&
    serial > 0 &&
    serial <= 0xfffe
  );
}

/**
 * Derive a deterministic non-zero 16-bit numeric display ID for a BLE power meter,
 * preferring DIS serial number when present and falling back to an FNV-1a hash of device.id.
 */
export function formatPowerMeterDeviceId(deviceId: string, dis?: DisInfo | null): number {
  if (hasRealPowerMeterSerial(dis)) {
    return dis!.serialNumber!;
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < deviceId.length; i += 1) {
    hash ^= deviceId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const id16 = hash & 0xffff;
  return id16 === 0 ? 1 : id16;
}

export function decodeDisCharacteristic(uuid: number, data: Uint8Array): Partial<DisInfo> {
  const view = makeView(data);

  switch (uuid) {
    case DIS_MANUFACTURER_NAME_CHAR_UUID:
      return { manufacturerName: decodeUtf8String(data) };

    case DIS_FIRMWARE_REV_CHAR_UUID:
      return { fwRevision: decodeUtf8String(data) };

    case DIS_MODEL_NUMBER_CHAR_UUID: {
      if (data.byteLength === 2) {
        const modelNumber = view.getUint16(0, true);
        return {
          modelNumber,
          modelNumberText: `0x${modelNumber.toString(16).toUpperCase().padStart(4, '0')}`,
        };
      }
      const modelNumberText = decodeUtf8String(data);
      const parsed = parseOptionalInt(modelNumberText);
      return parsed !== undefined ? { modelNumber: parsed, modelNumberText } : { modelNumberText };
    }

    case DIS_SERIAL_NUMBER_CHAR_UUID: {
      if (data.byteLength === 4) {
        const serialNumber = view.getUint32(0, true);
        return {
          serialNumber,
          serialNumberText: String(serialNumber),
        };
      }
      const serialNumberText = decodeUtf8String(data);
      const parsed = parseOptionalInt(serialNumberText);
      return parsed !== undefined
        ? { serialNumber: parsed, serialNumberText }
        : { serialNumberText };
    }

    case DIS_HARDWARE_REV_CHAR_UUID: {
      if (data.byteLength === 1) {
        const hwRevision = data[0];
        return {
          hwRevision,
          hwRevisionText: String(hwRevision),
        };
      }
      const hwRevisionText = decodeUtf8String(data);
      const parsed = parseOptionalInt(hwRevisionText);
      return parsed !== undefined ? { hwRevision: parsed, hwRevisionText } : { hwRevisionText };
    }

    default:
      return {};
  }
}

// ---------------------------------------------------------------------------
// Encoders
// ---------------------------------------------------------------------------

export function encodeRequestControl(): Uint8Array {
  return new Uint8Array([FTMS_CP_OP.REQUEST_CONTROL]);
}

export function encodeReset(): Uint8Array {
  return new Uint8Array([FTMS_CP_OP.RESET]);
}

export function encodeTargetResistance(
  level: number,
  range?: FtmsResistanceRange,
  format: 'uint8' | 'sint16' = 'uint8',
): Uint8Array {
  const effectiveRange = range ?? DEFAULT_RESISTANCE_RANGE;
  if (!Number.isFinite(level)) {
    throw new RangeError(`Target resistance level must be finite, received ${level}`);
  }
  if (level < effectiveRange.min || level > effectiveRange.max) {
    throw new RangeError(
      `Target resistance level ${level} out of range [${effectiveRange.min}, ${effectiveRange.max}]`,
    );
  }
  const rounded = Math.round(level);

  if (format === 'sint16') {
    if (rounded < -32768 || rounded > 32767) {
      throw new RangeError(`Target resistance level ${rounded} out of sint16 bounds`);
    }
    const out = new Uint8Array(3);
    out[0] = FTMS_CP_OP.SET_TARGET_RESISTANCE;
    makeView(out).setInt16(1, rounded, true);
    return out;
  }

  if (rounded < 0 || rounded > 255) {
    throw new RangeError(`Target resistance level ${rounded} out of uint8 bounds [0, 255]`);
  }
  return new Uint8Array([FTMS_CP_OP.SET_TARGET_RESISTANCE, rounded]);
}

export function encodeTargetPower(watts: number, range?: FtmsPowerRange): Uint8Array {
  const effectiveRange = range ?? DEFAULT_POWER_RANGE;
  if (!Number.isFinite(watts)) {
    throw new RangeError(`Target power must be finite, received ${watts}`);
  }
  if (watts < effectiveRange.minW || watts > effectiveRange.maxW) {
    throw new RangeError(
      `Target power ${watts} W out of range [${effectiveRange.minW}, ${effectiveRange.maxW}] W`,
    );
  }
  const rounded = Math.round(watts);
  if (rounded < -32768 || rounded > 32767) {
    throw new RangeError(`Target power ${rounded} W out of sint16 bounds`);
  }
  const out = new Uint8Array(3);
  out[0] = FTMS_CP_OP.SET_TARGET_POWER;
  makeView(out).setInt16(1, rounded, true);
  return out;
}

export function encodeStartResume(): Uint8Array {
  return new Uint8Array([FTMS_CP_OP.START_OR_RESUME]);
}

export function encodeStopPause(action: 'stop' | 'pause'): Uint8Array {
  if (action === 'stop') {
    return new Uint8Array([FTMS_CP_OP.STOP_OR_PAUSE, FTMS_STOP_PAUSE.STOP]);
  }
  if (action === 'pause') {
    return new Uint8Array([FTMS_CP_OP.STOP_OR_PAUSE, FTMS_STOP_PAUSE.PAUSE]);
  }
  throw new RangeError(`Invalid stop/pause action: ${String(action)}`);
}

export function encodeSimulationParams(params: FtmsSimulationParams): Uint8Array {
  const { windSpeedMps, gradePct, crr, cw } = params;
  if (
    !Number.isFinite(windSpeedMps) ||
    !Number.isFinite(gradePct) ||
    !Number.isFinite(crr) ||
    !Number.isFinite(cw)
  ) {
    throw new RangeError('Simulation parameters must all be finite numbers');
  }

  const windRaw = Math.round(windSpeedMps * 1000);
  if (windRaw < -32768 || windRaw > 32767) {
    throw new RangeError(`Wind speed ${windSpeedMps} m/s out of sint16 range`);
  }

  if (gradePct < GRADE_PCT_MIN || gradePct > GRADE_PCT_MAX) {
    throw new RangeError(
      `Grade ${gradePct}% out of range [${GRADE_PCT_MIN}, ${GRADE_PCT_MAX}]%`,
    );
  }
  const gradeRaw = Math.round(gradePct * 100);
  if (gradeRaw < GRADE_RAW_MIN || gradeRaw > GRADE_RAW_MAX) {
    throw new RangeError(`Grade raw ${gradeRaw} out of range [${GRADE_RAW_MIN}, ${GRADE_RAW_MAX}]`);
  }

  const crrRaw = Math.round(crr * 10000);
  if (crr < 0 || crrRaw < 0 || crrRaw > 255) {
    throw new RangeError(`Crr ${crr} out of uint8 range [0, 0.0255]`);
  }

  const cwRaw = Math.round(cw * 100);
  if (cw < 0 || cwRaw < 0 || cwRaw > 255) {
    throw new RangeError(`Cw ${cw} out of uint8 range [0, 2.55]`);
  }

  const out = new Uint8Array(7);
  const view = makeView(out);
  out[0] = FTMS_CP_OP.SET_SIMULATION;
  view.setInt16(1, windRaw, true);
  view.setInt16(3, gradeRaw, true);
  out[5] = crrRaw;
  out[6] = cwRaw;
  return out;
}

export function encodeWheelCircumference(mm: number): Uint8Array {
  if (!Number.isFinite(mm)) {
    throw new RangeError(`Wheel circumference must be finite, received ${mm}`);
  }
  if (mm < FTMS_WHEEL_CIRCUMFERENCE_MIN_MM || mm > FTMS_WHEEL_CIRCUMFERENCE_MAX_MM) {
    throw new RangeError(
      `Wheel circumference ${mm} mm out of range [${FTMS_WHEEL_CIRCUMFERENCE_MIN_MM}, ${FTMS_WHEEL_CIRCUMFERENCE_MAX_MM}] mm`,
    );
  }
  const raw = Math.round(mm * 10);
  if (raw < 18010 || raw > 25409) {
    throw new RangeError(`Wheel circumference raw ${raw} out of valid 0.1 mm bounds [18010, 25409]`);
  }
  const out = new Uint8Array(3);
  out[0] = FTMS_CP_OP.SET_WHEEL_CIRCUMFERENCE;
  makeView(out).setUint16(1, raw, true);
  return out;
}

export function encodeSpinDownControl(action: 'start' | 'ignore'): Uint8Array {
  if (action === 'start') {
    return new Uint8Array([FTMS_CP_OP.SPIN_DOWN_CONTROL, FTMS_SPIN_DOWN_CTRL.START]);
  }
  if (action === 'ignore') {
    return new Uint8Array([FTMS_CP_OP.SPIN_DOWN_CONTROL, FTMS_SPIN_DOWN_CTRL.IGNORE]);
  }
  throw new RangeError(`Invalid spin-down control action: ${String(action)}`);
}

// ---------------------------------------------------------------------------
// Formatting Helpers
// ---------------------------------------------------------------------------

export function formatHexBytes(data: Uint8Array): string {
  return Array.from(data, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

export function formatShortUuid(uuid: number | string): string {
  if (typeof uuid === 'number') {
    return `0x${(uuid & 0xffff).toString(16).toUpperCase().padStart(4, '0')}`;
  }
  const trimmed = uuid.trim();
  const baseMatch = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(trimmed);
  if (baseMatch) {
    return `0x${baseMatch[1].toUpperCase()}`;
  }
  const shortMatch = /^(?:0x)?([0-9a-f]{4})$/i.exec(trimmed);
  if (shortMatch) {
    return `0x${shortMatch[1].toUpperCase()}`;
  }
  return trimmed;
}
