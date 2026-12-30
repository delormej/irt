/**
 * Inside Ride (IRT) ANT+ protocol encoders & decoders.
 * Supports:
 *   - Modern FE-C rollers (deviceType 0x11, period 8192, pages 0xF0/0xF1/0xF2/0xF3/0xF4/0xF5/0x37/0x30/0x31/0x32/0x33/0x36/0x47)
 *   - External ANT+ Bike Power meters on Channel 1 (deviceType 0x0B, period 8182, pages 0x10/0x11/0x12)
 */

export const DeviceType = {
  BIKE_POWER: 0x0b,
  CONTROLS: 0x10,
  FEC: 0x11,
  HEART_RATE: 0x78,
  BIKE_SPEED_CADENCE: 0x79,
  BIKE_CADENCE: 0x7a,
  BIKE_SPEED: 0x7b,
  STRIDE_SPEED_DISTANCE: 0x7c,
} as const;

export const ChannelPeriod = {
  FEC: 8192,
  BIKE_POWER: 8182,
} as const;

export const AntPage = {
  CALIBRATION_REQUEST_RESPONSE: 0x01,
  CALIBRATION_IN_PROGRESS: 0x02,
  GENERAL_FE_DATA: 0x10,
  GENERAL_SETTINGS: 0x11,
  SPECIFIC_TRAINER_DATA: 0x19,
  BASIC_RESISTANCE: 0x30,
  TARGET_POWER: 0x31,
  WIND_RESISTANCE: 0x32,
  TRACK_RESISTANCE: 0x33,
  FE_CAPABILITIES: 0x36,
  USER_CONFIGURATION: 0x37,
  REQUEST_DATA: 0x46,
  COMMAND_STATUS: 0x47,
  MANUFACTURER_INFO: 0x50,
  PRODUCT_INFO: 0x51,
  BATTERY_STATUS: 0x52,
  IRT_SPECIFIC: 0xf0,
  IRT_EXTRA_INFO: 0xf1,
  IRT_SETTINGS: 0xf2,
  IRT_POWER_ADJUST: 0xf3,
  IRT_DIAGNOSTICS: 0xf4,
  IRT_MAG_CAL: 0xf5,
  IRT_ERG_DIAG: 0xf6,
  IRT_ERG_CONTEXT: 0xf7,
  IRT_RAW_TICKS: 0xf8,
  IRT_RAW_ACCEL: 0xf9,
} as const;

export const BootResetReasonBit = {
  RESETPIN: 0x01,
  DOG: 0x02,
  SREQ: 0x04,
  LOCKUP: 0x08,
  OFF: 0x10,
  LPCOMP: 0x20,
  DIF: 0x40,
  APP_ERROR: 0x80,
} as const;

export const IrtCommand = {
  SET_WEIGHT: 0x60,
  SET_SERVO: 0x61,
  SET_DFU: 0x64,
  TOGGLE_BG_SCAN: 0x65,
  BLINK_LED: 0x66,
  SET_PARAMETER: 0x67,
  CALIBRATION: 0x68,
} as const;

export const IrtCalibrationMode = {
  ABORT: 0x00,
  MAG_OFF_FRR: 0x01,
  MAG_ON_KGAP: 0x02,
} as const;

export type IrtCalibrationModeValue =
  (typeof IrtCalibrationMode)[keyof typeof IrtCalibrationMode];

export const IrtSetParameterSubpage = {
  CHARGER: 21,
  SLEEP: 27,
  GAP_OFFSET: 32,
  MAGNET_TYPE: 33,
  ANT_CHANNELS: 34,
  BLE_CPS: 35,
  PAUSE: 36,
  RAW_STREAM: 37,
  ANT_ERG_DIAG: 38,
} as const;

export const IRT_SUBPAGE_PAUSE = IrtSetParameterSubpage.PAUSE;

export const FecFeState = {
  ASLEEP_OFF: 1,
  READY: 2,
  IN_USE: 3,
  FINISHED_PAUSED: 4,
} as const;

export const IrtSettingFlagBit = {
  BLE_CPS_ENABLED: 0x02, // user_profile_t.settings bit 1
  ANT_CTRL_ENABLED: 0x04, // user_profile_t.settings bit 2
  ANT_ERG_DIAG_ENABLED: 0x20, // user_profile_t.settings bit 5 (0x0020 = 32; natively in 0xF2 byte 7)
  ANT_BIKE_SPEED_ENABLED: 0x40, // user_profile_t.settings bit 6
} as const;

export const SETTING_ANT_ERG_DIAG_ENABLED = IrtSettingFlagBit.ANT_ERG_DIAG_ENABLED;

export const AntChannelMaskBit = {
  BIKE_SPEED: 0x01, // 0xF0:0x67:0x22 byte 3 bit 0
  REMOTE_CTRL: 0x02, // 0xF0:0x67:0x22 byte 3 bit 1
} as const;

export interface AntChannelConfig {
  bikeSpeedEnabled: boolean;
  remoteCtrlEnabled: boolean;
}

export const SERVO_LIMITS = {
  PWM_PULSE_MIN: 699,
  PWM_PULSE_MAX: 2107,
  MAX_RESISTANCE: 800,
  MIN_RESISTANCE: 1600,
  PARKED_OFF: 2000,
} as const;

export const SERVO_CALIBRATION_PRESETS = [
  { position: SERVO_LIMITS.PARKED_OFF, label: '2000 (Park)', variant: 'outlined' },
  { position: 1300, label: '1300', variant: 'tonal' },
  { position: 1150, label: '1150', variant: 'tonal' },
  { position: 1000, label: '1000', variant: 'tonal' },
  { position: SERVO_LIMITS.MAX_RESISTANCE, label: '800 (Max)', variant: 'tonal' },
] as const;

export const MIN_WIND_SPEC_FW = '2.1.5';
export const MIN_NEG_SERVO_OFFSET_FW = '2.1.5';
export const MIN_ANT_CHANNELS_FW = '2.5.0';
export const MIN_SPINDOWN_V2_FW = '2.6.0';
export const MIN_BLE_CPS_FW = '2.7.0';
export const MIN_FW_GLOBAL_PAUSE = '2.9.0';

function parseSemverParts(version: string | undefined): [number, number, number] | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const parts = trimmed.split('.').map(Number);
  return [parts[0], parts[1], parts[2] ?? 0];
}

/**
 * Strict semver comparison (`swRevision >= minVersion`).
 * Fails closed (`false`) when `swRevision` is missing, empty, or malformed.
 */
export function isFirmwareAtLeast(swRevision: string | undefined, minVersion: string): boolean {
  const actual = parseSemverParts(swRevision);
  const min = parseSemverParts(minVersion);
  if (!actual || !min) return false;
  for (let i = 0; i < 3; i += 1) {
    if (actual[i] !== min[i]) return actual[i] > min[i];
  }
  return true;
}

export function supportsStandardWindSpeed(swRevision?: string): boolean {
  return isFirmwareAtLeast(swRevision, MIN_WIND_SPEC_FW);
}

export function supportsNegativeServoOffset(swRevision?: string): boolean {
  return isFirmwareAtLeast(swRevision, MIN_NEG_SERVO_OFFSET_FW);
}

export function supportsAntChannels(swRevision?: string): boolean {
  return isFirmwareAtLeast(swRevision, MIN_ANT_CHANNELS_FW);
}

export function supportsSpinDownV2(swRevision?: string): boolean {
  return isFirmwareAtLeast(swRevision, MIN_SPINDOWN_V2_FW);
}

export function supportsBleCps(swRevision?: string): boolean {
  return isFirmwareAtLeast(swRevision, MIN_BLE_CPS_FW);
}

