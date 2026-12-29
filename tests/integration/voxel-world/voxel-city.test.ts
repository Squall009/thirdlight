/**
 * A city's maps made into a world's city layer (`importCity`), against a real backend over HTTP with its worlds on
 * disk: a street falling away to the south, a closed tower on a wide base and an open house stand in the compiled world
 * where the maps say (ground, foundation, walls, windows, roofs and door counted cell by cell); the maps changed and
 * imported again change the same layer; each import is one undo step, which gives every compiled cell back. Maps that do
 * not agree with their table are refused naming what is wrong and where, and leave the world as it was.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { hexToBytes } from '@thirdlight/shared';
import { chunkGrid, valueMaterial, valueOf, valueRole, valueShape, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { readVoxelWorldManifest, RegionWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../support/commands';
import { makeGreyPng } from '../../support/png-make';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'city-token';
const PROJECT = 'city';
const R = VOXEL_ROLE;
const grid = chunkGrid(32);
/** The voxel materials, by the name the table gives them. */
const ID = { road: 6, pavement: 7, brick: 10, glass: 11, felt: 12, loam: 13 };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';

const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const voxel = (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op, projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args });
const worldDir = (world: string): string => join(projectDir, 'voxels', world);

/** 48 × 40 m, crossing a chunk's and a region's edge: its first pixel lies 10 m west and north of the world's origin. */
const W = 96;
const H = 80;
const X0 = -20;
const Z0 = -20;
/** Centimetres over sea level: a level block at 10.3 m, then a street falling 8 cm a metre from row 60 on. */
const groundCm = (z: number): number => 1030 - Math.max(0, z - 59) * 4;
const inBox = (x: number, z: number, x0: number, z0: number, x1: number, z1: number): boolean => x >= x0 && x <= x1 && z >= z0 && z <= z1;
interface Maps {
  ground: number[];
  buildings: number[];
  roofs: number[];
  surface: number[];
  table: Record<string, unknown>;
}

/** The maps: building 1 closed, a tower over a wide base; building 2 open, up to the street. */
function cityMaps(houseCm = 900): Maps {
  const cells = [...Array(W * H).keys()].map((k) => [k % W, Math.floor(k / W)] as const);
  const base = (x: number, z: number): boolean => inBox(x, z, 8, 8, 39, 39);
  const tower = (x: number, z: number): boolean => inBox(x, z, 16, 16, 27, 27);
  const house = (x: number, z: number): boolean => inBox(x, z, 48, 28, 75, 59);
  return {
    ground: cells.map(([, z]) => groundCm(z)),
    buildings: cells.map(([x, z]) => (base(x, z) ? 1 : house(x, z) ? 2 : 0)),
    roofs: cells.map(([x, z]) => (tower(x, z) ? 1800 : base(x, z) ? 600 : house(x, z) ? houseCm : 0)),
    surface: cells.map(([, z]) => (z >= 60 ? 1 : 2)),
    table: {
      format: 1,
      metresPerPixel: 0.5,
      origin: [X0 / 2, Z0 / 2],
      ground: { metresPerUnit: 0.01, offset: 0 },
      roofs: { metresPerUnit: 0.01 },
      surfaces: { 1: 'road', 2: 'pavement' },
      styles: { house: { groundFloor: 3, storey: 3, bay: 2, window: { width: 1, height: 1.5, sill: 1 }, wall: 'brick', glass: 'glass', roof: 'Roofing felt' } },
      buildings: [
        { id: 1, style: 'house', interior: 'closed' },
        { id: 2, style: 'house', interior: 'open' },
      ],
    },
  };
}

/** Writes a city's folder (the game folder of a project of the data root is its own folder). */
function writeMaps(folder: string, m: Maps): string {
  const dir = join(projectDir, folder);
  mkdirSync(dir, { recursive: true });
  for (const k of ['ground', 'buildings', 'roofs'] as const) writeFileSync(join(dir, `${k}.png`), makeGreyPng(W, H, 16, m[k]));
  writeFileSync(join(dir, 'surface.png'), makeGreyPng(W, H, 8, m.surface));
  writeFileSync(join(dir, 'city.json'), JSON.stringify(m.table));
  return folder;
}

