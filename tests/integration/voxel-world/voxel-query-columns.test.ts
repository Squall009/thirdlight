/**
 * `queryVoxels {columns}`, the bulk read of a box of columns, against a real
 * backend over HTTP, the world's files on disk: a world of ground across a
 * region tile border with a structure, water standing on the ground, a
 * stamped rock (the prop overlay) and columns with no ground.
 *
 * - Every column's packed fields equal the `[x, z]` point read of the same
 *   column field by field (the top cell's row, material, role and shape, the
 *   surface's height, the water's top), and the heights read on a small box:
 *   columns read from a chunk column's box (a partial top cell, water and a
 *   rock in one, a top on a chunk's last row, columns either side of a chunk
 *   border) beside the house's columns (the point read), and a step of 16 m.
 * - `over` equals the point read of the cell over the top cell.
 * - A flat 512² tile with no structure: no column takes the point read, at
 *   most 96 cells a column and 3 stored chunks a chunk column are read, the
 *   tile's region file is loaded once and no other file.
 * - The cap: one column past it is refused `too_many_columns` naming its
 *   size; the cap itself is read (counts only). Over MCP a read past 16,384
 *   columns is refused, pointing to the HTTP route.
 * - A region file that cannot be read: its columns hold none values and are
 *   counted in `damaged` (a column beside it answers its own values).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, isCoverRole, parseRegionFileName, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { COLUMN_NO_CELL, QUERY_COLUMNS_MAX, readVoxelWorldManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BackendClient } from '../../../packages/mcp-adapter/src/backend-client';
import { createMcpServer } from '../../../packages/mcp-adapter/src/server';
import { MCP_QUERY_COLUMNS_MAX } from '../../../packages/mcp-adapter/src/tools';
import { rockGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope, newRequestId } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8571';
const TOKEN = 'query-columns-token';
const PROJECT = 'columns';
const WORLD = 'land';
const BROKEN = 'broken';
const FLAT = 'flat';
const grid = chunkGrid(32);
const M = 0.5;
const WATER = 20;
const MAT = { wall: 10, floor: 14, roof: 13, foundation: 6, stair: 14 };
type Pt = [number, number];
const rect = (id: string, x0: number, z0: number, x1: number, z1: number): { id: string; points: Pt[] } => ({ id, points: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] });
const SMALL = { world: WORLD, footprint: [rect('main', 0, 0, 16, 12)], storeys: 2, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: MAT, openings: [], stairs: [] };

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';

const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const query = (args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op: 'queryVoxels', projectId: PROJECT, args });
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post(commandEnvelope(op, PROJECT, await revision(), args, null));
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
  return r.json;
};
const voxelOp = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await post({ op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'vitest' }, args });
  expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
  return r.json;
};

/** A bulk answer's arrays decoded (little-endian, as the answer says). */
interface Columns {
  nx: number;
  nz: number;
  damaged: number;
  height: Float32Array;
  cell: Int16Array;
  material: Uint16Array;
  role: Uint8Array;
  shape: Uint8Array;
  over: Uint8Array;
  water: Float32Array;
}
function decode(c: Record<string, unknown>): Columns {
  const bytes = (k: string): DataView => {
    const b = Buffer.from(c[k] as string, 'base64');
    return new DataView(b.buffer, b.byteOffset, b.byteLength);
  };
  const n = (c['nx'] as number) * (c['nz'] as number);
  const f32 = (k: string): Float32Array => {
    const v = bytes(k);
    return Float32Array.from({ length: n }, (_, i) => v.getFloat32(i * 4, true));
  };
  const u8 = (k: string): Uint8Array => {
    const v = bytes(k);
    return Uint8Array.from({ length: n }, (_, i) => v.getUint8(i));
  };
  const cells = bytes('cell');
  const materials = bytes('material');
  return {
    nx: c['nx'] as number,
    nz: c['nz'] as number,
    damaged: c['damaged'] as number,
    height: f32('height'),
    cell: Int16Array.from({ length: n }, (_, i) => cells.getInt16(i * 2, true)),
    material: Uint16Array.from({ length: n }, (_, i) => materials.getUint16(i * 2, true)),
    role: u8('role'),
    shape: u8('shape'),
    over: u8('over'),
    water: f32('water'),
  };
}

