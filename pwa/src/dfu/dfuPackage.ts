import { unzipSync } from 'fflate';

export interface DfuPackage {
  fileName: string;
  firmware: Uint8Array;
  initPacket: Uint8Array;
  crc16: number;
  source: 'zip' | 'bin';
}

/**
 * Nordic SDK crc16_compute (CRC-16-CCITT, init 0xFFFF).
 */
export function computeNordicCrc16(data: Uint8Array): number {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc = ((crc >>> 8) & 0xff) | ((crc << 8) & 0xffff);
    crc ^= data[i];
    crc ^= (crc & 0xff) >>> 4;
    crc ^= (crc << 12) & 0xffff;
    crc ^= ((crc & 0xff) << 5) & 0xffff;
  }
  return crc & 0xffff;
}

/**
 * Build a 14-byte Nordic Legacy DFU init packet for a raw application .bin:
 * [deviceType=0x0000, deviceRev=0x0000, appVer=0x00000000, sdCount=1, sd=0xFFFE (any), crc16]
 */
export function buildLegacyInitPacket(firmware: Uint8Array): Uint8Array {
  const crc = computeNordicCrc16(firmware);
  return new Uint8Array([
    0x00, 0x00, // device_type (wildcard)
    0x00, 0x00, // device_rev (wildcard)
    0x00, 0x00, 0x00, 0x00, // application_version
    0x01, 0x00, // softdevice_len = 1
    0xfe, 0xff, // softdevice[0] = 0xFFFE (any SoftDevice)
    crc & 0xff,
    (crc >> 8) & 0xff,
  ]);
}

/**
 * Parse a Nordic Legacy DFU .zip bundle (manifest.json + .bin + .dat) or a raw .bin file.
 */
export function parseDfuFile(fileName: string, bytes: Uint8Array): DfuPackage {
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.zip')) {
    const files = unzipSync(bytes);
    let binName: string | undefined;
    let datName: string | undefined;

    if (files['manifest.json']) {
      const manifestText = new TextDecoder().decode(files['manifest.json']);
      const manifest = JSON.parse(manifestText) as {
        manifest?: { application?: { bin_file?: string; dat_file?: string } };
      };
      binName = manifest.manifest?.application?.bin_file;
      datName = manifest.manifest?.application?.dat_file;
    }

    const keys = Object.keys(files);
    if (!binName) binName = keys.find((k) => k.toLowerCase().endsWith('.bin'));
    if (!datName) datName = keys.find((k) => k.toLowerCase().endsWith('.dat'));

    if (!binName || !files[binName]) {
      throw new Error('DFU .zip archive does not contain an application .bin file.');
    }

    const firmware = files[binName];
    const initPacket = datName && files[datName] ? files[datName] : buildLegacyInitPacket(firmware);
    return {
      fileName,
      firmware,
      initPacket,
      crc16: computeNordicCrc16(firmware),
      source: 'zip',
    };
  }

  if (lower.endsWith('.bin')) {
    if (bytes.length === 0) {
      throw new Error('Firmware .bin file is empty.');
    }
    return {
      fileName,
      firmware: bytes,
      initPacket: buildLegacyInitPacket(bytes),
      crc16: computeNordicCrc16(bytes),
      source: 'bin',
    };
  }

  throw new Error('Unsupported firmware file. Select a Nordic DFU .zip package or raw .bin file.');
}
