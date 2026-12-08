/**
 * Fog bodies through the commands, against a real backend over HTTP with a
 * project and its voxel world on disk (a hollow dug in flat ground, a wall
 * block, a water cell and a cell of another gas in it): a body made by the
 * world mode's own createEntity args fills the open cells of its box at the
 * density the fade gives (one step with the scene edit, the gas part alone,
 * undo and redo exact); a setComponent edit and a move write it again (the
 * old cells gone); a stroke in its box is followed in the same stroke (dug
 * cells filled, raised ground holding none), one undo taking both back; a
 * box wider than 200 m is written; a deleted body takes its gas with it;
 * and an export ships the gas voxels without the record. The cells each
 * step should hold are worked out here from the box, not by the writer.
 */
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, DERIVED_PART, FOG_PATCH_SEED, readValue, recordValue, SHAPE_FULL, valueOf, valueRole, VOXEL_ROLE, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { hexToBytes, valueNoise01 } from '@thirdlight/shared';
import { RegionWorld, readVoxelWorldManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fogBodyCreate } from '../../../packages/editor/src/session/voxel-fill';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8531';
const TOKEN = 'fog-token';
const ADMIN = 'fog-admin-token';
const PROJECT = 'mists';
const WORLD = 'moor';
const WORLD_ID = '2f3e4d5c6b7a8998a7b6c5d4e3f20110';
const MIST = 20;
const SMOKE = 21;
const WATER = 5;
const ROCK = 1;
const M = 0.5;
const grid = chunkGrid(32);
/** The hollow: cells x, z in [-8, 8), y in [-4, 0) dug out of ground 12 cells deep. */
const HOLLOW = 8;
const WALL = recordValue(9, VOXEL_ROLE.wall, SHAPE_FULL, 0);
const WATER_CELL = recordValue(WATER, VOXEL_ROLE.liquid, SHAPE_FULL, 0);
const SMOKE_CELL = recordValue(SMOKE, VOXEL_ROLE.gas, 6, 0);
const SPECIAL: ReadonlyArray<readonly [number, number, number, number]> = [
  [-8, -4, -8, WALL],
  [-7, -4, -8, WATER_CELL],
  [-6, -4, -8, SMOKE_CELL],
];

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let worldDir = '';
let exportRoot = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const rid = (): string => `req-${randomBytes(16).toString('hex')}`;
const post = async (body: Record<string, unknown>, token = TOKEN): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const stroke = async (command: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op: 'editVoxels', projectId: PROJECT, requestId: rid(), args: { world: WORLD, command } });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), {}, null));
const fill = (min: number[], max: number[], mode: 'dig' | 'add'): Promise<{ status: number; json: Record<string, unknown> }> => stroke({ v: 2, grid: 0, kind: 'fill', min, max, mode, ...(mode === 'add' ? { voxel: { material: ROCK, role: VOXEL_ROLE.terrain, wetness: 0 } } : {}) });

