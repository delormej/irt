/**
 * Pure state machine and persistence helpers for the "Always record rides" auto-record feature.
 *
 * Starts the active ANT/BLE JSONL recorder automatically when a trainer connects or a workout
 * (ERG/SIM) starts, avoids double-starting when already recording, respects manual stops within
 * the same connected session, and stops cleanly when an auto-started session disconnects.
 */

import type { StorageLike } from './rideMetadata';

export const AUTO_RECORD_STORAGE_KEY = 'irt-auto-record-rides';

export interface AutoRecordState {
  enabled: boolean;
  isRecording: boolean;
  startedByAutoRecord: boolean;
  trainerConnected: boolean;
  workoutRunning: boolean;
  userStoppedThisSession: boolean;
}

export type AutoRecordEvent =
  | { type: 'trainer_connected' }
  | { type: 'trainer_disconnected' }
  | { type: 'workout_started' }
  | { type: 'workout_ended' }
  | { type: 'mode_activated'; mode: 'erg' | 'simulation' }
  | { type: 'toggle_changed'; enabled: boolean }
  | { type: 'manual_start' }
  | { type: 'manual_stop' }
  | { type: 'start_cancelled' }
  | { type: 'start_failed' };

export type AutoRecordAction = 'none' | 'start' | 'stop';

export interface AutoRecordDecision {
  action: AutoRecordAction;
  /**
   * Automatic background triggers use memory fallback (`preferStream: false`) so they never
   * interrupt the rider with a blocking OS save-file picker; explicit manual Record buttons
   * continue to use File System Access streaming when supported.
   */
  preferStream: boolean;
  nextState: AutoRecordState;
}

export function createInitialAutoRecordState(enabled = false): AutoRecordState {
  return {
    enabled,
    isRecording: false,
    startedByAutoRecord: false,
    trainerConnected: false,
    workoutRunning: false,
    userStoppedThisSession: false,
  };
}

export function loadAutoRecordEnabled(storage?: StorageLike): boolean {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    if (!store) return false;
    return store.getItem(AUTO_RECORD_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAutoRecordEnabled(enabled: boolean, storage?: StorageLike): void {
  try {
    const store =
      storage ?? (typeof window !== 'undefined' && window.localStorage ? window.localStorage : null);
    if (!store) return;
    store.setItem(AUTO_RECORD_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage errors
  }
}

export function evaluateAutoRecordTransition(
  state: AutoRecordState,
  event: AutoRecordEvent,
): AutoRecordDecision {
  switch (event.type) {
    case 'trainer_connected': {
      const base: AutoRecordState = {
        ...state,
        trainerConnected: true,
        userStoppedThisSession: false,
      };
      if (state.enabled && !state.isRecording) {
        return {
          action: 'start',
          preferStream: false,
          nextState: {
            ...base,
            isRecording: true,
            startedByAutoRecord: true,
          },
        };
      }
      return { action: 'none', preferStream: false, nextState: base };
    }

    case 'trainer_disconnected': {
      const shouldStop = state.isRecording && state.startedByAutoRecord;
      return {
        action: shouldStop ? 'stop' : 'none',
        preferStream: false,
        nextState: {
          ...state,
          trainerConnected: false,
          userStoppedThisSession: false,
          isRecording: shouldStop ? false : state.isRecording,
          startedByAutoRecord: shouldStop ? false : state.startedByAutoRecord,
        },
      };
    }

    case 'workout_started': {
      const base: AutoRecordState = {
        ...state,
        workoutRunning: true,
        userStoppedThisSession: false,
      };
      if (state.enabled && !state.isRecording) {
        return {
          action: 'start',
          preferStream: false,
          nextState: {
            ...base,
            isRecording: true,
            startedByAutoRecord: true,
          },
        };
      }
      return { action: 'none', preferStream: false, nextState: base };
    }

    case 'workout_ended': {
      const base: AutoRecordState = {
        ...state,
        workoutRunning: false,
      };
      const shouldStop = state.isRecording && state.startedByAutoRecord && !state.trainerConnected;
      return {
        action: shouldStop ? 'stop' : 'none',
        preferStream: false,
        nextState: {
          ...base,
          isRecording: shouldStop ? false : state.isRecording,
          startedByAutoRecord: shouldStop ? false : state.startedByAutoRecord,
        },
      };
    }

    case 'mode_activated': {
      if (
        state.enabled &&
        !state.isRecording &&
        !state.userStoppedThisSession &&
        state.trainerConnected
      ) {
        return {
          action: 'start',
          preferStream: false,
          nextState: {
            ...state,
            isRecording: true,
            startedByAutoRecord: true,
          },
        };
      }
      return { action: 'none', preferStream: false, nextState: state };
    }

    case 'toggle_changed': {
      const base: AutoRecordState = {
        ...state,
        enabled: event.enabled,
        userStoppedThisSession: event.enabled ? false : state.userStoppedThisSession,
      };
      if (event.enabled && !state.isRecording && (state.trainerConnected || state.workoutRunning)) {
        return {
          action: 'start',
          preferStream: false,
          nextState: {
            ...base,
            isRecording: true,
            startedByAutoRecord: true,
          },
        };
      }
      return { action: 'none', preferStream: false, nextState: base };
    }

    case 'manual_start':
      return {
        action: 'none',
        preferStream: false,
        nextState: {
          ...state,
          isRecording: true,
          startedByAutoRecord: false,
          userStoppedThisSession: false,
        },
      };

    case 'manual_stop':
      return {
        action: 'none',
        preferStream: false,
        nextState: {
          ...state,
          isRecording: false,
          startedByAutoRecord: false,
          userStoppedThisSession: state.trainerConnected,
        },
      };

    case 'start_cancelled':
      return {
        action: 'none',
        preferStream: false,
        nextState: {
          ...state,
          isRecording: false,
          startedByAutoRecord: false,
          userStoppedThisSession: state.trainerConnected,
        },
      };

    case 'start_failed':
      return {
        action: 'none',
        preferStream: false,
        nextState: {
          ...state,
          isRecording: false,
          startedByAutoRecord: false,
          userStoppedThisSession: state.trainerConnected,
        },
      };
  }
}
