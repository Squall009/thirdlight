/**
 * A far-work pause holds through a scripted build, against a real backend over HTTP (its far jobs in their worker):
 * a world made and its far cache built, then its far work paused; a heightmap import, many paint fills, a release of
 * the world and its rename start no whole far build, no far follow and no fine bake (counted on the backend's far
 * jobs), and the far route answers `paused` under the world's new name. Resumed, the cache is built whole once and
 * equals one built from scratch on the same world. A delete, and the project's close, drop the pause.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase, tiffValues } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { VOXEL_ROLE } from '@thirdlight/voxel';
import { buildFarCache, farCacheDir, farCacheFiles, readFarCacheManifest, readVoxelWorldManifest, type VoxelWorlds } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope, newRequestId } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8597';
const TOKEN = 'far-pause-token';
const PROJECT = 'farpause';
const GROUND = 6;
const ROCK = 7;
/** Paint fills sent while paused: a scripted build's many small writes. */
const FILLS = 40;
/** Tries of the far route, 100 ms apart: far past a whole build of these small worlds. */
const FAR_TRIES = 600;

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let projectDir = '';
const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const voxelOp = (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'vitest' }, args });
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await voxelOp(op, args);
  expect(r.status, `${op}: ${JSON.stringify(r.json).slice(0, 400)}`).toBe(200);
  return r.json;
};
const farUrl = (world: string): string => `${base()}/api/v1/projects/${PROJECT}/voxels/${world}/far`;
const farWork = async (world: string, run: boolean): Promise<number> => {
  const r = await fetch(`${farUrl(world)}/bake`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ run }) });
  await r.arrayBuffer();
  return r.status;
};
/** The far route once: its status and answer. */
const farOnce = async (world: string): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(farUrl(world), { headers: auth });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
/** The far route until it answers the cache. */
async function farBuilt(world: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < FAR_TRIES; i++) {
    const r = await farOnce(world);
    if (r.status === 200) return r.json;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`the far route never answered world ${world}'s cache`);
}
const worlds = (): VoxelWorlds => (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;
const paint = (world: string, i: number): Promise<{ status: number; json: Record<string, unknown> }> => {
  // A box of its own per fill (cells −32 … 31 across), on the ground's top row: each one changes cells.
  const x = -32 + (i % 8) * 8;
  const z = -32 + Math.floor(i / 8) * 8;
  return voxelOp('editVoxels', { world, command: { v: 5, grid: 0, kind: 'fill', min: [x, 3, z], max: [x + 2, 3, z + 2], mode: 'paint', voxel: { material: ROCK, role: VOXEL_ROLE.terrain, wetness: 0 } } });
};
const flat = (world: string): Promise<Record<string, unknown>> => ok('createVoxelWorld', { world, start: { kind: 'flat', height: 2, material: GROUND, min: [-16, -16], max: [16, 16] } });

/** The backend's far jobs, each kind of work counted (each still runs). */
function countJobs(): { builds: number; rebuilds: number; fine: number } {
  const jobs = (worlds() as unknown as { farJobs: Record<'build' | 'rebuild' | 'bakeFine', (...a: unknown[]) => unknown> }).farJobs;
  const counts = { builds: 0, rebuilds: 0, fine: 0 };
  const wrap = (name: 'build' | 'rebuild' | 'bakeFine', count: keyof typeof counts): void => {
    const real = jobs[name].bind(jobs);
    jobs[name] = (...a: unknown[]) => {
      counts[count]++;
      return real(...a);
    };
  };
  wrap('build', 'builds');
  wrap('rebuild', 'rebuilds');
  wrap('bakeFine', 'fine');
  return counts;
}

/** Every file of a far cache by its path in the cache and its bytes' hex. */
function cacheBytes(dir: string): Record<string, string> {
  return Object.fromEntries(farCacheFiles(dir).map((f) => [f, readFileSync(join(dir, f)).toString('hex')]));
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-far-pause-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8598', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Far pause').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  for (const [materialId, id] of [['turf', GROUND], ['rock', ROCK]] as const) {
    const r = await post(commandEnvelope('setMaterial', PROJECT, await revision(), { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'terrain' } } }, null));
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a far-work pause', () => {
  it('holds through an import, paint fills, a release and a rename; resumed, one whole build equal to one from scratch', async () => {
    await flat('draft');
    await farBuilt('draft');
    const counts = countJobs();
    expect(await farWork('draft', false)).toBeLessThan(300);

    // The import: 16 × 16 pixels of 1 m, 5 m high, over the flat ground.
    mkdirSync(join(projectDir, 'maps'), { recursive: true });
    writeFileSync(join(projectDir, 'maps', 'mesa.tif'), tiffValues(16, 16, new Float32Array(256).fill(5), -9999));
    const imported = await ok('importHeightmap', { world: 'draft', image: 'maps/mesa.tif', metresPerPixel: 1, heights: { metresPerUnit: 1 }, origin: [-8, -8], material: GROUND });
    expect(imported['far']).toBeNull();

    for (let i = 0; i < FILLS; i++) {
      const r = await paint('draft', i);
      expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
      expect(r.json['far'], `fill ${i}`).toEqual({ stale: expect.stringMatching(/paused/) });
    }
    const paused = await farOnce('draft');
    expect(paused.status).toBe(202);
    expect((paused.json['error'] as { code: string; message: string }).code).toBe('far_cache_building');
    expect((paused.json['error'] as { message: string }).message).toMatch(/paused: resume it to go on/);

    // A release (the world closed; the next read opens it again) keeps the pause.
    await worlds().release(PROJECT, 'draft');
    expect((await farOnce('draft')).status).toBe(202);

    // The rename moves the pause to the new name.
    const renamed = await ok('renameVoxelWorld', { world: 'draft', to: 'map' });
    expect(renamed).toMatchObject({ world: 'map', moved: { from: 'draft', to: 'map' } });
    const moved = await farOnce('map');
    expect(moved.status).toBe(202);
    expect((moved.json['error'] as { message: string }).message).toMatch(/paused: resume it to go on/);
    expect(counts).toEqual({ builds: 0, rebuilds: 0, fine: 0 });

    // Resumed: one whole build, at the world's revision, equal to one built from scratch on the same world.
    expect(await farWork('map', true)).toBeLessThan(300);
    const built = await farBuilt('map');
    const worldDir = join(projectDir, 'voxels', 'map');
    const rev = readVoxelWorldManifest(worldDir).revision;
    expect((built['manifest'] as { revision: number }).revision).toBe(rev);
    expect(counts).toEqual({ builds: 1, rebuilds: 0, fine: 0 });
    const scratch = join(root, 'scratch-far');
    await buildFarCache(worldDir, scratch);
    expect(readFarCacheManifest(scratch).revision).toBe(rev);
    const farDir = farCacheDir(projectDir, 'map');
    expect(Object.keys(cacheBytes(farDir)).length).toBeGreaterThan(1);
    expect(cacheBytes(farDir)).toEqual(cacheBytes(scratch));

    // Not paused any more: a write is followed again.
    const followed = await paint('map', FILLS);
    expect(followed.json['far']).toEqual({ queued: expect.anything() });
  }, 180_000);

  it('a delete drops the pause; so does the project’s close', async () => {
    await flat('spare');
    await farBuilt('spare');
    expect(await farWork('spare', false)).toBeLessThan(300);
    await ok('deleteVoxelWorld', { world: 'spare' });
    // A world made again under the name is not paused: its far cache is built.
    await flat('spare');
    await farBuilt('spare');

    expect(await farWork('spare', false)).toBeLessThan(300);
    expect((await paint('spare', 1)).json['far']).toEqual({ stale: expect.stringMatching(/paused/) });
    worlds().close(PROJECT);
    expect((await paint('spare', 2)).json['far']).not.toEqual({ stale: expect.stringMatching(/paused/) });
    await farBuilt('spare');
  }, 180_000);
});
