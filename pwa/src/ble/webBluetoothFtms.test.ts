import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CPS_MEASUREMENT_CHAR_UUID,
  CPS_SERVICE_UUID,
  DIS_FIRMWARE_REV_CHAR_UUID,
  DIS_HARDWARE_REV_CHAR_UUID,
  DIS_MANUFACTURER_NAME_CHAR_UUID,
  DIS_MODEL_NUMBER_CHAR_UUID,
  DIS_SERIAL_NUMBER_CHAR_UUID,
  DIS_SERVICE_UUID,
  FTMS_CONTROL_POINT_CHAR_UUID,
  FTMS_FEATURE_CHAR_UUID,
  FTMS_INDOOR_BIKE_DATA_CHAR_UUID,
  FTMS_POWER_RANGE_CHAR_UUID,
  FTMS_RESISTANCE_RANGE_CHAR_UUID,
  FTMS_RESULT,
  FTMS_SERVICE_UUID,
  FTMS_STATUS_CHAR_UUID,
  FtmsStatusEvent,
  IndoorBikeData,
  CyclingPowerMeasurement,
} from './bleFtmsProtocol';
import {
  IRT_ADMIN_CMD_CHAR_UUID,
  IRT_ADMIN_EVT_CHAR_UUID,
  IRT_ADMIN_SERVICE_UUID,
  IRT_ADMIN_STATUS,
  IrtAdminEvent,
  encodeAdminEvent,
} from './bleIrtAdminProtocol';
import {
  BleGattLogEntry,
  RawAdminStreamPacket,
  WebBluetoothFtmsClient,
  isExpectedDfuDisconnectError,
  isWebBluetoothFtmsSupported,
} from './webBluetoothFtms';
import {
  AntPage,
  decodeAntChannelsFromSettings,
  decodeFecIrtSettings,
  decodeFecMagCal,
  encodeFecWriteAntChannels,
  encodeFecWriteMagnetType,
} from '../ant/irtProtocol';

function toDataView(bytes: number[] | Uint8Array): DataView {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}

class MockCharacteristic extends EventTarget {
  readonly uuid: string;
  value: DataView | null = null;
  notificationsStarted = false;
  writes: Uint8Array[] = [];
  onStartNotifications?: () => void;
  onWrite?: (payload: Uint8Array) => Promise<void> | void;
  readValueImpl?: () => Promise<DataView>;
  useLegacyWriteOnly = false;

  constructor(uuid: number | string) {
    super();
    this.uuid = typeof uuid === 'number' ? `0000${uuid.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb` : uuid;
  }

  async readValue(): Promise<DataView> {
    if (this.readValueImpl) {
      this.value = await this.readValueImpl();
      return this.value;
    }
    if (!this.value) {
      throw new Error(`No mock value for ${this.uuid}`);
    }
    return this.value;
  }

  async startNotifications(): Promise<this> {
    this.notificationsStarted = true;
    this.onStartNotifications?.();
    return this;
  }

  async stopNotifications(): Promise<this> {
    this.notificationsStarted = false;
    return this;
  }

  writeValueWithResponse?: (value: BufferSource) => Promise<void> = async (value: BufferSource) => {
    await this.handleWrite(value);
  };

  async writeValue(value: BufferSource): Promise<void> {
    await this.handleWrite(value);
  }

  private async handleWrite(value: BufferSource): Promise<void> {
    const view = ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value);
    const copy = new Uint8Array(view);
    this.writes.push(copy);
    if (this.onWrite) {
      await this.onWrite(copy);
    }
  }

  emitValue(bytes: number[] | Uint8Array): void {
    this.value = toDataView(bytes);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }

  getListenerCount(): number {
    // Utility verified indirectly by dispatching events in tests
    return 0;
  }
}

class MockService {
  private readonly chars = new Map<string, MockCharacteristic>();

  addChar(uuid: number | string, char: MockCharacteristic): void {
    this.chars.set(String(uuid).toLowerCase(), char);
  }

  async getCharacteristic(uuid: BluetoothCharacteristicUUID): Promise<BluetoothRemoteGATTCharacteristic> {
    const key = String(uuid).toLowerCase();
    const found = this.chars.get(key);
    if (!found) {
      throw new Error(`Characteristic ${String(uuid)} not found`);
    }
    return found as unknown as BluetoothRemoteGATTCharacteristic;
  }
}

class MockDevice extends EventTarget {
  readonly id = 'mock-emotion-1';
  readonly name: string;
  private readonly services = new Map<string, MockService>();
  disconnectCalls = 0;

  readonly gatt: {
    connected: boolean;
    connect: () => Promise<BluetoothRemoteGATTServer>;
    disconnect: () => void;
    getPrimaryService: (uuid: BluetoothServiceUUID) => Promise<BluetoothRemoteGATTService>;
  };

  constructor(name = 'E-Motion') {
    super();
    this.name = name;
    this.gatt = {
      connected: false,
      connect: async () => {
        this.gatt.connected = true;
        return this.gatt as unknown as BluetoothRemoteGATTServer;
      },
      disconnect: () => {
        this.disconnectCalls += 1;
        this.gatt.connected = false;
      },
      getPrimaryService: async (uuid: BluetoothServiceUUID) => {
        const key = String(uuid).toLowerCase();
        const svc = this.services.get(key);
        if (!svc) {
          throw new Error(`Service ${String(uuid)} not found`);
        }
        return svc as unknown as BluetoothRemoteGATTService;
      },
    };
  }

  addService(uuid: number | string, svc: MockService): void {
    this.services.set(String(uuid).toLowerCase(), svc);
  }

  simulateUnexpectedDisconnect(): void {
    this.gatt.connected = false;
    this.dispatchEvent(new Event('gattserverdisconnected'));
  }
}

interface MockRollerFixture {
  device: MockDevice;
  bluetooth: Bluetooth;
  requestDeviceSpy: ReturnType<typeof vi.fn>;
  ctrlChar: MockCharacteristic;
  statusChar: MockCharacteristic;
  ibdChar: MockCharacteristic;
  cpsChar: MockCharacteristic;
  adminCmdChar: MockCharacteristic;
  adminEvtChar: MockCharacteristic;
  subscribeOrder: string[];
}

