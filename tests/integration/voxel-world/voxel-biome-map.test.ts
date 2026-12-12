/**
 * One import makes a world, against a real backend over HTTP with its worlds on disk: a heightmap (a flat half and a
 * 56° slope) and a two-biome colour map (meadow over one half, desert over the other, a block of a colour no row
 * lists, a few pixels near the meadow's colour) make a stack whose compile gives each biome's ground: slopes over 40°
 * take the rock rule's material in both biomes, flat ground each biome's fallback, the unlisted block the heightmap's
 * own material (counts of columns). The colour report counts each colour's pixels, those taken within the tolerance and
 * the unmatched ones. `importBiomeMap` into a heightmap start's world adds a biome layer placed as the heightmap is,
 * with the same ground; its undo takes the layer out again.
 *
 * The biome brush (`editLayer` op `biome` on the biome layer) changes only the columns within its radius, a sample and
 * the blend's width of its dab (every column of the world counted before and after); its undo gives the ground back.
 * The Rules rail's probe (`GET …/layers/biome`, a fold job) names the biome at a column, the rule that won and why the
 * earlier one did not, and gives the material the compile wrote there.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import type { BiomeDef } from '@thirdlight/project-model';
import { chunkGrid, LAYER_KIND_TABLE, valueMaterial, valueOf, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { readVoxelWorldManifest, RegionWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../support/commands';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORIGIN = 'http://127.0.0.1:8561';
const TOKEN = 'biome-map-token';
const PROJECT = 'biome-map';
const LOAM = 9;
const TURF = 6;
const ROCK = 7;
const SAND = 8;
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

const N = 128;
/** Metres: flat at 4 m for x < 48, then a slope rising 1.5 m a metre (56°) to 124 m. */
const groundM = (i: number): number => (i < 48 ? 4 : 4 + (i - 48) * 1.5);
const RED = 0xff0000;
const BLUE = 0x0000ff;
const GREEN = 0x00ff00;
/** Within the tolerance of red (distance about 13). */
const NEAR_RED = 0xf80808;
const NEAR_PIXELS: ReadonlyArray<readonly [number, number]> = [[40, 40], [41, 40], [60, 20], [70, 30], [80, 10]];
/** Meadow (red) over rows z < 64, desert (blue) over the rest; a 30 m block of green no row lists in the meadow's corner. */
function mapColour(i: number, j: number): number {
  if (i < 30 && j < 30) return GREEN;
  if (NEAR_PIXELS.some(([a, b]) => a === i && b === j)) return NEAR_RED;
  return j < 64 ? RED : BLUE;
}

/** An uncompressed 24-bit BMP of n × n pixels, top row first (a negative height). */
function bmp(name: string, n: number, f: (i: number, j: number) => number): string {
  const row = Math.ceil((n * 3) / 4) * 4;
  const b = Buffer.alloc(54 + row * n);
  b.write('BM', 0, 'latin1');
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(n, 18);
  b.writeInt32LE(-n, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const c = f(i, j);
      b[54 + j * row + i * 3] = c & 255;
      b[54 + j * row + i * 3 + 1] = (c >> 8) & 255;
      b[54 + j * row + i * 3 + 2] = (c >> 16) & 255;
    }
  }
  mkdirSync(join(projectDir, 'maps'), { recursive: true });
  writeFileSync(join(projectDir, 'maps', name), b);
  return `maps/${name}`;
}

function rawImage(name: string, n: number, f: (i: number, j: number) => number): string {
  const px = Buffer.alloc(n * n * 2);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) px.writeUInt16LE(f(i, j), (j * n + i) * 2);
  mkdirSync(join(projectDir, 'maps'), { recursive: true });
  writeFileSync(join(projectDir, 'maps', name), px);
  return `maps/${name}`;
}

const HEIGHTMAP = { image: 'maps/ground.r16', size: [N, N], metresPerPixel: 1, heights: { metresPerUnit: 0.002, offset: 0 }, origin: [0, 0], material: LOAM };
const COLOURS = [
  { colour: '#ff0000', biome: 'meadow' },
  { colour: '#0000FF', biome: 'desert' },
];
const MAP = { image: 'maps/biomes.bmp', colours: COLOURS, tolerance: 16 };

