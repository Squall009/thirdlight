/**
 * A city's maps imported into a world, against a real backend over HTTP: four real PNGs and their table in the game
 * folder, a small world on disk, the compiled cells read back. Two buildings (a closed one with a tower on a wider
 * base, an open one) on level ground beside a road: each wall's windows, floors, roof, parapet and door are the cells
 * the table's metres say, the ground's surface and the material under it, and ground outside the maps is untouched.
 * A changed city imported again from its folder alone keeps the materials it was given and the cells dug by hand; its
 * undo and redo give the cells back. A name no material fits, a number the table lacks and maps of two sizes are
 * refused with the world's files as they were; what is only unlikely is built and warned of.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createTestBackend, png16Units, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, SHAPE_FULL, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes, pngBytes } from '@thirdlight/shared';
import { readVoxelWorldManifest, RegionWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'city-token';
const PROJECT = 'city';
const grid = chunkGrid(32);
const [LOAM, ROAD, PAVING, BRICK, GLASS, FELT, OTHER_GLASS] = [3, 4, 5, 20, 21, 22, 23];

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';
let gameDir = '';

const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>) => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const voxel = (op: string, args: Record<string, unknown>) => post({ op, projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args });
const fault = (r: { json: Record<string, unknown> }) => r.json['error'] as { code: string; message: string; path?: string };
const worldDir = (world: string): string => join(projectDir, 'voxels', world);

/** Pixels a side, and the ground's level (10 m: 20 cells). */
const N = 64;
const G = 20;
/** The maps' corner in cells. */
const O = -32;
interface Maps {
  ground: Uint16Array;
  buildings: Uint16Array;
  roofs: Uint16Array;
  surface: Uint8Array;
}
/** Building 1: closed, 24 cells square, two storeys on the ground floor, a tower of one more on its middle 16. Building 2: open, 20 square, one storey on the ground floor. */
function maps(tower = 1200): Maps {
  const m: Maps = { ground: new Uint16Array(N * N).fill(1000), buildings: new Uint16Array(N * N), roofs: new Uint16Array(N * N), surface: new Uint8Array(N * N).fill(2) };
  const rect = (x0: number, z0: number, w: number, d: number, f: (i: number) => void): void => {
    for (let z = z0; z < z0 + d; z++) for (let x = x0; x < x0 + w; x++) f(z * N + x);
  };
  rect(0, 0, N, 12, (i) => (m.surface[i] = 1));
  rect(4, 16, 24, 24, (i) => ((m.buildings[i] = 1), (m.roofs[i] = 900)));
  rect(8, 20, 16, 16, (i) => (m.roofs[i] = tower));
  rect(32, 16, 20, 20, (i) => ((m.buildings[i] = 2), (m.roofs[i] = 600)));
  return m;
}
const TABLE = {
  format: 1,
  metresPerPixel: 0.5,
  origin: [O / 2, O / 2],
  ground: { metresPerUnit: 0.01, offset: 0 },
  roofs: { metresPerUnit: 0.01 },
  surfaces: { 1: 'road', 2: 'pavement' },
  styles: { brick: { groundFloor: 3, storey: 3, bay: 3, window: { width: 1, height: 1.5, sill: 1 }, wall: 'brick_wall', glass: 'window', roof: 'roof_felt' } },
  buildings: [
    { id: 1, style: 'brick', interior: 'closed' },
    { id: 2, style: 'brick', interior: 'open' },
  ] as Array<Record<string, unknown>>,
};
const png8 = (a: Uint8Array): Uint8Array => {
  const raw = new Uint8Array(N * (N + 1));
  for (let y = 0; y < N; y++) raw.set(a.subarray(y * N, y * N + N), y * (N + 1) + 1);
  return pngBytes({ width: N, height: N, bitDepth: 8, colorType: 0, idat: new Uint8Array(deflateSync(raw)) });
};
function writeMaps(folder: string, m: Maps, table: unknown = TABLE): void {
  const dir = join(gameDir, folder);
  mkdirSync(dir, { recursive: true });
  for (const k of ['ground', 'buildings', 'roofs'] as const) writeFileSync(join(dir, `${k}.png`), png16Units(N, N, m[k]));
  writeFileSync(join(dir, 'surface.png'), png8(m.surface));
  writeFileSync(join(dir, 'city.json'), JSON.stringify(table));
}

