/**
 * Fog bodies in structures through the commands, against a real backend over
 * HTTP with a project and its voxel world on disk (flat ground, generated
 * houses): a body whose box's middle lies in a house's box writes the house's
 * grid cells and none of the world's (its box on the grid's axes, where it
 * stands relative to the house, in the house's open cells), one undo step; the
 * house moved and turned by a yaw no multiple of 90° round the body (a root
 * object, kept in its world place, as a prop that is not the house's child)
 * has its gas written again where it now stands in the house, the house's own
 * cells and the world untouched, one undo step; a reshape of the house writes
 * its gas again over the new rooms in the same undo step, and neither the
 * reshape nor a hand edit of the grid keeps any of the gas as the house's
 * overrides; dragged out of the door the body moves to the world's lattice
 * (the grid's gas cleared, the world's written, one undo step); a body in two
 * houses' boxes takes the lower grid id's. A body as a house's child: refused
 * under any other object; the house moved and turned writes nothing (its grid
 * and the world byte-identical); dragged out it moves to the world's lattice;
 * unparented in place nothing changes; a reshape keeps its gas, no
 * overrides; the house pasted with it and a root body standing in it: the
 * copy holds the child's gas and none of the root's, one command, and a
 * regenerate of the copy keeps it; duplicated 0.5 m off (its box over its
 * source's) the copy's child writes the copy's grid. The editor's box of a body in a turned
 * house (the one its Scene view draws) is the box of the cells written, on
 * the house's axes. The cells each step should hold are worked out here from
 * the box and the generator, not by the writer.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { hexToBytes } from '@thirdlight/shared';
import { structureDefinitionOf } from '@thirdlight/project-model';
import { BUILDING_GENERATOR, chunkGrid, chunkOfKey, createDenseChunk, createWorldStore, decodeOverrides, denseValue, exportOrAir, recordValue, valueMaterial, valueOf, valueRole, VOXEL_ROLE, type CellBox, type StructureDefinition, type VoxelRecord } from '@thirdlight/voxel';
import { readVoxelWorldManifest, RegionWorld, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { fogBodyBoxes, fogBodyLatticeText, type FogBodyObject } from '../../../packages/editor/src/session/fog-body-box';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8581';
const TOKEN = 'fog-houses-token';
const PROJECT = 'fog-houses';
const WORLD = 'street';
const WORLD_ID = '3a4b5c6d7e8f90a1b2c3d4e5f6a7b8c9';
const MIST = 22;
const M = 0.5;
const grid = chunkGrid(32);
type Pt = [number, number];
const rect = (id: string, x0: number, z0: number, x1: number, z1: number): { id: string; points: Pt[] } => ({ id, points: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] });
const MAT = { wall: 10, floor: 14, roof: 13, foundation: 6, stair: 14 };
/** An 8 × 6 m house of one storey, its door on its first edge (z = 0 in its frame). */
const HOUSE = { world: WORLD, footprint: [rect('main', 0, 0, 16, 12)], storeys: 1, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: MAT, openings: [{ id: 'door', polygon: 'main', edge: 0, storey: 0, at: 6, width: 3, height: 4, sill: 0 }], stairs: [] };
const yawQ = (deg: number): [number, number, number, number] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => (await post({ op, projectId: PROJECT, args })).json;
const revision = async (): Promise<number> => (await query('queryProject'))['revision'] as number;
const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), args, null));
  expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  return r.json;
};
const lineStep = async (op: 'undo' | 'redo'): Promise<void> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), {}, null));
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
};
const opsOf = (json: Record<string, unknown>): string[] => ((json['voxels'] ?? []) as Array<{ op: string }>).map((v) => v.op);
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** Every file under the world folder (but the manifest, whose revision moves) by path and hash, under `rel` alone when given. */
function folderState(rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name !== 'world.json') out[relative(worldDir, p)] = sha(readFileSync(p));
    }
  };
  walk(join(worldDir, rel));
  return out;
}

