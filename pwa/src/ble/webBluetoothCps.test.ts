import { describe, expect, it, vi } from 'vitest';
import {
  BATTERY_LEVEL_CHAR_UUID,
  BATTERY_SERVICE_UUID,
  CPS_MEASUREMENT_CHAR_UUID,
  CPS_SERVICE_UUID,
  CyclingPowerMeasurement,
  DIS_FIRMWARE_REV_CHAR_UUID,
  DIS_MANUFACTURER_NAME_CHAR_UUID,
  DIS_SERIAL_NUMBER_CHAR_UUID,
  DIS_SERVICE_UUID,
} from './bleFtmsProtocol';
import { WebBluetoothCpsClient } from './webBluetoothCps';
import { BleGattLogEntry } from './webBluetoothFtms';

function toDataView(bytes: number[] | Uint8Array): DataView {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
}

class MockCharacteristic extends EventTarget {
  value: DataView | null = null;
  notificationsStarted = false;
  readValueImpl?: () => Promise<DataView>;
  startNotificationsImpl?: () => Promise<void>;

  async readValue(): Promise<DataView> {
    if (this.readValueImpl) {
      this.value = await this.readValueImpl();
      return this.value;
    }
    if (!this.value) {
      throw new Error('No mock value');
    }
    return this.value;
  }

  async startNotifications(): Promise<this> {
    if (this.startNotificationsImpl) {
      await this.startNotificationsImpl();
    }
    this.notificationsStarted = true;
    return this;
  }

