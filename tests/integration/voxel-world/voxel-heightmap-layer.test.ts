/**
 * A heightmap as a layer of a world's stack, against a real backend over HTTP with its worlds on disk. The same image
 * imported into a world without layers (the import's own writer) and into a layered world (a heightmap layer the
 * compile folds) makes the same cells, value for value; a re-import with another material and image recompiles the
 * ground under a hand dig, which survives it; its undo gives the first import's cells back. A heightmap start makes a
 * stack whose compiled files are what its fold gives, keyed as current (the open compiles nothing).
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, valueMaterial, valueOf, type CellBox, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { foldLayerColumn, readCompiledKeys, readVoxelWorldManifest, RegionWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8551';
const TOKEN = 'heightmap-layer-token';
const PROJECT = 'layered-heights';
const GROUND = 6;
const ROCK = 7;
const grid = chunkGrid(32);

let backend: Backend;
let teardown: () => Promise<void>;
let root = '';
let projectDir = '';

const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
const cmd = async (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), args, null));
const voxel = (op: string, args: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => post({ op, projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Record<string, unknown> }> => post(commandEnvelope(op, PROJECT, await revision(), {}, null));
const worldDir = (world: string): string => join(projectDir, 'voxels', world);

/** A raw 16-bit image of n × n pixels in the project's `maps/`, each pixel's sample from `f`. */
function rawImage(name: string, n: number, f: (i: number, j: number) => number): string {
  const px = Buffer.alloc(n * n * 2);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) px.writeUInt16LE(f(i, j), (j * n + i) * 2);
  mkdirSync(join(projectDir, 'maps'), { recursive: true });
  writeFileSync(join(projectDir, 'maps', name), px);
  return `maps/${name}`;
}

