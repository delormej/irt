import {
  CalibrationPhase,
  CalibrationProtocol,
  CalibrationStep,
  StepCue,
  estimateProtocolMinutes,
} from './protocols';
import { WORKOUT_BOUNDS, WorkoutValidationError, slugifyProtocolId } from './workoutSchema';

interface XmlElement {
  tag: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-fA-F]+));/g,
    (match, named: string, dec?: string, hex?: string) => {
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      switch (named) {
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        case 'amp':
          return '&';
        default:
          return match;
      }
    },
  );
}

function parseXmlTree(input: string): XmlElement[] {
  const xml = input.replace(/^\uFEFF/, '');
  const roots: XmlElement[] = [];
  const stack: XmlElement[] = [];
  const len = xml.length;
  let pos = 0;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      const trailing = xml.slice(pos);
      if (stack.length > 0) {
        stack[stack.length - 1].text += decodeXmlEntities(trailing);
      } else if (trailing.trim()) {
        throw new WorkoutValidationError('Malformed XML: unexpected text outside root element');
      }
      break;
    }

    if (lt > pos) {
      const textChunk = xml.slice(pos, lt);
      if (stack.length > 0) {
        stack[stack.length - 1].text += decodeXmlEntities(textChunk);
      } else if (textChunk.trim()) {
        throw new WorkoutValidationError('Malformed XML: unexpected text before root element');
      }
    }

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end === -1) {
        throw new WorkoutValidationError('Malformed XML: unterminated comment');
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end === -1) {
        throw new WorkoutValidationError('Malformed XML: unterminated CDATA section');
      }
      if (stack.length > 0) {
        stack[stack.length - 1].text += xml.slice(lt + 9, end);
      }
      pos = end + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end === -1) {
        throw new WorkoutValidationError('Malformed XML: unterminated processing instruction');
      }
      pos = end + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end === -1) {
        throw new WorkoutValidationError('Malformed XML: unterminated declaration');
      }
      pos = end + 1;
      continue;
    }

    if (xml.startsWith('</', lt)) {
      const end = xml.indexOf('>', lt + 2);
      if (end === -1) {
        throw new WorkoutValidationError('Malformed XML: unterminated closing tag');
      }
      const closeTag = xml.slice(lt + 2, end).trim().toLowerCase();
      if (!closeTag) {
        throw new WorkoutValidationError('Malformed XML: empty closing tag');
      }
      const open = stack.pop();
      if (!open || open.tag !== closeTag) {
        throw new WorkoutValidationError(
          `Malformed XML: mismatched closing tag </${closeTag}>${open ? ` (expected </${open.tag}>)` : ''}`,
        );
      }
      pos = end + 1;
      continue;
    }

    // Opening or self-closing tag
    let cursor = lt + 1;
    while (cursor < len && /\s/.test(xml[cursor])) cursor++;
    const nameStart = cursor;
    while (cursor < len && /[a-zA-Z0-9_.:-]/.test(xml[cursor])) cursor++;
    const tagName = xml.slice(nameStart, cursor).toLowerCase();
    if (!tagName) {
      throw new WorkoutValidationError(`Malformed XML: invalid tag at offset ${lt}`);
    }

    const attrs: Record<string, string> = {};
    let selfClosing = false;
    let closedTag = false;

    while (cursor < len) {
      while (cursor < len && /\s/.test(xml[cursor])) cursor++;
      if (cursor >= len) break;

      if (xml[cursor] === '>') {
        cursor++;
        closedTag = true;
        break;
      }
      if (xml[cursor] === '/' && xml[cursor + 1] === '>') {
        selfClosing = true;
        cursor += 2;
        closedTag = true;
        break;
      }

      const attrStart = cursor;
      while (cursor < len && /[a-zA-Z0-9_.:-]/.test(xml[cursor])) cursor++;
      const attrName = xml.slice(attrStart, cursor).toLowerCase();
      if (!attrName) {
        throw new WorkoutValidationError(
          `Malformed XML: invalid attribute syntax inside <${tagName}>`,
        );
      }

      while (cursor < len && /\s/.test(xml[cursor])) cursor++;
      if (xml[cursor] !== '=') {
        attrs[attrName] = '';
        continue;
      }
      cursor++; // skip '='
      while (cursor < len && /\s/.test(xml[cursor])) cursor++;

      const quote = xml[cursor];
      if (quote === '"' || quote === "'") {
        cursor++;
        const valStart = cursor;
        const valEnd = xml.indexOf(quote, cursor);
        if (valEnd === -1) {
          throw new WorkoutValidationError(
            `Malformed XML: unterminated attribute "${attrName}" on <${tagName}>`,
          );
        }
        attrs[attrName] = decodeXmlEntities(xml.slice(valStart, valEnd));
        cursor = valEnd + 1;
      } else {
        const valStart = cursor;
        while (cursor < len && !/[\s/>]/.test(xml[cursor])) cursor++;
        attrs[attrName] = decodeXmlEntities(xml.slice(valStart, cursor));
      }
    }

    if (!closedTag) {
      throw new WorkoutValidationError(`Malformed XML: unclosed tag <${tagName}>`);
    }

    const el: XmlElement = { tag: tagName, attrs, children: [], text: '' };
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(el);
    } else {
      roots.push(el);
    }

    if (!selfClosing) {
      stack.push(el);
    }
    pos = cursor;
  }

  if (stack.length > 0) {
    throw new WorkoutValidationError(
      `Malformed XML: unclosed tag <${stack[stack.length - 1].tag}>`,
    );
  }

  return roots;
}