export function supportsGlobalPause(swRevision?: string): boolean {
  return isFirmwareAtLeast(swRevision, MIN_FW_GLOBAL_PAUSE);
}

export function decodeAntChannelsFromSettings(settingsFlags: number): AntChannelConfig {
  return {
    bikeSpeedEnabled: (settingsFlags & IrtSettingFlagBit.ANT_BIKE_SPEED_ENABLED) !== 0,
    remoteCtrlEnabled: (settingsFlags & IrtSettingFlagBit.ANT_CTRL_ENABLED) !== 0,
  };
}

export function decodeBleCpsFromSettings(settingsFlags: number): boolean {
  return (settingsFlags & IrtSettingFlagBit.BLE_CPS_ENABLED) !== 0;
}

export function decodeAntErgDiagFromSettings(settingsFlags: number): boolean {
  return (settingsFlags & IrtSettingFlagBit.ANT_ERG_DIAG_ENABLED) !== 0;
}

export function withAntErgDiagSettingFlag(settingsFlags: number, enabled: boolean): number {
  return enabled
    ? (settingsFlags | IrtSettingFlagBit.ANT_ERG_DIAG_ENABLED)
    : (settingsFlags & ~IrtSettingFlagBit.ANT_ERG_DIAG_ENABLED);
}

export type TrainerMode = 'standard' | 'resistance' | 'erg' | 'simulation';

export const RESISTANCE_MODE_LABELS: Record<number, string> = {
  0: 'Basic / %',
  1: 'Standard / Servo',
  2: 'ERG',
  3: 'Simulation',
};

/**
 * Map the 2-bit resistance mode from IRT Extra Info (Page 0xF1) to a UI TrainerMode.
 * Firmware modes (mode - 0x40):
 *   0 = RESISTANCE_SET_PERCENT  (Basic / %)
 *   1 = RESISTANCE_SET_STANDARD (Standard levels 0–9; boot default)
 *   2 = RESISTANCE_SET_ERG      (ERG / Target Power)
 *   3 = RESISTANCE_SET_SIM      (Simulation)
 */
export function resistanceModeToTrainerMode(mode?: number): TrainerMode | null {
  switch (mode) {
    case 0:
      return 'resistance';
    case 1:
      return 'standard';
    case 2:
      return 'erg';
    case 3:
      return 'simulation';
    default:
      return null;
  }
}

/**
 * Half-width of the ERG "on target" band in watts: ±max(5 W, 5% of target).
 */
export function getErgOnTargetToleranceW(targetW: number): number {
  const clamped = Math.max(0, Math.round(targetW));
  return Math.max(5, Math.round(clamped * 0.05));
}

export function isPowerOnErgTarget(actualW: number, targetW: number): boolean {
  const tolW = getErgOnTargetToleranceW(targetW);
  return Math.abs(Math.round(actualW) - Math.max(0, Math.round(targetW))) <= tolW;
}

export interface IrtExtraInfo {
  page: number;
  servoPosition: number;
  target: number;
  resistanceMode: number;
  flywheelRevs: number;
  temperature: number;
  powerMeterConnected: boolean;
}

export interface ProductInfo {
  swRevision: string;
  serialNumber: number;
}

export interface ManufacturerInfo {
  hwRevision: number;
  manufacturerId: number;
  modelNumber: number;
}

export interface BatteryStatus {
  voltage: number;
  statusCode: number;
  statusLabel: string;
  operatingHours: number;
}

export interface FecIrtSettings {
  drag: number;
  rr: number;
  servoOffset: number;
  settingsFlags: number;
}

export interface FecUserConfig {
  userWeightKg: number;
  bikeWeightKg: number;
  wheelSizeMm?: number;
}

export interface FecPowerAdjustSettings {
  powerMeterId: number;
  adjustSeconds: number;
  averageSeconds: number;
  servoSmoothingSteps: number;
  minAdjustSpeedMps: number;
}

export interface FecMagCal {
  gapOffset: number;
  kGap: number;
  uninitialized: boolean;
  version?: number;
  drumDeltaTC?: number;
  magnetType?: 'large' | 'small';
}

export interface FecWindResistance {
  windCoeffKgPerM?: number;
  windSpeedKmh?: number;
  draftingFactor?: number;
}

export interface FecTrackResistance {
  gradePct?: number;
  crr?: number;
}

export interface FecCapabilities {
  maxResistanceN?: number;
  basicResistanceSupported: boolean;
  targetPowerSupported: boolean;
  simulationSupported: boolean;
  rawCapabilities: number;
}

export interface FecCommandStatus {
  lastCommandId: number;
  sequence: number;
  status: number;
  statusLabel: string;
  data: [number, number, number, number];
}

export interface BootDiagnostics {
  bootCount: number;
  resetReasonMask: number;
  resetReasons: string[];
  hasErrorReset: boolean;
  lastErrorCode: number;
  lastLine: number;
  uptimeS: number;
  uptimeSaturated: boolean;
}

export const ErgGateFlagBit = {
  PM_PAIRED: 0x01,
  PM_VALID: 0x02,
  OFFSET_UPDATED: 0x04,
  SERVO_MOVING: 0x08,
  ACCEL_REJECT: 0x10,
  SPEED_LOW: 0x20,
  DEADBAND_HOLD: 0x40,
  POWER_LIMITED: 0x80,
} as const;

export interface ErgGateFlags {
  pmPaired: boolean;
  pmValid: boolean;
  offsetUpdated: boolean;
  servoMoving: boolean;
  accelReject: boolean;
  speedLow: boolean;
  deadbandHold: boolean;
  powerLimited: boolean;
}

export interface ErgDiagState {
  page: typeof AntPage.IRT_ERG_DIAG;
  modelSteadyWatts: number;
  avgPmWatts: number | null;
  pmOffsetWatts: number;
  gateFlags: number;
  gates: ErgGateFlags;
  adjustSeq: number;
}

export type ErgPathKind = 'model_ff' | 'pm_path' | 'deadband_hold' | 'paused';

export interface ErgDiagContext {
  page: typeof AntPage.IRT_ERG_CONTEXT;
  targetServoPos: number;
  drumDeltaTC: number;
  adjustSpeedMps: number;
  ergPath: ErgPathKind;
  powerLimit: number;
  standingFreeze: boolean;
  adjustSeq: number;
}

export type ErgDiagPairingStatus =
  | { state: 'empty' }
  | { state: 'partial'; missing: 'f6' | 'f7' }
  | { state: 'paired'; adjustSeq: number }
  | { state: 'stale'; f6Seq: number; f7Seq: number };

export interface RawStreamConfig {
  ticks: boolean;
  accel: boolean;
}

export interface RawTicksF8 {
  page: typeof AntPage.IRT_RAW_TICKS;
  seq: number;
  count: number;
  overflow: boolean;
  overflowCount: number;
  /** Flywheel tick intervals in RTC1 ticks (30.517578125 µs/LSB; 0xFFFF = saturated >= 2 s). */
  intervalsRtc: number[];
}

export type RawAccelAxis = 'X' | 'Y' | 'Z';

export interface RawAccelF9 {
  page: typeof AntPage.IRT_RAW_ACCEL;
  seq: number;
  count: number;
  overrun: boolean;
  odrHz: 50 | 100;
  fsG: 2 | 4;
  axis: RawAccelAxis;
  /** Fore-aft acceleration samples in g (1/64 g/LSB at ±2 g, 1/32 g/LSB at ±4 g). */
  samplesG: number[];
}

export type TargetPowerLimit =
  | 'at_power'
  | 'speed_too_low'
  | 'speed_too_high'
  | 'undetermined';

