/**
 * What a change of the large table makes again, and what a candidate reads:
 * the materials whose large plants two tables decide otherwise (none for a
 * cover-only edit or a material whose dressing has no large species before
 * and after), and a candidate on ground its species does not grow on reading
 * its surface from the top down and no row under it (counted on a made
 * source, never timed).
 */
import { describe, expect, it } from 'vitest';
import { dressingRule, recordValue, SHAPE_FULL, VOXEL_ROLE } from '@thirdlight/voxel';
import { changedLargeAreaBoxes, changedLargeMaterials, largePlantsOfTile } from './large-plants';
import { voxelPointScatterSurface, type PointSurfaceSource, type VoxelCoverTable } from './voxel-dressing-source';
import type { DressingAreaBox, DressingSpecies } from './dressing';

const TREE: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [0.5, 1.5] };
const GRASS: DressingSpecies = { model: 'grass', class: 'cover', density: 4 };
const table = (woods: DressingSpecies[], meadow: DressingSpecies[] = [GRASS], materials: Array<[number, number]> = [[3, 1], [4, 0]]): VoxelCoverTable => ({
  dressings: [{ dressingId: 'meadow', species: meadow }, { dressingId: 'woods', species: woods }],
  materials,
});

describe('the area boxes a large table change makes again', () => {
  const BOARD: DressingAreaBox = { grow: 'outside', min: [10, -5, 10], max: [26, 20, 26] };
  const PLOT: DressingAreaBox = { grow: 'inside', min: [0, -5, 0], max: [200, 20, 200] };
  const at = (area: DressingAreaBox[] | undefined): VoxelCoverTable => table([{ ...TREE, ...(area !== undefined ? { conditions: { slope: { max: 30 }, area } } : { conditions: { slope: { max: 30 } } }) }]);

  it('names only the boxes that came or went, and no material, for a change of a large species\' boxes alone', () => {
    const moved: DressingAreaBox = { ...BOARD, min: [40, -5, 10], max: [56, 20, 26] };
    expect(changedLargeAreaBoxes(at(undefined), at([BOARD]))).toEqual([BOARD]);
    expect(changedLargeMaterials(at(undefined), at([BOARD]))).toEqual([]);
    expect(changedLargeAreaBoxes(at([BOARD]), at([moved]))).toEqual([BOARD, moved]);
    expect(changedLargeMaterials(at([BOARD]), at([moved]))).toEqual([]);
    expect(changedLargeAreaBoxes(at([BOARD]), at([BOARD]))).toEqual([]);
    // Inside boxes changed while one stays listed: only where they differ.
    expect(changedLargeAreaBoxes(at([PLOT]), at([PLOT, BOARD]))).toEqual([BOARD]);
  });

  it('makes a material\'s whole ground again when the first inside box comes or the last goes, or anything else changes with the boxes', () => {
    expect(changedLargeMaterials(at([BOARD]), at([BOARD, PLOT]))).toEqual([3]);
    expect(changedLargeAreaBoxes(at([BOARD]), at([BOARD, PLOT]))).toEqual([]);
    expect(changedLargeMaterials(at([PLOT]), at(undefined))).toEqual([3]);
    const denser = table([{ ...TREE, density: 0.03, conditions: { slope: { max: 30 }, area: [BOARD] } }]);
    expect(changedLargeMaterials(at(undefined), denser)).toEqual([3]);
    expect(changedLargeAreaBoxes(at(undefined), denser)).toEqual([]);
    // A cover species' boxes are the cover's: no large tile is made again for them.
    expect(changedLargeAreaBoxes(table([TREE], [GRASS]), table([TREE], [{ ...GRASS, conditions: { area: [BOARD] } }]))).toEqual([]);
  });
});

