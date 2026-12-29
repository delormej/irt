import { describe, expect, it, vi } from 'vitest';
import {
  createWakeLockController,
  shouldHoldWakeLock,
  VisibilityDocumentLike,
  WakeLockLike,
  WakeLockSentinelLike,
  WakeLockState,
} from './useWakeLock';

function createMockSentinel() {
  const listeners = new Set<() => void>();
  let released = false;

  const sentinel: WakeLockSentinelLike & { triggerBrowserRelease: () => void } = {
    get released() {
      return released;
    },
    release: vi.fn(async () => {
      if (released) return;
      released = true;
      for (const listener of [...listeners]) {
        listener();
      }
    }),
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    triggerBrowserRelease() {
      released = true;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };

  return sentinel;
}

function createMockDocument(initial: DocumentVisibilityState = 'visible') {
  let visibilityState: DocumentVisibilityState = initial;
  const listeners = new Set<() => void>();

  const doc: VisibilityDocumentLike & {
    setVisibility: (next: DocumentVisibilityState) => void;
    listenerCount: () => number;
  } = {
    get visibilityState() {
      return visibilityState;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    setVisibility(next) {
      visibilityState = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };

  return doc;
}

describe('createWakeLockController', () => {
  it('acquires a screen wake lock on start and releases it on stop', async () => {
    const sentinel = createMockSentinel();
    const wakeLock: WakeLockLike = {
      request: vi.fn(async () => sentinel),
    };
    const doc = createMockDocument('visible');
    const states: WakeLockState[] = [];

    const controller = createWakeLockController({
      wakeLock,
      doc,
      onChange: (s) => states.push(s),
    });

    await controller.start();
    expect(wakeLock.request).toHaveBeenCalledWith('screen');
    expect(states.at(-1)).toEqual({ supported: true, active: true, error: null });
    expect(doc.listenerCount()).toBe(1);

    await controller.stop();
    expect(sentinel.release).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({ supported: true, active: false, error: null });
    expect(doc.listenerCount()).toBe(0);
  });

  it('re-acquires the wake lock when the document becomes visible again', async () => {
    const first = createMockSentinel();
    const second = createMockSentinel();
    const request = vi
      .fn<WakeLockLike['request']>()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const doc = createMockDocument('visible');
    const states: WakeLockState[] = [];

    const controller = createWakeLockController({
      wakeLock: { request },
      doc,
      onChange: (s) => states.push(s),
    });

    await controller.start();
    expect(states.at(-1)?.active).toBe(true);

    // Browser hides tab and releases sentinel
    doc.setVisibility('hidden');
    first.triggerBrowserRelease();
    expect(states.at(-1)?.active).toBe(false);

    // User returns to the Live Ride tab
    doc.setVisibility('visible');
    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledTimes(2);
    });
    expect(states.at(-1)?.active).toBe(true);

    await controller.stop();
    expect(second.release).toHaveBeenCalledTimes(1);
  });

  it('releases the sentinel immediately if stop is called while request is pending', async () => {
    const sentinel = createMockSentinel();
    let resolveRequest!: (s: WakeLockSentinelLike) => void;
    const wakeLock: WakeLockLike = {
      request: vi.fn(
        () =>
          new Promise<WakeLockSentinelLike>((resolve) => {
            resolveRequest = resolve;
          }),
      ),
    };
    const doc = createMockDocument('visible');

    const controller = createWakeLockController({ wakeLock, doc });

    const startPromise = controller.start();
    await controller.stop();
    resolveRequest(sentinel);
    await startPromise;

    expect(sentinel.release).toHaveBeenCalledTimes(1);
  });

  it('handles unsupported browsers gracefully', async () => {
    const states: WakeLockState[] = [];
    const controller = createWakeLockController({
      wakeLock: null,
      doc: createMockDocument('visible'),
      onChange: (s) => states.push(s),
    });

    await controller.start();
    expect(states.at(-1)).toEqual({ supported: false, active: false, error: null });
    await controller.stop();
  });

  it('captures errors if the browser denies the wake lock request', async () => {
    const wakeLock: WakeLockLike = {
      request: vi.fn(async () => {
        throw new Error('Battery saver enabled');
      }),
    };
    const states: WakeLockState[] = [];

    const controller = createWakeLockController({
      wakeLock,
      doc: createMockDocument('visible'),
      onChange: (s) => states.push(s),
    });

    await controller.start();
    expect(states.at(-1)).toEqual({
      supported: true,
      active: false,
      error: 'Battery saver enabled',
    });
  });
});

describe('shouldHoldWakeLock', () => {
  it('holds wake lock on ride and calibration tabs', () => {
    expect(
      shouldHoldWakeLock({ activeTab: 'ride', dfuFlashing: false, spinDownStage: 'idle' }),
    ).toBe(true);
    expect(
      shouldHoldWakeLock({ activeTab: 'calibration', dfuFlashing: false, spinDownStage: 'idle' }),
    ).toBe(true);
    expect(
      shouldHoldWakeLock({ activeTab: 'bench', dfuFlashing: false, spinDownStage: 'idle' }),
    ).toBe(false);
    expect(
      shouldHoldWakeLock({ activeTab: 'explorer', dfuFlashing: false, spinDownStage: 'idle' }),
    ).toBe(false);
  });

  it('holds wake lock while BLE DFU flashing is active on any tab', () => {
    expect(
      shouldHoldWakeLock({ activeTab: 'bench', dfuFlashing: true, spinDownStage: 'idle' }),
    ).toBe(true);
    expect(
      shouldHoldWakeLock({ activeTab: 'explorer', dfuFlashing: true, spinDownStage: 'idle' }),
    ).toBe(true);
  });

  it('holds wake lock while a calibration workout is running off the calibration tab', () => {
    expect(
      shouldHoldWakeLock({
        activeTab: 'bench',
        dfuFlashing: false,
        spinDownStage: 'idle',
        calibrationRunning: true,
      }),
    ).toBe(true);
    expect(
      shouldHoldWakeLock({
        activeTab: 'bench',
        dfuFlashing: false,
        spinDownStage: 'idle',
        calibrationRunning: false,
      }),
    ).toBe(false);
  });

  it('holds wake lock during active spin-down calibration stages even off the calibration tab', () => {
    for (const stage of ['starting', 'warmup', 'accel', 'coast'] as const) {
      expect(
        shouldHoldWakeLock({ activeTab: 'bench', dfuFlashing: false, spinDownStage: stage }),
      ).toBe(true);
    }
    for (const stage of ['idle', 'passed', 'failed'] as const) {
      expect(
        shouldHoldWakeLock({ activeTab: 'bench', dfuFlashing: false, spinDownStage: stage }),
      ).toBe(false);
    }
  });
});