export interface TrainerTelemetry {
  instantPowerW?: number;
  speedMps?: number;
  cadenceRpm?: number;
  resistancePct?: number;
  elapsedTimeRaw?: number;
  distanceRaw?: number;
  targetPowerLimit?: TargetPowerLimit;
  feState?: number;
}

export interface BikePowerTelemetry {
  page: number;
  eventCount: number;
  instantPowerW?: number;
  accumulatedPowerW?: number;
  cadenceRpm?: number;
  pedalPowerPct?: number;
  pedalPowerRight?: boolean;
  wheelTicks?: number;
  crankTicks?: number;
  periodTicks?: number;
  accumulatedTorqueRaw?: number;
}

export type FecConditionCode = 'not_applicable' | 'too_low' | 'ok' | 'reserved';

export interface FecCalibrationProgress {
  zeroOffsetPending: boolean;
  spinDownPending: boolean;
  temperatureCondition: FecConditionCode;
  speedCondition: FecConditionCode;
  temperatureC?: number;
  targetSpeedMps?: number;
  targetSpinDownTimeMs?: number;
}

export interface FecCalibrationResponse {
  zeroOffsetSuccess: boolean;
  spinDownSuccess: boolean;
  temperatureC?: number;
  zeroOffset?: number;
  spinDownTimeMs?: number;
}

export type SpinDownUiStage =
  | 'idle'
  | 'starting'
  | 'warmup'
  | 'accel'
  | 'coast'
  | 'passed'
  | 'failed';

export function accumulateRollover8(prevRaw: number | null, nextRaw: number): number {
  if (prevRaw === null) return 0;
  return nextRaw >= prevRaw ? nextRaw - prevRaw : 256 - prevRaw + nextRaw;
}

const BATTERY_STATUS_LABELS: Record<number, string> = {
  1: 'New',
  2: 'Good',
  3: 'OK',
  4: 'Low',
  5: 'Critical',
  7: 'Invalid',
};

function readU16LE(b: ArrayLike<number>, offset: number): number {
  return (b[offset] | (b[offset + 1] << 8)) & 0xffff;
}

/**
 * Read a 15-bit little-endian two's complement signed integer from bits 14..0
 * (bit 15 is used as the Page 0xF2 persist flag on RX / sign extension on TX).
 */
function readS15LE(b: ArrayLike<number>, offset: number): number {
  const raw = readU16LE(b, offset) & 0x7fff;
  return (raw & 0x4000) !== 0 ? raw - 0x8000 : raw;
}

export function decodeIrtExtraInfo(data: ArrayLike<number>): IrtExtraInfo {
  const page = data[0];
  if (page !== AntPage.IRT_EXTRA_INFO) {
    throw new Error(`Unexpected extra-info page 0x${page.toString(16)}`);
  }
  return {
    page,
    servoPosition: readU16LE(data, 1),
    target: data[3] | ((data[4] & 0x3f) << 8),
    resistanceMode: (data[4] >> 6) & 0x03,
    flywheelRevs: readU16LE(data, 5),
    temperature: data[7] & 0x7f,
    powerMeterConnected: (data[7] & 0x80) !== 0,
  };
}

export function decodeProductInfo(data: ArrayLike<number>): ProductInfo {
  const supplemental = data[2];
  const main = data[3];
  const major = (main >> 4) & 0x0f;
  const minor = main & 0x0f;
  const swRevision = supplemental === 0xff ? `${major}.${minor}` : `${major}.${minor}.${supplemental}`;
  const serialNumber =
    ((data[4] | (data[5] << 8) | (data[6] << 16) | (data[7] << 24)) >>> 0);
  return { swRevision, serialNumber };
}

export function decodeManufacturerInfo(data: ArrayLike<number>): ManufacturerInfo {
  return {
    hwRevision: data[3],
    manufacturerId: readU16LE(data, 4),
    modelNumber: readU16LE(data, 6),
  };
}

export function decodeBatteryStatus(data: ArrayLike<number>): BatteryStatus {
  const coarseVoltage = data[7] & 0x0f;
  const fractionalVoltage = data[6] / 256;
  const statusCode = (data[7] >> 4) & 0x07;
  const rawTime = data[3] | (data[4] << 8) | (data[5] << 16);
  const res2s = (data[7] & 0x80) !== 0;
  const operatingHours = (rawTime * (res2s ? 2 : 16)) / 3600;
  return {
    voltage: coarseVoltage + fractionalVoltage,
    statusCode,
    statusLabel: BATTERY_STATUS_LABELS[statusCode] ?? `Unknown (${statusCode})`,
    operatingHours,
  };
}

export function decodeFecIrtSettings(data: ArrayLike<number>): FecIrtSettings {
  return {
    drag: readU16LE(data, 1) / 1_000_000,
    rr: readU16LE(data, 3) / 1_000,
    servoOffset: readS15LE(data, 5),
    settingsFlags: data[7],
  };
}

const COMMAND_STATUS_LABELS: Record<number, string> = {
  0: 'Pass',
  1: 'Fail',
  2: 'Not Supported',
  3: 'Rejected',
  4: 'Pending',
  0xff: 'Uninitialized',
};

/**
 * Decode ANT+ FE-C Page 0x32 (Wind Resistance).
 * Uses standard ANT+ FE-C offset-127 wind speed encoding (0..254 => -127..+127 km/h, 0xFF => invalid).
 */
export function decodeWindResistance(data: ArrayLike<number>): FecWindResistance {
  if (data.length < 8) {
    throw new Error(`Wind resistance payload too short (${data.length} < 8)`);
  }
  if (data[0] !== AntPage.WIND_RESISTANCE) {
    throw new Error(`Unexpected wind resistance page 0x${data[0].toString(16)}`);
  }
  const rawCoeff = data[5] & 0xff;
  const rawSpeed = data[6] & 0xff;
  const rawDraft = data[7] & 0xff;
  return {
    windCoeffKgPerM: rawCoeff <= 186 ? Number((rawCoeff * 0.01).toFixed(2)) : undefined,
    windSpeedKmh: rawSpeed === 0xff ? undefined : rawSpeed - 127,
    draftingFactor: rawDraft <= 100 ? Number((rawDraft * 0.01).toFixed(2)) : undefined,
  };
}

/**
 * Decode ANT+ FE-C Page 0x33 (Track Resistance).
 */
export function decodeTrackResistance(data: ArrayLike<number>): FecTrackResistance {
  if (data.length < 8) {
    throw new Error(`Track resistance payload too short (${data.length} < 8)`);
  }
  if (data[0] !== AntPage.TRACK_RESISTANCE) {
    throw new Error(`Unexpected track resistance page 0x${data[0].toString(16)}`);
  }
  const rawGrade = readU16LE(data, 5);
  const rawCrr = data[7] & 0xff;
  return {
    gradePct:
      rawGrade === 0xffff || rawGrade > 40000
        ? undefined
        : Number((rawGrade * 0.01 - 200.0).toFixed(2)),
    crr: rawCrr === 0xff ? undefined : Number((rawCrr * 0.00005).toFixed(5)),
  };
}

/**
 * Decode ANT+ FE-C Page 0x36 (FE Capabilities).
 * Ignores reserved bytes 1..4 so both <= v2.1.4 (0x00) and v2.1.5+ (0xFF) decode identically.
 */
