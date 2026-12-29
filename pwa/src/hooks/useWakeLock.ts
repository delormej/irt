import { useEffect, useState } from 'react';
import { SpinDownUiStage } from '../ant/irtProtocol';

export function shouldHoldWakeLock(params: {
  activeTab: string;
  dfuFlashing: boolean;
  spinDownStage: SpinDownUiStage;
  calibrationRunning?: boolean;
}): boolean {
  if (params.activeTab === 'ride' || params.activeTab === 'calibration') {
    return true;
  }
  if (params.dfuFlashing || params.calibrationRunning) {
    return true;
  }
  return (
    params.spinDownStage === 'starting' ||
    params.spinDownStage === 'warmup' ||
    params.spinDownStage === 'accel' ||
    params.spinDownStage === 'coast'
  );
}

export interface WakeLockSentinelLike {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
  removeEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface VisibilityDocumentLike {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockState {
  supported: boolean;
  active: boolean;
  error: string | null;
}

export interface WakeLockController {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createWakeLockController(options: {
  wakeLock?: WakeLockLike | null;
  doc?: VisibilityDocumentLike | null;
  onChange?: (state: WakeLockState) => void;
}): WakeLockController {
  const wakeLock = options.wakeLock ?? null;
  const doc = options.doc ?? null;
  const supported = Boolean(wakeLock && typeof wakeLock.request === 'function');

  let desired = false;
  let sentinel: WakeLockSentinelLike | null = null;
  let requesting = false;
  let state: WakeLockState = { supported, active: false, error: null };

  const emit = (patch: Partial<WakeLockState>) => {
    state = { ...state, ...patch };
    options.onChange?.(state);
  };

  const handleSentinelRelease = () => {
    sentinel = null;
    emit({ active: false });
  };

  const attachSentinel = (next: WakeLockSentinelLike) => {
    sentinel = next;
    next.addEventListener('release', handleSentinelRelease);
    emit({ active: !next.released, error: null });
  };

  const releaseSentinel = async () => {
    const current = sentinel;
    sentinel = null;
    if (!current) {
      if (state.active) emit({ active: false });
      return;
    }
    current.removeEventListener('release', handleSentinelRelease);
    try {
      if (!current.released) {
        await current.release();
      }
    } catch {
      // Ignore release errors when the browser has already invalidated the sentinel.
    }
    emit({ active: false });
  };

  const requestLock = async () => {
    if (!supported || !wakeLock || !desired || requesting) return;
    if (sentinel && !sentinel.released) return;
    if (doc && doc.visibilityState !== 'visible') return;

    requesting = true;
    try {
      const acquired = await wakeLock.request('screen');
      requesting = false;
      if (!desired) {
        try {
          if (!acquired.released) await acquired.release();
        } catch {
          // Ignore release errors during cancellation.
        }
        return;
      }
      attachSentinel(acquired);
    } catch (err) {
      requesting = false;
      const message = err instanceof Error ? err.message : String(err);
      emit({ active: false, error: message });
    }
  };

  const handleVisibilityChange = () => {
    if (desired && doc?.visibilityState === 'visible') {
      void requestLock();
    }
  };

  return {
    async start() {
      if (!supported) {
        emit({ active: false, error: null });
        return;
      }
      if (!desired) {
        desired = true;
        doc?.addEventListener('visibilitychange', handleVisibilityChange);
      }
      await requestLock();
    },

    async stop() {
      if (desired) {
        desired = false;
        doc?.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      await releaseSentinel();
    },
  };
}

export function useWakeLock(enabled: boolean): WakeLockState {
  const supported =
    typeof navigator !== 'undefined' &&
    'wakeLock' in navigator &&
    typeof navigator.wakeLock?.request === 'function';

  const [state, setState] = useState<WakeLockState>({
    supported,
    active: false,
    error: null,
  });

  useEffect(() => {
    if (!enabled || !supported) {
      setState({ supported, active: false, error: null });
      return;
    }

    const controller = createWakeLockController({
      wakeLock: navigator.wakeLock,
      doc: typeof document !== 'undefined' ? document : null,
      onChange: setState,
    });

    void controller.start();

    return () => {
      void controller.stop();
    };
  }, [enabled, supported]);

  return state;
}
