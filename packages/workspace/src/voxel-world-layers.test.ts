/**
 * A world's layer stack on disk, real files: the manifest's `layers` and
 * `nextLayer` (round trip byte for byte, a world without them written as
 * before, each refusal named), a sculpt layer's two stores (canonical bytes
 * in any write order, a foreign value in the dug store and a cell in both
 * refused on write and on read), column grid files (zstd at rest, a listed
 * file missing is damage), `compiled.json` and a cache's keys, and a voxel
 * stroke naming a layer (hand edits land only on manual layers).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, LAYER_DUG_VALUE, readValue, recordValue, SHAPE_FULL, VOXEL_ROLE, type PaletteStore, type VoxelRecord } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { RegionWorld, zstdDecompress } from './voxel-world-files';
import { manifestBytes, parseVoxelWorldManifest, readVoxelWorldManifest, worldOptions, writeVoxelWorld, VOXEL_WORLD_MANIFEST, type VoxelWorldManifest } from './voxel-world-manifest';
import { layerFolder } from './voxel-world-layers';
import { openSculptLayer, readColumnGridFile, readCompiledKeys, readLayerCacheKeys, writeColumnGridFile, writeCompiledKeys, writeLayerCacheKeys, writeSculptLayer, layerCacheDir } from './voxel-layer-files';
import { VoxelWorlds } from './voxel-worlds';

const grid = chunkGrid(32);
const WORLD_ID = 'a0112233445566778899aabbccddeeff';
const root = join(tmpdir(), `tl-voxel-layers-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);

function ground(): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = -8; x < 8; x++) for (let z = -8; z < 8; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, readValue(ROCK, r));
  return s;
}

/** A project folder with one world (no stack). */
function newWorld(): { projectDir: string; worldDir: string } {
  const projectDir = join(root, `p${++n}`);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, ground());
  return { projectDir, worldDir };
}

const STACK = [
  { id: 0, kind: 'base', name: 'Base', on: true, files: ['r.0.0.0.vxr'], settings: {} },
  { id: 3, kind: 'height', name: 'Hills', on: true, files: ['c.0.0.vxc'], mask: { on: false, files: [] }, settings: {} },
  { id: 4, kind: 'sculpt', name: 'Hand edits', on: true, files: ['d.0.0.0.vxr', 'r.0.0.0.vxr'], settings: {} },
  { id: 5, kind: 'paint', name: 'Hand paint', on: false, files: [], settings: { depthM: 1.5 } },
  { id: 6, kind: 'heightmap', name: 'Import', on: true, files: [], settings: { image: 'maps/h.png', digest: 'e'.repeat(64), metresPerPixel: 2, origin: [0, -10], heights: { black: -4, white: 60 }, material: 2, bottom: -20 } },
  { id: 7, kind: 'biome', name: 'Biomes', on: true, files: ['c.-1.0.vxc'], settings: { blend: { widthM: 12, jitterM: 3, seed: 7 }, biomes: [{ id: 1, biome: 'meadow' }, { id: 4, biome: 'rock-face' }], nextBiome: 5 } },
  { id: 8, kind: 'props', name: 'Props', on: true, files: [], settings: {} },
];

function withStack(m: VoxelWorldManifest, layers: unknown, nextLayer: unknown = 9): Record<string, unknown> {
  return { ...JSON.parse(new TextDecoder().decode(manifestBytes(m))), layers, nextLayer };
}

