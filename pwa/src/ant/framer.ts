/**
 * ANT serial protocol message framing & streaming parser.
 * Frame format: [SYNC=0xA4] [LENGTH] [MSG_ID] [DATA...] [XOR_CHECKSUM]
 */

export const ANT_SYNC = 0xa4;

export const AntMsgId = {
  UNASSIGN_CHANNEL: 0x41,
  ASSIGN_CHANNEL: 0x42,
  CHANNEL_PERIOD: 0x43,
  SEARCH_TIMEOUT: 0x44,
  CHANNEL_RF_FREQ: 0x45,
  SET_NETWORK_KEY: 0x46,
  RESET_SYSTEM: 0x4a,
  OPEN_CHANNEL: 0x4b,
  CLOSE_CHANNEL: 0x4c,
  REQUEST_MESSAGE: 0x4d,
  BROADCAST_DATA: 0x4e,
  ACKNOWLEDGED_DATA: 0x4f,
  BURST_DATA: 0x50,
  CHANNEL_ID: 0x51,
  OPEN_RX_SCAN_MODE: 0x5b,
  LOW_PRIORITY_SEARCH_TIMEOUT: 0x63,
  ENABLE_EXT_RX_MESGS: 0x66,
  LIB_CONFIG: 0x6e,
  STARTUP: 0x6f,
  CHANNEL_RESPONSE: 0x40,
} as const;

export const AntChannelType = {
  BIDIRECTIONAL_RECEIVE: 0x00,
  UNIDIRECTIONAL_RECEIVE_ONLY: 0x40,
} as const;

export const AntEventCode = {
  RESPONSE_NO_ERROR: 0x00,
  EVENT_RX_SEARCH_TIMEOUT: 0x01,
  EVENT_RX_FAIL: 0x02,
  EVENT_TX: 0x03,
  EVENT_TRANSFER_RX_FAILED: 0x04,
  EVENT_TRANSFER_TX_COMPLETED: 0x05,
  EVENT_TRANSFER_TX_FAILED: 0x06,
  EVENT_CHANNEL_CLOSED: 0x07,
  EVENT_RX_FAIL_GO_TO_SEARCH: 0x08,
  EVENT_CHANNEL_COLLISION: 0x09,
  CHANNEL_IN_WRONG_STATE: 0x15,
  CHANNEL_NOT_OPENED: 0x16,
  TRANSFER_IN_PROGRESS: 0x1f,
  TRANSFER_SEQUENCE_NUMBER_ERROR: 0x20,
  TRANSFER_IN_ERROR: 0x21,
  INVALID_MESSAGE: 0x28,
} as const;

export interface AntFrame {
  msgId: number;
  payload: Uint8Array;
}

export function computeChecksum(bytes: Uint8Array, length = bytes.length): number {
  let xor = 0;
  for (let i = 0; i < length; i++) {
    xor ^= bytes[i];
  }
  return xor & 0xff;
}

export function buildAntFrame(msgId: number, payload: ArrayLike<number>): Uint8Array {
  const len = payload.length;
  const frame = new Uint8Array(len + 4);
  frame[0] = ANT_SYNC;
  frame[1] = len;
  frame[2] = msgId & 0xff;
  for (let i = 0; i < len; i++) {
    frame[3 + i] = payload[i] & 0xff;
  }
  frame[len + 3] = computeChecksum(frame, len + 3);
  return frame;
}

/**
 * Stateful streaming parser for ANT frames arriving over USB bulk transfers.
 */
export class AntFrameParser {
  private buffer: number[] = [];

  push(chunk: Uint8Array): AntFrame[] {
    for (let i = 0; i < chunk.length; i++) {
      this.buffer.push(chunk[i]);
    }

    const frames: AntFrame[] = [];
    while (this.buffer.length >= 4) {
      const syncIdx = this.buffer.indexOf(ANT_SYNC);
      if (syncIdx === -1) {
        this.buffer = [];
        break;
      }
      if (syncIdx > 0) {
        this.buffer.splice(0, syncIdx);
      }
      if (this.buffer.length < 4) {
        break;
      }

      const len = this.buffer[1];
      const totalLen = len + 4;
      if (this.buffer.length < totalLen) {
        break;
      }

      let xor = 0;
      for (let i = 0; i < totalLen - 1; i++) {
        xor ^= this.buffer[i];
      }

      if (xor === this.buffer[totalLen - 1]) {
        const msgId = this.buffer[2];
        const payload = new Uint8Array(this.buffer.slice(3, 3 + len));
        frames.push({ msgId, payload });
        this.buffer.splice(0, totalLen);
      } else {
        // Bad checksum — skip this sync byte and resync.
        this.buffer.shift();
      }
    }
    return frames;
  }

  reset(): void {
    this.buffer = [];
  }
}

export function formatHex(bytes: ArrayLike<number>): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i++) {
    parts.push(bytes[i].toString(16).toUpperCase().padStart(2, '0'));
  }
  return parts.join(' ');
}
