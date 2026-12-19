import { DfuPackage, parseDfuFile } from './dfuPackage';

export const IRT_GITHUB_OWNER = 'delormej';
export const IRT_GITHUB_REPO = 'irt';
export const IRT_GITHUB_SLUG = `${IRT_GITHUB_OWNER}/${IRT_GITHUB_REPO}`;
export const IRT_RELEASES_API_URL = `https://api.github.com/repos/${IRT_GITHUB_SLUG}/releases?per_page=20`;
export const IRT_RELEASES_PAGE_URL = `https://github.com/${IRT_GITHUB_SLUG}/releases`;
export const FIRMWARE_MIRROR_MANIFEST_URL = './firmware/manifest.json';

export interface GithubDfuAsset {
  id: number;
  name: string;
  size: number;
  apiUrl: string;
  browserDownloadUrl: string;
  /** Same-origin mirrored path (e.g. ./firmware/v1.15.4/IRT.zip) when built into GitHub Pages. */
  mirrorPath?: string;
}

export interface GithubDfuRelease {
  id: number;
  tagName: string;
  name: string;
  publishedAt: string;
  prerelease: boolean;
  htmlUrl: string;
  assets: GithubDfuAsset[];
}

export interface FirmwareMirrorManifest {
  generatedAt: string;
  repo: string;
  releases: GithubDfuRelease[];
}

export class GithubAssetCorsError extends Error {
  readonly browserDownloadUrl: string;
  readonly assetName: string;

  constructor(assetName: string, browserDownloadUrl: string) {
    super(
      `Browser CORS blocked direct download of ${assetName} from GitHub Releases. Download the .zip directly and load it with Local File, or redeploy the PWA to mirror the new release.`,
    );
    this.name = 'GithubAssetCorsError';
    this.assetName = assetName;
    this.browserDownloadUrl = browserDownloadUrl;
  }
}

interface RawGithubAsset {
  id?: unknown;
  name?: unknown;
  size?: unknown;
  url?: unknown;
  browser_download_url?: unknown;
}

interface RawGithubRelease {
  id?: unknown;
  tag_name?: unknown;
  name?: unknown;
  published_at?: unknown;
  created_at?: unknown;
  prerelease?: unknown;
  draft?: unknown;
  html_url?: unknown;
  assets?: unknown;
}

/**
 * Filter raw GitHub Releases API JSON into published releases that contain at least one .zip asset.
 */
export function extractZipReleases(raw: unknown): GithubDfuRelease[] {
  if (!Array.isArray(raw)) return [];

  const releases: GithubDfuRelease[] = [];
  for (const item of raw as RawGithubRelease[]) {
    if (!item || typeof item !== 'object' || item.draft === true) continue;
    const tagName = typeof item.tag_name === 'string' ? item.tag_name : '';
    if (!tagName) continue;

    const rawAssets = Array.isArray(item.assets) ? (item.assets as RawGithubAsset[]) : [];
    const zipAssets: GithubDfuAsset[] = [];
    for (const a of rawAssets) {
      if (!a || typeof a !== 'object') continue;
      const name = typeof a.name === 'string' ? a.name : '';
      if (!name.toLowerCase().endsWith('.zip')) continue;
      const browserDownloadUrl =
        typeof a.browser_download_url === 'string'
          ? a.browser_download_url
          : `https://github.com/${IRT_GITHUB_SLUG}/releases/download/${encodeURIComponent(tagName)}/${encodeURIComponent(name)}`;
      const apiUrl = typeof a.url === 'string' ? a.url : browserDownloadUrl;
      zipAssets.push({
        id: typeof a.id === 'number' ? a.id : 0,
        name,
        size: typeof a.size === 'number' ? a.size : 0,
        apiUrl,
        browserDownloadUrl,
      });
    }

    if (zipAssets.length === 0) continue;

    const releaseName =
      typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : tagName;
    const publishedAt =
      typeof item.published_at === 'string'
        ? item.published_at
        : typeof item.created_at === 'string'
          ? item.created_at
          : '';

    releases.push({
      id: typeof item.id === 'number' ? item.id : 0,
      tagName,
      name: releaseName,
      publishedAt,
      prerelease: item.prerelease === true,
      htmlUrl:
        typeof item.html_url === 'string'
          ? item.html_url
          : `https://github.com/${IRT_GITHUB_SLUG}/releases/tag/${encodeURIComponent(tagName)}`,
      assets: zipAssets,
    });
  }

  return releases;
}

/**
 * Merge live GitHub API releases with same-origin mirrored releases, attaching mirrorPath
 * to matching assets so browser downloads avoid GitHub's release-assets CORS restriction.
 */