export function decodeFeCapabilities(data: ArrayLike<number>): FecCapabilities {
  if (data.length < 8) {
    throw new Error(`FE capabilities payload too short (${data.length} < 8)`);
  }
  if (data[0] !== AntPage.FE_CAPABILITIES) {
    throw new Error(`Unexpected FE capabilities page 0x${data[0].toString(16)}`);
  }
  const rawMax = readU16LE(data, 5);
  const rawCapabilities = data[7] & 0xff;
  return {
    maxResistanceN: rawMax === 0xffff ? undefined : rawMax,
    basicResistanceSupported: (rawCapabilities & 0x01) !== 0,
    targetPowerSupported: (rawCapabilities & 0x02) !== 0,
    simulationSupported: (rawCapabilities & 0x04) !== 0,
    rawCapabilities,
  };
}

/**
 * Decode ANT+ FE-C Page 0x47 (Command Status).
 */
export function decodeCommandStatus(data: ArrayLike<number>): FecCommandStatus {
  if (data.length < 8) {
    throw new Error(`Command status payload too short (${data.length} < 8)`);
  }
  if (data[0] !== AntPage.COMMAND_STATUS) {
    throw new Error(`Unexpected command status page 0x${data[0].toString(16)}`);
  }
  const status = data[3] & 0xff;
  return {
    lastCommandId: data[1] & 0xff,
    sequence: data[2] & 0xff,
    status,
    statusLabel: COMMAND_STATUS_LABELS[status] ?? `Unknown (${status})`,
    data: [data[4] & 0xff, data[5] & 0xff, data[6] & 0xff, data[7] & 0xff],
  };
}

export function decodeFecUserConfig(data: ArrayLike<number>): FecUserConfig {
  const wheelDiameterCm = data[6];
  const wheelDiameterOffsetMm = (data[4] >> 4) & 0x0f;
  const wheelSizeMm =
    wheelDiameterCm !== 0xff
      ? Math.round(
          (wheelDiameterCm * 10 + (wheelDiameterOffsetMm !== 0x0f ? wheelDiameterOffsetMm : 0)) *
            3.14,
        )
      : undefined;
  return {
    userWeightKg: readU16LE(data, 1) / 100,
    bikeWeightKg: ((data[4] & 0x0f) | (data[5] << 4)) * 0.05,
    ...(wheelSizeMm !== undefined ? { wheelSizeMm } : {}),
  };
}

export function decodeFecPowerAdjust(data: ArrayLike<number>): FecPowerAdjustSettings {
  return {
    powerMeterId: readU16LE(data, 1),
    adjustSeconds: data[3],
    averageSeconds: data[4],
    servoSmoothingSteps: data[5],
    minAdjustSpeedMps: data[6],
  };
}

export function decodeFecMagCal(data: ArrayLike<number>): FecMagCal {
  if (data.length < 8) {
    throw new Error(`Magnet calibration payload too short (${data.length} < 8)`);
  }
  const page = data[0];
  if (page !== AntPage.IRT_MAG_CAL) {
    throw new Error(`Unexpected magnet calibration page 0x${page.toString(16)}`);
  }
  const rawGap = readU16LE(data, 1);
  const gapOffset = rawGap >= 0x8000 ? rawGap - 0x10000 : rawGap;
  const uninitialized = gapOffset === -1;
  const kGap =
    gapOffset === 0 || gapOffset === -1
      ? 1.0
      : Math.min(2.5, Math.max(0.25, 1.0 + gapOffset / 1000.0));
  const rawVersion = data[3] & 0xff;
  // Bytes 4–5 are reserved (0xFFFF) in FW >= 2.9.4 (previously unused v_pk0 in v2.1.4–v2.9.3).
  const rawDeltaT = data[6] & 0xff;
  const rawMagnetType = data[7] & 0xff;
  const magnetType: 'large' | 'small' | undefined =
    rawMagnetType === 0x00 ? 'large' : rawMagnetType === 0x01 ? 'small' : undefined;
  return {
    gapOffset,
    kGap,
    uninitialized,
    version: rawVersion === 0xff ? undefined : rawVersion,
    drumDeltaTC: rawDeltaT === 0xff ? undefined : rawDeltaT * 0.5,
    ...(magnetType !== undefined ? { magnetType } : {}),
  };
}

const BOOT_RESET_REASON_ENTRIES: ReadonlyArray<readonly [number, string]> = [
  [BootResetReasonBit.RESETPIN, 'PIN'],
  [BootResetReasonBit.DOG, 'WDT'],
  [BootResetReasonBit.SREQ, 'SREQ'],
  [BootResetReasonBit.LOCKUP, 'LOCKUP'],
  [BootResetReasonBit.OFF, 'OFF'],
  [BootResetReasonBit.LPCOMP, 'LPCOMP'],
  [BootResetReasonBit.DIF, 'DIF'],
  [BootResetReasonBit.APP_ERROR, 'APP_ERROR'],
];

const BOOT_ERROR_RESET_MASK =
  BootResetReasonBit.APP_ERROR | BootResetReasonBit.LOCKUP | BootResetReasonBit.DOG;

export function decodeBootResetReasons(mask: number): string[] {
  const m = mask & 0xff;
  if (m === 0) return ['POR'];
  const reasons: string[] = [];
  for (const [bit, label] of BOOT_RESET_REASON_ENTRIES) {
    if ((m & bit) !== 0) {
      reasons.push(label);
    }
  }
  return reasons;
}

export function decodeBootDiagnostics(data: ArrayLike<number>): BootDiagnostics {
  if (data.length < 8) {
    throw new Error(`Boot diagnostics payload too short (${data.length} < 8)`);
  }
  const page = data[0];
  if (page !== AntPage.IRT_DIAGNOSTICS) {
    throw new Error(`Unexpected boot diagnostics page 0x${page.toString(16)}`);
  }
  const bootCount = data[1] & 0xff;
  const resetReasonMask = data[2] & 0xff;
  const lastErrorCode = readU16LE(data, 3);
  const lastLine = readU16LE(data, 5);
  const uptimeS = data[7] & 0xff;
  return {
    bootCount,
    resetReasonMask,
    resetReasons: decodeBootResetReasons(resetReasonMask),
    hasErrorReset: (resetReasonMask & BOOT_ERROR_RESET_MASK) !== 0,
    lastErrorCode,
    lastLine,
    uptimeS,
    uptimeSaturated: uptimeS === 255,
  };
}

export function detectMidSessionReboot(
  prev: BootDiagnostics | null,
  next: BootDiagnostics,
): { rebooted: boolean; reason?: 'boot_count_jump' | 'uptime_drop' } {
  if (!prev) return { rebooted: false };
  if (next.bootCount > prev.bootCount) {
    return { rebooted: true, reason: 'boot_count_jump' };
  }
  if (next.uptimeS < prev.uptimeS && prev.uptimeS - next.uptimeS >= 5) {
    return { rebooted: true, reason: 'uptime_drop' };
  }
  if (next.bootCount < prev.bootCount) {
    return { rebooted: true, reason: 'boot_count_jump' };
  }
  return { rebooted: false };
}

const ERG_PATH_KINDS: readonly ErgPathKind[] = [
  'model_ff',
  'pm_path',
  'deadband_hold',
  'paused',
];

export function decodeErgGateFlags(gateFlags: number): ErgGateFlags {
  const mask = gateFlags & 0xff;
  return {
    pmPaired: (mask & ErgGateFlagBit.PM_PAIRED) !== 0,
    pmValid: (mask & ErgGateFlagBit.PM_VALID) !== 0,
    offsetUpdated: (mask & ErgGateFlagBit.OFFSET_UPDATED) !== 0,
    servoMoving: (mask & ErgGateFlagBit.SERVO_MOVING) !== 0,
    accelReject: (mask & ErgGateFlagBit.ACCEL_REJECT) !== 0,
    speedLow: (mask & ErgGateFlagBit.SPEED_LOW) !== 0,
    deadbandHold: (mask & ErgGateFlagBit.DEADBAND_HOLD) !== 0,
    powerLimited: (mask & ErgGateFlagBit.POWER_LIMITED) !== 0,
  };
}

