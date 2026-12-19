/**
 * Inside Ride nRF51 BLE DFU flasher over Web Bluetooth.
 * Targets firmware/bootloader v1.3+ using the custom Inside Ride DFU base UUID
 * (0000xxxx-6972-4d30-a1b2-496e73696465) which avoids Chrome's Web Bluetooth
 * blocklist on Nordic's legacy 00001530-1212-efde-1523-785feabcd123 UUID.
 */

import { DfuPackage } from './dfuPackage';

export const DFU_SERVICE_UUID = '00001530-6972-4d30-a1b2-496e73696465';
export const DFU_CONTROL_POINT_UUID = '00001531-6972-4d30-a1b2-496e73696465';
export const DFU_PACKET_UUID = '00001532-6972-4d30-a1b2-496e73696465';

const OP_START_DFU = 0x01;
const OP_INIT_PARAMS = 0x02;
const OP_RECEIVE_IMAGE = 0x03;
const OP_VALIDATE = 0x04;
const OP_ACTIVATE_RESET = 0x05;
const OP_PKT_RCPT_NOTIF_REQ = 0x08;
const OP_RESPONSE_CODE = 0x10;
const OP_PKT_RCPT_NOTIF = 0x11;

const IMAGE_TYPE_APPLICATION = 0x04;
const CHUNK_SIZE = 20;
const PRN_INTERVAL = 10;

const DFU_RESP_NAMES: Record<number, string> = {
  1: 'SUCCESS',
  2: 'INVALID_STATE',
  3: 'NOT_SUPPORTED',
  4: 'DATA_SIZE_EXCEEDS_LIMIT',
  5: 'CRC_ERROR',
  6: 'OPERATION_FAILED',
};

export interface DfuProgress {
  stage:
    | 'connecting'
    | 'starting'
    | 'init'
    | 'uploading'
    | 'validating'
    | 'activating'
    | 'done';
  percent: number;
  bytesSent: number;
  totalBytes: number;
  message: string;
}

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export function buildImageSizePayload(appByteLength: number): Uint8Array {
  const buf = new ArrayBuffer(12);
  const view = new DataView(buf);
  view.setUint32(0, 0, true); // SoftDevice size = 0
  view.setUint32(4, 0, true); // Bootloader size = 0
  view.setUint32(8, appByteLength >>> 0, true); // Application size
  return new Uint8Array(buf);
}

async function writePacket(
  char: BluetoothRemoteGATTCharacteristic,
  data: Uint8Array,
): Promise<void> {
  if (typeof char.writeValueWithoutResponse === 'function') {
    await char.writeValueWithoutResponse(data as BufferSource);
  } else {
    await char.writeValue(data as BufferSource);
  }
}

