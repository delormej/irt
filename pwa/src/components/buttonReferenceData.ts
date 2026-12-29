/**
 * Firmware-accurate button press definitions for the enclosure pushbutton
 * (`PIN_PBSW`) and optional ANT+ remote control (`ANT_CTRL_BUTTON_*`).
 *
 * Mirrors:
 * - `firmware/emotion/libraries/irt_button.c` (PRESS_DELAY_2_SEC / 4_SEC / 8_SEC)
 * - `firmware/emotion/main.c` (`on_button_pbsw`, `on_button_up/down/menu*`)
 * - `firmware/emotion/libraries/resistance.c` (`resistance_step`, ERG_ADJUST_MINOR/MAJOR)
 * - `firmware/bootloader/main.c` (`BOOTLOADER_BUTTON` held at power-on)
 */

export type ButtonCategory = 'enclosure' | 'remote';

export type ButtonTriggerTiming = 'On release' | 'While held' | 'While asleep' | 'At power-on';

export interface ButtonReferenceEntry {
  id: string;
  name: string;
  category: ButtonCategory;
  duration: string;
  trigger: ButtonTriggerTiming;
  firmwareSymbol: string;
  summary: string;
  description: string;
  /** Optional note for ERG mode vs Standard mode (ANT+ remote). */
  ergBehavior?: string;
}

export const BUTTON_CATEGORY_LABELS: Record<ButtonCategory, string> = {
  enclosure: 'Enclosure Pushbutton',
  remote: 'ANT+ Remote',
};