/**
 * Decode Phase 20.2 Page 0xF6 (ERG/PM loop state, 8 bytes LE).
 */
export function decodeErgDiagF6(data: ArrayLike<number>): ErgDiagState {
  if (data.length < 8) {
    throw new Error(`ERG diagnostics (0xF6) payload too short (${data.length} < 8)`);
  }
  const page = data[0] & 0xff;
  if (page !== AntPage.IRT_ERG_DIAG) {
    throw new Error(`Unexpected ERG diagnostics page 0x${page.toString(16)}`);
  }
  const rawModel = readU16LE(data, 1);
  const modelSteadyWatts = rawModel >= 0x8000 ? rawModel - 0x10000 : rawModel;
  const rawAvgPm = readU16LE(data, 3);
  const avgPmWatts = rawAvgPm === 0xffff ? null : rawAvgPm;
  const rawOffset = data[5] & 0xff;
  const signedOffset = rawOffset >= 0x80 ? rawOffset - 0x100 : rawOffset;
  const pmOffsetWatts = signedOffset * 2;
  const gateFlags = data[6] & 0xff;
  const adjustSeq = data[7] & 0xff;

  return {
    page: AntPage.IRT_ERG_DIAG,
    modelSteadyWatts,
    avgPmWatts,
    pmOffsetWatts,
    gateFlags,
    gates: decodeErgGateFlags(gateFlags),
    adjustSeq,
  };
}

/**
 * Decode Phase 20.2 Page 0xF7 (actuation/thermal context & standing freeze, 8 bytes LE).
 */
export function decodeErgDiagF7(data: ArrayLike<number>): ErgDiagContext {
  if (data.length < 8) {
    throw new Error(`ERG context (0xF7) payload too short (${data.length} < 8)`);
  }
  const page = data[0] & 0xff;
  if (page !== AntPage.IRT_ERG_CONTEXT) {
    throw new Error(`Unexpected ERG context page 0x${page.toString(16)}`);
  }
  const targetServoPos = readU16LE(data, 1);
  const drumDeltaTC = (data[3] & 0xff) * 0.5;
  const adjustSpeedMps = readU16LE(data, 4) / 1000;
  const byte6 = data[6] & 0xff;
  const ergPath = ERG_PATH_KINDS[byte6 & 0x03];
  const powerLimit = (byte6 >> 2) & 0x03;
  const standingFreeze = Boolean(byte6 & 0x10);
  const adjustSeq = data[7] & 0xff;

  return {
    page: AntPage.IRT_ERG_CONTEXT,
    targetServoPos,
    drumDeltaTC,
    adjustSpeedMps,
    ergPath,
    powerLimit,
    standingFreeze,
    adjustSeq,
  };
}

export function evaluateErgDiagPairing(
  f6: ErgDiagState | null,
  f7: ErgDiagContext | null,
): ErgDiagPairingStatus {
  if (!f6 && !f7) return { state: 'empty' };
  if (!f6) return { state: 'partial', missing: 'f6' };
  if (!f7) return { state: 'partial', missing: 'f7' };
  if (f6.adjustSeq === f7.adjustSeq) {
    return { state: 'paired', adjustSeq: f6.adjustSeq };
  }
  return { state: 'stale', f6Seq: f6.adjustSeq, f7Seq: f7.adjustSeq };
}

/**
 * Decode Phase 19B / 20.3 raw flywheel tick packet 0xF8 (4..20 bytes, LE).
 * Byte 0: 0xF8
 * Byte 1: seq (uint8)
 * Byte 2: bits[3:0] count (0..8), bit7 overflow
 * Byte 3: overflowCount (uint8)
 * Bytes 4..(4+2*count-1): count × uint16 LE RTC1 intervals (30.517578125 µs/LSB; 0xFFFF >= 2 s)
 */
export function decodeRawTicksF8(bytes: ArrayLike<number>): RawTicksF8 {
  if (bytes.length < 4 || bytes.length > 20) {
    throw new RangeError(`Raw ticks (0xF8) length must be 4..20 bytes, got ${bytes.length}`);
  }
  const page = bytes[0] & 0xff;
  if (page !== AntPage.IRT_RAW_TICKS) {
    throw new Error(`Unexpected raw ticks page 0x${page.toString(16)}`);
  }
  const seq = bytes[1] & 0xff;
  const flagsCount = bytes[2] & 0xff;
  const count = flagsCount & 0x0f;
  const overflow = (flagsCount & 0x80) !== 0;
  const overflowCount = bytes[3] & 0xff;
  if (count > 8 || bytes.length < 4 + count * 2) {
    throw new RangeError(
      `Raw ticks (0xF8) count=${count} invalid for packet length ${bytes.length}`,
    );
  }
  const intervalsRtc: number[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    intervalsRtc[i] = readU16LE(bytes, 4 + i * 2);
  }
  return {
    page: AntPage.IRT_RAW_TICKS,
    seq,
    count,
    overflow,
    overflowCount,
    intervalsRtc,
  };
}

const RAW_ACCEL_AXES: readonly RawAccelAxis[] = ['X', 'Y', 'Z'];

/**
 * Decode Phase 19B MMA8652FC raw accelerometer FIFO batch packet 0xF9 (4..20 bytes).
 * Byte 0: 0xF9
 * Byte 1: seq (uint8)
 * Byte 2: bits[4:0] count (0..16), bit7 overrun (F_OVR)
 * Byte 3: bits[1:0] fsCode (0=±2g -> 1/64 g/LSB, 1=±4g -> 1/32 g/LSB),
 *         bits[3:2] axisCode (0=X, 1=Y, 2=Z),
 *         bits[7:4] odrCode (0=50 Hz, 1=100 Hz)
 * Bytes 4..(4+count-1): count × int8 samples
 */
export function decodeRawAccelF9(bytes: ArrayLike<number>): RawAccelF9 {
  if (bytes.length < 4 || bytes.length > 20) {
    throw new RangeError(`Raw accel (0xF9) length must be 4..20 bytes, got ${bytes.length}`);
  }
  const page = bytes[0] & 0xff;
  if (page !== AntPage.IRT_RAW_ACCEL) {
    throw new Error(`Unexpected raw accel page 0x${page.toString(16)}`);
  }
  const seq = bytes[1] & 0xff;
  const flagsCount = bytes[2] & 0xff;
  const count = flagsCount & 0x1f;
  const overrun = (flagsCount & 0x80) !== 0;
  if (count > 16 || bytes.length < 4 + count) {
    throw new RangeError(
      `Raw accel (0xF9) count=${count} invalid for packet length ${bytes.length}`,
    );
  }
  const meta = bytes[3] & 0xff;
  const fsCode = meta & 0x03;
  const fsG: 2 | 4 = fsCode === 1 ? 4 : 2;
  const lsbG = fsG === 4 ? 1 / 32 : 1 / 64;
  const axisCode = (meta >> 2) & 0x03;
  const axis: RawAccelAxis = RAW_ACCEL_AXES[axisCode] ?? 'X';
  const odrHz: 50 | 100 = ((meta >> 4) & 0x0f) === 1 ? 100 : 50;

  const samplesG: number[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const raw = bytes[4 + i] & 0xff;
    const signed = raw >= 0x80 ? raw - 0x100 : raw;
    samplesG[i] = signed * lsbG;
  }
  return {
    page: AntPage.IRT_RAW_ACCEL,
    seq,
    count,
    overrun,
    odrHz,
    fsG,
    axis,
    samplesG,
  };
}

const FEC_TARGET_POWER_LIMITS: readonly TargetPowerLimit[] = [
  'at_power',
  'speed_too_low',
  'speed_too_high',
  'undetermined',
];

