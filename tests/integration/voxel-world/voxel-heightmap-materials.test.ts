/**
 * Per-column materials in a heightmap import, over HTTP against a real
 * backend, the files on disk: `importHeightmap {materials: {image, depth?}}`
 * and the heightmap start of `createVoxelWorld`.
 *
 * - Two materials: the answer's column counts match what `queryVoxels` reads
 *   at the top of every column, each column the material of its pixel; a
 *   sample of 0 takes the import's `material`; the column's material reaches
 *   from its surface cell down `depth`, the import's `material` under it.
 * - An unknown id and a non-terrain id are refused naming the value, a
 *   materials image of another pixel size and a float one refused, each with
 *   the world's region files unchanged.
 * - Columns whose height holds no data keep their cells; one undo puts every
 *   region file back byte for byte, redo the import's.
 * - A layered world (and a layers start) refuses a materials image.
 * - A heightmap start with materials makes the cells an import into an empty
 *   world makes, in a world that is no stack.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, png16Units, pngOf, testTempBase, tiffValues } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, valueMaterial, valueOf, type CellBox, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { RegionWorld, readVoxelWorldManifest } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope, newRequestId } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8561';
const TOKEN = 'heightmap-materials-token';
const PROJECT = 'grounds';
const GROUND = 6;
const SAND = 7;
const STONE = 8;
const UNKNOWN = 20;
const grid = chunkGrid(32);
/** 16 × 16 pixels of 1 m from the origin: 32 × 32 cell columns. */
const S = 16;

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
const error = (r: { json: Record<string, unknown> }): { code?: string; message?: string; path?: string } => (r.json['error'] as { code?: string; message?: string; path?: string } | undefined) ?? {};

function image(name: string, bytes: Uint8Array): string {
  mkdirSync(join(projectDir, 'maps'), { recursive: true });
  writeFileSync(join(projectDir, 'maps', name), bytes);
  return `maps/${name}`;
}

function gridHashes(world: string): Record<string, string> {
  const dir = join(voxelsDir, world, 'grid-0');
  const out: Record<string, string> = {};
  for (const n of readdirSync(dir)) if (n.endsWith('.vxr')) out[n] = createHash('sha256').update(readFileSync(join(dir, n))).digest('hex');
  return out;
}