function parseOptionalNumber(raw: string | undefined): number | undefined {
  if (raw === undefined || !raw.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) ? n : undefined;
}

function parseDurationSec(attrs: Record<string, string>, attrKey: string, label: string): number {
  const raw = parseOptionalNumber(attrs[attrKey]);
  if (raw === undefined || raw <= 0) {
    throw new WorkoutValidationError(`${label} requires a positive numeric "${attrKey}"`);
  }
  const rounded = Math.round(raw);
  if (rounded <= 0 || rounded > WORKOUT_BOUNDS.DURATION_MAX_SEC) {
    throw new WorkoutValidationError(
      `${label} "${attrKey}" (${rounded} s) must be within 1..${WORKOUT_BOUNDS.DURATION_MAX_SEC}`,
    );
  }
  return rounded;
}

function parseCadenceRpm(raw: string | undefined): number | undefined {
  const n = parseOptionalNumber(raw);
  if (n === undefined || n <= 0) return undefined;
  const rounded = Math.round(n);
  if (rounded < WORKOUT_BOUNDS.CADENCE_MIN_RPM || rounded > WORKOUT_BOUNDS.CADENCE_MAX_RPM) {
    return Math.min(WORKOUT_BOUNDS.CADENCE_MAX_RPM, Math.max(WORKOUT_BOUNDS.CADENCE_MIN_RPM, rounded));
  }
  return rounded;
}

function fractionToWatts(fraction: number, ftpW: number, label: string): number {
  if (!Number.isFinite(fraction) || fraction < 0) {
    throw new WorkoutValidationError(`${label} has invalid power fraction (${fraction})`);
  }
  const watts = Math.round(fraction * ftpW);
  if (watts < WORKOUT_BOUNDS.POWER_MIN_W || watts > WORKOUT_BOUNDS.POWER_MAX_W) {
    throw new WorkoutValidationError(
      `${label} target power (${watts} W at FTP ${Math.round(ftpW)} W) exceeds ${WORKOUT_BOUNDS.POWER_MIN_W}..${WORKOUT_BOUNDS.POWER_MAX_W} W`,
    );
  }
  return watts;
}

function extractTextEvents(el: XmlElement): StepCue[] {
  const cues: StepCue[] = [];
  for (const child of el.children) {
    if (child.tag !== 'textevent') continue;
    const text = (child.attrs.message ?? child.text ?? '').trim();
    if (!text) continue;
    const offset = parseOptionalNumber(child.attrs.timeoffset) ?? 0;
    cues.push({ offsetSec: Math.max(0, Math.round(offset)), text });
  }
  cues.sort((a, b) => a.offsetSec - b.offsetSec);
  return cues;
}

function stripExtension(filename?: string): string {
  if (!filename) return '';
  return filename.replace(/\.[^.]+$/, '').trim();
}

function truncateShortName(name: string): string {
  if (name.length <= 28) return name;
  return `${name.slice(0, 27).trimEnd()}…`;
}