const biome = (biomeId: string, fallback: number): BiomeDef => ({ biomeFormat: 1, biomeId, name: biomeId, colour: '#808080', depthM: 1, rules: [{ material: ROCK, conditions: { slope: { min: 40 } } }], fallback });

/** The top cell's material of every column of a world's grid, by world column (`x,z` in cells). */
async function topMaterials(world: string): Promise<(x: number, z: number) => number> {
  const m = readVoxelWorldManifest(worldDir(world));
  const w = (await RegionWorld.open(join(worldDir(world), 'grid-0'), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint }, m.regions)).world;
  const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return (x, z) => {
    for (let y = 300; y >= -40; y--) {
      const v = valueOf(w.store.voxelAt(x, y, z, rec));
      if (valueMaterial(v) !== 0) return valueMaterial(v);
    }
    return 0;
  };
}

/** The columns of a box (metres, half-open) by their top material: material → count. */
function tally(top: (x: number, z: number) => number, x0: number, x1: number, z0: number, z1: number): Map<number, number> {
  const out = new Map<number, number>();
  for (let x = x0 * 2; x < x1 * 2; x++) for (let z = z0 * 2; z < z1 * 2; z++) out.set(top(x, z), (out.get(top(x, z)) ?? 0) + 1);
  return out;
}
const only = (t: Map<number, number>, material: number): boolean => t.size === 1 && t.has(material);

/** The ground's boxes, each with the material its columns must all take. */
function expectGround(top: (x: number, z: number) => number): void {
  // Meadow: flat turf (its fallback), the slope rock; desert: flat sand, the slope rock; the green block: no biome.
  // Each box keeps the blend's 12 m off its biome's borders: no biome (the green block, past the map's edge) blends as
  // a biome does.
  const boxes: Array<[string, number, number, number, number, number]> = [
    ['meadow flat', 14, 44, 44, 50, TURF],
    ['meadow slope', 52, 114, 14, 50, ROCK],
    ['desert flat', 14, 44, 78, 114, SAND],
    ['desert slope', 52, 114, 78, 114, ROCK],
    ['unlisted block', 12, 18, 12, 18, LOAM],
  ];
  for (const [what, x0, x1, z0, z1, material] of boxes) {
    const t = tally(top, x0, x1, z0, z1);
    expect(only(t, material), `${what}: ${JSON.stringify([...t])}`).toBe(true);
  }
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-biome-map-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8562', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }], exportRoot: join(root, 'exports'), engineRoot: REPO });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Biome map').ok).toBe(true);
  projectDir = backend._test.service.projectDir(PROJECT)!;
  for (const [materialId, id] of [['loam', LOAM], ['turf', TURF], ['rock', ROCK], ['sand', SAND]] as const) {
    const r = await cmd('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'terrain' } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  for (const b of [biome('meadow', TURF), biome('desert', SAND)]) expect((await cmd('setBiome', { biome: b })).status).toBe(200);
  rawImage('ground.r16', N, (i) => Math.round(groundM(i) / 0.002));
  bmp('biomes.bmp', N, mapColour);
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('one import makes a world', () => {
  it("a heightmap and a two-biome map make a stack whose slopes over 40° take the rock rule's material; the colours are reported", async () => {
    const made = await voxel('createVoxelWorld', { world: 'vale', start: { kind: 'layers', heightmap: HEIGHTMAP, biomes: MAP } });
    expect(made.status, JSON.stringify(made.json).slice(0, 400)).toBe(200);
    const report = made.json['biomeMap'] as { colours: Array<{ colour: string; biome: string; pixels: number; near: number }>; unmatched: { pixels: number; colours: Array<{ colour: string; pixels: number }> }; samples: number };
    const red = [...Array(N * N).keys()].filter((k) => mapColour(k % N, Math.floor(k / N)) === RED).length;
    const blue = [...Array(N * N).keys()].filter((k) => mapColour(k % N, Math.floor(k / N)) === BLUE).length;
    expect(report.colours).toEqual([
      { colour: '#ff0000', biome: 'meadow', pixels: red, near: NEAR_PIXELS.length },
      { colour: '#0000ff', biome: 'desert', pixels: blue, near: 0 },
    ]);
    expect(report.unmatched).toEqual({ pixels: 30 * 30, colours: [{ colour: '#00ff00', pixels: 30 * 30 }] });
    // A 1 m sample a pixel: every pixel but the unmatched block holds a biome.
    expect(report.samples).toBe(N * N - 30 * 30);

    const m = readVoxelWorldManifest(worldDir('vale'));
    expect(m.layers!.map((l) => l.kind)).toEqual(['base', 'heightmap', 'biome', 'sculpt', 'paint', 'props']);
    expect(m.layers![2]!.settings).toEqual({ blend: { widthM: 12, jitterM: 3, seed: 0 }, biomes: [{ id: 1, biome: 'meadow' }, { id: 2, biome: 'desert' }], nextBiome: 3 });
    const settled = await backend._test.voxelWorlds.layers.settled(PROJECT, 'vale');
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expectGround(await topMaterials('vale'));
  }, 120_000);

  it('a biome map imported into a heightmap world adds a biome layer placed as the heightmap is; its undo takes it out', async () => {
    expect((await voxel('createVoxelWorld', { world: 'dale', start: { kind: 'heightmap', ...HEIGHTMAP } })).status).toBe(200);
    // A biome the project lacks, and a colour named twice, are refused before anything is written.
    const unknown = await voxel('importBiomeMap', { world: 'dale', ...MAP, colours: [{ colour: '#ff0000', biome: 'tundra' }] });
    expect((unknown.json['error'] as { code: string }).code).toBe('biome_not_found');
    const twice = await voxel('importBiomeMap', { world: 'dale', ...MAP, colours: [...COLOURS, { colour: '#FF0000', biome: 'desert' }] });
    expect((twice.json['error'] as { code: string }).code).toBe('invalid_request');
    const before = readVoxelWorldManifest(worldDir('dale')).layers!;

    // No placement given: the heightmap layer's metres a pixel and origin.
    const imported = await voxel('importBiomeMap', { world: 'dale', ...MAP });
    expect(imported.status, JSON.stringify(imported.json).slice(0, 400)).toBe(200);
    expect((imported.json['biomeMap'] as { samples: number }).samples).toBe(N * N - 30 * 30);
    const m = readVoxelWorldManifest(worldDir('dale'));
    expect(m.layers!.map((l) => l.kind)).toEqual(['base', 'heightmap', 'biome', 'sculpt', 'paint', 'props']);
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'dale');
    expectGround(await topMaterials('dale'));

    const undone = await lineStep('undo');
    expect(undone.status, JSON.stringify(undone.json).slice(0, 300)).toBe(200);
    expect(readVoxelWorldManifest(worldDir('dale')).layers!.map((l) => l.id)).toEqual(before.map((l) => l.id));
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'dale');
    // The heightmap's own ground again: no biome paints the slope.
    expect(only(tally(await topMaterials('dale'), 52, 114, 14, 50), LOAM)).toBe(true);
  }, 120_000);
});

