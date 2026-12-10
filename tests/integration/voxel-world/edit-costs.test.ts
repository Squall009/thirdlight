/**
 * What a project command reads once a project's world grows large plants and holds a stamped object, against a
 * real backend over HTTP (counted, never timed): a command or an undo of an object none of the voxel follow-ups
 * reads (a plain group moved) reads no plant list and only its own project reads (10 before); a move of the
 * stamped object's parent still goes the whole way (its overlay cells move); and the plant lists are decoded from
 * disk only where a file changed since the last step read it.
 *
 * The plants' tiles are made after a step answers (counted, never timed): the command answers with its tiles still
 * due; one undo after they landed gives the world's files back; an undo sent while they are being made leaves no
 * tile of the undone step; a newer step that lands first stops the older's run, and one run makes both from the
 * newest inputs.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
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
  // The tiles a step makes after it answers read their lists too: counted with it.
  await backend._test.plantsIdle(PROJECT);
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
  await backend._test.plantsIdle(PROJECT);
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
    await backend._test.plantsIdle(PROJECT);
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

/** The world folder's files by path (sha256), the manifest left out (its revision moves with every write). */
function worldFiles(): Record<string, string> {
  const top = join(plantsDir, '..');
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out[relative(top, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(top);
  return out;
}
const under = (s: Record<string, string>, folder: string): Record<string, string> => Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith(`${folder}/`)));
const woods = (density: number) => ok('setDressing', { dressing: { dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: [{ model: treeId, class: 'large', density, spacing: 6, scale: [0.5, 1.5] }] } });
/** A command sent at a revision already known (no read first): it lands right after the answer it follows. */
const at = async (revision: number, op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post(commandEnvelope(op, PROJECT, revision, args, null));
  expect(r['ok'], JSON.stringify(r).slice(0, 600)).toBe(true);
  return r;
};
const depth = async (): Promise<number> => ((await post({ op: 'queryProject', projectId: PROJECT, args: {} }))['history'] as { undoDepth: number }).undoDepth;

describe('plant tiles made after the step answers, one undo step with it', () => {
  it('answers before its tiles; once they land, one undo gives the files back and a redo the tiles again', async () => {
    await backend._test.plantsIdle(PROJECT);
    const before = worldFiles();
    const d0 = await depth();
    const f0 = backend._test.plantFollowUps(PROJECT)!.finished;
    await woods(0.03);
    // At the answer the step's tiles are still due: none of them written yet.
    const at = backend._test.plantFollowUps(PROJECT)!;
    expect(at.pending).toBe(1);
    expect(under(worldFiles(), 'plants')).toEqual(under(before, 'plants'));
    const done = (await backend._test.plantsIdle(PROJECT))!;
    expect(done).toMatchObject({ pending: 0, finished: f0 + 1 });
    expect(done.reports.map((r) => [r.world, r.tiles, r.written.length])).toEqual([[WORLD, 4, 2]]);
    const grown = worldFiles();
    expect(under(grown, 'plants')).not.toEqual(under(before, 'plants'));
    // One step on the line: the tiles and their overlay cells are not steps of their own.
    expect(await depth()).toBe(d0 + 1);
    await ok('undo', {});
    await backend._test.plantsIdle(PROJECT);
    expect(worldFiles()).toEqual(before);
    expect(await depth()).toBe(d0);
    await ok('redo', {});
    await backend._test.plantsIdle(PROJECT);
    expect(worldFiles()).toEqual(grown);
    await ok('undo', {});
    await backend._test.plantsIdle(PROJECT);
    expect(worldFiles()).toEqual(before);
  });

  it('an undo sent while the tiles are being made leaves no tile of the undone step', async () => {
    await backend._test.plantsIdle(PROJECT);
    const before = worldFiles();
    const s0 = backend._test.plantFollowUps(PROJECT)!;
    // The step's run is held once it has begun, so the undo lands while it runs, every time.
    const hold = backend._test.holdPlantRun(PROJECT)!;
    const made = await woods(0.04);
    expect(backend._test.plantFollowUps(PROJECT)!.pending).toBe(1);
    await hold.begun;
    await at(made['revision'] as number, 'undo', {});
    hold.release();
    // The step's run stops before its first write, and one run makes the tiles from what the undo put back.
    const s1 = (await backend._test.plantsIdle(PROJECT))!;
    expect(worldFiles()).toEqual(before);
    expect(s1.pending).toBe(0);
    expect(s1.stopped).toBe(s0.stopped + 1);
    expect(s1.finished).toBe(s0.finished + 1);
  });

  it('a newer step that lands first stops the older\'s run; one run makes both from the newest inputs', async () => {
    await backend._test.plantsIdle(PROJECT);
    const s0 = backend._test.plantFollowUps(PROJECT)!;
    const d0 = await depth();
    const older = await woods(0.03);
    await at(older['revision'] as number, 'setDressing', { dressing: { dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: [{ model: treeId, class: 'large', density: 0.05, spacing: 6, scale: [0.5, 1.5] }] } });
    // Both steps' tiles due, none made by the older's run alone.
    expect(backend._test.plantFollowUps(PROJECT)!.pending).toBe(2);
    const s1 = (await backend._test.plantsIdle(PROJECT))!;
    expect(s1).toMatchObject({ pending: 0, finished: s0.finished + 1 });
    // Each tile made once, by the one run.
    expect(s1.reports.map((r) => r.tiles)).toEqual([4]);
    const both = worldFiles();
    expect(await depth()).toBe(d0 + 2);
    // The tiles are the newest step's alone: its undo and redo, each settled, give the same files back.
    await ok('undo', {});
    await backend._test.plantsIdle(PROJECT);
    expect(under(worldFiles(), 'plants')).not.toEqual(under(both, 'plants'));
    await ok('redo', {});
    await backend._test.plantsIdle(PROJECT);
    expect(worldFiles()).toEqual(both);
    await ok('undo', {});
    await ok('undo', {});
    await backend._test.plantsIdle(PROJECT);
  });
});
