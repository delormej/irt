import { BootDiagnostics, BootResetReasonBit } from './irtProtocol';

export type DiagnosticSeverity = 'normal' | 'info' | 'error';

export interface ResetReasonDetail {
  code: string;
  title: string;
  description: string;
  severity: DiagnosticSeverity;
}

export interface ErrorCodeDetail {
  hex: string;
  name: string;
  description: string;
  isError: boolean;
}

const RESET_REASON_TABLE: ReadonlyArray<readonly [number, ResetReasonDetail]> = [
  [
    BootResetReasonBit.RESETPIN,
    {
      code: 'PIN',
      title: 'Reset Pin',
      description: 'Hardware reset pin was asserted (e.g., reset button or debug probe).',
      severity: 'info',
    },
  ],
  [
    BootResetReasonBit.DOG,
    {
      code: 'WDT',
      title: 'Watchdog Timeout',
      description:
        'Firmware stopped responding and was automatically restarted by the hardware watchdog timer.',
      severity: 'error',
    },
  ],
  [
    BootResetReasonBit.SREQ,
    {
      code: 'SREQ',
      title: 'Software Reset',
      description:
        'Planned firmware restart (such as after a firmware update or soft reboot). Normal — not a crash.',
      severity: 'normal',
    },
  ],
  [
    BootResetReasonBit.LOCKUP,
    {
      code: 'LOCKUP',
      title: 'CPU Lockup',
      description: 'An unrecoverable processor fault (HardFault) triggered an automatic reset.',
      severity: 'error',
    },
  ],
  [
    BootResetReasonBit.OFF,
    {
      code: 'OFF',
      title: 'Wake from Sleep',
      description: 'Normal wake-up from deep sleep (System OFF) when the rollers started moving.',
      severity: 'normal',
    },
  ],
  [
    BootResetReasonBit.LPCOMP,
    {
      code: 'LPCOMP',
      title: 'Comparator Wake',
      description: 'Woke from deep sleep via the low-power analog comparator.',
      severity: 'normal',
    },
  ],
  [
    BootResetReasonBit.DIF,
    {
      code: 'DIF',
      title: 'Debug Interface Wake',
      description: 'Woke from deep sleep via an attached SWD debug probe.',
      severity: 'info',
    },
  ],
  [
    BootResetReasonBit.APP_ERROR,
    {
      code: 'APP_ERROR',
      title: 'Firmware App Error',
      description:
        'A firmware assertion or SDK error handler triggered a fault reset. Check the error code and source line.',
      severity: 'error',
    },
  ],
];

const POR_DETAIL: ResetReasonDetail = {
  code: 'POR',
  title: 'Power-On Reset',
  description: 'Fresh power-up (batteries inserted or power cycled). Normal startup.',
  severity: 'normal',
};

export function describeResetReasons(mask: number): ResetReasonDetail[] {
  const m = mask & 0xff;
  if (m === 0) return [POR_DETAIL];
  const details: ResetReasonDetail[] = [];
  for (const [bit, detail] of RESET_REASON_TABLE) {
    if ((m & bit) !== 0) {
      details.push(detail);
    }
  }
  return details;
}

