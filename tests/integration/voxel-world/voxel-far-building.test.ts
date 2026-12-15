/**
 * A page's far source while the backend builds the far cache, against a real backend over HTTP: the world's far work
 * paused before its first read, so the far route answers 202 `far_cache_building`; the page's far source (RangeWorld,
 * as Play opens one) then says it is building, in the backend's words, and its index stays pending. Resumed, the build
 * lands, the route answers 200 with the manifest, the index resolves and the source no longer says building.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, type FarNodeIndex } from '@thirdlight/voxel';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RangeWorld } from '../../../packages/editor/src/voxel-world/range-world';
import { flatGround } from '../../../tools/voxel-bench/scenes';

const ORIGIN = 'http://127.0.0.1:8523';
const TOKEN = 'far-building-token';
const PROJECT = 'farbuilding';
const WORLD = 'ground';
const WORLD_ID = '2a3b4c5d6e7f80918273645546372819';
const grid = chunkGrid(32);

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
const opened: RangeWorld[] = [];

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const worldUrl = (): string => `${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}`;
const farWork = async (run: boolean): Promise<number> => (await fetch(`${worldUrl()}/far/bake`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ run }) })).status;

beforeAll(async () => {
  // The world's pool starts module workers; nothing is derived here, so a stand-in answers nothing.
  vi.stubGlobal('Worker', class {
    postMessage(): void {}
    addEventListener(): void {}
    terminate(): void {}
  });
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-far-building-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8524', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Far building').ok).toBe(true);
  const s = createWorldStore(grid);
  flatGround(s, -48, 48, -48, 48, 6, -3);
  writeVoxelWorld(join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
}, 60_000);

afterAll(async () => {
  for (const w of opened) w.pool.close();
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a page’s far source while the backend builds the far cache', () => {
  it('202 far_cache_building: building, in the backend’s words, index pending; 200 after the build: index read, building cleared', async () => {
    // Paused before any far read: the build does not start, the route answers 202.
    expect(await farWork(false)).toBe(202);
    const first = await fetch(`${worldUrl()}/far`, { headers: auth });
    expect(first.status).toBe(202);
    expect(((await first.json()) as { error: { code: string } }).error.code).toBe('far_cache_building');

    const w = await RangeWorld.open({ url: worldUrl(), headers: auth, workerUrl: 'stand-in.js', workers: 1 });
    opened.push(w);
    let index: FarNodeIndex | null = null;
    void w.far.index().then((i) => (index = i));
    for (let i = 0; i < 200 && w.far.building?.() !== true; i++) await new Promise((ok) => setTimeout(ok, 10));
    expect(w.far.building?.()).toBe(true);
    expect(w.far.buildingWords?.()).toMatch(/^voxel world ground's far cache is being built \(.*\d+ region columns written; paused: resume it to go on\); ask again shortly$/);
    expect(index).toBeNull();
    expect(w.far.opened()).toBe(false);

    // Resumed: the build lands, the next poll reads the manifest.
    expect(await farWork(true)).toBeLessThan(300);
    for (let i = 0; i < 600 && index === null; i++) await new Promise((ok) => setTimeout(ok, 100));
    expect(index).not.toBeNull();
    expect(w.far.building?.()).toBe(false);
    expect(w.far.buildingWords?.()).toBeNull();
    expect(w.far.opened()).toBe(true);
    const final = await fetch(`${worldUrl()}/far`, { headers: auth });
    expect(final.status).toBe(200);
  }, 120_000);
});
