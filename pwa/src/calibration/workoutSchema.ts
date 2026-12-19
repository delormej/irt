import {
  CalibrationPhase,
  CalibrationProtocol,
  CalibrationProtocolDefaults,
  CalibrationStep,
  StepCue,
  WorkoutSourceFormat,
  estimateProtocolMinutes,
} from './protocols';

export const IRT_WORKOUT_SCHEMA_V1 = 'irt-workout/v1' as const;

const VALID_PHASES = new Set<CalibrationPhase>([
  'spinup',
  'coastdown',
  'hold',
  'sprint',
  'erg',
  'rest',
  'cooldown',
]);

const MAX_REPEAT_DEPTH = 4;
const MIN_REPEAT_COUNT = 1;
const MAX_REPEAT_COUNT = 100;
export const MAX_TOTAL_STEPS = 500;

export const WORKOUT_BOUNDS = {
  SERVO_MIN: 800,
  SERVO_MAX: 2000,
  POWER_MIN_W: 0,
  POWER_MAX_W: 1500,
  GRADE_MIN_PCT: -10,
  GRADE_MAX_PCT: 15,
  BASIC_MIN_PCT: 0,
  BASIC_MAX_PCT: 100,
  CADENCE_MIN_RPM: 30,
  CADENCE_MAX_RPM: 180,
  DURATION_MIN_SEC: 0,
  DURATION_MAX_SEC: 86400,
  SPEED_MIN_MPH: 0,
  SPEED_MAX_MPH: 60,
} as const;

export interface WorkoutJsonRepeatBlock {
  repeat: number;
  idPrefix?: string;
  steps: WorkoutJsonNode[];
}

export type WorkoutJsonNode = CalibrationStep | WorkoutJsonRepeatBlock;

export interface WorkoutJsonDocument {
  schema: typeof IRT_WORKOUT_SCHEMA_V1;
  id?: string;
  name: string;
  shortName?: string;
  description?: string;
  purpose?: string;
  defaults?: CalibrationProtocolDefaults;
  steps: WorkoutJsonNode[];
}

export class WorkoutValidationError extends Error {
  readonly issues: string[];

  constructor(message: string, issues?: string[]) {
    const resolvedIssues = issues && issues.length > 0 ? issues : [message];
    super(resolvedIssues.length > 1 ? `${message}: ${resolvedIssues.join('; ')}` : message);
    this.name = 'WorkoutValidationError';
    this.issues = resolvedIssues;
  }
}

export function slugifyProtocolId(raw: string, fallback = 'custom_workout'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/i, (ext) =>
      ext === '.json' || ext === '.zwo' || ext === '.mrc' || ext === '.erg' ? '' : ext,
    )
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 64)
    .replace(/^[_-]+|[_-]+$/g, '');

  return cleaned || fallback;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function substituteRepeatTokens(text: string, index: number, total: number): string {
  return text
    .replace(/\{\{\s*i\s*\}\}/g, String(index))
    .replace(/\{\{\s*n\s*\}\}/g, String(total));
}

function formatRepeatedStepId(
  rawId: string,
  index: number,
  total: number,
  idPrefix?: string,
): string {
  const hasIndexToken = /\{\{\s*i\s*\}\}/.test(rawId);
  const replaced = substituteRepeatTokens(rawId, index, total);
  if (hasIndexToken) {
    if (idPrefix && !replaced.startsWith(`${idPrefix}_`)) {
      return `${idPrefix}_${replaced}`;
    }
    return replaced;
  }
  if (idPrefix) {
    return `${idPrefix}_${index}_${replaced}`;
  }
  return `${replaced}_${index}`;
}