const NRF_ERROR_CODES: Readonly<Record<number, { name: string; description: string }>> = {
  0x0000: { name: 'NRF_SUCCESS', description: 'No firmware error recorded.' },
  0x0001: {
    name: 'NRF_ERROR_SVC_HANDLER_MISSING',
    description: 'SoftDevice SVC handler is missing.',
  },
  0x0002: {
    name: 'NRF_ERROR_SOFTDEVICE_NOT_ENABLED',
    description: 'SoftDevice was not enabled when an API call was made.',
  },
  0x0003: { name: 'NRF_ERROR_INTERNAL', description: 'Internal SoftDevice error.' },
  0x0004: {
    name: 'NRF_ERROR_NO_MEM',
    description: 'Out of memory or packet/event buffer queue full.',
  },
  0x0005: { name: 'NRF_ERROR_NOT_FOUND', description: 'Requested resource was not found.' },
  0x0006: { name: 'NRF_ERROR_NOT_SUPPORTED', description: 'Operation is not supported.' },
  0x0007: {
    name: 'NRF_ERROR_INVALID_PARAM',
    description: 'Invalid parameter passed to an SDK or SoftDevice call.',
  },
  0x0008: {
    name: 'NRF_ERROR_INVALID_STATE',
    description: 'Peripheral or state machine was in an invalid state for the operation.',
  },
  0x0009: { name: 'NRF_ERROR_INVALID_LENGTH', description: 'Invalid buffer or packet length.' },
  0x000a: { name: 'NRF_ERROR_INVALID_FLAGS', description: 'Invalid option flags.' },
  0x000b: { name: 'NRF_ERROR_INVALID_DATA', description: 'Invalid data payload.' },
  0x000c: { name: 'NRF_ERROR_DATA_SIZE', description: 'Data size exceeds allowed limit.' },
  0x000d: { name: 'NRF_ERROR_TIMEOUT', description: 'Operation timed out.' },
  0x000e: { name: 'NRF_ERROR_NULL', description: 'Unexpected null pointer.' },
  0x000f: { name: 'NRF_ERROR_FORBIDDEN', description: 'Operation forbidden.' },
  0x0010: { name: 'NRF_ERROR_INVALID_ADDR', description: 'Bad memory address.' },
  0x0011: { name: 'NRF_ERROR_BUSY', description: 'Peripheral, flash, or radio stack was busy.' },
  0x1000: {
    name: 'NRF_ERROR_SDM_LFCLK_SOURCE_UNKNOWN',
    description: 'Unknown low-frequency clock source.',
  },
  0x1001: {
    name: 'NRF_ERROR_SDM_INCORRECT_INTERRUPT_CONFIGURATION',
    description: 'Incorrect SoftDevice interrupt priority configuration.',
  },
  0x1002: {
    name: 'NRF_ERROR_SDM_INCORRECT_CLENR0',
    description: 'Incorrect SoftDevice flash code region (CLENR0).',
  },
  0xbeef: {
    name: 'FATAL_ASSERT',
    description: 'Firmware fatal assertion or HardFault sentinel.',
  },
  0xdead: {
    name: 'FATAL_FAULT',
    description: 'Firmware fatal fault sentinel.',
  },
};

export function describeNrfErrorCode(code: number): ErrorCodeDetail {
  const normalized = code & 0xffff;
  const hex = `0x${normalized.toString(16).toUpperCase().padStart(4, '0')}`;
  const known = NRF_ERROR_CODES[normalized];
  if (known) {
    return {
      hex,
      name: known.name,
      description: known.description,
      isError: normalized !== 0,
    };
  }
  if (normalized >= 0x2000 && normalized < 0x3000) {
    return {
      hex,
      name: `NRF_ERROR_SOC (${hex})`,
      description: 'Nordic SoC / flash / power peripheral error.',
      isError: true,
    };
  }
  if (normalized >= 0x3000 && normalized < 0x4000) {
    return {
      hex,
      name: `BLE_STACK_ERROR (${hex})`,
      description: 'Nordic BLE SoftDevice stack error.',
      isError: true,
    };
  }
  if (normalized >= 0x4000 && normalized < 0x5000) {
    return {
      hex,
      name: `ANT_STACK_ERROR (${hex})`,
      description: 'ANT+ radio stack or channel error.',
      isError: true,
    };
  }
  return {
    hex,
    name: `Error ${hex}`,
    description: 'Unrecognized firmware error code.',
    isError: true,
  };
}

export function formatBootUptime(uptimeS: number, saturated: boolean): string {
  if (saturated) {
    return '≥ 4m 15s';
  }
  if (uptimeS < 60) {
    return `${uptimeS}s`;
  }
  const mins = Math.floor(uptimeS / 60);
  const secs = uptimeS % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function formatBootCountOrdinal(bootCount: number): string {
  if (bootCount === 0) return 'No boot count';
  const mod100 = bootCount % 100;
  const mod10 = bootCount % 10;
  let suffix = 'th';
  if (mod100 < 11 || mod100 > 13) {
    if (mod10 === 1) suffix = 'st';
    else if (mod10 === 2) suffix = 'nd';
    else if (mod10 === 3) suffix = 'rd';
  }
  return `${bootCount}${suffix} boot since power-on`;
}

export function hasFaultDetails(diag: BootDiagnostics): boolean {
  return diag.hasErrorReset || diag.lastErrorCode !== 0 || diag.lastLine !== 0;
}
