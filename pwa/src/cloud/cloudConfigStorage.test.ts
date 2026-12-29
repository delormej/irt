import { afterEach, describe, expect, it } from 'vitest';
import { createDefaultCloudConfig, defaultApiUrl } from './cloudConfigStorage';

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