export function decodeTrainerTelemetry(
  data: ArrayLike<number>,
  deviceType: number = DeviceType.FEC,
): TrainerTelemetry {
  if (deviceType !== DeviceType.FEC) return {};
  const page = data[0];
  if (page === AntPage.GENERAL_FE_DATA) {
    return {
      elapsedTimeRaw: data[2],
      distanceRaw: data[3],
      speedMps: readU16LE(data, 4) / 1000,
      feState: (data[7] >> 4) & 0x07,
    };
  }
  if (page === AntPage.GENERAL_SETTINGS) {
    return {
      resistancePct: data[6] === 0xff ? undefined : data[6] / 2,
    };
  }
  if (page === AntPage.SPECIFIC_TRAINER_DATA) {
    const cadence = data[2];
    const limitCode = data[7] & 0x03;
    return {
      cadenceRpm: cadence === 0xff ? undefined : cadence,
      instantPowerW: ((data[6] & 0x0f) << 8) | data[5],
      targetPowerLimit: FEC_TARGET_POWER_LIMITS[limitCode],
    };
  }
  return {};
}

/**
 * Decode standard ANT+ Bike Power pages (0x10 Power-Only, 0x11 Wheel Torque, 0x12 Crank Torque).
 * Returns null for unrecognized pages.
 */
export function decodeBikePowerData(data: ArrayLike<number>): BikePowerTelemetry | null {
  const page = data[0];
  if (page === 0x10) {
    const pedalRaw = data[2];
    const hasPedal = pedalRaw !== 0xff;
    const cadence = data[3];
    return {
      page,
      eventCount: data[1],
      pedalPowerPct: hasPedal ? pedalRaw & 0x7f : undefined,
      pedalPowerRight: hasPedal ? (pedalRaw & 0x80) !== 0 : undefined,
      cadenceRpm: cadence === 0xff ? undefined : cadence,
      accumulatedPowerW: readU16LE(data, 4),
      instantPowerW: readU16LE(data, 6),
    };
  }
  if (page === 0x11) {
    const cadence = data[3];
    return {
      page,
      eventCount: data[1],
      wheelTicks: data[2],
      cadenceRpm: cadence === 0xff ? undefined : cadence,
      periodTicks: readU16LE(data, 4),
      accumulatedTorqueRaw: readU16LE(data, 6),
    };
  }
  if (page === 0x12) {
    const cadence = data[3];
    return {
      page,
      eventCount: data[1],
      crankTicks: data[2],
      cadenceRpm: cadence === 0xff ? undefined : cadence,
      periodTicks: readU16LE(data, 4),
      accumulatedTorqueRaw: readU16LE(data, 6),
    };
  }
  return null;
}

const FEC_CONDITION_CODES: readonly FecConditionCode[] = [
  'not_applicable',
  'too_low',
  'ok',
  'reserved',
];

/**
 * Decode ANT+ FE-C calibration temperature byte (0.5 °C resolution, -25.0 °C offset, 0xFF invalid).
 */
export function decodeFecCalibrationTemp(raw: number): number | undefined {
  const b = raw & 0xff;
  if (b === 0xff) return undefined;
  return b * 0.5 - 25.0;
}

/**
 * Decode ANT+ FE-C Page 0x02 (Calibration In Progress).
 */
export function decodeFecCalibrationProgress(data: ArrayLike<number>): FecCalibrationProgress {
  if (data.length < 8) {
    throw new Error(`Calibration progress payload too short (${data.length} < 8)`);
  }
  const page = data[0];
  if (page !== AntPage.CALIBRATION_IN_PROGRESS) {
    throw new Error(`Unexpected calibration progress page 0x${page.toString(16)}`);
  }
  const status = data[1] & 0xff;
  const conditions = data[2] & 0xff;
  const rawTargetSpeed = readU16LE(data, 4);
  const rawTargetTime = readU16LE(data, 6);
  return {
    zeroOffsetPending: (status & 0x40) !== 0,
    spinDownPending: (status & 0x80) !== 0,
    temperatureCondition: FEC_CONDITION_CODES[(conditions >> 4) & 0x03],
    speedCondition: FEC_CONDITION_CODES[(conditions >> 6) & 0x03],
    temperatureC: decodeFecCalibrationTemp(data[3]),
    targetSpeedMps: rawTargetSpeed === 0xffff ? undefined : rawTargetSpeed / 1000,
    targetSpinDownTimeMs: rawTargetTime === 0xffff ? undefined : rawTargetTime,
  };
}

/**
 * Decode ANT+ FE-C Page 0x01 (Calibration Request and Response — trainer TX response).
 */
export function decodeFecCalibrationResponse(data: ArrayLike<number>): FecCalibrationResponse {
  if (data.length < 8) {
    throw new Error(`Calibration response payload too short (${data.length} < 8)`);
  }
  const page = data[0];
  if (page !== AntPage.CALIBRATION_REQUEST_RESPONSE) {
    throw new Error(`Unexpected calibration response page 0x${page.toString(16)}`);
  }
  const resp = data[1] & 0xff;
  const rawZeroOffset = readU16LE(data, 4);
  const rawSpinDownMs = readU16LE(data, 6);
  return {
    zeroOffsetSuccess: (resp & 0x40) !== 0,
    spinDownSuccess: (resp & 0x80) !== 0,
    temperatureC: decodeFecCalibrationTemp(data[3]),
    zeroOffset: rawZeroOffset === 0xffff ? undefined : rawZeroOffset,
    spinDownTimeMs: rawSpinDownMs === 0xffff ? undefined : rawSpinDownMs,
  };
}

/**
 * Derive guided Spin-Down Calibration UI stage from local request state and incoming
 * ANT+ FE-C Page 0x02 (progress) / Page 0x01 (response) packets.
 */
export function deriveSpinDownUiStage(input: {
  requested: boolean;
  progress: FecCalibrationProgress | null;
  response: FecCalibrationResponse | null;
}): SpinDownUiStage {
  if (input.response !== null) {
    return input.response.spinDownSuccess ? 'passed' : 'failed';
  }
  if (input.progress !== null && input.progress.spinDownPending) {
    if (input.progress.temperatureCondition === 'too_low') {
      return 'warmup';
    }
    if (input.progress.speedCondition === 'ok') {
      return 'coast';
    }
    if (input.progress.speedCondition === 'too_low') {
      return 'accel';
    }
    if (input.progress.temperatureCondition === 'ok') {
      return 'accel';
    }
  }
  return input.requested ? 'starting' : 'idle';
}

// --- Encoders ---

/**
 * Encode standard ANT+ FE-C Page 0x01 Calibration Request.
 * Defaults to Spin-Down only (`[0x01, 0x80, 0x00, ...]`).
 */
