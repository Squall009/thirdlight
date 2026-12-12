/**
 * A world's sea set after the backend started again, against real backends over HTTP on one data root (a world of
 * flat ground over x, z 0 … 79 and a plateau over x, z 160 … 511 with air under them, a sea bed of rock under the whole
 * region; its far cache built with no sea by the first backend): a sea set as the first command a new backend applies
 * is built into the far cache (its mask beside it, its liquid channel and nodes), equal to a whole build with it; and
 * after another start, with the world read first by a stroke, a new sea level set is built in the same way. A backend
 * that took the first scene change it saw as the seas' starting point left the cache without the sea: the picture
 * runs' far sea (set just before Play on a staging started for the run) was missing.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore } from '@thirdlight/voxel';
import { buildFarCache, FAR_COLUMNS_FOLDER, FAR_REBUILT_FOLDER, farCacheDir, FarWorldSource, readSeaMask, worldSeaMask, writeVoxelWorld, type VoxelWorlds } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8573';
const TOKEN = 'sea-restart-token';
const PROJECT = 'seas-restart';
const WORLD = 'coast';
const WORLD_ID = '5b4b5c6d7e8f90a1b2c3d4e5f6a7b8c9';
const WATER = 5;
const grid = chunkGrid(32);
const WATER_MATERIAL = { materialId: 'mat-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: WATER, use: 'liquid' } };
const ROCK_MATERIAL = { materialId: 'mat-rock', name: 'Rock', shader: 'standard', params: {}, textures: {}, voxel: { id: 1, use: 'terrain' } };

let root = '';
let dataRoot = '';
let projectDir = '';
let worldEntity = '';

/** A backend over the shared data root, with its calls. */
async function start(): Promise<{ backend: Backend; teardown: () => Promise<void>; post: (body: Record<string, unknown>) => Promise<{ status: number; json: Record<string, unknown> }>; cmd: (op: string, args: Record<string, unknown>) => Promise<{ status: number; json: Record<string, unknown> }>; far: () => Promise<Record<string, unknown>>; revision: () => Promise<number> }> {
  const tb = await createTestBackend({ dataRoot, authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8574', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], engineRoot: REPO });
  const base = `http://127.0.0.1:${tb.backend.portAuthoring}/api/v1/projects/${PROJECT}`;
  const headers = { authorization: `Bearer ${TOKEN}`, connection: 'close' };
  const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
    const r = await fetch(`${base}/commands`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };
  const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number, args, null));
  const far = async (): Promise<Record<string, unknown>> => {
    for (let i = 0; i < 240; i++) {
      const info = (await (await fetch(`${base}/voxels/${WORLD}/far`, { headers })).json()) as Record<string, unknown>;
      if (info['ok'] === true) return info;
      await new Promise((ok) => setTimeout(ok, 250));
    }
    throw new Error('the far cache was not built');
  };
  const revision = async (): Promise<number> => ((await (await fetch(`${base}/voxels/${WORLD}`, { headers })).json()) as { manifest: { revision: number } }).manifest.revision;
  return { backend: tb.backend, teardown: tb.teardown, post, cmd, far, revision };
}

const worldsOf = (b: Backend): VoxelWorlds => (b._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;

/** Every file under a far cache folder but its manifest, its rebuilt store and the mask, relative path → base64. */
function cacheFiles(dir: string, sub = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (rel === FAR_REBUILT_FOLDER || rel === FAR_COLUMNS_FOLDER || rel === 'far.json' || rel === 'sea.bin') continue;
    if (e.isDirectory()) Object.assign(out, cacheFiles(dir, rel));
    else out[rel] = readFileSync(join(dir, rel)).toString('base64');
  }
  return out;
}

/**
 * A sea set again is applied after the scene command answers: the world's revision moves on (no cell written). Waits
 * (at most 20 s) for it to pass `before`, then for the far rebuild; a sea never applied leaves the cache as it was.
 */
async function seaApplied(b: Awaited<ReturnType<typeof start>>, before: number): Promise<void> {
  for (let i = 0; i < 80 && (await b.revision()) <= before; i++) await new Promise((ok) => setTimeout(ok, 250));
  await worldsOf(b.backend).farSettled(PROJECT, WORLD);
}

/** The far cache against a whole build of the world with `level`'s sea, and the mask beside it against that sea's. */
async function expectBuiltWith(level: number): Promise<void> {
  const worldDir = join(projectDir, 'voxels', WORLD);
  const mask = readSeaMask(farCacheDir(projectDir, WORLD));
  expect(mask, 'a mask beside the cache').not.toBeNull();
  const reference = worldSeaMask(new FarWorldSource(worldDir), { level, material: WATER })!.mask;
  expect(Array.from(mask!.bits)).toEqual(Array.from(reference.bits));
  const whole = join(root, `whole-${level}`);
  await buildFarCache(worldDir, whole, { sea: { spec: { level, material: WATER }, mask: reference } });
  expect(cacheFiles(farCacheDir(projectDir, WORLD)), `the cache holds the sea at ${level} m`).toEqual(cacheFiles(whole));
  rmSync(whole, { recursive: true, force: true });
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-sea-restart-'));
  dataRoot = join(root, 'data');
  const a = await start();
  try {
    expect(a.backend._test.service.createProject(PROJECT, 'Seas').ok).toBe(true);
    projectDir = a.backend._test.service.projectDir(PROJECT)!;
    const s = createWorldStore(grid);
    flatGround(s, 0, 80, 0, 80, 8, 0);
    flatGround(s, 160, 512, 160, 512, 8, 0);
    flatGround(s, 0, 512, 0, 512, 1, -12);
    writeVoxelWorld(join(projectDir, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
    for (const m of [ROCK_MATERIAL, WATER_MATERIAL]) expect((await a.cmd('setMaterial', { material: m })).status).toBe(200);
    const made = await a.cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Coast', components: { voxelWorld: { world: WORLD } } });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    worldEntity = made.json['createdId'] as string;
    await a.far();
    expect(readSeaMask(farCacheDir(projectDir, WORLD)), 'built with no sea').toBeNull();
  } finally {
    await a.teardown();
  }
}, 120_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('a sea set after the backend started again', () => {
  it('as the first command the new backend applies: built into the far cache, equal to a whole build with it', async () => {
    const b = await start();
    try {
      const before = await b.revision();
      const set = await b.cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: { world: WORLD, sea: { level: -1.5, material: WATER } } });
      expect(set.status, JSON.stringify(set.json)).toBe(200);
      await seaApplied(b, before);
      expect((await b.far())['sea']).toEqual({ level: -1.5, material: WATER });
      await expectBuiltWith(-1.5);
    } finally {
      await b.teardown();
    }
  }, 120_000);

  it('with the world read first (a stroke) and the sea on disk from before: a new level is built in', async () => {
    const c = await start();
    try {
      const dug = await c.post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command: { v: 5, grid: 0, kind: 'fill', min: [300, -2, 300], max: [303, -1, 303], mode: 'dig' } } });
      expect(dug.status, JSON.stringify(dug.json)).toBe(200);
      await worldsOf(c.backend).farSettled(PROJECT, WORLD);
      const before = await c.revision();
      const set = await c.cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: { world: WORLD, sea: { level: -3, material: WATER } } });
      expect(set.status, JSON.stringify(set.json)).toBe(200);
      await seaApplied(c, before);
      expect((await c.far())['sea']).toEqual({ level: -3, material: WATER });
      await expectBuiltWith(-3);
    } finally {
      await c.teardown();
    }
  }, 120_000);
});