type Cell = { material: number; role: number; shape: number };
/** The compiled world, read from its files: the cell at a pixel of the maps and a world row. */
async function compiled(world: string): Promise<(x: number, y: number, z: number) => Cell> {
  await backend._test.voxelWorlds.layers.settled(PROJECT, world);
  const m = readVoxelWorldManifest(worldDir(world));
  const w = (await RegionWorld.open(join(worldDir(world), 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return (x, y, z) => {
    const v = valueOf(w.store.voxelAt(x + X0, y, z + Z0, rec));
    return { material: valueMaterial(v), role: valueRole(v), shape: valueShape(v) };
  };
}
/** Every compiled cell over the maps and round them, as text. */
async function everyCell(world: string): Promise<string> {
  const at = await compiled(world);
  const out: number[] = [];
  for (let x = -4; x < W + 4; x++) for (let z = -4; z < H + 4; z++) for (let y = -10; y < 70; y++) out.push(...Object.values(at(x, y, z)));
  return out.join();
}
const errorOf = (r: { json: Record<string, unknown> }): { code: string; message: string } => r.json['error'] as { code: string; message: string };

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-city-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'City').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  for (const [materialId, id] of Object.entries(ID)) {
    // One is named in the table by its name, not its id.
    const r = await cmd('setMaterial', { material: { materialId, name: materialId === 'felt' ? 'Roofing felt' : materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use: id < 10 || materialId === 'loam' ? 'terrain' : 'construction' } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

/** The first row over the level block: 10.3 m is 20.6 cells, so a floor at row 21. */
const FLOOR = 21;

describe('importCity', () => {
  it("makes the maps' ground and buildings over a world's own ground; the maps changed change the same layer; undo gives each back", async () => {
    expect((await voxel('createVoxelWorld', { world: 'town', start: { kind: 'flat', height: 16, material: ID.loam, min: [-32, -32], max: [64, 64] } })).status).toBe(200);
    const flat = await everyCell('town');
    writeMaps('maps/town', cityMaps());
    const made = await voxel('importCity', { world: 'town', folder: 'maps/town' });
    expect(made.status, JSON.stringify(made.json).slice(0, 500)).toBe(200);
    expect(made.json['city']).toMatchObject({ width: W, height: H, buildings: 2, open: 1, doors: 1, stairs: 1, withoutDoor: [], withoutStairs: [] });
    const m = readVoxelWorldManifest(worldDir('town'));
    expect(m.layers!.map((l) => l.kind)).toEqual(['base', 'city', 'sculpt', 'paint', 'props']);
    const layer = m.layers![1]!;
    expect(layer.settings).toMatchObject({ folder: 'maps/town', origin: [X0 / 2, Z0 / 2], size: [W, H] });

    const at = await compiled('town');
    // The ground replaces the higher ground that was there: pavement, its surface cell filled to its share; the street's own height and material.
    expect(at(4, 20, 4)).toEqual({ material: ID.pavement, role: R.terrain, shape: Math.round(0.6 * 15) });
    expect(at(4, 21, 4).material).toBe(0);
    expect(at(4, 21, 70).material).toBe(0);
    const street = groundCm(70) / 50;
    expect([at(4, Math.floor(street) - 1, 70).material, at(4, Math.floor(street), 70).shape]).toEqual([ID.road, Math.round((street % 1) * 15)]);
    // Outside the maps the world's own ground stays.
    expect(at(-2, 31, 4)).toEqual({ material: ID.loam, role: R.terrain, shape: 15 });

    // The tower: solid, on a foundation under the lowest ground beside it, its roof 36 rows over the floor.
    expect([at(20, FLOOR - 1, 20).role, at(20, FLOOR, 20).role, at(20, FLOOR + 34, 20).role, at(20, FLOOR + 35, 20)]).toEqual([R.foundation, R.wall, R.wall, { material: ID.felt, role: R.roof, shape: 15 }]);
    expect(at(20, FLOOR + 36, 20).material).toBe(0);
    expect([at(10, FLOOR + 11, 10).material, at(10, FLOOR + 12, 10).material]).toEqual([ID.felt, 0]);
    // Its windows start over the base's roof: a 12-column side is three bays, two columns of glass each.
    const glass = (z: number, up: number, x0: number, x1: number): number => [...Array(x1 - x0 + 1).keys()].filter((i) => at(x0 + i, FLOOR + up, z).material === ID.glass).length;
    expect([glass(16, 3, 16, 27), glass(16, 14, 16, 27), glass(8, 3, 8, 39)]).toEqual([0, 6, 16]);

    // The house: its side to the street stands on a foundation reaching under the street; its door looks onto it.
    expect(at(48, Math.floor(groundCm(60) / 50) - 1, 59)).toEqual({ material: ID.brick, role: R.foundation, shape: 15 });
    const doors = [...Array(W * H).keys()].filter((k) => at(k % W, FLOOR, Math.floor(k / W)).role === R.opening).map((k) => [k % W, Math.floor(k / W)]);
    expect(doors).toEqual([[61, 59], [62, 59]]);
    expect([at(60, FLOOR, 50).material, at(60, FLOOR + 6, 50).role, at(60, FLOOR + 12, 50).role, at(60, FLOOR + 17, 50).role]).toEqual([0, R.floor, R.floor, R.roof]);
    const first = await everyCell('town');

    // The house one storey higher: the same layer, compiled again.
    writeMaps('maps/town', cityMaps(1200));
    const again = await voxel('importCity', { world: 'town', folder: 'maps/town' });
    expect(again.status, JSON.stringify(again.json).slice(0, 500)).toBe(200);
    const after = readVoxelWorldManifest(worldDir('town')).layers!;
    expect(after.map((l) => l.id)).toEqual(m.layers!.map((l) => l.id));
    const higher = await compiled('town');
    expect([higher(60, FLOOR + 17, 50).material, higher(60, FLOOR + 18, 50).role, higher(60, FLOOR + 23, 50).role]).toEqual([0, R.floor, R.roof]);

    // One step each.
    expect((await cmd('undo', {})).status).toBe(200);
    expect(await everyCell('town') === first).toBe(true);
    expect((await cmd('undo', {})).status).toBe(200);
    expect(readVoxelWorldManifest(worldDir('town')).layers!.some((l) => l.kind === 'city')).toBe(false);
    expect(await everyCell('town') === flat).toBe(true);
    expect((await cmd('redo', {})).status).toBe(200);
    expect(await everyCell('town') === first).toBe(true);
  }, 120_000);

  it('refuses maps that do not agree with their table, saying what and where, and leaves the world alone', async () => {
    expect((await voxel('createVoxelWorld', { world: 'field' })).status).toBe(200);
    const refused = async (change: (m: Maps) => void): Promise<string> => {
      const maps = cityMaps();
      change(maps);
      const r = await voxel('importCity', { world: 'field', folder: writeMaps('maps/wrong', maps) });
      expect(errorOf(r).code, JSON.stringify(r.json).slice(0, 300)).toBe('city_invalid');
      return errorOf(r).message;
    };
    const table = (m: Maps): { styles: { house: Record<string, unknown> }; buildings: Array<Record<string, unknown>>; surfaces: Record<string, string> } => m.table as never;
    const pixel = (x: number, z: number): number => z * W + x;
    expect(await refused((m) => (m.buildings[pixel(50, 40)] = 9))).toMatch(/buildings the table lacks: 9 at pixel \[50, 40\]/);
    expect(await refused((m) => table(m).buildings.push({ id: 7, style: 'house', interior: 'closed' }))).toMatch(/lacks: 7/);
    expect(await refused((m) => (m.roofs[pixel(2, 3)] = 600))).toMatch(/where no building stands: pixel \[2, 3\]/);
    expect(await refused((m) => (m.roofs[pixel(10, 10)] = 700))).toMatch(/not at a whole storey: building 1 \(house\) at pixel \[10, 10\], 7\.00 m/);
    expect(await refused((m) => (m.ground[pixel(60, 40)] = 1100))).toMatch(/not level: building 2 at pixel \[60, 40\]/);
    expect(await refused((m) => (m.surface[0] = 5))).toMatch(/surfaces lack: 5 at pixel \[0, 0\]/);
    expect(await refused((m) => (table(m).styles.house.wall = 'marble'))).toMatch(/styles\.house\.wall: the project has no material marble/);
    expect(await refused((m) => (table(m).surfaces['1'] = 'brick'))).toMatch(/surfaces\.1: material brick is for construction, not terrain/);
    expect(await refused((m) => (table(m).styles.house.storey = 3.2))).toMatch(/styles\.house\.storey is metres, a multiple of 0\.5/);
    expect(await refused((m) => (m.table.metresPerPixel = 1))).toMatch(/metresPerPixel is 0\.5/);

    writeMaps('maps/wrong', cityMaps());
    writeFileSync(join(projectDir, 'maps', 'wrong', 'roofs.png'), makeGreyPng(W, H, 8, cityMaps().surface));
    expect(errorOf(await voxel('importCity', { world: 'field', folder: 'maps/wrong' })).message).toMatch(/roofs\.png is a grey PNG of 16 bits/);
    expect(errorOf(await voxel('importCity', { world: 'field', folder: 'maps/none' })).code).toBe('city_unreadable');
    expect(errorOf(await voxel('importCity', { world: 'field', folder: '../maps' })).code).toBe('invalid_request');
    expect(errorOf(await voxel('importCity', { world: 'nowhere', folder: 'maps/town' })).code).toBe('world_not_found');
    const m = readVoxelWorldManifest(worldDir('field'));
    expect([m.regions, m.layers?.some((l) => l.kind === 'city') ?? false]).toEqual([[], false]);
    // A layer of another kind is no place for it.
    expect(errorOf(await voxel('importCity', { world: 'field', folder: 'maps/town', layer: 0 })).code).toBe('layer_wrong_kind');
  }, 120_000);
});
