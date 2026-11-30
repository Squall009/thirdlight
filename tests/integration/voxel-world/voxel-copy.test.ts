/**
 * The edit command's `copy` kind through the commands, against a real backend over HTTP with a project and its voxel
 * world on disk (flat ground, a pit holding a water body, a stamped rock): a copy turned a quarter lands its cells
 * where the turn puts them, one undo gives every file back byte for byte and a redo the copy's again; a copy of air
 * onto the pit's bank is followed by the water body in the same stroke, and one undo takes both back; a copy over the
 * rock copies the world's own cells only (the prop overlay is the records', and is not written), and a move answers
 * its two boxes apart; a copy past the work bound is refused before anything is written.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { hexToBytes } from '@thirdlight/shared';
import { chunkGrid, createWorldStore, valueMaterial, valueOf, valueRole, VOXEL_ROLE, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { readVoxelWorldManifest, RegionWorld, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rockGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8521';
const TOKEN = 'copy-token';
const PROJECT = 'copies';
const WORLD = 'vale';
const WORLD_ID = '2a3b4c5d6e7f80918a7b6c5d4e3f2a1b';
const ROCK = 1;
const WATER = 5;
const grid = chunkGrid(32);
/** The pit: cells x, z in [-20, 20), y in [-6, 0), dug out of ground 12 cells deep. */
const PIT = 20;
const BODY = { world: WORLD, level: -1, material: WATER, reach: 15 };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let worldDir = '';
let lake = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const rid = (): string => `req-${randomBytes(16).toString('hex')}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const stroke = async (command: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op: 'editVoxels', projectId: PROJECT, requestId: rid(), args: { world: WORLD, command } });
const copy = (o: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => stroke({ v: 4, grid: 0, kind: 'copy', ...o });
const lineStep = async (op: 'undo' | 'redo'): Promise<void> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), {}, null));
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
};
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** Every file of the world folder (but the manifest, whose revision moves) by path and hash, and the manifest's lists. */
function folderState(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out[relative(worldDir, p)] = sha(readFileSync(p));
    }
  };
  walk(worldDir);
  const m = readVoxelWorldManifest(worldDir);
  out['world.json:lists'] = JSON.stringify({ regions: m.regions, props: m.props ?? null, grids: m.grids });
  return out;
}

const only = (s: Record<string, string>, prefix: string): Record<string, string> => Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith(prefix)));

/** The world grid's authored cells as its files on disk hold them. */
async function onDisk(): Promise<VoxelStoreCandidate> {
  const m = readVoxelWorldManifest(worldDir);
  const { world } = await RegionWorld.open(join(worldDir, 'grid-0'), { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked', footprint: 512, gridId: 0 }, m.regions);
  return world.store;
}
const r0: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const cell = (s: VoxelStoreCandidate, x: number, y: number, z: number): number => valueOf(s.voxelAt(x, y, z, r0));

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-copy-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8522', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Copies').ok).toBe(true);
  const dir = backend._test.service.projectDir(PROJECT)!;
  worldDir = join(dir, 'voxels', WORLD);
  const s = createWorldStore(grid);
  flatGround(s, -192, 96, -96, 96, 12, 0);
  for (let x = -PIT; x < PIT; x++) for (let z = -PIT; z < PIT; z++) for (let y = -6; y < 0; y++) s.setVoxel(x, y, z, r0);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  expect((await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Vale', components: { voxelWorld: { world: WORLD } } })).status).toBe(200);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Lake', transform: { position: [0.25, -1.75, 0.25] }, components: { waterBody: BODY } });
  expect(made.status, JSON.stringify(made.json).slice(0, 400)).toBe(200);
  lake = made.json['createdId'] as string;
  // A rock 4 × 3 × 4 m stamped at (30, 0, 30) m: its cells are the prop overlay's, never the world's own.
  mkdirSync(join(dir, 'assets', 'props'), { recursive: true });
  writeFileSync(join(dir, 'assets', 'props', 'rock.glb'), rockGlb([-2, 0, -2], [2, 3, 2], false, { min: [-2, 0, -2], max: [2, 3, 2] }));
  expect((await cmd('importAssets', { folder: 'assets/props' })).status).toBe(200);
  await (backend._test as unknown as { modelBricks: { idle(): Promise<void> } }).modelBricks.idle();
  const rock = ((await query('queryAssets', { limit: 50, offset: 0 }))['assets'] as Array<{ assetId: string; kind: string }>).find((a) => a.kind === 'model')!.assetId;
  const placed = await cmd('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Rock', static: true, transform: { position: [30, 0, 30] }, model: { asset: { assetId: rock } } });
  expect(placed.status, JSON.stringify(placed.json).slice(0, 400)).toBe(200);
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('copy through the commands', () => {
  it('a quarter turn lands each cell where the turn puts it; undo gives every file back, redo the copy\'s bytes', async () => {
    // A mound 4 cells along x, 2 along z, 3 high on the ground, its +x end a column higher: what a turn shows.
    expect((await stroke({ v: 2, grid: 0, kind: 'fill', min: [-140, 0, -40], max: [-137, 2, -39], mode: 'add', voxel: { material: ROCK, role: VOXEL_ROLE.terrain, wetness: 0 } })).status).toBe(200);
    expect((await stroke({ v: 2, grid: 0, kind: 'fill', min: [-137, 3, -40], max: [-137, 3, -39], mode: 'add', voxel: { material: ROCK, role: VOXEL_ROLE.terrain, wetness: 0 } })).status).toBe(200);
    const before = folderState();
    const r = await copy({ min: [-140, -2, -40], max: [-137, 3, -39], to: [-120, -2, -60], turn: 1 });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    // Turned, the box is 2 along x and 4 along z; the source's +x end (its high column) comes to the z = 0 row.
    expect(r.json['box']).toEqual({ minX: -120, minY: -2, minZ: -60, maxX: -119, maxY: 3, maxZ: -57 });
    expect(r.json['boxes']).toBeUndefined();
    expect(r.json['cells']).toBe(4 * 2 * 3 + 2);
    const s = await onDisk();
    for (const z of [-60, -59, -58, -57]) for (const x of [-120, -119]) expect(valueMaterial(cell(s, x, 2, z)), `${x},2,${z}`).toBe(ROCK);
    expect(valueMaterial(cell(s, -120, 3, -60))).toBe(ROCK);
    expect(valueMaterial(cell(s, -119, 3, -60))).toBe(ROCK);
    expect(cell(s, -120, 3, -59)).toBe(0);
    expect(cell(s, -118, 0, -60)).toBe(0);
    const after = folderState();
    await lineStep('undo');
    expect(folderState()).toEqual(before);
    await lineStep('redo');
    expect(folderState()).toEqual(after);
  });

  it('a copy of air onto the pit\'s bank, inside the water body\'s reach, is followed by the body in the same stroke; one undo takes both back', async () => {
    const before = folderState();
    // Air from over the ground onto the east bank, 2 m back and 4 m wide, from the pit's floor to the ground's top.
    const r = await copy({ min: [PIT, 2, -4], max: [PIT + 3, 7, 3], to: [PIT, -6, -4] });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const water = r.json['water'] as { bodies: Array<{ entityId: string; status: string; written: number }> };
    // The bay's liquid and its new wet bank (the new wall, 8 cells, and the bay's sides past the old wall, 3 each, 3 rows).
    expect(water.bodies).toEqual([expect.objectContaining({ entityId: lake, status: 'filled', written: 4 * 8 * 4 + (8 + 2 * 3) * 3 })]);
    const s = await onDisk();
    expect(valueRole(cell(s, PIT + 3, -3, 0))).toBe(VOXEL_ROLE.liquid);
    expect(cell(s, PIT + 3, -2, 0)).toBe(0);
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });

  it('copies the world\'s own cells only: a copy over the stamped rock is no change, a move writes no overlay file and answers its two boxes apart', async () => {
    const before = folderState();
    const props = only(before, 'props/');
    expect(Object.keys(props).length).toBeGreaterThan(0);
    // Flat ground under the rock copied onto flat ground: the rock is the overlay's, so nothing differs.
    const same = await copy({ min: [52, -4, 52], max: [67, 6, 67], to: [-80, -4, 52] });
    expect(same.status).toBe(400);
    expect((same.json['error'] as { code: string }).code).toBe('no_change');
    expect(folderState()).toEqual(before);
    // Moved: the ground under the rock goes to air, the ground at the far end is written, the overlay is not.
    const moved = await copy({ min: [52, -4, 52], max: [67, 6, 67], to: [-180, -2, 52], move: true });
    expect(moved.status, JSON.stringify(moved.json).slice(0, 400)).toBe(200);
    expect(moved.json['boxes']).toEqual([
      { minX: -180, minY: -2, minZ: 52, maxX: -165, maxY: 8, maxZ: 67 },
      { minX: 52, minY: -4, minZ: 52, maxX: 67, maxY: 6, maxZ: 67 },
    ]);
    expect(((moved.json['files'] ?? []) as Array<{ name: string }>).some((f) => f.name.includes('props'))).toBe(false);
    expect(only(folderState(), 'props/')).toEqual(props);
    const s = await onDisk();
    expect(cell(s, 60, -2, 60)).toBe(0);
    // The rock's place copied: the far end holds the ground raised by two cells, and no prop cell.
    for (let y = -2; y <= 8; y++) {
      const v = cell(s, -172, y, 60);
      expect(v === 0 || valueRole(v) === VOXEL_ROLE.terrain, `${y}`).toBe(true);
    }
    expect(valueRole(cell(s, -172, 1, 60))).toBe(VOXEL_ROLE.terrain);
    expect(cell(s, -172, 2, 60)).toBe(0);
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });

  it('refuses a copy past the work bound before anything is written', async () => {
    const before = folderState();
    // 14 × 1 × 14 chunks copied apart from itself: 392 chunks, over the 341 one edit may touch.
    const r = await copy({ min: [-224, -32, -224], max: [223, -1, 223], to: [-224, 64, -224] });
    expect(r.status).toBe(400);
    expect((r.json['error'] as { code: string }).code).toBe('over_budget');
    expect(folderState()).toEqual(before);
  });
});
