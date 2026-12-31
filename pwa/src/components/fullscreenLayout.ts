export type FullscreenViewMode = 'data' | 'both' | 'chart';

export const FULLSCREEN_VIEW_MODES: readonly FullscreenViewMode[] = [
  'data',
  'both',
  'chart',
] as const;

export const FULLSCREEN_VIEW_MODE_LABELS: Record<FullscreenViewMode, string> = {
  data: 'Data',
  both: 'Both',
  chart: 'Chart',
};

export const FULLSCREEN_VIEW_MODE_STORAGE_KEY = 'irt-fullscreen-view-mode';
export const DEFAULT_FULLSCREEN_VIEW_MODE: FullscreenViewMode = 'data';

/** Minimum horizontal drag distance (CSS px) to register a fullscreen swipe. */
export const FULLSCREEN_SWIPE_MIN_DISTANCE_PX = 48;

/** Horizontal drag must strictly exceed this multiple of vertical drag. */
export const FULLSCREEN_SWIPE_DIRECTION_RATIO = 1.5;

const IGNORED_SWIPE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SwipeElementLike {
  tagName?: string;
  hasAttribute?: (name: string) => boolean;
  closest?: (selector: string) => unknown;
  parentElement?: SwipeElementLike | null;
}

export function isFullscreenViewMode(value: unknown): value is FullscreenViewMode {
  return value === 'data' || value === 'both' || value === 'chart';
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Access to localStorage can throw in restricted browser contexts.
  }
  return null;
}

export function loadFullscreenViewMode(
  storage: Pick<StorageLike, 'getItem'> | null | undefined = getDefaultStorage(),
): FullscreenViewMode {
  if (!storage) return DEFAULT_FULLSCREEN_VIEW_MODE;
  try {
    const raw = storage.getItem(FULLSCREEN_VIEW_MODE_STORAGE_KEY);
    return isFullscreenViewMode(raw) ? raw : DEFAULT_FULLSCREEN_VIEW_MODE;
  } catch {
    return DEFAULT_FULLSCREEN_VIEW_MODE;
  }
}

export function saveFullscreenViewMode(
  mode: FullscreenViewMode,
  storage: Pick<StorageLike, 'setItem'> | null | undefined = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(FULLSCREEN_VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

/**
 * Step between fullscreen view modes in order ['data', 'both', 'chart'].
 * Clamps at the ends instead of wrapping so swiping feels grounded.
 */
export function stepFullscreenViewMode(
  current: FullscreenViewMode,
  direction: 'next' | 'prev',
): FullscreenViewMode {
  const idx = FULLSCREEN_VIEW_MODES.indexOf(current);
  if (idx === -1) return DEFAULT_FULLSCREEN_VIEW_MODE;
  if (direction === 'next') {
    return FULLSCREEN_VIEW_MODES[Math.min(FULLSCREEN_VIEW_MODES.length - 1, idx + 1)];
  }
  return FULLSCREEN_VIEW_MODES[Math.max(0, idx - 1)];
}

/**
 * Classify a completed touch gesture as a horizontal swipe across fullscreen views.
 * - Swipe left (dx < 0) moves forward ('next': data -> both -> chart).
 * - Swipe right (dx > 0) moves backward ('prev': chart -> both -> data).
 * - Requires |dx| >= minDistancePx AND |dx| > directionRatio * |dy| so vertical
 *   scrolling is never hijacked.
 */
export function detectFullscreenSwipe(params: {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  minDistancePx?: number;
  directionRatio?: number;
}): 'next' | 'prev' | null {
  const minDistance = params.minDistancePx ?? FULLSCREEN_SWIPE_MIN_DISTANCE_PX;
  const ratio = params.directionRatio ?? FULLSCREEN_SWIPE_DIRECTION_RATIO;
  const dx = params.endX - params.startX;
  const dy = params.endY - params.startY;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  if (!Number.isFinite(absDx) || !Number.isFinite(absDy)) return null;
  if (absDx < minDistance) return null;
  if (absDx <= ratio * absDy) return null;

  return dx < 0 ? 'next' : 'prev';
}

/**
 * Returns true if a touch gesture started on an interactive control that should
 * keep horizontal drags for itself (inputs including range sliders, textareas,
 * selects, buttons, or any element inside [data-no-swipe]).
 */
export function shouldIgnoreSwipeTarget(target: EventTarget | SwipeElementLike | null): boolean {
  let node = target as SwipeElementLike | null;
  if (!node || typeof node !== 'object') return false;

  if (typeof node.closest === 'function') {
    if (node.closest('input, textarea, select, button, [data-no-swipe]')) {
      return true;
    }
    return false;
  }

  let depth = 0;
  while (node && depth < 32) {
    if (typeof node.tagName === 'string' && IGNORED_SWIPE_TAGS.has(node.tagName.toUpperCase())) {
      return true;
    }
    if (typeof node.hasAttribute === 'function' && node.hasAttribute('data-no-swipe')) {
      return true;
    }
    node = node.parentElement ?? null;
    depth += 1;
  }
  return false;
}
