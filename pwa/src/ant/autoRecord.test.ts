import { describe, expect, it, vi } from 'vitest';
import {
  AUTO_RECORD_STORAGE_KEY,
  createInitialAutoRecordState,
  evaluateAutoRecordTransition,
  loadAutoRecordEnabled,
  saveAutoRecordEnabled,
} from './autoRecord';
import { AntSessionRecorder, SessionMetadata } from './antRecorder';
import { DeviceType } from './irtProtocol';
import type { StorageLike } from './rideMetadata';

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('Auto-record ("Always record rides") persistence & state machine', () => {
  it('persists toggle state in localStorage', () => {
    const store = createMemoryStorage();
    expect(loadAutoRecordEnabled(store)).toBe(false);

    saveAutoRecordEnabled(true, store);
    expect(store.map.get(AUTO_RECORD_STORAGE_KEY)).toBe('true');
    expect(loadAutoRecordEnabled(store)).toBe(true);

    saveAutoRecordEnabled(false, store);
    expect(loadAutoRecordEnabled(store)).toBe(false);
  });

  it('auto-starts on trainer connect when enabled, avoids double-start, and auto-stops on disconnect', () => {
    let state = createInitialAutoRecordState(true);

    // Connect triggers start in memory mode (preferStream: false so no OS picker interrupts)
    let dec = evaluateAutoRecordTransition(state, { type: 'trainer_connected' });
    expect(dec.action).toBe('start');
    expect(dec.preferStream).toBe(false);
    state = dec.nextState;
    expect(state.isRecording).toBe(true);
    expect(state.startedByAutoRecord).toBe(true);

    // Workout start while already recording does NOT double-start
    dec = evaluateAutoRecordTransition(state, { type: 'workout_started' });
    expect(dec.action).toBe('none');
    state = dec.nextState;

    // ERG/SIM mode activation while already recording does NOT double-start
    dec = evaluateAutoRecordTransition(state, { type: 'mode_activated', mode: 'erg' });
    expect(dec.action).toBe('none');
    state = dec.nextState;

    // Workout end while still connected keeps recording
    dec = evaluateAutoRecordTransition(state, { type: 'workout_ended' });
    expect(dec.action).toBe('none');
    state = dec.nextState;

    // Disconnect cleanly stops auto-started recording
    dec = evaluateAutoRecordTransition(state, { type: 'trainer_disconnected' });
    expect(dec.action).toBe('stop');
    state = dec.nextState;
    expect(state.isRecording).toBe(false);
    expect(state.startedByAutoRecord).toBe(false);
  });

  it('does not auto-start when disabled, and starts immediately when toggled ON while connected', () => {
    let state = createInitialAutoRecordState(false);

    let dec = evaluateAutoRecordTransition(state, { type: 'trainer_connected' });
    expect(dec.action).toBe('none');
    state = dec.nextState;
    expect(state.trainerConnected).toBe(true);
    expect(state.isRecording).toBe(false);

    dec = evaluateAutoRecordTransition(state, { type: 'toggle_changed', enabled: true });
    expect(dec.action).toBe('start');
    state = dec.nextState;
    expect(state.enabled).toBe(true);
    expect(state.isRecording).toBe(true);
    expect(state.startedByAutoRecord).toBe(true);

    // Turning toggle OFF leaves an active recording intact for the user to stop
    dec = evaluateAutoRecordTransition(state, { type: 'toggle_changed', enabled: false });
    expect(dec.action).toBe('none');
    expect(dec.nextState.isRecording).toBe(true);
  });

  it('respects manual stop during the same session, and never auto-stops a manually started recording', () => {
    let state = createInitialAutoRecordState(true);

    // Auto-start on connect
    state = evaluateAutoRecordTransition(state, { type: 'trainer_connected' }).nextState;
    expect(state.isRecording).toBe(true);

    // User manually stops recording
    state = evaluateAutoRecordTransition(state, { type: 'manual_stop' }).nextState;
    expect(state.isRecording).toBe(false);
    expect(state.userStoppedThisSession).toBe(true);

    // Mode switch to ERG/SIM does not fight the user's manual stop
    let dec = evaluateAutoRecordTransition(state, { type: 'mode_activated', mode: 'simulation' });
    expect(dec.action).toBe('none');

    // Explicit workout start starts a fresh recording
    dec = evaluateAutoRecordTransition(state, { type: 'workout_started' });
    expect(dec.action).toBe('start');
    state = dec.nextState;

    // User manually stops and then manually starts
    state = evaluateAutoRecordTransition(state, { type: 'manual_stop' }).nextState;
    state = evaluateAutoRecordTransition(state, { type: 'manual_start' }).nextState;
    expect(state.startedByAutoRecord).toBe(false);

    // Disconnect does NOT auto-stop a manually started recording
    dec = evaluateAutoRecordTransition(state, { type: 'trainer_disconnected' });
    expect(dec.action).toBe('none');
    expect(dec.nextState.isRecording).toBe(true);
  });

  it('uses preferStream: false for all automatic triggers and suppresses re-prompting after start_cancelled', () => {
    // trainer_connected -> preferStream: false
    let state = createInitialAutoRecordState(true);
    let dec = evaluateAutoRecordTransition(state, { type: 'trainer_connected' });
    expect(dec.action).toBe('start');
    expect(dec.preferStream).toBe(false);
    state = dec.nextState;

    // If start is cancelled by user, mark userStoppedThisSession so mode switches do not re-prompt
    dec = evaluateAutoRecordTransition(state, { type: 'start_cancelled' });
    expect(dec.action).toBe('none');
    state = dec.nextState;
    expect(state.isRecording).toBe(false);
    expect(state.userStoppedThisSession).toBe(true);

    // Subsequent ERG / SIM mode activations must NOT re-trigger start
    expect(
      evaluateAutoRecordTransition(state, { type: 'mode_activated', mode: 'erg' }).action,
    ).toBe('none');
    expect(
      evaluateAutoRecordTransition(state, { type: 'mode_activated', mode: 'simulation' }).action,
    ).toBe('none');

    // Explicit workout_started / toggle_changed also use preferStream: false
    const workoutDec = evaluateAutoRecordTransition(state, { type: 'workout_started' });
    expect(workoutDec.action).toBe('start');
    expect(workoutDec.preferStream).toBe(false);

    const toggleState = evaluateAutoRecordTransition(createInitialAutoRecordState(false), {
      type: 'trainer_connected',
    }).nextState;
    const toggleDec = evaluateAutoRecordTransition(toggleState, {
      type: 'toggle_changed',
      enabled: true,
    });
    expect(toggleDec.action).toBe('start');
    expect(toggleDec.preferStream).toBe(false);
  });

  it('falls back cleanly to memory mode when showSaveFilePicker throws SecurityError without user gesture', async () => {
    const mockWindow = {
      showSaveFilePicker: vi.fn(async () => {
        throw new DOMException('Must be handling a user gesture', 'SecurityError');
      }),
    };
    vi.stubGlobal('window', mockWindow);

    try {
      const recorder = new AntSessionRecorder();
      const meta: SessionMetadata = {
        transport: 'ble',
        trainer: { deviceId: 100, deviceType: DeviceType.FEC },
        powerMeter: null,
        productInfo: null,
        manufacturerInfo: null,
        batteryStatus: null,
        fecSettings: null,
        fecUserConfig: null,
        fecPowerAdjust: null,
      };
      const started = await recorder.start(meta, {
        preferStream: true,
        fallbackToMemoryOnNoGesture: true,
        nowMs: 5000,
      });
      expect(started).toBe(true);
      expect(recorder.currentMode).toBe('memory');
      const res = await recorder.stop(6000);
      expect(res.mode).toBe('memory');
      expect(res.jsonlContent).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