export async function flashNordicLegacyDfu(
  pkg: DfuPackage,
  onProgress: (p: DfuProgress) => void,
): Promise<void> {
  if (!isWebBluetoothSupported()) {
    throw new Error(
      'Web Bluetooth is not available in this browser. On Linux Chromium, enable chrome://flags/#enable-web-bluetooth (on Android Chrome it works out of the box).',
    );
  }

  onProgress({
    stage: 'connecting',
    percent: 0,
    bytesSent: 0,
    totalBytes: pkg.firmware.length,
    message: 'Select the roller DFU bootloader in the Bluetooth picker…',
  });

  const device = await navigator.bluetooth.requestDevice({
    filters: [{ services: [DFU_SERVICE_UUID] }, { namePrefix: 'IRT' }],
    optionalServices: [DFU_SERVICE_UUID],
  });

  const server = await device.gatt?.connect();
  if (!server) {
    throw new Error('Could not connect to BLE GATT server.');
  }

  try {
    const service = await server.getPrimaryService(DFU_SERVICE_UUID);
    const ctrlChar = await service.getCharacteristic(DFU_CONTROL_POINT_UUID);
    const pktChar = await service.getCharacteristic(DFU_PACKET_UUID);

    // Queue for Control Point notifications
    const queue: Uint8Array[] = [];
    let resolver: ((data: Uint8Array) => void) | null = null;

    const onNotify = (ev: Event) => {
      const target = ev.target as BluetoothRemoteGATTCharacteristic;
      const dv = target.value;
      if (!dv) return;
      const bytes = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
      const copy = new Uint8Array(bytes);
      if (resolver) {
        const fn = resolver;
        resolver = null;
        fn(copy);
      } else {
        queue.push(copy);
      }
    };

    ctrlChar.addEventListener('characteristicvaluechanged', onNotify);
    await ctrlChar.startNotifications();

    const waitNotification = (timeoutMs = 15000): Promise<Uint8Array> => {
      if (queue.length > 0) {
        return Promise.resolve(queue.shift()!);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          resolver = null;
          reject(new Error('Timed out waiting for BLE DFU bootloader response.'));
        }, timeoutMs);
        resolver = (data) => {
          clearTimeout(timer);
          resolve(data);
        };
      });
    };

    const waitResponse = async (expectedOp: number, timeoutMs = 15000): Promise<void> => {
      while (true) {
        const msg = await waitNotification(timeoutMs);
        if (msg[0] === OP_RESPONSE_CODE && msg[1] === expectedOp) {
          const status = msg[2];
          if (status !== 1) {
            const label = DFU_RESP_NAMES[status] ?? `CODE_${status}`;
            throw new Error(
              `DFU opcode 0x${expectedOp.toString(16)} failed with ${label} (${status})`,
            );
          }
          return;
        }
      }
    };

    try {
      // 1. Start DFU (Application image) + 12-byte image size
      onProgress({
        stage: 'starting',
        percent: 2,
        bytesSent: 0,
        totalBytes: pkg.firmware.length,
        message: 'Starting DFU session & erasing flash…',
      });
      await ctrlChar.writeValue(new Uint8Array([OP_START_DFU, IMAGE_TYPE_APPLICATION]));
      await writePacket(pktChar, buildImageSizePayload(pkg.firmware.length));
      await waitResponse(OP_START_DFU, 20000);

      // 2. Send Init Packet (.dat)
      onProgress({
        stage: 'init',
        percent: 5,
        bytesSent: 0,
        totalBytes: pkg.firmware.length,
        message: `Sending init packet (${pkg.initPacket.length} bytes)…`,
      });
      await ctrlChar.writeValue(new Uint8Array([OP_INIT_PARAMS, 0x00]));
      for (let off = 0; off < pkg.initPacket.length; off += CHUNK_SIZE) {
        await writePacket(pktChar, pkg.initPacket.slice(off, off + CHUNK_SIZE));
      }
      await ctrlChar.writeValue(new Uint8Array([OP_INIT_PARAMS, 0x01]));
      await waitResponse(OP_INIT_PARAMS);

      // 3. Configure Packet Receipt Notifications
      await ctrlChar.writeValue(
        new Uint8Array([OP_PKT_RCPT_NOTIF_REQ, PRN_INTERVAL & 0xff, (PRN_INTERVAL >> 8) & 0xff]),
      );

      // 4. Stream firmware image
      await ctrlChar.writeValue(new Uint8Array([OP_RECEIVE_IMAGE]));
      let packetsSincePrn = 0;
      const total = pkg.firmware.length;

      for (let off = 0; off < total; off += CHUNK_SIZE) {
        const chunk = pkg.firmware.slice(off, Math.min(off + CHUNK_SIZE, total));
        await writePacket(pktChar, chunk);
        packetsSincePrn++;

        const sent = Math.min(off + CHUNK_SIZE, total);
        if (packetsSincePrn >= PRN_INTERVAL && sent < total) {
          packetsSincePrn = 0;
          const notif = await waitNotification(10000);
          if (notif[0] === OP_RESPONSE_CODE && notif[2] !== 1) {
            throw new Error(
              `DFU transfer aborted: ${DFU_RESP_NAMES[notif[2]] ?? `CODE_${notif[2]}`}`,
            );
          }
          if (notif[0] !== OP_PKT_RCPT_NOTIF && notif[0] !== OP_RESPONSE_CODE) {
            throw new Error(`Unexpected DFU notification opcode 0x${notif[0].toString(16)}`);
          }
          const pct = Math.round(5 + (sent / total) * 88);
          onProgress({
            stage: 'uploading',
            percent: pct,
            bytesSent: sent,
            totalBytes: total,
            message: `Flashing ${sent.toLocaleString()} / ${total.toLocaleString()} bytes (${pct}%)…`,
          });
        }
      }

      await waitResponse(OP_RECEIVE_IMAGE, 15000);

      // 5. Validate Firmware
      onProgress({
        stage: 'validating',
        percent: 96,
        bytesSent: total,
        totalBytes: total,
        message: 'Validating firmware image…',
      });
      await ctrlChar.writeValue(new Uint8Array([OP_VALIDATE]));
      await waitResponse(OP_VALIDATE);

      // 6. Activate & Reset
      onProgress({
        stage: 'activating',
        percent: 99,
        bytesSent: total,
        totalBytes: total,
        message: 'Activating firmware and rebooting roller…',
      });
      try {
        await ctrlChar.writeValue(new Uint8Array([OP_ACTIVATE_RESET]));
      } catch {
        // Device disconnects immediately upon reset — expected
      }

      onProgress({
        stage: 'done',
        percent: 100,
        bytesSent: total,
        totalBytes: total,
        message: 'Firmware update complete! Roller is rebooting.',
      });
    } finally {
      ctrlChar.removeEventListener('characteristicvaluechanged', onNotify);
    }
  } finally {
    if (device.gatt?.connected) {
      device.gatt.disconnect();
    }
  }
}
