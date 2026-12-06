/**
 * Heightmaps over HTTP against a real backend, the files on disk:
 * `createVoxelWorld {start: {kind: 'heightmap'}}` and `importHeightmap`.
 *
 * - Metres per pixel, the origin and the height mapping land where control
 *   points say: the world's columns are exactly the cells whose centres the
 *   image covers, and the column under a pixel's centre holds the ground up
 *   to that pixel's height (black and white in metres), its surface cell
 *   filled to its share, air above; a second point under `{metresPerUnit,
 *   offset}`. Worked out here from the pixel, not by the writer.
 * - A 16-bit PNG in centimetres and a float GeoTIFF in metres of one field
 *   make the same cells.
 * - An import over a world of flat ground: columns whose nearest sample is
 *   the GeoTIFF's no-data value keep their cells, as do columns outside the
 *   image; the others take the new ground. One undo puts every region file
 *   back byte for byte; redo writes the import's again.
 * - An image the readers cannot read is refused, naming its format, and
 *   leaves no folder.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createTestBackend, neutralField, png16Units, pngOf, testTempBase, tiffValues } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, recordValue, SHAPE_FULL, valueOf, VOXEL_ROLE, type CellBox, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { RegionWorld, readVoxelWorldManifest } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope, newRequestId } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8551';
const TOKEN = 'heightmap-token';
const PROJECT = 'heights';
const GROUND = 6;
const STONE = 8;
const grid = chunkGrid(32);
const M = 0.5;

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';
let voxelsDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const voxelOp = (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'vitest' }, args });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), {}, null));
const code = (r: { json: Record<string, unknown> }): string | undefined => (r.json['error'] as { code?: string } | undefined)?.code;

/** Writes an image into the project's `maps/` folder; its path from the project. */
function image(name: string, bytes: Uint8Array): string {
  mkdirSync(join(projectDir, 'maps'), { recursive: true });
  writeFileSync(join(projectDir, 'maps', name), bytes);
  return `maps/${name}`;
}

/** Every region file of a world's grid by name and hash. */
function gridHashes(world: string): Record<string, string> {
  const dir = join(voxelsDir, world, 'grid-0');
  const out: Record<string, string> = {};
  for (const n of readdirSync(dir)) if (n.endsWith('.vxr')) out[relative(dir, join(dir, n))] = createHash('sha256').update(readFileSync(join(dir, n))).digest('hex');
  return out;
}

