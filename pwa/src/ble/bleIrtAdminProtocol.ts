/**
 * Pure, zero-import wire codec for the Inside Ride (IRT) BLE Admin GATT service.
 *
 * Service (discovered via optionalServices; NOT advertised):
 *   Service: e8990001-efd1-41bf-408c-e54bbbc844c4
 *   RX Cmd:  e8990002-efd1-41bf-408c-e54bbbc844c4  (Write w/ rsp, exact 8 B ANT+ page)
 *   TX Evt:  e8990003-efd1-41bf-408c-e54bbbc844c4  (Notify, exact 10 B [status, seq, page[0..7]])
 *
 * Reuses the exact 8-byte ANT+ FE-C / IRT page payloads without redefining any page layout.
 */

export const IRT_ADMIN_SERVICE_UUID = 'e8990001-efd1-41bf-408c-e54bbbc844c4';
export const IRT_ADMIN_CMD_CHAR_UUID = 'e8990002-efd1-41bf-408c-e54bbbc844c4';
export const IRT_ADMIN_EVT_CHAR_UUID = 'e8990003-efd1-41bf-408c-e54bbbc844c4';

export const IRT_ADMIN_CMD_LEN = 8;
export const IRT_ADMIN_EVT_LEN = 10;

export const IRT_ADMIN_STATUS = {
  DATA_PAGE: 0x00,
  ACK_OK: 0x01,
  ERR_UNSUPPORTED: 0x02,
  ERR_INVALID_PARAM: 0x03,
  ERR_BUSY_CALIBRATING: 0x04,
} as const;

export type IrtAdminStatusCode = (typeof IRT_ADMIN_STATUS)[keyof typeof IRT_ADMIN_STATUS];

export type IrtAdminStatusKind =
  | 'data_page'
  | 'ack_ok'
  | 'err_unsupported'
  | 'err_invalid_param'
  | 'err_busy_calibrating'
  | 'unknown';

export const IRT_ADMIN_STATUS_LABELS: Record<number, string> = {
  [IRT_ADMIN_STATUS.DATA_PAGE]: 'Data Page',
  [IRT_ADMIN_STATUS.ACK_OK]: 'OK',
  [IRT_ADMIN_STATUS.ERR_UNSUPPORTED]: 'Unsupported command or page',
  [IRT_ADMIN_STATUS.ERR_INVALID_PARAM]: 'Invalid parameter or frame length',
  [IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING]: 'Busy calibrating (abort spin-down first)',
};

export interface IrtAdminEvent {
  status: number;
  statusKind: IrtAdminStatusKind;
  statusLabel: string;
  isError: boolean;
  seq: number;
  pageId: number;
  page: Uint8Array;
}

export function classifyAdminStatus(status: number): IrtAdminStatusKind {
  switch (status) {
    case IRT_ADMIN_STATUS.DATA_PAGE:
      return 'data_page';
    case IRT_ADMIN_STATUS.ACK_OK:
      return 'ack_ok';
    case IRT_ADMIN_STATUS.ERR_UNSUPPORTED:
      return 'err_unsupported';
    case IRT_ADMIN_STATUS.ERR_INVALID_PARAM:
      return 'err_invalid_param';
    case IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING:
      return 'err_busy_calibrating';
    default:
      return 'unknown';
  }
}

export function isAdminErrorStatus(status: number): boolean {
  return (
    status === IRT_ADMIN_STATUS.ERR_UNSUPPORTED ||
    status === IRT_ADMIN_STATUS.ERR_INVALID_PARAM ||
    status === IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING
  );
}

/**
 * Encode an exact 8-byte ANT+ FE-C / IRT page for writing to Admin Command (0x0002).
 */
export function encodeAdminCommand(page: ArrayLike<number>): Uint8Array {
  if (page.length !== IRT_ADMIN_CMD_LEN) {
    throw new RangeError(
      `IRT Admin command requires exactly ${IRT_ADMIN_CMD_LEN} bytes, received ${page.length}`,
    );
  }
  const out = new Uint8Array(IRT_ADMIN_CMD_LEN);
  for (let i = 0; i < IRT_ADMIN_CMD_LEN; i += 1) {
    out[i] = page[i] & 0xff;
  }
  return out;
}

/**
 * Encode a 10-byte Admin Event / Response envelope [status, seq, page[0..7]].
 */
export function encodeAdminEvent(status: number, seq: number, page: ArrayLike<number>): Uint8Array {
  if (page.length !== IRT_ADMIN_CMD_LEN) {
    throw new RangeError(
      `IRT Admin event page payload requires exactly ${IRT_ADMIN_CMD_LEN} bytes, received ${page.length}`,
    );
  }
  const out = new Uint8Array(IRT_ADMIN_EVT_LEN);
  out[0] = status & 0xff;
  out[1] = seq & 0xff;
  for (let i = 0; i < IRT_ADMIN_CMD_LEN; i += 1) {
    out[2 + i] = page[i] & 0xff;
  }
  return out;
}

/**
 * Decode an exact 10-byte notification envelope from Admin Event / Response (0x0003).
 */
export function decodeAdminEvent(data: Uint8Array): IrtAdminEvent {
  if (data.byteLength !== IRT_ADMIN_EVT_LEN) {
    throw new RangeError(
      `IRT Admin event requires exactly ${IRT_ADMIN_EVT_LEN} bytes, received ${data.byteLength}`,
    );
  }
  const status = data[0];
  const seq = data[1];
  const page = data.slice(2, IRT_ADMIN_EVT_LEN);
  const statusKind = classifyAdminStatus(status);
  const statusLabel =
    IRT_ADMIN_STATUS_LABELS[status] ??
    `Unknown (0x${status.toString(16).toUpperCase().padStart(2, '0')})`;

  return {
    status,
    statusKind,
    statusLabel,
    isError: isAdminErrorStatus(status),
    seq,
    pageId: page[0],
    page,
  };
}

/**
 * Human-readable label for a page ID carried in an IRT Admin frame (for GATT logs).
 */
export function describeAdminPageId(pageId: number, subByte?: number): string {
  switch (pageId & 0xff) {
    case 0x01:
      return 'Cal Req/Rsp (0x01)';
    case 0x02:
      return 'Cal Progress (0x02)';
    case 0x37:
      return 'User Config (0x37)';
    case 0x46:
      return subByte !== undefined
        ? `Request Page 0x${(subByte & 0xff).toString(16).toUpperCase().padStart(2, '0')} (0x46)`
        : 'Request Page (0x46)';
    case 0x52:
      return 'Battery Status (0x52)';
    case 0xf0:
      return subByte !== undefined
        ? `IRT Cmd 0x${(subByte & 0xff).toString(16).toUpperCase().padStart(2, '0')} (0xF0)`
        : 'IRT Cmd (0xF0)';
    case 0xf1:
      return 'Extra Info (0xF1)';
    case 0xf2:
      return 'IRT Settings (0xF2)';
    case 0xf3:
      return 'Power Adjust (0xF3)';
    case 0xf4:
      return 'Boot Diagnostics (0xF4)';
    case 0xf5:
      return 'Mag Cal (0xF5)';
    default:
      return `Page 0x${(pageId & 0xff).toString(16).toUpperCase().padStart(2, '0')}`;
  }
}
