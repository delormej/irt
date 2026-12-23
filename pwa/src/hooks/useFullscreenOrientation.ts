import { RefObject, useCallback, useEffect, useState } from 'react';

export type OrientationLockMode = 'unlocked' | 'landscape' | 'portrait';

export function nextOrientationLockMode(current: OrientationLockMode): OrientationLockMode {
  if (current === 'unlocked') return 'landscape';
  if (current === 'landscape') return 'portrait';
  return 'unlocked';
}

export function getOrientationLockLabel(mode: OrientationLockMode): string {
  if (mode === 'landscape') return 'Landscape';
  if (mode === 'portrait') return 'Portrait';
  return 'Rotate';
}

export interface ScreenOrientationLike {
  lock?(orientation: 'landscape' | 'portrait'): Promise<void>;
  unlock?(): void;
}

export interface FullscreenElementLike {
  requestFullscreen?(): Promise<void>;
}

export interface FullscreenDocumentLike {
  fullscreenElement: Element | null;
  exitFullscreen?(): Promise<void>;
  addEventListener(type: 'fullscreenchange', listener: () => void): void;
  removeEventListener(type: 'fullscreenchange', listener: () => void): void;
}

export interface FullscreenOrientationState {
  isNativeFullscreen: boolean;
  isFallbackFullscreen: boolean;
  isFullscreen: boolean;
  orientationLock: OrientationLockMode;
  orientationLockSupported: boolean;
  orientationLockAvailable: boolean;
  orientationNotice: string | null;
}

export interface FullscreenOrientationController {
  getState(): FullscreenOrientationState;
  toggleFullscreen(): Promise<void>;
  setOrientationLock(mode: OrientationLockMode): Promise<void>;
  cycleOrientationLock(): Promise<void>;
  handleFullscreenChange(): void;
  handleEscapeKey(): void;
  dispose(): void;
}

export function detectOrientationLockAvailable(params?: {
  screenOrientation?: ScreenOrientationLike | null;
  matchMedia?: ((query: string) => { matches: boolean }) | null;
}): boolean {
  const so =
    params?.screenOrientation ??
    (typeof screen !== 'undefined' ? (screen.orientation as ScreenOrientationLike | undefined) : null);
  if (!so || typeof so.lock !== 'function') return false;

  const mm =
    params?.matchMedia ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? (q: string) => window.matchMedia(q)
      : null);
  if (!mm) return true;
  return mm('(pointer: coarse)').matches || mm('(display-mode: standalone)').matches;
}

