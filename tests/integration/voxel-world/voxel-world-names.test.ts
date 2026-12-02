/**
 * `renameVoxelWorld` and `deleteVoxelWorld` against a real backend over HTTP,
 * with the files on disk: a world with ground, a structure's grid and a built
 * far cache, named by objects in two scenes. A rename moves the folder and
 * the far cache (every file's hash the same under the new name) and points
 * every object at the new name; one undo puts the names and the files back
 * exactly, the redo renames again. A delete is refused while objects name
 * the world (the answer lists them); a world no object names is moved away
 * with its far cache, one undo brings every file back, byte for byte (a
 * build in flight meanwhile: workspace voxel-world-names.test.ts, where the
 * build can be held). Names taken,
 * bad names and a missing world are refused.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore } from '@thirdlight/voxel';
import { farCacheDir, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope, newRequestId } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8561';
const TOKEN = 'names-token';
const ADMIN = 'names-admin-token';
const PROJECT = 'heaths';
const WORLD = 'moor';
const WORLD_ID = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const MAT = { wall: 10, floor: 14, roof: 13, foundation: 6, stair: 14 };
const HOUSE = { world: WORLD, footprint: [{ id: 'main', points: [[0, 0], [8, 0], [8, 6], [0, 6]] }], storeys: 1, storeyHeight: 4, foundationDepth: 1, roof: { shape: 'flat', overhang: 0, axis: 'x' }, materials: MAT, openings: [], stairs: [] };
const GROUND = 6;

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const get = async (path: string): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const voxelOp = (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'vitest' }, args });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), {}, null));
const code = (r: { json: Record<string, unknown> }): string | undefined => (r.json['error'] as { code?: string } | undefined)?.code;
const worldDir = (world: string): string => join(projectDir, 'voxels', world);
const farDir = (world: string): string => farCacheDir(projectDir, world);

/** Every file of a folder by path and hash. */
function hashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

/** Each object of every scene that names a world, as `scene/entity/component → world`. */
function references(): Record<string, string> {
  const captured = backend._test.service.readCapturedV3(PROJECT);
  if (!captured.ok) throw new Error('project unreadable');
  const out: Record<string, string> = {};
  for (const sc of [captured.read.scene, ...(captured.read.scenes ?? [])] as Array<{ sceneId: string; entities: Array<{ id: string; components: Record<string, { world?: unknown }> }> }>) {
    for (const e of sc.entities) for (const [k, v] of Object.entries(e.components)) if (typeof v?.world === 'string') out[`${sc.sceneId}/${e.id}/${k}`] = v.world;
  }
  return out;
}

/** The world's far cache, built and current (its route answers 200). */
async function farBuilt(world: string): Promise<void> {
  let far = await get(`${world}/far`);
  for (let i = 0; i < 160 && far.status !== 200; i++) {
    await new Promise((ok) => setTimeout(ok, 250));
    far = await get(`${world}/far`);
  }
  expect(far.status, JSON.stringify(far.json).slice(0, 300)).toBe(200);
}