describe('the materials a large table change makes again', () => {
  it('names none for a cover-only edit, nor for a material whose dressing holds no large species before and after', () => {
    const a = table([GRASS, TREE]);
    expect(changedLargeMaterials(a, a)).toEqual([]);
    // The meadow's cover made denser; the woods' cover changed after its tree: the tree's key and rule stand.
    expect(changedLargeMaterials(a, table([{ ...GRASS, density: 9 }, TREE], [{ ...GRASS, density: 1 }]))).toEqual([]);
    expect(changedLargeMaterials(a, table([GRASS, TREE, { model: 'flower', class: 'cover', density: 2 }]))).toEqual([]);
    // A material moved from one dressing with no large species to another with none.
    expect(changedLargeMaterials(table([TREE], [GRASS], [[3, 1], [5, 0]]), table([TREE], [GRASS], [[3, 1], [5, 0], [6, 0]]))).toEqual([]);
  });

  it('names none for a change of how a large species is drawn (its shadows, disc, impostor, bend); its sink moves its plants', () => {
    const a = table([TREE]);
    const drawn = table([{ ...TREE, castShadow: true, shadowDistance: 40, blobShadow: 1, impostorSize: 0.02, bendAway: 0.5 }]);
    expect(changedLargeMaterials(a, drawn)).toEqual([]);
    expect(changedLargeAreaBoxes(a, drawn)).toEqual([]);
    // A sunk foot is where the plant is stored and stamped: its material's ground is made again.
    expect(changedLargeMaterials(a, table([{ ...TREE, sink: 0.4 }]))).toEqual([3]);
  });

  it('names the materials of a changed large species, of a species that moved in its list, and of a dressing named or left', () => {
    const a = table([TREE]);
    expect(changedLargeMaterials(a, table([{ ...TREE, density: 0.01 }]))).toEqual([3]);
    // A cover species put in front of the tree changes the tree's place in the list, which its plants' keys name.
    expect(changedLargeMaterials(a, table([GRASS, TREE]))).toEqual([3]);
    // Material 4 now names the woods: only its ground grows otherwise.
    expect(changedLargeMaterials(a, table([TREE], [GRASS], [[3, 1], [4, 1]]))).toEqual([4]);
    expect(changedLargeMaterials(a, table([TREE], [GRASS], [[4, 0]]))).toEqual([3]);
    // Where a large species keeps others clear, a large species' change in one dressing moves another's plants: both materials.
    const both = (meadow: DressingSpecies[], woods: DressingSpecies[]): VoxelCoverTable => table(woods, meadow);
    expect(changedLargeMaterials(both([GRASS, TREE], [TREE]), both([GRASS, TREE], [{ ...TREE, clearOthers: 3 }]))).toEqual([3, 4]);
    expect(changedLargeMaterials(both([GRASS, TREE], [{ ...TREE, clearOthers: 3 }]), both([GRASS, { ...TREE, density: 0.01 }], [{ ...TREE, clearOthers: 3 }]))).toEqual([3, 4]);
    // A cover-only edit still changes none.
    expect(changedLargeMaterials(both([GRASS, TREE], [{ ...TREE, clearOthers: 3 }]), both([{ ...GRASS, density: 2 }, TREE], [{ ...TREE, clearOthers: 3 }]))).toEqual([]);
  });
});

