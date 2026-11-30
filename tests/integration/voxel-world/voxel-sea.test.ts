/**
 * The sea of a voxel world against a real backend over HTTP, with a project and its world on disk (one region: flat
 * ground over x, z 0 … 79 with air under it, a sea bed of rock under the whole region, a pit dug in the ground below
 * the sea's level): the world's sea set by the command, the far route
 * builds the cache with the sea's mask beside it (served on the route, the sea named in the far info); a chunk read as
 * the editor's page reads it (its lattice by range, the sea composed through `SeaChunkSource`) holds the sea past the
 * ground and none in the air sealed under it, and the world's own files never hold the sea; a channel dug from the
 * pit to the sea flips the pit's columns after the edit's far rebuild; a new sea level set in the scene builds the
 * cache and its mask again.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { decompress } from 'fzstd';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { hexToBytes } from '@thirdlight/shared';
import { chunkGrid, createWorldStore, decodeSeaMask, regionChunkCodecBytes, seaColumnOf, SeaChunkSource, seaMaskAt, VOXEL_ROLE, type ChunkSource, type RegionChunkRead, type SeaMask, type VoxelRecord } from '@thirdlight/voxel';
import { farCacheDir, readSeaMask, writeVoxelWorld, type VoxelWorldManifest, type VoxelWorlds } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latticeChunkSource } from '../../../packages/editor/src/voxel-world/range-world';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'sea-token';
const PROJECT = 'seas';
const WORLD = 'coast';
const WORLD_ID = '4a4b5c6d7e8f90a1b2c3d4e5f6a7b8c9';
const WATER = 5;
const ROCK = 1;
const grid = chunkGrid(32);
const WATER_MATERIAL = { materialId: 'mat-water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: WATER, use: 'liquid' } };
const ROCK_MATERIAL = { materialId: 'mat-rock', name: 'Rock', shader: 'standard', params: {}, textures: {}, voxel: { id: ROCK, use: 'terrain' } };
/** 1.5 m under the ground's top (row 0): the sea's surface row is -4, the pit's floor -5. */
const SEA = { level: -1.5, material: WATER };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';
let worldEntity = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const headers = { authorization: `Bearer ${TOKEN}` };
const worlds = (): VoxelWorlds => (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const worldUrl = (): string => `${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}`;

/** The far info once the cache is built (the route builds it when asked). */
async function farInfo(): Promise<Record<string, unknown>> {
  for (let i = 0; i < 240; i++) {
    const info = (await (await fetch(`${worldUrl()}/far`, { headers })).json()) as Record<string, unknown>;
    if (info['ok'] === true) return info;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  throw new Error('the far cache was not built');
}

/** The sea mask as the route serves it. */
async function servedMask(): Promise<SeaMask> {
  const r = await fetch(`${worldUrl()}/far/sea/sea.bin`, { headers });
  expect(r.status).toBe(200);
  return decodeSeaMask(new Uint8Array(await r.arrayBuffer()));
}

/** The world grid's chunk source as the editor's page opens it (its lattice by range over the route). */
async function lattice(): Promise<ChunkSource> {
  const info = (await (await fetch(worldUrl(), { headers })).json()) as { manifest: VoxelWorldManifest; files: Array<{ name: string; etag: string }>; props?: Array<{ name: string; etag: string }> };
  return latticeChunkSource({ base: worldUrl(), worldId: hexToBytes(info.manifest.worldId), gridId: 0, grid, manifest: info.manifest, listed: new Map(info.files.map((f) => [f.name, f.etag])), props: new Map((info.props ?? []).map((f) => [f.name, f.etag])), headers }).source;
}

/** A cell's role in a chunk read (stored raw or packed, uniform or air). */
function roleIn(r: RegionChunkRead, x: number, y: number, z: number): number {
  const bytes = regionChunkCodecBytes(grid, r, decompress);
  if (bytes === null) return VOXEL_ROLE.air;
  const s = createWorldStore(grid);
  s.decodeChunk(r.cx, r.cy, r.cz, bytes);
  return s.voxelAt(x, y, z, { material: 0, role: 0, shape: 0, wetness: 0 }).role;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-sea-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Seas').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  const s = createWorldStore(grid);
  flatGround(s, 0, 80, 0, 80, 8, 0);
  flatGround(s, 0, 512, 0, 512, 1, -12);
  const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let x = 32; x < 48; x++) for (let z = 32; z < 48; z++) for (let y = -5; y < 0; y++) s.setVoxel(x, y, z, air);
  writeVoxelWorld(join(projectDir, 'voxels', WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  for (const m of [ROCK_MATERIAL, WATER_MATERIAL]) expect((await cmd('setMaterial', { material: m })).status).toBe(200);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Coast', components: { voxelWorld: { world: WORLD } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  worldEntity = made.json['createdId'] as string;
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a world\'s sea through the backend', () => {
  it('set in the scene: the far route builds the cache with its mask, served beside it; a chunk read composes the sea past the ground, none sealed under it, none in the files', async () => {
    const before = await lattice();
    await farInfo();
    expect(existsSync(join(farCacheDir(projectDir, WORLD), 'sea.bin')), 'no sea: no mask').toBe(false);
    const set = await cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: { world: WORLD, sea: SEA } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    await worlds().farSettled(PROJECT, WORLD);
    const info = await farInfo();
    expect(info['sea']).toEqual(SEA);
    expect((info['files'] as Array<{ name: string }>).map((f) => f.name)).toContain('sea.bin');
    const mask = await servedMask();
    expect(mask).toEqual(readSeaMask(farCacheDir(projectDir, WORLD)));
    expect(seaMaskAt(mask, seaColumnOf(100), seaColumnOf(40)), 'past the ground').toBe(true);
    expect(seaMaskAt(mask, seaColumnOf(38), seaColumnOf(36)), 'the pit, ground round it at the surface row').toBe(false);

    const src = new SeaChunkSource({ grid, inner: await lattice(), sea: () => ({ spec: SEA, mask }), decompress });
    const [r, under] = await src.read([{ cx: 3, cy: -1, cz: 1 }, { cx: 1, cy: -1, cz: 1 }]);
    expect(roleIn(r!, 100, -10, 40)).toBe(VOXEL_ROLE.liquid);
    expect(roleIn(r!, 100, -3, 40), 'over the level').toBe(VOXEL_ROLE.air);
    expect(roleIn(under!, 60, -6, 40)).toBe(VOXEL_ROLE.terrain);
    expect(roleIn(under!, 60, -10, 40), 'air sealed under the ground stays dry').toBe(VOXEL_ROLE.air);
    // The world's files hold no sea: the same chunk read without the composition.
    const [plain] = await before.read([{ cx: 3, cy: -1, cz: 1 }]);
    expect(roleIn(plain!, 100, -10, 40)).toBe(VOXEL_ROLE.air);
  }, 120_000);

  it('a channel dug from the pit to the sea flips the pit\'s columns when the edit\'s far rebuild lands', async () => {
    const dug = await post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command: { v: 5, grid: 0, kind: 'fill', min: [47, -5, 40], max: [81, -1, 41], mode: 'dig' } } });
    expect(dug.status, JSON.stringify(dug.json)).toBe(200);
    await worlds().farSettled(PROJECT, WORLD);
    const mask = await servedMask();
    expect(seaMaskAt(mask, seaColumnOf(38), seaColumnOf(36))).toBe(true);
    const src = new SeaChunkSource({ grid, inner: await lattice(), sea: () => ({ spec: SEA, mask }), decompress });
    const [r] = await src.read([{ cx: 1, cy: -1, cz: 1 }]);
    expect(roleIn(r!, 38, -5, 36), 'the pit\'s floor row, open to the level').toBe(VOXEL_ROLE.liquid);
  }, 120_000);

  it('a new sea level set in the scene builds the cache and its mask again', async () => {
    const set = await cmd('setComponent', { entityId: worldEntity, component: 'voxelWorld', value: { world: WORLD, sea: { level: -3, material: WATER } } });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    await worlds().farSettled(PROJECT, WORLD);
    const info = await farInfo();
    expect(info['sea']).toEqual({ level: -3, material: WATER });
    // At -3 m the surface row (-7) lies under the pit's floor and the channel's: ground closes them, the air past it is sea.
    const mask = await servedMask();
    expect(seaMaskAt(mask, seaColumnOf(38), seaColumnOf(36))).toBe(false);
    expect(seaMaskAt(mask, seaColumnOf(100), seaColumnOf(40))).toBe(true);
  }, 120_000);
});