export function createFullscreenOrientationController(options: {
  getElement: () => (FullscreenElementLike & Element) | null;
  doc?: FullscreenDocumentLike | null;
  screenOrientation?: ScreenOrientationLike | null;
  isStandaloneDisplay?: () => boolean;
  orientationLockAvailable?: boolean;
  onChange?: (state: FullscreenOrientationState) => void;
}): FullscreenOrientationController {
  const doc = options.doc ?? null;
  const screenOrientation = options.screenOrientation ?? null;
  const hasLockApi = Boolean(screenOrientation && typeof screenOrientation.lock === 'function');
  const isStandalone = options.isStandaloneDisplay ?? (() => false);

  let state: FullscreenOrientationState = {
    isNativeFullscreen: false,
    isFallbackFullscreen: false,
    isFullscreen: false,
    orientationLock: 'unlocked',
    orientationLockSupported: hasLockApi,
    orientationLockAvailable:
      hasLockApi && (options.orientationLockAvailable ?? true),
    orientationNotice: null,
  };

  const emit = (patch: Partial<FullscreenOrientationState>) => {
    const nextNative = patch.isNativeFullscreen ?? state.isNativeFullscreen;
    const nextFallback = patch.isFallbackFullscreen ?? state.isFallbackFullscreen;
    state = {
      ...state,
      ...patch,
      isNativeFullscreen: nextNative,
      isFallbackFullscreen: nextFallback,
      isFullscreen: nextNative || nextFallback,
    };
    options.onChange?.(state);
  };

  const safeUnlock = () => {
    if (screenOrientation && typeof screenOrientation.unlock === 'function') {
      try {
        screenOrientation.unlock();
      } catch {
        // Ignore unlock errors when browser does not hold an active lock.
      }
    }
  };

  const enterNativeFullscreen = async (el: FullscreenElementLike & Element): Promise<boolean> => {
    if (doc?.fullscreenElement === el) return true;
    if (typeof el.requestFullscreen !== 'function') return false;
    try {
      await el.requestFullscreen();
      return doc ? doc.fullscreenElement === el : true;
    } catch {
      return false;
    }
  };

  const applyLock = async (mode: OrientationLockMode): Promise<void> => {
    if (mode === 'unlocked') {
      safeUnlock();
      emit({ orientationLock: 'unlocked', orientationNotice: null });
      return;
    }

    if (!state.orientationLockSupported || !screenOrientation || typeof screenOrientation.lock !== 'function') {
      emit({
        orientationLock: 'unlocked',
        orientationNotice: 'Orientation lock is not supported on this device.',
      });
      return;
    }

    const el = options.getElement();
    if (el && doc?.fullscreenElement !== el && !isStandalone()) {
      const entered = await enterNativeFullscreen(el);
      if (entered) {
        emit({ isNativeFullscreen: true, isFallbackFullscreen: false, orientationNotice: null });
      }
    }

    try {
      await screenOrientation.lock(mode);
      emit({ orientationLock: mode, orientationNotice: null });
    } catch (err) {
      const errName = err instanceof Error ? err.name : '';
      if (errName === 'NotSupportedError') {
        emit({
          orientationLock: 'unlocked',
          orientationLockSupported: false,
          orientationLockAvailable: false,
          orientationNotice: 'Orientation lock is not supported on this device.',
        });
      } else {
        emit({
          orientationLock: 'unlocked',
          orientationNotice: 'Enter fullscreen or install the app to lock orientation.',
        });
      }
    }
  };

  return {
    getState() {
      return state;
    },

    async toggleFullscreen() {
      const el = options.getElement();
      if (!el || !doc) return;

      if (doc.fullscreenElement === el) {
        if (state.orientationLock !== 'unlocked') {
          safeUnlock();
        }
        try {
          if (typeof doc.exitFullscreen === 'function') {
            await doc.exitFullscreen();
          }
        } catch {
          // Best-effort exit.
        }
        emit({
          isNativeFullscreen: false,
          isFallbackFullscreen: false,
          orientationLock: 'unlocked',
          orientationNotice: null,
        });
        return;
      }

      if (state.isFallbackFullscreen) {
        if (state.orientationLock !== 'unlocked') {
          safeUnlock();
        }
        emit({
          isFallbackFullscreen: false,
          orientationLock: 'unlocked',
          orientationNotice: null,
        });
        return;
      }

      if (typeof el.requestFullscreen === 'function') {
        try {
          await el.requestFullscreen();
          emit({ isNativeFullscreen: true, isFallbackFullscreen: false, orientationNotice: null });
          return;
        } catch {
          // Fall through to CSS overlay fullscreen when browser rejects native fullscreen.
        }
      }
      emit({ isFallbackFullscreen: true, orientationNotice: null });
    },

    async setOrientationLock(mode: OrientationLockMode) {
      await applyLock(mode);
    },

    async cycleOrientationLock() {
      await applyLock(nextOrientationLockMode(state.orientationLock));
    },

    handleFullscreenChange() {
      const el = options.getElement();
      const active = Boolean(el && doc?.fullscreenElement === el);
      if (active) {
        emit({ isNativeFullscreen: true, isFallbackFullscreen: false });
      } else {
        const shouldUnlock = state.isNativeFullscreen && state.orientationLock !== 'unlocked';
        if (shouldUnlock) {
          safeUnlock();
        }
        emit({
          isNativeFullscreen: false,
          ...(shouldUnlock ? { orientationLock: 'unlocked' } : {}),
        });
      }
    },

    handleEscapeKey() {
      if (!state.isFallbackFullscreen) return;
      if (state.orientationLock !== 'unlocked') {
        safeUnlock();
      }
      emit({
        isFallbackFullscreen: false,
        orientationLock: 'unlocked',
        orientationNotice: null,
      });
    },

    dispose() {
      if (state.orientationLock !== 'unlocked') {
        safeUnlock();
      }
      const el = options.getElement();
      if (el && doc?.fullscreenElement === el && typeof doc.exitFullscreen === 'function') {
        void doc.exitFullscreen().catch(() => {});
      }
    },
  };
}

export interface UseFullscreenOrientationResult extends FullscreenOrientationState {
  toggleFullscreen: () => Promise<void>;
  setOrientationLock: (mode: OrientationLockMode) => Promise<void>;
  cycleOrientationLock: () => Promise<void>;
}

export function useFullscreenOrientation(
  elementRef: RefObject<HTMLElement | null>,
): UseFullscreenOrientationResult {
  const [state, setState] = useState<FullscreenOrientationState>(() => {
    const supported =
      typeof screen !== 'undefined' && typeof (screen.orientation as ScreenOrientationLike | undefined)?.lock === 'function';
    const available = supported && detectOrientationLockAvailable();
    return {
      isNativeFullscreen: false,
      isFallbackFullscreen: false,
      isFullscreen: false,
      orientationLock: 'unlocked',
      orientationLockSupported: supported,
      orientationLockAvailable: available,
      orientationNotice: null,
    };
  });

  const [controller] = useState<FullscreenOrientationController>(() =>
    createFullscreenOrientationController({
      getElement: () => elementRef.current,
      doc: typeof document !== 'undefined' ? document : null,
      screenOrientation:
        typeof screen !== 'undefined'
          ? (screen.orientation as ScreenOrientationLike | undefined) ?? null
          : null,
      isStandaloneDisplay: () =>
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(display-mode: standalone)').matches,
      orientationLockAvailable: detectOrientationLockAvailable(),
      onChange: (next) => setState(next),
    }),
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFullscreenChange = () => controller.handleFullscreenChange();
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      controller.dispose();
    };
  }, [controller]);

  useEffect(() => {
    if (!state.isFallbackFullscreen || typeof window === 'undefined') return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        controller.handleEscapeKey();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [controller, state.isFallbackFullscreen]);

  const toggleFullscreen = useCallback(() => controller.toggleFullscreen(), [controller]);
  const setOrientationLock = useCallback(
    (mode: OrientationLockMode) => controller.setOrientationLock(mode),
    [controller],
  );
  const cycleOrientationLock = useCallback(() => controller.cycleOrientationLock(), [controller]);

  return {
    ...state,
    toggleFullscreen,
    setOrientationLock,
    cycleOrientationLock,
  };
}
