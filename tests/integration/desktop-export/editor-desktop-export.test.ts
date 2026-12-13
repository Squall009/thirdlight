/**
 * The export dialog's desktop builds, as the editor's session model drives them: the choice is none the first time
 * and the last one after, the export route gets exactly the chosen platforms, and the answer is read into the
 * builds with their sizes, what was pruned, and a failure naming its platform and reason. Over HTTP against a real
 * backend on the real disk (the Electron cache pre-filled with small stand-in zips and the test's pin).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testTempBase } from '../../../packages/backend/src/testing';
import { api, AUTHORING_ORIGIN, mkRequestId, PREVIEW_ORIGIN, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { electronZipName } from '../../../packages/backend/src/desktop/cache';
import { fakeElectronZip, fakePin } from '../../../packages/backend/src/desktop/fixtures';
import { DESKTOP_BUILD_DIR } from '../../../packages/backend/src/desktop/prune';
import { SessionClient } from '../../../packages/editor/src/session/client';
import {
  DESKTOP_CHOICE_KEY,
  exportRequestBody,
  loadDesktopChoice,
  readDesktopListing,
  readExportAnswer,
  saveDesktopChoice,
  toggleDesktopPlatform,
  type DesktopPlatform,
} from '../../../packages/editor/src/session/desktop-export';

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
    expect(loadDesktopChoice(storage)).toEqual([]);
    let choice = toggleDesktopPlatform([], 'linux-x64', true);
    choice = toggleDesktopPlatform(choice, 'windows-x64', true);
    expect(saveDesktopChoice(storage, choice)).toEqual(['windows-x64', 'linux-x64']);
    expect(loadDesktopChoice(storage)).toEqual(['windows-x64', 'linux-x64']);
    saveDesktopChoice(storage, toggleDesktopPlatform(choice, 'windows-x64', false));
    expect(loadDesktopChoice(storage)).toEqual(['linux-x64']);
    for (const bad of ['{', '"linux-x64"', '["macos-arm64"]', 'null']) {
      storage.map.set(DESKTOP_CHOICE_KEY, bad);
      expect(loadDesktopChoice(storage), bad).toEqual([]);
    }
    expect(loadDesktopChoice(null)).toEqual([]);
  });

  it('sends {} with no platform and each chosen platform once, in the protocol order', () => {
    expect(exportRequestBody([])).toEqual({});
    expect(exportRequestBody(['linux-x64', 'windows-x64', 'linux-x64'])).toEqual({ desktop: { platforms: ['windows-x64', 'linux-x64'] } });
  });

  it('reads an answer without desktop builds as an empty list, and drops malformed rows', () => {
    expect(readExportAnswer({ ok: true, outputDir: 'p@r3', revision: 3, files: ['a', 'b'] })).toEqual({ outputDir: 'p@r3', revision: 3, files: 2, desktop: [], pruned: [] });
    const listing = readDesktopListing({ desktop: [{ file: 'a', platform: 'linux-x64', revision: 1, bytes: 5, mtimeMs: 1 }, { file: 'b', platform: 'macos', revision: 2, bytes: 5, mtimeMs: 2 }, { file: 'c', platform: 'windows-x64', revision: 2, bytes: 7, mtimeMs: 3 }] });
    expect(listing.map((b) => b.file)).toEqual(['c', 'a']);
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
    tb = await startBackend({ exportRoot, engineRoot: REPO, desktopCacheRoot: cacheRoot, desktopElectronPin: fakePin(VERSION, zips) });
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

  it('a first export (no choice) sends {} and lists no desktop build', async () => {
    const storage = memoryStorage();
    const r = await client.exportProject(loadDesktopChoice(storage));
    expect(r.error, JSON.stringify(r.error)).toBeUndefined();
    expect(sent.at(-1)).toEqual({});
    expect([r.desktop.length, r.pruned.length, r.files > 0, typeof r.outputDir]).toEqual([0, 0, true, 'string']);
    const listed = await client.listDesktopBuilds();
    expect(listed).toEqual({ ok: true, builds: [] });
  }, 240_000);

  it('the remembered choice builds both platforms; the dialog lists them with sizes, downloads them, and reports what the next export pruned', async () => {
    const storage = memoryStorage();
    saveDesktopChoice(storage, ['linux-x64', 'windows-x64']);
    const first = await client.exportProject(loadDesktopChoice(storage));
    expect(sent.at(-1)).toEqual({ desktop: { platforms: ['windows-x64', 'linux-x64'] } });
    expect(first.error, JSON.stringify(first.error)).toBeUndefined();
    expect(first.desktop.map((d) => d.platform)).toEqual(['windows-x64', 'linux-x64']);
    for (const d of first.desktop) expect(d.bytes).toBe(statSync(join(exportRoot, DESKTOP_BUILD_DIR, d.file)).size);

    const listed = await client.listDesktopBuilds();
    if (!listed.ok) throw new Error(listed.error.message);
    expect(listed.builds.map((b) => [b.file, b.bytes, b.revision]).sort()).toEqual(first.desktop.map((d) => [d.file, d.bytes, first.revision]).sort());
    for (const d of first.desktop) {
      const blob = await client.fetchDesktopBuild(d.file);
      expect(blob.size).toBe(d.bytes);
      expect(Buffer.compare(new Uint8Array(await blob.arrayBuffer()), readFileSync(join(exportRoot, DESKTOP_BUILD_DIR, d.file)))).toBe(0);
    }

    // A change makes a new revision; its builds replace the older ones, and the answer names those with their sizes.
    const made = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, {
      body: { op: 'createScene', projectId: PID, requestId: mkRequestId(), expectedRevision: first.revision, args: { sceneId: 'level-two', name: 'Level two' }, origin: { kind: 'mcp', clientId: 'test' } },
      token: tb.authToken,
      origin: null,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const second = await client.exportProject(['windows-x64', 'linux-x64']);
    expect(second.error, JSON.stringify(second.error)).toBeUndefined();
    expect(second.revision).toBeGreaterThan(first.revision!);
    expect(second.pruned.map((b) => [b.file, b.bytes]).sort()).toEqual(first.desktop.map((d) => [d.file, d.bytes]).sort());
    const after = await client.listDesktopBuilds();
    expect(after.ok && after.builds.map((b) => b.revision)).toEqual([second.revision, second.revision]);
  }, 240_000);

  it('a failing platform shows its reason beside the web export and the builds made before it', async () => {
    writeFileSync(join(cacheRoot, VERSION, electronZipName(VERSION, 'linux-x64')), 'not the pinned zip');
    const r = await client.exportProject(['windows-x64', 'linux-x64']);
    expect(r.error).toMatchObject({ code: 'desktop_package_failed', platform: 'linux-x64', reason: 'desktop_electron_checksum' });
    expect(typeof r.outputDir).toBe('string');
    expect(r.desktop.map((d) => d.platform)).toEqual(['windows-x64']);
  }, 240_000);
});
