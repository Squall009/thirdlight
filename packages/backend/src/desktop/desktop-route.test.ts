/**
 * Desktop builds through the export route, over HTTP against a real backend and the real disk: the Electron cache
 * pre-filled with small stand-in zips and the test's pin, the export answered with its builds and sizes, the exports
 * listing naming them, each downloaded byte for byte with its Content-Length, and the refusals (a bad platform, a
 * project token, a release zip that fails its pin). An export without `desktop` answers as it always did.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTempBase } from '../testing';
import { api, AUTHORING_ORIGIN, startBackend, type TestBackend } from '../test-helpers';
import { electronZipName, type DesktopPlatform } from './cache';
import { fakeElectronZip, fakePin } from './fixtures';
import { DESKTOP_BUILD_DIR } from './prune';

const REPO = resolve(import.meta.dirname, '..', '..', '..', '..');
const PID = 'demo-0001';
const VERSION = '9.9.8';

describe('desktop builds through the export route', () => {
  let tb: TestBackend;
  let exportRoot: string;
  let cacheRoot: string;
  const exportUrl = (): string => `${tb.authUrl}/api/v1/admin/projects/${PID}/export`;
  const get = async (path: string, token = tb.authToken): Promise<Response> => fetch(`${tb.authUrl}/api/v1/projects/${PID}/${path}`, { headers: { authorization: `Bearer ${token}`, origin: AUTHORING_ORIGIN } });

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-desktop-route-'));
    cacheRoot = mkdtempSync(join(testTempBase(), 'tl-desktop-cache-'));
    const zips = { 'windows-x64': await fakeElectronZip('windows-x64'), 'linux-x64': await fakeElectronZip('linux-x64') };
    mkdirSync(join(cacheRoot, VERSION));
    for (const [platform, bytes] of Object.entries(zips) as [DesktopPlatform, Uint8Array][]) writeFileSync(join(cacheRoot, VERSION, electronZipName(VERSION, platform)), bytes);
    tb = await startBackend({ exportRoot, engineRoot: REPO, desktopCacheRoot: cacheRoot, desktopElectronPin: fakePin(VERSION, zips) });
  });
  afterAll(async () => {
    await tb.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  it('an export without desktop answers as today (no desktop or pruned field) and makes no build', async () => {
    const r = await api(exportUrl(), { body: {}, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const body = r.json as Record<string, unknown>;
    expect(body['ok']).toBe(true);
    expect('desktop' in body || 'pruned' in body).toBe(false);
    expect(readdirSync(exportRoot).includes(DESKTOP_BUILD_DIR)).toBe(false);
  }, 240_000);

  it('builds both platforms, lists them with sizes and sends each file whole with its Content-Length', async () => {
    const r = await api(exportUrl(), { body: { desktop: { platforms: ['windows-x64', 'linux-x64'] } }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const body = r.json as { outputDir: string; revision: number; desktop: { platform: string; file: string; bytes: number }[]; pruned: unknown[] };
    expect(body.desktop.map((d) => d.platform)).toEqual(['windows-x64', 'linux-x64']);
    expect(body.desktop.map((d) => d.file)).toEqual([`${body.outputDir}-windows-x64.zip`, `${body.outputDir}-linux-x64.tar.gz`]);
    for (const d of body.desktop) expect(d.bytes).toBe(statSync(join(exportRoot, DESKTOP_BUILD_DIR, d.file)).size);
    expect(body.pruned).toEqual([]);

    const listing = (await (await get('exports')).json()) as { exports: { dir: string }[]; desktop: { file: string; platform: string; revision: number; bytes: number; mtimeMs: number }[] };
    expect(listing.exports.map((e) => e.dir)).toContain(body.outputDir);
    expect(listing.desktop.map((d) => [d.file, d.platform, d.revision, d.bytes]).sort()).toEqual(body.desktop.map((d) => [d.file, d.platform, body.revision, d.bytes]).sort());

    for (const d of body.desktop) {
      const res = await get(`exports/desktop/${encodeURIComponent(d.file)}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-length')).toBe(String(d.bytes));
      expect(res.headers.get('content-type')).toBe(d.file.endsWith('.zip') ? 'application/zip' : 'application/gzip');
      const got = new Uint8Array(await res.arrayBuffer());
      expect(Buffer.compare(got, readFileSync(join(exportRoot, DESKTOP_BUILD_DIR, d.file)))).toBe(0);
    }
    // Names that are not this project's builds are not files of the route.
    for (const bad of ['other-game%40r1-linux-x64.tar.gz', '..%2F..%2Fsecret', `${PID}%40r999-linux-x64.tar.gz`, `${PID}%40r1-linux-x64.zip`]) expect((await get(`exports/desktop/${bad}`)).status, bad).toBe(404);
  }, 240_000);

  it('refuses a bad platform list and a project token, as the export route always did', async () => {
    for (const desktop of [{ platforms: ['macos-arm64'] }, { platforms: [] }, { platforms: ['linux-x64', 'linux-x64'] }, { platforms: 'linux-x64' }, {}, { platforms: ['linux-x64'], extra: 1 }]) {
      const r = await api(exportUrl(), { body: { desktop }, token: tb.adminToken, origin: null });
      expect(r.status, JSON.stringify(desktop)).toBe(400);
    }
    const today = await api(exportUrl(), { body: {}, token: tb.authToken, origin: null });
    const withDesktop = await api(exportUrl(), { body: { desktop: { platforms: ['linux-x64'] } }, token: tb.authToken, origin: null });
    expect(today.status).not.toBe(200);
    expect([withDesktop.status, (withDesktop.json as { error?: { code?: string } }).error?.code]).toEqual([today.status, (today.json as { error?: { code?: string } }).error?.code]);
  }, 60_000);

  it('a release zip that fails its pin keeps the web export and answers desktop_package_failed naming the platform', async () => {
    const linux = join(cacheRoot, VERSION, electronZipName(VERSION, 'linux-x64'));
    writeFileSync(linux, 'not the pinned zip');
    const r = await api(exportUrl(), { body: { desktop: { platforms: ['windows-x64', 'linux-x64'] } }, token: tb.adminToken, origin: null });
    expect(r.status).toBe(503);
    const body = r.json as { ok: boolean; outputDir: string; error: { code: string; platform: string; reason: string }; desktop: { platform: string }[] };
    expect([body.ok, body.error.code, body.error.platform, body.error.reason]).toEqual([false, 'desktop_package_failed', 'linux-x64', 'desktop_electron_checksum']);
    expect(body.desktop.map((d) => d.platform)).toEqual(['windows-x64']);
    expect(statSync(join(exportRoot, body.outputDir)).isDirectory()).toBe(true);
    expect(readdirSync(join(cacheRoot, VERSION))).toEqual([electronZipName(VERSION, 'windows-x64')]);
    expect(readdirSync(join(exportRoot, DESKTOP_BUILD_DIR)).filter((f) => f.startsWith('.'))).toEqual([]);
  }, 240_000);
});