export const BUTTON_REFERENCE: ButtonReferenceEntry[] = [
  // Enclosure pushbutton (PIN_PBSW)
  {
    id: 'pbsw_wake',
    name: 'Wake from sleep',
    category: 'enclosure',
    duration: 'Quick tap',
    trigger: 'While asleep',
    firmwareSymbol: 'sd_power_system_off wake',
    summary: 'Turns roller back on',
    description:
      'Use a quick tap and release to wake from System OFF sleep. Waking resets through the bootloader, which immediately checks pin 22 with no hold timer — if the button is still held down (~1–2 s), it enters DFU mode instead of booting the app firmware.',
  },
  {
    id: 'pbsw_sleep',
    name: 'Power down (sleep)',
    category: 'enclosure',
    duration: '< 2 s',
    trigger: 'On release',
    firmwareSymbol: 'press_delay_short',
    summary: 'Enters low-power sleep',
    description:
      'Stops timers, powers down peripherals, disables accelerometer wake, turns off both LEDs, and puts the roller into System OFF sleep.',
  },
  {
    id: 'pbsw_pm_pair',
    name: 'Pair / save ANT+ power meter',
    category: 'enclosure',
    duration: '2–8 s',
    trigger: 'On release',
    firmwareSymbol: 'press_delay_2_sec / press_delay_4_sec',
    summary: 'Pairs or saves power meter ID',
    description:
      'If no power meter is paired, starts an open ANT+ power meter search. If one is already paired, saves its ANT+ ID to flash and flashes the front LED (green/red confirmation). The 2–4 s and 4–8 s thresholds perform the same action.',
  },
  {
    id: 'pbsw_dfu_hold',
    name: 'Enter DFU bootloader mode',
    category: 'enclosure',
    duration: '≥ 8 s',
    trigger: 'While held',
    firmwareSymbol: 'press_delay_8_sec',
    summary: 'Reboots into BLE DFU updater',
    description:
      'While already awake, triggers automatically once held for 8 seconds (no need to release first). Reboots into the BLE DFU bootloader for OTA firmware updates; the back LED turns solid red.',
  },
  {
    id: 'pbsw_dfu_boot',
    name: 'Force DFU mode at power-on / wake',
    category: 'enclosure',
    duration: 'Hold at boot / wake',
    trigger: 'At power-on',
    firmwareSymbol: 'BOOTLOADER_BUTTON',
    summary: 'Stays in BLE DFU mode',
    description:
      'Hold the pushbutton while connecting power — or keep holding it while waking from sleep (~1–2 s) — to stay in the BLE DFU bootloader instead of launching the app firmware. The bootloader samples pin 22 immediately with no hold timer or debounce.',
  },

  // ANT+ remote control (ANT_CTRL_BUTTON_*)
  {
    id: 'remote_up',
    name: 'Up (short)',
    category: 'remote',
    duration: 'Short press',
    trigger: 'On release',
    firmwareSymbol: 'ANT_CTRL_BUTTON_UP',
    summary: '+1 lvl / +5% Basic / +1% ERG / +0.5% SIM',
    description:
      'Increases resistance in the active mode: +1 level in Standard, +5% in Basic (%), +1% target in ERG, or +0.5% grade in Simulation (flashes LED_BUTTON_UP, or LED_MIN_MAX at the limit). Ignored while paused or calibrating; any subsequent ANT+/BLE command takes over normally.',
    ergBehavior: 'Increases ERG target power adjustment by +1% (ERG_ADJUST_MINOR).',
  },
  {
    id: 'remote_down',
    name: 'Down (short)',
    category: 'remote',
    duration: 'Short press',
    trigger: 'On release',
    firmwareSymbol: 'ANT_CTRL_BUTTON_DOWN',
    summary: '−1 lvl / −5% Basic / −1% ERG / −0.5% SIM',
    description:
      'Decreases resistance in the active mode: −1 level in Standard, −5% in Basic (%), −1% target in ERG, or −0.5% grade in Simulation (flashes LED_BUTTON_DOWN, or LED_MIN_MAX at the limit). Ignored while paused or calibrating; any subsequent ANT+/BLE command takes over normally.',
    ergBehavior: 'Decreases ERG target power adjustment by −1% (ERG_ADJUST_MINOR).',
  },
  {
    id: 'remote_long_up',
    name: 'Up (long)',
    category: 'remote',
    duration: 'Long hold',
    trigger: 'While held',
    firmwareSymbol: 'ANT_CTRL_BUTTON_LONG_UP',
    summary: 'Max lvl / +20% Basic / +10% ERG / +2.0% SIM',
    description:
      'Large resistance increase in the active mode: max level in Standard, +20% in Basic (%), +10% target in ERG, or +2.0% grade in Simulation. Ignored while paused or calibrating; any subsequent ANT+/BLE command takes over normally.',
    ergBehavior: 'Increases ERG target power adjustment by +10% (ERG_ADJUST_MAJOR).',
  },
  {
    id: 'remote_long_down',
    name: 'Down (long)',
    category: 'remote',
    duration: 'Long hold',
    trigger: 'While held',
    firmwareSymbol: 'ANT_CTRL_BUTTON_LONG_DOWN',
    summary: 'Level 0 / −20% Basic / −10% ERG / −2.0% SIM',
    description:
      'Large resistance decrease in the active mode: level 0 in Standard, −20% in Basic (%), −10% target in ERG, or −2.0% grade in Simulation. Ignored while paused or calibrating; any subsequent ANT+/BLE command takes over normally.',
    ergBehavior: 'Decreases ERG target power adjustment by −10% (ERG_ADJUST_MAJOR).',
  },
  {
    id: 'remote_middle',
    name: 'Middle (short)',
    category: 'remote',
    duration: 'Short press',
    trigger: 'On release',
    firmwareSymbol: 'ANT_CTRL_BUTTON_MIDDLE',
    summary: 'Pause / Resume toggle',
    description:
      'Toggles global pause. 1st press pauses the roller: immediately parks the servo to 2000 and locks out incoming ANT+/BLE resistance commands while preserving the active mode/target. 2nd press while paused resumes the roller and restores the saved mode/target (emitting FTMS Started or Resumed). Ignored while calibration is active.',
  },
  {
    id: 'remote_long_middle',
    name: 'Middle (long)',
    category: 'remote',
    duration: 'Long hold',
    trigger: 'While held',
    firmwareSymbol: 'ANT_CTRL_BUTTON_LONG_MIDDLE',
    summary: 'Switch to Basic (%) mode',
    description:
      'Switches to Basic resistance (%) mode at the current resistance level (any subsequent ANT+/BLE command takes over normally). Spin-down calibration is started from the PWA or CLI. Ignored while paused or calibrating.',
  },
];
