/**
 * `queryVoxels` against a real backend over HTTP, a world made on the
 * command route (`createVoxelWorld`, then strokes that set made cells):
 * the cell at points and the surface under them hold the values the surface
 * fields' own tests hold for the same cells (a fill's height, material,
 * role and wetness; a pond's bed, top and depth; a gas bank's bottom, top
 * and density; the distance to another material and to a wall; a wall's top
 * a surface of its own), a point past the world's listed region files reads
 * air without reading a file, a heights grid reads the top surfaces and one
 * past the points cap is refused, the listing names each world, and a 4 × 4
 * km world read at points 4 km apart loads only the region files those
 * points reach.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { REGION_WORLD_RESIDENT_BYTES } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope, newRequestId } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8551';
const TOKEN = 'query-token';
const PROJECT = 'reads';
const WORLD = 'made';
const WIDE = 'wide';
const M = 0.5;
const R = VOXEL_ROLE;
const GRASS = 3;
const SAND = 4;
const STONE = 5;
const WATER = 20;
const MIST = 40;

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';

const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
/**
 * A read, sent once more when its connection is reset before any answer: a world made by `createVoxelWorld` has its
 * far cache built after it, and a test's backend builds it on the test's own thread (no far worker in tests), so the
 * loop can be held past the server's keep-alive timeout while a read waits on the kept socket, which is then closed.
 * A read changes nothing, so a second send is harmless.
 */
const query = async (args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const body = { op: 'queryVoxels', projectId: PROJECT, args };
  try {
    return await post(body);
  } catch (e) {
    if ((e as { cause?: { code?: string } }).cause?.code !== 'ECONNRESET') throw e;
    return post(body);
  }
};
const voxelOp = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post({ op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'vitest' }, args });
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
  return r.json;
};
type Voxel = { material: number; role: number; wetness?: number; shape?: number };
/** Cells (world cells, both corners inclusive) set to one voxel, as one stroke. */
const box = (min: readonly number[], max: readonly number[], v: Voxel): Promise<Record<string, unknown>> => {
  const cells: number[] = [];
  for (let x = min[0]!; x <= max[0]!; x++) for (let y = min[1]!; y <= max[1]!; y++) for (let z = min[2]!; z <= max[2]!; z++) cells.push(x, y, z);
  return voxelOp('editVoxels', { world: WORLD, command: { v: 3, grid: 0, kind: 'set', cells, voxel: { material: v.material, role: v.role, wetness: v.wetness ?? 0, shape: v.shape ?? SHAPE_FULL } } });
};
const air = (min: readonly number[], max: readonly number[]): Promise<Record<string, unknown>> => {
  const cells: number[] = [];
  for (let x = min[0]!; x <= max[0]!; x++) for (let y = min[1]!; y <= max[1]!; y++) for (let z = min[2]!; z <= max[2]!; z++) cells.push(x, y, z);
  return voxelOp('editVoxels', { world: WORLD, command: { v: 3, grid: 0, kind: 'dig', cells } });
};
const ground = (material: number, shape = SHAPE_FULL, wetness = 0): Voxel => ({ material, role: R.terrain, shape, wetness });
/** A cell's middle in metres. */
const mid = (c: number): number => (c + 0.5) * M;
type Point = { at: number[]; cell: Record<string, unknown> | null; surface: Record<string, unknown> | null; damaged?: boolean };
const points = async (pts: number[][], distances = false, world = WORLD): Promise<Point[]> => {
  const r = await query({ world, points: pts, ...(distances ? { distances } : {}) });
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
  return r.json['points'] as Point[];
};
const residency = async (world: string): Promise<{ residentBytes: number; loaded: number; listed: number; loads: number }> => {
  const r = await query({});
  const w = (r.json['worlds'] as Array<{ world: string; residency: { residentBytes: number; loaded: number; listed: number; loads: number } }>).find((x) => x.world === world)!;
  return w.residency;
};

