import { CalibrationProtocol } from './protocols';
import { ImportableWorkoutFormat, parseWorkoutFile } from './workoutLoader';

export const CUSTOM_WORKOUTS_STORAGE_KEY = 'irt_pwa_custom_workouts_v1';
export const USER_FTP_STORAGE_KEY = 'irt_pwa_user_ftp_w';
export const DEFAULT_FTP_W = 250;
export const FTP_MIN_W = 50;
export const FTP_MAX_W = 600;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface StoredCustomWorkout {
  id: string;
  filename: string;
  format: ImportableWorkoutFormat;
  rawText: string;
  importedAtIso: string;
}

export interface HydrateCustomWorkoutsResult {
  protocols: CalibrationProtocol[];
  errors: Array<{ id: string; filename: string; error: string }>;
}

const VALID_FORMATS = new Set<ImportableWorkoutFormat>(['json', 'zwo', 'mrc', 'erg']);

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function clampFtpW(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FTP_W;
  return Math.round(Math.min(FTP_MAX_W, Math.max(FTP_MIN_W, value)));
}

export function loadSavedFtpW(storage?: StorageLike | null): number {
  const store = resolveStorage(storage);
  if (!store) return DEFAULT_FTP_W;
  try {
    const raw = store.getItem(USER_FTP_STORAGE_KEY);
    if (raw === null || !raw.trim()) return DEFAULT_FTP_W;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_FTP_W;
    return clampFtpW(parsed);
  } catch {
    return DEFAULT_FTP_W;
  }
}

export function saveFtpW(ftpW: number, storage?: StorageLike | null): number {
  const clamped = clampFtpW(ftpW);
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(USER_FTP_STORAGE_KEY, String(clamped));
    } catch {
      // Ignore storage quota or private-mode security errors
    }
  }
  return clamped;
}

function isStoredCustomWorkout(value: unknown): value is StoredCustomWorkout {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    v.id.trim().length > 0 &&
    typeof v.filename === 'string' &&
    v.filename.trim().length > 0 &&
    typeof v.format === 'string' &&
    VALID_FORMATS.has(v.format as ImportableWorkoutFormat) &&
    typeof v.rawText === 'string' &&
    typeof v.importedAtIso === 'string'
  );
}

export function loadStoredCustomWorkouts(storage?: StorageLike | null): StoredCustomWorkout[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(CUSTOM_WORKOUTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredCustomWorkout);
  } catch {
    return [];
  }
}

export function saveStoredCustomWorkouts(
  entries: readonly StoredCustomWorkout[],
  storage?: StorageLike | null,
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    store.setItem(CUSTOM_WORKOUTS_STORAGE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

export function upsertStoredCustomWorkout(
  entry: StoredCustomWorkout,
  storage?: StorageLike | null,
): StoredCustomWorkout[] {
  const existing = loadStoredCustomWorkouts(storage);
  const idx = existing.findIndex((item) => item.id === entry.id);
  const next =
    idx >= 0
      ? existing.map((item, i) => (i === idx ? entry : item))
      : [...existing, entry];
  saveStoredCustomWorkouts(next, storage);
  return next;
}

export function deleteStoredCustomWorkout(
  id: string,
  storage?: StorageLike | null,
): StoredCustomWorkout[] {
  const existing = loadStoredCustomWorkouts(storage);
  const next = existing.filter((item) => item.id !== id);
  saveStoredCustomWorkouts(next, storage);
  return next;
}

export function hydrateCustomWorkouts(
  entries: readonly StoredCustomWorkout[],
  ftpW: number,
): HydrateCustomWorkoutsResult {
  const protocols: CalibrationProtocol[] = [];
  const errors: Array<{ id: string; filename: string; error: string }> = [];

  for (const entry of entries) {
    try {
      const parsed = parseWorkoutFile(entry.rawText, entry.filename, {
        ftpW,
        format: entry.format,
      });
      protocols.push({
        ...parsed,
        id: entry.id,
        sourceFormat: entry.format,
      });
    } catch (err) {
      errors.push({
        id: entry.id,
        filename: entry.filename,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { protocols, errors };
}