async function cellsOf(world: string): Promise<(x: number, y: number, z: number) => number> {
  const dir = join(voxelsDir, world);
  const m = readVoxelWorldManifest(dir);
  const w = (await RegionWorld.open(join(dir, 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return (x, y, z) => valueOf(w.store.voxelAt(x, y, z, rec));
}

const materialOf = valueMaterial;

/** Heights in centimetres: a slope 3 … 4.4 m, so surface cells are partial. */
const slope = (): Uint16Array => {
  const u = new Uint16Array(S * S);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) u[j * S + i] = 300 + 7 * i + 3 * j;
  return u;
};

/** Ids by pixel: sand on the left half, 0 on the right but its top 4 rows, which name the ground's own id. */
const twoMaterials = (): Uint16Array => {
  const u = new Uint16Array(S * S);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) u[j * S + i] = i < 8 ? SAND : j < 4 ? GROUND : 0;
  return u;
};

const heightArgs = (heights: string): Record<string, unknown> => ({ image: heights, metresPerPixel: 1, heights: { metresPerUnit: 0.01 }, origin: [0, 0], material: GROUND });

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-heightmap-materials-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8562', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Grounds').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  voxelsDir = join(projectDir, 'voxels');
  for (const [materialId, id, use] of [['turf', GROUND, 'terrain'], ['sand', SAND, 'terrain'], ['stone-wall', STONE, 'construction']] as const) {
    const r = await cmd('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('importHeightmap with a materials image', () => {
  it('two materials: the counts match queryVoxels column by column; 0 is the base; the material reaches depth, the base under it', async () => {
    expect((await voxelOp('createVoxelWorld', { world: 'two' })).status).toBe(200);
    const heights = image('slope.png', png16Units(S, S, slope()));
    const mats = image('two.png', png16Units(S, S, twoMaterials()));
    const r = await voxelOp('importHeightmap', { world: 'two', ...heightArgs(heights), materials: { image: mats, depth: 2 } });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    // Columns: 32 × 32, sand on x < 16; the right half's 0 and its named ground both the import's material.
    expect(r.json['materials']).toEqual({ [String(GROUND)]: 512, [String(SAND)]: 512 });
    const points: Array<[number, number]> = [];
    for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) points.push([(x + 0.5) * 0.5, (z + 0.5) * 0.5]);
    const q = await post({ op: 'queryVoxels', projectId: PROJECT, args: { world: 'two', points } });
    expect(q.status, JSON.stringify(q.json).slice(0, 300)).toBe(200);
    const read = q.json['points'] as Array<{ cell: { material: number } | null }>;
    const counts: Record<string, number> = {};
    read.forEach((p, k) => {
      const m = p.cell!.material;
      counts[String(m)] = (counts[String(m)] ?? 0) + 1;
      expect(m, `column ${points[k]!.join(', ')}`).toBe(points[k]![0] < 8 ? SAND : GROUND);
    });
    expect(counts).toEqual(r.json['materials']);
    // Depth 2 m = 4 cells from the surface cell down: sand, then the ground's material under it, to the bottom.
    const at = await cellsOf('two');
    const box = r.json['box'] as CellBox;
    for (const [x, z] of [[0, 0], [7, 20], [15, 31]] as const) {
      let top = box.maxY + 4;
      while (at(x, top, z) === 0) top--;
      for (let y = top; y > top - 4; y--) expect(materialOf(at(x, y, z)), `row ${y} of column ${x}, ${z} (top ${top})`).toBe(SAND);
      expect(materialOf(at(x, top - 4, z))).toBe(GROUND);
      expect(materialOf(at(x, box.minY, z))).toBe(GROUND);
    }
    // A 0 column: the ground's material all the way.
    let top = box.maxY + 4;
    while (at(20, top, 20) === 0) top--;
    for (let y = top; y >= box.minY; y--) expect(materialOf(at(20, y, 20))).toBe(GROUND);
  }, 60_000);

  it('an unknown id, a non-terrain id, another pixel size and a float image are refused, the region files unchanged', async () => {
    expect((await voxelOp('createVoxelWorld', { world: 'kept', start: { kind: 'flat', height: 2, material: GROUND, min: [-8, -8], max: [24, 24] } })).status).toBe(200);
    const before = gridHashes('kept');
    const heights = image('slope.png', png16Units(S, S, slope()));
    const ids = twoMaterials();
    ids[5 * S + 12] = UNKNOWN;
    const unknown = await voxelOp('importHeightmap', { world: 'kept', ...heightArgs(heights), materials: { image: image('unknown.png', png16Units(S, S, ids)) } });
    expect([error(unknown).code, error(unknown).path]).toEqual(['material_not_found', '/args/materials/image']);
    expect(error(unknown).message).toContain(`holds the value ${UNKNOWN}`);
    ids[5 * S + 12] = STONE;
    const stone = await voxelOp('importHeightmap', { world: 'kept', ...heightArgs(heights), materials: { image: image('stone.png', png16Units(S, S, ids)) } });
    expect([error(stone).code, error(stone).path]).toEqual(['material_not_terrain', '/args/materials/image']);
    expect(error(stone).message).toContain(`holds the value ${STONE}`);
    const small = await voxelOp('importHeightmap', { world: 'kept', ...heightArgs(heights), materials: { image: image('small.png', png16Units(8, 8, new Uint16Array(64).fill(SAND))) } });
    expect(error(small).code).toBe('materials_size');
    const float = await voxelOp('importHeightmap', { world: 'kept', ...heightArgs(heights), materials: { image: image('float.tif', tiffValues(S, S, new Float32Array(S * S).fill(SAND))) } });
    expect(error(float).code).toBe('materials_unreadable');
    const depth = await voxelOp('importHeightmap', { world: 'kept', ...heightArgs(heights), materials: { image: 'maps/two.png', depth: 0.75 } });
    expect([error(depth).code, error(depth).path]).toEqual(['invalid_request', '/args/materials/depth']);
    expect(gridHashes('kept')).toEqual(before);
  }, 60_000);

  it('no-data columns keep their cells; one undo puts every region file back, redo the import', async () => {
    expect((await voxelOp('createVoxelWorld', { world: 'holes', start: { kind: 'flat', height: 2, material: GROUND, min: [-8, -8], max: [24, 24] } })).status).toBe(200);
    const before = gridHashes('holes');
    const flatAt = await cellsOf('holes');
    const values = new Float32Array(S * S).fill(5);
    for (let j = 6; j <= 9; j++) for (let i = 6; i <= 9; i++) values[j * S + i] = -9999;
    const heights = image('mesa.tif', tiffValues(S, S, values, -9999));
    // An 8-bit PNG of sand everywhere.
    const mats = image('sand.png', pngOf({ width: S, height: S, samples: new Float64Array(S * S).fill(SAND / 255) }, 8));
    const r = await voxelOp('importHeightmap', { world: 'holes', image: heights, metresPerPixel: 1, heights: { metresPerUnit: 1 }, origin: [0, 0], material: GROUND, materials: { image: mats } });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    // 16 no-data pixels of 4 columns each are left out.
    expect(r.json['materials']).toEqual({ [String(SAND)]: 32 * 32 - 16 * 4 });
    const after = gridHashes('holes');
    const at = await cellsOf('holes');
    for (const [x, z] of [[12, 12], [14, 18], [19, 19]] as const) for (let y = -40; y < 20; y++) expect(at(x, y, z), `no-data column ${x}, ${z} row ${y}`).toBe(flatAt(x, y, z));
    expect(materialOf(at(2, 9, 2))).toBe(SAND);
    // The default depth, 4 m: 8 cells of sand from the surface cell (row 9) down, ground under them.
    expect(materialOf(at(2, 2, 2))).toBe(SAND);
    expect(materialOf(at(2, 1, 2))).toBe(GROUND);
    expect((await lineStep('undo')).status).toBe(200);
    expect(gridHashes('holes')).toEqual(before);
    expect((await lineStep('redo')).status).toBe(200);
    expect(gridHashes('holes')).toEqual(after);
  }, 60_000);

  it('a layered world and a layers start refuse a materials image', async () => {
    const heights = image('slope.png', png16Units(S, S, slope()));
    const mats = image('two.png', png16Units(S, S, twoMaterials()));
    const made = await voxelOp('createVoxelWorld', { world: 'stack', start: { kind: 'heightmap', ...heightArgs(heights) } });
    expect(made.status, JSON.stringify(made.json).slice(0, 300)).toBe(200);
    expect(readVoxelWorldManifest(join(voxelsDir, 'stack')).layers).toBeDefined();
    const before = gridHashes('stack');
    const r = await voxelOp('importHeightmap', { world: 'stack', ...heightArgs(heights), materials: { image: mats } });
    expect([error(r).code, error(r).path]).toEqual(['materials_layered', '/args/materials']);
    expect(gridHashes('stack')).toEqual(before);
    const layers = await voxelOp('createVoxelWorld', { world: 'stack-2', start: { kind: 'layers', heightmap: { ...heightArgs(heights), materials: { image: mats } } } });
    expect([error(layers).code, error(layers).path]).toEqual(['materials_layered', '/args/start/heightmap/materials']);
  }, 60_000);

  it('a heightmap start with materials makes the cells an import into an empty world makes, in a world that is no stack', async () => {
    const heights = image('slope.png', png16Units(S, S, slope()));
    const mats = image('two.png', png16Units(S, S, twoMaterials()));
    const args = { ...heightArgs(heights), origin: [-3, 250], materials: { image: mats, depth: 1.5 } };
    const start = await voxelOp('createVoxelWorld', { world: 'started', start: { kind: 'heightmap', ...args } });
    expect(start.status, JSON.stringify(start.json).slice(0, 400)).toBe(200);
    expect(readVoxelWorldManifest(join(voxelsDir, 'started')).layers).toBeUndefined();
    expect((await voxelOp('createVoxelWorld', { world: 'imported' })).status).toBe(200);
    const imp = await voxelOp('importHeightmap', { world: 'imported', ...args });
    expect(imp.status, JSON.stringify(imp.json).slice(0, 400)).toBe(200);
    expect(start.json['materials']).toEqual(imp.json['materials']);
    expect(start.json['box']).toEqual(imp.json['box']);
    const box = start.json['box'] as CellBox;
    const [a, b] = [await cellsOf('started'), await cellsOf('imported')];
    let differ = 0;
    let sand = 0;
    for (let x = box.minX - 1; x <= box.maxX + 1; x++)
      for (let z = box.minZ - 1; z <= box.maxZ + 1; z++)
        for (let y = box.minY - 1; y <= box.maxY + 1; y++) {
          const v = a(x, y, z);
          if (v !== b(x, y, z)) differ++;
          if (v !== 0 && materialOf(v) === SAND) sand++;
        }
    expect(differ).toBe(0);
    // 512 sand columns, 3 cells each (1.5 m).
    expect(sand).toBe(512 * 3);
  }, 60_000);
});
