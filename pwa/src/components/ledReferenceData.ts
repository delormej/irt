/**
 * Firmware-accurate LED status definitions and 150 ms tick sampler.
 *
 * Mirrors `firmware/emotion/libraries/irt_led.c` (BLINK_TIME_MS = 150, 8-bit MSB-first
 * patterns repeating every 1.2 s) and `firmware/bootloader/irt_bootloader_status.c`.
 *
 * Physical orientation (confirmed on hardware):
 * - FRONT LED (pins 12/13): furthest from the flywheel/servo drum (toward front wheel).
 * - BACK LED  (pins 18/19): closest to the flywheel/servo drum (toward rear wheel).
 */

export const BLINK_TICK_MS = 150;
export const PATTERN_BITS = 8;
export const CYCLE_DURATION_MS = BLINK_TICK_MS * PATTERN_BITS; // 1200 ms

export type BlinkPatternKey =
  | 'OFF'
  | 'SOLID'
  | 'SLOW_BLINK'
  | 'FAST_BLINK'
  | 'FAST_BLINK_2'
  | 'FAST_BLINK_3';

/** 8-bit MSB-first pattern masks from `irt_led.c`. Bit 7 plays at tick 0, bit 0 at tick 7. */
export const BLINK_PATTERNS: Record<BlinkPatternKey, number> = {
  OFF: 0b00000000,
  SOLID: 0b11111111,
  SLOW_BLINK: 0b11110000,
  FAST_BLINK: 0b10000000,
  FAST_BLINK_2: 0b10100000,
  FAST_BLINK_3: 0b10101000,
};

export const PATTERN_LABELS: Record<BlinkPatternKey, string> = {
  OFF: 'Off',
  SOLID: 'Solid',
  SLOW_BLINK: 'Slow blink (0.6 s on / 0.6 s off)',
  FAST_BLINK: '1 short blink / 1.2 s',
  FAST_BLINK_2: '2 fast blinks / 1.2 s',
  FAST_BLINK_3: '3 fast blinks / 1.2 s',
};

export type LedColor = 'green' | 'red' | 'off';

export type LedChannelState =
  | {
      kind: 'unchanged';
    }
  | {
      kind: 'active';
      color: Exclude<LedColor, 'off'>;
      pattern: BlinkPatternKey;
      /** Optional color/pattern shown during the resting cycle after a one-shot finishes. */
      revertTo?: {
        color: LedColor;
        pattern: BlinkPatternKey;
      };
    }
  | {
      kind: 'off';
    };

export type LedCategory = 'power' | 'ble_pm' | 'actions' | 'system';

export interface LedReferenceEntry {
  id: string;
  name: string;
  firmwareSymbol: string;
  category: LedCategory;
  front: LedChannelState;
  back: LedChannelState;
  oneShot: boolean;
  summary: string;
  description: string;
}

export const CATEGORY_LABELS: Record<LedCategory, string> = {
  power: 'Power & Battery',
  ble_pm: 'BLE & PM',
  actions: 'Buttons & Modes',
  system: 'System & DFU',
};

/**
 * Combined real-world startup state used as the default Hero Orientation preview
 * so users immediately match the two LEDs to the roller hardware:
 *   - Front LED (furthest from servo): solid green (`LED_POWER_ON`)
 *   - Back LED (closest to servo): slow-blink green (`LED_BLE_ADVERTISTING`)
 */
export const STARTUP_PREVIEW_ENTRY: LedReferenceEntry = {
  id: 'startup_combo',
  name: 'Startup (Power On + BLE Advertising)',
  firmwareSymbol: 'LED_POWER_ON + LED_BLE_ADVERTISTING',
  category: 'ble_pm',
  front: { kind: 'active', color: 'green', pattern: 'SOLID' },
  back: { kind: 'active', color: 'green', pattern: 'SLOW_BLINK' },
  oneShot: false,
  summary: 'Solid green (front) + slow-blink green (back)',
  description:
    'Normal state right after powering on: the solid green Front LED (furthest from the servo/flywheel) shows power is on, and the slow-blinking green Back LED (closest to the servo) shows Bluetooth is advertising.',
};

