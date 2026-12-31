/**
 * Pure lifecycle policy for automatic BLE Admin `0xF9` accelerometer streaming.
 *
 * Firmware silently stops `0xF9` after 120 s of zero speed without emitting a BLE notification,
 * leaving `rawStreamConfig.accel` stale at `true` in the PWA. This state machine:
 *  - Attempts an initial connect-time silent probe once per BLE Admin connection.
 *  - Detects silent `0xF9` stoppage while moving (`speedMps > minSpeedMps`) after `silenceTimeoutMs`
 *    elapsed since the last received packet AND since the last start/restart attempt.
 *  - Enforces a `restartCooldownMs` cooldown and caps consecutive silent restarts at
 *    `maxConsecutiveRestarts` until fresh `0xF9` packets arrive to reset the counter.
 *  - Respects manual user disablement and `ERR_UNSUPPORTED` firmware responses until reconnect
 *    (or manual re-enable for `disabledByUser`).
 */

export interface AutoStreamAccelPolicyConfig {
  /** Minimum wheel speed (m/s) required before attempting silent-stop recovery. */
  minSpeedMps: number;
  /** Minimum silence (ms) after connect/last attempt/last packet before declaring 0xF9 stopped. */
  silenceTimeoutMs: number;
  /** Minimum cooldown (ms) between consecutive silent auto-restart attempts. */
  restartCooldownMs: number;
  /** Maximum consecutive silent auto-restarts without fresh 0xF9 packets arriving. */
  maxConsecutiveRestarts: number;
}

export const DEFAULT_AUTO_STREAM_ACCEL_POLICY: AutoStreamAccelPolicyConfig = {
  minSpeedMps: 2.0,
  silenceTimeoutMs: 5_000,
  restartCooldownMs: 30_000,
  maxConsecutiveRestarts: 3,
};

export interface AutoStreamAccelState {
  connectedKey: string | null;
  initialAttemptSent: boolean;
  disabledByUser: boolean;
  unsupported: boolean;
  lastPacketMs: number | null;
  lastAttemptMs: number | null;
  lastRestartMs: number | null;
  consecutiveRestarts: number;
}

export interface AutoStreamAccelInput {
  isBleConnected: boolean;
  adminSupported: boolean;
  deviceKey: string | null;
  autoStreamAccel: boolean;
  rawStreamAccelConfig: boolean;
  speedMps: number | null;
  nowMs: number;
  /** True while spin-down calibration is active (firmware auto-stops 0xF8/0xF9). */
  calibrationActive?: boolean;
}

export type AutoStreamAccelAction = 'none' | 'start_initial' | 'restart_silent';

export interface AutoStreamAccelDecision {
  action: AutoStreamAccelAction;
  nextState: AutoStreamAccelState;
}

export function createInitialAutoStreamAccelState(): AutoStreamAccelState {
  return {
    connectedKey: null,
    initialAttemptSent: false,
    disabledByUser: false,
    unsupported: false,
    lastPacketMs: null,
    lastAttemptMs: null,
    lastRestartMs: null,
    consecutiveRestarts: 0,
  };
}

export function recordAutoStreamAccelPacket(
  state: AutoStreamAccelState,
  nowMs: number,
): AutoStreamAccelState {
  return {
    ...state,
    lastPacketMs: nowMs,
    consecutiveRestarts: 0,
  };
}

export function recordAutoStreamAccelManualToggle(
  state: AutoStreamAccelState,
  accelEnabled: boolean,
  nowMs: number,
): AutoStreamAccelState {
  if (!accelEnabled) {
    return {
      ...state,
      disabledByUser: true,
    };
  }
  return {
    ...state,
    initialAttemptSent: true,
    disabledByUser: false,
    lastAttemptMs: nowMs,
    consecutiveRestarts: 0,
  };
}

export function recordAutoStreamAccelUnsupported(
  state: AutoStreamAccelState,
): AutoStreamAccelState {
  return {
    ...state,
    unsupported: true,
  };
}

export function evaluateAutoStreamAccelAction(
  prevState: AutoStreamAccelState,
  input: AutoStreamAccelInput,
  config?: Partial<AutoStreamAccelPolicyConfig>,
): AutoStreamAccelDecision {
  if (!input.isBleConnected || !input.adminSupported) {
    return {
      action: 'none',
      nextState: createInitialAutoStreamAccelState(),
    };
  }

  const cfg: AutoStreamAccelPolicyConfig = { ...DEFAULT_AUTO_STREAM_ACCEL_POLICY, ...config };
  const effectiveKey = input.deviceKey ?? 'ble-admin';
  const state =
    prevState.connectedKey === effectiveKey
      ? prevState
      : {
          ...createInitialAutoStreamAccelState(),
          connectedKey: effectiveKey,
        };

  if (!input.autoStreamAccel || state.disabledByUser || state.unsupported) {
    return { action: 'none', nextState: state };
  }

  if (input.calibrationActive) {
    return {
      action: 'none',
      nextState: state.initialAttemptSent
        ? { ...state, lastAttemptMs: input.nowMs }
        : state,
    };
  }

  if (!state.initialAttemptSent) {
    return {
      action: input.rawStreamAccelConfig ? 'none' : 'start_initial',
      nextState: {
        ...state,
        initialAttemptSent: true,
        lastAttemptMs: input.nowMs,
      },
    };
  }

  const moving =
    input.speedMps !== null && Number.isFinite(input.speedMps) && input.speedMps > cfg.minSpeedMps;
  if (!moving) {
    return { action: 'none', nextState: state };
  }

  const lastActivityMs = Math.max(
    state.lastPacketMs ?? Number.NEGATIVE_INFINITY,
    state.lastAttemptMs ?? Number.NEGATIVE_INFINITY,
  );
  const silentForMs = Number.isFinite(lastActivityMs)
    ? input.nowMs - lastActivityMs
    : Number.POSITIVE_INFINITY;
  if (silentForMs < cfg.silenceTimeoutMs) {
    return { action: 'none', nextState: state };
  }

  if (state.consecutiveRestarts >= cfg.maxConsecutiveRestarts) {
    return { action: 'none', nextState: state };
  }

  if (state.lastRestartMs !== null && input.nowMs - state.lastRestartMs < cfg.restartCooldownMs) {
    return { action: 'none', nextState: state };
  }

  return {
    action: 'restart_silent',
    nextState: {
      ...state,
      lastAttemptMs: input.nowMs,
      lastRestartMs: input.nowMs,
      consecutiveRestarts: state.consecutiveRestarts + 1,
    },
  };
}