export function flattenWorkoutSteps(
  nodes: readonly unknown[],
  opts?: { maxDepth?: number; maxTotalSteps?: number },
): CalibrationStep[] {
  const maxDepth = opts?.maxDepth ?? MAX_REPEAT_DEPTH;
  const maxTotalSteps = opts?.maxTotalSteps ?? MAX_TOTAL_STEPS;
  const result: CalibrationStep[] = [];

  function assertWithinStepLimit(): void {
    if (result.length >= maxTotalSteps) {
      throw new WorkoutValidationError(
        `Expanded workout exceeds maximum of ${maxTotalSteps} steps`,
      );
    }
  }

  function walk(items: readonly unknown[], depth: number): void {
    for (let idx = 0; idx < items.length; idx++) {
      const node = items[idx];
      if (!isPlainObject(node)) {
        throw new WorkoutValidationError(`Step entry at index ${idx} must be an object`);
      }

      if ('repeat' in node) {
        if (depth >= maxDepth) {
          throw new WorkoutValidationError(
            `Repeat nesting depth exceeds maximum of ${maxDepth}`,
          );
        }
        const repeat = node.repeat;
        if (
          typeof repeat !== 'number' ||
          !Number.isInteger(repeat) ||
          repeat < MIN_REPEAT_COUNT ||
          repeat > MAX_REPEAT_COUNT
        ) {
          throw new WorkoutValidationError(
            `Repeat count must be an integer between ${MIN_REPEAT_COUNT} and ${MAX_REPEAT_COUNT}`,
          );
        }
        if (!Array.isArray(node.steps) || node.steps.length === 0) {
          throw new WorkoutValidationError('Repeat block must contain a non-empty "steps" array');
        }
        if (node.idPrefix !== undefined && (typeof node.idPrefix !== 'string' || !node.idPrefix.trim())) {
          throw new WorkoutValidationError('Repeat block "idPrefix" must be a non-empty string');
        }

        const blockPrefix = typeof node.idPrefix === 'string' ? node.idPrefix.trim() : undefined;

        for (let i = 1; i <= repeat; i++) {
          const childSteps: CalibrationStep[] = [];
          const prevLen = result.length;
          walk(node.steps, depth + 1);
          childSteps.push(...result.splice(prevLen));

          for (const child of childSteps) {
            assertWithinStepLimit();
            const expanded: CalibrationStep = {
              ...child,
              id: formatRepeatedStepId(child.id, i, repeat, blockPrefix),
              title: substituteRepeatTokens(child.title, i, repeat),
              instruction: substituteRepeatTokens(child.instruction, i, repeat),
              ...(Array.isArray(child.cues)
                ? {
                    cues: child.cues.map((cue) => {
                      if (!isPlainObject(cue)) {
                        return cue as StepCue;
                      }
                      return {
                        ...cue,
                        ...(typeof cue.text === 'string'
                          ? { text: substituteRepeatTokens(cue.text, i, repeat) }
                          : {}),
                      } as unknown as StepCue;
                    }),
                  }
                : {}),
            };
            result.push(expanded);
          }
        }
        continue;
      }

      assertWithinStepLimit();

      const rawStep = node as unknown as CalibrationStep;
      if (typeof rawStep.id !== 'string' || !rawStep.id.trim()) {
        throw new WorkoutValidationError(`Step at index ${idx} is missing a non-empty "id"`);
      }
      if (typeof rawStep.title !== 'string' || !rawStep.title.trim()) {
        throw new WorkoutValidationError(`Step "${rawStep.id}" is missing a non-empty "title"`);
      }
      if (typeof rawStep.instruction !== 'string' || !rawStep.instruction.trim()) {
        throw new WorkoutValidationError(
          `Step "${rawStep.id}" is missing a non-empty "instruction"`,
        );
      }

      const cloned: CalibrationStep = {
        ...rawStep,
        id: rawStep.id.trim(),
        title: rawStep.title.trim(),
        instruction: rawStep.instruction.trim(),
        ...(Array.isArray(rawStep.cues)
          ? {
              cues: rawStep.cues.map((c) =>
                isPlainObject(c) ? ({ ...c } as unknown as StepCue) : (c as StepCue),
              ),
            }
          : {}),
      };

      result.push(cloned);
    }
  }

  walk(nodes, 0);
  return result;
}

function validateNumberField(
  val: unknown,
  label: string,
  min: number,
  max: number,
  issues: string[],
  opts?: { exclusiveMin?: boolean },
): number | undefined {
  if (val === undefined) return undefined;
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    issues.push(`${label} must be a finite number`);
    return undefined;
  }
  const belowMin = opts?.exclusiveMin ? val <= min : val < min;
  if (belowMin || val > max) {
    const minStr = opts?.exclusiveMin ? `>${min}` : `${min}`;
    issues.push(`${label} (${val}) must be within ${minStr}..${max}`);
    return undefined;
  }
  return val;
}