export const LED_REFERENCE: LedReferenceEntry[] = [
  // Power & Battery
  {
    id: 'power_on',
    name: 'Power On / Not Charging',
    firmwareSymbol: 'LED_POWER_ON / LED_NOT_CHARGING',
    category: 'power',
    front: { kind: 'active', color: 'green', pattern: 'SOLID' },
    back: { kind: 'unchanged' },
    oneShot: false,
    summary: 'Front solid green',
    description:
      'Normal powered-on state with healthy battery (> 7.3 V) or when the charger is unplugged. Back LED keeps showing BLE status.',
  },
  {
    id: 'charging',
    name: 'Charging',
    firmwareSymbol: 'LED_CHARGING',
    category: 'power',
    front: { kind: 'active', color: 'green', pattern: 'SLOW_BLINK' },
    back: { kind: 'unchanged' },
    oneShot: false,
    summary: 'Front green slow blink',
    description: 'AC charger is plugged in and actively charging the battery pack.',
  },
  {
    id: 'charged',
    name: 'Charge Complete',
    firmwareSymbol: 'LED_CHARGED',
    category: 'power',
    front: { kind: 'active', color: 'green', pattern: 'FAST_BLINK_2' },
    back: { kind: 'unchanged' },
    oneShot: false,
    summary: 'Front green 2× fast blink',
    description: 'AC charger is plugged in and the battery has finished charging.',
  },
  {
    id: 'batt_low',
    name: 'Battery Low',
    firmwareSymbol: 'LED_BATT_LOW',
    category: 'power',
    front: { kind: 'active', color: 'red', pattern: 'FAST_BLINK' },
    back: { kind: 'unchanged' },
    oneShot: false,
    summary: 'Front 1 short red blink / 1.2 s',
    description:
      'Running on battery between 6.8 V and 7.3 V. One 150 ms red flash every 1.2 s (often looks like a slow single red blink). Plug in to charge soon.',
  },
  {
    id: 'batt_warn',
    name: 'Battery Very Low',
    firmwareSymbol: 'LED_BATT_WARN',
    category: 'power',
    front: { kind: 'active', color: 'red', pattern: 'FAST_BLINK_2' },
    back: { kind: 'unchanged' },
    oneShot: false,
    summary: 'Front red 2× fast blink',
    description:
      'Critical voltage band (6.0 V – 6.8 V) on battery. Servo returns home and extra peripheral power is disabled to protect the battery.',
  },
  {
    id: 'batt_critical',
    name: 'Battery Critical (Shutdown)',
    firmwareSymbol: 'LED_BATT_CRITICAL',
    category: 'power',
    front: { kind: 'active', color: 'red', pattern: 'FAST_BLINK_3' },
    back: { kind: 'unchanged' },
    oneShot: false,
    summary: 'Front red 3× fast blink',
    description:
      'Battery dropped below 6.0 V. Flashes 3× red for ~3 seconds and then automatically powers the roller down.',
  },
  {
    id: 'power_off',
    name: 'Powered Off / Deep Sleep',
    firmwareSymbol: 'LED_POWER_OFF',
    category: 'power',
    front: { kind: 'off' },
    back: { kind: 'off' },
    oneShot: false,
    summary: 'Both LEDs off',
    description:
      'All LEDs are off in sleep mode. Press the enclosure pushbutton (or shake/move on older firmware with accel wake) to wake.',
  },

  // BLE & Power Meter
  {
    id: 'ble_advertising',
    name: 'BLE Advertising',
    firmwareSymbol: 'LED_BLE_ADVERTISTING',
    category: 'ble_pm',
    front: { kind: 'unchanged' },
    back: { kind: 'active', color: 'green', pattern: 'SLOW_BLINK' },
    oneShot: false,
    summary: 'Back green slow blink',
    description:
      'Bluetooth Low Energy is advertising and waiting for a phone, laptop, or DFU flasher to connect.',
  },
  {
    id: 'ble_connected',
    name: 'BLE Connected',
    firmwareSymbol: 'LED_BLE_CONNECTED',
    category: 'ble_pm',
    front: { kind: 'unchanged' },
    back: { kind: 'active', color: 'green', pattern: 'SOLID' },
    oneShot: false,
    summary: 'Back solid green',
    description: 'An active Bluetooth Low Energy connection is open.',
  },
  {
    id: 'ble_disconnected',
    name: 'BLE Disconnected / Timeout',
    firmwareSymbol: 'LED_BLE_DISCONNECTED / LED_BLE_TIMEOUT',
    category: 'ble_pm',
    front: { kind: 'unchanged' },
    back: { kind: 'off' },
    oneShot: false,
    summary: 'Back LED off',
    description:
      'Bluetooth disconnected or advertising timed out. On disconnect, the firmware restarts advertising shortly afterward.',
  },
  {
    id: 'pm_search',
    name: 'Searching for Power Meter',
    firmwareSymbol: 'LED_POWER_METER_SEARCH',
    category: 'ble_pm',
    front: { kind: 'active', color: 'green', pattern: 'FAST_BLINK_2' },
    back: { kind: 'unchanged' },
    oneShot: false,
    summary: 'Front green 2× fast blink',
    description:
      'Roller is actively scanning on ANT+ to connect to a bike power meter (same blink pattern as Charge Complete).',
  },
  {
    id: 'pm_found',
    name: 'Power Meter Found / Saved',
    firmwareSymbol: 'LED_POWER_METER_FOUND',
    category: 'ble_pm',
    front: {
      kind: 'active',
      color: 'green',
      pattern: 'FAST_BLINK_3',
      revertTo: { color: 'green', pattern: 'SOLID' },
    },
    back: { kind: 'unchanged' },
    oneShot: true,
    summary: 'Front green 3× fast blink (→ solid green)',
    description:
      'Triggered once when an ANT+ power meter connects or is saved via a 2–4 s button hold, then returns to solid green.',
  },
  {
    id: 'pm_timeout',
    name: 'Power Meter Search Timeout',
    firmwareSymbol: 'LED_POWER_METER_SEARCH_TIMEOUT',
    category: 'ble_pm',
    front: {
      kind: 'active',
      color: 'red',
      pattern: 'FAST_BLINK_3',
      revertTo: { color: 'green', pattern: 'SOLID' },
    },
    back: { kind: 'unchanged' },
    oneShot: true,
    summary: 'Front red 3× fast blink (→ solid green)',
    description:
      'Power meter search timed out or an active power meter was unpaired. Flashes 3× red once, then reverts to solid green.',
  },

  // Buttons & Modes
  {
    id: 'id_blink',
    name: 'Identify Roller ("Blink LED")',
    firmwareSymbol: 'LED_ID_BLINK',
    category: 'actions',
    front: { kind: 'active', color: 'red', pattern: 'FAST_BLINK_3' },
    back: { kind: 'active', color: 'red', pattern: 'FAST_BLINK_3' },
    oneShot: true,
    summary: 'Both red 3× fast blink',
    description:
      'Sent by the "Blink LED" button (ANT+ command 0x66) to physically identify this roller. Plays one 1.2 s cycle, then restores previous LEDs.',
  },
  {
    id: 'mode_erg',
    name: 'ERG Mode Activated',
    firmwareSymbol: 'LED_MODE_ERG',
    category: 'actions',
    front: { kind: 'unchanged' },
    back: { kind: 'active', color: 'green', pattern: 'FAST_BLINK' },
    oneShot: true,
    summary: 'Back 1 short green blink',
    description:
      'One-shot confirmation when switching into ERG mode via button press, then restores BLE LED state.',
  },
  {
    id: 'mode_standard',
    name: 'Standard Mode / Resistance Off',
    firmwareSymbol: 'LED_MODE_STANDARD',
    category: 'actions',
    front: { kind: 'unchanged' },
    back: { kind: 'active', color: 'green', pattern: 'FAST_BLINK_2' },
    oneShot: true,
    summary: 'Back green 2× fast blink',
    description:
      'One-shot confirmation when switching to Standard mode or resetting resistance to off, then restores BLE LED state.',
  },
  {
    id: 'button_step',
    name: 'Resistance Step Up / Down',
    firmwareSymbol: 'LED_BUTTON_UP / LED_BUTTON_DOWN',
    category: 'actions',
    front: { kind: 'unchanged' },
    back: { kind: 'active', color: 'green', pattern: 'FAST_BLINK_3' },
    oneShot: true,
    summary: 'Back green 3× fast blink',
    description:
      'One-shot feedback when stepping resistance up or down with the remote/button, then restores BLE LED state.',
  },
  {
    id: 'min_max',
    name: 'Min / Max Resistance Limit',
    firmwareSymbol: 'LED_MIN_MAX',
    category: 'actions',
    front: { kind: 'unchanged' },
    back: { kind: 'active', color: 'red', pattern: 'FAST_BLINK_2' },
    oneShot: true,
    summary: 'Back red 2× fast blink',
    description:
      'One-shot warning when a button press tries to step past the minimum or maximum resistance limit.',
  },
  {
    id: 'cal_enter',
    name: 'Spin-Down Calibration Active',
    firmwareSymbol: 'LED_CALIBRATION_ENTER',
    category: 'actions',
    front: { kind: 'unchanged' },
    back: { kind: 'active', color: 'red', pattern: 'FAST_BLINK_3' },
    oneShot: false,
    summary: 'Back red 3× fast blink',
    description:
      'Repeats while spin-down calibration mode is active. Exiting calibration (`LED_CALIBRATION_EXIT`) restores the BLE green LED.',
  },

  // System & DFU
  {
    id: 'dfu_advertising',
    name: 'Bootloader DFU Ready',
    firmwareSymbol: 'on_bootloader_advertising(true)',
    category: 'system',
    front: { kind: 'off' },
    back: { kind: 'active', color: 'red', pattern: 'SOLID' },
    oneShot: false,
    summary: 'Back solid red',
    description:
      'Roller is in DFU bootloader mode waiting for an OTA firmware update over Bluetooth (hold pushbutton while connecting power or for ~8 s).',
  },
  {
    id: 'dfu_connected',
    name: 'Bootloader DFU Connected',
    firmwareSymbol: 'on_bootloader_connected(true)',
    category: 'system',
    front: { kind: 'active', color: 'red', pattern: 'SOLID' },
    back: { kind: 'active', color: 'red', pattern: 'SOLID' },
    oneShot: false,
    summary: 'Both solid red',
    description:
      'Bootloader has an active BLE connection (flashing firmware, or a stale BLE session holding the connection open).',
  },
  {
    id: 'error',
    name: 'Firmware Error',
    firmwareSymbol: 'LED_ERROR',
    category: 'system',
    front: { kind: 'active', color: 'red', pattern: 'SLOW_BLINK' },
    back: { kind: 'active', color: 'red', pattern: 'SLOW_BLINK' },
    oneShot: false,
    summary: 'Both red slow blink',
    description:
      'Configured by `app_error_handler` before resetting after ~1 s (debug builds halt). Because interrupts are disabled right after calling it, hardware LEDs may appear frozen/off during a fault reset.',
  },
  {
    id: 'powering_down',
    name: 'Powering Down (unused)',
    firmwareSymbol: 'LED_POWERING_DOWN',
    category: 'system',
    front: { kind: 'active', color: 'red', pattern: 'FAST_BLINK' },
    back: { kind: 'active', color: 'red', pattern: 'FAST_BLINK' },
    oneShot: false,
    summary: 'Both 1 short red blink / 1.2 s',
    description:
      'Defined in `irt_led.c` (1 short red blink on both LEDs every 1.2 s), though current `main.c` firmware does not invoke this state.',
  },
];

