import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version?: string;
};
const baseVersion = pkg.version ?? '0.0.0';

function getGitSha(): string {
  const envSha = process.env.GIT_SHA?.trim();
  if (envSha) return envSha;
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return 'dev';
  }
}

function getGitCommitCount(): string | null {
  const envCount = process.env.GIT_COMMIT_COUNT?.trim();
  if (envCount && /^\d+$/.test(envCount)) return envCount;
  try {
    const count = execSync('git rev-list --count HEAD -- .', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    return /^\d+$/.test(count) ? count : null;
  } catch {
    return null;
  }
}

const gitSha = getGitSha();
const commitCount = getGitCommitCount();
const [major = '0', minor = '0'] = baseVersion.split('.');
const appVersion = commitCount ? `${major}.${minor}.${commitCount}` : baseVersion;

/**
 * Local dev proxy for downloading GitHub Release .zip assets from delormej/irt.
 * GitHub redirects release downloads to release-assets.githubusercontent.com without CORS headers,
 * so proxying server-side in dev lets the browser fetch any live release asset directly.
 */
function githubReleaseProxyPlugin(): Plugin {
  const prefix = '/gh-release-download/';
  return {
    name: 'github-release-proxy',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith(prefix)) {
          next();
          return;
        }
        const rest = req.url.slice(prefix.length).split('?')[0];
        const parts = rest.split('/').filter(Boolean);
        if (parts.length !== 2) {
          res.statusCode = 400;
          res.end('Expected /gh-release-download/<tag>/<asset>');
          return;
        }
        const [tag, asset] = parts;
        const upstreamUrl = `https://github.com/delormej/irt/releases/download/${tag}/${asset}`;
        try {
          const upstream = await fetch(upstreamUrl, { redirect: 'follow' });
          res.statusCode = upstream.status;
          const ct = upstream.headers.get('content-type');
          if (ct) res.setHeader('Content-Type', ct);
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.end(buf);
        } catch (err) {
          res.statusCode = 502;
          res.end(`Failed to proxy GitHub release asset: ${err instanceof Error ? err.message : String(err)}`);
        }
      });
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __GIT_SHA__: JSON.stringify(gitSha),
  },
  plugins: [
    githubReleaseProxyPlugin(),
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: [
        'favicon-32x32.png',
        'apple-touch-icon.png',
        'pwa-192x192.png',
        'pwa-512x512.png',
        'pwa-maskable-512x512.png',
        'workouts/*.json',
      ],
      manifest: {
        name: 'Inside Ride ANT+ Bench',
        short_name: 'IRT Bench',
        description: 'WebUSB ANT+ servo control, telemetry, and calibration tool for Inside Ride rollers.',
        theme_color: '#f5fafb',
        background_color: '#f5fafb',
        display: 'standalone',
        orientation: 'any',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
  test: {
    globals: true,
    environment: 'node',
  },
});
