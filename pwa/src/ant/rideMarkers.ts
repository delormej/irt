/**
 * Unified Phase 20.1 + Phase 19 §4 quick ride markers.
 * Emits timestamped marker payloads into whichever session recorder (ANT or BLE) is active.
 */

export type QuickMarkerPresetId =
  | 'seated'
  | 'standing'
  | 'seated_grind'
  | 'cadence_change'
  | 'shift'
  | 'sprint';

export type QuickMarkerKind = QuickMarkerPresetId | 'note';

export interface QuickMarkerSpec {
  id: QuickMarkerPresetId;
  label: string;
  markerLabel: string;
  category: 'posture' | 'event';
}

export const QUICK_RIDE_MARKERS: readonly QuickMarkerSpec[] = [
  { id: 'seated', label: 'Seated', markerLabel: 'seated', category: 'posture' },
  { id: 'standing', label: 'Standing', markerLabel: 'standing', category: 'posture' },
  { id: 'seated_grind', label: 'Seated Grind', markerLabel: 'seated_grind', category: 'posture' },
  { id: 'cadence_change', label: 'Cadence change', markerLabel: 'cadence_change', category: 'event' },
  { id: 'shift', label: 'Shift', markerLabel: 'shift', category: 'event' },
  { id: 'sprint', label: 'Sprint', markerLabel: 'sprint', category: 'event' },
] as const;

export interface QuickMarkerContext {
  rollerPowerW?: number | null;
  pmPowerW?: number | null;
  speedMps?: number | null;
  cadenceRpm?: number | null;
  servoPosition?: number | null;
  ergTargetW?: number | null;
}

export interface QuickMarkerPayload {
  label: string;
  details: Record<string, unknown>;
}

/**
 * Build a structured JSONL marker payload for a quick ride marker button or note.
 * Returns null if `kind === 'note'` and `noteText` is empty/whitespace.
 */
export function buildQuickMarkerPayload(
  kind: QuickMarkerKind,
  opts?: { noteText?: string; context?: QuickMarkerContext },
): QuickMarkerPayload | null {
  const details: Record<string, unknown> = { source: 'quick_marker' };

  if (kind === 'note') {
    const trimmed = (opts?.noteText ?? '').trim();
    if (!trimmed) return null;
    details.text = trimmed;
  }

  const ctx = opts?.context;
  if (ctx) {
    if (ctx.rollerPowerW !== undefined && ctx.rollerPowerW !== null) {
      details.rollerPowerW = Math.round(ctx.rollerPowerW);
    }
    if (ctx.pmPowerW !== undefined && ctx.pmPowerW !== null) {
      details.pmPowerW = Math.round(ctx.pmPowerW);
    }
    if (ctx.speedMps !== undefined && ctx.speedMps !== null) {
      details.speedMps = Number(ctx.speedMps.toFixed(3));
    }
    if (ctx.cadenceRpm !== undefined && ctx.cadenceRpm !== null) {
      details.cadenceRpm = Math.round(ctx.cadenceRpm);
    }
    if (ctx.servoPosition !== undefined && ctx.servoPosition !== null) {
      details.servoPosition = Math.round(ctx.servoPosition);
    }
    if (ctx.ergTargetW !== undefined && ctx.ergTargetW !== null) {
      details.ergTargetW = Math.round(ctx.ergTargetW);
    }
  }

  const spec = QUICK_RIDE_MARKERS.find((m) => m.id === kind);
  return {
    label: spec ? spec.markerLabel : 'note',
    details,
  };
}
