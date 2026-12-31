import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AUTO_STREAM_ACCEL_POLICY,
  createInitialAutoStreamAccelState,
  evaluateAutoStreamAccelAction,
  recordAutoStreamAccelManualToggle,
  recordAutoStreamAccelPacket,
  recordAutoStreamAccelUnsupported,
} from './rawStreamPolicy';

const BASE_INPUT = {
  isBleConnected: true,
  adminSupported: true,
  deviceKey: 'dev-14927',
  autoStreamAccel: true,
  rawStreamAccelConfig: false,
  speedMps: 0,
  nowMs: 1_000,
};

describe('evaluateAutoStreamAccelAction', () => {
  it('sends initial connect-time start once when connected and autoStreamAccel is ON', () => {
    const s0 = createInitialAutoStreamAccelState();
    const d1 = evaluateAutoStreamAccelAction(s0, BASE_INPUT);
    expect(d1.action).toBe('start_initial');
    expect(d1.nextState.initialAttemptSent).toBe(true);

    // Repeating immediately does not re-send
    const d2 = evaluateAutoStreamAccelAction(d1.nextState, { ...BASE_INPUT, nowMs: 2_000 });
    expect(d2.action).toBe('none');
  });

  it('restarts 0xF9 after silent 120s idle auto-stop once moving, and never while stationary', () => {
    let state = evaluateAutoStreamAccelAction(createInitialAutoStreamAccelState(), BASE_INPUT)
      .nextState;

    // Packets flow while rider prepares
    state = recordAutoStreamAccelPacket(state, 10_000);
    // Firmware silently stops 0xF9 at 120 s (no notification, rawStreamAccelConfig stays true)
    const dStationary = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 2.0, // boundary: must be strictly > 2.0 m/s
      nowMs: 150_000,
    });
    expect(dStationary.action).toBe('none');
    state = dStationary.nextState;

    // Rider begins pedaling -> restarts immediately because silence >> 5 s
    const dMoving = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 5.5,
      nowMs: 151_000,
    });
    expect(dMoving.action).toBe('restart_silent');
    expect(dMoving.nextState.consecutiveRestarts).toBe(1);
  });

  it('waits silenceTimeoutMs after connect/last attempt before declaring silence', () => {
    const state = evaluateAutoStreamAccelAction(createInitialAutoStreamAccelState(), BASE_INPUT)
      .nextState;

    expect(
      evaluateAutoStreamAccelAction(state, {
        ...BASE_INPUT,
        rawStreamAccelConfig: true,
        speedMps: 7.0,
        nowMs: 1_000 + DEFAULT_AUTO_STREAM_ACCEL_POLICY.silenceTimeoutMs - 1,
      }).action,
    ).toBe('none');

    expect(
      evaluateAutoStreamAccelAction(state, {
        ...BASE_INPUT,
        rawStreamAccelConfig: true,
        speedMps: 7.0,
        nowMs: 1_000 + DEFAULT_AUTO_STREAM_ACCEL_POLICY.silenceTimeoutMs,
      }).action,
    ).toBe('restart_silent');
  });

  it('enforces cooldown and maxConsecutiveRestarts cap, resetting cap when fresh packets arrive', () => {
    let state = evaluateAutoStreamAccelAction(createInitialAutoStreamAccelState(), BASE_INPUT)
      .nextState;

    // Restart #1 at t=6_000
    let d = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 6.0,
      nowMs: 6_000,
    });
    expect(d.action).toBe('restart_silent');
    state = d.nextState;

    // Cooldown prevents spam at t=20_000 (< 30 s)
    d = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 6.0,
      nowMs: 20_000,
    });
    expect(d.action).toBe('none');

    // Restart #2 at t=36_000
    d = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 6.0,
      nowMs: 36_000,
    });
    expect(d.action).toBe('restart_silent');
    state = d.nextState;

    // Restart #3 at t=66_000
    d = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 6.0,
      nowMs: 66_000,
    });
    expect(d.action).toBe('restart_silent');
    state = d.nextState;
    expect(state.consecutiveRestarts).toBe(3);

    // Retry #4 blocked even after cooldown
    d = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 6.0,
      nowMs: 200_000,
    });
    expect(d.action).toBe('none');

    // Fresh packet resets retry cap
    state = recordAutoStreamAccelPacket(state, 205_000);
    expect(state.consecutiveRestarts).toBe(0);

    d = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: true,
      speedMps: 6.0,
      nowMs: 210_000,
    });
    expect(d.action).toBe('restart_silent');
    expect(d.nextState.consecutiveRestarts).toBe(1);
  });

  it('never restarts after manual OFF until manually turned back ON or reconnected', () => {
    let state = evaluateAutoStreamAccelAction(createInitialAutoStreamAccelState(), BASE_INPUT)
      .nextState;
    state = recordAutoStreamAccelManualToggle(state, false, 2_000);

    expect(
      evaluateAutoStreamAccelAction(state, {
        ...BASE_INPUT,
        speedMps: 8.0,
        nowMs: 60_000,
      }).action,
    ).toBe('none');

    // Manual toggle back ON clears disabledByUser and allows future silent-stop recovery
    state = recordAutoStreamAccelManualToggle(state, true, 61_000);
    expect(state.disabledByUser).toBe(false);
    expect(
      evaluateAutoStreamAccelAction(state, {
        ...BASE_INPUT,
        speedMps: 8.0,
        nowMs: 66_000,
      }).action,
    ).toBe('restart_silent');

    // Disconnect clears disabledByUser
    state = recordAutoStreamAccelManualToggle(state, false, 67_000);
    state = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      isBleConnected: false,
      nowMs: 68_000,
    }).nextState;
    expect(state.disabledByUser).toBe(false);
    expect(
      evaluateAutoStreamAccelAction(state, { ...BASE_INPUT, nowMs: 70_000 }).action,
    ).toBe('start_initial');
  });

  it('never retries after ERR_UNSUPPORTED until disconnect/reconnect', () => {
    let state = evaluateAutoStreamAccelAction(createInitialAutoStreamAccelState(), BASE_INPUT)
      .nextState;
    state = recordAutoStreamAccelUnsupported(state);

    expect(
      evaluateAutoStreamAccelAction(state, {
        ...BASE_INPUT,
        speedMps: 9.0,
        nowMs: 60_000,
      }).action,
    ).toBe('none');

    // Reconnecting on a different deviceKey or after disconnect clears unsupported
    const disconnected = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      isBleConnected: false,
      nowMs: 61_000,
    }).nextState;
    expect(disconnected.unsupported).toBe(false);

    expect(
      evaluateAutoStreamAccelAction(disconnected, { ...BASE_INPUT, nowMs: 62_000 }).action,
    ).toBe('start_initial');
  });

  it('pauses auto-stream during spin-down calibration without burning retries and resumes afterward', () => {
    let state = evaluateAutoStreamAccelAction(createInitialAutoStreamAccelState(), BASE_INPUT)
      .nextState;
    state = recordAutoStreamAccelPacket(state, 5_000);

    // Calibration starts and stops 0xF9 while wheel spins above 2 m/s
    for (let t = 15_000; t <= 120_000; t += 15_000) {
      const dCal = evaluateAutoStreamAccelAction(state, {
        ...BASE_INPUT,
        rawStreamAccelConfig: false,
        speedMps: 8.0,
        calibrationActive: true,
        nowMs: t,
      });
      expect(dCal.action).toBe('none');
      expect(dCal.nextState.consecutiveRestarts).toBe(0);
      state = dCal.nextState;
    }

    // Immediately after calibration ends (t=120_000), waits silenceTimeoutMs before restarting
    const dJustEnded = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: false,
      speedMps: 8.0,
      calibrationActive: false,
      nowMs: 120_000 + DEFAULT_AUTO_STREAM_ACCEL_POLICY.silenceTimeoutMs - 1,
    });
    expect(dJustEnded.action).toBe('none');
    state = dJustEnded.nextState;

    // Once silenceTimeoutMs elapses after calibration finishes, restarts cleanly at count=1
    const dResume = evaluateAutoStreamAccelAction(state, {
      ...BASE_INPUT,
      rawStreamAccelConfig: false,
      speedMps: 8.0,
      calibrationActive: false,
      nowMs: 120_000 + DEFAULT_AUTO_STREAM_ACCEL_POLICY.silenceTimeoutMs,
    });
    expect(dResume.action).toBe('restart_silent');
    expect(dResume.nextState.consecutiveRestarts).toBe(1);
  });
});
