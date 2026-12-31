/**
 * Ride metadata model, localStorage persistence, normalization, and live telemetry merging
 * for Phase 20.1 JSONL ride logging and settings backup/restore.
 */

export type TirePressureUnit = 'psi' | 'bar';
export type PmSidedness = 'single' | 'dual' | 'unknown';
export type RideControllerType = 'PWA workout' | 'Zwift ERG' | 'Zwift SIM' | 'Other';

export const RIDE_CONTROLLERS: readonly RideControllerType[] = [
  'PWA workout',
  'Zwift ERG',
  'Zwift SIM',
  'Other',
] as const;

export const PM_SIDEDNESS_OPTIONS: readonly { value: PmSidedness; label: string }[] = [
  { value: 'unknown', label: 'Unknown' },
  { value: 'single', label: 'Single-sided' },
  { value: 'dual', label: 'Dual-sided' },
] as const;

export interface RideMetadata {
  // Bike & rider
  bike?: string;
  tireModel?: string;
  tirePressure?: number;
  tirePressureUnit?: TirePressureUnit;
  riderWeightKg?: number;

  // Power meter
  pmModel?: string;
  pmAntId?: number;
  pmFirmware?: string;
  pmSidedness?: PmSidedness;
  pmZeroOffsetDone?: boolean;

  // Roller & calibration (auto-filled when connected)
  rollerFirmware?: string;
  magnetType?: 'large' | 'small';
  servoOffset?: number;
  kGap?: number;
  spinDownResult?: string;

  // Environment & thermal
  roomTempC?: number;
  rideStartDrumTempC?: number;

  // Tuning & controller
  powerAdjustSeconds?: number;
  powerAverageSeconds?: number;
  smoothingSteps?: number;
  controller?: RideControllerType;
}

