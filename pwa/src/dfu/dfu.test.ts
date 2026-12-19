import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildLegacyInitPacket, computeNordicCrc16, parseDfuFile } from './dfuPackage';
import { buildImageSizePayload } from './nordicLegacyDfu';

describe('Nordic Legacy DFU package & helpers', () => {
  it('computes Nordic CRC-16-CCITT (standard check vector "123456789" -> 0x29B1)', () => {
    const bytes = new TextEncoder().encode('123456789');
    expect(computeNordicCrc16(bytes)).toBe(0x29b1);
  });

  it('builds a 14-byte legacy init packet with wildcard SoftDevice 0xFFFE and CRC16', () => {
    const fw = new TextEncoder().encode('123456789');
    const init = buildLegacyInitPacket(fw);
    expect(init).toHaveLength(14);
    expect(Array.from(init.slice(8, 14))).toEqual([0x01, 0x00, 0xfe, 0xff, 0xb1, 0x29]);
  });

  it('parses a Nordic DFU .zip bundle with manifest.json, .bin, and .dat', () => {
    const fw = new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x50]);
    const dat = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x00, 0xfe, 0xff, 0xaa, 0xbb]);
    const manifest = new TextEncoder().encode(
      JSON.stringify({
        manifest: {
          application: { bin_file: 'application.bin', dat_file: 'application.dat' },
        },
      }),
    );

    const zipped = zipSync({
      'manifest.json': manifest,
      'application.bin': fw,
      'application.dat': dat,
    });

    const parsed = parseDfuFile('emotion_v2.zip', zipped);
    expect(parsed.source).toBe('zip');
    expect(Array.from(parsed.firmware)).toEqual(Array.from(fw));
    expect(Array.from(parsed.initPacket)).toEqual(Array.from(dat));
  });

  it('parses a raw .bin file and auto-generates the init packet', () => {
    const fw = new Uint8Array([1, 2, 3, 4]);
    const parsed = parseDfuFile('emotion.bin', fw);
    expect(parsed.source).toBe('bin');
    expect(Array.from(parsed.firmware)).toEqual([1, 2, 3, 4]);
    expect(parsed.initPacket).toHaveLength(14);
  });

  it('builds 12-byte application image size payload [0, 0, appLen LE]', () => {
    const payload = buildImageSizePayload(0x00012345);
    expect(Array.from(payload)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0x45, 0x23, 0x01, 0x00]);
  });
});