/** Every column's top material of a world, `x · 2N + z` (cells). */
async function allTops(world: string): Promise<Uint16Array> {
  const top = await topMaterials(world);
  const out = new Uint16Array(4 * N * N);
  for (let x = 0; x < 2 * N; x++) for (let z = 0; z < 2 * N; z++) out[x * 2 * N + z] = top(x, z);
  return out;
}

const probeAt = async (world: string, x: number, z: number): Promise<{ status: number; json: Record<string, unknown> }> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/voxels/${world}/layers/biome?x=${x}&z=${z}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  return { status: r.status, json: (await r.json()) as Record<string, unknown> };
};

describe('the biome brush and the Rules rail\'s probe', () => {
  it('names the biome at a column, the rule that won and why the earlier did not; the compile wrote its material', async () => {
    expect((await voxel('createVoxelWorld', { world: 'moor', start: { kind: 'layers', heightmap: HEIGHTMAP, biomes: MAP } })).status).toBe(200);
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'moor');
    const top = await topMaterials('moor');
    type Probe = { layer: number; own: string | null; biome: string | null; probe: { won: number | null; material: number; rules: Array<{ index: number; material: number; why: string | null }> } };
    // The meadow's slope (80 m, 30 m): the rock rule won.
    const slope = await probeAt('moor', 160, 60);
    expect(slope.status, JSON.stringify(slope.json).slice(0, 300)).toBe(200);
    const s = slope.json as unknown as Probe;
    expect([s.layer, s.own, s.biome, s.probe.won, s.probe.material]).toEqual([2, 'meadow', 'meadow', 0, ROCK]);
    expect(s.probe.rules).toEqual([expect.objectContaining({ index: 0, material: ROCK, why: null })]);
    expect(top(160, 60)).toBe(ROCK);
    // The meadow's flat (30 m, 45 m): the rock rule fails on its slope, the fallback gives turf.
    const flat = (await probeAt('moor', 60, 90)).json as unknown as Probe;
    expect([flat.biome, flat.probe.won, flat.probe.material]).toEqual(['meadow', -1, TURF]);
    expect(flat.probe.rules.map((r) => r.why)).toEqual(['slope']);
    expect(top(60, 90)).toBe(TURF);
    // The unlisted block (10 m, 10 m): no biome, the layer passes.
    const none = (await probeAt('moor', 20, 20)).json as unknown as Probe;
    expect([none.own, none.biome, none.probe.won, none.probe.material]).toEqual([null, null, null, 0]);
    expect(top(20, 20)).toBe(LOAM);
    expect((await probeAt('moor', 20, 20.5)).status).toBe(400);
  }, 120_000);

  it('paints a biome into the layer\'s map: only the columns within its radius and the blend\'s width change; undo gives them back', async () => {
    const before = await allTops('moor');
    const biomeLayer = readVoxelWorldManifest(worldDir('moor')).layers!.find((l) => l.kind === 'biome')!;
    const layer = biomeLayer.id;
    // 20 m: its middle lies past the blend's width (12 m) from the meadow round it, all desert.
    const RADIUS = 40;
    const stroke = (biome: number) => ({ world: 'moor', command: { v: 1, world: 'moor', layer, op: 'biome', biome, dabs: [70, 100], radius: RADIUS, rim: 0 } });
    // An id the layer's table lacks is refused; the table takes a biome by setVoxelLayer (one it holds: no change).
    expect(((await voxel('editLayer', stroke(5))).json['error'] as { code: string }).code).toBe('biome_not_found');
    expect(((await voxel('setVoxelLayer', { world: 'moor', layer, biomes: ['desert'] })).json['error'] as { code: string }).code).toBe('no_change');

    const painted = await voxel('editLayer', stroke(2));
    expect(painted.status, JSON.stringify(painted.json).slice(0, 300)).toBe(200);
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'moor');
    const after = await allTops('moor');
    // A sample (2 cells) changes where the dab covers half of it; a column takes another biome within the blend's width of a changed sample.
    const bound = RADIUS + 2 * Math.SQRT2 + LAYER_KIND_TABLE.biome.sourceReach(biomeLayer.settings);
    let changed = 0;
    let outside = 0;
    for (let x = 0; x < 2 * N; x++) {
      for (let z = 0; z < 2 * N; z++) {
        if (before[x * 2 * N + z] === after[x * 2 * N + z]) continue;
        changed++;
        if (Math.hypot(x + 0.5 - 70, z + 0.5 - 100) > bound) outside++;
      }
    }
    // The disc's middle, flat meadow, all desert's sand: the columns within the radius less the blend's width.
    const core = RADIUS - LAYER_KIND_TABLE.biome.sourceReach(biomeLayer.settings) - 2;
    let sand = 0;
    let coreColumns = 0;
    for (let x = 70 - core; x <= 70 + core; x++) {
      for (let z = 100 - core; z <= 100 + core; z++) {
        if (Math.hypot(x + 0.5 - 70, z + 0.5 - 100) > core) continue;
        coreColumns++;
        if (after[x * 2 * N + z] === SAND) sand++;
      }
    }
    expect(sand).toBe(coreColumns);
    expect(changed).toBeGreaterThanOrEqual(coreColumns);
    expect(outside).toBe(0);
    expect(after[70 * 2 * N + 100]).toBe(SAND);
    const probe = (await probeAt('moor', 70, 100)).json as { biome: string; probe: { material: number } };
    expect([probe.biome, probe.probe.material]).toEqual(['desert', SAND]);

    const undone = await lineStep('undo');
    expect(undone.status, JSON.stringify(undone.json).slice(0, 300)).toBe(200);
    await backend._test.voxelWorlds.layers.settled(PROJECT, 'moor');
    const back = await allTops('moor');
    expect(back.every((v, i) => v === before[i])).toBe(true);
  }, 180_000);
});