export interface LiveRollerTelemetryForMetadata {
  rollerFirmware?: string | null;
  magnetType?: 'large' | 'small' | null;
  servoOffset?: number | null;
  kGap?: number | null;
  spinDownResult?: string | null;
  drumTempC?: number | null;
  powerAdjustSeconds?: number | null;
  powerAverageSeconds?: number | null;
  smoothingSteps?: number | null;
  pmAntId?: number | null;
  riderWeightKg?: number | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const RIDE_METADATA_STORAGE_KEY = 'irt-ride-metadata';

function cleanStr(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanNum(val: unknown, min?: number, max?: number): number | undefined {
  if (typeof val !== 'number' || !Number.isFinite(val)) return undefined;
  if (min !== undefined && val < min) return undefined;
  if (max !== undefined && val > max) return undefined;
  return val;
}

function cleanInt(val: unknown, min?: number, max?: number): number | undefined {
  const n = cleanNum(val, min, max);
  return n !== undefined ? Math.round(n) : undefined;
}

export function normalizeRideMetadata(raw: unknown): RideMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const out: RideMetadata = {};

  const bike = cleanStr(obj.bike);
  if (bike !== undefined) out.bike = bike;

  const tireModel = cleanStr(obj.tireModel);
  if (tireModel !== undefined) out.tireModel = tireModel;

  const tirePressure = cleanNum(obj.tirePressure, 0, 250);
  if (tirePressure !== undefined) out.tirePressure = tirePressure;

  if (obj.tirePressureUnit === 'psi' || obj.tirePressureUnit === 'bar') {
    out.tirePressureUnit = obj.tirePressureUnit;
  }

  const riderWeightKg = cleanNum(obj.riderWeightKg, 20, 250);
  if (riderWeightKg !== undefined) out.riderWeightKg = riderWeightKg;

  const pmModel = cleanStr(obj.pmModel);
  if (pmModel !== undefined) out.pmModel = pmModel;

  const pmAntId = cleanInt(obj.pmAntId, 0, 65535);
  if (pmAntId !== undefined) out.pmAntId = pmAntId;

  const pmFirmware = cleanStr(obj.pmFirmware);
  if (pmFirmware !== undefined) out.pmFirmware = pmFirmware;

  if (
    obj.pmSidedness === 'single' ||
    obj.pmSidedness === 'dual' ||
    obj.pmSidedness === 'unknown'
  ) {
    out.pmSidedness = obj.pmSidedness;
  }

  if (typeof obj.pmZeroOffsetDone === 'boolean') {
    out.pmZeroOffsetDone = obj.pmZeroOffsetDone;
  }

  const rollerFirmware = cleanStr(obj.rollerFirmware);
  if (rollerFirmware !== undefined) out.rollerFirmware = rollerFirmware;

  if (obj.magnetType === 'large' || obj.magnetType === 'small') {
    out.magnetType = obj.magnetType;
  }

  const servoOffset = cleanInt(obj.servoOffset, -500, 500);
  if (servoOffset !== undefined) out.servoOffset = servoOffset;

  const kGap = cleanNum(obj.kGap, 0.25, 2.5);
  if (kGap !== undefined) out.kGap = Number(kGap.toFixed(4));

  const spinDownResult = cleanStr(obj.spinDownResult);
  if (spinDownResult !== undefined) out.spinDownResult = spinDownResult;

  const roomTempC = cleanNum(obj.roomTempC, -20, 60);
  if (roomTempC !== undefined) out.roomTempC = roomTempC;

  const rideStartDrumTempC = cleanNum(obj.rideStartDrumTempC, -20, 127);
  if (rideStartDrumTempC !== undefined) out.rideStartDrumTempC = rideStartDrumTempC;

  const powerAdjustSeconds = cleanInt(obj.powerAdjustSeconds, 0, 254);
  if (powerAdjustSeconds !== undefined) out.powerAdjustSeconds = powerAdjustSeconds;

  const powerAverageSeconds = cleanInt(obj.powerAverageSeconds, 1, 254);
  if (powerAverageSeconds !== undefined) out.powerAverageSeconds = powerAverageSeconds;

  const smoothingSteps = cleanInt(obj.smoothingSteps, 0, 254);
  if (smoothingSteps !== undefined) out.smoothingSteps = smoothingSteps;

  if (
    typeof obj.controller === 'string' &&
    (RIDE_CONTROLLERS as readonly string[]).includes(obj.controller)
  ) {
    out.controller = obj.controller as RideControllerType;
  }

  return out;
}

export function cleanRideMetadata(meta: RideMetadata | null | undefined): RideMetadata | undefined {
  if (!meta) return undefined;
  const normalized = normalizeRideMetadata(meta);
  if (!normalized || Object.keys(normalized).length === 0) return undefined;
  return normalized;
}

export function loadRideMetadata(storage?: StorageLike): RideMetadata {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    if (!store) return { tirePressureUnit: 'psi', pmSidedness: 'unknown', controller: 'PWA workout' };
    const raw = store.getItem(RIDE_METADATA_STORAGE_KEY);
    if (!raw) return { tirePressureUnit: 'psi', pmSidedness: 'unknown', controller: 'PWA workout' };
    const parsed = normalizeRideMetadata(JSON.parse(raw));
    return {
      tirePressureUnit: 'psi',
      pmSidedness: 'unknown',
      controller: 'PWA workout',
      ...(parsed ?? {}),
    };
  } catch {
    return { tirePressureUnit: 'psi', pmSidedness: 'unknown', controller: 'PWA workout' };
  }
}