export function mergeReleaseLists(
  live: GithubDfuRelease[],
  mirrored: GithubDfuRelease[],
): GithubDfuRelease[] {
  const mirrorAssetMap = new Map<string, string>();
  for (const rel of mirrored) {
    for (const asset of rel.assets) {
      if (asset.mirrorPath) {
        mirrorAssetMap.set(`${rel.tagName}::${asset.name}`, asset.mirrorPath);
      }
    }
  }

  const seenTags = new Set<string>();
  const merged: GithubDfuRelease[] = [];

  for (const rel of live) {
    seenTags.add(rel.tagName);
    merged.push({
      ...rel,
      assets: rel.assets.map((asset) => {
        const mirrorPath = mirrorAssetMap.get(`${rel.tagName}::${asset.name}`);
        return mirrorPath ? { ...asset, mirrorPath } : asset;
      }),
    });
  }

  for (const rel of mirrored) {
    if (!seenTags.has(rel.tagName)) {
      merged.push(rel);
    }
  }

  return merged;
}

export interface FetchReleasesResult {
  releases: GithubDfuRelease[];
  source: 'live' | 'mirror' | 'live+mirror';
  warning?: string;
}

/**
 * Fetch available DFU .zip releases from github.com/delormej/irt (and merge with any
 * same-origin mirrored firmware manifest built into the PWA).
 */
export async function fetchGithubDfuReleases(
  fetchImpl: typeof fetch = fetch,
): Promise<FetchReleasesResult> {
  const [liveResult, mirrorResult] = await Promise.allSettled([
    fetchImpl(IRT_RELEASES_API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    }).then(async (res) => {
      if (!res.ok) {
        if (res.status === 403 || res.status === 429) {
          throw new Error('GitHub API rate limit reached. Try again in a few minutes.');
        }
        throw new Error(`GitHub API returned HTTP ${res.status}.`);
      }
      return extractZipReleases(await res.json());
    }),
    fetchImpl(FIRMWARE_MIRROR_MANIFEST_URL).then(async (res) => {
      if (!res.ok) return [] as GithubDfuRelease[];
      const contentType = res.headers.get('content-type') ?? '';
      if (!contentType.includes('json')) return [] as GithubDfuRelease[];
      const data = (await res.json()) as Partial<FirmwareMirrorManifest>;
      return Array.isArray(data.releases) ? data.releases : [];
    }),
  ]);

  const mirrored = mirrorResult.status === 'fulfilled' ? mirrorResult.value : [];

  if (liveResult.status === 'fulfilled') {
    const live = liveResult.value;
    const merged = mergeReleaseLists(live, mirrored);
    return {
      releases: merged,
      source: mirrored.length > 0 ? 'live+mirror' : 'live',
    };
  }

  const liveErrorMsg =
    liveResult.reason instanceof Error ? liveResult.reason.message : String(liveResult.reason);

  if (mirrored.length > 0) {
    return {
      releases: mirrored,
      source: 'mirror',
      warning: `Could not reach GitHub API (${liveErrorMsg}). Showing cached releases bundled with this PWA.`,
    };
  }

  throw new Error(`Failed to fetch releases from ${IRT_GITHUB_SLUG}: ${liveErrorMsg}`);
}

export interface DownloadAssetOptions {
  fetchImpl?: typeof fetch;
  isDev?: boolean;
}

/**
 * Download a GitHub release .zip asset and parse it into a DfuPackage.
 * Prefers the same-origin mirrored file (on GitHub Pages) or Vite dev proxy (in local dev),
 * falling back to the GitHub API asset endpoint.
 */
export async function downloadGithubDfuAsset(
  release: GithubDfuRelease,
  asset: GithubDfuAsset,
  options: DownloadAssetOptions = {},
): Promise<DfuPackage> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const isDev =
    options.isDev ??
    Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);

  const attemptFetch = async (
    url: string,
    headers?: Record<string, string>,
  ): Promise<Uint8Array> => {
    const res = await fetchImpl(url, headers ? { headers } : undefined);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} downloading ${asset.name}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  };

  let bytes: Uint8Array | null = null;

  if (asset.mirrorPath) {
    try {
      bytes = await attemptFetch(asset.mirrorPath);
    } catch {
      // Fall through to proxy / direct fetch if mirror is missing
    }
  }

  if (!bytes && isDev) {
    const proxyUrl = `./gh-release-download/${encodeURIComponent(release.tagName)}/${encodeURIComponent(asset.name)}`;
    bytes = await attemptFetch(proxyUrl);
  }

  if (!bytes) {
    try {
      bytes = await attemptFetch(asset.apiUrl, { Accept: 'application/octet-stream' });
    } catch (err) {
      if (err instanceof TypeError) {
        throw new GithubAssetCorsError(asset.name, asset.browserDownloadUrl);
      }
      throw err;
    }
  }

  return parseDfuFile(asset.name, bytes);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