/** A lattice's cells on disk ("x,y,z" → value, air left out): 0 the world grid (inside `near`), else a structure grid. */
async function latticeCells(id: number, near?: CellBox): Promise<Map<string, number>> {
  const m = readVoxelWorldManifest(worldDir);
  const regions = id === 0 ? m.regions : (m.grids.find((g) => g.id === id)?.regions ?? []);
  const { world } = await RegionWorld.open(join(worldDir, `grid-${id}`), { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked', footprint: 512, ...(id === 0 ? {} : { gridId: id }) }, regions);
  const out = new Map<string, number>();
  if (near !== undefined) {
    const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
    for (let x = near.minX; x <= near.maxX; x++) for (let y = near.minY; y <= near.maxY; y++) for (let z = near.minZ; z <= near.maxZ; z++) {
      const v = valueOf(world.store.voxelAt(x, y, z, r));
      if (v !== 0) out.set(`${x},${y},${z}`, v);
    }
    return out;
  }
  const d = createDenseChunk(grid);
  for (const key of world.store.chunkKeys()) {
    const c = chunkOfKey(grid, key);
    exportOrAir(world.store, c.cx, c.cy, c.cz, d);
    for (let i = 0; i < grid.cellsPerChunk; i++) {
      const v = denseValue(d, i);
      if (v !== 0) out.set(`${c.cx * 32 + (i >>> 10)},${c.cy * 32 + (i & 31)},${c.cz * 32 + ((i >>> 5) & 31)}`, v);
    }
  }
  return out;
}

const gasOf = (cells: ReadonlyMap<string, number>): Map<string, number> => new Map([...cells].filter(([, v]) => valueRole(v) === VOXEL_ROLE.gas));
const restOf = (cells: ReadonlyMap<string, number>): Map<string, number> => new Map([...cells].filter(([, v]) => valueRole(v) !== VOXEL_ROLE.gas));

type Box = { at: readonly [number, number, number]; size: readonly [number, number, number]; density: number; fade: number };

/** The density a box gives a cell's middle (its lattice's metres), worked out here: -1 outside; else density × min(1, d / fade), d the metres to the nearest side or the top, rounded. */
function want(b: Box, x: number, y: number, z: number): number {
  const p = [(x + 0.5) * M, (y + 0.5) * M, (z + 0.5) * M] as const;
  const lo = [b.at[0] - b.size[0] / 2, b.at[1], b.at[2] - b.size[2] / 2];
  const hi = [b.at[0] + b.size[0] / 2, b.at[1] + b.size[1], b.at[2] + b.size[2] / 2];
  for (let i = 0; i < 3; i++) if (p[i]! < lo[i]! || p[i]! >= hi[i]!) return -1;
  const d = Math.min(p[0] - lo[0]!, hi[0]! - p[0], p[2] - lo[2]!, hi[2]! - p[2], hi[1]! - p[1]);
  return b.fade === 0 ? b.density : Math.round(b.density * Math.min(1, d / b.fade));
}

/** The gas a box should give the cells `open` says are open, inside `clip` (its lattice's cells). */
function expectedGas(b: Box, clip: CellBox, open: (x: number, y: number, z: number) => boolean): Map<string, number> {
  const out = new Map<string, number>();
  const c = (v: number): number => Math.floor(v / M);
  for (let x = Math.max(clip.minX, c(b.at[0] - b.size[0] / 2) - 1); x <= Math.min(clip.maxX, c(b.at[0] + b.size[0] / 2) + 1); x++) {
    for (let z = Math.max(clip.minZ, c(b.at[2] - b.size[2] / 2) - 1); z <= Math.min(clip.maxZ, c(b.at[2] + b.size[2] / 2) + 1); z++) {
      for (let y = Math.max(clip.minY, c(b.at[1]) - 1); y <= Math.min(clip.maxY, c(b.at[1] + b.size[1]) + 1); y++) {
        const d = want(b, x, y, z);
        if (d > 0 && open(x, y, z)) out.set(`${x},${y},${z}`, recordValue(MIST, VOXEL_ROLE.gas, d, 0));
      }
    }
  }
  return out;
}

/** A structure object's definition and grid as the scene holds them now. */
async function structureOf(entityId: string): Promise<{ grid: number; component: Record<string, unknown>; def: StructureDefinition; box: CellBox }> {
  const component = ((await query('queryEntity', { entityId }))['entity'] as { components: { voxelStructure: Record<string, unknown> } }).components.voxelStructure;
  const def = BUILDING_GENERATOR.canonical(structureDefinitionOf(component));
  return { grid: component['grid'] as number, component, def, box: BUILDING_GENERATOR.box(def) };
}

/** What the generator makes for a definition ("x,y,z" → value, air left out), worked out here from its chunks. */
function generated(def: StructureDefinition): Map<string, number> {
  const b = BUILDING_GENERATOR.box(def);
  const out = new Map<string, number>();
  const d = createDenseChunk(grid);
  for (let cx = b.minX >> 5; cx <= b.maxX >> 5; cx++) for (let cy = b.minY >> 5; cy <= b.maxY >> 5; cy++) for (let cz = b.minZ >> 5; cz <= b.maxZ >> 5; cz++) {
    if (!BUILDING_GENERATOR.chunk(def, grid, cx, cy, cz, d)) continue;
    for (let i = 0; i < grid.cellsPerChunk; i++) {
      const v = denseValue(d, i);
      if (v !== 0) out.set(`${cx * 32 + (i >>> 10)},${cy * 32 + (i & 31)},${cz * 32 + ((i >>> 5) & 31)}`, v);
    }
  }
  return out;
}

/** The highest floor or foundation cell of a lattice's cells. */
const floorTopOf = (cells: ReadonlyMap<string, number>): number => Math.max(...[...cells].filter(([, v]) => valueRole(v) === VOXEL_ROLE.floor || valueRole(v) === VOXEL_ROLE.foundation).map(([k]) => Number(k.split(',')[1])));

/** A house's overrides as stored (null: no file). */
function overridesOf(gridId: number): Array<{ value: number }> | null {
  const p = join(worldDir, `grid-${gridId}`, 'overrides.tlvo');
  if (!existsSync(p)) return null;
  const o = decodeOverrides(grid, new Uint8Array(readFileSync(p)));
  return [...o.chunks.values()].flatMap((c) => Array.from({ length: c.value.count }, (_, k) => ({ value: c.value.values[k]! })));
}

/** A point of a house's frame in the world: turned by its yaw about up, then moved to its position. */
function inWorld(pos: readonly number[], yawDeg: number, p: readonly number[]): [number, number, number] {
  const a = (yawDeg * Math.PI) / 180;
  return [pos[0]! + Math.cos(a) * p[0]! + Math.sin(a) * p[2]!, pos[1]! + p[1]!, pos[2]! - Math.sin(a) * p[0]! + Math.cos(a) * p[2]!];
}

/** A world point in a house's frame (the inverse of {@link inWorld}). */
function inFrame(pos: readonly number[], yawDeg: number, p: readonly number[]): [number, number, number] {
  const a = (yawDeg * Math.PI) / 180;
  const dx = p[0]! - pos[0]!;
  const dz = p[2]! - pos[2]!;
  return [Math.cos(a) * dx - Math.sin(a) * dz, p[1]! - pos[1]!, Math.sin(a) * dx + Math.cos(a) * dz];
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-fog-houses-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8582', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Fog houses').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  const s = createWorldStore(grid);
  flatGround(s, -96, 96, -96, 96, 6, 0);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Street', components: { voxelWorld: { world: WORLD } } });
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('fog bodies in structures through the commands', () => {
  let house = '';
  let gridId = 0;
  let body = '';
  /** The body in the house's frame (its bottom centre in metres). */
  let BOX: Box = { at: [0, 0, 0], size: [4, 2, 3], density: 9, fade: 0.5 };
  /** The body's place in the world (its bottom centre, metres). */
  let AT: [number, number, number] = [0, 0, 0];
  /** Where the house stands first, and after it is moved. */
  const P1 = [-30, 0, 30] as const;
  const P2 = [-31, 0, 29] as const;
  /** The world cells round the house and the street beside it, read for any gas. */
  const STREET: CellBox = { minX: -100, maxX: -40, minY: -2, maxY: 24, minZ: 20, maxZ: 90 };

  it('a body whose middle lies in a house turned 30° writes the house grid\'s open cells on its axes, none of the world\'s; one undo step', async () => {
    house = (await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'House', transform: { position: [...P1], rotation: yawQ(30) }, components: { voxelStructure: HOUSE } }))['createdId'] as string;
    const s = await structureOf(house);
    gridId = s.grid;
    const empty = await latticeCells(gridId);
    expect(gasOf(empty).size).toBe(0);
    const worldFiles = folderState('grid-0');
    const before = folderState();
    // The room's middle in the house's frame, its floor's top under the body; the body stands there in the world.
    BOX = { ...BOX, at: [4, (floorTopOf(empty) + 1) * M, 3] };
    AT = inWorld(P1, 30, BOX.at);
    const made = await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Room fog', transform: { position: [...AT] }, components: { fogBody: { world: WORLD, size: [...BOX.size], material: MIST, density: BOX.density, fade: BOX.fade } } });
    body = made['createdId'] as string;
    expect(opsOf(made)).toEqual(['writeFog']);
    const answer = (made['voxels'] as Array<{ chunks: unknown[]; grids?: Array<{ grid: number }> }>)[0]!;
    expect(answer.chunks).toEqual([]);
    expect(answer.grids?.map((g) => g.grid)).toEqual([gridId]);
    const now = await latticeCells(gridId);
    const gas = gasOf(now);
    expect(gas).toEqual(expectedGas(BOX, s.box, (x, y, z) => !empty.has(`${x},${y},${z}`)));
    expect(gas.size).toBeGreaterThan(100);
    expect(restOf(now)).toEqual(empty);
    // None of the world's cells: its files are the bytes they were.
    expect(folderState('grid-0')).toEqual(worldFiles);
    expect(overridesOf(gridId)).toBeNull();
    const after = folderState();
    await lineStep('undo');
    expect(folderState()).toEqual(before);
    await lineStep('redo');
    expect(folderState()).toEqual(after);
  });

  it('the house moved and turned 47° round the body (a root object, kept in its place): its gas written again where it now stands in the house, the house\'s own cells and the world untouched; one undo step', async () => {
    const before = folderState();
    const gridRest = restOf(await latticeCells(gridId));
    const worldFiles = folderState('grid-0');
    const moved = await ok('setTransform', { entityId: house, transform: { position: [...P2], rotation: yawQ(47) } });
    expect(opsOf(moved)).toEqual(['writeFog']);
    const s = await structureOf(house);
    const local = inFrame(P2, 47, AT);
    const now = await latticeCells(gridId);
    expect(restOf(now)).toEqual(gridRest);
    expect(gasOf(now)).toEqual(expectedGas({ ...BOX, at: local }, s.box, (x, y, z) => !gridRest.has(`${x},${y},${z}`)));
    expect(gasOf(now).size).toBeGreaterThan(100);
    expect(folderState('grid-0')).toEqual(worldFiles);
    expect(gasOf(await latticeCells(0, STREET)).size).toBe(0);
    const after = folderState();
    await lineStep('undo');
    expect(folderState()).toEqual(before);
    await lineStep('redo');
    expect(folderState()).toEqual(after);
    BOX = { ...BOX, at: local };
  });

  it('the editor draws the body\'s box where its gas is written: the written cells\' box, on the turned grid\'s axes; its Inspector names the house and says it stays behind', async () => {
    const objectOf = async (entityId: string): Promise<FogBodyObject> => {
      const e = (await query('queryEntity', { entityId }))['entity'] as { id: string; name?: string; parentId?: string | null; components: Record<string, unknown> & { transform: { position: number[]; rotation: number[]; scale: number[] } } };
      const t = e.components.transform;
      return { id: e.id, name: e.name ?? e.id, parentId: e.parentId ?? null, position: t.position, rotation: t.rotation, scale: t.scale, components: e.components };
    };
    const objects = [await objectOf(house), await objectOf(body)];
    const [drawn] = fogBodyBoxes(objects, body);
    expect(drawn).toMatchObject({ entityId: body, lattice: gridId, structure: house, parent: null });
    // The box of the gas cells the writer put in the grid (the room is open round the box, so every cell of it holds gas).
    const keys = [...gasOf(await latticeCells(gridId)).keys()].map((k) => k.split(',').map(Number));
    const written = { minX: Math.min(...keys.map((c) => c[0]!)), maxX: Math.max(...keys.map((c) => c[0]!)), minY: Math.min(...keys.map((c) => c[1]!)), maxY: Math.max(...keys.map((c) => c[1]!)), minZ: Math.min(...keys.map((c) => c[2]!)), maxZ: Math.max(...keys.map((c) => c[2]!)) };
    expect(drawn!.cells).toEqual(written);
    // Its corners are those cells' faces turned with the house (47° at P2): the outline lies on the grid's axes.
    for (let k = 0; k < 8; k++) {
      const local = [(k & 1 ? written.maxX + 1 : written.minX) * M, (k & 2 ? written.maxY + 1 : written.minY) * M, (k & 4 ? written.maxZ + 1 : written.minZ) * M];
      const w = inWorld(P2, 47, local);
      for (let a = 0; a < 3; a++) expect(drawn!.corners![k]![a]).toBeCloseTo(w[a]!, 6);
    }
    const text = fogBodyLatticeText(drawn!, (id) => objects.find((o) => o.id === id)?.name ?? id);
    expect(text.writes).toBe(`House's own cells (grid ${gridId})`);
    expect(text.moves).toContain('stays behind when the house moves');
  });

  it('a reshape of the house writes its gas again over the new room in the same step, keeps none as overrides, nor does a hand edit; undo gives the bytes back', async () => {
    const before = folderState();
    const s0 = await structureOf(house);
    const taller = await ok('setComponent', { entityId: house, component: 'voxelStructure', value: { ...s0.component, storeyHeight: 8 } });
    expect(opsOf(taller)).toContain('writeFog');
    const s = await structureOf(house);
    const gen = generated(s.def);
    const now = await latticeCells(gridId);
    // The grid holds what the generator makes, and the body's gas in its open cells: nothing kept from before.
    expect(restOf(now)).toEqual(gen);
    expect(gasOf(now)).toEqual(expectedGas(BOX, s.box, (x, y, z) => !gen.has(`${x},${y},${z}`)));
    expect(overridesOf(gridId)).toBeNull();
    // A hand edit of the grid among the body's gas: a 1 m block raised in the room. Its 8 cells are the overrides; the gas is not.
    const g0 = gasOf(now);
    const c = [...g0.keys()].map((k) => k.split(',').map(Number)).find(([x, y, z]) => [0, 1].every((i) => [0, 1].every((j) => [0, 1].every((k) => g0.has(`${x! + i},${y! + j},${z! + k}`)))))!;
    const edit = await post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${createHash('sha1').update(String(Math.random())).digest('hex').slice(0, 32)}`, args: { world: WORLD, command: { v: 2, grid: gridId, kind: 'fill', min: c, max: c.map((v) => v + 1), mode: 'add', voxel: { material: 10, role: VOXEL_ROLE.wall, wetness: 0 } } } });
    expect(edit.status, JSON.stringify(edit.json).slice(0, 400)).toBe(200);
    const kept = overridesOf(gridId)!;
    expect(kept.length).toBe(8);
    expect(kept.every((o) => valueRole(o.value) === VOXEL_ROLE.wall)).toBe(true);
    const edited = await latticeCells(gridId);
    expect(gasOf(edited)).toEqual(expectedGas(BOX, s.box, (x, y, z) => !restOf(edited).has(`${x},${y},${z}`)));
    // Reshaped again over the hand edit: the block kept (an override), the gas round it again, none of it kept.
    const wider = await ok('setComponent', { entityId: house, component: 'voxelStructure', value: { ...s.component, storeyHeight: 7 } });
    expect(opsOf(wider)).toContain('writeFog');
    const s2 = await structureOf(house);
    const again = await latticeCells(gridId);
    expect(overridesOf(gridId)!.every((o) => valueRole(o.value) === VOXEL_ROLE.wall)).toBe(true);
    expect(gasOf(again)).toEqual(expectedGas(BOX, s2.box, (x, y, z) => !restOf(again).has(`${x},${y},${z}`)));
    expect(gasOf(again).size).toBeGreaterThan(100);
    await lineStep('undo');
    await lineStep('undo');
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });

  it('dragged out of the door: the grid\'s gas cleared, the world\'s written in its open cells, one undo step', async () => {
    const before = folderState();
    const gridRest = restOf(await latticeCells(gridId));
    // 6 m out of the door (z under 0 in the house's frame), on the ground.
    const local = [4, 0, -6] as const;
    const at = inWorld(P2, 47, local);
    const r = await ok('setTransform', { entityId: body, transform: { position: at } });
    expect(opsOf(r)).toEqual(['writeFog']);
    const inGrid = await latticeCells(gridId);
    expect(gasOf(inGrid).size).toBe(0);
    expect(restOf(inGrid)).toEqual(gridRest);
    const world = await latticeCells(0, STREET);
    const gas = gasOf(world);
    expect(gas).toEqual(expectedGas({ ...BOX, at }, STREET, (x, y) => y >= 0));
    expect(gas.size).toBeGreaterThan(100);
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });

  it('a body in two houses\' boxes takes the lower grid id\'s', async () => {
    const a = (await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'House A', transform: { position: [40, 0, -40] }, components: { voxelStructure: HOUSE } }))['createdId'] as string;
    const b = (await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'House B', transform: { position: [43, 0, -40] }, components: { voxelStructure: HOUSE } }))['createdId'] as string;
    const sa = await structureOf(a);
    const sb = await structureOf(b);
    expect(sa.grid).toBeLessThan(sb.grid);
    const ga = await latticeCells(sa.grid);
    const gb = await latticeCells(sb.grid);
    // In both boxes (A's runs to 8 m and past by its eaves, B's starts at 3 m): x 5.5 m in A's frame, 2.5 m in B's.
    const top = floorTopOf(ga);
    const box: Box = { at: [45.5, (top + 1) * M, -37], size: [2, 1.5, 2], density: 7, fade: 0 };
    const made = await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Shared fog', transform: { position: [...box.at] }, components: { fogBody: { world: WORLD, size: [...box.size], material: MIST, density: box.density, fade: box.fade } } });
    expect(opsOf(made)).toEqual(['writeFog']);
    const inA = await latticeCells(sa.grid);
    expect(gasOf(inA)).toEqual(expectedGas({ ...box, at: [5.5, box.at[1], 3] }, sa.box, (x, y, z) => !ga.has(`${x},${y},${z}`)));
    expect(gasOf(inA).size).toBeGreaterThan(0);
    expect(await latticeCells(sb.grid)).toEqual(gb);
    expect(gasOf(await latticeCells(0, { minX: 70, maxX: 110, minY: -2, maxY: 24, minZ: -90, maxZ: -60 })).size).toBe(0);
  });
});

describe('a fog body as a structure\'s child', () => {
  let house = '';
  let gridId = 0;
  let child = '';
  /** The child's box in the house's frame (its position as stored: its bottom centre, metres). */
  let BOX: Box = { at: [0, 0, 0], size: [4, 2, 3], density: 9, fade: 0.5 };
  /** A root body in the same house, of another gas. */
  const ROOT_MAT = 23;
  let ROOT: Box = { at: [0, 0, 0], size: [1.5, 1.5, 1.5], density: 6, fade: 0 };
  /** Where the house stands first, and after it is moved. */
  const P1 = [5, 0, -10] as const;
  const P2 = [7, 0, -12] as const;
  /** The world cells round the house, read for any gas. */
  const NEAR: CellBox = { minX: -10, maxX: 50, minY: -2, maxY: 24, minZ: -60, maxZ: 10 };
  const gridFiles = (): Record<string, string> => folderState(`grid-${gridId}`);
  const entity = async (entityId: string): Promise<Record<string, unknown>> => (await query('queryEntity', { entityId }))['entity'] as Record<string, unknown>;
  const fog = (b: Box, material = MIST): Record<string, unknown> => ({ fogBody: { world: WORLD, size: [...b.size], material, density: b.density, fade: b.fade } });

  it('a body is accepted as a structure\'s child and writes the house grid from its place in the house; refused under any other object', async () => {
    house = (await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'House C', transform: { position: [...P1], rotation: yawQ(30) }, components: { voxelStructure: HOUSE } }))['createdId'] as string;
    const s = await structureOf(house);
    gridId = s.grid;
    const empty = await latticeCells(gridId);
    BOX = { ...BOX, at: [4, (floorTopOf(empty) + 1) * M, 3] };
    const marker = (await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Marker', transform: { position: [...P1] } }))['createdId'] as string;
    const refused = await post(commandEnvelope('createEntity', PROJECT, await revision(), { sceneId: 'scene-main', kind: 'group', name: 'Stray fog', parentId: marker, transform: { position: [...BOX.at] }, components: fog(BOX) }, null));
    expect(refused.status).not.toBe(200);
    expect(JSON.stringify(refused.json)).toContain('fog_body_parented');
    const worldFiles = folderState('grid-0');
    const made = await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Room fog', parentId: house, transform: { position: [...BOX.at] }, components: fog(BOX) });
    child = made['createdId'] as string;
    expect(opsOf(made)).toEqual(['writeFog']);
    const now = await latticeCells(gridId);
    expect(gasOf(now)).toEqual(expectedGas(BOX, s.box, (x, y, z) => !empty.has(`${x},${y},${z}`)));
    expect(gasOf(now).size).toBeGreaterThan(100);
    expect(restOf(now)).toEqual(empty);
    expect(folderState('grid-0')).toEqual(worldFiles);
  });

  it('the house moved and turned 47°: no voxel stroke, its grid and the world byte-identical; one undo step', async () => {
    const grid0 = gridFiles();
    const world0 = folderState('grid-0');
    const rev = await revision();
    const moved = await ok('setTransform', { entityId: house, transform: { position: [...P2], rotation: yawQ(47) } });
    expect(opsOf(moved)).toEqual([]);
    expect(gridFiles()).toEqual(grid0);
    expect(folderState('grid-0')).toEqual(world0);
    expect(gasOf(await latticeCells(0, NEAR)).size).toBe(0);
    await lineStep('undo');
    expect(await revision()).toBe(rev + 2);
    expect(((await entity(house))['components'] as { transform: { position: number[] } }).transform.position).toEqual([...P1]);
    await lineStep('redo');
    expect(gridFiles()).toEqual(grid0);
  });

  it('dragged out of the box: the grid\'s gas cleared, the world\'s written where it stands; one undo step, byte-exact', async () => {
    const before = folderState();
    const gridRest = restOf(await latticeCells(gridId));
    // 6 m out of the door (z under 0 in the house's frame), on the ground: its place is the house's frame still.
    const local = [4, 0, -6] as const;
    const r = await ok('setTransform', { entityId: child, transform: { position: [...local] } });
    expect(opsOf(r)).toEqual(['writeFog']);
    const inGrid = await latticeCells(gridId);
    expect(gasOf(inGrid).size).toBe(0);
    expect(restOf(inGrid)).toEqual(gridRest);
    const gas = gasOf(await latticeCells(0, NEAR));
    expect(gas).toEqual(expectedGas({ ...BOX, at: inWorld(P2, 47, local) }, NEAR, (x, y) => y >= 0));
    expect(gas.size).toBeGreaterThan(100);
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });

  it('unparented in place and parented again: no cell changes', async () => {
    const before = folderState();
    const out = await ok('moveEntities', { entityIds: [child], parentId: null });
    expect(opsOf(out)).toEqual([]);
    const at = ((await entity(child))['components'] as { transform: { position: number[] } }).transform.position;
    inWorld(P2, 47, BOX.at).forEach((v, i) => expect(at[i]).toBeCloseTo(v, 5));
    expect(folderState()).toEqual(before);
    const back = await ok('moveEntities', { entityIds: [child], parentId: house });
    expect(opsOf(back)).toEqual([]);
    expect(folderState()).toEqual(before);
  });

  it('a reshape keeps the child\'s gas over the new room, none of it an override', async () => {
    const before = folderState();
    const s0 = await structureOf(house);
    const taller = await ok('setComponent', { entityId: house, component: 'voxelStructure', value: { ...s0.component, storeyHeight: 8 } });
    expect(opsOf(taller)).toContain('writeFog');
    const s = await structureOf(house);
    const gen = generated(s.def);
    const now = await latticeCells(gridId);
    expect(restOf(now)).toEqual(gen);
    expect(gasOf(now)).toEqual(expectedGas(BOX, s.box, (x, y, z) => !gen.has(`${x},${y},${z}`)));
    expect(overridesOf(gridId)).toBeNull();
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });

  it('the house pasted with its child and a root body standing in it: one command, the copy keeps the child\'s gas and none of the root\'s; a regenerate of the copy keeps it', async () => {
    const empty = restOf(await latticeCells(gridId));
    // A root body of another gas in the house's far corner, clear of the child's box.
    ROOT = { ...ROOT, at: [7, BOX.at[1], 1.5] };
    const rootMade = await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Corner fog', transform: { position: inWorld(P2, 47, ROOT.at) }, components: fog(ROOT, ROOT_MAT) });
    expect(opsOf(rootMade)).toEqual(['writeFog']);
    const source = await latticeCells(gridId);
    const rootGas = [...gasOf(source).values()].filter((v) => valueMaterial(v) === ROOT_MAT).length;
    expect(rootGas).toBeGreaterThan(0);
    const before = folderState();
    const sourceFiles = gridFiles();
    const world0 = folderState('grid-0');
    const values = [await entity(house), await entity(child)].map((e) => ({ id: e['id'], name: e['name'], ...(e['parentId'] !== undefined ? { parentId: e['parentId'] } : {}), components: e['components'] }));
    const pasted = await ok('pasteEntities', { sceneId: 'scene-main', entities: values, offset: [0, 0, 30] });
    expect(opsOf(pasted)).toEqual(['writeStructures', 'writeFog']);
    const copy = pasted['createdId'] as string;
    const c = await structureOf(copy);
    expect(c.grid).not.toBe(gridId);
    const cells = await latticeCells(c.grid);
    expect(restOf(cells)).toEqual(empty);
    expect(gasOf(cells)).toEqual(expectedGas(BOX, c.box, (x, y, z) => !empty.has(`${x},${y},${z}`)));
    expect(gridFiles()).toEqual(sourceFiles);
    expect(folderState('grid-0')).toEqual(world0);
    // A regenerate of the copy (a taller storey) writes its child's gas again over the new room, none kept as overrides.
    const taller = await ok('setComponent', { entityId: copy, component: 'voxelStructure', value: { ...c.component, storeyHeight: 8 } });
    expect(opsOf(taller)).toContain('writeFog');
    const c2 = await structureOf(copy);
    const gen = generated(c2.def);
    const again = await latticeCells(c.grid);
    expect(restOf(again)).toEqual(gen);
    expect(gasOf(again)).toEqual(expectedGas(BOX, c2.box, (x, y, z) => !gen.has(`${x},${y},${z}`)));
    expect(overridesOf(c.grid)).toBeNull();
    await lineStep('undo');
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });

  it('Duplicate (the copy 0.5 m off, its box over its source\'s): the copy\'s child writes the copy\'s grid, not the lower id it also stands in; the source untouched', async () => {
    const empty = restOf(await latticeCells(gridId));
    const before = folderState();
    const sourceFiles = gridFiles();
    const world0 = folderState('grid-0');
    const values = [await entity(house), await entity(child)].map((e) => ({ id: e['id'], name: e['name'], ...(e['parentId'] !== undefined ? { parentId: e['parentId'] } : {}), components: e['components'] }));
    // The editor's Duplicate: the selection with its children, 0.5 m to the right.
    const dup = await ok('pasteEntities', { sceneId: 'scene-main', entities: values, offset: [0.5, 0, 0] });
    const copy = dup['createdId'] as string;
    const c = await structureOf(copy);
    expect(c.grid).toBeGreaterThan(gridId);
    const cells = await latticeCells(c.grid);
    expect(restOf(cells)).toEqual(empty);
    expect(gasOf(cells)).toEqual(expectedGas(BOX, c.box, (x, y, z) => !empty.has(`${x},${y},${z}`)));
    expect(gasOf(cells).size).toBeGreaterThan(100);
    expect(gridFiles()).toEqual(sourceFiles);
    expect(folderState('grid-0')).toEqual(world0);
    await lineStep('undo');
    expect(folderState()).toEqual(before);
  });
});
