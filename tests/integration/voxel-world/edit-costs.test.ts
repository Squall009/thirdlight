/**
 * What a project command reads once a project's world grows large plants and holds a stamped object, against a
 * real backend over HTTP (counted, never timed): a command or an undo of an object none of the voxel follow-ups
 * reads (a plain group moved) reads no plant list and only its own project reads (10 before); a move of the
 * stamped object's parent still goes the whole way (its overlay cells move); and the plant lists are decoded from
 * disk only where a file changed since the last step read it.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { plantListReads, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testTreeGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { putVoxel } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8533';
const TOKEN = 'edit-costs-token';
const PROJECT = 'edit-costs';
const WORLD = 'grove';
const GRASS = 3;
const M = 0.5;
/** Grass from 216 m to 300 m along x, 40 m deep along z, its surface at 2 m: two plant tiles. */
const GROUND = { x0: 432, x1: 600, z0: 0, z1: 80, rows: 4 };

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let plantsDir = '';
let treeId = '';
let plain = '';
let holder = '';
/** Project reads (`readCapturedV3`) since the last {@link countReads}. */
let sceneReads = 0;

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as Record<string, unknown>;
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} }))['revision'] as number;
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), args, null));
  expect(r['ok'], JSON.stringify(r).slice(0, 600)).toBe(true);
  return r;
};
/** What one command read: plant list files decoded, lists held, project reads. */
async function countReads(run: () => Promise<unknown>): Promise<{ files: number; held: number; scenes: number }> {
  const f = plantListReads.files;
  const h = plantListReads.held;
  // The revision is read before the count starts: only the command's own reads are counted.
  await revision();
  sceneReads = 0;
  await run();
  return { files: plantListReads.files - f, held: plantListReads.held - h, scenes: sceneReads };
}
const tileFiles = (): string[] => readdirSync(plantsDir).filter((f) => f.startsWith('tile_'));
/** Every tile file's times put back a minute: its stamp is no longer one taken in the same moment as a write. */
const ageTiles = (): void => {
  const t = new Date(Date.now() - 60_000);
  for (const f of tileFiles()) utimesSync(join(plantsDir, f), t, t);
};

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-edit-costs-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: process.cwd(), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8534', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  const service = backend._test.service;
  expect(service.createProject(PROJECT, 'Edit costs').ok).toBe(true);
  const read = service.readCapturedV3.bind(service);
  service.readCapturedV3 = (id: string) => {
    sceneReads++;
    return read(id);
  };
  const dir = service.projectDir(PROJECT)!;
  plantsDir = join(dir, 'voxels', WORLD, 'plants');
  const s = createWorldStore(chunkGrid(32));
  for (let x = GROUND.x0; x < GROUND.x1; x++) for (let z = GROUND.z0; z < GROUND.z1; z++) for (let y = 0; y < GROUND.rows; y++) putVoxel(s, x, y, z, GRASS, VOXEL_ROLE.terrain);
  writeVoxelWorld(join(dir, 'voxels', WORLD), { worldId: '3a4b5c6d7e8f90a18293a4b5c6d7e8f9', edge: 32, layout: 'stacked', footprint: 512 }, s);
  await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Grove', components: { voxelWorld: { world: WORLD } } });
  mkdirSync(join(dir, 'assets', 'trees'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'trees', 'tree.glb'), testTreeGlb({ kind: 'dense' }));
  await ok('importAssets', { folder: 'assets/trees' });
  await (backend._test as unknown as { modelBricks: { idle(): Promise<void> } }).modelBricks.idle();
  treeId = ((await post({ op: 'queryAssets', projectId: PROJECT, args: { limit: 50, offset: 0 } }))['assets'] as Array<{ assetId: string; kind: string }>).find((a) => a.kind === 'model')!.assetId;
  await ok('setDressing', { dressing: { dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: [{ model: treeId, class: 'large', density: 0.02, spacing: 6, scale: [0.5, 1.5] }] } });
  await ok('setMaterial', { material: { materialId: 'grass', name: 'Grass', shader: 'standard', params: {}, textures: {}, voxel: { id: GRASS, use: 'terrain', dressing: 'woods' } } });
  expect(tileFiles().length).toBe(2);
  holder = String((await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Holder', transform: { position: [0, 0, 0] } }))['createdId']);
  await ok('createEntity', { sceneId: 'scene-main', parentId: holder, kind: 'model', name: 'Rock', static: true, transform: { position: [250, GROUND.rows * M, 20] }, model: { asset: { assetId: treeId } } });
  plain = String((await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Camera rig', transform: { position: [0, 0, 0] } }))['createdId']);
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('what a command reads in a project whose world grows plants', () => {
  it('a plain object moved reads no plant list, its undo each list once, both only their own project reads', async () => {
    const moved = await countReads(() => ok('setTransform', { entityId: plain, transform: { position: [5, 0, 0] } }));
    expect(moved).toEqual({ files: 0, held: 0, scenes: expect.any(Number) });
    const undone = await countReads(() => ok('undo', {}));
    // An undo reads each list once before it steps (a plant override's undo changes them), and nothing after.
    expect(undone.files + undone.held).toBeLessThanOrEqual(tileFiles().length);
    console.info(`[edit costs] a plain move: ${moved.scenes} project reads, its undo ${undone.scenes}`);
    // The project reads of the command itself (the route's, the structure path's before and after): none per world or plant.
    expect(moved.scenes).toBeLessThanOrEqual(6);
    expect(undone.scenes).toBeLessThanOrEqual(6);
  });

  it('a move of a stamped object\'s parent goes the whole way: the plants read, its overlay written', async () => {
    const r = await ok('setTransform', { entityId: holder, transform: { position: [4, 0, 0] } });
    expect(r['props']).toBeDefined();
    await ok('undo', {});
  });

  it('decodes a plant list only where its file changed since a step read it', async () => {
    ageTiles();
    const cover = (density: number) => ok('setDressing', { dressing: { dressingFormat: 1, dressingId: 'unused', name: 'Unused', species: [{ model: treeId, class: 'cover', density }] } });
    // The first read after the files' stamps changed decodes each once; the next step decodes none.
    const first = await countReads(() => cover(1));
    expect(first.files).toBe(2);
    const second = await countReads(() => cover(2));
    expect(second.files).toBe(0);
    expect(second.held).toBeGreaterThanOrEqual(2);
  });
});
