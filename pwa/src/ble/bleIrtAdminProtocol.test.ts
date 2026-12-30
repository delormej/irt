import { describe, expect, it } from 'vitest';
import {
  IRT_ADMIN_CMD_CHAR_UUID,
  IRT_ADMIN_CMD_LEN,
  IRT_ADMIN_EVT_CHAR_UUID,
  IRT_ADMIN_EVT_LEN,
  IRT_ADMIN_SERVICE_UUID,
  IRT_ADMIN_STATUS,
  IRT_ADMIN_STATUS_LABELS,
  classifyAdminStatus,
  decodeAdminEvent,
  describeAdminPageId,
  encodeAdminCommand,
  encodeAdminEvent,
  isAdminErrorStatus,
} from './bleIrtAdminProtocol';

function bytes(...vals: number[]): Uint8Array {
  return new Uint8Array(vals);
}

describe('bleIrtAdminProtocol', () => {
  it('exports locked Step-0 UUIDs and exact frame lengths', () => {
    expect(IRT_ADMIN_SERVICE_UUID).toBe('e8990001-efd1-41bf-408c-e54bbbc844c4');
    expect(IRT_ADMIN_CMD_CHAR_UUID).toBe('e8990002-efd1-41bf-408c-e54bbbc844c4');
    expect(IRT_ADMIN_EVT_CHAR_UUID).toBe('e8990003-efd1-41bf-408c-e54bbbc844c4');
    expect(IRT_ADMIN_CMD_LEN).toBe(8);
    expect(IRT_ADMIN_EVT_LEN).toBe(10);
  });

  it('classifies all admin status codes and flags only 0x02..0x04 as errors', () => {
    expect(classifyAdminStatus(IRT_ADMIN_STATUS.DATA_PAGE)).toBe('data_page');
    expect(classifyAdminStatus(IRT_ADMIN_STATUS.ACK_OK)).toBe('ack_ok');
    expect(classifyAdminStatus(IRT_ADMIN_STATUS.ERR_UNSUPPORTED)).toBe('err_unsupported');
    expect(classifyAdminStatus(IRT_ADMIN_STATUS.ERR_INVALID_PARAM)).toBe('err_invalid_param');
    expect(classifyAdminStatus(IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING)).toBe('err_busy_calibrating');
    expect(classifyAdminStatus(0x7f)).toBe('unknown');

    expect(isAdminErrorStatus(IRT_ADMIN_STATUS.DATA_PAGE)).toBe(false);
    expect(isAdminErrorStatus(IRT_ADMIN_STATUS.ACK_OK)).toBe(false);
    expect(isAdminErrorStatus(IRT_ADMIN_STATUS.ERR_UNSUPPORTED)).toBe(true);
    expect(isAdminErrorStatus(IRT_ADMIN_STATUS.ERR_INVALID_PARAM)).toBe(true);
    expect(isAdminErrorStatus(IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING)).toBe(true);
    expect(isAdminErrorStatus(0x99)).toBe(false);
  });

  it('encodes exact 8-byte commands as a defensive copy and rejects wrong lengths', () => {
    const src = bytes(0xf0, 0x61, 0xff, 0xd0, 0x07, 0xff, 0xff, 0xff);
    const encoded = encodeAdminCommand(src);
    src.fill(0);
    expect(encoded).toEqual(bytes(0xf0, 0x61, 0xff, 0xd0, 0x07, 0xff, 0xff, 0xff));

    expect(() => encodeAdminCommand(bytes(0xf0, 0x61))).toThrow(RangeError);
    expect(() => encodeAdminCommand(bytes(0, 1, 2, 3, 4, 5, 6, 7, 8))).toThrow(RangeError);
  });

  it('round-trips 10-byte event envelopes and copies page payload defensively', () => {
    const page = bytes(0xf4, 0x02, 0x04, 0x00, 0x00, 0x00, 0x00, 0x0c);
    const raw = encodeAdminEvent(IRT_ADMIN_STATUS.DATA_PAGE, 0x2a, page);
    expect(raw.byteLength).toBe(10);
    expect(raw[0]).toBe(0x00);
    expect(raw[1]).toBe(0x2a);

    const decoded = decodeAdminEvent(raw);
    raw.fill(0xff);

    expect(decoded).toEqual({
      status: IRT_ADMIN_STATUS.DATA_PAGE,
      statusKind: 'data_page',
      statusLabel: IRT_ADMIN_STATUS_LABELS[IRT_ADMIN_STATUS.DATA_PAGE],
      isError: false,
      seq: 0x2a,
      pageId: 0xf4,
      page: bytes(0xf4, 0x02, 0x04, 0x00, 0x00, 0x00, 0x00, 0x0c),
    });

    const errEvt = decodeAdminEvent(
      encodeAdminEvent(
        IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING,
        0xff,
        bytes(0xf0, 0x61, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00),
      ),
    );
    expect(errEvt.statusKind).toBe('err_busy_calibrating');
    expect(errEvt.isError).toBe(true);
    expect(errEvt.seq).toBe(255);
    expect(errEvt.pageId).toBe(0xf0);

    const unknownEvt = decodeAdminEvent(encodeAdminEvent(0x55, 1, bytes(0xf1, 0, 0, 0, 0, 0, 0, 0)));
    expect(unknownEvt.statusKind).toBe('unknown');
    expect(unknownEvt.statusLabel).toBe('Unknown (0x55)');
    expect(unknownEvt.isError).toBe(false);
  });

  it('rejects truncated, oversized, and invalid-length event envelopes', () => {
    expect(() => decodeAdminEvent(bytes())).toThrow(RangeError);
    expect(() => decodeAdminEvent(bytes(0, 1, 2, 3, 4, 5, 6, 7, 8))).toThrow(RangeError);
    expect(() => decodeAdminEvent(bytes(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10))).toThrow(RangeError);
    expect(() => encodeAdminEvent(0x01, 0, bytes(0xf0, 0x66))).toThrow(RangeError);
  });

  it('formats human-readable labels for Admin page IDs', () => {
    expect(describeAdminPageId(0x46, 0xf2)).toBe('Request Page 0xF2 (0x46)');
    expect(describeAdminPageId(0xf0, 0x64)).toBe('IRT Cmd 0x64 (0xF0)');
    expect(describeAdminPageId(0xf0, 0x67, 0x26)).toBe(
      'IRT Set Param ANT ERG Diag (0xF0:0x67:0x26)',
    );
    expect(describeAdminPageId(0xf1)).toBe('Extra Info (0xF1)');
    expect(describeAdminPageId(0xf4)).toBe('Boot Diagnostics (0xF4)');
    expect(describeAdminPageId(0xf5)).toBe('Mag Cal (0xF5)');
    expect(describeAdminPageId(0xf6)).toBe('ERG Diag (0xF6)');
    expect(describeAdminPageId(0xf7)).toBe('ERG Context (0xF7)');
    expect(describeAdminPageId(0xaa)).toBe('Page 0xAA');
  });
});