/** A world's grid as its files hold it: a reader of its cells' values. */
async function cellsOf(world: string): Promise<(x: number, y: number, z: number) => number> {
  const m = readVoxelWorldManifest(worldDir(world));
  const w = (await RegionWorld.open(join(worldDir(world), 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return (x, y, z) => valueOf(w.store.voxelAt(x, y, z, rec));
}

/** Cells of a box (inclusive) where two readers differ. */
function differ(a: (x: number, y: number, z: number) => number, b: (x: number, y: number, z: number) => number, box: CellBox): number {
  let n = 0;
  for (let x = box.minX; x <= box.maxX; x++) for (let z = box.minZ; z <= box.maxZ; z++) for (let y = box.minY; y <= box.maxY; y++) if (a(x, y, z) !== b(x, y, z)) n++;
  return n;
}

const N = 48;
/** A knoll with a no-data hole: samples 0 (no data) in a 4 × 4 square, else 3 … 10.7 m over a slope and a bump (mm). */
const knoll = (i: number, j: number): number => (i >= 20 && i < 24 && j >= 10 && j < 14 ? 0 : 3000 + i * 100 + Math.round(3000 * Math.exp(-((i - 30) ** 2 + (j - 24) ** 2) / 60)));
/** Millimetres a unit: a sample 2,000 lower is exactly 2 m (4 cells) lower. */
const SPEC = { metresPerPixel: 1, heights: { metresPerUnit: 0.001, offset: 0 }, origin: [-4.25, 3.5], noData: 0, size: [N, N] };
/** The columns the image covers and the rows round its ground, with a margin. */
const BOX: CellBox = { minX: -14, maxX: 90, minY: -70, maxY: 40, minZ: 0, maxZ: 110 };

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-heightmap-layer-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8552', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Layered heights').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  for (const [materialId, id] of [['turf', GROUND], ['rock', ROCK]] as const) {
    const r = await cmd('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'terrain' } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  rawImage('knoll.r16', N, knoll);
  // A second image: the same knoll 2 m lower.
  rawImage('lower.r16', N, (i, j) => (knoll(i, j) === 0 ? 0 : knoll(i, j) - 2000));
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a heightmap layer', () => {
  it("makes today's import's cells, recompiles when set again under a dig that survives, and undoes to the first import", async () => {
    const flat = { kind: 'flat', height: 3, material: GROUND, min: [-16, -16], max: [48, 64] };
    for (const world of ['plain', 'stack']) {
      const made = await voxel('createVoxelWorld', { world, start: flat });
      expect(made.status, JSON.stringify(made.json).slice(0, 300)).toBe(200);
    }
    // Today's import: the world grid written by the import's writer.
    const plain = await voxel('importHeightmap', { world: 'plain', image: 'maps/knoll.r16', ...SPEC, material: GROUND });
    expect(plain.status, JSON.stringify(plain.json).slice(0, 300)).toBe(200);
    // The other made a stack first (a height layer added over its Hand edits), then the same import: a heightmap layer.
    expect((await voxel('addVoxelLayer', { world: 'stack', kind: 'height', name: 'Hills' })).status).toBe(200);
    const layered = await voxel('importHeightmap', { world: 'stack', image: 'maps/knoll.r16', ...SPEC, material: GROUND });
    expect(layered.status, JSON.stringify(layered.json).slice(0, 300)).toBe(200);
    let m = readVoxelWorldManifest(worldDir('stack'));
    expect(m.layers!.map((l) => l.kind)).toEqual(['base', 'heightmap', 'sculpt', 'paint', 'height', 'props']);
    const hm = m.layers![1]!;
    expect(hm.files.length).toBeGreaterThan(0);
    expect(hm.settings).toMatchObject({ image: 'maps/knoll.r16', material: GROUND });
    // The base keeps the flat ground: the image is the layer's, not written into it.
    const base = (await RegionWorld.open(join(worldDir('stack'), 'layers', '0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.layers![0]!.files)).world;
    expect(valueMaterial(valueOf(base.store.voxelAt(30, 20, 40, { material: 0, role: 0, shape: 0, wetness: 0 })))).toBe(0);
    let settled = await backend._test.voxelWorlds.layers.settled(PROJECT, 'stack');
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expect(settled!.stats!.columns).toBeGreaterThan(0);
    const want = await cellsOf('plain');
    let got = await cellsOf('stack');
    expect(differ(want, got, BOX)).toBe(0);
    // Ground the image raised, and its no-data hole kept the flat ground.
    expect(valueMaterial(got(30 * 2 - 9, 10, 24 * 2 + 7))).toBe(GROUND);
    expect(got(22 * 2 - 8, 6, 12 * 2 + 7)).toBe(0);
    expect(got(22 * 2 - 8, 5, 12 * 2 + 7)).toBe(want(22 * 2 - 8, 5, 12 * 2 + 7));

    // A dig into Hand edits on the knoll's flank, then the layer set again: a lower image in rock.
    const dig = await voxel('editVoxels', { world: 'stack', command: { v: 8, grid: 0, kind: 'fill', min: [38, 7, 48], max: [42, 9, 52], mode: 'dig' } });
    expect(dig.status, JSON.stringify(dig.json).slice(0, 300)).toBe(200);
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'stack');
    const dug = await cellsOf('stack');
    expect(dug(40, 8, 50)).toBe(0);
    const again = await voxel('importHeightmap', { world: 'stack', image: 'maps/lower.r16', ...SPEC, material: ROCK });
    expect(again.status, JSON.stringify(again.json).slice(0, 300)).toBe(200);
    m = readVoxelWorldManifest(worldDir('stack'));
    expect(m.layers!.filter((l) => l.kind === 'heightmap').map((l) => l.id)).toEqual([hm.id]);
    settled = await backend._test.voxelWorlds.layers.settled(PROJECT, 'stack');
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    got = await cellsOf('stack');
    // The ground is rock now, 2 m (4 cells) lower; the dig still holds air.
    expect(valueMaterial(got(30 * 2 - 9, 6, 24 * 2 + 7))).toBe(ROCK);
    expect(got(40, 8, 50)).toBe(0);
    expect(valueMaterial(got(40, -6, 50))).toBe(ROCK);
    let higher = 0;
    for (let y = 0; y < 30; y++) if (want(30 * 2 - 9, y, 24 * 2 + 7) !== 0 && got(30 * 2 - 9, y, 24 * 2 + 7) === 0) higher++;
    expect(higher).toBe(4);

    // Undo: the first import's settings and grids back, its cells again (bar the dig).
    const undone = await lineStep('undo');
    expect(undone.status, JSON.stringify(undone.json).slice(0, 300)).toBe(200);
    expect(readVoxelWorldManifest(worldDir('stack')).layers![1]!.settings).toMatchObject({ image: 'maps/knoll.r16', material: GROUND });
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'stack');
    got = await cellsOf('stack');
    let off = 0;
    for (let x = BOX.minX; x <= BOX.maxX; x++)
      for (let z = BOX.minZ; z <= BOX.maxZ; z++)
        for (let y = BOX.minY; y <= BOX.maxY; y++) if (got(x, y, z) !== want(x, y, z) && !(x >= 38 && x <= 42 && y >= 7 && y <= 9 && z >= 48 && z <= 52)) off++;
    expect(off).toBe(0);
    // A layer named that is not a heightmap is refused.
    const wrong = await voxel('importHeightmap', { world: 'stack', layer: m.layers![2]!.id, image: 'maps/knoll.r16', ...SPEC, material: GROUND });
    expect((wrong.json['error'] as { code: string }).code).toBe('layer_wrong_kind');
  }, 240_000);

  it('a heightmap start makes a stack whose compiled files are its fold, keyed as current', async () => {
    const made = await voxel('createVoxelWorld', { world: 'from-image', start: { kind: 'heightmap', image: 'maps/knoll.r16', ...SPEC, material: GROUND } });
    expect(made.status, JSON.stringify(made.json).slice(0, 300)).toBe(200);
    const dir = worldDir('from-image');
    const m = readVoxelWorldManifest(dir);
    expect(m.layers!.map((l) => [l.kind, l.name])).toEqual([
      ['base', 'Base'],
      ['heightmap', 'Heightmap'],
      ['sculpt', 'Hand edits'],
      ['paint', 'Hand paint'],
      ['props', 'Props'],
    ]);
    expect(m.layers![0]!.files).toEqual([]);
    expect([...readCompiledKeys(dir)!.keys()].sort()).toEqual([...m.regions].sort());
    // Opened: every key current, nothing compiled.
    const settled = await backend._test.voxelWorlds.layers.settled(PROJECT, 'from-image');
    expect(settled!.stats?.columns ?? 0).toBe(0);
    // Each chunk column's fold of the stack against the compiled files: no cell differs.
    const layers = m.layers!.filter((l) => l.kind !== 'props');
    let folded = 0;
    for (let cx = -1; cx <= 3; cx++)
      for (let cz = 0; cz <= 3; cz++) {
        const r = foldLayerColumn({ kind: 'column', worldDir: dir, world: { worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint }, layers, compiled: m.regions, cx, cz });
        expect(r.cells, `chunk column ${cx},${cz}`).toBe(0);
        folded += r.evaluated;
      }
    expect(folded).toBeGreaterThan(0);
    // And it is the plain import's ground, without the flat start under it: outside the no-data hole, equal.
    const plainBox: CellBox = { minX: -8, maxX: 86, minY: 7, maxY: 40, minZ: 8, maxZ: 100 };
    expect(differ(await cellsOf('from-image'), await cellsOf('plain'), plainBox)).toBe(0);
  }, 120_000);
});
