import { describe, expect, it } from 'vitest';
import { resolveRideCadence } from './RideView';

describe('resolveRideCadence', () => {
  it('prefers connected App PM cadence when roller FE-C cadence is missing', () => {
    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132 },
        powerMeterTelemetry: { page: 0x10, eventCount: 1, instantPowerW: 142, cadenceRpm: 88 },
        powerMeterConnectionState: 'connected',
      }),
    ).toEqual({ cadenceRpm: 88, source: 'pm' });
  });

  it('prefers connected App PM cadence including 0 rpm over roller cadence', () => {
    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 100, cadenceRpm: 75 },
        powerMeterTelemetry: { page: 0x10, eventCount: 2, instantPowerW: 0, cadenceRpm: 0 },
        powerMeterConnectionState: 'connected',
      }),
    ).toEqual({ cadenceRpm: 0, source: 'pm' });
  });

  it('falls back to roller FE-C cadence when App PM is disconnected, lost, or has no cadence', () => {
    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132, cadenceRpm: 91 },
        powerMeterTelemetry: { page: 0x10, eventCount: 3, instantPowerW: 142, cadenceRpm: 88 },
        powerMeterConnectionState: 'lost',
      }),
    ).toEqual({ cadenceRpm: 91, source: 'roller' });

    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132, cadenceRpm: 91 },
        powerMeterTelemetry: { page: 0x10, eventCount: 4, instantPowerW: 142 },
        powerMeterConnectionState: 'connected',
      }),
    ).toEqual({ cadenceRpm: 91, source: 'roller' });

    expect(
      resolveRideCadence({
        telemetry: { instantPowerW: 132 },
        powerMeterTelemetry: { page: 0x10, eventCount: 5, instantPowerW: 142, cadenceRpm: 88 },
        powerMeterConnectionState: 'searching',
      }),
    ).toEqual({ cadenceRpm: null, source: null });
  });
});