/** Where each made case stands (world cells): far enough apart that none reads another. */
const FILL = [0, 0];
const POND = [100, 0];
const EDGE = [200, 0];
const WALL = [300, 0];
const GAS = [400, 0];

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-query-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8552', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Reads').ok).toBe(true);
  const revision = (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  const mat = await post(commandEnvelope('setMaterial', PROJECT, revision, { material: { materialId: 'turf', name: 'turf', shader: 'standard', params: {}, textures: {}, voxel: { id: GRASS, use: 'terrain' } } }, null));
  expect(mat.status, JSON.stringify(mat.json)).toBe(200);
  await voxelOp('createVoxelWorld', { world: WORLD });
  // A fill: ground four cells high over 9 × 9 columns, one cell of sand part filled and wet on it.
  await box([FILL[0]!, 0, FILL[1]!], [FILL[0]! + 8, 3, FILL[1]! + 8], ground(GRASS));
  await box([FILL[0]! + 4, 4, FILL[1]! + 4], [FILL[0]! + 4, 4, FILL[1]! + 4], ground(SAND, 6, 5));
  // A pond: ground ten cells high, a 4 × 4 hollow down to a sand bed at row 5 filled 9/15, water three rows and a row at 8/15.
  await box([POND[0]!, 0, POND[1]!], [POND[0]! + 11, 9, POND[1]! + 11], ground(GRASS));
  await air([POND[0]! + 4, 6, POND[1]! + 4], [POND[0]! + 7, 9, POND[1]! + 7]);
  await box([POND[0]! + 4, 5, POND[1]! + 4], [POND[0]! + 7, 5, POND[1]! + 7], ground(SAND, 9));
  await box([POND[0]! + 4, 6, POND[1]! + 4], [POND[0]! + 7, 8, POND[1]! + 7], { material: WATER, role: R.liquid });
  await box([POND[0]! + 4, 9, POND[1]! + 4], [POND[0]! + 7, 9, POND[1]! + 7], { material: WATER, role: R.liquid, shape: 8 });
  // Another material from column 30 on, over ground three cells high 48 × 40.
  await box([EDGE[0]!, 0, EDGE[1]!], [EDGE[0]! + 29, 2, EDGE[1]! + 39], ground(GRASS));
  await box([EDGE[0]! + 30, 0, EDGE[1]!], [EDGE[0]! + 47, 2, EDGE[1]! + 39], ground(SAND));
  // A wall at column 30 (rows 3 … 8, z 10 … 29) on ground three cells high 48 × 40.
  await box([WALL[0]!, 0, WALL[1]!], [WALL[0]! + 47, 2, WALL[1]! + 39], ground(GRASS));
  await box([WALL[0]! + 30, 3, WALL[1]! + 10], [WALL[0]! + 30, 8, WALL[1]! + 29], { material: STONE, role: R.wall });
  // Ground ten cells high, two rows of air over column (3, 3), then a bank of four cells of mist (densities 15, 10, 5, 2).
  await box([GAS[0]!, 0, GAS[1]!], [GAS[0]! + 11, 9, GAS[1]! + 11], ground(GRASS));
  for (const [i, d] of [15, 10, 5, 2].entries()) await box([GAS[0]! + 3, 12 + i, GAS[1]! + 3], [GAS[0]! + 3, 12 + i, GAS[1]! + 3], { material: MIST, role: R.gas, shape: d });
  // A second world, empty.
  await voxelOp('createVoxelWorld', { world: WIDE });
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('queryVoxels: cells and surfaces at points', () => {
  it('a fill: the cell and the surface hold its height from the fill, its material, role and wetness', async () => {
    const [x, z] = [mid(FILL[0]! + 4), mid(FILL[1]! + 4)];
    const [inside, top, flat] = await points([[x, 4 * M + 0.1, z], [x, z], [mid(FILL[0]!), mid(FILL[1]!)]]);
    expect(inside!.cell).toEqual({ grid: 0, cell: [FILL[0]! + 4, 4, FILL[1]! + 4], material: SAND, role: R.terrain, roleName: 'terrain', shape: 6, wetness: 5 });
    expect(inside!.surface).toMatchObject({ grid: 0, material: SAND, role: R.terrain, roleName: 'terrain', wetness: 5, sky: true, water: null, gas: null });
    expect(inside!.surface!['height'] as number).toBeCloseTo((4 + 6 / 15) * M, 12);
    // The top of the column is the same surface; its cell the sand.
    expect(top!.surface).toEqual(inside!.surface);
    expect(top!.cell).toEqual(inside!.cell);
    // A corner column: the plain ground's top, four cells up, flat on its two sides inside.
    expect(flat!.surface!['height'] as number).toBeCloseTo(4 * M, 12);
    expect(flat!.surface!['material']).toBe(GRASS);
    // No distances unless asked.
    expect(inside!.surface!['materialEdge']).toBeUndefined();
  });

  it('a pond: the bed, the water standing on it and its depth; a point in the water reads the bed', async () => {
    const [x, z] = [mid(POND[0]! + 5), mid(POND[1]! + 5)];
    const [inWater, top] = await points([[x, mid(7), z], [x, z]]);
    expect(inWater!.cell).toMatchObject({ material: WATER, role: R.liquid, roleName: 'liquid', shape: SHAPE_FULL });
    const s = inWater!.surface!;
    expect(s['material']).toBe(SAND);
    expect(s['height'] as number).toBeCloseTo((5 + 9 / 15) * M, 12);
    const water = s['water'] as { top: number; depth: number; material: number };
    expect(water.top).toBeCloseTo((9 + 8 / 15) * M, 12);
    expect(water.depth).toBeCloseTo((3 + 8 / 15 + 6 / 15) * M, 12);
    expect(water.material).toBe(WATER);
    expect(s['sky']).toBe(true);
    // The top of a pond column is its bed (water is no body).
    expect(top!.surface).toEqual(s);
  });

  it('a gas bank: its bottom, top and mean density, under open sky', async () => {
    const [p] = await points([[mid(GAS[0]! + 3), mid(GAS[1]! + 3)]]);
    const gas = p!.surface!['gas'] as { bottom: number; top: number; density: number; material: number };
    expect(gas.bottom).toBeCloseTo(12 * M, 12);
    expect(gas.top).toBeCloseTo(16 * M, 12);
    expect(gas.density).toBeCloseTo(32 / 60, 12);
    expect(gas.material).toBe(MIST);
    expect(p!.surface!['sky']).toBe(true);
    expect(p!.surface!['height'] as number).toBeCloseTo(10 * M, 12);
  });

  it('the distances when asked: to another material and to a wall a known way off; a wall\'s top a surface of its own', async () => {
    const at = (base: number[], x: number, z: number): number[] => [mid(base[0]! + x), mid(base[1]! + z)];
    const [e25, e29, e30, e13] = await points([at(EDGE, 25, 20), at(EDGE, 29, 20), at(EDGE, 30, 20), at(EDGE, 13, 20)], true);
    expect(e25!.surface!['materialEdge'] as number).toBeCloseTo(5 * M, 12);
    expect(e29!.surface!['materialEdge'] as number).toBeCloseTo(M, 12);
    expect(e30!.surface!['materialEdge'] as number).toBeCloseTo(M, 12);
    expect(e13!.surface!['materialEdge']).toBe(8);
    const [w24, w29, top, past] = await points([at(WALL, 24, 20), at(WALL, 29, 20), at(WALL, 30, 20), at(WALL, 27, 33)], true);
    expect(w24!.surface!['construction'] as number).toBeCloseTo(6 * M, 12);
    expect(w29!.surface!['construction'] as number).toBeCloseTo(M, 12);
    expect(past!.surface!['construction'] as number).toBeCloseTo(Math.hypot(3, 4) * M, 12);
    expect(top!.surface).toMatchObject({ role: R.wall, roleName: 'wall', material: STONE, construction: 0 });
    expect(top!.surface!['height'] as number).toBeCloseTo(9 * M, 12);
    expect(top!.cell).toMatchObject({ cell: [WALL[0]! + 30, 8, WALL[1]! + 20], roleName: 'wall' });
  });

  it('a point past the world\'s listed region files is air, read without loading a file; a world not there is refused', async () => {
    const before = await residency(WORLD);
    const [far, under] = await points([[3000, 2, -3000], [3000, -3000]]);
    expect(far!.cell).toEqual({ grid: 0, cell: [6000, 4, -6000], material: 0, role: 0, roleName: 'air', shape: 0, wetness: 0 });
    expect(far!.surface).toBeNull();
    // The top form finds no surface and no cell.
    expect(under).toEqual({ at: [3000, -3000], cell: null, surface: null });
    const after = await residency(WORLD);
    expect(after.loads).toBe(before.loads);
    const gone = await query({ world: 'nowhere', points: [[0, 0]] });
    expect(gone.status).toBe(404);
    expect((gone.json['error'] as { code: string }).code).toBe('world_not_found');
  });
});

describe('queryVoxels: heights, the listing and its bounds', () => {
  it('a heights grid reads each column\'s top surface; past the cap it is refused', async () => {
    const r = await query({ world: WORLD, heights: { min: [mid(FILL[0]! + 3), mid(FILL[1]! + 4)], max: [mid(FILL[0]! + 5), mid(FILL[1]! + 4)], step: M } });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    const h = r.json['heights'] as { nx: number; nz: number; heights: Array<number | null> };
    expect([h.nx, h.nz]).toEqual([3, 1]);
    expect(h.heights[0]).toBeCloseTo(4 * M, 12);
    expect(h.heights[1]).toBeCloseTo((4 + 6 / 15) * M, 12);
    expect(h.heights[2]).toBeCloseTo(4 * M, 12);
    // 1,025 columns: one more than the terrain read takes.
    const over = await query({ world: WORLD, heights: { min: [0, 0], max: [1024 * M, 0], step: M } });
    expect(over.status).toBe(400);
    expect((over.json['error'] as { code: string; message: string }).message).toContain('1025');
    const fits = await query({ world: WORLD, heights: { min: [0, 0], max: [1023 * M, 0], step: M } });
    expect(fits.status).toBe(200);
    const pts = await query({ world: WORLD, points: Array.from({ length: 1025 }, (_, i) => [i, 0]) });
    expect(pts.status).toBe(400);
  });

  it('lists the project\'s worlds: revision, extent of the listed regions, grids, overlay, bake level, far cache, residency', async () => {
    const r = await query({});
    expect(r.status).toBe(200);
    const worlds = r.json['worlds'] as Array<Record<string, unknown>>;
    expect(worlds.map((w) => w['world'])).toEqual([WORLD, WIDE]);
    const made = worlds[0]!;
    // Every case lies in the region tile (0, 0, 0): a cube 256 m on a side.
    expect(made).toMatchObject({ grids: [], overlay: 0, bakeLevel: 2, extent: { min: [0, 0, 0], max: [256, 256, 256] } });
    expect(made['revision']).toBeGreaterThan(0);
    expect(made['regions']).toBe(1);
    expect(made['far']).toHaveProperty('current');
    expect((made['residency'] as { listed: number }).listed).toBe(1);
    expect(worlds[1]).toMatchObject({ world: WIDE, regions: 0, extent: null });
    // Unknown fields are refused.
    expect((await query({ points: [[0, 0]] })).status).toBe(400);
    expect((await query({ world: WORLD, rooms: true })).status).toBe(400);
  });

  it('residency stays bounded on a 4 × 4 km world read at points 4 km apart: only the tiles those points reach load', async () => {
    const big = 'flat4k';
    const t0 = performance.now();
    await voxelOp('createVoxelWorld', { world: big, start: { kind: 'flat', height: 0, material: GRASS, min: [-2000, -2000], max: [2000, 2000] } });
    console.info(`[query] 4 × 4 km flat world made in ${(performance.now() - t0).toFixed(0)} ms`);
    const read = async (x: number, z: number): Promise<Point> => (await points([[x, z]], true, big))[0]!;
    const west = await read(-1995, 5);
    expect(west.surface!['height'] as number).toBeCloseTo(0, 12);
    const one = await residency(big);
    const east = await read(1995, 5);
    expect(east.surface!['height'] as number).toBeCloseTo(0, 12);
    const two = await residency(big);
    console.info(`[query] residency after the west read ${JSON.stringify(one)}, after the east read 4 km away ${JSON.stringify(two)}`);
    expect(two.listed).toBeGreaterThan(200);
    // A read reaches the tiles of its own column and the reach of its distances: a handful, never the world.
    expect(one.loaded).toBeLessThanOrEqual(4);
    expect(two.loaded - one.loaded).toBeLessThanOrEqual(4);
    expect(two.residentBytes).toBeLessThanOrEqual(REGION_WORLD_RESIDENT_BYTES);
    const h = await query({ world: big, heights: { min: [-1990, -1990], max: [1990, 1990], step: 3980 / 31 } });
    expect(h.status).toBe(200);
    expect((h.json['heights'] as { heights: number[] }).heights.every((v) => Math.abs(v) < 1e-9)).toBe(true);
    const three = await residency(big);
    console.info(`[query] residency after a 32 × 32 heights grid over the whole world ${JSON.stringify(three)}`);
    expect(three.residentBytes).toBeLessThanOrEqual(REGION_WORLD_RESIDENT_BYTES);
  }, 120_000);
});