export function parseZwoWorkout(
  xmlText: string,
  options: { ftpW: number; filename?: string },
): CalibrationProtocol {
  const { ftpW, filename } = options;
  if (!Number.isFinite(ftpW) || ftpW <= 0) {
    throw new WorkoutValidationError('FTP must be a positive finite number');
  }

  const roots = parseXmlTree(xmlText);
  const workoutFile = roots.find((r) => r.tag === 'workout_file');
  if (!workoutFile) {
    throw new WorkoutValidationError('ZWO file is missing root <workout_file> element');
  }

  const workoutEl = workoutFile.children.find((c) => c.tag === 'workout');
  if (!workoutEl) {
    throw new WorkoutValidationError('ZWO file is missing <workout> element');
  }

  const rawName = workoutFile.children.find((c) => c.tag === 'name')?.text.trim() ?? '';
  const rawDescription = workoutFile.children.find((c) => c.tag === 'description')?.text.trim() ?? '';
  const rawAuthor = workoutFile.children.find((c) => c.tag === 'author')?.text.trim() ?? '';

  const filenameStem = stripExtension(filename);
  const name = rawName || filenameStem || 'Imported ZWO Workout';
  const id = slugifyProtocolId(filenameStem || name, 'zwo_workout');

  const steps: CalibrationStep[] = [];
  let seq = 0;

  for (const node of workoutEl.children) {
    const tag = node.tag;
    const attrs = node.attrs;

    if (tag === 'steadystate') {
      seq++;
      const durationSec = parseDurationSec(attrs, 'duration', '<SteadyState>');
      const powerFrac =
        parseOptionalNumber(attrs.power) ??
        parseOptionalNumber(attrs.powerlow) ??
        parseOptionalNumber(attrs.powerhigh);
      if (powerFrac === undefined) {
        throw new WorkoutValidationError('<SteadyState> is missing Power / PowerLow attribute');
      }
      const watts = fractionToWatts(powerFrac, ftpW, '<SteadyState>');
      const cadence = parseCadenceRpm(attrs.cadence);
      const cues = extractTextEvents(node);
      const phase: CalibrationPhase = powerFrac >= 1.25 ? 'sprint' : 'erg';

      steps.push({
        id: `zwo_steady_${seq}`,
        phase,
        title: `Steady · ${watts} W`,
        instruction: `ERG ${watts} W · STEADY CADENCE`,
        targetPowerW: watts,
        powerToleranceW: 15,
        durationSec,
        ...(cadence !== undefined ? { targetCadenceRpm: cadence } : {}),
        ...(cues.length > 0 ? { cues } : {}),
      });
      continue;
    }

    if (tag === 'warmup') {
      seq++;
      const durationSec = parseDurationSec(attrs, 'duration', '<Warmup>');
      const pLow = parseOptionalNumber(attrs.powerlow);
      const pHigh = parseOptionalNumber(attrs.powerhigh);
      if (pLow === undefined || pHigh === undefined) {
        throw new WorkoutValidationError('<Warmup> requires PowerLow and PowerHigh attributes');
      }
      const startW = fractionToWatts(Math.min(pLow, pHigh), ftpW, '<Warmup>');
      const endW = fractionToWatts(Math.max(pLow, pHigh), ftpW, '<Warmup>');
      const cadence = parseCadenceRpm(attrs.cadence);
      const cues = extractTextEvents(node);

      steps.push({
        id: `zwo_warmup_${seq}`,
        phase: 'erg',
        title: startW === endW ? `Warm-Up · ${startW} W` : `Warm-Up · ${startW}→${endW} W`,
        instruction:
          startW === endW
            ? `WARM UP · ERG ${startW} W`
            : `WARM UP RAMP · ${startW}→${endW} W`,
        targetPowerW: startW,
        ...(endW !== startW ? { targetPowerEndW: endW } : {}),
        powerToleranceW: 15,
        durationSec,
        ...(cadence !== undefined ? { targetCadenceRpm: cadence } : {}),
        ...(cues.length > 0 ? { cues } : {}),
      });
      continue;
    }

    if (tag === 'cooldown') {
      seq++;
      const durationSec = parseDurationSec(attrs, 'duration', '<Cooldown>');
      const pLow = parseOptionalNumber(attrs.powerlow);
      const pHigh = parseOptionalNumber(attrs.powerhigh);
      if (pLow === undefined || pHigh === undefined) {
        throw new WorkoutValidationError('<Cooldown> requires PowerLow and PowerHigh attributes');
      }
      // Normalize both Zwift (PowerLow > PowerHigh) and Intervals.icu (PowerLow < PowerHigh)
      // so cooldowns always ramp downward (high -> low).
      const startW = fractionToWatts(Math.max(pLow, pHigh), ftpW, '<Cooldown>');
      const endW = fractionToWatts(Math.min(pLow, pHigh), ftpW, '<Cooldown>');
      const cadence = parseCadenceRpm(attrs.cadence);
      const cues = extractTextEvents(node);

      steps.push({
        id: `zwo_cooldown_${seq}`,
        phase: 'cooldown',
        title: startW === endW ? `Cool-Down · ${startW} W` : `Cool-Down · ${startW}→${endW} W`,
        instruction:
          startW === endW
            ? `COOL-DOWN · ERG ${startW} W`
            : `COOL-DOWN RAMP · ${startW}→${endW} W`,
        targetPowerW: startW,
        ...(endW !== startW ? { targetPowerEndW: endW } : {}),
        powerToleranceW: 15,
        durationSec,
        ...(cadence !== undefined ? { targetCadenceRpm: cadence } : {}),
        ...(cues.length > 0 ? { cues } : {}),
      });
      continue;
    }

    if (tag === 'ramp') {
      seq++;
      const durationSec = parseDurationSec(attrs, 'duration', '<Ramp>');
      const pLow = parseOptionalNumber(attrs.powerlow);
      const pHigh = parseOptionalNumber(attrs.powerhigh);
      if (pLow === undefined || pHigh === undefined) {
        throw new WorkoutValidationError('<Ramp> requires PowerLow and PowerHigh attributes');
      }
      const startW = fractionToWatts(pLow, ftpW, '<Ramp>');
      const endW = fractionToWatts(pHigh, ftpW, '<Ramp>');
      const cadence = parseCadenceRpm(attrs.cadence);
      const cues = extractTextEvents(node);

      steps.push({
        id: `zwo_ramp_${seq}`,
        phase: 'erg',
        title: startW === endW ? `Ramp · ${startW} W` : `Ramp · ${startW}→${endW} W`,
        instruction:
          startW === endW ? `ERG ${startW} W` : `ERG RAMP · ${startW}→${endW} W`,
        targetPowerW: startW,
        ...(endW !== startW ? { targetPowerEndW: endW } : {}),
        powerToleranceW: 15,
        durationSec,
        ...(cadence !== undefined ? { targetCadenceRpm: cadence } : {}),
        ...(cues.length > 0 ? { cues } : {}),
      });
      continue;
    }

    if (tag === 'intervalst') {
      seq++;
      const repeatRaw = parseOptionalNumber(attrs.repeat);
      if (repeatRaw === undefined || !Number.isInteger(repeatRaw) || repeatRaw < 1 || repeatRaw > 100) {
        throw new WorkoutValidationError('<IntervalsT> requires integer Repeat in 1..100');
      }
      const onDuration = parseDurationSec(attrs, 'onduration', '<IntervalsT>');
      let offDuration = 0;
      if (attrs.offduration !== undefined && attrs.offduration.trim() !== '') {
        const offDurationRaw = parseOptionalNumber(attrs.offduration);
        if (offDurationRaw === undefined || !Number.isFinite(offDurationRaw) || offDurationRaw < 0) {
          throw new WorkoutValidationError(
            `<IntervalsT> OffDuration ("${attrs.offduration}") must be a finite number >= 0`,
          );
        }
        offDuration = Math.round(offDurationRaw);
        if (offDuration > WORKOUT_BOUNDS.DURATION_MAX_SEC) {
          throw new WorkoutValidationError(
            `<IntervalsT> OffDuration (${offDuration} s) must be within 0..${WORKOUT_BOUNDS.DURATION_MAX_SEC}`,
          );
        }
      }

      const onPowerFrac = parseOptionalNumber(attrs.onpower);
      const offPowerFrac = parseOptionalNumber(attrs.offpower);
      if (onPowerFrac === undefined) {
        throw new WorkoutValidationError('<IntervalsT> requires OnPower attribute');
      }
      if (offDuration > 0 && offPowerFrac === undefined) {
        throw new WorkoutValidationError('<IntervalsT> requires OffPower attribute when OffDuration > 0');
      }

      const onW = fractionToWatts(onPowerFrac, ftpW, '<IntervalsT> OnPower');
      const offW =
        offPowerFrac !== undefined ? fractionToWatts(offPowerFrac, ftpW, '<IntervalsT> OffPower') : 0;
      const onCadence = parseCadenceRpm(attrs.cadence);
      const offCadence = parseCadenceRpm(attrs.cadenceresting);
      const onPhase: CalibrationPhase = onPowerFrac >= 1.25 ? 'sprint' : 'erg';

      const blockSteps: Array<{ step: CalibrationStep; startOffsetSec: number; endOffsetSec: number }> = [];
      let blockCursor = 0;

      for (let i = 1; i <= repeatRaw; i++) {
        const onStep: CalibrationStep = {
          id: `zwo_int_${seq}_${i}_on`,
          phase: onPhase,
          title: `Interval ${i}/${repeatRaw} · ${onW} W`,
          instruction:
            onPhase === 'sprint'
              ? `HARD EFFORT · ERG ${onW} W`
              : `INTERVAL ${i}/${repeatRaw} · ERG ${onW} W`,
          targetPowerW: onW,
          powerToleranceW: 15,
          durationSec: onDuration,
          ...(onCadence !== undefined ? { targetCadenceRpm: onCadence } : {}),
        };
        blockSteps.push({
          step: onStep,
          startOffsetSec: blockCursor,
          endOffsetSec: blockCursor + onDuration,
        });
        blockCursor += onDuration;

        if (offDuration > 0) {
          const offStep: CalibrationStep = {
            id: `zwo_int_${seq}_${i}_off`,
            phase: 'rest',
            title: `Recovery ${i}/${repeatRaw} · ${offW} W`,
            instruction: `RECOVERY · ERG ${offW} W`,
            targetPowerW: offW,
            powerToleranceW: 15,
            durationSec: offDuration,
            ...(offCadence !== undefined ? { targetCadenceRpm: offCadence } : {}),
          };
          blockSteps.push({
            step: offStep,
            startOffsetSec: blockCursor,
            endOffsetSec: blockCursor + offDuration,
          });
          blockCursor += offDuration;
        }
      }

      // Map nested <textevent> offsets (measured from start of <IntervalsT>) to child steps.
      const blockCues = extractTextEvents(node);
      for (const cue of blockCues) {
        let target = blockSteps[blockSteps.length - 1];
        for (const entry of blockSteps) {
          if (cue.offsetSec >= entry.startOffsetSec && cue.offsetSec < entry.endOffsetSec) {
            target = entry;
            break;
          }
        }
        const localOffset = Math.max(0, cue.offsetSec - target.startOffsetSec);
        if (!target.step.cues) target.step.cues = [];
        target.step.cues.push({ offsetSec: localOffset, text: cue.text });
      }
      for (const entry of blockSteps) {
        if (entry.step.cues) {
          entry.step.cues.sort((a, b) => a.offsetSec - b.offsetSec);
        }
        steps.push(entry.step);
      }
      continue;
    }

    if (tag === 'freeride') {
      seq++;
      const durationSec = parseDurationSec(attrs, 'duration', '<FreeRide>');
      const cadence = parseCadenceRpm(attrs.cadence);
      const cues = extractTextEvents(node);

      steps.push({
        id: `zwo_freeride_${seq}`,
        phase: 'hold',
        title: 'Free Ride · Magnet Parked',
        instruction: 'FREE RIDE · SPIN BY FEEL',
        targetServo: WORKOUT_BOUNDS.SERVO_MAX,
        durationSec,
        ...(cadence !== undefined ? { targetCadenceRpm: cadence } : {}),
        ...(cues.length > 0 ? { cues } : {}),
      });
      continue;
    }
  }

  if (steps.length === 0) {
    throw new WorkoutValidationError('ZWO <workout> contains no supported workout steps');
  }

  const purpose = rawAuthor
    ? `Imported Zwift workout by ${rawAuthor} (FTP ${Math.round(ftpW)} W).`
    : `Imported Zwift workout (FTP ${Math.round(ftpW)} W).`;

  return {
    id,
    name,
    shortName: truncateShortName(name),
    estimatedMinutes: estimateProtocolMinutes(steps),
    description:
      rawDescription ||
      `${estimateProtocolMinutes(steps)} min Zwift workout scaled to ${Math.round(ftpW)} W FTP.`,
    purpose,
    steps,
    defaults: {
      standaloneRollerPm: false,
      autoRecordAntLog: false,
    },
    sourceFormat: 'zwo',
  };
}
