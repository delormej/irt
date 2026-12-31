import { afterEach, describe, expect, it } from 'vitest';
import {
  CLOUD_CONFIG_STORAGE_KEY,
  compactRideMetadata,
  createDefaultCloudConfig,
  createDefaultRideMetadata,
  defaultApiUrl,
  loadCloudConfig,
} from './cloudConfigStorage';

const originalWindow = (globalThis as { window?: unknown }).window;

afterEach(() => {
  if (originalWindow === undefined) {
    delete (globalThis as { window?: unknown }).window;
  } else {
    (globalThis as { window?: unknown }).window = originalWindow;
  }
});

describe('defaultApiUrl', () => {
  it('returns empty string in Node when window is undefined', () => {
    delete (globalThis as { window?: unknown }).window;
    expect(defaultApiUrl()).toBe('');
    expect(createDefaultCloudConfig().apiUrl).toBe('');
  });

  it('defaults to window.location.origin when served from Cloud Run', () => {
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        hostname: 'irt-emotion.cloud.run',
        port: '',
        origin: 'https://irt-emotion.cloud.run',
      },
    };
    expect(defaultApiUrl()).toBe('https://irt-emotion.cloud.run');
    expect(createDefaultCloudConfig().apiUrl).toBe('https://irt-emotion.cloud.run');
  });

  it('returns empty string on GitHub Pages and local Vite dev server', () => {
    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'https:',
        hostname: 'delormej.github.io',
        port: '',
        origin: 'https://delormej.github.io',
      },
    };
    expect(defaultApiUrl()).toBe('');

    (globalThis as { window?: unknown }).window = {
      location: {
        protocol: 'http:',
        hostname: 'localhost',
        port: '5173',
        origin: 'http://localhost:5173',
      },
    };
    expect(defaultApiUrl()).toBe('');
  });
});

describe('rideMetadata magnetType defaults and compaction', () => {
  it('omits hardcoded magnetType default so live fecMagCal.magnetType is never shadowed', () => {
    expect(createDefaultRideMetadata().magnetType).toBeUndefined();
    expect(compactRideMetadata({ bike: ' SL7 ' })).toEqual({ bike: 'SL7' });
    expect(compactRideMetadata({ bike: 'SL7', magnetType: 'small' })).toEqual({
      bike: 'SL7',
      magnetType: 'small',
    });
    expect(compactRideMetadata({ bike: 'SL7', magnetType: 'large' })).toEqual({
      bike: 'SL7',
      magnetType: 'large',
    });
  });

  it('preserves explicit magnetType from localStorage and omits it when absent', () => {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      location: { protocol: 'https:', hostname: 'irt-emotion.cloud.run', port: '', origin: 'https://irt-emotion.cloud.run' },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };

    store.set(
      CLOUD_CONFIG_STORAGE_KEY,
      JSON.stringify({ apiUrl: 'https://irt-emotion.cloud.run', apiToken: 'tok', rideMetadata: { bike: 'Aethos' } }),
    );
    expect(loadCloudConfig().rideMetadata.magnetType).toBeUndefined();

    store.set(
      CLOUD_CONFIG_STORAGE_KEY,
      JSON.stringify({ apiUrl: 'https://irt-emotion.cloud.run', apiToken: 'tok', rideMetadata: { magnetType: 'small' } }),
    );
    expect(loadCloudConfig().rideMetadata.magnetType).toBe('small');
  });
});