/** The world grid as the files hold it, opened whole; a reader of its cells' values. */
async function cellsOf(world: string): Promise<(x: number, y: number, z: number) => number> {
  const dir = join(voxelsDir, world);
  const m = readVoxelWorldManifest(dir);
  const w = (await RegionWorld.open(join(dir, 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return (x, y, z) => valueOf(w.store.voxelAt(x, y, z, rec));
}

/** What a column under a surface at `h` metres holds in row y, worked out from the height alone. */
function expected(metres: number, y: number, material: number): number {
  // Heights are snapped to 1/4096 m.
  const h = Math.round(metres * 4096) / 4096;
  const share = h / M - y;
  const shape = share >= 1 ? SHAPE_FULL : share <= 0 ? 0 : Math.round(share * SHAPE_FULL);
  return shape === 0 ? 0 : recordValue(material, VOXEL_ROLE.terrain, shape, 0);
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-heightmap-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8552', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Heights').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  voxelsDir = join(projectDir, 'voxels');
  for (const [materialId, id, use] of [['turf', GROUND, 'terrain'], ['stone-wall', STONE, 'construction']] as const) {
    const r = await cmd('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a world from a heightmap', () => {
  it('metres per pixel, the origin and both height mappings land where the control points say', async () => {
    // 24 × 16 pixels of 2 m from (−23.75, 10.25): pixel (i, j)'s centre is cell column (4i − 46, 4j + 22)'s centre.
    const W = 24;
    const H = 16;
    const field = neutralField(W, H);
    const units = Uint16Array.from(field.samples, (v) => Math.round(v * 65535));
    // A control point: pixel (10, 7) at a height of its own.
    units[7 * W + 10] = 50_000;
    const path = image('vale.png', png16Units(W, H, units));
    const start = { kind: 'heightmap', image: path, metresPerPixel: 2, heights: { black: -5, white: 60 }, origin: [-23.75, 10.25], material: GROUND };
    const r = await voxelOp('createVoxelWorld', { world: 'vale', start });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const box = r.json['box'] as CellBox;
    // The columns: every cell whose centre the image's 48 × 32 m cover.
    expect([box.minX, box.maxX, box.minZ, box.maxZ]).toEqual([-48, 47, 20, 83]);
    expect(r.json['heightmap']).toMatchObject({ format: 'png', tiles: 2 });
    const at = await cellsOf('vale');
    const h = -5 + (50_000 / 65535) * 65;
    for (let y = box.minY; y <= box.maxY + 2; y++) expect(at(-6, y, 50), `row ${y} under pixel (10, 7)`).toBe(expected(h, y, GROUND));
    // Its surface cell is a part of a cell (a soft slope), not a full one.
    expect(expected(h, Math.floor(h / M), GROUND)).not.toBe(recordValue(GROUND, VOXEL_ROLE.terrain, SHAPE_FULL, 0));
    // Outside the image's cover: nothing.
    for (let y = box.minY; y <= box.maxY; y++) expect([at(-49, y, 50), at(48, y, 50), at(-6, y, 19), at(-6, y, 84)]).toEqual([0, 0, 0, 0]);

    // The same point under metres a unit and an offset: 0.001 m a unit from 100 m.
    const r2 = await voxelOp('createVoxelWorld', { world: 'vale-units', start: { ...start, heights: { metresPerUnit: 0.001, offset: 100 } } });
    expect(r2.status, JSON.stringify(r2.json).slice(0, 400)).toBe(200);
    const at2 = await cellsOf('vale-units');
    const box2 = r2.json['box'] as CellBox;
    for (let y = box2.minY; y <= box2.maxY + 2; y++) expect(at2(-6, y, 50), `row ${y}`).toBe(expected(100 + 50, y, GROUND));
  }, 60_000);

  it('a 16-bit PNG in centimetres and a float GeoTIFF in metres of one field make the same cells', async () => {
    const W = 32;
    const H = 24;
    const field = neutralField(W, H);
    const cm = Uint16Array.from(field.samples, (v) => Math.round(v * 3000));
    const png = image('land.png', png16Units(W, H, cm));
    const tif = image('land.tif', tiffValues(W, H, Float32Array.from(cm, (u) => u / 100)));
    const common = { metresPerPixel: 1, origin: [0, 0], material: GROUND };
    const a = await voxelOp('createVoxelWorld', { world: 'from-png', start: { kind: 'heightmap', image: png, heights: { metresPerUnit: 0.01 }, ...common } });
    const b = await voxelOp('createVoxelWorld', { world: 'from-tif', start: { kind: 'heightmap', image: tif, heights: { metresPerUnit: 1 }, ...common } });
    expect([a.status, b.status], JSON.stringify([a.json, b.json]).slice(0, 400)).toEqual([200, 200]);
    expect((b.json['heightmap'] as { format: string }).format).toBe('tiff');
    expect(a.json['box']).toEqual(b.json['box']);
    const box = a.json['box'] as CellBox;
    const [pa, pb] = [await cellsOf('from-png'), await cellsOf('from-tif')];
    let differ = 0;
    let partial = 0;
    for (let x = box.minX - 1; x <= box.maxX + 1; x++)
      for (let z = box.minZ - 1; z <= box.maxZ + 1; z++)
        for (let y = box.minY - 1; y <= box.maxY + 1; y++) {
          const v = pa(x, y, z);
          if (v !== pb(x, y, z)) differ++;
          if (v !== 0 && ((v >>> 16) & 0xf) !== SHAPE_FULL) partial++;
        }
    expect(differ).toBe(0);
    // The surface is soft: its cells are filled to their share.
    expect(partial).toBeGreaterThan(W * H);
  }, 60_000);

  it("the form's preview: queryVoxels {heightmap} reads the image as the import does, with the extent and heights it would make", async () => {
    const q = await post({ op: 'queryVoxels', projectId: PROJECT, args: { heightmap: { image: 'maps/vale.png', metresPerPixel: 2, origin: [-23.75, 10.25], heights: { black: -5, white: 60 } } } });
    expect(q.status, JSON.stringify(q.json).slice(0, 300)).toBe(200);
    const h = q.json['heightmap'] as { format: string; width: number; height: number; extent: unknown; heights: { min: number; max: number } };
    expect([h.format, h.width, h.height]).toEqual(['png', 24, 16]);
    expect(h.extent).toEqual({ min: [-23.75, 10.25], max: [24.25, 42.25] });
    // The image's samples (the field and the control point) mapped as the import maps them.
    const units = Array.from(neutralField(24, 16).samples, (v) => Math.round(v * 65535));
    units[7 * 24 + 10] = 50_000;
    expect(h.heights.min).toBeCloseTo(-5 + (Math.min(...units) / 65535) * 65, 3);
    expect(h.heights.max).toBeCloseTo(-5 + (Math.max(...units) / 65535) * 65, 3);
    const bad = await post({ op: 'queryVoxels', projectId: PROJECT, args: { heightmap: { image: 'maps/none.png' } } });
    expect(code(bad)).toBe('heightmap_unreadable');
  });

  it('an image the readers cannot read is refused naming its format; nothing is made', async () => {
    const gif = image('sky.gif', new TextEncoder().encode('GIF89a\u0001\u0000\u0001\u0000\u0000\u0000\u0000'));
    const r = await voxelOp('createVoxelWorld', { world: 'nope', start: { kind: 'heightmap', image: gif, metresPerPixel: 1, heights: { black: 0, white: 10 }, material: GROUND } });
    expect(code(r)).toBe('heightmap_unreadable');
    expect((r.json['error'] as { message: string }).message).toMatch(/a GIF image: the heightmap readers read PNG \(8 or 16 bit\), TIFF and GeoTIFF/);
    expect(existsSync(join(voxelsDir, 'nope'))).toBe(false);
    const stone = await voxelOp('createVoxelWorld', { world: 'nope', start: { kind: 'heightmap', image: 'maps/vale.png', metresPerPixel: 1, heights: { black: 0, white: 10 }, material: STONE } });
    expect(code(stone)).toBe('material_not_terrain');
  });
});

describe('importHeightmap', () => {
  it('over flat ground: no-data and uncovered columns keep their cells, the rest take the image; one undo puts every file back, redo the import', async () => {
    const flat = await voxelOp('createVoxelWorld', { world: 'plain', start: { kind: 'flat', height: 2, material: GROUND, min: [-16, -16], max: [16, 16] } });
    expect(flat.status, JSON.stringify(flat.json).slice(0, 300)).toBe(200);
    const before = gridHashes('plain');
    const revBefore = readVoxelWorldManifest(join(voxelsDir, 'plain')).revision;
    // 16 × 16 pixels of 1 m from (−8, −8), 5 m high, but pixels 6 … 9 of rows 6 … 9 hold no data.
    const S = 16;
    const values = new Float32Array(S * S).fill(5);
    for (let j = 6; j <= 9; j++) for (let i = 6; i <= 9; i++) values[j * S + i] = -9999;
    const path = image('mesa.tif', tiffValues(S, S, values, -9999));
    const refused = await voxelOp('importHeightmap', { world: 'plain', image: path, metresPerPixel: 1, heights: { metresPerUnit: 1 }, origin: [-8, -8], material: STONE });
    expect(code(refused)).toBe('material_not_terrain');
    const r = await voxelOp('importHeightmap', { world: 'plain', image: path, metresPerPixel: 1, heights: { metresPerUnit: 1 }, origin: [-8, -8], material: GROUND });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    expect(r.json).toMatchObject({ op: 'importHeightmap', world: 'plain', revision: revBefore + 1 });
    // A box to read again, not its chunks (heightmap-import-box.test.ts).
    expect(r.json).toMatchObject({ chunks: [], reread: 'box' });
    const after = gridHashes('plain');
    expect(after).not.toEqual(before);
    const at = await cellsOf('plain');
    const flatAt = (y: number): number => expected(2, y, GROUND);
    const mesaAt = (y: number): number => expected(5, y, GROUND);
    for (let y = -32; y < 16; y++) {
      // (0, 0): its centre (0.25 m) lies nearest pixel (8, 8), no data: the flat ground stays.
      expect(at(0, y, 0), `no-data column, row ${y}`).toBe(flatAt(y));
      // (−12, −12): pixel (1, 1), 5 m.
      expect(at(-12, y, -12), `imported column, row ${y}`).toBe(mesaAt(y));
      // (−20, 0): outside the image (−8 … 8 m): untouched.
      expect(at(-20, y, 0), `uncovered column, row ${y}`).toBe(flatAt(y));
    }

    // The far cache is built after it, at the import's revision.
    let far = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/plain/far`, { headers: { authorization: `Bearer ${TOKEN}` } });
    for (let i = 0; i < 120 && far.status !== 200; i++) {
      await new Promise((ok) => setTimeout(ok, 250));
      far = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/plain/far`, { headers: { authorization: `Bearer ${TOKEN}` } });
    }
    expect(far.status).toBe(200);
    expect(((await far.json()) as { manifest: { revision: number } }).manifest.revision).toBe(revBefore + 1);

    const undone = await lineStep('undo');
    expect(undone.status, JSON.stringify(undone.json).slice(0, 400)).toBe(200);
    expect(gridHashes('plain')).toEqual(before);
    const m = readVoxelWorldManifest(join(voxelsDir, 'plain'));
    expect(m.revision).toBe(revBefore + 2);
    expect(m.regions).toEqual(Object.keys(before).sort());
    const redone = await lineStep('redo');
    expect(redone.status, JSON.stringify(redone.json).slice(0, 400)).toBe(200);
    expect(gridHashes('plain')).toEqual(after);
    expect(readVoxelWorldManifest(join(voxelsDir, 'plain')).revision).toBe(revBefore + 3);
  }, 60_000);
});
