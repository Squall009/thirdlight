/**
 * A material binding a voxel texture set starts its map files' encodes in
 * the background, over HTTP against the real backend and its disk: the
 * command answers before anything is checked or encoded, the encodes then
 * run (one a (map, image) of the set), and the files a build or a view asks
 * for after them are found made: nothing more is encoded.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encodeRgbaPng } from './image-thumbnail';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const SIDE = 16;

const image = (r: number, g: number, b: number): Uint8Array => encodeRgbaPng(new Uint8Array(SIDE * SIDE * 4).map((_, p) => [r, g, b, 255][p % 4]!), SIDE, SIDE);

describe('voxel map files started when a material binds a set', () => {
  let tb: TestBackend;
  let exportRoot: string;
  const game = (...rel: string[]): string => join(tb.root, 'data', 'projects', PID, ...rel);
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = async (op: string, args: Record<string, unknown>): Promise<void> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'voxel-map-prefetch-test' }, args }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  };
  const maps = (): { encoded: number; cached: number; asGiven: number } => ({ ...tb.backend._test.textureSlots.voxelMapStats! });

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-voxel-prefetch-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
    mkdirSync(game('assets', 'sets'), { recursive: true });
    writeFileSync(game('assets', 'sets', 'stone-albedo.png'), image(120, 110, 100));
    writeFileSync(game('assets', 'sets', 'stone-normal.png'), image(128, 128, 255));
    writeFileSync(game('assets', 'sets', 'stone-orm.png'), image(255, 200, 0));
    await command('importAssets', { folder: 'assets/sets' });
  }, 120_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('starts one encode a map after the command answered, and a build after them encodes nothing', async () => {
    const prefetch = tb.backend._test.voxelMapPrefetch;
    // The import itself names no set yet: nothing to make.
    await vi.waitFor(() => expect(prefetch.stats.checks).toBeGreaterThan(0));
    expect(prefetch.stats.asked).toBe(0);
    const checks = prefetch.stats.checks;
    // The check's timer held while the command runs: the answer must come back without it.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await command('setMaterial', { material: { materialId: 'stone', name: 'stone', shader: 'standard', params: {}, textures: {}, voxel: { id: 1, use: 'construction', surfaces: { wall: { albedo: 'stone-albedo', normal: 'stone-normal', orm: 'stone-orm' } } } } });
      expect([prefetch.stats.checks, prefetch.stats.asked, maps().encoded]).toEqual([checks, 0, 0]);
      vi.runOnlyPendingTimers();
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(maps().encoded).toBe(3), { timeout: 60_000, interval: 50 });
    expect(prefetch.stats.asked).toBe(3);
    // What a build and the views ask for after it finds every file made.
    const before = maps().cached;
    for (const map of ['albedo', 'normal', 'orm']) {
      const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/textures/voxel-map`, { body: { texture: `stone-${map}`, map }, token: tb.adminToken, origin: null });
      expect(r.status).toBe(200);
    }
    expect([maps().encoded, maps().cached - before]).toEqual([3, 3]);
  }, 120_000);
});