let ids: { ground: string; house: string; second: string } = { ground: '', house: '', second: '' };

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-names-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8562', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Heaths').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  const s = createWorldStore(chunkGrid(32));
  flatGround(s, -32, 32, -32, 32, 8, 0);
  writeVoxelWorld(worldDir(WORLD), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const mat = await cmd('setMaterial', { material: { materialId: 'turf', name: 'turf', shader: 'standard', params: {}, textures: {}, voxel: { id: GROUND, use: 'terrain' } } });
  expect(mat.status, JSON.stringify(mat.json)).toBe(200);
  const ground = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Moor', components: { voxelWorld: { world: WORLD, bakeLevel: 2 } } });
  expect(ground.status, JSON.stringify(ground.json)).toBe(200);
  const house = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Hut', transform: { position: [0, 0, 0] }, components: { voxelStructure: HOUSE } });
  expect(house.status, JSON.stringify(house.json).slice(0, 400)).toBe(200);
  const scene = await cmd('createScene', { sceneId: 'scene-two', name: 'Second' });
  expect(scene.status, JSON.stringify(scene.json)).toBe(200);
  const second = await cmd('createEntity', { sceneId: 'scene-two', kind: 'group', name: 'Moor again', components: { voxelWorld: { world: WORLD } } });
  expect(second.status, JSON.stringify(second.json)).toBe(200);
  ids = { ground: ground.json['createdId'] as string, house: house.json['createdId'] as string, second: second.json['createdId'] as string };
  await farBuilt(WORLD);
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('renameVoxelWorld', () => {
  it('moves the folder and its far cache and points every object at the new name; one undo puts names and files back; redo renames again', async () => {
    const files = hashes(worldDir(WORLD));
    const far = hashes(farDir(WORLD));
    const named = references();
    // The structure wrote its grid: the folder holds more than the ground.
    expect(Object.keys(files).some((f) => f.startsWith('grid-1/'))).toBe(true);
    expect(Object.keys(far).length).toBeGreaterThan(1);
    expect(Object.values(named)).toEqual([WORLD, WORLD, WORLD]);

    const r = await voxelOp('renameVoxelWorld', { world: WORLD, to: 'heath' });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    expect(r.json).toMatchObject({ ok: true, op: 'renameVoxelWorld', world: 'heath', moved: { from: WORLD, to: 'heath' } });
    expect(existsSync(worldDir(WORLD))).toBe(false);
    expect(existsSync(farDir(WORLD))).toBe(false);
    expect(hashes(worldDir('heath'))).toEqual(files);
    expect(hashes(farDir('heath'))).toEqual(far);
    expect(references()).toEqual(Object.fromEntries(Object.keys(named).map((k) => [k, 'heath'])));
    // Served under the new name, not the old.
    expect((await get('heath')).status).toBe(200);
    expect((await get(WORLD)).status).toBe(404);

    const back = await lineStep('undo');
    expect(back.status, JSON.stringify(back.json).slice(0, 400)).toBe(200);
    expect((back.json['voxels'] as { moved?: unknown }).moved).toEqual({ from: 'heath', to: WORLD });
    expect(existsSync(worldDir('heath'))).toBe(false);
    expect(hashes(worldDir(WORLD))).toEqual(files);
    expect(hashes(farDir(WORLD))).toEqual(far);
    expect(references()).toEqual(named);

    const again = await lineStep('redo');
    expect(again.status, JSON.stringify(again.json).slice(0, 400)).toBe(200);
    expect(hashes(worldDir('heath'))).toEqual(files);
    expect(references()).toEqual(Object.fromEntries(Object.keys(named).map((k) => [k, 'heath'])));
    const last = await lineStep('undo');
    expect(last.status, JSON.stringify(last.json).slice(0, 400)).toBe(200);
    expect(hashes(worldDir(WORLD))).toEqual(files);
    expect(references()).toEqual(named);
  }, 60_000);

  it('refuses a name in use (a folder, or a world objects name), a bad name, the same name and a missing world, changing nothing', async () => {
    const made = await voxelOp('createVoxelWorld', { world: 'spare' });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const files = hashes(worldDir(WORLD));
    const named = references();
    const taken = await voxelOp('renameVoxelWorld', { world: WORLD, to: 'spare' });
    expect([taken.status, code(taken)]).toEqual([409, 'world_exists']);
    // A world no folder holds but an object names: taken too.
    const ghost = await cmd('createEntity', { sceneId: 'scene-two', kind: 'group', name: 'Ghost', components: { voxelWorld: { world: 'ghost' } } });
    expect(ghost.status, JSON.stringify(ghost.json)).toBe(200);
    const onGhost = await voxelOp('renameVoxelWorld', { world: WORLD, to: 'ghost' });
    expect([onGhost.status, code(onGhost)]).toEqual([409, 'world_exists']);
    expect((await lineStep('undo')).status).toBe(200);
    expect([code(await voxelOp('renameVoxelWorld', { world: WORLD, to: 'Bad Name' })), code(await voxelOp('renameVoxelWorld', { world: WORLD, to: WORLD })), code(await voxelOp('renameVoxelWorld', { world: 'nowhere', to: 'somewhere' }))]).toEqual(['invalid_request', 'invalid_request', 'world_not_found']);
    expect(hashes(worldDir(WORLD))).toEqual(files);
    expect(references()).toEqual(named);
  }, 60_000);
});

describe('deleteVoxelWorld', () => {
  it('is refused while objects of any scene name the world, the answer listing them; nothing moves', async () => {
    const files = hashes(worldDir(WORLD));
    const r = await voxelOp('deleteVoxelWorld', { world: WORLD });
    expect([r.status, code(r)]).toEqual([409, 'world_in_use']);
    const named = (r.json['error'] as { named: Array<{ sceneId: string; entityId: string; component: string }> }).named;
    expect(named.map((n) => `${n.sceneId}/${n.entityId}/${n.component}`).sort()).toEqual([`scene-main/${ids.ground}/voxelWorld`, `scene-main/${ids.house}/voxelStructure`, `scene-two/${ids.second}/voxelWorld`].sort());
    expect((r.json['error'] as { message: string }).message).toContain('scene-two');
    expect(hashes(worldDir(WORLD))).toEqual(files);
  });

  it('removes a world no object names with its far cache; one undo brings every file back byte for byte; redo removes it again', async () => {
    const made = await voxelOp('createVoxelWorld', { world: 'field', start: { kind: 'flat', height: 1, material: GROUND, min: [-24, -24], max: [24, 24] } });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    await farBuilt('field');
    const files = hashes(worldDir('field'));
    const far = hashes(farDir('field'));
    const r = await voxelOp('deleteVoxelWorld', { world: 'field' });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    expect(r.json).toMatchObject({ ok: true, op: 'deleteVoxelWorld', world: 'field', moved: { from: 'field', to: null } });
    expect(existsSync(worldDir('field'))).toBe(false);
    expect(existsSync(farDir('field'))).toBe(false);
    expect((await get('field')).status).toBe(404);

    const back = await lineStep('undo');
    expect(back.status, JSON.stringify(back.json).slice(0, 400)).toBe(200);
    expect(hashes(worldDir('field'))).toEqual(files);
    expect(hashes(farDir('field'))).toEqual(far);
    expect((await get('field')).status).toBe(200);

    expect((await lineStep('redo')).status).toBe(200);
    expect(existsSync(worldDir('field'))).toBe(false);
    expect((await lineStep('undo')).status).toBe(200);
    expect(hashes(worldDir('field'))).toEqual(files);
  }, 60_000);
});