/** Returns true if the MSB-first 8-bit pattern is ON at `tick` (0..7). */
export function isPatternOnAtTick(pattern: BlinkPatternKey, tick: number): boolean {
  const mask = BLINK_PATTERNS[pattern];
  const bitIndex = 7 - (((tick % PATTERN_BITS) + PATTERN_BITS) % PATTERN_BITS);
  return (mask & (1 << bitIndex)) !== 0;
}

export interface LedVisualSample {
  /** Lit color right now ('green', 'red', or 'off'). */
  color: LedColor;
  /** True when the firmware state does not modify this LED. */
  unchanged: boolean;
  /** True during the 1.2 s resting/revert cycle after a one-shot pulse finishes. */
  inRestCycle: boolean;
}

/**
 * Samples one LED channel at `cycleTick` (0..15):
 * - Repeating states loop ticks 0..7 identically in both halves.
 * - One-shot states play the active 1.2 s pulse during ticks 0..7, then show `revertTo`
 *   (or off/unchanged rest) during ticks 8..15 so users clearly distinguish one-shot vs repeating.
 */
export function sampleLedChannel(
  channel: LedChannelState,
  cycleTick: number,
  oneShot: boolean,
): LedVisualSample {
  if (channel.kind === 'unchanged') {
    return { color: 'off', unchanged: true, inRestCycle: false };
  }
  if (channel.kind === 'off') {
    return { color: 'off', unchanged: false, inRestCycle: false };
  }

  const normalized = ((cycleTick % (PATTERN_BITS * 2)) + PATTERN_BITS * 2) % (PATTERN_BITS * 2);
  const tick = normalized % PATTERN_BITS;
  const inRestCycle = oneShot && normalized >= PATTERN_BITS;

  if (inRestCycle) {
    if (channel.revertTo) {
      const on = isPatternOnAtTick(channel.revertTo.pattern, tick);
      return {
        color: on ? channel.revertTo.color : 'off',
        unchanged: false,
        inRestCycle: true,
      };
    }
    return { color: 'off', unchanged: false, inRestCycle: true };
  }

  const on = isPatternOnAtTick(channel.pattern, tick);
  return {
    color: on ? channel.color : 'off',
    unchanged: false,
    inRestCycle: false,
  };
}

/** Returns the 8 slot colors (`0..7`) for rendering a static 1.2 s timeline strip. */
export function getPatternTimeline(channel: LedChannelState): LedColor[] {
  if (channel.kind !== 'active') {
    return Array.from({ length: PATTERN_BITS }, () => 'off' as const);
  }
  return Array.from({ length: PATTERN_BITS }, (_, tick) =>
    isPatternOnAtTick(channel.pattern, tick) ? channel.color : 'off',
  );
}
