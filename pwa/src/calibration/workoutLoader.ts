import { CalibrationProtocol } from './protocols';
import { parseMrcErgWorkout } from './mrcErgParser';
import { WorkoutValidationError, parseWorkoutJson, slugifyProtocolId } from './workoutSchema';
import { parseZwoWorkout } from './zwoParser';

export const WORKOUT_MANIFEST_URL = './workouts/manifest.json';

export type ImportableWorkoutFormat = 'json' | 'zwo' | 'mrc' | 'erg';

export interface WorkoutManifestEntry {
  id: string;
  path: string;
  category?: 'calibration' | 'verification' | string;
}

export interface WorkoutManifest {
  schema: 'irt-workout-manifest/v1';
  workouts: WorkoutManifestEntry[];
}

export interface ParseWorkoutFileOptions {
  ftpW: number;
  format?: ImportableWorkoutFormat;
}

export function detectWorkoutFormat(filename: string, content?: string): ImportableWorkoutFormat {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.zwo')) return 'zwo';
  if (lower.endsWith('.mrc')) return 'mrc';
  if (lower.endsWith('.erg')) return 'erg';

  if (content !== undefined) {
    const trimmed = content.replace(/^\uFEFF/, '').trim();
    if (trimmed.startsWith('{')) return 'json';
    if (trimmed.startsWith('<') || /<workout_file\b/i.test(trimmed)) return 'zwo';
    if (/\[COURSE DATA\]/i.test(trimmed)) {
      return /MINUTES\s+WATTS/i.test(trimmed) ? 'erg' : 'mrc';
    }
  }

  throw new WorkoutValidationError(
    `Unsupported workout file format for "${filename}" (supported: .json, .zwo, .mrc, .erg)`,
  );
}

export function parseWorkoutFile(
  text: string,
  filename: string,
  options: ParseWorkoutFileOptions,
): CalibrationProtocol {
  const format = options.format ?? detectWorkoutFormat(filename, text);
  const stem = filename.replace(/\.[^.]+$/, '').trim();

  switch (format) {
    case 'json':
      return parseWorkoutJson(text, {
        defaultId: stem ? slugifyProtocolId(stem) : undefined,
        sourceFormat: 'json',
      });
    case 'zwo':
      return parseZwoWorkout(text, {
        ftpW: options.ftpW,
        filename,
      });
    case 'mrc':
      return parseMrcErgWorkout(text, {
        format: 'mrc',
        ftpW: options.ftpW,
        filename,
      });
    case 'erg':
      return parseMrcErgWorkout(text, {
        format: 'erg',
        ftpW: options.ftpW,
        filename,
      });
  }
}

export async function loadShippedWorkouts(opts?: {
  manifestUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<CalibrationProtocol[]> {
  const manifestUrl = opts?.manifestUrl ?? WORKOUT_MANIFEST_URL;
  const fetcher = opts?.fetchImpl ?? globalThis.fetch.bind(globalThis);

  const manifestRes = await fetcher(manifestUrl);
  if (!manifestRes.ok) {
    throw new Error(`Failed to fetch workout manifest (${manifestRes.status}): ${manifestUrl}`);
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(await manifestRes.text());
  } catch (err) {
    throw new WorkoutValidationError(
      `Invalid workout manifest JSON at ${manifestUrl}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (
    typeof manifest !== 'object' ||
    manifest === null ||
    (manifest as Partial<WorkoutManifest>).schema !== 'irt-workout-manifest/v1' ||
    !Array.isArray((manifest as Partial<WorkoutManifest>).workouts) ||
    (manifest as WorkoutManifest).workouts.length === 0
  ) {
    throw new WorkoutValidationError(
      `Invalid workout manifest structure at ${manifestUrl} (expected schema "irt-workout-manifest/v1" with non-empty workouts[])`,
    );
  }

  const entries = (manifest as WorkoutManifest).workouts;
  const protocols = await Promise.all(
    entries.map(async (entry) => {
      if (!entry || typeof entry.id !== 'string' || typeof entry.path !== 'string') {
        throw new WorkoutValidationError('Manifest workout entry must specify string "id" and "path"');
      }
      const res = await fetcher(entry.path);
      if (!res.ok) {
        throw new Error(
          `Failed to fetch shipped workout "${entry.id}" (${res.status}): ${entry.path}`,
        );
      }
      const rawText = await res.text();
      return parseWorkoutJson(rawText, {
        defaultId: entry.id,
        sourceFormat: 'shipped',
      });
    }),
  );

  return protocols;
}