/** Every file of the world folder (but the manifest, whose revision moves) by path and hash, and the manifest's lists. */
function folderState(): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out[relative(worldDir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(worldDir);
  const m = readVoxelWorldManifest(worldDir);
  out['world.json:lists'] = JSON.stringify({ regions: m.regions, grids: m.grids });
  return out;
}

async function onDisk(): Promise<VoxelStoreCandidate> {
  const m = readVoxelWorldManifest(worldDir);
  const { world } = await RegionWorld.open(join(worldDir, 'grid-0'), { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked', footprint: 512 }, m.regions);
  return world.store;
}

type Box = { at: readonly [number, number, number]; size: readonly [number, number, number]; density: number; fade: number; patchiness?: number; patchMetres?: number };

/**
 * The density a box gives a cell's middle, worked out here (metres): -1 outside; else density × min(1, d / fade), d
 * the metres to the nearest side or the top, rounded; with patches, each column of the box clear or not by the patch
 * noise (the share of ground left clear).
 */
function want(b: Box, x: number, y: number, z: number): number {
  const p = [(x + 0.5) * M, (y + 0.5) * M, (z + 0.5) * M] as const;
  const lo = [b.at[0] - b.size[0] / 2, b.at[1], b.at[2] - b.size[2] / 2];
  const hi = [b.at[0] + b.size[0] / 2, b.at[1] + b.size[1], b.at[2] + b.size[2] / 2];
  for (let i = 0; i < 3; i++) if (p[i]! < lo[i]! || p[i]! >= hi[i]!) return -1;
  const pc = b.patchiness ?? 0;
  if (pc === 0) {
    const d = Math.min(p[0] - lo[0]!, hi[0]! - p[0], p[2] - lo[2]!, hi[2]! - p[2], hi[1]! - p[1]);
    return b.fade === 0 ? b.density : Math.round(b.density * Math.min(1, d / b.fade));
  }
  // The patches, a column at a time: 2D value noise at the column's middle on the world's grid, its lattice a patch's
  // size, the engine's seed; remapped, a weight w by the share p cleared; w 0 no gas, else the top lowered by w.
  const n = valueNoise01(p[0] / b.patchMetres!, p[2] / b.patchMetres!, FOG_PATCH_SEED);
  const t = Math.min(1, Math.max(0, (n - 0.02) / 0.96));
  const w = Math.min(1, Math.max(0, (t * t * (3 - 2 * t) - pc) / Math.min(pc, 0.25)));
  if (w === 0) return 0;
  const top = lo[1]! + (hi[1]! - lo[1]!) * (0.4 + 0.6 * w);
  if (p[1] >= top) return 0;
  const d = Math.min(p[0] - lo[0]!, hi[0]! - p[0], p[2] - lo[2]!, hi[2]! - p[2], top - p[1]);
  return Math.round(b.density * (b.fade === 0 ? 1 : Math.min(1, d / b.fade)) * w);
}

/** The world's cells over [-lim, lim) × [-12, top) × [-lim, lim) as two sets: "x,y,z" → value of every gas cell, and a hash of every other cell with its place. */
async function cells(lim = 24, top = 8): Promise<{ gas: Map<string, number>; rest: string }> {
  const s = await onDisk();
  const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const gas = new Map<string, number>();
  const h = createHash('sha256');
  for (let x = -lim; x < lim; x++) for (let z = -lim; z < lim; z++) for (let y = -12; y < top; y++) {
    const v = valueOf(s.voxelAt(x, y, z, r));
    if (valueRole(v) === VOXEL_ROLE.gas && v !== SMOKE_CELL) gas.set(`${x},${y},${z}`, v);
    else if (v !== 0) h.update(`${x},${y},${z}=${v};`);
  }
  return { gas, rest: h.digest('hex') };
}

/** What the box's gas should be on the world as `open` says (whether a cell is open: air or the body's gas). */
function expected(b: Box, open: (x: number, y: number, z: number) => boolean, lim = 24, top = 8): Map<string, number> {
  const out = new Map<string, number>();
  for (let x = -lim; x < lim; x++) for (let z = -lim; z < lim; z++) for (let y = -12; y < top; y++) {
    const d = want(b, x, y, z);
    if (d > 0 && open(x, y, z)) out.set(`${x},${y},${z}`, recordValue(MIST, VOXEL_ROLE.gas, d, 0));
  }
  return out;
}

/** The made world's open cells: over the ground, and the hollow but for its three special cells. */
const openAtFirst = (x: number, y: number, z: number): boolean => y >= 0 || (x >= -HOLLOW && x < HOLLOW && z >= -HOLLOW && z < HOLLOW && y >= -4 && !SPECIAL.some(([a, b, c]) => a === x && b === y && c === z));

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-fog-'));
  exportRoot = join(root, 'exports');
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8532', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }], exportRoot, engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Mists').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  const s = createWorldStore(grid);
  flatGround(s, -48, 48, -48, 48, 12, 0);
  const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  for (let x = -HOLLOW; x < HOLLOW; x++) for (let z = -HOLLOW; z < HOLLOW; z++) for (let y = -4; y < 0; y++) s.setVoxel(x, y, z, air);
  for (const [x, y, z, v] of SPECIAL) s.setVoxel(x, y, z, readValue(v, { material: 0, role: 0, shape: 0, wetness: 0 }));
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Moor', components: { voxelWorld: { world: WORLD } } });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('fog bodies through the commands', () => {
  let fog = '';
  /** The body as made: a drag from the hollow's floor to the ground beyond it, 3 m high, fade 1 m. */
  let BOX: Box = { at: [0, 0, 0], size: [0, 0, 0], density: 10, fade: 1 };
  let firstRest = '';

  it('the world mode makes one by its own createEntity args: the open cells of its box filled at the fade, the gas part alone, one undo step', async () => {
    const before = folderState();
    const start = await cells();
    firstRest = start.rest;
    // The press on the hollow's floor at (-3.75, -2, -3.75) m, the release on the ground at (9.75, 0, 7.75) m.
    const args = fogBodyCreate({ sceneId: 'scene-main', world: WORLD, from: [-3.75, -2, -3.75], to: [9.75, 0, 7.75], heightM: 3, material: MIST, density: 10, fadeM: 1 })!;
    expect(args['components']).toEqual({ fogBody: { world: WORLD, size: [14, 3, 12], material: MIST, density: 10, fade: 1 } });
    expect((args['transform'] as { position: number[] }).position).toEqual([3, -2, 2]);
    BOX = { at: [3, -2, 2], size: [14, 3, 12], density: 10, fade: 1 };
    const made = await cmd('createEntity', args);
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    fog = made.json['createdId'] as string;
    const voxels = made.json['voxels'] as Array<{ op: string; parts: number; cells: number }>;
    expect(voxels.map((v) => v.op)).toEqual(['writeFog']);
    expect(voxels[0]!.parts).toBe(DERIVED_PART.gas);
    const now = await cells();
    expect(now.gas).toEqual(expected(BOX, openAtFirst));
    expect(now.gas.size).toBeGreaterThan(1000);
    expect(voxels[0]!.cells).toBe(now.gas.size);
    // Ground, the wall block, the water and the other gas are where and what they were.
    expect(now.rest).toBe(start.rest);
    const s = await onDisk();
    const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    for (const [x, y, z, v] of SPECIAL) expect(valueOf(s.voxelAt(x, y, z, r))).toBe(v);
    const after = folderState();
    expect((await lineStep('undo')).status).toBe(200);
    expect(folderState()).toEqual(before);
    expect((await query('queryEntity', { entityId: fog }))['entity']).toBeUndefined();
    expect((await lineStep('redo')).status).toBe(200);
    expect(folderState()).toEqual(after);
  });

  it('a setComponent edit and a move write it again: the old cells gone, the new box written; undo gives the bytes back', async () => {
    const before = folderState();
    const smaller = { world: WORLD, size: [8, 2, 8], material: MIST, density: 6, fade: 0 };
    const r = await cmd('setComponent', { entityId: fog, component: 'fogBody', value: smaller });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((r.json['voxels'] as Array<{ op: string }>).map((v) => v.op)).toEqual(['writeFog']);
    const b2: Box = { at: BOX.at, size: [8, 2, 8], density: 6, fade: 0 };
    expect((await cells()).gas).toEqual(expected(b2, openAtFirst));
    const moved = await cmd('setTransform', { entityId: fog, transform: { position: [-1, -2, -1] } });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    const b3: Box = { ...b2, at: [-1, -2, -1] };
    const now = await cells();
    expect(now.gas).toEqual(expected(b3, openAtFirst));
    expect(now.rest).toBe(firstRest);
    expect((await lineStep('undo')).status).toBe(200);
    expect((await lineStep('undo')).status).toBe(200);
    expect(folderState()).toEqual(before);
  });

  it('a setComponent of its patchiness and patch size writes it again as patches in one undo step; undo gives the bytes back', async () => {
    const before = folderState();
    const start = await cells();
    expect(start.gas).toEqual(expected(BOX, openAtFirst));
    const patched = { world: WORLD, size: [...BOX.size], material: MIST, density: BOX.density, fade: BOX.fade, patchiness: 0.8, patchMetres: 3 };
    const r = await cmd('setComponent', { entityId: fog, component: 'fogBody', value: patched });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((r.json['voxels'] as Array<{ op: string }>).map((v) => v.op)).toEqual(['writeFog']);
    const now = await cells();
    const b2: Box = { ...BOX, patchiness: 0.8, patchMetres: 3 };
    expect(now.gas).toEqual(expected(b2, openAtFirst));
    expect(now.gas).not.toEqual(start.gas);
    // Thinner in places: fewer cells hold gas or some hold less, none more than the even fill gave.
    expect([...now.gas.keys()].every((k) => start.gas.has(k))).toBe(true);
    expect(now.rest).toBe(start.rest);
    // Only the patch size changes: written again.
    const sized = await cmd('setComponent', { entityId: fog, component: 'fogBody', value: { ...patched, patchMetres: 7 } });
    expect(sized.status, JSON.stringify(sized.json)).toBe(200);
    expect((await cells()).gas).toEqual(expected({ ...b2, patchMetres: 7 }, openAtFirst));
    expect((await lineStep('undo')).status).toBe(200);
    expect((await cells()).gas).toEqual(now.gas);
    expect((await lineStep('undo')).status).toBe(200);
    expect(folderState()).toEqual(before);
  });

  it('follows a stroke in its box in the same stroke: a dug pit filled, raised ground holding none; one undo takes both back', async () => {
    const before = folderState();
    // A pit 1 m square and 1 m deep in the ground inside the box, beside the hollow.
    const dug = await fill([12, -2, 4], [13, -1, 5], 'dig');
    expect(dug.status, JSON.stringify(dug.json)).toBe(200);
    const water = dug.json['water'] as { parts: number; box: Record<string, number> } | undefined;
    expect(water?.parts).toBe(DERIVED_PART.gas);
    const pit = (x: number, y: number, z: number): boolean => x >= 12 && x <= 13 && z >= 4 && z <= 5 && y >= -2 && y <= -1;
    expect((await cells()).gas).toEqual(expected(BOX, (x, y, z) => openAtFirst(x, y, z) || pit(x, y, z)));
    // Ground raised a metre over the fog in the hollow's corner.
    const raised = await fill([4, -4, 4], [7, -3, 7], 'add');
    expect(raised.status, JSON.stringify(raised.json)).toBe(200);
    const mound = (x: number, y: number, z: number): boolean => x >= 4 && x <= 7 && z >= 4 && z <= 7 && y >= -4 && y <= -3;
    const now = await cells();
    expect(now.gas).toEqual(expected(BOX, (x, y, z) => (openAtFirst(x, y, z) || pit(x, y, z)) && !mound(x, y, z)));
    for (const k of now.gas.keys()) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      expect(mound(x, y, z), k).toBe(false);
    }
    expect((await lineStep('undo')).status).toBe(200);
    expect((await lineStep('undo')).status).toBe(200);
    expect(folderState()).toEqual(before);
  });

  it('a box wider than 200 m: written, a chunk at a time, and taken back whole', async () => {
    const before = folderState();
    const t0 = performance.now();
    const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Moor fog', transform: { position: [0, 4, 0] }, components: { fogBody: { world: WORLD, size: [220, 1, 210], material: MIST, density: 4, fade: 0 } } });
    const ms = performance.now() - t0;
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const voxels = made.json['voxels'] as Array<{ op: string; cells: number; chunks: unknown[] }>;
    expect(voxels.map((v) => v.op)).toEqual(['writeFog']);
    // 440 × 420 columns, two rows, all open air 4 m over the ground.
    expect(voxels[0]!.cells).toBe(440 * 420 * 2);
    console.info(`[fog] a 220 × 210 m body: ${voxels[0]!.cells} cells in ${voxels[0]!.chunks.length} chunks, command ${ms.toFixed(0)} ms`);
    const s = await onDisk();
    const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    expect(valueOf(s.voxelAt(-219, 8, 205, r))).toBe(recordValue(MIST, VOXEL_ROLE.gas, 4, 0));
    expect(valueOf(s.voxelAt(219, 9, -210, r))).toBe(recordValue(MIST, VOXEL_ROLE.gas, 4, 0));
    expect(valueOf(s.voxelAt(220, 8, 0, r))).toBe(0);
    expect((await lineStep('undo')).status).toBe(200);
    expect(folderState()).toEqual(before);
  });

  it('takes its gas with it when deleted; undo brings it back', async () => {
    const before = folderState();
    const r = await cmd('deleteEntity', { entityId: fog });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const now = await cells();
    expect(now.gas.size).toBe(0);
    expect(now.rest).toBe(firstRest);
    expect((await lineStep('undo')).status).toBe(200);
    expect(folderState()).toEqual(before);
  });

  it('exports the gas voxels, never the record', async () => {
    const r = await fetch(`${base()}/api/v1/admin/projects/${PROJECT}/export`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: '{}' });
    const json = (await r.json()) as { outputDir?: string };
    expect(r.status, JSON.stringify(json)).toBe(200);
    const out = join(exportRoot, String(json.outputDir));
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const all = files(out);
    // Every file but the engine's code (which names the component, as it names every one): the scenes, the catalog, the content.
    const data = all.filter((f) => !relative(out, f).startsWith('js/'));
    expect(data.some((f) => relative(out, f) === 'scene.json')).toBe(true);
    expect(data.filter((f) => readFileSync(f).includes('"fogBody"')).map((f) => relative(out, f)), 'no fog body record in the export').toEqual([]);
    const m = readVoxelWorldManifest(worldDir);
    const shipped = new Set(all.map((f) => f.split('/').pop()));
    for (const name of m.regions) expect(shipped.has(createHash('sha256').update(readFileSync(join(worldDir, 'grid-0', name))).digest('hex')), name).toBe(true);
    expect((await cells()).gas.size, 'the fog is in the files that shipped').toBeGreaterThan(1000);
    rmSync(out, { recursive: true, force: true });
  });
});
