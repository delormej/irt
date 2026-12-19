import {
  CalibrationPhase,
  CalibrationProtocol,
  CalibrationStep,
  estimateProtocolMinutes,
} from './protocols';
import { WORKOUT_BOUNDS, WorkoutValidationError, slugifyProtocolId } from './workoutSchema';

interface CourseDataPoint {
  timeMin: number;
  value: number;
}

interface GlobalCourseCue {
  globalSec: number;
  text: string;
}

function stripExtension(filename?: string): string {
  if (!filename) return '';
  return filename.replace(/\.[^.]+$/, '').trim();
}

function truncateShortName(name: string): string {
  if (name.length <= 28) return name;
  return `${name.slice(0, 27).trimEnd()}…`;
}

const HEADER_FTP_MIN_W = 50;
const HEADER_FTP_MAX_W = 600;
const FALLBACK_SPRINT_FTP_W = 250;

export function parseMrcErgWorkout(
  text: string,
  options: { format: 'mrc' | 'erg'; ftpW?: number; filename?: string },
): CalibrationProtocol {
  const { format, ftpW: optionFtpW, filename } = options;
  if (optionFtpW !== undefined && (!Number.isFinite(optionFtpW) || optionFtpW <= 0)) {
    throw new WorkoutValidationError('FTP must be a positive finite number');
  }

  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);

  let section: 'none' | 'header' | 'data' | 'text' = 'none';
  let description = '';
  let fileNameHeader = '';
  let unitsMode: 'percent' | 'watts' | null = null;
  let headerFtpW: number | undefined;

  const dataPoints: CourseDataPoint[] = [];
  const globalCues: GlobalCourseCue[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const upper = trimmed.toUpperCase();
    if (upper === '[COURSE HEADER]') {
      section = 'header';
      continue;
    }
    if (upper === '[END COURSE HEADER]') {
      section = 'none';
      continue;
    }
    if (upper === '[COURSE DATA]') {
      section = 'data';
      continue;
    }
    if (upper === '[END COURSE DATA]') {
      section = 'none';
      continue;
    }
    if (upper === '[COURSE TEXT]') {
      section = 'text';
      continue;
    }
    if (upper === '[END COURSE TEXT]') {
      section = 'none';
      continue;
    }

    if (section === 'header') {
      if (upper.includes('MINUTES') && upper.includes('WATTS')) {
        unitsMode = 'watts';
        continue;
      }
      if (upper.includes('MINUTES') && upper.includes('PERCENT')) {
        unitsMode = 'percent';
        continue;
      }
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim().toUpperCase();
        const val = trimmed.slice(eqIdx + 1).trim();
        if (key === 'DESCRIPTION') description = val;
        else if (key === 'FILE NAME') fileNameHeader = val;
        else if (key === 'FTP') {
          const parsedFtp = Number(val);
          if (
            Number.isFinite(parsedFtp) &&
            parsedFtp >= HEADER_FTP_MIN_W &&
            parsedFtp <= HEADER_FTP_MAX_W
          ) {
            headerFtpW = parsedFtp;
          }
        }
      }
      continue;
    }

    if (section === 'data') {
      const parts = trimmed.split(/\s+/);
      if (parts.length < 2) {
        throw new WorkoutValidationError(
          `Invalid [COURSE DATA] row at line ${lineIdx + 1}: "${trimmed}"`,
        );
      }
      const timeMin = Number(parts[0]);
      const value = Number(parts[1]);
      if (!Number.isFinite(timeMin) || !Number.isFinite(value) || timeMin < 0 || value < 0) {
        throw new WorkoutValidationError(
          `Invalid numeric values in [COURSE DATA] at line ${lineIdx + 1}: "${trimmed}"`,
        );
      }
      dataPoints.push({ timeMin, value });
      continue;
    }

    if (section === 'text') {
      let globalSecRaw: string;
      let cueText: string;
      if (rawLine.includes('\t')) {
        const cols = trimmed.split(/\t+/);
        globalSecRaw = cols[0].trim();
        cueText = (cols[1] ?? '').trim();
        if (cols.length === 2) {
          cueText = cueText.replace(/\s{2,}\d+(?:\.\d+)?$/, '').trim();
        }
      } else {
        const match = /^(\d+(?:\.\d+)?)\s+(.+)$/.exec(trimmed);
        if (!match) continue;
        globalSecRaw = match[1];
        cueText = match[2].trim().replace(/\s{2,}\d+(?:\.\d+)?$/, '').trim();
      }
      const globalSec = Number(globalSecRaw);
      if (Number.isFinite(globalSec) && globalSec >= 0 && cueText) {
        globalCues.push({ globalSec, text: cueText });
      }
    }
  }

  if (dataPoints.length < 2) {
    throw new WorkoutValidationError(
      `${format.toUpperCase()} file must contain a [COURSE DATA] section with at least 2 points`,
    );
  }

  const isPercent = unitsMode !== null ? unitsMode === 'percent' : format === 'mrc';
  const effectiveFtpW = optionFtpW ?? headerFtpW;
  if (isPercent && effectiveFtpW === undefined) {
    throw new WorkoutValidationError(
      'FTP must be provided (via options.ftpW or [COURSE HEADER] FTP in 50..600)',
    );
  }
  const sprintThresholdFtpW = effectiveFtpW ?? FALLBACK_SPRINT_FTP_W;

  const toWatts = (val: number, rowIdx: number): number => {
    const w = isPercent ? Math.round((val / 100) * (effectiveFtpW as number)) : Math.round(val);
    if (w < WORKOUT_BOUNDS.POWER_MIN_W || w > WORKOUT_BOUNDS.POWER_MAX_W) {
      throw new WorkoutValidationError(
        `${format.toUpperCase()} point #${rowIdx + 1} power (${w} W) exceeds ${WORKOUT_BOUNDS.POWER_MIN_W}..${WORKOUT_BOUNDS.POWER_MAX_W} W`,
      );
    }
    return w;
  };

  interface TimedStepEntry {
    step: CalibrationStep;
    startSec: number;
    endSec: number;
  }

  const timedSteps: TimedStepEntry[] = [];

  for (let i = 0; i < dataPoints.length - 1; i++) {
    const p0 = dataPoints[i];
    const p1 = dataPoints[i + 1];

    if (p1.timeMin < p0.timeMin) {
      throw new WorkoutValidationError(
        `Non-monotonic timestamps in [COURSE DATA]: ${p1.timeMin} min follows ${p0.timeMin} min`,
      );
    }

    // Zero-duration vertical step transition: start next segment at p1.
    if (p1.timeMin === p0.timeMin) {
      continue;
    }

    const startSec = Math.round(p0.timeMin * 60);
    const endSec = Math.round(p1.timeMin * 60);
    const durationSec = endSec - startSec;
    if (durationSec <= 0) {
      continue;
    }
    if (durationSec > WORKOUT_BOUNDS.DURATION_MAX_SEC) {
      throw new WorkoutValidationError(
        `Interval duration (${durationSec} s) exceeds maximum ${WORKOUT_BOUNDS.DURATION_MAX_SEC} s`,
      );
    }

    const startW = toWatts(p0.value, i);
    const endW = toWatts(p1.value, i + 1);
    const stepNum = timedSteps.length + 1;

    const isRamp = startW !== endW;
    const phase: CalibrationPhase =
      !isRamp && startW >= Math.round(sprintThresholdFtpW * 1.25) ? 'sprint' : 'erg';

    const step: CalibrationStep = {
      id: `${format}_step_${stepNum}`,
      phase,
      title: isRamp ? `Ramp ${stepNum} · ${startW}→${endW} W` : `Interval ${stepNum} · ${startW} W`,
      instruction: isRamp
        ? `ERG RAMP · ${startW}→${endW} W`
        : `ERG ${startW} W · STEADY CADENCE`,
      targetPowerW: startW,
      ...(isRamp ? { targetPowerEndW: endW } : {}),
      powerToleranceW: 15,
      durationSec,
    };

    timedSteps.push({ step, startSec, endSec });
  }

  if (timedSteps.length === 0) {
    throw new WorkoutValidationError(
      `${format.toUpperCase()} [COURSE DATA] produced zero timed intervals`,
    );
  }

  // Classify trailing downward ramp as cooldown for clearer UI phase color.
  const lastEntry = timedSteps[timedSteps.length - 1];
  if (
    lastEntry.step.targetPowerW !== undefined &&
    lastEntry.step.targetPowerEndW !== undefined &&
    lastEntry.step.targetPowerEndW < lastEntry.step.targetPowerW
  ) {
    lastEntry.step.phase = 'cooldown';
  }

  // Map workout-global [COURSE TEXT] timestamps into step-relative cues.
  for (const cue of globalCues) {
    let target = timedSteps[timedSteps.length - 1];
    if (cue.globalSec < timedSteps[0].startSec) {
      target = timedSteps[0];
    } else {
      for (const entry of timedSteps) {
        if (cue.globalSec >= entry.startSec && cue.globalSec < entry.endSec) {
          target = entry;
          break;
        }
      }
    }
    const offsetSec = Math.max(0, Math.round(cue.globalSec - target.startSec));
    if (!target.step.cues) target.step.cues = [];
    target.step.cues.push({ offsetSec, text: cue.text });
  }

  const steps = timedSteps.map((entry) => {
    if (entry.step.cues) {
      entry.step.cues.sort((a, b) => a.offsetSec - b.offsetSec);
    }
    return entry.step;
  });

  const filenameStem = stripExtension(filename);
  const headerStem = stripExtension(fileNameHeader);
  const name = description || headerStem || filenameStem || `Imported ${format.toUpperCase()} Workout`;
  const id = slugifyProtocolId(filenameStem || headerStem || name, `${format}_workout`);
  const estimatedMinutes = estimateProtocolMinutes(steps);

  const headerFtpNote =
    headerFtpW !== undefined ? `; header FTP ${Math.round(headerFtpW)} W` : '';

  return {
    id,
    name,
    shortName: truncateShortName(name),
    estimatedMinutes,
    description:
      description ||
      `${estimatedMinutes} min ${format.toUpperCase()} workout${isPercent ? ` scaled to ${Math.round(effectiveFtpW as number)} W FTP` : ' (watts)'}.`,
    purpose: isPercent
      ? `Imported ${format.toUpperCase()} workout (%FTP scaled to ${Math.round(effectiveFtpW as number)} W FTP${headerFtpNote}).`
      : `Imported ${format.toUpperCase()} workout (absolute watts${headerFtpNote}).`,
    steps,
    defaults: {
      standaloneRollerPm: false,
      autoRecordAntLog: false,
    },
    sourceFormat: format,
  };
}