describe('the manifest lists the layer stack (L1)', () => {
  it('reads and writes a stack byte for byte, and a world without one as before', () => {
    const { worldDir } = newWorld();
    const before = readFileSync(join(worldDir, VOXEL_WORLD_MANIFEST));
    const m = readVoxelWorldManifest(worldDir);
    expect(m.layers).toBeUndefined();
    expect(Buffer.from(manifestBytes(m))).toEqual(before);
    const layered = parseVoxelWorldManifest(withStack(m, STACK));
    expect(layered.layers?.map((l) => l.id)).toEqual([0, 3, 4, 5, 6, 7, 8]);
    expect(layered.nextLayer).toBe(9);
    const bytes = manifestBytes(layered);
    const text = new TextDecoder().decode(bytes);
    expect(text.indexOf('"layers"')).toBeGreaterThan(text.indexOf('"regions"'));
    expect(text.indexOf('"nextLayer"')).toBeLessThan(text.indexOf('"grids"'));
    expect(manifestBytes(parseVoxelWorldManifest(JSON.parse(text)))).toEqual(bytes);
    // Fields given in another order are written in the one order.
    const shuffled = STACK.map((l) => Object.fromEntries(Object.entries(l).reverse()));
    expect(manifestBytes(parseVoxelWorldManifest(withStack(m, shuffled)))).toEqual(bytes);
  });

  it('refuses a stack that breaks its rules, by name', () => {
    const { worldDir } = newWorld();
    const m = readVoxelWorldManifest(worldDir);
    const bad = (layers: unknown, next: unknown, msg: RegExp): void => {
      expect(() => parseVoxelWorldManifest(withStack(m, layers, next))).toThrow(msg);
    };
    const [base, height, sculpt, paint, , , props] = STACK as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, unknown, unknown, Record<string, unknown>];
    expect(() => parseVoxelWorldManifest({ ...JSON.parse(new TextDecoder().decode(manifestBytes(m))), layers: [base] })).toThrow(/layers and nextLayer come together/);
    bad([], 1, /the base first/);
    bad([height, base], 9, /the base layer is first/);
    bad([base, props, height], 9, /the props row is last/);
    bad([base, height, { ...height }], 9, /listed twice/);
    bad([base, height], 3, /not below nextLayer/);
    bad([{ ...base, id: 2 }], 9, /base layer's id is 0/);
    bad([base, { ...sculpt, mask: { on: true, files: [] } }], 9, /a sculpt layer has no mask/);
    bad([base, { ...height, kind: 'melt' }], 9, /not a layer kind/);
    bad([base, { ...paint, settings: {} }], 9, /depthM is missing/);
    bad([base, { ...height, files: ['m.0.0.vxc'] }], 9, /column grids/);
    bad([base, { ...sculpt, files: ['r.0.0.0.vxr', 'd.0.0.0.vxr'] }], 9, /sorted list/);
    bad([base, { ...height, settings: { depthM: 1 } }], 9, /unknown field depthM/);
    bad([base, { ...height, name: ' ' }], 9, /not blank/);
  });
});