/** A made world 64 rows tall: stone (not grown on) under x < 8, grass (grown on) beside, the ground's top at row 39. */
function source(reads: Array<[number, number, number]>): PointSurfaceSource {
  const ground = (x: number): number => recordValue(x < 8 ? 10 : 3, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
  return {
    cellM: 0.5,
    value: (x, y, z) => {
      reads.push([x, y, z]);
      return y <= 39 && y >= 0 ? ground(x) : 0;
    },
    top: () => 63,
    bottom: () => 0,
  };
}

describe('what a candidate reads', () => {
  const species = { rule: dressingRule(undefined), seed: 7, grows: (m: number) => m === 3 };

  it('on ground its species does not grow on, its own column from the top down to its surface and no row under it', () => {
    const reads: Array<[number, number, number]> = [];
    const g = voxelPointScatterSurface(source(reads), species).at(1.25, 1.25);
    expect(g).not.toBeNull();
    expect(g!.layer(0)).toBe(0);
    expect(reads.every(([x, , z]) => x === 2 && z === 2), 'another column read').toBe(true);
    expect(Math.min(...reads.map((r) => r[1])), 'a row under the surface read').toBe(39);
    // Rows 64 … 39 down to the surface, then the surface's value and the cell over it.
    expect(reads.length).toBe(28);
  });

  it('on ground it grows on, the cells round it its fields need', () => {
    const reads: Array<[number, number, number]> = [];
    const g = voxelPointScatterSurface(source(reads), species).at(10.25, 1.25);
    expect(g!.layer(0)).toBe(1);
    expect(new Set(reads.map(([x, , z]) => `${x},${z}`)).size).toBeGreaterThan(1);
    expect(reads.length).toBeGreaterThan(28);
  });
});

describe('large species keeping clear of each other', () => {
  it('places no bush within a tree\'s distance (the tree\'s plants as its own rules place them), across a tile\'s edge too; the trees stay', () => {
    const tree: DressingSpecies = { ...TREE, clearOthers: 4 };
    const bush: DressingSpecies = { model: 'bush', class: 'large', density: 0.05, spacing: 2 };
    const t = table([tree, bush]);
    const tiles = [[0, 0], [1, 0]] as const;
    const placed = tiles.flatMap((tile) => largePlantsOfTile(source([]), tile, t));
    const trees = placed.filter((p) => p.species === 0);
    const bushes = placed.filter((p) => p.species === 1);
    // The trees are their own rules' alone (no bush clears a tree: the tree keeps more).
    const alone = tiles.flatMap((tile) => largePlantsOfTile(source([]), tile, table([tree, { ...bush, density: 0.0001 }]))).filter((p) => p.species === 0);
    expect(trees.map((p) => p.key)).toEqual(alone.map((p) => p.key));
    expect(bushes.length).toBeGreaterThan(100);
    const unclear = tiles.flatMap((tile) => largePlantsOfTile(source([]), tile, table([TREE, bush]))).filter((p) => p.species === 1);
    expect(bushes.length).toBeLessThan(unclear.length);
    let nearest = Infinity;
    for (const b of bushes) for (const tr of trees) nearest = Math.min(nearest, Math.hypot(b.at[0] - tr.at[0], b.at[2] - tr.at[2]));
    expect(nearest).toBeGreaterThanOrEqual(4);
    // The bushes the clearing kept are those of the plain set no tree stands within 4 m of (away from the tiles' outer
    // edges, where the trees of tiles not made here count too; the edge between the two tiles is inside).
    const inner = (p: { at: readonly number[] }): boolean => p.at[2]! > 8 && p.at[2]! < 248 && p.at[0]! < 504;
    const kept = unclear.filter((b) => inner(b) && trees.every((tr) => Math.hypot(b.at[0] - tr.at[0], b.at[2] - tr.at[2]) >= 4));
    expect(bushes.filter(inner).map((p) => p.key)).toEqual(kept.map((p) => p.key));
    expect(kept.some((b) => Math.abs(b.at[0] - 256) < 4)).toBe(true);
    // Equal distances: the earlier species stays.
    const tie = largePlantsOfTile(source([]), [0, 0], table([tree, { ...bush, clearOthers: 4 }]));
    expect(tie.filter((p) => p.species === 0).length).toBe(trees.filter((p) => p.at[0] < 256).length);
  });
});

describe('a large species\' sink', () => {
  it('lowers each plant\'s stored foot by it, the same plants in the same places across the ground', () => {
    const plain = largePlantsOfTile(source([]), [0, 0], table([TREE]));
    const sunk = largePlantsOfTile(source([]), [0, 0], table([{ ...TREE, sink: 0.4 }]));
    expect(plain.length).toBeGreaterThan(10);
    expect(sunk.map((p) => [p.key, p.at[0], p.at[2], p.yaw, p.scale])).toEqual(plain.map((p) => [p.key, p.at[0], p.at[2], p.yaw, p.scale]));
    sunk.forEach((p, i) => expect(p.at[1]).toBeCloseTo(plain[i]!.at[1] - 0.4, 5));
  });
});