function createEmotionV220Fixture(options?: {
  includeFtms?: boolean;
  includeCps?: boolean;
  includeAdmin?: boolean;
  spinDownFeatureBit?: boolean;
  autoRespondControl?: boolean;
  failDisSerial?: boolean;
  legacyWriteOnly?: boolean;
}): MockRollerFixture {
  const includeFtms = options?.includeFtms ?? true;
  const includeCps = options?.includeCps ?? true;
  const includeAdmin = options?.includeAdmin ?? false;
  const autoRespondControl = options?.autoRespondControl ?? true;
  const subscribeOrder: string[] = [];

  const device = new MockDevice('E-Motion');

  // DIS 0x180A
  const dis = new MockService();
  const enc = new TextEncoder();
  const mfg = new MockCharacteristic(DIS_MANUFACTURER_NAME_CHAR_UUID);
  mfg.value = toDataView(enc.encode('Inside Ride'));
  const model = new MockCharacteristic(DIS_MODEL_NUMBER_CHAR_UUID);
  model.value = toDataView([0x48, 0x52]); // 0x5248
  const serial = new MockCharacteristic(DIS_SERIAL_NUMBER_CHAR_UUID);
  if (options?.failDisSerial) {
    serial.readValueImpl = async () => {
      throw new Error('GATT read failed');
    };
  } else {
    serial.value = toDataView([0x78, 0x56, 0x34, 0x12]); // 305419896
  }
  const hw = new MockCharacteristic(DIS_HARDWARE_REV_CHAR_UUID);
  hw.value = toDataView([0x03]);
  const fw = new MockCharacteristic(DIS_FIRMWARE_REV_CHAR_UUID);
  fw.value = toDataView(enc.encode('2.2.0'));

  dis.addChar(DIS_MANUFACTURER_NAME_CHAR_UUID, mfg);
  dis.addChar(DIS_MODEL_NUMBER_CHAR_UUID, model);
  dis.addChar(DIS_SERIAL_NUMBER_CHAR_UUID, serial);
  dis.addChar(DIS_HARDWARE_REV_CHAR_UUID, hw);
  dis.addChar(DIS_FIRMWARE_REV_CHAR_UUID, fw);
  device.addService(DIS_SERVICE_UUID, dis);

  // FTMS 0x1826
  const ctrlChar = new MockCharacteristic(FTMS_CONTROL_POINT_CHAR_UUID);
  const statusChar = new MockCharacteristic(FTMS_STATUS_CHAR_UUID);
  const ibdChar = new MockCharacteristic(FTMS_INDOOR_BIKE_DATA_CHAR_UUID);

  if (options?.legacyWriteOnly) {
    ctrlChar.writeValueWithResponse = undefined;
  }

  ctrlChar.onStartNotifications = () => subscribeOrder.push('0x2AD9');
  statusChar.onStartNotifications = () => subscribeOrder.push('0x2ADA');
  ibdChar.onStartNotifications = () => subscribeOrder.push('0x2AD2');

  if (autoRespondControl) {
    ctrlChar.onWrite = (payload) => {
      queueMicrotask(() => {
        ctrlChar.emitValue([0x80, payload[0], FTMS_RESULT.SUCCESS]);
      });
    };
  }

  if (includeFtms) {
    const ftms = new MockService();
    const featChar = new MockCharacteristic(FTMS_FEATURE_CHAR_UUID);
    featChar.value = toDataView([
      0x80,
      0x40,
      0x00,
      0x00,
      0x0c,
      options?.spinDownFeatureBit ? 0xe0 : 0x60,
      0x00,
      0x00,
    ]);
    const resRangeChar = new MockCharacteristic(FTMS_RESISTANCE_RANGE_CHAR_UUID);
    resRangeChar.value = toDataView([0x00, 0x00, 0x64, 0x00, 0x01, 0x00]);
    const pwrRangeChar = new MockCharacteristic(FTMS_POWER_RANGE_CHAR_UUID);
    pwrRangeChar.value = toDataView([0x00, 0x00, 0xd0, 0x07, 0x01, 0x00]);

    ftms.addChar(FTMS_FEATURE_CHAR_UUID, featChar);
    ftms.addChar(FTMS_RESISTANCE_RANGE_CHAR_UUID, resRangeChar);
    ftms.addChar(FTMS_POWER_RANGE_CHAR_UUID, pwrRangeChar);
    ftms.addChar(FTMS_CONTROL_POINT_CHAR_UUID, ctrlChar);
    ftms.addChar(FTMS_STATUS_CHAR_UUID, statusChar);
    ftms.addChar(FTMS_INDOOR_BIKE_DATA_CHAR_UUID, ibdChar);
    device.addService(FTMS_SERVICE_UUID, ftms);
  }

  // CPS 0x1818
  const cpsChar = new MockCharacteristic(CPS_MEASUREMENT_CHAR_UUID);
  cpsChar.onStartNotifications = () => subscribeOrder.push('0x2A63');
  if (includeCps) {
    const cps = new MockService();
    cps.addChar(CPS_MEASUREMENT_CHAR_UUID, cpsChar);
    device.addService(CPS_SERVICE_UUID, cps);
  }

  // IRT Admin Service (e8990001-...)
  const adminCmdChar = new MockCharacteristic(IRT_ADMIN_CMD_CHAR_UUID);
  const adminEvtChar = new MockCharacteristic(IRT_ADMIN_EVT_CHAR_UUID);
  adminEvtChar.onStartNotifications = () => subscribeOrder.push('admin-0x0003');
  if (includeAdmin) {
    const admin = new MockService();
    admin.addChar(IRT_ADMIN_CMD_CHAR_UUID, adminCmdChar);
    admin.addChar(IRT_ADMIN_EVT_CHAR_UUID, adminEvtChar);
    device.addService(IRT_ADMIN_SERVICE_UUID, admin);
  }

  const requestDeviceSpy = vi.fn(async () => device as unknown as BluetoothDevice);
  const bluetooth = { requestDevice: requestDeviceSpy } as unknown as Bluetooth;

  return {
    device,
    bluetooth,
    requestDeviceSpy,
    ctrlChar,
    statusChar,
    ibdChar,
    cpsChar,
    adminCmdChar,
    adminEvtChar,
    subscribeOrder,
  };
}