export function validateWorkout(
  doc: unknown,
  opts?: { defaultId?: string; sourceFormat?: WorkoutSourceFormat },
): CalibrationProtocol {
  if (!isPlainObject(doc)) {
    throw new WorkoutValidationError('Workout JSON root must be an object');
  }

  const issues: string[] = [];

  if (doc.schema !== IRT_WORKOUT_SCHEMA_V1) {
    issues.push(
      `Unsupported or missing schema "${String(doc.schema)}" (expected "${IRT_WORKOUT_SCHEMA_V1}")`,
    );
  }

  if (typeof doc.name !== 'string' || !doc.name.trim()) {
    issues.push('Workout "name" must be a non-empty string');
  }
  const name = typeof doc.name === 'string' ? doc.name.trim() : '';

  let id: string;
  if (doc.id !== undefined) {
    if (typeof doc.id !== 'string' || !doc.id.trim()) {
      issues.push('Workout "id" must be a non-empty string when provided');
      id = slugifyProtocolId(opts?.defaultId ?? name);
    } else {
      id = doc.id.trim();
    }
  } else {
    id = slugifyProtocolId(opts?.defaultId ?? name);
  }

  const shortName =
    typeof doc.shortName === 'string' && doc.shortName.trim()
      ? doc.shortName.trim()
      : name;
  const description = typeof doc.description === 'string' ? doc.description.trim() : '';
  const purpose = typeof doc.purpose === 'string' ? doc.purpose.trim() : '';

  let defaults: CalibrationProtocolDefaults | undefined;
  if (doc.defaults !== undefined) {
    if (!isPlainObject(doc.defaults)) {
      issues.push('"defaults" must be an object');
    } else {
      const parsedDefaults: CalibrationProtocolDefaults = {};
      if (doc.defaults.standaloneRollerPm !== undefined) {
        if (typeof doc.defaults.standaloneRollerPm !== 'boolean') {
          issues.push('"defaults.standaloneRollerPm" must be a boolean');
        } else {
          parsedDefaults.standaloneRollerPm = doc.defaults.standaloneRollerPm;
        }
      }
      if (doc.defaults.autoRecordAntLog !== undefined) {
        if (typeof doc.defaults.autoRecordAntLog !== 'boolean') {
          issues.push('"defaults.autoRecordAntLog" must be a boolean');
        } else {
          parsedDefaults.autoRecordAntLog = doc.defaults.autoRecordAntLog;
        }
      }
      defaults = parsedDefaults;
    }
  }

  if (!Array.isArray(doc.steps) || doc.steps.length === 0) {
    issues.push('Workout "steps" must be a non-empty array');
    throw new WorkoutValidationError('Invalid workout definition', issues);
  }

  let flattenedSteps: CalibrationStep[];
  try {
    flattenedSteps = flattenWorkoutSteps(doc.steps);
  } catch (err) {
    if (err instanceof WorkoutValidationError) {
      issues.push(...err.issues);
      throw new WorkoutValidationError('Invalid workout steps', issues);
    }
    throw err;
  }

  if (flattenedSteps.length === 0) {
    issues.push('Workout produced zero steps after expansion');
  }

  const seenIds = new Set<string>();
  const validatedSteps: CalibrationStep[] = [];

  for (let i = 0; i < flattenedSteps.length; i++) {
    const step = flattenedSteps[i];
    const stepLabel = `Step[${i}] ("${step.id}")`;

    if (seenIds.has(step.id)) {
      issues.push(`Duplicate step id "${step.id}"`);
    } else {
      seenIds.add(step.id);
    }

    if (!VALID_PHASES.has(step.phase)) {
      issues.push(`${stepLabel} has invalid phase "${String(step.phase)}"`);
    }

    const targetServo = validateNumberField(
      step.targetServo,
      `${stepLabel}.targetServo`,
      WORKOUT_BOUNDS.SERVO_MIN,
      WORKOUT_BOUNDS.SERVO_MAX,
      issues,
    );
    const targetPowerW = validateNumberField(
      step.targetPowerW,
      `${stepLabel}.targetPowerW`,
      WORKOUT_BOUNDS.POWER_MIN_W,
      WORKOUT_BOUNDS.POWER_MAX_W,
      issues,
    );
    const targetPowerEndW = validateNumberField(
      step.targetPowerEndW,
      `${stepLabel}.targetPowerEndW`,
      WORKOUT_BOUNDS.POWER_MIN_W,
      WORKOUT_BOUNDS.POWER_MAX_W,
      issues,
    );
    const powerToleranceW = validateNumberField(
      step.powerToleranceW,
      `${stepLabel}.powerToleranceW`,
      0,
      500,
      issues,
    );
    const targetGradePct = validateNumberField(
      step.targetGradePct,
      `${stepLabel}.targetGradePct`,
      WORKOUT_BOUNDS.GRADE_MIN_PCT,
      WORKOUT_BOUNDS.GRADE_MAX_PCT,
      issues,
    );
    const targetBasicPct = validateNumberField(
      step.targetBasicPct,
      `${stepLabel}.targetBasicPct`,
      WORKOUT_BOUNDS.BASIC_MIN_PCT,
      WORKOUT_BOUNDS.BASIC_MAX_PCT,
      issues,
    );
    const targetCadenceRpm = validateNumberField(
      step.targetCadenceRpm,
      `${stepLabel}.targetCadenceRpm`,
      WORKOUT_BOUNDS.CADENCE_MIN_RPM,
      WORKOUT_BOUNDS.CADENCE_MAX_RPM,
      issues,
    );
    const durationSec = validateNumberField(
      step.durationSec,
      `${stepLabel}.durationSec`,
      WORKOUT_BOUNDS.DURATION_MIN_SEC,
      WORKOUT_BOUNDS.DURATION_MAX_SEC,
      issues,
      { exclusiveMin: true },
    );
    const targetMinSpeedMph = validateNumberField(
      step.targetMinSpeedMph,
      `${stepLabel}.targetMinSpeedMph`,
      WORKOUT_BOUNDS.SPEED_MIN_MPH,
      WORKOUT_BOUNDS.SPEED_MAX_MPH,
      issues,
      { exclusiveMin: true },
    );
    const targetMaxSpeedMph = validateNumberField(
      step.targetMaxSpeedMph,
      `${stepLabel}.targetMaxSpeedMph`,
      WORKOUT_BOUNDS.SPEED_MIN_MPH,
      WORKOUT_BOUNDS.SPEED_MAX_MPH,
      issues,
      { exclusiveMin: true },
    );
    const targetSpeedMph = validateNumberField(
      step.targetSpeedMph,
      `${stepLabel}.targetSpeedMph`,
      WORKOUT_BOUNDS.SPEED_MIN_MPH,
      WORKOUT_BOUNDS.SPEED_MAX_MPH,
      issues,
      { exclusiveMin: true },
    );
    const speedToleranceMph = validateNumberField(
      step.speedToleranceMph,
      `${stepLabel}.speedToleranceMph`,
      0,
      30,
      issues,
      { exclusiveMin: true },
    );

    const definedModes = [
      step.targetServo !== undefined ? 'targetServo' : null,
      step.targetPowerW !== undefined ? 'targetPowerW' : null,
      step.targetGradePct !== undefined ? 'targetGradePct' : null,
      step.targetBasicPct !== undefined ? 'targetBasicPct' : null,
    ].filter((m): m is string => m !== null);

    if (definedModes.length === 0) {
      issues.push(
        `${stepLabel} must specify exactly one control mode (targetServo, targetPowerW, targetGradePct, or targetBasicPct)`,
      );
    } else if (definedModes.length > 1) {
      issues.push(
        `${stepLabel} has mutually exclusive control modes: ${definedModes.join(', ')}`,
      );
    }

    if (step.targetPowerEndW !== undefined && step.targetPowerW === undefined) {
      issues.push(`${stepLabel} sets targetPowerEndW without targetPowerW`);
    }
    if (step.powerToleranceW !== undefined && step.targetPowerW === undefined) {
      issues.push(`${stepLabel} sets powerToleranceW without targetPowerW`);
    }

    const hasTrigger =
      step.durationSec !== undefined ||
      step.targetMinSpeedMph !== undefined ||
      step.targetMaxSpeedMph !== undefined;
    if (!hasTrigger) {
      issues.push(
        `${stepLabel} must define an auto-advance trigger (durationSec, targetMinSpeedMph, or targetMaxSpeedMph)`,
      );
    }

    let validatedCues: StepCue[] | undefined;
    if (step.cues !== undefined) {
      if (!Array.isArray(step.cues)) {
        issues.push(`${stepLabel}.cues must be an array`);
      } else {
        validatedCues = [];
        for (let c = 0; c < step.cues.length; c++) {
          const cue = step.cues[c] as unknown;
          if (!isPlainObject(cue)) {
            issues.push(`${stepLabel}.cues[${c}] must be an object`);
            continue;
          }
          if (typeof cue.offsetSec !== 'number' || !Number.isFinite(cue.offsetSec) || cue.offsetSec < 0) {
            issues.push(`${stepLabel}.cues[${c}].offsetSec must be a finite number >= 0`);
            continue;
          }
          if (typeof cue.text !== 'string' || !cue.text.trim()) {
            issues.push(`${stepLabel}.cues[${c}].text must be a non-empty string`);
            continue;
          }
          validatedCues.push({ offsetSec: cue.offsetSec, text: cue.text.trim() });
        }
        validatedCues.sort((a, b) => a.offsetSec - b.offsetSec);
      }
    }

    const cleanStep: CalibrationStep = {
      id: step.id,
      phase: step.phase,
      title: step.title,
      instruction: step.instruction,
      ...(targetServo !== undefined ? { targetServo } : {}),
      ...(targetPowerW !== undefined ? { targetPowerW } : {}),
      ...(targetPowerEndW !== undefined ? { targetPowerEndW } : {}),
      ...(powerToleranceW !== undefined ? { powerToleranceW } : {}),
      ...(targetGradePct !== undefined ? { targetGradePct } : {}),
      ...(targetBasicPct !== undefined ? { targetBasicPct } : {}),
      ...(targetCadenceRpm !== undefined ? { targetCadenceRpm } : {}),
      ...(targetMinSpeedMph !== undefined ? { targetMinSpeedMph } : {}),
      ...(targetMaxSpeedMph !== undefined ? { targetMaxSpeedMph } : {}),
      ...(targetSpeedMph !== undefined ? { targetSpeedMph } : {}),
      ...(speedToleranceMph !== undefined ? { speedToleranceMph } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(validatedCues && validatedCues.length > 0 ? { cues: validatedCues } : {}),
    };
    validatedSteps.push(cleanStep);
  }

  if (issues.length > 0) {
    throw new WorkoutValidationError('Workout validation failed', issues);
  }

  return {
    id,
    name,
    shortName,
    estimatedMinutes: estimateProtocolMinutes(validatedSteps),
    description,
    purpose,
    steps: validatedSteps,
    ...(defaults ? { defaults } : {}),
    ...(opts?.sourceFormat ? { sourceFormat: opts.sourceFormat } : {}),
  };
}

export function parseWorkoutJson(
  jsonText: string,
  opts?: {
    defaultId?: string;
    sourceFormat?: WorkoutSourceFormat;
  },
): CalibrationProtocol {
  const cleaned = jsonText.replace(/^\uFEFF/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new WorkoutValidationError(
      `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return validateWorkout(parsed, {
    defaultId: opts?.defaultId,
    sourceFormat: opts?.sourceFormat ?? 'json',
  });
}

export function serializeProtocolToWorkoutJson(protocol: CalibrationProtocol): string {
  if (protocol.steps.length === 0) {
    throw new WorkoutValidationError('Cannot serialize a workout with zero steps');
  }
  const standaloneSteps: CalibrationStep[] = protocol.steps.map((step) => ({
    ...step,
    ...(step.cues ? { cues: step.cues.map((c) => ({ ...c })) } : {}),
  }));

  const doc: WorkoutJsonDocument = {
    schema: IRT_WORKOUT_SCHEMA_V1,
    id: protocol.id,
    name: protocol.name,
    shortName: protocol.shortName,
    description: protocol.description,
    purpose: protocol.purpose,
    ...(protocol.defaults ? { defaults: { ...protocol.defaults } } : {}),
    steps: standaloneSteps,
  };

  return `${JSON.stringify(doc, null, 2)}\n`;
}
