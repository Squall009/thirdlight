/**
 * A biome layer compiled on real files: the world's compile equals the fold
 * with the project's biomes, and a biome's rule change queues only the
 * region columns whose biome grids in reach list it in their headers
 * (counts), leaving the rest's keys and files as they were. A rule change with the camera over the world writes the
 * chunk columns within 64 m of it first.
 */
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BIOME_GRID, chunkGrid, createWorldStore, encodeColumnGrid, readValue, recordValue, SHAPE_FULL, VOXEL_ROLE, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import type { BiomeDef } from '@thirdlight/project-model';
import { afterAll, describe, expect, it } from 'vitest';
import { zstdCompress } from './voxel-world-files';
import { manifestBytes, parseVoxelWorldManifest, readVoxelWorldManifest, writeVoxelWorld, VOXEL_WORLD_MANIFEST } from './voxel-world-manifest';
import { layerBiomesOf, layerFolder } from './voxel-world-layers';
import { foldLayerColumn } from './voxel-layer-column';
import { LAYER_COMPILE_RING } from './voxel-layer-runner';
import { VoxelWorlds } from './voxel-worlds';

const grid = chunkGrid(32);
const WORLD_ID = 'b0112233445566778899aabbccddeeff';
const root = join(tmpdir(), `tl-layer-biome-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const r: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
/** Four region columns in x (64 chunk columns), two chunk columns deep in z, 8 cells of rock. */
const COLS_X = 64;
const COLS_Z = 2;
const SIDE = 16;

const biome = (biomeId: string, fallback: number, rules: BiomeDef['rules'] = []): BiomeDef => ({ biomeFormat: 1, biomeId, name: biomeId, colour: '#808080', depthM: 1, rules, fallback });

/** Biome 1 (meadow) over region column 0, biome 2 (dunes) over region column 3; nothing between. */
function biomeWorld(): { projectDir: string; worldDir: string } {
  const projectDir = join(root, 'p');
  rmSync(projectDir, { recursive: true, force: true });
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  for (let x = 0; x < COLS_X * 32; x++) for (let z = 0; z < COLS_Z * 32; z++) for (let y = 0; y < 8; y++) s.setVoxel(x, y, z, readValue(ROCK, r));
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const m = readVoxelWorldManifest(worldDir);
  mkdirSync(join(worldDir, layerFolder(0)), { recursive: true });
  for (const f of m.regions) copyFileSync(join(worldDir, 'grid-0', f), join(worldDir, layerFolder(0), f));
  mkdirSync(join(worldDir, layerFolder(1)), { recursive: true });
  const tiles = Array.from({ length: SIDE * COLS_Z }, (_, i) => [i % SIDE, Math.floor(i / SIDE)] as const);
  for (const [rx, id] of [[0, 1], [3, 2]] as const) {
    const bytes = encodeColumnGrid({ worldId: hexToBytes(WORLD_ID), layerId: 1, rx, rz: 0, edge: 32, footprint: 512, form: BIOME_GRID }, tiles.map(([tx, tz]) => ({ tx, tz, tile: { kind: 'uniform' as const, values: [id] } })), zstdCompress)!;
    writeFileSync(join(worldDir, layerFolder(1), `c.${rx}.0.vxc`), bytes);
  }
  const layers = [
    { id: 0, kind: 'base', name: 'Base', on: true, files: [...m.regions], settings: {} },
    { id: 1, kind: 'biome', name: 'Biomes', on: true, files: ['c.0.0.vxc', 'c.3.0.vxc'], settings: { blend: { widthM: 12, jitterM: 3, seed: 4 }, biomes: [{ id: 1, biome: 'meadow' }, { id: 2, biome: 'dunes' }], nextBiome: 3 } },
  ];
  writeFileSync(join(worldDir, VOXEL_WORLD_MANIFEST), manifestBytes(parseVoxelWorldManifest({ ...JSON.parse(new TextDecoder().decode(manifestBytes(m))), layers, nextLayer: 2 })));
  return { projectDir, worldDir };
}

/** Every chunk column folded from scratch with `content`'s biomes against the compiled files: the cells that differ. */
function differs(worldDir: string, content: unknown): number {
  const m = readVoxelWorldManifest(worldDir);
  let cells = 0;
  for (let cx = 0; cx < COLS_X; cx++) {
    for (let cz = 0; cz < COLS_Z; cz++) {
      const rx = Math.floor(cx / SIDE);
      cells += foldLayerColumn({ kind: 'column', worldDir, world: { worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint }, layers: m.layers!, compiled: m.regions.filter((f) => f.startsWith(`r.${rx}.`)), cx, cz, biomes: layerBiomesOf(content) }).cells;
    }
  }
  return cells;
}

describe('a biome layer compiled', () => {
  it("paints each biome's ground, and a biome's change recompiles only the regions whose grids in reach hold it", async () => {
    const { projectDir, worldDir } = biomeWorld();
    const content = { biomes: [biome('dunes', 9), biome('meadow', 11)] };
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), content: () => content });
    const first = await worlds.layers.settled('p', 'w');
    // The opened world had no keys: all four region columns compiled (every chunk column of each).
    expect(first?.stats?.columns).toBe(4 * SIDE * SIDE);
    expect(differs(worldDir, content)).toBe(0);
    const files = readVoxelWorldManifest(worldDir).regions;
    const bytesOf = (rx: number): Buffer[] => files.filter((f) => f.startsWith(`r.${rx}.`)).map((f) => readFileSync(join(worldDir, 'grid-0', f)));
    const before = [0, 1, 2, 3].map(bytesOf);
    const baseOf = (rx: number): Buffer[] => files.filter((f) => f.startsWith(`r.${rx}.`)).map((f) => readFileSync(join(worldDir, layerFolder(0), f)));
    // Each biome painted its region's ground: the compiled files are not the base's.
    expect(before[0]).not.toEqual(baseOf(0));
    expect(before[3]).not.toEqual(baseOf(3));

    // A biome named by no layer, and a change that changes nothing a fold reads: nothing is queued.
    expect(await worlds.layers.biomesChanged('p', ['forest'])).toBe(0);
    expect(await worlds.layers.biomesChanged('p', ['dunes'])).toBe(0);

    // Dunes' rules change: region 3 (its grid) and region 2 (its grid within the compile's reach) compile again.
    content.biomes[0] = biome('dunes', 12, [{ material: 13, conditions: { height: { min: 100 } } }]);
    expect(await worlds.layers.biomesChanged('p', ['dunes'])).toBe(2);
    const second = await worlds.layers.settled('p', 'w');
    expect((second?.stats?.columns ?? 0) - (first?.stats?.columns ?? 0)).toBe(2 * SIDE * SIDE);
    expect(differs(worldDir, content)).toBe(0);
    expect(bytesOf(0)).toEqual(before[0]);
    expect(bytesOf(1)).toEqual(before[1]);
    expect(bytesOf(3)).not.toEqual(before[3]);

    // A world opened again finds every key current; a biome deleted passes: its region compiles back to the base's rock.
    const again = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), content: () => content });
    expect((await again.layers.settled('p', 'w'))?.stats?.columns ?? 0).toBe(0);
    content.biomes.splice(0, 1);
    expect(await again.layers.biomesChanged('p', ['dunes'])).toBe(2);
    await again.layers.settled('p', 'w');
    expect(differs(worldDir, content)).toBe(0);
    expect(bytesOf(3)).toEqual(baseOf(3));
  });

  it('writes the chunk columns within 64 m of the camera first after a rule change', async () => {
    const { projectDir } = biomeWorld();
    const content = { biomes: [biome('dunes', 9), biome('meadow', 11)] };
    const batches: Array<ReadonlyArray<readonly [number, number, number]>> = [];
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), content: () => content, onLayersCompiled: (_p, c) => void batches.push(c.chunks) });
    await worlds.layers.settled('p', 'w');
    batches.length = 0;
    // The camera over dunes' region, away from its edges (chunk column 56, 1); a chunk column is 16 m.
    await worlds.layers.focus('p', 'w', [56 * 32 + 5, 1 * 32 + 5]);
    content.biomes[0] = biome('dunes', 12, [{ material: 13, conditions: { slope: { max: 30 } } }]);
    expect(await worlds.layers.biomesChanged('p', ['dunes'])).toBe(2);
    const settled = (await worlds.layers.settled('p', 'w'))!;
    expect(LAYER_COMPILE_RING * 16).toBe(64);
    const ring = (c: readonly [number, number, number]): number => Math.max(Math.abs(c[0] - 56), Math.abs(c[2] - 1));
    const first = new Set(batches[0]!.map((c) => `${c[0]},${c[2]}`));
    // Every chunk column of the ring (9 × 2: the world is two deep) and nothing farther; later batches none of it.
    expect(first.size).toBe((2 * LAYER_COMPILE_RING + 1) * COLS_Z);
    expect(batches[0]!.every((c) => ring(c) <= LAYER_COMPILE_RING)).toBe(true);
    expect(batches.slice(1).every((b) => b.every((c) => ring(c) > LAYER_COMPILE_RING))).toBe(true);
    expect(settled.pending).toEqual({ columns: 0, regions: 0 });
  });
});