describe('WebBluetoothFtmsClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports Web Bluetooth support safely in Node/Vitest environment', () => {
    expect(typeof isWebBluetoothFtmsSupported()).toBe('boolean');
  });

  it('connects to e-Motion v2.2.0 with exact filters, DIS reads, subscription order, and Request Control', async () => {
    const fixture = createEmotionV220Fixture({ failDisSerial: true });
    const controlChanges: boolean[] = [];
    const logs: BleGattLogEntry[] = [];

    const client = new WebBluetoothFtmsClient(
      {
        onControlChange: (v) => controlChanges.push(v),
        onGattLog: (entry) => logs.push(entry),
      },
      { bluetooth: fixture.bluetooth },
    );

    const snapshot = await client.connect();

    expect(fixture.requestDeviceSpy).toHaveBeenCalledWith({
      filters: [{ services: [FTMS_SERVICE_UUID] }, { namePrefix: 'E-Motion' }],
      optionalServices: [
        FTMS_SERVICE_UUID,
        CPS_SERVICE_UUID,
        DIS_SERVICE_UUID,
        IRT_ADMIN_SERVICE_UUID,
      ],
    });
    // Exact subscription ordering: 0x2AD9 FIRST, then 0x2ADA, then 0x2AD2
    expect(fixture.subscribeOrder).toEqual(['0x2AD9', '0x2ADA', '0x2AD2']);
    expect(fixture.ctrlChar.writes).toEqual([new Uint8Array([0x00])]);

    expect(snapshot.deviceName).toBe('E-Motion');
    expect(client.connected).toBe(true);
    expect(client.isConnected).toBe(true);
    expect(snapshot.ftmsSupported).toBe(true);
    expect(snapshot.cpsSupported).toBe(false);
    expect(snapshot.adminSupported).toBe(false);
    expect(client.adminSupported).toBe(false);
    expect(snapshot.hasControl).toBe(true);
    expect(snapshot.disInfo).toEqual({
      manufacturerName: 'Inside Ride',
      modelNumber: 0x5248,
      modelNumberText: '0x5248',
      hwRevision: 3,
      hwRevisionText: '3',
      fwRevision: '2.2.0',
    });
    expect(snapshot.resistanceRange).toEqual({ min: 0, max: 100, increment: 1 });
    expect(snapshot.powerRange).toEqual({ minW: 0, maxW: 2000, incrementW: 1 });
    expect(snapshot.features?.powerTargetSupported).toBe(true);
    expect(controlChanges).toEqual([true]);
    expect(logs.some((l) => l.direction === 'READ' && l.charUuid === '0x2ACC')).toBe(true);
    expect(logs.some((l) => l.direction === 'TX' && l.charUuid === '0x2AD9')).toBe(true);
    expect(logs.some((l) => l.direction === 'INDICATE' && l.charUuid === '0x2AD9')).toBe(true);

    await client.disconnect();
  });

  it('falls back to CPS 0x1818 read-only mode when FTMS 0x1826 is absent', async () => {
    const fixture = createEmotionV220Fixture({ includeFtms: false, includeCps: true });
    const receivedCps: Array<{ data: CyclingPowerMeasurement; raw: Uint8Array }> = [];

    const client = new WebBluetoothFtmsClient(
      {
        onCyclingPower: (data, raw) => receivedCps.push({ data, raw }),
      },
      { bluetooth: fixture.bluetooth },
    );

    const snapshot = await client.connect();
    expect(snapshot.ftmsSupported).toBe(false);
    expect(snapshot.cpsSupported).toBe(true);
    expect(snapshot.hasControl).toBe(false);
    expect(fixture.subscribeOrder).toEqual(['0x2A63']);

    // Emit CPS measurement and verify fresh copy
    const src = new Uint8Array([0x10, 0x00, 0xfa, 0x00, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x08]);
    fixture.cpsChar.emitValue(src);
    src.fill(0);

    expect(receivedCps).toHaveLength(1);
    expect(receivedCps[0].data).toEqual({
      flags: 0x0010,
      instantPowerW: 250,
      cumulativeWheelRevs: 10,
      lastWheelEventTime2048: 2048,
    });
    expect(receivedCps[0].raw[2]).toBe(0xfa);

    await expect(client.setTargetPower(200)).rejects.toThrow(/not available/i);
    await client.disconnect();
  });

  it('disconnects cleanly and throws when neither FTMS nor CPS exists', async () => {
    const fixture = createEmotionV220Fixture({ includeFtms: false, includeCps: false });
    const client = new WebBluetoothFtmsClient({}, { bluetooth: fixture.bluetooth });

    await expect(client.connect()).rejects.toThrow(/0x1826.*0x1818/);
    expect(fixture.device.disconnectCalls).toBe(1);
    expect(client.isConnected).toBe(false);
  });

  it('serializes concurrent 0x2AD9 Control Point commands in strict FIFO order awaiting each indication', async () => {
    const fixture = createEmotionV220Fixture({ autoRespondControl: false });
    const pendingResponders: Array<() => void> = [];

    fixture.ctrlChar.onWrite = (payload) => {
      pendingResponders.push(() => {
        fixture.ctrlChar.emitValue([0x80, payload[0], FTMS_RESULT.SUCCESS]);
      });
    };

    const client = new WebBluetoothFtmsClient({}, { bluetooth: fixture.bluetooth });

    const connectPromise = client.connect();
    // Flush microtasks until Request Control (0x00) write is issued
    await vi.waitFor(() => expect(pendingResponders.length).toBe(1));
    pendingResponders.shift()!();
    await connectPromise;

    // Issue 3 concurrent control commands
    const p1 = client.setTargetPower(250);
    const p2 = client.setTargetResistance(50);
    const p3 = client.setSimulationParams({
      windSpeedMps: 1.5,
      gradePct: 5.5,
      crr: 0.004,
      cw: 0.51,
    });

    // Only command #1 should have been written so far (index 1 after 0x00)
    await vi.waitFor(() => expect(fixture.ctrlChar.writes.length).toBe(2));
    expect(fixture.ctrlChar.writes[1]).toEqual(new Uint8Array([0x05, 0xfa, 0x00]));
    expect(pendingResponders.length).toBe(1);

    // Complete command #1 -> command #2 writes
    pendingResponders.shift()!();
    const r1 = await p1;
    expect(r1.success).toBe(true);

    await vi.waitFor(() => expect(fixture.ctrlChar.writes.length).toBe(3));
    expect(fixture.ctrlChar.writes[2]).toEqual(new Uint8Array([0x04, 0x32]));

    // Complete command #2 -> command #3 writes
    pendingResponders.shift()!();
    const r2 = await p2;
    expect(r2.success).toBe(true);

    await vi.waitFor(() => expect(fixture.ctrlChar.writes.length).toBe(4));
    expect(fixture.ctrlChar.writes[3]).toEqual(
      new Uint8Array([0x11, 0xdc, 0x05, 0x26, 0x02, 0x28, 0x33]),
    );

    // Complete command #3
    pendingResponders.shift()!();
    const r3 = await p3;
    expect(r3.success).toBe(true);

    await client.disconnect();
  });

  it('falls back to deprecated writeValue when writeValueWithResponse is unavailable', async () => {
    const fixture = createEmotionV220Fixture({ legacyWriteOnly: true });
    const client = new WebBluetoothFtmsClient({}, { bluetooth: fixture.bluetooth });
    await client.connect();

    await client.setWheelCircumference(2096);
    expect(fixture.ctrlChar.writes[1]).toEqual(new Uint8Array([0x12, 0xe0, 0x51]));
    await client.disconnect();
  });

  it('surfaces FTMS 0x05 / 0x04 / 0x03 / 0x02 error codes and updates hasControl on 0x05 & Reset', async () => {
    const fixture = createEmotionV220Fixture({ autoRespondControl: false });
    let nextResult: number = FTMS_RESULT.SUCCESS;
    fixture.ctrlChar.onWrite = (payload) => {
      const code = nextResult;
      queueMicrotask(() => {
        fixture.ctrlChar.emitValue([0x80, payload[0], code]);
      });
    };

    const controlChanges: boolean[] = [];
    const client = new WebBluetoothFtmsClient(
      { onControlChange: (v) => controlChanges.push(v) },
      { bluetooth: fixture.bluetooth },
    );

    await client.connect();
    expect(client.hasControl).toBe(true);

    // 0x04 Operation Failed (calibration active via ANT+)
    nextResult = FTMS_RESULT.OPERATION_FAILED;
    await expect(client.setTargetPower(200)).rejects.toThrow(/Operation Failed.*calibration/i);
    expect(client.hasControl).toBe(true);

    // 0x05 Control Not Permitted revokes hasControl
    nextResult = FTMS_RESULT.CONTROL_NOT_PERMITTED;
    await expect(client.setTargetPower(200)).rejects.toThrow(/Control Not Permitted/i);
    expect(client.hasControl).toBe(false);

    // Low-level sendControlPoint returns FtmsControlResponse without throwing
    nextResult = FTMS_RESULT.OP_CODE_NOT_SUPPORTED;
    const rawRsp = await client.sendControlPoint(new Uint8Array([0x13, 0x01]));
    expect(rawRsp.success).toBe(false);
    expect(rawRsp.resultCode).toBe(FTMS_RESULT.OP_CODE_NOT_SUPPORTED);

    // Re-request control succeeds, then Reset revokes control
    nextResult = FTMS_RESULT.SUCCESS;
    await client.requestControl();
    expect(client.hasControl).toBe(true);
    await client.reset();
    expect(client.hasControl).toBe(false);

    expect(controlChanges).toEqual([true, false, true, false]);
    await client.disconnect();
  });

  it('times out hung control commands and proceeds to drain subsequent queued commands', async () => {
    vi.useFakeTimers();
    const fixture = createEmotionV220Fixture({ autoRespondControl: false });
    let callCount = 0;
    fixture.ctrlChar.onWrite = (payload) => {
      callCount += 1;
      // Respond to 0x00 (call 1) and 3rd command (call 3), drop 2nd command (call 2)
      if (callCount === 1 || callCount === 3) {
        queueMicrotask(() => {
          fixture.ctrlChar.emitValue([0x80, payload[0], FTMS_RESULT.SUCCESS]);
        });
      }
    };

    const client = new WebBluetoothFtmsClient(
      {},
      { bluetooth: fixture.bluetooth, commandTimeoutMs: 500 },
    );

    await client.connect();

    const pHung = client.setTargetPower(180);
    const pFollowUp = client.startOrResume();

    const hungExpectation = expect(pHung).rejects.toThrow(/timed out after 500 ms/);
    await vi.advanceTimersByTimeAsync(500);
    await hungExpectation;

    const rFollowUp = await pFollowUp;
    expect(rFollowUp.success).toBe(true);
    await client.disconnect();
  });

  it('handles 0x2AD2 data and 0x2ADA status notifications including Control Permission Lost & copied buffers', async () => {
    const fixture = createEmotionV220Fixture();
    const ibdEvents: Array<{ data: IndoorBikeData; raw: Uint8Array }> = [];
    const statusEvents: Array<{ status: FtmsStatusEvent; raw: Uint8Array }> = [];
    const controlChanges: boolean[] = [];

    const client = new WebBluetoothFtmsClient(
      {
        onIndoorBikeData: (data, raw) => ibdEvents.push({ data, raw }),
        onStatus: (status, raw) => statusEvents.push({ status, raw }),
        onControlChange: (v) => controlChanges.push(v),
      },
      { bluetooth: fixture.bluetooth },
    );

    await client.connect();

    // Emit GV-5 Indoor Bike Data and mutate original buffer to confirm fresh copy
    const ibdBuf = new Uint8Array([0x60, 0x00, 0x10, 0x0e, 0x32, 0x00, 0xfa, 0x00]);
    fixture.ibdChar.emitValue(ibdBuf);
    ibdBuf.fill(0xff);

    expect(ibdEvents).toHaveLength(1);
    expect(ibdEvents[0].data.instantPowerW).toBe(250);
    expect(ibdEvents[0].data.speedMps).toBeCloseTo(10.0, 5);
    expect(ibdEvents[0].data.resistancePct).toBe(50);
    expect(ibdEvents[0].raw).toEqual(
      new Uint8Array([0x60, 0x00, 0x10, 0x0e, 0x32, 0x00, 0xfa, 0x00]),
    );

    // Remote ANT+ target power change + Control Permission Lost
    fixture.statusChar.emitValue([0x08, 0xc8, 0x00]);
    fixture.statusChar.emitValue([0xff]);

    expect(statusEvents).toHaveLength(2);
    expect(statusEvents[0].status).toEqual({
      kind: 'target_power_changed',
      opCode: 0x08,
      targetPowerW: 200,
    });
    expect(statusEvents[1].status).toEqual({
      kind: 'control_permission_lost',
      opCode: 0xff,
    });
    expect(client.hasControl).toBe(false);
    expect(controlChanges).toEqual([true, false]);

    await client.disconnect();
  });

  it('cleans up listeners, rejects pending commands, and invokes onDisconnect on unexpected disconnect', async () => {
    const fixture = createEmotionV220Fixture({ autoRespondControl: false });
    let respondedConnect = false;
    fixture.ctrlChar.onWrite = (payload) => {
      if (!respondedConnect) {
        respondedConnect = true;
        queueMicrotask(() => {
          fixture.ctrlChar.emitValue([0x80, payload[0], FTMS_RESULT.SUCCESS]);
        });
      }
      // Leave subsequent commands pending until disconnect
    };

    const onDisconnect = vi.fn();
    const onIndoorBikeData = vi.fn();
    const onControlChange = vi.fn();

    const client = new WebBluetoothFtmsClient(
      { onDisconnect, onIndoorBikeData, onControlChange },
      { bluetooth: fixture.bluetooth },
    );

    await client.connect();
    const pending1 = client.setTargetPower(200);
    const pending2 = client.stopOrPause('pause');

    fixture.device.simulateUnexpectedDisconnect();

    await expect(pending1).rejects.toThrow(/disconnected/i);
    await expect(pending2).rejects.toThrow(/disconnected/i);
    expect(client.isConnected).toBe(false);
    expect(client.hasControl).toBe(false);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onControlChange).toHaveBeenLastCalledWith(false);

    // Further notifications must not invoke callbacks (listeners removed)
    fixture.ibdChar.emitValue([0x60, 0x00, 0x10, 0x0e, 0x32, 0x00, 0xfa, 0x00]);
    expect(onIndoorBikeData).not.toHaveBeenCalled();

    // Calling disconnect() again is safe & idempotent
    await expect(client.disconnect()).resolves.toBeUndefined();
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it('aborts cleanly and disconnects GATT when disconnect() is called while device.gatt.connect() is pending', async () => {
    const fixture = createEmotionV220Fixture();
    let resolveGattConnect!: (server: BluetoothRemoteGATTServer) => void;
    const gattConnectStarted = new Promise<void>((resolve) => {
      fixture.device.gatt.connect = () => {
        resolve();
        return new Promise<BluetoothRemoteGATTServer>((res) => {
          resolveGattConnect = res;
        });
      };
    });

    const onDisconnect = vi.fn();
    const client = new WebBluetoothFtmsClient({ onDisconnect }, { bluetooth: fixture.bluetooth });

    const connectPromise = client.connect();
    await gattConnectStarted;

    // User disconnects / switches transport while GATT connect is still pending
    await client.disconnect();
    expect(fixture.device.disconnectCalls).toBe(0);

    // Underlying GATT connect later resolves
    fixture.device.gatt.connected = true;
    resolveGattConnect(fixture.device.gatt as unknown as BluetoothRemoteGATTServer);

    await expect(connectPromise).rejects.toThrow('BLE connection aborted');
    expect(fixture.device.disconnectCalls).toBe(1);
    expect(fixture.device.gatt.connected).toBe(false);
    expect(client.connected).toBe(false);
    expect(onDisconnect).not.toHaveBeenCalled();

    // Ensure gattserverdisconnected listener was removed so later events are ignored
    fixture.device.simulateUnexpectedDisconnect();
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it('aborts cleanly and disconnects GATT when disconnect() is called while requestDevice() is pending', async () => {
    const fixture = createEmotionV220Fixture();
    let resolveRequestDevice!: (dev: BluetoothDevice) => void;
    const requestDeviceSpy = vi.fn(
      () =>
        new Promise<BluetoothDevice>((res) => {
          resolveRequestDevice = res;
        }),
    );
    const bluetooth = { requestDevice: requestDeviceSpy } as unknown as Bluetooth;

    const client = new WebBluetoothFtmsClient({}, { bluetooth });
    const connectPromise = client.connect();

    await vi.waitFor(() => expect(requestDeviceSpy).toHaveBeenCalledTimes(1));
    await client.disconnect();

    resolveRequestDevice(fixture.device as unknown as BluetoothDevice);

    await expect(connectPromise).rejects.toThrow('BLE connection aborted');
    expect(fixture.device.disconnectCalls).toBe(1);
    expect(client.connected).toBe(false);
  });

  it('aborts cleanly and removes listeners when disconnect() is called during FTMS control handshake', async () => {
    const fixture = createEmotionV220Fixture({ autoRespondControl: false });
    const onIndoorBikeData = vi.fn();
    const client = new WebBluetoothFtmsClient(
      { onIndoorBikeData },
      { bluetooth: fixture.bluetooth },
    );

    const connectPromise = client.connect();
    await vi.waitFor(() => expect(fixture.ctrlChar.writes.length).toBe(1));

    await client.disconnect();

    await expect(connectPromise).rejects.toThrow('BLE connection aborted');
    expect(fixture.device.disconnectCalls).toBeGreaterThanOrEqual(1);
    expect(fixture.device.gatt.connected).toBe(false);
    expect(client.connected).toBe(false);

    fixture.ibdChar.emitValue([0x60, 0x00, 0x10, 0x0e, 0x32, 0x00, 0xfa, 0x00]);
    expect(onIndoorBikeData).not.toHaveBeenCalled();
  });

  it('uses sint16 format for setTargetResistance when 0x2AD6 range has max > 255 or min < 0', async () => {
    // Third-party trainer with range 0..1000
    const fixtureHigh = createEmotionV220Fixture();
    const ftmsHigh = (await fixtureHigh.device.gatt.getPrimaryService(FTMS_SERVICE_UUID)) as unknown as MockService;
    const highRangeChar = (await ftmsHigh.getCharacteristic(FTMS_RESISTANCE_RANGE_CHAR_UUID)) as unknown as MockCharacteristic;
    // min=0 (0x0000), max=1000 (0x03E8), inc=1 (0x0001)
    highRangeChar.value = toDataView([0x00, 0x00, 0xe8, 0x03, 0x01, 0x00]);

    const clientHigh = new WebBluetoothFtmsClient({}, { bluetooth: fixtureHigh.bluetooth });
    await clientHigh.connect();
    await clientHigh.setTargetResistance(500);
    // 3-byte sint16 LE: [0x04, 0xF4, 0x01]
    expect(fixtureHigh.ctrlChar.writes[1]).toEqual(new Uint8Array([0x04, 0xf4, 0x01]));
    await clientHigh.disconnect();

    // Third-party trainer with negative min (-100..100)
    const fixtureNeg = createEmotionV220Fixture();
    const ftmsNeg = (await fixtureNeg.device.gatt.getPrimaryService(FTMS_SERVICE_UUID)) as unknown as MockService;
    const negRangeChar = (await ftmsNeg.getCharacteristic(FTMS_RESISTANCE_RANGE_CHAR_UUID)) as unknown as MockCharacteristic;
    // min=-100 (0xFF9C), max=100 (0x0064), inc=1 (0x0001)
    negRangeChar.value = toDataView([0x9c, 0xff, 0x64, 0x00, 0x01, 0x00]);

    const clientNeg = new WebBluetoothFtmsClient({}, { bluetooth: fixtureNeg.bluetooth });
    await clientNeg.connect();
    await clientNeg.setTargetResistance(-50);
    // 3-byte sint16 LE: -50 = 0xFFCE -> [0x04, 0xCE, 0xFF]
    expect(fixtureNeg.ctrlChar.writes[1]).toEqual(new Uint8Array([0x04, 0xce, 0xff]));
    await clientNeg.disconnect();
  });

  it('Phase 10C: executes FTMS Op 0x13 spin-down start (7B response), Op 0x14 status, and ignore abort', async () => {
    const fixture = createEmotionV220Fixture({
      spinDownFeatureBit: true,
      autoRespondControl: false,
    });
    const statuses: FtmsStatusEvent[] = [];
    fixture.ctrlChar.onWrite = (payload) => {
      queueMicrotask(() => {
        if (payload[0] === 0x13 && payload[1] === 0x01) {
          fixture.ctrlChar.emitValue([0x80, 0x13, 0x01, 0x05, 0x0f, 0x6d, 0x10]);
          fixture.statusChar.emitValue([0x14, 0x01]);
        } else {
          fixture.ctrlChar.emitValue([0x80, payload[0], FTMS_RESULT.SUCCESS]);
          if (payload[0] === 0x13 && payload[1] === 0x02) {
            fixture.statusChar.emitValue([0x14, 0x03]);
          }
        }
      });
    };

    const client = new WebBluetoothFtmsClient(
      { onStatus: (s) => statuses.push(s) },
      { bluetooth: fixture.bluetooth },
    );
    const snap = await client.connect();
    expect(snap.features?.spinDownSupported).toBe(true);
    expect(snap.adminSupported).toBe(false);

    const startRsp = await client.startSpinDown();
    expect(startRsp.success).toBe(true);
    expect(startRsp.targetSpeedLowKmh).toBe(38.45);
    expect(startRsp.targetSpeedHighKmh).toBe(42.05);
    expect(fixture.ctrlChar.writes[1]).toEqual(new Uint8Array([0x13, 0x01]));

    fixture.statusChar.emitValue([0x14, 0x04]);
    await client.abortSpinDown();
    expect(fixture.ctrlChar.writes[2]).toEqual(new Uint8Array([0x13, 0x02]));

    expect(statuses.map((s) => (s.kind === 'spin_down_status' ? s.status : s.kind))).toEqual([
      'requested',
      'stop_pedaling',
      'error',
    ]);
    await client.disconnect();
  });

  it('Phase 10D: discovers Admin Service, serializes 0x0002 FIFO, matches 0x46 byte 6, and forwards stream events', async () => {
    const fixture = createEmotionV220Fixture({ includeAdmin: true, spinDownFeatureBit: true });
    const receivedEvents: IrtAdminEvent[] = [];
    const logs: BleGattLogEntry[] = [];
    let seq = 0;

    // Emit unsolicited 0xF4 automatically on CCCD enable
    const origStart = fixture.adminEvtChar.onStartNotifications;
    fixture.adminEvtChar.onStartNotifications = () => {
      origStart?.();
      queueMicrotask(() => {
        fixture.adminEvtChar.emitValue(
          encodeAdminEvent(
            IRT_ADMIN_STATUS.DATA_PAGE,
            seq++,
            new Uint8Array([0xf4, 0x02, 0x04, 0x00, 0x00, 0x00, 0x00, 0x05]),
          ),
        );
      });
    };

    const pendingResponders: Array<() => void> = [];
    fixture.adminCmdChar.onWrite = (payload) => {
      pendingResponders.push(() => {
        if (payload[0] === 0x46) {
          // Send an unrelated 0xF1 stream packet first to prove byte-6 matching ignores it
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(
              IRT_ADMIN_STATUS.DATA_PAGE,
              seq++,
              new Uint8Array([0xf1, 0xd0, 0x07, 0x00, 0x40, 0x01, 0x00, 0x1e]),
            ),
          );
          const reqPage = payload[6];
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(
              IRT_ADMIN_STATUS.DATA_PAGE,
              seq++,
              new Uint8Array([reqPage, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]),
            ),
          );
        } else {
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(IRT_ADMIN_STATUS.ACK_OK, seq++, payload),
          );
        }
      });
    };

    const client = new WebBluetoothFtmsClient(
      {
        onAdminEvent: (evt) => receivedEvents.push(evt),
        onGattLog: (entry) => logs.push(entry),
      },
      { bluetooth: fixture.bluetooth },
    );

    const snap = await client.connect();
    expect(snap.adminSupported).toBe(true);
    expect(client.adminSupported).toBe(true);
    expect(fixture.subscribeOrder).toEqual(['0x2AD9', '0x2ADA', '0x2AD2', 'admin-0x0003']);
    await vi.waitFor(() => expect(receivedEvents.some((e) => e.pageId === 0xf4)).toBe(true));

    // Queue two concurrent Admin commands and verify strict FIFO ordering
    const pReq = client.requestAdminPage(0xf2);
    const pBlink = client.sendAdminPage(
      new Uint8Array([0xf0, 0x66, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    );

    await vi.waitFor(() => expect(fixture.adminCmdChar.writes.length).toBe(1));
    expect(fixture.adminCmdChar.writes[0][0]).toBe(0x46);
    expect(fixture.adminCmdChar.writes[0][6]).toBe(0xf2);
    expect(pendingResponders).toHaveLength(1);

    pendingResponders.shift()!();
    const rReq = await pReq;
    expect(rReq.status).toBe(IRT_ADMIN_STATUS.DATA_PAGE);
    expect(rReq.pageId).toBe(0xf2);

    await vi.waitFor(() => expect(fixture.adminCmdChar.writes.length).toBe(2));
    expect(fixture.adminCmdChar.writes[1][0]).toBe(0xf0);
    expect(fixture.adminCmdChar.writes[1][1]).toBe(0x66);
    pendingResponders.shift()!();
    const rBlink = await pBlink;
    expect(rBlink.status).toBe(IRT_ADMIN_STATUS.ACK_OK);

    expect(receivedEvents.some((e) => e.pageId === 0xf1)).toBe(true);
    expect(logs.some((l) => l.charUuid === IRT_ADMIN_CMD_CHAR_UUID && l.direction === 'TX')).toBe(
      true,
    );
    expect(
      logs.some((l) => l.charUuid === IRT_ADMIN_EVT_CHAR_UUID && l.direction === 'NOTIFY'),
    ).toBe(true);

    await client.disconnect();
  });

  it('Phase 10D: rejects ERR_BUSY_CALIBRATING and tolerates immediate disconnect on 0xF0:0x64 DFU', async () => {
    const fixture = createEmotionV220Fixture({ includeAdmin: true });
    fixture.adminCmdChar.onWrite = (payload) => {
      if (payload[0] === 0xf0 && payload[1] === 0x61) {
        queueMicrotask(() => {
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING, 1, payload),
          );
        });
      } else if (payload[0] === 0xf0 && payload[1] === 0x64) {
        // Simulate immediate reboot disconnect before ACK_OK notification arrives
        queueMicrotask(() => {
          fixture.device.simulateUnexpectedDisconnect();
        });
      }
    };

    const onDisconnect = vi.fn();
    const client = new WebBluetoothFtmsClient({ onDisconnect }, { bluetooth: fixture.bluetooth });
    await client.connect();

    await expect(
      client.sendAdminPage(new Uint8Array([0xf0, 0x61, 0xff, 0xd0, 0x07, 0xff, 0xff, 0xff])),
    ).rejects.toThrow(/Busy calibrating.*0x04/i);

    const dfuAck = await client.sendAdminPage(
      new Uint8Array([0xf0, 0x64, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    );
    expect(dfuAck.status).toBe(IRT_ADMIN_STATUS.ACK_OK);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(client.isConnected).toBe(false);
  });

  it('Phase 10D: restricts tolerateDisconnect synthetic ACK_OK to disconnect errors and unexpected disconnects', async () => {
    expect(isExpectedDfuDisconnectError(new DOMException('GATT gone', 'NetworkError'))).toBe(true);
    expect(isExpectedDfuDisconnectError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isExpectedDfuDisconnectError(new Error('GATT Server is disconnected'))).toBe(true);
    expect(isExpectedDfuDisconnectError(new DOMException('Nope', 'NotSupportedError'))).toBe(false);
    expect(isExpectedDfuDisconnectError(new DOMException('Blocked', 'SecurityError'))).toBe(false);
    expect(isExpectedDfuDisconnectError(new Error('Permission denied'))).toBe(false);
    expect(isExpectedDfuDisconnectError(new RangeError('bad len'))).toBe(false);
    expect(isExpectedDfuDisconnectError(new TypeError('bad type'))).toBe(false);

    // 1. NotSupportedError during 0xF0:0x64 write MUST reject, not synthesize ACK_OK
    const fixtureErr = createEmotionV220Fixture({ includeAdmin: true });
    fixtureErr.adminCmdChar.onWrite = async () => {
      throw new DOMException('Write not supported', 'NotSupportedError');
    };
    const clientErr = new WebBluetoothFtmsClient({}, { bluetooth: fixtureErr.bluetooth });
    await clientErr.connect();
    await expect(
      clientErr.sendAdminPage(new Uint8Array([0xf0, 0x64, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])),
    ).rejects.toThrow(/not supported/i);
    await clientErr.disconnect();

    // 2. Explicit user disconnect() while 0xF0:0x64 is pending MUST reject, not synthesize ACK_OK
    const fixtureDisc = createEmotionV220Fixture({ includeAdmin: true });
    fixtureDisc.adminCmdChar.onWrite = () => {
      // Never respond; wait for explicit disconnect()
    };
    const clientDisc = new WebBluetoothFtmsClient({}, { bluetooth: fixtureDisc.bluetooth });
    await clientDisc.connect();
    const pendingDfu = clientDisc.sendAdminPage(
      new Uint8Array([0xf0, 0x64, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    );
    await vi.waitFor(() => expect(fixtureDisc.adminCmdChar.writes.length).toBe(1));
    await clientDisc.disconnect();
    await expect(pendingDfu).rejects.toThrow(/disconnected/i);
  });

  it('Phase 13A: round-trips BLE Admin 0xF0:0x67:0x21 magnetType write + 0xF5 Byte 7 readback and ERR_BUSY_CALIBRATING', async () => {
    const fixture = createEmotionV220Fixture({ includeAdmin: true });
    let storedMagnetType = 0x00;
    let busyCalibrating = false;
    let seq = 0;

    fixture.adminCmdChar.onWrite = (payload) => {
      queueMicrotask(() => {
        if (payload[0] === 0xf0 && payload[1] === 0x67 && payload[2] === 0x21) {
          if (busyCalibrating) {
            fixture.adminEvtChar.emitValue(
              encodeAdminEvent(IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING, seq++, payload),
            );
            return;
          }
          storedMagnetType = payload[3];
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(IRT_ADMIN_STATUS.ACK_OK, seq++, payload),
          );
        } else if (payload[0] === 0x46 && payload[6] === AntPage.IRT_MAG_CAL) {
          const vPkRaw = storedMagnetType === 0x01 ? 8458 : 7195;
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(
              IRT_ADMIN_STATUS.DATA_PAGE,
              seq++,
              new Uint8Array([
                0xf5,
                0x00,
                0x00,
                0x02,
                vPkRaw & 0xff,
                (vPkRaw >> 8) & 0xff,
                0x00,
                storedMagnetType,
              ]),
            ),
          );
        }
      });
    };

    const client = new WebBluetoothFtmsClient({}, { bluetooth: fixture.bluetooth });
    await client.connect();

    const writeRsp = await client.sendAdminPage(encodeFecWriteMagnetType('small'));
    expect(writeRsp.status).toBe(IRT_ADMIN_STATUS.ACK_OK);

    const readRsp = await client.requestAdminPage(AntPage.IRT_MAG_CAL);
    const decoded = decodeFecMagCal(readRsp.page);
    expect(decoded.magnetType).toBe('small');
    expect('vPk0Mps' in decoded).toBe(false);

    busyCalibrating = true;
    await expect(client.sendAdminPage(encodeFecWriteMagnetType('large'))).rejects.toThrow(
      /Busy calibrating.*0x04/i,
    );

    await client.disconnect();
  });

  it('Phase 17: round-trips BLE Admin 0xF0:0x67:0x22 ANT+ channel writes + 0xF2 Byte 7 readback, invalid mask, and ERR_BUSY_CALIBRATING', async () => {
    const fixture = createEmotionV220Fixture({ includeAdmin: true });
    let storedSettingsFlags = 0xbb | 0x44; // unrelated bits 0xBB + both channels on (0x44)
    let busyCalibrating = false;
    let seq = 0;

    fixture.adminCmdChar.onWrite = (payload) => {
      queueMicrotask(() => {
        if (payload[0] === 0xf0 && payload[1] === 0x67 && payload[2] === 0x22) {
          if (busyCalibrating) {
            fixture.adminEvtChar.emitValue(
              encodeAdminEvent(IRT_ADMIN_STATUS.ERR_BUSY_CALIBRATING, seq++, payload),
            );
            return;
          }
          const mask = payload[3];
          if ((mask & ~0x03) !== 0) {
            fixture.adminEvtChar.emitValue(
              encodeAdminEvent(IRT_ADMIN_STATUS.ERR_INVALID_PARAM, seq++, payload),
            );
            return;
          }
          storedSettingsFlags &= ~0x44;
          if (mask & 0x01) storedSettingsFlags |= 0x40;
          if (mask & 0x02) storedSettingsFlags |= 0x04;
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(IRT_ADMIN_STATUS.ACK_OK, seq++, payload),
          );
        } else if (payload[0] === 0x46 && payload[6] === AntPage.IRT_SETTINGS) {
          fixture.adminEvtChar.emitValue(
            encodeAdminEvent(
              IRT_ADMIN_STATUS.DATA_PAGE,
              seq++,
              new Uint8Array([0xf2, 0x70, 0x3d, 0xaa, 0x3a, 0x00, 0x80, storedSettingsFlags]),
            ),
          );
        }
      });
    };

    const client = new WebBluetoothFtmsClient({}, { bluetooth: fixture.bluetooth });
    await client.connect();

    const combos: Array<[boolean, boolean]> = [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ];
    for (const [bikeSpeedEnabled, remoteCtrlEnabled] of combos) {
      const writeRsp = await client.sendAdminPage(
        encodeFecWriteAntChannels({ bikeSpeedEnabled, remoteCtrlEnabled }),
      );
      expect(writeRsp.status).toBe(IRT_ADMIN_STATUS.ACK_OK);

      const readRsp = await client.requestAdminPage(AntPage.IRT_SETTINGS);
      const settings = decodeFecIrtSettings(readRsp.page);
      expect(settings.settingsFlags & 0xbb).toBe(0xbb);
      expect(decodeAntChannelsFromSettings(settings.settingsFlags)).toEqual({
        bikeSpeedEnabled,
        remoteCtrlEnabled,
      });
    }

    await expect(
      client.sendAdminPage(new Uint8Array([0xf0, 0x67, 0x22, 0x04, 0xff, 0xff, 0xff, 0xff])),
    ).rejects.toThrow(/0x03/i);

    busyCalibrating = true;
    await expect(
      client.sendAdminPage(encodeFecWriteAntChannels({ bikeSpeedEnabled: false, remoteCtrlEnabled: false })),
    ).rejects.toThrow(/Busy calibrating.*0x04/i);

    await client.disconnect();
  });

  it('dispatches raw 0xF8/0xF9 Admin stream frames to onRawStreamPacket BEFORE decodeAdminEvent without errors', async () => {
    const fixture = createEmotionV220Fixture({ includeAdmin: true });
    const rawPackets: RawAdminStreamPacket[] = [];
    const adminEvents: IrtAdminEvent[] = [];
    const gattLogs: BleGattLogEntry[] = [];

    const client = new WebBluetoothFtmsClient(
      {
        onRawStreamPacket: (pkt) => rawPackets.push(pkt),
        onAdminEvent: (evt) => adminEvents.push(evt),
        onGattLog: (entry) => gattLogs.push(entry),
      },
      { bluetooth: fixture.bluetooth },
    );
    await client.connect();

    // Emit 0xF8 (10 bytes, golden vector 1) & 0xF9 (8 bytes, golden vector 2) raw frames
    fixture.adminEvtChar!.emitValue(
      new Uint8Array([0xf8, 0x07, 0x83, 0x03, 0xe1, 0x00, 0xe4, 0x00, 0xff, 0xff]),
    );
    fixture.adminEvtChar!.emitValue(
      new Uint8Array([0xf9, 0x13, 0x04, 0x00, 0x00, 0x10, 0xe0, 0x40]),
    );
    // Emit a normal 10-byte enveloped Admin DATA_PAGE (0xF6)
    fixture.adminEvtChar!.emitValue(
      encodeAdminEvent(
        IRT_ADMIN_STATUS.DATA_PAGE,
        9,
        new Uint8Array([0xf6, 0xf8, 0x00, 0xfc, 0x00, 0x06, 0x07, 0x2a]),
      ),
    );

    expect(rawPackets).toHaveLength(2);
    expect(rawPackets[0].page).toBe(0xf8);
    expect(rawPackets[0].hex).toBe('f8078303e100e400ffff');
    expect(rawPackets[1].page).toBe(0xf9);
    expect(rawPackets[1].hex).toBe('f91304000010e040');

    // Enveloped 0xF6 still decoded normally; no malformed Admin event logs emitted for 0xF8/0xF9
    expect(adminEvents).toHaveLength(1);
    expect(adminEvents[0].pageId).toBe(0xf6);
    expect(gattLogs.some((e) => e.note && /malformed/i.test(e.note))).toBe(false);

    await client.disconnect();
  });
});
