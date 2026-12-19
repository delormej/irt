#!/usr/bin/env node
/**
 * Mirrors .zip DFU firmware release assets from github.com/delormej/irt into public/firmware/
 * so the static GitHub Pages PWA can fetch them same-origin without hitting GitHub's
 * release-assets.githubusercontent.com CORS restriction.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OWNER = 'delormej';
const REPO = 'irt';
const SLUG = `${OWNER}/${REPO}`;
const API_URL = `https://api.github.com/repos/${SLUG}/releases?per_page=20`;
const USER_AGENT = 'irt-pwa-firmware-mirror';
const MAX_ATTEMPTS = 4;
const BACKOFF_MS = [500, 1000, 2000];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'public', 'firmware');
const IS_CI = process.env.CI === 'true';

function sanitizeSegment(seg) {
  return seg.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function formatError(err) {
  return err?.cause?.code || err?.cause?.message || err?.message || String(err);
}

function isValidZipBytes(bytes) {
  return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchZipFromUrl(url, headers) {
  let currentUrl = url;
  let currentHeaders = { ...headers };

  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(currentUrl, { headers: currentHeaders, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`HTTP ${res.status} redirect without Location header`);
      }
      const nextUrl = new URL(location, currentUrl).toString();
      const nextHeaders = { 'User-Agent': USER_AGENT };
      if (
        new URL(nextUrl).origin === new URL(currentUrl).origin &&
        currentHeaders.Authorization
      ) {
        nextHeaders.Authorization = currentHeaders.Authorization;
      }
      currentUrl = nextUrl;
      currentHeaders = nextHeaders;
      continue;
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const bytes = Buffer.from(await res.arrayBuffer());
    if (!isValidZipBytes(bytes)) {
      throw new Error(`Invalid ZIP payload (${bytes.length} bytes, missing PK header)`);
    }
    return bytes;
  }

  throw new Error('Too many redirects');
}

async function downloadAssetBytes(asset, token, label) {
  const browserUrl = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '';
  const apiUrl = typeof asset.url === 'string' ? asset.url : '';
  let lastError = new Error('No download URL provided');

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    if (browserUrl) {
      try {
        return await fetchZipFromUrl(browserUrl, { 'User-Agent': USER_AGENT });
      } catch (err) {
        lastError = err;
        console.warn(
          `[fetch-github-releases] Attempt ${attempt}/${MAX_ATTEMPTS} browser_download_url failed for ${label}: ${formatError(err)}`,
        );
      }
    }

    if (apiUrl && apiUrl !== browserUrl) {
      try {
        const apiHeaders = {
          Accept: 'application/octet-stream',
          'User-Agent': USER_AGENT,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        };
        return await fetchZipFromUrl(apiUrl, apiHeaders);
      } catch (err) {
        lastError = err;
        console.warn(
          `[fetch-github-releases] Attempt ${attempt}/${MAX_ATTEMPTS} API asset fallback failed for ${label}: ${formatError(err)}`,
        );
      }
    }

    if (attempt < MAX_ATTEMPTS) {
      await sleep(BACKOFF_MS[attempt - 1]);
    }
  }

  throw lastError;
}

async function main() {
  const token = process.env.GITHUB_TOKEN || '';
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': USER_AGENT,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const manifest = {
    generatedAt: new Date().toISOString(),
    repo: SLUG,
    releases: [],
  };

  let rawReleases;
  try {
    const res = await fetch(API_URL, { headers });
    if (!res.ok) {
      const msg = `[fetch-github-releases] GitHub API returned HTTP ${res.status}; writing empty manifest.`;
      await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
      if (IS_CI) {
        console.error(msg);
        process.exit(1);
      }
      console.warn(msg);
      return;
    }
    rawReleases = await res.json();
  } catch (err) {
    const msg = `[fetch-github-releases] Failed to reach GitHub API (${formatError(err)}); writing empty manifest.`;
    await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
    if (IS_CI) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(msg);
    return;
  }

  if (!Array.isArray(rawReleases)) {
    const msg = '[fetch-github-releases] Unexpected GitHub API response (expected array).';
    await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
    if (IS_CI) {
      console.error(msg);
      process.exit(1);
    }
    console.warn(msg);
    return;
  }

  const failedAssets = [];

  for (const rel of rawReleases) {
    if (!rel || rel.draft) continue;
    const tagName = typeof rel.tag_name === 'string' ? rel.tag_name : '';
    if (!tagName) continue;

    const zipAssets = (Array.isArray(rel.assets) ? rel.assets : []).filter(
      (a) => a && typeof a.name === 'string' && a.name.toLowerCase().endsWith('.zip'),
    );
    if (zipAssets.length === 0) continue;

    const safeTag = sanitizeSegment(tagName);
    const relDir = path.join(OUT_DIR, safeTag);
    await mkdir(relDir, { recursive: true });

    const mirroredAssets = [];
    for (const asset of zipAssets) {
      const safeName = sanitizeSegment(asset.name);
      const dlUrl = asset.browser_download_url;
      const label = `${tagName}/${asset.name}`;
      let mirrorPath;

      try {
        const bytes = await downloadAssetBytes(asset, token, label);
        await writeFile(path.join(relDir, safeName), bytes);
        mirrorPath = `./firmware/${safeTag}/${safeName}`;
        console.log(`[fetch-github-releases] Mirrored ${label} (${bytes.length} bytes)`);
      } catch (err) {
        failedAssets.push(`${label} (${formatError(err)})`);
        console.warn(`[fetch-github-releases] Failed to mirror ${label}: ${formatError(err)}`);
      }

      mirroredAssets.push({
        id: typeof asset.id === 'number' ? asset.id : 0,
        name: asset.name,
        size: typeof asset.size === 'number' ? asset.size : 0,
        apiUrl: typeof asset.url === 'string' ? asset.url : dlUrl,
        browserDownloadUrl: dlUrl,
        ...(mirrorPath ? { mirrorPath } : {}),
      });
    }

    manifest.releases.push({
      id: typeof rel.id === 'number' ? rel.id : 0,
      tagName,
      name: typeof rel.name === 'string' && rel.name.trim() ? rel.name.trim() : tagName,
      publishedAt: rel.published_at || rel.created_at || '',
      prerelease: rel.prerelease === true,
      htmlUrl: rel.html_url || `https://github.com/${SLUG}/releases/tag/${encodeURIComponent(tagName)}`,
      assets: mirroredAssets,
    });
  }

  await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`[fetch-github-releases] Wrote manifest with ${manifest.releases.length} release(s).`);

  if (failedAssets.length > 0 && IS_CI) {
    console.error(
      `[fetch-github-releases] Refusing to deploy in CI with ${failedAssets.length} unmirrored asset(s):\n  - ${failedAssets.join('\n  - ')}`,
    );
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
