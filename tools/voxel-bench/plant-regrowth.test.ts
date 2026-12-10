/**
 * What a change of what the worlds' materials grow makes again, through the
 * large-plant set's own follow-up (`PlantFollow.regenerate`) on a world's
 * files: 16 tiles of 256 m, each with a patch of grass in its middle, two of
 * them with a strip of heath. A dressing's large species named by the heath
 * makes those two tiles and no other; a cover-only edit of it makes none; a
 * large species on the grass makes every tile; the materials are found from
 * the region files' palettes, read again only where a file changed. Counted:
 * the tile jobs run, never timed.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DressingSpecies } from '@thirdlight/project-model';
import { createDenseChunk, createWorldStore, recordValue, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { inThreadPlantTiles, PlantFollow, plantMaterialReads, writeVoxelWorld, type PlantTileTask } from '@thirdlight/workspace';
import { grid } from './prop-world';
import { putVoxel } from './scenes';
import { REPO } from './stream-node';
import { MAT } from './world-kit';

const HEATH = MAT.sand;
const WORLD = 'grove';
const TILE_CHUNKS = 16;
/** The two tiles holding heath. */
const HEATH_TILES = [[1, 0], [2, 3]] as const;
const TREE: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [0.5, 1.5] };
const GRASS: DressingSpecies = { model: 'grass', class: 'cover', density: 4 };

let base = '';
const tasks: PlantTileTask[][] = [];
const follow = (): PlantFollow =>
  new PlantFollow(
    { projectDir: () => base, readCapturedV3: () => { throw new Error('not read'); } } as unknown as ConstructorParameters<typeof PlantFollow>[0],
    { records: () => ({ scenes: [], grids: () => [] }) } as unknown as ConstructorParameters<typeof PlantFollow>[1],
    (t) => {
      tasks.push([...t]);
      return inThreadPlantTiles(t);
    },
  );
const material = (materialId: string, id: number, dressing?: string): Record<string, unknown> => ({ materialId, voxel: { id, use: 'terrain', ...(dressing === undefined ? {} : { dressing }) } });
const records = (woods: DressingSpecies[], meadow: DressingSpecies[] = [GRASS]) => ({
  scenes: [{ entities: [{ components: { voxelWorld: { world: WORLD } } }] }],
  content: {
    materials: [material('mat-grass', MAT.grass, 'meadow'), material('mat-heath', HEATH, 'woods')],
    dressings: [
      { dressingFormat: 1, dressingId: 'meadow', name: 'Meadow', species: meadow },
      { dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: woods },
    ],
  },
});
const NONE = { scenes: records([]).scenes, content: { materials: [], dressings: [] } };

beforeAll(() => {
  mkdirSync(join(REPO, 'dist', 'voxel-bench'), { recursive: true });
  base = mkdtempSync(join(REPO, 'dist', 'voxel-bench', 'plant-regrowth-'));
  const store = createWorldStore(grid);
  // A 4 × 4 chunk patch of grass (one chunk row, uniform) in the middle of each tile.
  const grass = createDenseChunk(grid);
  grass.material.fill(MAT.grass);
  grass.role.fill(VOXEL_ROLE.terrain);
  grass.shape.fill(SHAPE_FULL);
  for (let tx = 0; tx < 4; tx++) for (let tz = 0; tz < 4; tz++) {
    for (let a = 6; a < 10; a++) for (let b = 6; b < 10; b++) store.importChunk(tx * TILE_CHUNKS + a, 0, tz * TILE_CHUNKS + b, grass);
  }
  // A 16 m × 64 m strip of heath over the grass's top row in two tiles.
  for (const [tx, tz] of HEATH_TILES) {
    const x0 = (tx * TILE_CHUNKS + 7) * 32;
    const z0 = (tz * TILE_CHUNKS + 6) * 32;
    for (let x = x0; x < x0 + 32; x++) for (let z = z0; z < z0 + 128; z++) putVoxel(store, x, 31, z, HEATH, VOXEL_ROLE.terrain);
  }
  writeVoxelWorld(join(base, 'voxels', WORLD), { worldId: '1a2b3c4d5e6f70818293a4b5c6d7e8f9', edge: 32, layout: 'stacked', footprint: 512 }, store);
  expect(recordValue(HEATH, VOXEL_ROLE.terrain, SHAPE_FULL, 0)).not.toBe(0);
}, 120_000);

afterAll(() => rmSync(base, { recursive: true, force: true }));

const madeTiles = (): string[] => tasks.flat().map((t) => `${t.tile[0]},${t.tile[1]}`).sort();

describe('what a large table change makes again', () => {
  it('a large species on a material lying in 2 of 16 tiles makes those 2; a cover-only edit makes none; on the grass every tile', async () => {
    const f = follow();
    const none = new Map();
    tasks.length = 0;
    plantMaterialReads.files = 0;
    let reports = await f.regenerate('p', [{ before: NONE, boxes: none }], records([TREE]));
    expect(madeTiles()).toEqual(['1,0', '2,3']);
    expect(reports[0]!.written).toEqual(['tile_1_0.json', 'tile_2_3.json']);
    expect(reports[0]!.plants).toBeGreaterThan(4);
    const files = plantMaterialReads.files;
    expect(files).toBe(16);

    // The woods' cover changed and a cover species added after the tree; the meadow's cover made denser.
    tasks.length = 0;
    plantMaterialReads.held = 0;
    reports = await f.regenerate('p', [{ before: records([TREE]), boxes: none }], records([TREE, GRASS], [{ ...GRASS, density: 9 }]));
    expect(reports).toEqual([]);
    expect(tasks.flat()).toEqual([]);

    // The tree made sparser: the same two tiles, the palettes held (no file read again).
    tasks.length = 0;
    plantMaterialReads.files = 0;
    reports = await f.regenerate('p', [{ before: records([TREE, GRASS]), boxes: none }], records([{ ...TREE, density: 0.01 }, GRASS]));
    expect(madeTiles()).toEqual(['1,0', '2,3']);
    expect(plantMaterialReads.files).toBe(0);

    // A tree on the meadow, which every tile's patch holds.
    tasks.length = 0;
    reports = await f.regenerate('p', [{ before: records([TREE]), boxes: none }], records([TREE], [GRASS, TREE]));
    expect(madeTiles()).toHaveLength(16);
  });
});