export function encodeFecCalibrationRequest(opts?: {
  spinDown?: boolean;
  zeroOffset?: boolean;
}): Uint8Array {
  const spinDown = opts?.spinDown ?? true;
  const zeroOffset = opts?.zeroOffset ?? false;
  const mask = (spinDown ? 0x80 : 0x00) | (zeroOffset ? 0x40 : 0x00);
  return new Uint8Array([
    AntPage.CALIBRATION_REQUEST_RESPONSE,
    mask,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
}

/**
 * Encode IRT vendor Page 0xF0 command 0x68 (Spin-Down Calibration control).
 * Modes: 0x00 Abort, 0x01 Mag-OFF F_rr (servo 2000), 0x02 Mag-ON k_gap (servo 1100).
 * Flags: bit 0 (0x01) = skip_warmup (cleared automatically for Abort).
 */
export function encodeIrtCalibrationCommand(
  mode: IrtCalibrationModeValue,
  opts?: { skipWarmup?: boolean },
): Uint8Array {
  if (
    mode !== IrtCalibrationMode.ABORT &&
    mode !== IrtCalibrationMode.MAG_OFF_FRR &&
    mode !== IrtCalibrationMode.MAG_ON_KGAP
  ) {
    throw new RangeError(`Invalid IRT calibration mode: ${String(mode)}`);
  }
  const flags = mode !== IrtCalibrationMode.ABORT && opts?.skipWarmup ? 0x01 : 0x00;
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.CALIBRATION,
    mode,
    flags,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
}

export function encodeIrtSpecificCommand(command: number, value?: number): Uint8Array {
  const raw = value === undefined ? 0xffff : value;
  if (raw < 0 || raw > 0xffff) {
    throw new RangeError(`Command value out of range (0..65535): ${raw}`);
  }
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    command & 0xff,
    0xff,
    raw & 0xff,
    (raw >> 8) & 0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

export function encodeSetServoPosition(position: number): Uint8Array {
  return encodeIrtSpecificCommand(IrtCommand.SET_SERVO, Math.round(position));
}

export function encodeBlinkLed(): Uint8Array {
  return encodeIrtSpecificCommand(IrtCommand.BLINK_LED);
}

export function encodeSetDfuMode(): Uint8Array {
  return encodeIrtSpecificCommand(IrtCommand.SET_DFU);
}

export function encodeBasicResistance(percent: number): Uint8Array {
  if (percent < 0 || percent > 100) {
    throw new RangeError(`Basic resistance must be 0..100%, got ${percent}`);
  }
  const raw = Math.round(percent * 2) & 0xff;
  return new Uint8Array([AntPage.BASIC_RESISTANCE, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, raw]);
}

export function encodeTargetPower(watts: number): Uint8Array {
  if (watts < 0 || watts > 4000) {
    throw new RangeError(`Target power must be 0..4000 W, got ${watts}`);
  }
  const raw = Math.round(watts * 4);
  return new Uint8Array([
    AntPage.TARGET_POWER,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    raw & 0xff,
    (raw >> 8) & 0xff,
  ]);
}

export function encodeTrackResistance(gradePct: number, crr = 0.004): Uint8Array {
  if (!Number.isFinite(gradePct) || gradePct < -200 || gradePct > 200) {
    throw new RangeError(`Grade must be -200..200%, got ${gradePct}`);
  }
  if (!Number.isFinite(crr) || crr < 0 || crr > 0.0127) {
    throw new RangeError(`Crr must be 0..0.0127, got ${crr}`);
  }
  const simGrade = Math.round(gradePct * 100) + 20000;
  const simCrr = Math.round(crr / 0.00005) & 0xff;
  return new Uint8Array([
    AntPage.TRACK_RESISTANCE,
    0xff,
    0xff,
    0xff,
    0xff,
    simGrade & 0xff,
    (simGrade >> 8) & 0xff,
    simCrr,
  ]);
}

/**
 * Encode ANT+ FE-C Page 0x32 (Wind Resistance) using standard offset-127 wind speed.
 * Omitted fields encode as 0xFF (use trainer default).
 */
export function encodeWindResistance(opts: {
  windCoeffKgPerM?: number;
  windSpeedKmh?: number;
  draftingFactor?: number;
}): Uint8Array {
  let rawCoeff = 0xff;
  if (opts.windCoeffKgPerM !== undefined) {
    if (!Number.isFinite(opts.windCoeffKgPerM) || opts.windCoeffKgPerM < 0 || opts.windCoeffKgPerM > 1.86) {
      throw new RangeError(`Wind coefficient must be 0..1.86 kg/m, got ${opts.windCoeffKgPerM}`);
    }
    rawCoeff = Math.round(opts.windCoeffKgPerM * 100) & 0xff;
  }

  let rawSpeed = 0xff;
  if (opts.windSpeedKmh !== undefined) {
    if (!Number.isFinite(opts.windSpeedKmh) || opts.windSpeedKmh < -127 || opts.windSpeedKmh > 127) {
      throw new RangeError(`Wind speed must be -127..+127 km/h, got ${opts.windSpeedKmh}`);
    }
    rawSpeed = (Math.round(opts.windSpeedKmh) + 127) & 0xff;
  }

  let rawDraft = 0xff;
  if (opts.draftingFactor !== undefined) {
    if (!Number.isFinite(opts.draftingFactor) || opts.draftingFactor < 0 || opts.draftingFactor > 1.0) {
      throw new RangeError(`Drafting factor must be 0..1.00, got ${opts.draftingFactor}`);
    }
    rawDraft = Math.round(opts.draftingFactor * 100) & 0xff;
  }

  return new Uint8Array([
    AntPage.WIND_RESISTANCE,
    0xff,
    0xff,
    0xff,
    0xff,
    rawCoeff,
    rawSpeed,
    rawDraft,
  ]);
}

/**
 * Encode IRT vendor Page 0xF0 / 0x67 / Subpage 27 (0x1B) — Put roller into deep sleep.
 */
export function encodeDeviceSleep(): Uint8Array {
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.SLEEP,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode IRT vendor Page 0xF0 / 0x67 / Subpage 21 (0x15) — Toggle battery charger (blind toggle).
 */
export function encodeToggleCharger(): Uint8Array {
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.CHARGER,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode IRT vendor Page 0xF0 / 0x65 — Toggle Power Meter background scanning (debug command).
 */
export function encodeToggleBgScan(): Uint8Array {
  return encodeIrtSpecificCommand(IrtCommand.TOGGLE_BG_SCAN);
}

export function encodeRequestDataPage(pageNumber: number, subpage = 0xff): Uint8Array {
  return new Uint8Array([
    AntPage.REQUEST_DATA,
    0xff,
    0xff,
    subpage & 0xff,
    0xff,
    0x80,
    pageNumber & 0xff,
    0x01,
  ]);
}

// --- FE-C Write Encoders ---

/**
 * Encode FE-C Magnet Gap Offset write via Page 0xF0 / SET_PARAMETER (0x67) / Subpage 32 (0x20).
 * Firmware v2.0.0+ stores `gap_offset` as signed int16 in 0.1% steps (k_gap = 1 + gap_offset / 1000).
 */
export function encodeFecWriteGapOffset(gapOffset: number): Uint8Array {
  if (!Number.isFinite(gapOffset) || !Number.isInteger(gapOffset) || gapOffset < -750 || gapOffset > 1500) {
    throw new RangeError(`Gap offset must be a whole number in -750..1500, got ${gapOffset}`);
  }
  if (gapOffset === -1) {
    throw new RangeError('-1 is reserved (uninitialized flash sentinel)');
  }
  const raw = gapOffset & 0xffff;
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.GAP_OFFSET,
    raw & 0xff,
    (raw >> 8) & 0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode FE-C Magnet Type write via Page 0xF0 / SET_PARAMETER (0x67) / Subpage 33 (0x21).
 * Byte 3: 0x00 = Large (30 mm), 0x01 = Small (17x10 mm).
 */
export function encodeFecWriteMagnetType(type: 'large' | 'small'): Uint8Array {
  if (type !== 'large' && type !== 'small') {
    throw new RangeError(`Invalid magnet type "${String(type)}"; expected "large" or "small"`);
  }
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.MAGNET_TYPE,
    type === 'small' ? 0x01 : 0x00,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode FE-C ANT+ auxiliary channel mask write via Page 0xF0 / SET_PARAMETER (0x67) / Subpage 34 (0x22).
 * Byte 3: bit 0 (0x01) = Bike Speed (Ch 3), bit 1 (0x02) = Handlebar Remote (Ch 2).
 */
export function encodeFecWriteAntChannels(opts: AntChannelConfig): Uint8Array {
  if (typeof opts.bikeSpeedEnabled !== 'boolean' || typeof opts.remoteCtrlEnabled !== 'boolean') {
    throw new RangeError(
      'ANT+ channel options must be strict booleans (bikeSpeedEnabled, remoteCtrlEnabled)',
    );
  }
  const mask =
    (opts.bikeSpeedEnabled ? AntChannelMaskBit.BIKE_SPEED : 0) |
    (opts.remoteCtrlEnabled ? AntChannelMaskBit.REMOTE_CTRL : 0);
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.ANT_CHANNELS,
    mask,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode BLE Cycling Power Service (0x1818) toggle command via Page 0xF0 / SET_PARAMETER (0x67) / Subpage 35 (0x23).
 * Byte 3: 0x00 = OFF (FTMS-only), 0x01 = ON (expose BLE CPS 0x1818).
 */
export function encodeFecWriteBleCps(enabled: boolean): Uint8Array {
  if (typeof enabled !== 'boolean') {
    throw new RangeError('BLE CPS option must be a strict boolean');
  }
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.BLE_CPS,
    enabled ? 0x01 : 0x00,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode Phase 19B / 20.3 BLE Admin raw capture stream control via Page 0xF0 / SET_PARAMETER (0x67) / Subpage 37 (0x25).
 * Byte 3 flags: bit0 (0x01) = 0xF8 flywheel tick stream, bit1 (0x02) = 0xF9 50 Hz accel stream (0x00 = stop both).
 */
export function encodeRawStreamCmd(opts: RawStreamConfig): Uint8Array {
  if (typeof opts.ticks !== 'boolean' || typeof opts.accel !== 'boolean') {
    throw new RangeError('Raw stream options must be strict booleans (ticks, accel)');
  }
  const flags = (opts.ticks ? 0x01 : 0x00) | (opts.accel ? 0x02 : 0x00);
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.RAW_STREAM,
    flags,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode ANT+ FE-C ERG Diagnostics (0xF6/0xF7) broadcast toggle via Page 0xF0 / SET_PARAMETER (0x67) / Subpage 38 (0x26).
 * Byte 3: 0x00 = OFF, 0x01 = ON (persists to flash, takes effect immediately; reflected in Page 0xF2 byte 7 bit 5 / 0x20).
 */
export function encodeAntErgDiagWrite(enabled: boolean): Uint8Array {
  if (typeof enabled !== 'boolean') {
    throw new RangeError('ANT+ ERG Diagnostics option must be a strict boolean');
  }
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IrtSetParameterSubpage.ANT_ERG_DIAG,
    enabled ? 0x01 : 0x00,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

/**
 * Encode global firmware Pause/Resume control via Page 0xF0 / SET_PARAMETER (0x67) / Subpage 36 (0x24).
 * Byte 3: 0x00 = Resume, 0x01 = Pause.
 */
export function encodePauseControl(paused: boolean): Uint8Array {
  if (typeof paused !== 'boolean') {
    throw new RangeError('Pause control option must be a strict boolean');
  }
  return new Uint8Array([
    AntPage.IRT_SPECIFIC,
    IrtCommand.SET_PARAMETER,
    IRT_SUBPAGE_PAUSE,
    paused ? 0x01 : 0x00,
    0xff,
    0xff,
    0xff,
    0xff,
  ]);
}

export function encodeFecWriteIrtSettings(opts: {
  drag?: number;
  rr?: number;
  servoOffset?: number;
  settingsFlags?: number;
  persist: boolean;
}): Uint8Array {
  // Default byte 7 (settingsFlags) to 0x00 rather than 0xFF because emotion firmware's
  // HandleIRTSettingsPage() bitwise-ORs byte 7 into user_profile.settings with no 0xFF sentinel.
  const buf = new Uint8Array([AntPage.IRT_SETTINGS, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00]);
  if (opts.drag !== undefined && opts.drag > 0) {
    const d = Math.round(opts.drag * 1_000_000);
    if (d >= 0xffff) throw new RangeError('Drag must be < 0.065535');
    buf[1] = d & 0xff;
    buf[2] = (d >> 8) & 0xff;
  }
  if (opts.rr !== undefined && opts.rr > 0) {
    const r = Math.round(opts.rr * 1000);
    buf[3] = r & 0xff;
    buf[4] = (r >> 8) & 0xff;
  }
  if (opts.servoOffset !== undefined) {
    if (
      !Number.isFinite(opts.servoOffset) ||
      !Number.isInteger(opts.servoOffset) ||
      opts.servoOffset < -500 ||
      opts.servoOffset > 500
    ) {
      throw new RangeError(
        `Servo offset must be a whole number in -500..500, got ${opts.servoOffset}`,
      );
    }
    if (opts.servoOffset === -1) {
      throw new RangeError('-1 is reserved (omit/uninitialized sentinel); use -2 or 0');
    }
    const o = opts.servoOffset & 0x7fff;
    buf[5] = o & 0xff;
    buf[6] = (o >> 8) & 0x7f;
  }
  if (opts.settingsFlags !== undefined) {
    buf[7] = opts.settingsFlags & 0xff;
  }
  if (opts.persist) {
    buf[6] |= 0x80;
  } else {
    buf[6] &= 0x7f;
  }
  return buf;
}

export function encodeFecWritePowerAdjust(opts: {
  powerMeterId: number;
  adjustSeconds: number;
  averageSeconds: number;
  servoSmoothingSteps: number;
  minAdjustSpeedMps: number;
  persist: boolean;
}): Uint8Array {
  const pmId = Math.round(opts.powerMeterId) & 0xffff;
  return new Uint8Array([
    AntPage.IRT_POWER_ADJUST,
    pmId & 0xff,
    (pmId >> 8) & 0xff,
    opts.adjustSeconds & 0xff,
    opts.averageSeconds & 0xff,
    opts.servoSmoothingSteps & 0xff,
    opts.minAdjustSpeedMps & 0xff,
    opts.persist ? 0xff : 0x7f,
  ]);
}

export function encodeFecWriteUserConfig(opts: {
  userWeightKg?: number;
  bikeWeightKg?: number;
  wheelSizeMm?: number;
}): Uint8Array {
  const buf = new Uint8Array([
    AntPage.USER_CONFIGURATION,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0x00,
  ]);
  if (opts.userWeightKg !== undefined) {
    const w = Math.round(opts.userWeightKg * 100);
    buf[1] = w & 0xff;
    buf[2] = (w >> 8) & 0xff;
  }
  if (opts.bikeWeightKg !== undefined) {
    if (opts.bikeWeightKg < 0 || opts.bikeWeightKg >= 51) {
      throw new RangeError('Bike weight must be in 0..50.95 kg');
    }
    const bw = Math.round(opts.bikeWeightKg / 0.05);
    buf[4] = (buf[4] & 0xf0) | (bw & 0x0f);
    buf[5] = (bw >> 4) & 0xff;
  }
  if (opts.wheelSizeMm !== undefined) {
    if (opts.wheelSizeMm < 1000 || opts.wheelSizeMm > 3000) {
      throw new RangeError('Wheel size must be in 1000..3000 mm');
    }
    const diameterMm = Math.round(opts.wheelSizeMm / 3.14);
    const diameterCm = Math.floor(diameterMm / 10);
    const diameterOffsetMm = diameterMm % 10;
    buf[4] = (buf[4] & 0x0f) | ((diameterOffsetMm & 0x0f) << 4);
    buf[6] = diameterCm & 0xff;
  }
  return buf;
}