describe("a sculpt layer's two stores (L2, L3)", () => {
  const sculptOnly = (m: VoxelWorldManifest, files: string[]): VoxelWorldManifest => parseVoxelWorldManifest(withStack(m, [STACK[0], { ...STACK[2], files }], 5));

  it('writes and opens both stores, canonical in any write order', async () => {
    const { worldDir } = newWorld();
    let m = sculptOnly(readVoxelWorldManifest(worldDir), []);
    const cells = createWorldStore(grid);
    const dug = createWorldStore(grid);
    for (let x = 0; x < 40; x++) cells.setVoxel(x, 5, 3, readValue(ROCK, r));
    for (let x = 0; x < 64; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 32; y++) dug.setVoxel(x, y, z, readValue(LAYER_DUG_VALUE, r));
    for (let x = 0; x < 64; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 32; y++) if (x < 40 && y === 5 && z === 3) dug.setVoxel(x, y, z, readValue(0, r));
    const files = writeSculptLayer(worldDir, m, 4, cells, dug);
    expect(files).toEqual(['d.0.0.0.vxr', 'r.0.0.0.vxr']);
    m = sculptOnly(m, files);
    const opened = await openSculptLayer(worldDir, m, 4);
    expect(opened.cells.store.voxelAt(10, 5, 3, r).material).toBe(2);
    expect(opened.dug.store.voxelAt(50, 5, 3, r).material).toBe(LAYER_DUG_VALUE & 0xfff);
    // The same cells written in the other order give the same bytes.
    const other = newWorld();
    const cells2 = createWorldStore(grid);
    for (let x = 39; x >= 0; x--) cells2.setVoxel(x, 5, 3, readValue(ROCK, r));
    const dir2 = join(other.worldDir, layerFolder(4));
    RegionWorld.create(dir2, worldOptions(m), cells2);
    expect(readFileSync(join(dir2, 'r.0.0.0.vxr'))).toEqual(readFileSync(join(worldDir, layerFolder(4), 'r.0.0.0.vxr')));
  });

  it('refuses a foreign value in the dug store and a cell in both, on write and on read', async () => {
    const { worldDir } = newWorld();
    const m0 = readVoxelWorldManifest(worldDir);
    const cells = createWorldStore(grid);
    const dug = createWorldStore(grid);
    cells.setVoxel(1, 1, 1, readValue(ROCK, r));
    dug.setVoxel(2, 1, 1, readValue(ROCK, r));
    expect(() => writeSculptLayer(worldDir, sculptOnly(m0, []), 4, cells, dug)).toThrow(/dug store: chunk 0,0,0: value \d+ is not a dug cell/);
    const both = createWorldStore(grid);
    both.setVoxel(1, 1, 1, readValue(LAYER_DUG_VALUE, r));
    expect(() => writeSculptLayer(worldDir, sculptOnly(m0, []), 4, cells, both)).toThrow(/written in both/);
    // Files written behind the store layer's back are refused when read.
    const dir = join(worldDir, layerFolder(4));
    RegionWorld.create(dir, { ...worldOptions(m0), prefix: 'd' }, dug);
    RegionWorld.create(dir, worldOptions(m0), cells);
    await expect(openSculptLayer(worldDir, sculptOnly(m0, ['d.0.0.0.vxr', 'r.0.0.0.vxr']), 4)).rejects.toThrow(/not a dug cell/);
    RegionWorld.create(join(worldDir, layerFolder(9)), { ...worldOptions(m0), prefix: 'd' }, both);
    rmSync(join(dir, 'd.0.0.0.vxr'));
    writeFileSync(join(dir, 'd.0.0.0.vxr'), readFileSync(join(worldDir, layerFolder(9), 'd.0.0.0.vxr')));
    await expect(openSculptLayer(worldDir, sculptOnly(m0, ['d.0.0.0.vxr', 'r.0.0.0.vxr']), 4)).rejects.toThrow(/written in both/);
  });

  it('reads a listed file that is missing as damage, never air', async () => {
    const { worldDir } = newWorld();
    const opened = await openSculptLayer(worldDir, sculptOnly(readVoxelWorldManifest(worldDir), ['r.0.0.0.vxr']), 4);
    expect([...opened.cells.damagedRegions.keys()]).toEqual(['r.0.0.0.vxr']);
  });
});

describe('column grid files (L4, L5)', () => {
  it('write zstd at rest, read back exactly, remove a grid of defaults; a listed file missing throws', () => {
    const { worldDir } = newWorld();
    const m = parseVoxelWorldManifest(withStack(readVoxelWorldManifest(worldDir), [STACK[0], STACK[1]], 4));
    const n2 = 32 * 32;
    const delta = new Int16Array(n2).map((_, i) => (i % 9) - 4);
    const tile = { kind: 'samples' as const, channels: [delta, new Int32Array(n2), new Uint8Array(n2).fill(200)] };
    mkdirSync(join(worldDir, layerFolder(3)), { recursive: true });
    const w = writeColumnGridFile(worldDir, m, 3, 'c', 0, 0, [{ tx: 2, tz: 5, tile }], null);
    expect(w).toMatchObject({ name: 'c.0.0.vxc', listed: true });
    const g = readColumnGridFile(worldDir, m, 3, 'c.0.0.vxc')!;
    expect(g.header.compressed).toBe(true);
    expect(g.tile(2, 5, zstdDecompress)).toEqual(tile);
    expect(readColumnGridFile(worldDir, m, 3, 'c.1.0.vxc')).toBeNull();
    const gone = writeColumnGridFile(worldDir, m, 3, 'c', 0, 0, [{ tx: 2, tz: 5, tile: { kind: 'uniform', values: [0, 0, 0] } }], w.hash);
    expect(gone.listed).toBe(false);
    expect(existsSync(join(worldDir, layerFolder(3), 'c.0.0.vxc'))).toBe(false);
    expect(() => readColumnGridFile(worldDir, m, 3, 'c.0.0.vxc')).toThrow(/ENOENT/);
  });
});

