/**
 * What the export dialog packs beside the web export, as the editor's session model drives it: the choice is none the
 * first time and the last one after, the export route gets exactly the chosen platforms (a server only for a game that
 * is played online), and the answer is read into the builds with their sizes, what was pruned, and a failure naming
 * its build and reason. Over HTTP against a real backend on the real disk (the caches of Electron and Node pre-filled
 * with small stand-ins and the test's pins).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testTempBase } from '../../../packages/backend/src/testing';
import { api, AUTHORING_ORIGIN, mkRequestId, PREVIEW_ORIGIN, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { electronZipName, type DesktopPlatform } from '../../../packages/backend/src/desktop/cache';
import { fakeElectronZip, fakeNodeRelease, fakePin } from '../../../packages/backend/src/desktop/fixtures';
import { DESKTOP_BUILD_DIR } from '../../../packages/backend/src/desktop/prune';
import { SessionClient } from '../../../packages/editor/src/session/client';
import {
  askedBuilds,
  choiceKey,
  exportRequestBody,
  loadBuildChoice,
  NO_BUILDS,
  readBuildListing,
  readExportAnswer,
  saveBuildChoice,
  toggleBuild,
  type BuildChoice,
} from '../../../packages/editor/src/session/export-builds';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const VERSION = '9.9.7';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

describe('the export dialog session model', () => {
  it('offers no platform the first time, then the last choice; a bad stored value is no choice', () => {
    const storage = memoryStorage();
    expect(loadBuildChoice(storage)).toEqual(NO_BUILDS);
    let choice = toggleBuild(NO_BUILDS, 'desktop', 'linux-x64', true);
    choice = toggleBuild(choice, 'desktop', 'windows-x64', true);
    choice = toggleBuild(choice, 'server', 'linux-arm64', true);
    const all: BuildChoice = { desktop: ['windows-x64', 'linux-x64'], server: ['linux-arm64'] };
    expect(saveBuildChoice(storage, choice)).toEqual(all);
    expect(loadBuildChoice(storage)).toEqual(all);
    saveBuildChoice(storage, toggleBuild(choice, 'desktop', 'windows-x64', false));
    expect(loadBuildChoice(storage)).toEqual({ ...all, desktop: ['linux-x64'] });
    for (const bad of ['{', '"linux-x64"', '["macos-arm64"]', 'null']) {
      storage.map.set(choiceKey('desktop'), bad);
      expect(loadBuildChoice(storage), bad).toEqual({ ...all, desktop: [] });
    }
    expect(loadBuildChoice(null)).toEqual(NO_BUILDS);
  });

  it('sends {} with no platform and each chosen platform once, in the protocol order; no server of a game for one machine', () => {
    expect(exportRequestBody(NO_BUILDS)).toEqual({});
    const choice: BuildChoice = { desktop: ['linux-x64', 'windows-x64', 'linux-x64'], server: ['linux-arm64', 'windows-x64'] };
    expect(exportRequestBody(askedBuilds(choice, true))).toEqual({ desktop: { platforms: ['windows-x64', 'linux-x64'] }, server: { platforms: ['windows-x64', 'linux-arm64'] } });
    expect(exportRequestBody(askedBuilds(choice, false))).toEqual({ desktop: { platforms: ['windows-x64', 'linux-x64'] } });
  });

  it('reads an answer without builds as an empty list, and drops malformed rows', () => {
    expect(readExportAnswer({ ok: true, outputDir: 'p@r3', revision: 3, files: ['a', 'b'] })).toEqual({ outputDir: 'p@r3', revision: 3, files: 2, builds: [], pruned: [] });
    const listing = readBuildListing({
      desktop: [{ file: 'a', platform: 'linux-x64', revision: 1, bytes: 5, mtimeMs: 1 }, { file: 'b', platform: 'macos', revision: 2, bytes: 5, mtimeMs: 2 }, { file: 'c', platform: 'windows-x64', revision: 2, bytes: 7, mtimeMs: 3 }],
      server: [{ file: 'd', platform: 'linux-arm64', revision: 2, bytes: 9, mtimeMs: 4 }, { file: 'e', platform: 'linux-arm64', bytes: 9 }],
    });
    expect(listing.map((b) => [b.kind, b.file])).toEqual([['server', 'd'], ['desktop', 'c'], ['desktop', 'a']]);
    expect(readExportAnswer(null).error?.code).toBe('network');
  });
});

describe('the export dialog against a real backend', () => {
  let tb: TestBackend;
  let exportRoot: string;
  let cacheRoot: string;
  let client: SessionClient;
  /** Every export route body the client sent. */
  const sent: unknown[] = [];

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-editor-desktop-'));
    cacheRoot = mkdtempSync(join(testTempBase(), 'tl-editor-desktop-cache-'));
    const zips = { 'windows-x64': await fakeElectronZip('windows-x64'), 'linux-x64': await fakeElectronZip('linux-x64') };
    mkdirSync(join(cacheRoot, VERSION));
    for (const [platform, bytes] of Object.entries(zips) as [DesktopPlatform, Uint8Array][]) writeFileSync(join(cacheRoot, VERSION, electronZipName(VERSION, platform)), bytes);
    const serverNodePin = await fakeNodeRelease(join(cacheRoot, 'node'), VERSION, new Uint8Array(1000), ['linux-arm64']);
    tb = await startBackend({ exportRoot, engineRoot: REPO, desktopCacheRoot: cacheRoot, desktopElectronPin: fakePin(VERSION, zips), serverNodePin });
    // The editor's page origin is the deployment's authoring origin; here the API is on a random port, so the
    // request goes to the real backend with the page's origin, as a browser sends it.
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const headers = { ...(init.headers as Record<string, string>) };
      if (headers['origin'] !== undefined) headers['origin'] = AUTHORING_ORIGIN;
      if (url.endsWith('/export') && typeof init.body === 'string') sent.push(JSON.parse(init.body));
      return realFetch(url, { ...init, headers });
    });
    client = new SessionClient(
      { projectId: PID, authoringOrigin: tb.authUrl, previewOrigin: PREVIEW_ORIGIN, authoringToken: tb.adminToken },
      { onState: () => undefined, onSceneChanged: () => undefined, onPlayStarted: () => undefined, onPlayStopped: () => undefined },
      'sess-' + '0'.repeat(32),
    );
  }, 60_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    await tb.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
    rmSync(cacheRoot, { recursive: true, force: true });
  });

  /** One command at the project's revision; answers the revision after it. */
  const command = async (op: string, args: Record<string, unknown>): Promise<void> => {
    const at = tb.backend._test.service.readCapturedV3(PID);
    if (!at.ok) throw new Error(at.error.code);
    const made = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, requestId: mkRequestId(), expectedRevision: at.read.revision, args, origin: { kind: 'mcp', clientId: 'test' } }, token: tb.authToken, origin: null });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
  };

  it('a first export (no choice) sends {} and lists no build', async () => {
    const storage = memoryStorage();
    const r = await client.exportProject(loadBuildChoice(storage));
    expect(r.error, JSON.stringify(r.error)).toBeUndefined();
    expect(sent.at(-1)).toEqual({});
    expect([r.builds.length, r.pruned.length, r.files > 0, typeof r.outputDir]).toEqual([0, 0, true, 'string']);
    const listed = await client.listBuilds();
    expect(listed).toEqual({ ok: true, builds: [] });
  }, 240_000);

  it('the remembered choice is packed; the dialog lists it with sizes, downloads it, and reports what the next export pruned', async () => {
    await command('setPlayers', { players: { max: 4 } });
    await command('setOnline', { online: {} });
    const storage = memoryStorage();
    saveBuildChoice(storage, { desktop: ['linux-x64', 'windows-x64'], server: ['linux-arm64'] });
    const first = await client.exportProject(askedBuilds(loadBuildChoice(storage), true));
    expect(sent.at(-1)).toEqual({ desktop: { platforms: ['windows-x64', 'linux-x64'] }, server: { platforms: ['linux-arm64'] } });
    expect(first.error, JSON.stringify(first.error)).toBeUndefined();
    expect(first.builds.map((d) => [d.kind, d.platform])).toEqual([['desktop', 'windows-x64'], ['desktop', 'linux-x64'], ['server', 'linux-arm64']]);
    for (const d of first.builds) expect(d.bytes).toBe(statSync(join(exportRoot, DESKTOP_BUILD_DIR, d.file)).size);

    const listed = await client.listBuilds();
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.builds.map((b) => [b.file, b.bytes, b.revision]).sort()).toEqual(first.builds.map((d) => [d.file, d.bytes, first.revision]).sort());
    for (const d of first.builds) {
      const blob = await client.fetchBuild(d.file);
      expect(blob.size).toBe(d.bytes);
      expect(Buffer.compare(new Uint8Array(await blob.arrayBuffer()), readFileSync(join(exportRoot, DESKTOP_BUILD_DIR, d.file)))).toBe(0);
    }

    // A change makes a new revision; its builds replace the older ones, and the answer names those with their sizes.
    await command('createScene', { sceneId: 'level-two', name: 'Level two' });
    const second = await client.exportProject({ desktop: ['windows-x64', 'linux-x64'], server: [] });
    expect(second.error, JSON.stringify(second.error)).toBeUndefined();
    expect(second.revision).toBeGreaterThan(first.revision!);
    expect(second.pruned.map((b) => [b.file, b.bytes]).sort()).toEqual(first.builds.filter((d) => d.kind === 'desktop').map((d) => [d.file, d.bytes]).sort());
    const after = await client.listBuilds();
    expect(after.ok && after.builds.map((b) => [b.kind, b.revision])).toEqual([['desktop', second.revision], ['desktop', second.revision], ['server', first.revision]]);
  }, 240_000);

  it('a failing build shows its reason beside the web export and the builds made before it', async () => {
    writeFileSync(join(cacheRoot, VERSION, electronZipName(VERSION, 'linux-x64')), 'not the pinned zip');
    const r = await client.exportProject({ desktop: ['windows-x64', 'linux-x64'], server: ['linux-arm64'] });
    expect(r.error).toMatchObject({ code: 'desktop_package_failed', build: 'Linux and Steam Deck', reason: 'desktop_electron_checksum' });
    expect(typeof r.outputDir).toBe('string');
    expect(r.builds.map((d) => [d.kind, d.platform])).toEqual([['desktop', 'windows-x64']]);
    writeFileSync(join(cacheRoot, 'node', VERSION, `node-v${VERSION}-linux-arm64.tar.gz`), 'not the pinned archive');
    const server = await client.exportProject({ desktop: [], server: ['linux-arm64'] });
    expect(server.error).toMatchObject({ code: 'server_package_failed', build: 'Server for Linux on ARM (a Raspberry Pi)', reason: 'server_node_checksum' });
  }, 240_000);
});
