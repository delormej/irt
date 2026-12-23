import { describe, expect, it, vi } from 'vitest';
import {
  FullscreenDocumentLike,
  FullscreenElementLike,
  FullscreenOrientationState,
  ScreenOrientationLike,
  createFullscreenOrientationController,
  detectOrientationLockAvailable,
  getOrientationLockLabel,
  nextOrientationLockMode,
} from './useFullscreenOrientation';

function makeMockElement(overrides?: Partial<FullscreenElementLike>): FullscreenElementLike & Element {
  const el = {
    requestFullscreen: vi.fn(async () => {}),
    ...overrides,
  };
  return el as unknown as FullscreenElementLike & Element;
}

function makeMockDoc(initialFullscreen: Element | null = null): FullscreenDocumentLike & {
  setFullscreenElement(el: Element | null): void;
} {
  let current = initialFullscreen;
  return {
    get fullscreenElement() {
      return current;
    },
    setFullscreenElement(el: Element | null) {
      current = el;
    },
    exitFullscreen: vi.fn(async () => {
      current = null;
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
}

describe('useFullscreenOrientation helpers', () => {
  it('cycles orientation lock mode Unlocked -> Landscape -> Portrait -> Unlocked', () => {
    expect(nextOrientationLockMode('unlocked')).toBe('landscape');
    expect(nextOrientationLockMode('landscape')).toBe('portrait');
    expect(nextOrientationLockMode('portrait')).toBe('unlocked');
    expect(getOrientationLockLabel('unlocked')).toBe('Rotate');
    expect(getOrientationLockLabel('landscape')).toBe('Landscape');
    expect(getOrientationLockLabel('portrait')).toBe('Portrait');
  });

  it('detects orientation lock availability for coarse-pointer mobile and standalone PWA', () => {
    const so: ScreenOrientationLike = { lock: async () => {}, unlock: () => {} };
    expect(
      detectOrientationLockAvailable({
        screenOrientation: so,
        matchMedia: (q) => ({ matches: q === '(pointer: coarse)' }),
      }),
    ).toBe(true);
    expect(
      detectOrientationLockAvailable({
        screenOrientation: so,
        matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }),
      }),
    ).toBe(true);
    expect(
      detectOrientationLockAvailable({
        screenOrientation: so,
        matchMedia: () => ({ matches: false }),
      }),
    ).toBe(false);
    expect(
      detectOrientationLockAvailable({
        screenOrientation: {},
        matchMedia: () => ({ matches: true }),
      }),
    ).toBe(false);
  });
});

describe('createFullscreenOrientationController', () => {
  it('enters and exits native fullscreen and unlocks orientation on exit', async () => {
    const doc = makeMockDoc();
    const el = makeMockElement({
      requestFullscreen: vi.fn(async () => {
        doc.setFullscreenElement(el);
      }),
    });
    const orientation: Required<ScreenOrientationLike> = {
      lock: vi.fn(async () => {}),
      unlock: vi.fn(),
    };
    const states: FullscreenOrientationState[] = [];
    const ctrl = createFullscreenOrientationController({
      getElement: () => el,
      doc,
      screenOrientation: orientation,
      onChange: (s) => states.push(s),
    });

    await ctrl.toggleFullscreen();
    expect(ctrl.getState().isNativeFullscreen).toBe(true);
    expect(ctrl.getState().isFullscreen).toBe(true);

    await ctrl.cycleOrientationLock();
    expect(orientation.lock).toHaveBeenCalledWith('landscape');
    expect(ctrl.getState().orientationLock).toBe('landscape');

    await ctrl.cycleOrientationLock();
    expect(orientation.lock).toHaveBeenCalledWith('portrait');
    expect(ctrl.getState().orientationLock).toBe('portrait');

    await ctrl.toggleFullscreen();
    expect(doc.exitFullscreen).toHaveBeenCalledTimes(1);
    expect(orientation.unlock).toHaveBeenCalledTimes(1);
    expect(ctrl.getState().isFullscreen).toBe(false);
    expect(ctrl.getState().orientationLock).toBe('unlocked');
    expect(states.length).toBeGreaterThanOrEqual(4);
  });

  it('falls back to CSS overlay fullscreen when requestFullscreen rejects and exits on Escape', async () => {
    const doc = makeMockDoc();
    const el = makeMockElement({
      requestFullscreen: vi.fn(async () => {
        throw new Error('Blocked');
      }),
    });
    const ctrl = createFullscreenOrientationController({
      getElement: () => el,
      doc,
      screenOrientation: null,
    });

    await ctrl.toggleFullscreen();
    expect(ctrl.getState().isNativeFullscreen).toBe(false);
    expect(ctrl.getState().isFallbackFullscreen).toBe(true);
    expect(ctrl.getState().isFullscreen).toBe(true);

    ctrl.handleEscapeKey();
    expect(ctrl.getState().isFallbackFullscreen).toBe(false);
    expect(ctrl.getState().isFullscreen).toBe(false);
  });

  it('auto-enters native fullscreen before calling lock() when not standalone', async () => {
    const doc = makeMockDoc();
    const callOrder: string[] = [];
    const el = makeMockElement({
      requestFullscreen: vi.fn(async () => {
        callOrder.push('fullscreen');
        doc.setFullscreenElement(el);
      }),
    });
    const orientation: Required<ScreenOrientationLike> = {
      lock: vi.fn(async () => {
        callOrder.push('lock');
      }),
      unlock: vi.fn(),
    };
    const ctrl = createFullscreenOrientationController({
      getElement: () => el,
      doc,
      screenOrientation: orientation,
      isStandaloneDisplay: () => false,
    });

    await ctrl.setOrientationLock('landscape');
    expect(callOrder).toEqual(['fullscreen', 'lock']);
    expect(ctrl.getState().isNativeFullscreen).toBe(true);
    expect(ctrl.getState().orientationLock).toBe('landscape');
  });

  it('hides lock button and clears notice gracefully on NotSupportedError', async () => {
    const doc = makeMockDoc();
    const el = makeMockElement({
      requestFullscreen: vi.fn(async () => {
        doc.setFullscreenElement(el);
      }),
    });
    const err = new Error('Not supported');
    err.name = 'NotSupportedError';
    const orientation: Required<ScreenOrientationLike> = {
      lock: vi.fn(async () => {
        throw err;
      }),
      unlock: vi.fn(),
    };
    const ctrl = createFullscreenOrientationController({
      getElement: () => el,
      doc,
      screenOrientation: orientation,
      isStandaloneDisplay: () => true,
    });

    await ctrl.cycleOrientationLock();
    expect(ctrl.getState().orientationLock).toBe('unlocked');
    expect(ctrl.getState().orientationLockSupported).toBe(false);
    expect(ctrl.getState().orientationLockAvailable).toBe(false);
  });

  it('unlocks orientation when user exits fullscreen via browser chrome', async () => {
    const doc = makeMockDoc();
    const el = makeMockElement({
      requestFullscreen: vi.fn(async () => {
        doc.setFullscreenElement(el);
      }),
    });
    const orientation: Required<ScreenOrientationLike> = {
      lock: vi.fn(async () => {}),
      unlock: vi.fn(),
    };
    const ctrl = createFullscreenOrientationController({
      getElement: () => el,
      doc,
      screenOrientation: orientation,
    });

    await ctrl.toggleFullscreen();
    await ctrl.setOrientationLock('portrait');
    doc.setFullscreenElement(null);
    ctrl.handleFullscreenChange();

    expect(orientation.unlock).toHaveBeenCalledTimes(1);
    expect(ctrl.getState().isNativeFullscreen).toBe(false);
    expect(ctrl.getState().orientationLock).toBe('unlocked');
  });
});
