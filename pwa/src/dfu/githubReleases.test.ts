import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  downloadGithubDfuAsset,
  extractZipReleases,
  fetchGithubDfuReleases,
  formatBytes,
  GithubAssetCorsError,
  GithubDfuAsset,
  GithubDfuRelease,
  mergeReleaseLists,
} from './githubReleases';

function makeSampleDfuZip(): Uint8Array {
  const fw = new Uint8Array([0x01, 0x02, 0x03, 0x04, 0x05, 0x06]);
  const dat = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0x01, 0x00, 0xfe, 0xff, 0x11, 0x22]);
  const manifest = new TextEncoder().encode(
    JSON.stringify({
      manifest: {
        application: { bin_file: 'app.bin', dat_file: 'app.dat' },
      },
    }),
  );
  return zipSync({
    'manifest.json': manifest,
    'app.bin': fw,
    'app.dat': dat,
  });
}

describe('GitHub Releases DFU loader', () => {
  it('filters drafts and non-zip assets in extractZipReleases', () => {
    const raw = [
      {
        id: 1,
        tag_name: 'v1.15.4',
        name: 'Firmware 1.15.4',
        published_at: '2026-12-10T12:00:00Z',
        prerelease: false,
        draft: false,
        html_url: 'https://github.com/delormej/irt/releases/tag/v1.15.4',
        assets: [
          {
            id: 10,
            name: 'IRT_V2_1_15_4.zip',
            size: 65432,
            url: 'https://api.github.com/repos/delormej/irt/releases/assets/10',
            browser_download_url:
              'https://github.com/delormej/irt/releases/download/v1.15.4/IRT_V2_1_15_4.zip',
          },
          {
            id: 11,
            name: 'SHA256SUMS.txt',
            size: 128,
            url: 'https://api.github.com/repos/delormej/irt/releases/assets/11',
            browser_download_url:
              'https://github.com/delormej/irt/releases/download/v1.15.4/SHA256SUMS.txt',
          },
        ],
      },
      {
        id: 2,
        tag_name: 'v1.16.0-draft',
        draft: true,
        assets: [{ id: 12, name: 'draft.zip', size: 100 }],
      },
      {
        id: 3,
        tag_name: 'v1.14.0',
        draft: false,
        assets: [{ id: 13, name: 'notes.md', size: 100 }],
      },
    ];

    const releases = extractZipReleases(raw);
    expect(releases).toHaveLength(1);
    expect(releases[0].tagName).toBe('v1.15.4');
    expect(releases[0].assets).toHaveLength(1);
    expect(releases[0].assets[0].name).toBe('IRT_V2_1_15_4.zip');
  });

  it('merges live releases with mirrored paths and retains mirror-only entries', () => {
    const live: GithubDfuRelease[] = [
      {
        id: 2,
        tagName: 'v1.16.0',
        name: 'v1.16.0',
        publishedAt: '2026-12-14T00:00:00Z',
        prerelease: false,
        htmlUrl: 'https://github.com/delormej/irt/releases/tag/v1.16.0',
        assets: [
          {
            id: 20,
            name: 'fw_1_16_0.zip',
            size: 50000,
            apiUrl: 'https://api.github.com/repos/delormej/irt/releases/assets/20',
            browserDownloadUrl:
              'https://github.com/delormej/irt/releases/download/v1.16.0/fw_1_16_0.zip',
          },
        ],
      },
      {
        id: 1,
        tagName: 'v1.15.4',
        name: 'v1.15.4',
        publishedAt: '2026-12-10T00:00:00Z',
        prerelease: false,
        htmlUrl: 'https://github.com/delormej/irt/releases/tag/v1.15.4',
        assets: [
          {
            id: 10,
            name: 'fw_1_15_4.zip',
            size: 48000,
            apiUrl: 'https://api.github.com/repos/delormej/irt/releases/assets/10',
            browserDownloadUrl:
              'https://github.com/delormej/irt/releases/download/v1.15.4/fw_1_15_4.zip',
          },
        ],
      },
    ];

    const mirrored: GithubDfuRelease[] = [
      {
        ...live[1],
        assets: [{ ...live[1].assets[0], mirrorPath: './firmware/v1.15.4/fw_1_15_4.zip' }],
      },
      {
        id: 0,
        tagName: 'v1.14.0',
        name: 'v1.14.0',
        publishedAt: '2026-11-01T00:00:00Z',
        prerelease: false,
        htmlUrl: 'https://github.com/delormej/irt/releases/tag/v1.14.0',
        assets: [
          {
            id: 5,
            name: 'fw_1_14_0.zip',
            size: 45000,
            apiUrl: 'https://api.github.com/repos/delormej/irt/releases/assets/5',
            browserDownloadUrl:
              'https://github.com/delormej/irt/releases/download/v1.14.0/fw_1_14_0.zip',
            mirrorPath: './firmware/v1.14.0/fw_1_14_0.zip',
          },
        ],
      },
    ];

    const merged = mergeReleaseLists(live, mirrored);
    expect(merged.map((r) => r.tagName)).toEqual(['v1.16.0', 'v1.15.4', 'v1.14.0']);
    expect(merged[0].assets[0].mirrorPath).toBeUndefined();
    expect(merged[1].assets[0].mirrorPath).toBe('./firmware/v1.15.4/fw_1_15_4.zip');
    expect(merged[2].assets[0].mirrorPath).toBe('./firmware/v1.14.0/fw_1_14_0.zip');
  });

  it('falls back to cached mirror when GitHub API fails', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('api.github.com')) {
        return new Response('rate limited', { status: 403 });
      }
      return new Response(
        JSON.stringify({
          generatedAt: '2026-12-14T00:00:00Z',
          repo: 'delormej/irt',
          releases: [
            {
              id: 1,
              tagName: 'v1.15.4',
              name: 'v1.15.4',
              publishedAt: '2026-12-10T00:00:00Z',
              prerelease: false,
              htmlUrl: 'https://github.com/delormej/irt/releases/tag/v1.15.4',
              assets: [
                {
                  id: 10,
                  name: 'fw.zip',
                  size: 1000,
                  apiUrl: 'https://api.github.com/repos/delormej/irt/releases/assets/10',
                  browserDownloadUrl:
                    'https://github.com/delormej/irt/releases/download/v1.15.4/fw.zip',
                  mirrorPath: './firmware/v1.15.4/fw.zip',
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const result = await fetchGithubDfuReleases(mockFetch);
    expect(result.source).toBe('mirror');
    expect(result.warning).toContain('rate limit');
    expect(result.releases).toHaveLength(1);
  });

  it('downloads from same-origin mirrorPath first and parses DfuPackage', async () => {
    const zipBytes = makeSampleDfuZip();
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      seenUrls.push(String(input));
      return new Response(new Uint8Array(zipBytes), { status: 200 });
    };

    const asset: GithubDfuAsset = {
      id: 10,
      name: 'IRT_1_15_4.zip',
      size: zipBytes.length,
      apiUrl: 'https://api.github.com/repos/delormej/irt/releases/assets/10',
      browserDownloadUrl:
        'https://github.com/delormej/irt/releases/download/v1.15.4/IRT_1_15_4.zip',
      mirrorPath: './firmware/v1.15.4/IRT_1_15_4.zip',
    };
    const rel: GithubDfuRelease = {
      id: 1,
      tagName: 'v1.15.4',
      name: 'v1.15.4',
      publishedAt: '2026-12-10T00:00:00Z',
      prerelease: false,
      htmlUrl: 'https://github.com/delormej/irt/releases/tag/v1.15.4',
      assets: [asset],
    };

    const pkg = await downloadGithubDfuAsset(rel, asset, { fetchImpl: mockFetch, isDev: false });
    expect(seenUrls).toEqual(['./firmware/v1.15.4/IRT_1_15_4.zip']);
    expect(pkg.source).toBe('zip');
    expect(pkg.fileName).toBe('IRT_1_15_4.zip');
    expect(Array.from(pkg.firmware)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('uses Vite dev proxy when in dev mode without mirrorPath', async () => {
    const zipBytes = makeSampleDfuZip();
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      seenUrls.push(String(input));
      return new Response(new Uint8Array(zipBytes), { status: 200 });
    };

    const asset: GithubDfuAsset = {
      id: 10,
      name: 'IRT_1_15_4.zip',
      size: zipBytes.length,
      apiUrl: 'https://api.github.com/repos/delormej/irt/releases/assets/10',
      browserDownloadUrl:
        'https://github.com/delormej/irt/releases/download/v1.15.4/IRT_1_15_4.zip',
    };
    const rel: GithubDfuRelease = {
      id: 1,
      tagName: 'v1.15.4',
      name: 'v1.15.4',
      publishedAt: '2026-12-10T00:00:00Z',
      prerelease: false,
      htmlUrl: 'https://github.com/delormej/irt/releases/tag/v1.15.4',
      assets: [asset],
    };

    await downloadGithubDfuAsset(rel, asset, { fetchImpl: mockFetch, isDev: true });
    expect(seenUrls).toEqual(['./gh-release-download/v1.15.4/IRT_1_15_4.zip']);
  });

  it('throws GithubAssetCorsError with direct download URL when browser CORS blocks fetch', async () => {
    const mockFetch: typeof fetch = async () => {
      throw new TypeError('Failed to fetch');
    };

    const asset: GithubDfuAsset = {
      id: 10,
      name: 'IRT_1_16_0.zip',
      size: 1000,
      apiUrl: 'https://api.github.com/repos/delormej/irt/releases/assets/10',
      browserDownloadUrl:
        'https://github.com/delormej/irt/releases/download/v1.16.0/IRT_1_16_0.zip',
    };
    const rel: GithubDfuRelease = {
      id: 2,
      tagName: 'v1.16.0',
      name: 'v1.16.0',
      publishedAt: '2026-12-14T00:00:00Z',
      prerelease: false,
      htmlUrl: 'https://github.com/delormej/irt/releases/tag/v1.16.0',
      assets: [asset],
    };

    await expect(
      downloadGithubDfuAsset(rel, asset, { fetchImpl: mockFetch, isDev: false }),
    ).rejects.toThrow(GithubAssetCorsError);
  });

  it('formats byte sizes cleanly', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1572864)).toBe('1.50 MB');
  });
});