type Point = { cell: { grid: number; cell: number[]; material: number; role: number; shape: number } | null; surface: { height: number; water: { top: number } | null } | null; damaged?: boolean };
async function pointsOf(world: string, pts: Array<number[]>): Promise<Point[]> {
  const out: Point[] = [];
  for (let s = 0; s < pts.length; s += 1024) {
    const r = await query({ world, points: pts.slice(s, s + 1024) });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    out.push(...(r.json['points'] as Point[]));
  }
  return out;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-query-columns-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8572', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Columns').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  // Ground six cells deep from x 240 m to 280 m (across the region tile border at 256 m), z −4 … 20 m.
  const s = createWorldStore(grid);
  flatGround(s, 480, 560, -8, 40, 6, 0);
  writeVoxelWorld(join(projectDir, 'voxels', WORLD), { worldId: '0f1e2d3c4b5a69788796a5b4c3d2e1f0', edge: 32, layout: 'stacked', footprint: 512 }, s);
  // A world of ground over two region tiles, one of whose files is broken below.
  const b = createWorldStore(grid);
  flatGround(b, 500, 524, 0, 8, 4, 0);
  writeVoxelWorld(join(projectDir, 'voxels', BROKEN), { worldId: '1f1e2d3c4b5a69788796a5b4c3d2e1f0', edge: 32, layout: 'stacked', footprint: 512 }, b);
  // A flat tile of ground (x, z 0 … 256 m) and a strip of the next tile east, with no structure.
  const f = createWorldStore(grid);
  flatGround(f, 0, 540, 0, 512, 6, 0);
  writeVoxelWorld(join(projectDir, 'voxels', FLAT), { worldId: '2f1e2d3c4b5a69788796a5b4c3d2e1f0', edge: 32, layout: 'stacked', footprint: 512 }, f);
  await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Land', components: { voxelWorld: { world: WORLD } } });
  // A house on the ground at x 250 m.
  await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'House', transform: { position: [250, 0, 2], rotation: [0, 0, 0, 1] }, components: { voxelStructure: SMALL } });
  // Water two cells deep standing on the ground over x 270 … 272 m, z 15 … 17 m.
  const cells: number[] = [];
  for (let x = 540; x <= 543; x++) for (let y = 0; y <= 1; y++) for (let z = 30; z <= 33; z++) cells.push(x, y, z);
  // And over x 274 … 276 m, z 10 … 12 m, past the house's chunk columns.
  for (let x = 548; x <= 551; x++) for (let y = 0; y <= 1; y++) for (let z = 20; z <= 23; z++) cells.push(x, y, z);
  await voxelOp('editVoxels', { world: WORLD, command: { v: 3, grid: 0, kind: 'set', cells, voxel: { material: WATER, role: VOXEL_ROLE.liquid, wetness: 0, shape: SHAPE_FULL } } });
  // A partial ground cell (half full) on the ground over x 278 … 279 m, z 14 … 15 m.
  const half: number[] = [];
  for (let x = 556; x <= 558; x++) for (let z = 28; z <= 30; z++) half.push(x, 0, z);
  await voxelOp('editVoxels', { world: WORLD, command: { v: 3, grid: 0, kind: 'set', cells: half, voxel: { material: 50, role: VOXEL_ROLE.terrain, wetness: 0, shape: SHAPE_FULL >> 1 } } });
  // A stamped rock 4 × 3 × 4 m at x 265 m, z 8 m: the prop overlay.
  mkdirSync(join(projectDir, 'assets', 'props'), { recursive: true });
  writeFileSync(join(projectDir, 'assets', 'props', 'rock.glb'), rockGlb([-2, 0, -2], [2, 3, 2], false, { min: [-2, 0, -2], max: [2, 3, 2] }));
  await cmd('importAssets', { folder: 'assets/props' });
  await (backend._test as unknown as { modelBricks: { idle(): Promise<void> } }).modelBricks.idle();
  const assets = (await post({ op: 'queryAssets', projectId: PROJECT, args: { limit: 50, offset: 0 } })).json['assets'] as Array<{ assetId: string; kind: string }>;
  const rock = assets.find((a) => a.kind === 'model')!.assetId;
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Rock', static: true, transform: { position: [265, 0, 8] }, model: { asset: { assetId: rock } } });
  expect(made['props'], 'the rock is stamped').toBeDefined();
  // A second rock at x 277 m, z 4 m: in a chunk column no structure stands over.
  expect((await cmd('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Rock 2', static: true, transform: { position: [277, 0, 4] }, model: { asset: { assetId: rock } } }))['props']).toBeDefined();
  expect(readVoxelWorldManifest(join(projectDir, 'voxels', WORLD)).props?.regions.length ?? 0).toBeGreaterThan(0);
}, 120_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('queryVoxels {columns}', () => {
  /** A box's columns against the point reads of the same columns, field by field (and `over` against the cell over the top); what each column was. */
  async function equalsPoints(box: { min: number[]; max: number[]; step: number }): Promise<{ none: number; house: number; water: number; rock: number; east: number; west: number; partial: number }> {
    const r = await query({ world: WORLD, columns: box });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    const raw = r.json['columns'] as Record<string, unknown>;
    expect(raw).toMatchObject({ min: box.min, step: box.step, order: 'z-then-x', damaged: 0 });
    const c = decode(raw);
    const pts: number[][] = [];
    for (let iz = 0; iz < c.nz; iz++) for (let ix = 0; ix < c.nx; ix++) pts.push([box.min[0]! + ix * box.step, box.min[1]! + iz * box.step]);
    const read = await pointsOf(WORLD, pts);
    const seen = { none: 0, house: 0, water: 0, rock: 0, east: 0, west: 0, partial: 0 };
    read.forEach((p, k) => {
      const at = `column ${pts[k]!.join(', ')}`;
      if (p.cell === null) {
        expect([c.cell[k], c.material[k], c.role[k], c.shape[k]], at).toEqual([COLUMN_NO_CELL, 0, 0, 0]);
        expect(Number.isNaN(c.height[k]!), at).toBe(true);
        seen.none++;
      } else {
        expect([c.cell[k], c.material[k], c.role[k], c.shape[k]], at).toEqual([p.cell.cell[1], p.cell.material, p.cell.role, p.cell.shape]);
        if (p.cell.grid !== 0) seen.house++;
        // The rock's cells (a stamped prop's cover role) are the top, or stand over it.
        if (isCoverRole(p.cell.role) || isCoverRole(c.over[k]!)) seen.rock++;
        if (p.cell.shape > 0 && p.cell.shape < SHAPE_FULL) seen.partial++;
        if (pts[k]![0]! >= 256) seen.east++;
        else seen.west++;
      }
      if (p.surface === null) expect(Number.isNaN(c.height[k]!), at).toBe(true);
      else expect(c.height[k], at).toBe(Math.fround(p.surface.height));
      const water = p.surface?.water ?? null;
      if (water === null) expect(Number.isNaN(c.water[k]!), at).toBe(true);
      else {
        expect(c.water[k], at).toBe(Math.fround(water.top));
        seen.water++;
      }
    });
    // over: the cell over the top cell, as a point read of it (the world's own columns).
    const tops = read.flatMap((p, k) => (p.cell !== null && p.cell.grid === 0 ? [k] : []));
    const above = await pointsOf(WORLD, tops.map((k) => [pts[k]![0]!, (read[k]!.cell!.cell[1]! + 1.5) * M, pts[k]![1]!]));
    let liquid = 0;
    tops.forEach((k, i) => {
      expect(c.over[k], `over column ${pts[k]!.join(', ')}`).toBe(above[i]!.cell?.role ?? 0);
      if (c.over[k] === VOXEL_ROLE.liquid) liquid++;
    });
    expect(liquid).toBe(seen.water);
    return seen;
  }

  it('every column equals its [x, z] point read field by field, across a region border, a house, water, a rock and no ground', async () => {
    const counts = backend._test.voxelQueries.counters;
    const before = { ...counts };
    const box = { min: [236.25, -2.75], max: [281.25, 19.25], step: 1 };
    const seen = await equalsPoints(box);
    // Each case is in the box: no ground (x < 240 m), the house, the water, the rock, both sides of the border, the partial cell.
    expect(seen.none).toBeGreaterThanOrEqual(4 * 23);
    expect(Object.values(seen).every((v) => v > 0), JSON.stringify(seen)).toBe(true);
    // The house's chunk columns took the point read, the ones beside them their box.
    expect(counts.pointColumns - before.pointColumns).toBeGreaterThan(0);
    expect(counts.blockColumns - before.blockColumns).toBeGreaterThan(0);
  }, 60_000);

  it('from chunk columns\' boxes alone: water, a rock, a partial cell and a chunk border (step 0.5 m); and a step of 16 m', async () => {
    const counts = backend._test.voxelQueries.counters;
    const before = { ...counts };
    // x 272 … 279.75 m (one chunk column a row of 16 columns, the border at 272 m on its west side), z 0 … 15.75 m.
    const seen = await equalsPoints({ min: [272.25, 0.25], max: [279.75, 15.75], step: 0.5 });
    expect([seen.house, seen.water > 0, seen.rock > 0, seen.partial > 0], JSON.stringify(seen)).toEqual([0, true, true, true]);
    expect([counts.pointColumns - before.pointColumns, counts.blockColumns - before.blockColumns]).toEqual([0, 16 * 32]);
    // Either side of a chunk border (x 247.75 | 248.25 m) and of the region border (255.75 | 256.25 m), z beyond the house.
    const border = await equalsPoints({ min: [244.25, 16.25], max: [259.75, 19.75], step: 0.5 });
    expect([border.west > 0, border.east > 0]).toEqual([true, true]);
    const wide = await equalsPoints({ min: [236.25, -2.75], max: [284.25, 29.25], step: 16 });
    expect(wide.west + wide.east + wide.none).toBe(4 * 3);
  }, 60_000);

  it('a small box equals the heights read', async () => {
    const box = { min: [268.25, 13.25], max: [273.75, 18.75], step: 0.5 };
    const [h, r] = [await query({ world: WORLD, heights: box }), await query({ world: WORLD, columns: box })];
    const heights = (h.json['heights'] as { heights: Array<number | null> }).heights;
    const c = decode(r.json['columns'] as Record<string, unknown>);
    expect(c.nx * c.nz).toBe(heights.length);
    heights.forEach((v, k) => (v === null ? expect(Number.isNaN(c.height[k]!)).toBe(true) : expect(c.height[k]).toBe(Math.fround(v))));
  });

  it('the cap: one past it is refused naming its size, the cap is read; a step that is not whole cells is refused', async () => {
    const over = await query({ world: WORLD, columns: { min: [-600, -600], max: [-600 + 1024 * M, -600 + 1023 * M], step: M } });
    expect(over.status).toBe(400);
    const e = over.json['error'] as { code: string; message: string; path: string };
    expect([e.code, e.path]).toEqual(['too_many_columns', '/args/columns']);
    expect(e.message).toContain('1025 × 1024');
    expect(e.message).toContain(String(QUERY_COLUMNS_MAX));
    const fits = await query({ world: WORLD, columns: { min: [-600, -600], max: [-600 + 1023 * M, -600 + 1023 * M], step: M } });
    expect(fits.status).toBe(200);
    const c = decode(fits.json['columns'] as Record<string, unknown>);
    expect([c.nx * c.nz, c.cell.length, c.height.length, c.damaged]).toEqual([QUERY_COLUMNS_MAX, QUERY_COLUMNS_MAX, QUERY_COLUMNS_MAX, 0]);
    const odd = await query({ world: WORLD, columns: { min: [0, 0], max: [4, 4], step: 0.75 } });
    expect((odd.json['error'] as { code: string }).code).toBe('invalid_request');
  }, 60_000);

  it('over MCP a read past 16,384 columns is refused, pointing to the HTTP route; one within it answers', async () => {
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ client: new BackendClient({ authoringOrigin: `http://127.0.0.1:${backend.portAuthoring}`, token: TOKEN }), projectId: PROJECT, clientId: 'columns-test' });
    await server.connect(st);
    const client = new Client({ name: 'columns-test', version: '0' });
    await client.connect(ct);
    const call = async (args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }> => {
      const r = (await client.callTool({ name: 'tl_content_query', arguments: { target: 'voxels', world: WORLD, ...args } })) as { isError?: boolean; content: Array<{ text: string }> };
      return { isError: r.isError, text: r.content[0]!.text };
    };
    const big = await call({ columns: { min: [0, 0], max: [128 * M, 127 * M], step: M } });
    expect(big.isError).toBe(true);
    expect(big.text).toContain(`${129 * 128} columns`);
    expect(big.text).toContain(String(MCP_QUERY_COLUMNS_MAX));
    expect(big.text).toContain('/api/v1/projects/');
    const small = await call({ columns: { min: [0, 0], max: [127 * M, 127 * M], step: M } });
    expect(small.isError ?? false).toBe(false);
    expect((JSON.parse(small.text) as { columns: { nx: number; nz: number } }).columns).toMatchObject({ nx: 128, nz: 128 });
    await client.close();
  }, 60_000);

  it('a region file that cannot be read: its columns hold none values and are counted', async () => {
    const dir = join(projectDir, 'voxels', BROKEN);
    const m = readVoxelWorldManifest(dir);
    expect(m.regions.length).toBe(2);
    // The east tile's file (x from 256 m) broken: its bytes after the header scrambled.
    const east = m.regions.find((n) => parseRegionFileName('stacked', n)?.rx === 1)!;
    const file = join(dir, 'grid-0', east);
    const bytes = readFileSync(file);
    for (let i = 64; i < bytes.length; i++) bytes[i] = bytes[i]! ^ 0x5a;
    writeFileSync(file, bytes);
    const r = await query({ world: BROKEN, columns: { min: [250.25, 0.25], max: [261.75, 3.75], step: M } });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    const c = decode(r.json['columns'] as Record<string, unknown>);
    // x 256 … 261.75 m: 12 columns a row in the broken file, 8 rows; x 250 … 255.75 m read (a column beside the broken
    // file answers its own cells).
    expect(c.damaged).toBe(12 * 8);
    for (let iz = 0; iz < c.nz; iz++)
      for (let ix = 0; ix < c.nx; ix++) {
        const k = iz * c.nx + ix;
        if (ix < 12) expect(c.material[k]).toBeGreaterThan(0);
        else expect([c.cell[k], c.material[k], c.role[k], Number.isNaN(c.height[k]!)]).toEqual([COLUMN_NO_CELL, 0, 0, true]);
      }
    // The point read of a column in the broken file says the same.
    const [p] = await pointsOf(BROKEN, [[258.25, 1.25]]);
    expect(p).toMatchObject({ damaged: true, cell: null, surface: null });
  }, 60_000);

  it('a flat 512² tile with no structure: every column from its chunk column, few cells and chunks read, one region file loaded', async () => {
    const counts = backend._test.voxelQueries.counters;
    const before = { ...counts };
    const r = await query({ world: FLAT, columns: { min: [0.25, 0.25], max: [255.75, 255.75], step: M } });
    expect(r.status, JSON.stringify(r.json).slice(0, 300)).toBe(200);
    const c = decode(r.json['columns'] as Record<string, unknown>);
    const n = 512 * 512;
    expect([c.nx * c.nz, c.damaged, c.cell.every((v) => v === -1)]).toEqual([n, 0, true]);
    expect(counts.pointColumns - before.pointColumns).toBe(0);
    expect(counts.blockColumns - before.blockColumns).toBe(n);
    expect(counts.chunkColumns - before.chunkColumns).toBe(16 * 16);
    expect(counts.blockCells - before.blockCells).toBeLessThanOrEqual(96 * n);
    expect(counts.storedMax).toBeLessThanOrEqual(3);
    const w = await backend._test.voxelWorlds.worlds.load(PROJECT, FLAT);
    if ('ok' in w) throw new Error(w.error.message);
    // The tile's file (rows −512 … −1), once; the east tile's file not at all.
    expect(w.world.listedRegions().length).toBe(2);
    expect(w.world.counters.loads).toBe(1);
    const loaded = [...w.world.files].filter(([, f]) => f.loaded).map(([name]) => parseRegionFileName('stacked', name));
    expect(loaded).toEqual([expect.objectContaining({ rx: 0, ry: -1, rz: 0 })]);
  }, 60_000);
});
