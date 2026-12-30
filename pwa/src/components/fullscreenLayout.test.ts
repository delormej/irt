import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FULLSCREEN_VIEW_MODE,
  FULLSCREEN_SWIPE_DIRECTION_RATIO,
  FULLSCREEN_SWIPE_MIN_DISTANCE_PX,
  FULLSCREEN_VIEW_MODES,
  FULLSCREEN_VIEW_MODE_STORAGE_KEY,
  type StorageLike,
  type SwipeElementLike,
  detectFullscreenSwipe,
  isFullscreenViewMode,
  loadFullscreenViewMode,
  saveFullscreenViewMode,
  shouldIgnoreSwipeTarget,
  stepFullscreenViewMode,
} from './fullscreenLayout';

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('fullscreenLayout view modes', () => {
  it('defines ordered modes data -> both -> chart with default both', () => {
    expect(FULLSCREEN_VIEW_MODES).toEqual(['data', 'both', 'chart']);
    expect(DEFAULT_FULLSCREEN_VIEW_MODE).toBe('both');
  });

  it('validates fullscreen view mode strings', () => {
    expect(isFullscreenViewMode('data')).toBe(true);
    expect(isFullscreenViewMode('both')).toBe(true);
    expect(isFullscreenViewMode('chart')).toBe(true);
    expect(isFullscreenViewMode('split')).toBe(false);
    expect(isFullscreenViewMode('')).toBe(false);
    expect(isFullscreenViewMode(null)).toBe(false);
  });

  it('steps forward and backward and clamps at both ends', () => {
    expect(stepFullscreenViewMode('data', 'next')).toBe('both');
    expect(stepFullscreenViewMode('both', 'next')).toBe('chart');
    expect(stepFullscreenViewMode('chart', 'next')).toBe('chart');

    expect(stepFullscreenViewMode('chart', 'prev')).toBe('both');
    expect(stepFullscreenViewMode('both', 'prev')).toBe('data');
    expect(stepFullscreenViewMode('data', 'prev')).toBe('data');
  });
});

describe('fullscreenLayout localStorage persistence', () => {
  it('defaults to both when storage is empty, missing, or invalid', () => {
    expect(loadFullscreenViewMode(null)).toBe('both');
    expect(loadFullscreenViewMode(createMemoryStorage())).toBe('both');
    expect(
      loadFullscreenViewMode(
        createMemoryStorage({ [FULLSCREEN_VIEW_MODE_STORAGE_KEY]: 'invalid' }),
      ),
    ).toBe('both');
  });

  it('persists and reloads valid modes under irt-fullscreen-view-mode', () => {
    const storage = createMemoryStorage();
    saveFullscreenViewMode('chart', storage);
    expect(storage.getItem(FULLSCREEN_VIEW_MODE_STORAGE_KEY)).toBe('chart');
    expect(loadFullscreenViewMode(storage)).toBe('chart');

    saveFullscreenViewMode('data', storage);
    expect(loadFullscreenViewMode(storage)).toBe('data');
  });

  it('gracefully handles throwing storage implementations', () => {
    const throwing: StorageLike = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    expect(loadFullscreenViewMode(throwing)).toBe('both');
    expect(() => saveFullscreenViewMode('chart', throwing)).not.toThrow();
  });
});