describe('compiled keys and cache keys (L6, L7)', () => {
  it('round trip, absent compiled.json reads as base, a broken cache key file is a miss', () => {
    const { projectDir, worldDir } = newWorld();
    expect(readCompiledKeys(worldDir)).toBeNull();
    const keys = new Map([['r.0.0.0.vxr', 'f'.repeat(64)]]);
    writeCompiledKeys(worldDir, keys, null);
    expect(readCompiledKeys(worldDir)).toEqual(keys);
    expect(readLayerCacheKeys(projectDir, 'w', 3)).toBeNull();
    writeLayerCacheKeys(projectDir, 'w', 3, keys);
    writeLayerCacheKeys(projectDir, 'w', 3, keys);
    expect(readLayerCacheKeys(projectDir, 'w', 3)).toEqual(keys);
    writeFileSync(join(layerCacheDir(projectDir, 'w', 3), 'keys.json'), '{"format":1,"regions":{"r.0.0.0.vxr":"no"}}');
    expect(readLayerCacheKeys(projectDir, 'w', 3)).toBeNull();
  });
});

describe('a voxel stroke naming a layer (command v8)', () => {
  const dig = (layer?: number): unknown => ({ v: 8, grid: 0, kind: 'dig', cells: [0, 1, 0], ...(layer !== undefined ? { layer } : {}) });

  it('lands on the world grid as before with no layer, and is refused on a generated or unknown layer', async () => {
    const { projectDir } = newWorld();
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    const send = (command: unknown) => worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command } });
    const base = await send(dig(0));
    expect(base.ok ? null : base.error.code).toBe('layer_not_manual');
    const unknown = await send(dig(7));
    expect(unknown.ok ? null : unknown.error.code).toBe('layer_not_found');
    expect((await send(dig())).ok).toBe(true);
  });

  it("on a layered world: generated layers refused layer_not_manual, a height layer layer_wrong_kind, the world grid never written by a stroke", async () => {
    const { projectDir, worldDir } = newWorld();
    // A stamp layer (a kind the compile does not fold yet) under the props row: a stroke reading through it is refused.
    const stamp = { id: 9, kind: 'stamp', name: 'Stamps', on: true, files: [], settings: {} };
    const m = parseVoxelWorldManifest(withStack(readVoxelWorldManifest(worldDir), [...STACK.slice(0, -1), stamp, STACK.at(-1)], 10));
    writeFileSync(join(worldDir, VOXEL_WORLD_MANIFEST), manifestBytes(m));
    const before = readFileSync(join(worldDir, 'grid-0', 'r.0.0.0.vxr'));
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    const code = async (layer?: number): Promise<string | null> => {
      const out = await worlds.command('p', { op: 'editVoxels', projectId: 'p', args: { world: 'w', command: dig(layer) } });
      return out.ok ? null : out.error.code;
    };
    expect(await code(0)).toBe('layer_not_manual');
    expect(await code(6)).toBe('layer_not_manual');
    expect(await code(7)).toBe('layer_not_manual');
    expect(await code(8)).toBe('layer_not_manual');
    expect(await code(3)).toBe('layer_wrong_kind');
    expect(await code(5)).toBe('layer_wrong_kind');
    expect(await code(4)).toBe('layer_not_built');
    expect(await code()).toBe('layer_not_built');
    expect(await code(99)).toBe('layer_not_found');
    expect(readFileSync(join(worldDir, 'grid-0', 'r.0.0.0.vxr'))).toEqual(before);
  });
});