type Cell = [material: number, role: number, shape: number];
const AIR: Cell = [0, 0, 0];
/** The compiled cells of a world, by map pixel and world row. */
async function cellsOf(world: string): Promise<(x: number, y: number, z: number) => Cell> {
  await backend._test.voxelWorlds.layers.settled(PROJECT, world);
  const m = readVoxelWorldManifest(worldDir(world));
  const w = (await RegionWorld.open(join(worldDir(world), 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return (x, y, z) => {
    w.store.voxelAt(x + O, y, z + O, rec);
    return [rec.material, rec.role, rec.shape];
  };
}
const full = (material: number, role: number): Cell => [material, role, SHAPE_FULL];
const WALL = full(BRICK, VOXEL_ROLE.wall);
const PANE = full(GLASS, VOXEL_ROLE.wall);

/** A folder's files by path with their bytes. */
function bytesOf(dir: string, rel = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) for (const [k, v] of bytesOf(p, `${rel}${n}/`)) out.set(k, v);
    else out.set(rel + n, readFileSync(p).toString('base64'));
  }
  return out;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-city-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'City').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  gameDir = backend._test.service.gameDir(PROJECT)!;
  const made: Array<[string, string, number, string]> = [
    ['loam', 'Loam', LOAM, 'terrain'],
    ['road', 'Road', ROAD, 'terrain'],
    ['paving-slabs', 'Pavement', PAVING, 'terrain'],
    ['brick-wall', 'Brick', BRICK, 'construction'],
    ['pane', 'Window', GLASS, 'construction'],
    ['felt', 'Roof felt', FELT, 'construction'],
    ['lit', 'Lit glass', OTHER_GLASS, 'construction'],
  ];
  for (const [materialId, name, id, use] of made) {
    const r = await cmd('setMaterial', { material: { materialId, name, shader: 'standard', params: {}, textures: {}, voxel: { id, use } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
}, 60_000);
afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a city imported from its maps', () => {
  it('builds the ground and every building from them, its materials found by name', async () => {
    writeMaps('maps/town', maps());
    // Ground there already, wider than the city and higher: replaced in the city's columns, whole outside them.
    expect((await voxel('createVoxelWorld', { world: 'town', start: { kind: 'flat', height: 15, material: LOAM, min: [-24, -24], max: [24, 24] } })).status).toBe(200);
    const read = await post({ op: 'queryVoxels', projectId: PROJECT, args: { city: { folder: 'maps/town' } } });
    expect(read.json['city']).toMatchObject({ buildings: 2, open: 1, styles: ['brick'] });
    expect(new Map((read.json['city'] as { materials: Array<{ name: string; material: number | null }> }).materials.map((m) => [m.name, m.material]))).toEqual(new Map([['brick_wall', BRICK], ['window', GLASS], ['roof_felt', FELT], ['road', ROAD], ['pavement', PAVING]]));

    const r = await voxel('importCity', { world: 'town', folder: 'maps/town', under: LOAM });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    expect(r.json['city']).toEqual({ width: N, height: N, buildings: 2, open: 1, highest: 12, warnings: [] });
    const stack = readVoxelWorldManifest(worldDir('town')).layers!;
    expect(stack.map((l) => l.kind)).toEqual(['base', 'city', 'sculpt', 'paint', 'props']);
    expect(stack[1]!.settings).toMatchObject({ folder: 'maps/town', origin: [O / 2, O / 2], under: LOAM, materials: { brick_wall: BRICK, pavement: PAVING, road: ROAD, roof_felt: FELT, window: GLASS } });

    const at = await cellsOf('town');
    const T = VOXEL_ROLE.terrain;
    // The ground: its surface a metre deep, loam under it, the old ground over it gone; outside the maps all as it was.
    expect([at(30, G, 5), at(30, G - 1, 5), at(30, G - 2, 5), at(30, G - 3, 5)]).toEqual([AIR, full(ROAD, T), full(ROAD, T), full(LOAM, T)]);
    expect(at(30, G - 1, 50)).toEqual(full(PAVING, T));
    expect([at(-1, 29, 5), at(-1, 30, 5)]).toEqual([full(LOAM, T), AIR]);

    // Building 1: solid, a roof cell on top, the tower's walls over the base's roof, parapets round both.
    const up = (x: number, z: number, from: number, to: number): Cell[] => Array.from({ length: to - from }, (_, k) => at(x, G + from + k, z));
    const FELT_ROOF = full(FELT, VOXEL_ROLE.roof);
    expect(up(15, 27, 0, 26)).toEqual([...Array<Cell>(23).fill(WALL), FELT_ROOF, AIR, AIR]);
    expect(up(6, 26, 16, 21)).toEqual([WALL, FELT_ROOF, AIR, AIR, AIR]);
    expect(up(5, 26, 17, 21)).toEqual([FELT_ROOF, WALL, WALL, AIR]);
    expect(up(8, 26, 22, 27).map((c) => c[0])).toEqual([BRICK, BRICK, BRICK, BRICK, 0]);
    // Its north wall: four bays of 3 m, a 1 m window in the middle of each, 1 m over each floor, 1.5 m high.
    const panes = (v: number): number[] => Array.from({ length: 24 }, (_, k) => 4 + k).filter((x) => at(x, G + v, 16)[0] === GLASS);
    const bays = [6, 7, 12, 13, 18, 19, 24, 25];
    expect([6, 7, 8, 9, 10, 11].map((v) => panes(v).length)).toEqual([0, 0, 8, 8, 8, 0]);
    expect(panes(8)).toEqual(bays);
    expect([0, 1, 3, 4].map((v) => panes(v).length)).toEqual([0, 8, 8, 0]);
    expect(at(6, G + 8, 16)).toEqual(PANE);
    // The tower's wall is its own stretch: 16 cells, two bays, centred.
    expect(Array.from({ length: 16 }, (_, k) => 8 + k).filter((x) => at(x, G + 20, 20)[0] === GLASS)).toEqual([12, 13, 18, 19]);

    // Building 2: floors of brick, air between them, a door 2 m wide on the side of the road.
    const F = full(BRICK, VOXEL_ROLE.floor);
    expect(up(42, 26, -1, 13)).toEqual([F, ...Array<Cell>(6).fill(AIR), F, ...Array<Cell>(4).fill(AIR), FELT_ROOF, AIR]);
    const doorway = (v: number): number[] => Array.from({ length: 20 }, (_, k) => 32 + k).filter((x) => at(x, G + v, 16)[0] === 0);
    expect([0, 4, 5].map(doorway)).toEqual([[40, 41, 42, 43], [40, 41, 42, 43], []]);
    expect(Array.from({ length: 20 }, (_, k) => 32 + k).filter((x) => at(x, G, 35)[0] === 0)).toEqual([]);
    // Its stairs beside the west wall: a step a row up to the floor above, which is open over them.
    const S = full(BRICK, VOXEL_ROLE.stair);
    for (const x of [33, 34]) expect([18, 19, 21, 24, 25].map((z) => up(x, z, 0, 7))).toEqual([[], [0], [2], [5], []].map((step) => Array.from({ length: 7 }, (_, v) => (step.includes(v) ? S : v === 6 && step.length === 0 ? F : AIR))));
  }, 120_000);

  it('imported again from its folder keeps its materials and what was dug by hand; undo and redo give the cells back', async () => {
    const dug = await voxel('editVoxels', { world: 'town', command: { v: 8, grid: 0, kind: 'dig', cells: [15 + O, G + 10, 16 + O] } });
    expect(dug.status, JSON.stringify(dug.json).slice(0, 300)).toBe(200);
    writeMaps('maps/town', maps(1500));
    const again = await voxel('importCity', { world: 'town', folder: 'maps/town', materials: { window: OTHER_GLASS } });
    expect(again.status, JSON.stringify(again.json).slice(0, 400)).toBe(200);
    expect(again.json['city']).toMatchObject({ highest: 15 });
    const stack = readVoxelWorldManifest(worldDir('town')).layers!;
    expect(stack.map((l) => l.kind)).toEqual(['base', 'city', 'sculpt', 'paint', 'props']);
    expect(stack[1]!.settings).toMatchObject({ under: LOAM, materials: { brick_wall: BRICK, window: OTHER_GLASS } });
    /** The tower's old and new roofs, a window, the hole dug by hand. */
    const look = async (): Promise<number[]> => {
      const at = await cellsOf('town');
      return [at(15, G + 23, 27)[0], at(15, G + 29, 27)[0], at(6, G + 8, 16)[0], at(15, G + 10, 16)[0]];
    };
    const taller = [BRICK, FELT, OTHER_GLASS, 0];
    expect(await look()).toEqual(taller);
    expect((await cmd('undo', {})).status).toBe(200);
    expect(await look()).toEqual([FELT, 0, GLASS, 0]);
    expect((await cmd('redo', {})).status).toBe(200);
    expect(await look()).toEqual(taller);

    // Switched off, its columns are the ground that was there.
    const off = await voxel('setVoxelLayer', { world: 'town', layer: stack[1]!.id, on: false });
    expect(off.status, JSON.stringify(off.json).slice(0, 300)).toBe(200);
    const at = await cellsOf('town');
    expect([at(15, G + 9, 27)[0], at(15, G + 10, 27)[0]]).toEqual([LOAM, 0]);
  }, 120_000);

  it('refuses maps it cannot build, the world as it was, and warns of what was likely not meant', async () => {
    expect((await voxel('createVoxelWorld', { world: 'plot' })).status).toBe(200);
    const before = bytesOf(worldDir('plot'));
    const refused = async (folder: string, m: Maps, table: unknown = TABLE, args: Record<string, unknown> = {}): Promise<{ code: string; message: string; path?: string }> => {
      writeMaps(folder, m, table);
      const r = await voxel('importCity', { world: 'plot', folder, ...args });
      expect(r.status).not.toBe(200);
      return fault(r);
    };
    const style = TABLE.styles.brick;
    const unmatched = await refused('maps/a', maps(), { ...TABLE, styles: { brick: { ...style, wall: 'granite', roof: 'slate' } } });
    expect(unmatched).toMatchObject({ code: 'material_not_found', path: '/args/materials' });
    expect(unmatched.message).toMatch(/granite, slate/);
    expect((await refused('maps/a', maps(), TABLE, { materials: { road: BRICK } })).code).toBe('material_not_terrain');
    expect((await refused('maps/a', maps(), TABLE, { materials: { roads: ROAD } })).code).toBe('invalid_request');
    expect((await refused('maps/a', maps(), { ...TABLE, styles: { brick: { ...style, storey: 3.2 } } })).message).toMatch(/styles.brick.storey/);
    expect((await refused('../maps', maps())).code).toBe('invalid_request');
    expect(bytesOf(worldDir('plot'))).toEqual(before);

    // Refused by the maps themselves, once the world is a stack: its files stay as they are then.
    expect((await refused('maps/a', maps(), { ...TABLE, buildings: [TABLE.buildings[0]] })).message).toMatch(/building 2 .*does not list/);
    const stack = bytesOf(join(worldDir('plot'), 'layers'));
    const wrong = maps();
    wrong.surface[N * N - 1] = 9;
    expect((await refused('maps/a', wrong)).message).toMatch(/surface 9/);
    writeMaps('maps/a', maps());
    writeFileSync(join(gameDir, 'maps/a/roofs.png'), png16Units(N, N / 2, new Uint16Array((N * N) / 2)));
    expect(fault(await voxel('importCity', { world: 'plot', folder: 'maps/a' })).code).toBe('city_size');
    expect(readVoxelWorldManifest(worldDir('plot')).layers!.some((l) => l.kind === 'city')).toBe(false);
    expect(bytesOf(join(worldDir('plot'), 'layers'))).toEqual(stack);

    // A roof between two storeys, a slope under a building, a second piece, a stray pixel and one with no roof.
    const odd = maps(1130);
    for (let x = 32; x < 52; x++) odd.ground[16 * N + x] = 950;
    for (const i of [60 * N + 60, 60 * N + 61, 61 * N + 60, 61 * N + 61]) (odd.buildings[i] = 1), (odd.roofs[i] = 300);
    odd.roofs[50 * N + 10] = 300;
    odd.buildings[50 * N + 21] = 2;
    writeMaps('maps/odd', odd, { ...TABLE, buildings: [TABLE.buildings[0], { ...TABLE.buildings[1], door: [38, 16] }, { id: 3, style: 'brick' }] });
    const r = await voxel('importCity', { world: 'plot', folder: 'maps/odd' });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const warnings = (r.json['city'] as { warnings: Array<{ code: string; buildings: number[] }> }).warnings;
    expect(new Map(warnings.map((w) => [w.code, w.buildings]))).toEqual(new Map([['building_listed_absent', [3]], ['building_without_roof', [2]], ['roof_without_building', []], ['building_in_pieces', [1]], ['roof_not_whole_storeys', [1]], ['ground_uneven', [2]], ['footprint_off_metres', [2]]]));
    const at = await cellsOf('plot');
    // The foundation fills down to the lower ground, brick all the way.
    expect(at(33, G - 1, 16)[0]).toBe(BRICK);
    // The door the table names cuts half a window: the other half is wall, the next window stays.
    const front = (v: number): number[] => Array.from({ length: 20 }, (_, k) => at(32 + k, G + v, 16)[0]);
    expect(front(2)).toEqual([...Array<number>(4).fill(BRICK), 0, 0, 0, 0, BRICK, GLASS, GLASS, ...Array<number>(4).fill(BRICK), GLASS, GLASS, ...Array<number>(3).fill(BRICK)]);
    expect(front(8).slice(3, 5)).toEqual([GLASS, GLASS]);
  }, 120_000);
});