describe('detectFullscreenSwipe', () => {
  it('uses 48px threshold and 1.5x horizontal-to-vertical ratio by default', () => {
    expect(FULLSCREEN_SWIPE_MIN_DISTANCE_PX).toBe(48);
    expect(FULLSCREEN_SWIPE_DIRECTION_RATIO).toBe(1.5);
  });

  it('detects swipe left as next and swipe right as prev at >= 48px', () => {
    expect(
      detectFullscreenSwipe({ startX: 200, startY: 100, endX: 152, endY: 100 }),
    ).toBe('next');
    expect(
      detectFullscreenSwipe({ startX: 100, startY: 100, endX: 148, endY: 105 }),
    ).toBe('prev');
  });

  it('ignores short drags below 48px', () => {
    expect(
      detectFullscreenSwipe({ startX: 200, startY: 100, endX: 153, endY: 100 }),
    ).toBeNull();
    expect(
      detectFullscreenSwipe({ startX: 100, startY: 100, endX: 147, endY: 100 }),
    ).toBeNull();
  });

  it('rejects vertical scrolls and shallow diagonals where |dx| <= 1.5 * |dy|', () => {
    // Pure vertical scroll
    expect(
      detectFullscreenSwipe({ startX: 200, startY: 100, endX: 200, endY: 220 }),
    ).toBeNull();
    // Exact boundary: |dx|=60, |dy|=40 => 60 === 1.5 * 40 => rejected
    expect(
      detectFullscreenSwipe({ startX: 200, startY: 100, endX: 140, endY: 140 }),
    ).toBeNull();
    // Just over boundary: |dx|=61, |dy|=40 => accepted
    expect(
      detectFullscreenSwipe({ startX: 200, startY: 100, endX: 139, endY: 140 }),
    ).toBe('next');
  });

  it('ignores non-finite coordinates', () => {
    expect(
      detectFullscreenSwipe({ startX: Number.NaN, startY: 0, endX: 100, endY: 0 }),
    ).toBeNull();
  });
});

describe('shouldIgnoreSwipeTarget', () => {
  it('ignores inputs (including range sliders), textareas, selects, buttons, and [data-no-swipe]', () => {
    const mk = (tagName: string, attrs: string[] = [], parent: SwipeElementLike | null = null): SwipeElementLike => ({
      tagName,
      hasAttribute: (name) => attrs.includes(name),
      parentElement: parent,
    });

    expect(shouldIgnoreSwipeTarget(mk('INPUT'))).toBe(true);
    expect(shouldIgnoreSwipeTarget(mk('TEXTAREA'))).toBe(true);
    expect(shouldIgnoreSwipeTarget(mk('SELECT'))).toBe(true);
    expect(shouldIgnoreSwipeTarget(mk('BUTTON'))).toBe(true);
    expect(shouldIgnoreSwipeTarget(mk('SPAN', [], mk('BUTTON')))).toBe(true);
    expect(shouldIgnoreSwipeTarget(mk('DIV', ['data-no-swipe']))).toBe(true);
    expect(shouldIgnoreSwipeTarget(mk('BUTTON', [], mk('DIV', ['data-no-swipe'])))).toBe(true);
    expect(shouldIgnoreSwipeTarget(mk('SPAN', [], mk('DIV', ['data-no-swipe'])))).toBe(true);
  });

  it('uses Element.closest when available', () => {
    let seenSelector = '';
    const node: SwipeElementLike = {
      closest: (selector) => {
        seenSelector = selector;
        return selector.includes('[data-no-swipe]') ? {} : null;
      },
    };
    expect(shouldIgnoreSwipeTarget(node)).toBe(true);
    expect(seenSelector).toContain('input');
    expect(seenSelector).toContain('textarea');
    expect(seenSelector).toContain('select');
    expect(seenSelector).toContain('button');
    expect(seenSelector).toContain('[data-no-swipe]');
  });

  it('allows swiping on neutral chart and metric surfaces', () => {
    const section: SwipeElementLike = { tagName: 'SECTION', hasAttribute: () => false, parentElement: null };
    const svg: SwipeElementLike = { tagName: 'svg', hasAttribute: () => false, parentElement: section };
    const div: SwipeElementLike = { tagName: 'DIV', hasAttribute: () => false, parentElement: section };

    expect(shouldIgnoreSwipeTarget(null)).toBe(false);
    expect(shouldIgnoreSwipeTarget(section)).toBe(false);
    expect(shouldIgnoreSwipeTarget(svg)).toBe(false);
    expect(shouldIgnoreSwipeTarget(div)).toBe(false);
  });
});