describe('a layer added (addVoxelLayer)', () => {
  it('makes a world a stack with its Hand edits layers, undoes to it without the layer, redoes; nothing compiles', async () => {
    const { projectDir, worldDir } = newWorld();
    const grid0 = readFileSync(join(worldDir, 'grid-0', 'r.0.0.0.vxr'));
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    const add = (args: Record<string, unknown>) => worlds.command('p', { op: 'addVoxelLayer', projectId: 'p', args: { world: 'w', ...args } });
    expect((await add({ kind: 'heightmap' })).ok ? null : 'refused').toBe('refused');
    const out = await add({ kind: 'paint', name: 'Paths' });
    expect(out.ok, JSON.stringify(out)).toBe(true);
    const kinds = (): string[] => readVoxelWorldManifest(worldDir).layers!.map((l) => `${l.kind}:${l.name}`);
    expect(kinds()).toEqual(['base:Base', 'sculpt:Hand edits', 'paint:Hand paint', 'paint:Paths', 'props:Props']);
    expect(readVoxelWorldManifest(worldDir).nextLayer).toBe(5);
    // Under a named layer; under the base refused.
    const under = await add({ kind: 'sculpt', name: 'Caves', below: 1 });
    expect(under.ok, JSON.stringify(under)).toBe(true);
    expect(kinds()).toEqual(['base:Base', 'sculpt:Caves', 'sculpt:Hand edits', 'paint:Hand paint', 'paint:Paths', 'props:Props']);
    const below0 = await add({ kind: 'sculpt', below: 0 });
    expect(below0.ok ? null : below0.error.code).toBe('invalid_args');
    // Undo takes the layers out again, newest first; the world stays a stack. Redo adds them back, ids kept.
    const stroke = (o: typeof out): number => (o.ok ? o.stroke : -1);
    expect((await worlds.step('p', 'w', 'undo', stroke(under), null)).ok).toBe(true);
    expect((await worlds.step('p', 'w', 'undo', stroke(out), null)).ok).toBe(true);
    expect(kinds()).toEqual(['base:Base', 'sculpt:Hand edits', 'paint:Hand paint', 'props:Props']);
    expect(readVoxelWorldManifest(worldDir).nextLayer).toBe(6);
    expect((await worlds.step('p', 'w', 'redo', stroke(out), null)).ok).toBe(true);
    expect(readVoxelWorldManifest(worldDir).layers!.map((l) => l.id)).toEqual([0, 1, 2, 4, 3]);
    // setVoxelLayer: the props row switched off (the editor's info lists no overlay), a layer renamed, undone in turn;
    // the base stays on; a switch that changes nothing is refused.
    const set = (args: Record<string, unknown>) => worlds.command('p', { op: 'setVoxelLayer', projectId: 'p', args: { world: 'w', ...args } });
    const off = await set({ layer: 3, on: false });
    expect(off.ok, JSON.stringify(off)).toBe(true);
    expect(readVoxelWorldManifest(worldDir).layers!.find((l) => l.kind === 'props')!.on).toBe(false);
    const renamed = await set({ layer: 4, name: 'Trails', on: false });
    expect(renamed.ok, JSON.stringify(renamed)).toBe(true);
    expect(kinds()).toEqual(['base:Base', 'sculpt:Hand edits', 'paint:Hand paint', 'paint:Trails', 'props:Props']);
    expect((await set({ layer: 0, on: false })).ok ? null : 'refused').toBe('refused');
    const same = await set({ layer: 4, name: 'Trails' });
    expect(same.ok ? null : same.error.code).toBe('no_change');
    expect((await worlds.step('p', 'w', 'undo', stroke(renamed), null)).ok).toBe(true);
    expect((await worlds.step('p', 'w', 'undo', stroke(off), null)).ok).toBe(true);
    expect(readVoxelWorldManifest(worldDir).layers!.map((l) => `${l.name}:${l.on}`)).toEqual(['Base:true', 'Hand edits:true', 'Hand paint:true', 'Paths:true', 'Props:true']);
    // No compiled cell moved: the grid's bytes as they were, every key current, nothing queued.
    expect(readFileSync(join(worldDir, 'grid-0', 'r.0.0.0.vxr'))).toEqual(grid0);
    const settled = await worlds.layers.settled('p', 'w');
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    expect(settled!.stats?.columns ?? 0).toBe(0);
    const reopened = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    const again = await reopened.layers.settled('p', 'w');
    expect(again!.stats?.columns ?? 0).toBe(0);
  });
});
