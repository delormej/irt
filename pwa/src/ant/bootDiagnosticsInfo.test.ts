import { describe, expect, it } from 'vitest';
import {
  describeNrfErrorCode,
  describeResetReasons,
  formatBootCountOrdinal,
  formatBootUptime,
} from './bootDiagnosticsInfo';
import { BootResetReasonBit } from './irtProtocol';

describe('bootDiagnosticsInfo', () => {
  it('describes power-on reset and individual reset reason flags', () => {
    const por = describeResetReasons(0);
    expect(por).toHaveLength(1);
    expect(por[0].code).toBe('POR');
    expect(por[0].title).toBe('Power-On Reset');
    expect(por[0].severity).toBe('normal');

    const sreq = describeResetReasons(BootResetReasonBit.SREQ);
    expect(sreq).toHaveLength(1);
    expect(sreq[0].title).toBe('Software Reset');
    expect(sreq[0].severity).toBe('normal');

    const crash = describeResetReasons(BootResetReasonBit.APP_ERROR | BootResetReasonBit.SREQ);
    expect(crash.map((r) => r.code)).toEqual(['SREQ', 'APP_ERROR']);
    expect(crash.some((r) => r.severity === 'error')).toBe(true);
  });

  it('decodes standard Nordic nRF51 error codes and ranges', () => {
    expect(describeNrfErrorCode(0)).toMatchObject({
      hex: '0x0000',
      name: 'NRF_SUCCESS',
      isError: false,
    });
    expect(describeNrfErrorCode(7)).toMatchObject({
      hex: '0x0007',
      name: 'NRF_ERROR_INVALID_PARAM',
      isError: true,
    });
    expect(describeNrfErrorCode(0x4015).name).toContain('ANT_STACK_ERROR');
    expect(describeNrfErrorCode(0xbeef).name).toBe('FATAL_ASSERT');
  });

  it('formats boot uptime and ordinal boot counts cleanly', () => {
    expect(formatBootUptime(33, false)).toBe('33s');
    expect(formatBootUptime(120, false)).toBe('2m');
    expect(formatBootUptime(135, false)).toBe('2m 15s');
    expect(formatBootUptime(255, true)).toBe('≥ 4m 15s');

    expect(formatBootCountOrdinal(1)).toBe('1st boot since power-on');
    expect(formatBootCountOrdinal(2)).toBe('2nd boot since power-on');
    expect(formatBootCountOrdinal(3)).toBe('3rd boot since power-on');
    expect(formatBootCountOrdinal(11)).toBe('11th boot since power-on');
  });
});