  emitValue(bytes: number[] | Uint8Array): void {
    this.value = toDataView(bytes);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

class MockService {
  private readonly chars = new Map<string, MockCharacteristic>();

  addChar(uuid: number | string, char: MockCharacteristic): void {
    this.chars.set(String(uuid).toLowerCase(), char);
  }

  async getCharacteristic(uuid: BluetoothCharacteristicUUID): Promise<BluetoothRemoteGATTCharacteristic> {
    const found = this.chars.get(String(uuid).toLowerCase());
    if (!found) throw new Error(`Missing char ${String(uuid)}`);
    return found as unknown as BluetoothRemoteGATTCharacteristic;
  }
}

class MockDevice extends EventTarget {
  readonly id: string;
  readonly name: string;
  readonly services = new Map<string, MockService>();
  connected = false;
  disconnectCount = 0;
  connectImpl?: () => Promise<BluetoothRemoteGATTServer>;

  readonly gatt: BluetoothRemoteGATTServer;

  constructor(id: string, name: string) {
    super();
    this.id = id;
    this.name = name;
    this.gatt = {
      get connected() {
        return self.connected;
      },
      connect: async () => {
        if (self.connectImpl) return self.connectImpl();
        self.connected = true;
        return self.gatt;
      },
      disconnect: () => {
        self.disconnectCount += 1;
        self.connected = false;
      },
      getPrimaryService: async (uuid: BluetoothServiceUUID) => {
        const found = self.services.get(String(uuid).toLowerCase());
        if (!found) throw new Error(`Missing service ${String(uuid)}`);
        return found as unknown as BluetoothRemoteGATTService;
      },
    } as unknown as BluetoothRemoteGATTServer;
    const self = this;
  }

  addService(uuid: number | string, svc: MockService): void {
    this.services.set(String(uuid).toLowerCase(), svc);
  }

  simulateUnexpectedDisconnect(): void {
    this.connected = false;
    this.dispatchEvent(new Event('gattserverdisconnected'));
  }
}

function makeMockBluetooth(device: MockDevice): Bluetooth {
  return {
    requestDevice: vi.fn(async () => device as unknown as BluetoothDevice),
  } as unknown as Bluetooth;
}

describe('WebBluetoothCpsClient', () => {
  it('connects to CPS, reads Battery & DIS, streams 0x2A63 crank revs & balance, and logs GATT events', async () => {
    const enc = new TextEncoder();
    const device = new MockDevice('pm-123', 'SRAM RED Quarq');

    const cpsSvc = new MockService();
    const measChar = new MockCharacteristic();
    cpsSvc.addChar(CPS_MEASUREMENT_CHAR_UUID, measChar);
    device.addService(CPS_SERVICE_UUID, cpsSvc);

    const battSvc = new MockService();
    const battChar = new MockCharacteristic();
    battChar.value = toDataView([92]);
    battSvc.addChar(BATTERY_LEVEL_CHAR_UUID, battChar);
    device.addService(BATTERY_SERVICE_UUID, battSvc);

    const disSvc = new MockService();
    const mfgChar = new MockCharacteristic();
    mfgChar.value = toDataView(enc.encode('SRAM'));
    const fwChar = new MockCharacteristic();
    fwChar.value = toDataView(enc.encode('2.4.1'));
    const snChar = new MockCharacteristic();
    snChar.value = toDataView(enc.encode('40894'));
    disSvc.addChar(DIS_MANUFACTURER_NAME_CHAR_UUID, mfgChar);
    disSvc.addChar(DIS_FIRMWARE_REV_CHAR_UUID, fwChar);
    disSvc.addChar(DIS_SERIAL_NUMBER_CHAR_UUID, snChar);
    device.addService(DIS_SERVICE_UUID, disSvc);

    const received: CyclingPowerMeasurement[] = [];
    const logs: BleGattLogEntry[] = [];
    const bluetooth = makeMockBluetooth(device);

    const client = new WebBluetoothCpsClient(
      {
        onCyclingPower: (data) => received.push(data),
        onGattLog: (entry) => logs.push(entry),
      },
      { bluetooth },
    );

    const snap = await client.connect();
    expect(bluetooth.requestDevice).toHaveBeenCalledWith({
      filters: [{ services: [CPS_SERVICE_UUID] }],
      optionalServices: [DIS_SERVICE_UUID, BATTERY_SERVICE_UUID],
    });
    expect(snap).toEqual({
      deviceName: 'SRAM RED Quarq',
      deviceId: 'pm-123',
      batteryPct: 92,
      disInfo: {
        manufacturerName: 'SRAM',
        fwRevision: '2.4.1',
        serialNumber: 40894,
        serialNumberText: '40894',
      },
    });
    expect(client.connected).toBe(true);
    expect(measChar.notificationsStarted).toBe(true);

    // Emit Quarq-style measurement: flags=0x0023 (balance left + crank), 245 W, 50.0% left, revs=10, time=1024
    measChar.emitValue([0x23, 0x00, 0xf5, 0x00, 0x64, 0x0a, 0x00, 0x00, 0x04]);
    expect(received).toEqual([
      {
        flags: 0x0023,
        instantPowerW: 245,
        pedalPowerBalancePct: 50,
        pedalPowerBalanceRef: 'left',
        cumulativeCrankRevs: 10,
        lastCrankEventTime1024: 1024,
      },
    ]);
    expect(logs.some((l) => l.direction === 'READ' && l.charUuid === '0x2A19')).toBe(true);
    expect(logs.some((l) => l.direction === 'NOTIFY' && l.charUuid === '0x2A63')).toBe(true);

    await client.disconnect();
    expect(client.connected).toBe(false);
    expect(device.disconnectCount).toBe(1);
  });

  it('tolerates missing or failing Battery (0x180F) and DIS (0x180A) reads', async () => {
    const device = new MockDevice('pm-minimal', 'Basic PM');
    const cpsSvc = new MockService();
    const measChar = new MockCharacteristic();
    cpsSvc.addChar(CPS_MEASUREMENT_CHAR_UUID, measChar);
    device.addService(CPS_SERVICE_UUID, cpsSvc);

    const battSvc = new MockService();
    const battChar = new MockCharacteristic();
    battChar.readValueImpl = async () => {
      throw new Error('GATT read denied');
    };
    battSvc.addChar(BATTERY_LEVEL_CHAR_UUID, battChar);
    device.addService(BATTERY_SERVICE_UUID, battSvc);

    const client = new WebBluetoothCpsClient({}, { bluetooth: makeMockBluetooth(device) });
    const snap = await client.connect();
    expect(snap.batteryPct).toBeNull();
    expect(snap.disInfo).toEqual({});
    expect(client.connected).toBe(true);
    await client.disconnect();
  });

  it('rejects accidentally selecting the already-connected BLE roller without touching it', async () => {
    const rollerDevice = new MockDevice('roller-1', 'E-Motion 5680');
    rollerDevice.connected = true;

    const client = new WebBluetoothCpsClient({}, { bluetooth: makeMockBluetooth(rollerDevice) });
    await expect(client.connect('roller-1')).rejects.toThrow(/already connected as your BLE roller/i);
    expect(client.connected).toBe(false);
    expect(rollerDevice.connected).toBe(true);
    expect(rollerDevice.disconnectCount).toBe(0);
  });

  it('cleans up leaked GATT session when disconnect() is called mid-connect', async () => {
    const device = new MockDevice('pm-race', 'Race PM');
    const cpsSvc = new MockService();
    const measChar = new MockCharacteristic();
    cpsSvc.addChar(CPS_MEASUREMENT_CHAR_UUID, measChar);
    device.addService(CPS_SERVICE_UUID, cpsSvc);

    let resolveConnect!: (srv: BluetoothRemoteGATTServer) => void;
    device.connectImpl = () =>
      new Promise<BluetoothRemoteGATTServer>((resolve) => {
        resolveConnect = resolve;
      });

    const client = new WebBluetoothCpsClient({}, { bluetooth: makeMockBluetooth(device) });
    const connectPromise = client.connect();
    await Promise.resolve();

    // User disconnects before gatt.connect() resolves
    await client.disconnect();
    device.connected = true;
    resolveConnect(device.gatt);

    await expect(connectPromise).rejects.toThrow(/aborted/i);
    expect(client.connected).toBe(false);
    expect(device.disconnectCount).toBeGreaterThanOrEqual(1);
    expect(measChar.notificationsStarted).toBe(false);
  });

  it('fires onDisconnect and clears connected state on gattserverdisconnected', async () => {
    const device = new MockDevice('pm-drop', 'Drop PM');
    const cpsSvc = new MockService();
    const measChar = new MockCharacteristic();
    cpsSvc.addChar(CPS_MEASUREMENT_CHAR_UUID, measChar);
    device.addService(CPS_SERVICE_UUID, cpsSvc);

    const onDisconnect = vi.fn();
    const onCyclingPower = vi.fn();
    const client = new WebBluetoothCpsClient(
      { onDisconnect, onCyclingPower },
      { bluetooth: makeMockBluetooth(device) },
    );

    await client.connect();
    expect(client.connected).toBe(true);

    device.simulateUnexpectedDisconnect();
    expect(client.connected).toBe(false);
    expect(onDisconnect).toHaveBeenCalledTimes(1);

    // Events emitted after disconnect must be ignored
    measChar.emitValue([0x00, 0x00, 0x99, 0x00]);
    expect(onCyclingPower).not.toHaveBeenCalled();
  });
});