export function saveRideMetadata(meta: RideMetadata, storage?: StorageLike): void {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    if (!store) return;
    const cleaned = normalizeRideMetadata(meta) ?? {};
    store.setItem(RIDE_METADATA_STORAGE_KEY, JSON.stringify(cleaned));
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

/**
 * Resolve the live ANT+ power meter ID suitable for `rideMetadata.pmAntId`.
 * Prefers the roller's paired FE-C 0xF3 powerMeterId (when valid), and never
 * leaks a synthetic FNV-1a BLE device hash into `pmAntId`.
 */
export function resolveLivePmAntId(params: {
  fecPowerAdjustId?: number | null;
  powerMeterDeviceId?: number | null;
  isBleMode: boolean;
  powerMeterHasRealId: boolean;
}): number | null {
  const { fecPowerAdjustId, powerMeterDeviceId, isBleMode, powerMeterHasRealId } = params;
  if (
    fecPowerAdjustId !== undefined &&
    fecPowerAdjustId !== null &&
    fecPowerAdjustId > 0 &&
    fecPowerAdjustId < 0xffff
  ) {
    return fecPowerAdjustId;
  }
  if (!isBleMode || powerMeterHasRealId) {
    if (
      powerMeterDeviceId !== undefined &&
      powerMeterDeviceId !== null &&
      powerMeterDeviceId > 0 &&
      powerMeterDeviceId < 0xffff
    ) {
      return powerMeterDeviceId;
    }
  }
  return null;
}

/**
 * Merge user-entered defaults with live connected roller/PM telemetry.
 * Live roller calibration/firmware/tuning fields always reflect the active roller when connected;
 * user-entered bike/tire/PM/room-temp/controller fields are preserved, with live fallbacks for
 * PM ANT ID, rider weight, and start drum temperature when not manually specified.
 */
export function mergeRideMetadataWithTelemetry(
  saved: RideMetadata,
  live: LiveRollerTelemetryForMetadata,
): RideMetadata {
  const merged: RideMetadata = { ...saved };

  if (live.rollerFirmware) merged.rollerFirmware = live.rollerFirmware;
  if (live.magnetType) merged.magnetType = live.magnetType;
  if (live.servoOffset !== undefined && live.servoOffset !== null) {
    merged.servoOffset = live.servoOffset;
  }
  if (live.kGap !== undefined && live.kGap !== null) {
    merged.kGap = Number(live.kGap.toFixed(4));
  }
  if (live.spinDownResult) {
    merged.spinDownResult = live.spinDownResult;
  }
  if (live.powerAdjustSeconds !== undefined && live.powerAdjustSeconds !== null) {
    merged.powerAdjustSeconds = live.powerAdjustSeconds;
  }
  if (live.powerAverageSeconds !== undefined && live.powerAverageSeconds !== null) {
    merged.powerAverageSeconds = live.powerAverageSeconds;
  }
  if (live.smoothingSteps !== undefined && live.smoothingSteps !== null) {
    merged.smoothingSteps = live.smoothingSteps;
  }
  if (
    merged.rideStartDrumTempC === undefined &&
    live.drumTempC !== undefined &&
    live.drumTempC !== null
  ) {
    merged.rideStartDrumTempC = live.drumTempC;
  }
  if (
    live.pmAntId !== undefined &&
    live.pmAntId !== null &&
    live.pmAntId > 0 &&
    live.pmAntId < 0xffff
  ) {
    merged.pmAntId = live.pmAntId;
  }
  if (
    merged.riderWeightKg === undefined &&
    live.riderWeightKg !== undefined &&
    live.riderWeightKg !== null &&
    live.riderWeightKg >= 20
  ) {
    merged.riderWeightKg = live.riderWeightKg;
  }

  return normalizeRideMetadata(merged) ?? {};
}

export function formatRideMetadataSummary(meta: RideMetadata): string {
  const parts: string[] = [];
  if (meta.bike) parts.push(meta.bike);
  if (meta.tireModel) {
    const pressure =
      meta.tirePressure !== undefined
        ? ` @ ${meta.tirePressure} ${meta.tirePressureUnit ?? 'psi'}`
        : '';
    parts.push(`${meta.tireModel}${pressure}`);
  } else if (meta.tirePressure !== undefined) {
    parts.push(`${meta.tirePressure} ${meta.tirePressureUnit ?? 'psi'}`);
  }
  if (meta.pmModel) {
    const idSuffix = meta.pmAntId ? ` (#${meta.pmAntId})` : '';
    parts.push(`${meta.pmModel}${idSuffix}`);
  } else if (meta.pmAntId) {
    parts.push(`PM #${meta.pmAntId}`);
  }
  if (meta.pmZeroOffsetDone) parts.push('Zeroed');
  if (meta.controller) parts.push(meta.controller);
  return parts.length > 0 ? parts.join(' · ') : 'Add bike, tire, PM & environment details';
}
