/**
 * The voxel source of the rule scatter core on made boxes of cells: the
 * surface it gives the core (every floor of a column in turn, its height
 * and normal, whether a species grows), the share of a species kept where
 * its conditions hold in part, and the copies' sizes, turns and lean as the
 * ground-cover path decodes them.
 */
import { describe, expect, it } from 'vitest';
import { dressingRule, FILL_OUTSIDE, levelFill, recordValue, SHAPE_FULL, VOXEL_ROLE, type SurfaceCells } from '@thirdlight/voxel';

import { coverPointAt, coverPointCopy, type CoverPoint } from './cover-points';
import type { DressingSpecies } from './dressing';
import { scatterRuleSeed, type ScatterRect } from './scatter';
import { voxelCoverOfCells, voxelCoverTable, voxelScatterSurface, voxelSurfaceReader, type VoxelCoverOutput, type VoxelCoverTable } from './voxel-dressing-source';

const R = VOXEL_ROLE;
const GRASS = 3;
const ROAD = 6;
const STONE = 5;
const M = 0.5;

/** A box of cells whose lowest cell is the grid's (ox, 0, oz). */
function box(sx: number, sy: number, sz: number, cell: (x: number, y: number, z: number) => number, ox = 0, oz = 0): SurfaceCells {
  const values = new Uint32Array(sx * sy * sz);
  for (let x = 0; x < sx; x++) for (let z = 0; z < sz; z++) for (let y = 0; y < sy; y++) values[(x * sz + z) * sy + y] = cell(x, y, z);
  return { sx, sy, sz, ox, oy: 0, oz, cellM: M, values, built: null };
}
const ground = (material: number, shape = SHAPE_FULL): number => recordValue(material, R.terrain, shape, 0);

/** Ground of `material(x, z)` filled to `height(x, z)` cells (a fraction: the top cell's fill). */
function terrain(sx: number, sy: number, sz: number, height: (x: number, z: number) => number, material: (x: number, z: number) => number = () => GRASS): SurfaceCells {
  return box(sx, sy, sz, (x, y, z) => {
    const h = height(x, z);
    const whole = Math.floor(h + 1e-9);
    if (y < whole) return ground(material(x, z));
    const part = Math.round((h - whole) * SHAPE_FULL);
    return y === whole && part > 0 ? ground(material(x, z), part) : 0;
  });
}

const table = (species: DressingSpecies[], materials: number[] = [GRASS]): VoxelCoverTable => ({ dressings: [{ dressingId: 'd', species }], materials: materials.map((m) => [m, 0] as const) });
const pointsOf = (out: VoxelCoverOutput, species: number): CoverPoint[] => {
  const set = out.sets.find((s) => s.species === species);
  return set === undefined ? [] : Array.from({ length: set.points.count }, (_, i) => coverPointAt(set.points, i));
};
/** The middle 16 m of a 32 m box: every candidate has the box round it. */
const MIDDLE: ScatterRect = [8, 8, 24, 24];

describe('the voxel scatter surface', () => {
  it('answers every floor of a column from the top down, each at its own height, and null past the box', () => {
    // A hill of stone with a hollow: three surfaces in the middle columns (the top, a ledge's floor, the cave's floor).
    const cells = box(8, 24, 8, (x, y, z) => {
      const inner = x >= 2 && x < 6 && z >= 2 && z < 6;
      if (y < 4) return ground(STONE);
      if (y < 9) return inner ? 0 : ground(STONE);
      if (y === 9) return ground(STONE, 6);
      if (y < 14) return inner ? 0 : ground(STONE);
      return y < 20 ? ground(STONE) : 0;
    });
    const surface = voxelScatterSurface(voxelSurfaceReader(cells), { rule: dressingRule(undefined), seed: 1, grows: () => true });
    const at = surface.at(1.6, 1.7)!;
    expect([at.x, at.y, at.z]).toEqual([1.6, 10, 1.7]);
    expect(at.layer(0)).toBe(1);
    const ledge = surface.under!(1.6, 1.7, 10)!;
    expect(ledge.y).toBeCloseTo((9 + 6 / 15) * M, 9);
    const floor = surface.under!(1.6, 1.7, ledge.y)!;
    expect(floor.y).toBe(2);
    expect(surface.under!(1.6, 1.7, 2)).toBeNull();
    // Outside the hollow the column has one surface.
    expect(surface.at(0.2, 0.2)!.y).toBe(10);
    expect(surface.under!(0.2, 0.2, 10)).toBeNull();
    expect(surface.at(-0.1, 1)).toBeNull();
    expect(surface.at(1, 4.01)).toBeNull();
  });

  it('says through the core\'s layer share whether the species grows there: not on another material, not where its conditions fail', () => {
    const cells = terrain(16, 12, 16, () => 4, (x) => (x < 8 ? GRASS : ROAD));
    const reader = voxelSurfaceReader(cells);
    const grass = voxelScatterSurface(reader, { rule: dressingRule({ sky: true }), seed: 1, grows: (m) => m === GRASS });
    expect(grass.at(2, 2)!.layer(0)).toBe(1);
    expect(grass.at(6, 2)!.layer(0)).toBe(0);
    // The ground is still answered where nothing grows (its floor counts in the column), level and at its height.
    const off = grass.at(6, 2)!;
    expect([off.y, off.ny]).toEqual([2, 1]);
    const never = voxelScatterSurface(reader, { rule: dressingRule({ sky: false }), seed: 1, grows: (m) => m === GRASS });
    expect(never.at(2, 2)!.layer(0)).toBe(0);
    // Only layer 0 carries the answer.
    expect(grass.at(2, 2)!.layer(1)).toBe(0);
  });

  it('gives the ground\'s normal with the slope the fields read', () => {
    // Rising a cell a column along x: 45 degrees.
    const cells = terrain(16, 24, 8, (x) => 2 + x);
    const g = voxelScatterSurface(voxelSurfaceReader(cells), { rule: dressingRule(undefined), seed: 1, grows: () => true }).at(4.2, 2.2)!;
    expect(g.slope).toBeCloseTo(45, 6);
    expect(g.nx).toBeCloseTo(-Math.SQRT1_2, 9);
    expect(g.ny).toBeCloseTo(Math.SQRT1_2, 9);
    expect(g.nz).toBeCloseTo(0, 9);
  });
});

describe('a chunk\'s cover from a box of cells', () => {
  const flat = terrain(64, 12, 64, () => 4);

  it('places a species at its density, sized, turned and leaned within its ranges, every point on the ground', () => {
    const grass: DressingSpecies = { model: 'grass', class: 'cover', density: 4, scale: [0.6, 1.4], yaw: 90, align: 1 };
    const out = voxelCoverOfCells(flat, MIDDLE, table([grass]));
    expect(out.sets.map((s) => [s.dressing, s.species])).toEqual([['d', 0]]);
    const set = out.sets[0]!;
    // The core is handed the species as a plain ground cover rule: no condition of the source's own shows in it.
    expect(set.rule).toEqual({ id: 's0', asset: { assetId: 'grass' }, density: 4, scale: [0.6, 1.4], yaw: 90, align: 1, cover: true });
    // 16 m × 16 m at 4 a square metre, a candidate a grid cell: 1,024 of them, each kept.
    expect(set.points.count).toBe(1024);
    expect([set.points.x0, set.points.z0, set.points.w, set.points.d, set.points.low, set.points.high]).toEqual([8, 8, 16, 16, 2, 2]);
    const pts = pointsOf(out, 0);
    for (const p of pts) {
      expect(p.x >= 8 && p.x <= 24 && p.z >= 8 && p.z <= 24 && p.y === 2).toBe(true);
      const copy = coverPointCopy(p, set.rule);
      expect(copy.scale >= 0.6 && copy.scale <= 1.4).toBe(true);
      expect(p.normal[1]).toBeGreaterThan(0.999);
      // A quarter turn at most about up: the rotation's angle is under 90 degrees.
      expect(2 * Math.acos(Math.min(1, Math.abs(copy.rotation[3])))).toBeLessThanOrEqual(Math.PI / 2 + 1e-6);
    }
    // Sizes and turns spread over their ranges.
    const scales = pts.map((p) => coverPointCopy(p, set.rule).scale);
    expect(Math.min(...scales)).toBeLessThan(0.7);
    expect(Math.max(...scales)).toBeGreaterThan(1.3);
    // Sorted by threshold: a draw that thins reads a prefix.
    for (let i = 1; i < pts.length; i++) expect(pts[i]!.threshold).toBeGreaterThanOrEqual(pts[i - 1]!.threshold);
  });

  it('holds a species\' spacing between its points, and an align of 1 leans a copy to a slope\'s normal', () => {
    const spaced: DressingSpecies = { model: 'flower', class: 'cover', density: 4, spacing: 1.5 };
    const pts = pointsOf(voxelCoverOfCells(flat, MIDDLE, table([spaced])), 0);
    expect(pts.length).toBeGreaterThan(20);
    expect(pts.length).toBeLessThan(1024 / 4);
    let nearest = Infinity;
    for (let i = 0; i < pts.length; i++) for (let k = i + 1; k < pts.length; k++) nearest = Math.min(nearest, Math.hypot(pts[i]!.x - pts[k]!.x, pts[i]!.z - pts[k]!.z));
    // Places are stored in steps of 16 m / 4,095.
    expect(nearest).toBeGreaterThan(1.5 - 0.01);
    const slope = terrain(64, 80, 64, (x) => 2 + x);
    const leaned = pointsOf(voxelCoverOfCells(slope, MIDDLE, table([{ model: 'fern', class: 'cover', density: 1, align: 1 }])), 0);
    expect(leaned.length).toBeGreaterThan(200);
    for (const p of leaned) {
      expect(p.normal[0]).toBeCloseTo(-Math.SQRT1_2, 1);
      expect(p.normal[1]).toBeCloseTo(Math.SQRT1_2, 1);
    }
  });

  it('hangs a species down the fall line: its chosen model axis points down the slope under each plant, spread by its yaw', () => {
    // A pyramid rising a cell a column toward its middle: four faces at 45 degrees, each falling another way.
    const pyramid = terrain(64, 80, 64, (x, z) => 40 - Math.max(Math.abs(x - 32), Math.abs(z - 32)));
    /** A vector turned by a unit quaternion (x, y, z, w). */
    const turn = (q: readonly number[], v: readonly number[]): number[] => {
      const [x, y, z, w] = q as [number, number, number, number];
      const t = [2 * (y * v[2]! - z * v[1]!), 2 * (z * v[0]! - x * v[2]!), 2 * (x * v[1]! - y * v[0]!)];
      return [v[0]! + w * t[0]! + (y * t[2]! - z * t[1]!), v[1]! + w * t[1]! + (z * t[0]! - x * t[2]!), v[2]! + w * t[2]! + (x * t[1]! - y * t[0]!)];
    };
    const axis = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] } as const;
    for (const hang of ['+z', '-x'] as const) {
      const vine: DressingSpecies = { model: 'vine', class: 'cover', density: 1, align: 1, hang };
      const out = voxelCoverOfCells(pyramid, MIDDLE, table([vine]));
      expect(out.sets[0]!.rule.hang).toBe(hang);
      // Off the pyramid's edges (the ridges, where the fall line turns), every face.
      const pts = pointsOf(out, 0).filter((p) => Math.abs(Math.abs(p.x - 16) - Math.abs(p.z - 16)) > 1.5);
      expect(pts.length).toBeGreaterThan(100);
      const faces = new Set<string>();
      for (const p of pts) {
        const [nx, ny, nz] = p.normal;
        // The fall line: down the slope, along the ground (gravity less its share along the normal).
        const fall = [ny * nx, ny * ny - 1, ny * nz];
        const len = Math.hypot(fall[0]!, fall[1]!, fall[2]!);
        const v = turn(coverPointCopy(p, out.sets[0]!.rule).rotation, axis[hang]);
        expect((v[0]! * fall[0]! + v[1]! * fall[1]! + v[2]! * fall[2]!) / len, `${hang} at ${p.x}, ${p.z}`).toBeGreaterThan(0.999);
        faces.add(`${Math.sign(Math.round(nx * 10))},${Math.sign(Math.round(nz * 10))}`);
      }
      expect(faces.size).toBe(4);
      // Upright (no lean): the axis lies level, pointing downhill.
      const upright = voxelCoverOfCells(pyramid, MIDDLE, table([{ ...vine, align: 0 }]));
      for (const p of pointsOf(upright, 0).filter((q) => Math.abs(Math.abs(q.x - 16) - Math.abs(q.z - 16)) > 1.5)) {
        const v = turn(coverPointCopy(p, upright.sets[0]!.rule).rotation, axis[hang]);
        const across = Math.hypot(p.normal[0], p.normal[2]);
        expect(v[1]).toBeCloseTo(0, 6);
        expect((v[0]! * p.normal[0] + v[2]! * p.normal[2]) / across).toBeGreaterThan(0.999);
      }
    }
    // A spread of 40 degrees turns each plant off the fall line by up to 20 either way, and some by more than 10.
    const spread = voxelCoverOfCells(pyramid, MIDDLE, table([{ model: 'vine', class: 'cover', density: 1, hang: '+z', yaw: 40 }]));
    const offs = pointsOf(spread, 0).filter((p) => Math.abs(Math.abs(p.x - 16) - Math.abs(p.z - 16)) > 1.5).map((p) => {
      const v = turn(coverPointCopy(p, spread.sets[0]!.rule).rotation, [0, 0, 1]);
      const across = Math.hypot(p.normal[0], p.normal[2]);
      return (Math.acos(Math.min(1, (v[0]! * p.normal[0] + v[2]! * p.normal[2]) / across)) * 180) / Math.PI;
    });
    expect(Math.max(...offs)).toBeLessThanOrEqual(20 + 0.01);
    expect(offs.some((a) => a > 10)).toBe(true);
    // Level ground has no fall line: hanging plants there turn at random (a whole turn, whatever the spread).
    const level = pointsOf(voxelCoverOfCells(flat, MIDDLE, table([{ model: 'vine', class: 'cover', density: 1, hang: '+z' }])), 0);
    const turns = level.map((p) => (Math.atan2(...(turn(coverPointCopy(p, { hang: '+z' }).rotation, [0, 0, 1]).filter((_, k) => k !== 1) as [number, number])) * 180) / Math.PI);
    expect(Math.max(...turns) - Math.min(...turns)).toBeGreaterThan(300);
  });

  it('floats a species on a flood: each plant on the water\'s top, level, where its water-depth condition holds on the bed', () => {
    // A bowl 3 m deep (its bed 2 m up in the middle, 5 m at its rim 6 m out), flooded by the level fill to 4.2 m.
    const bowl = terrain(64, 24, 64, (x, z) => 4 + 6 * Math.min(1, Math.hypot(x + 0.5 - 32, z + 0.5 - 32) / 12));
    const WATER = 20;
    const at = (x: number, y: number, z: number): number => (x < 0 || y < 0 || z < 0 || x >= bowl.sx || y >= bowl.sy || z >= bowl.sz ? FILL_OUTSIDE : bowl.values[(x * bowl.sz + z) * bowl.sy + y]!);
    const flood = levelFill({ seed: [32, 6, 32], level: 8.4, material: WATER, reach: 40 }, { value: at });
    expect(flood.status).toBe('filled');
    expect(flood.values.length).toBeGreaterThan(300);
    for (let i = 0; i < flood.values.length; i++) {
      const [x, y, z] = [flood.cells[3 * i]!, flood.cells[3 * i + 1]!, flood.cells[3 * i + 2]!];
      bowl.values[(x * bowl.sz + z) * bowl.sy + y] = flood.values[i]!;
    }
    const top = 8.4 * M;
    const lily: DressingSpecies = { model: 'lily', class: 'cover', density: 4, float: true, conditions: { waterDepth: { min: 0.3 } } };
    const floating = pointsOf(voxelCoverOfCells(bowl, MIDDLE, table([lily])), 0);
    expect(floating.length).toBeGreaterThan(100);
    for (const p of floating) {
      expect(p.y, `${p.x}, ${p.z}`).toBeCloseTo(top, 5);
      expect(p.normal[1]).toBeGreaterThan(0.999);
    }
    // Not floating: the same plants (the conditions are the bed's), each on the bed at least 0.3 m under the water's top.
    const sunk = pointsOf(voxelCoverOfCells(bowl, MIDDLE, table([{ ...lily, float: undefined }])), 0);
    const key = (p: CoverPoint): string => `${p.x.toFixed(4)},${p.z.toFixed(4)}`;
    expect(sunk.map(key).sort()).toEqual(floating.map(key).sort());
    for (const p of sunk) expect(p.y).toBeLessThan(top - 0.3 + 1e-4);
    // With no water-depth condition: those over water float, those on the dry rim stand on the ground.
    const any = pointsOf(voxelCoverOfCells(bowl, MIDDLE, table([{ model: 'lily', class: 'cover', density: 2, float: true }])), 0);
    const onWater = any.filter((p) => Math.abs(p.y - top) < 1e-4);
    // More of them than where the water is 0.3 m deep or more (the shallows float too).
    expect(onWater.length).toBeGreaterThan(pointsOf(voxelCoverOfCells(bowl, MIDDLE, table([{ ...lily, density: 2 }])), 0).length);
    expect(any.length - onWater.length).toBeGreaterThan(100);
    // Those on the ground stand where the flood put no water in their column.
    const wet = new Set<string>();
    for (let i = 0; i < flood.values.length; i++) wet.add(`${flood.cells[3 * i]},${flood.cells[3 * i + 2]}`);
    for (const p of any) if (Math.abs(p.y - top) >= 1e-4) expect(wet.has(`${Math.floor(p.x / M)},${Math.floor(p.z / M)}`), `${p.x}, ${p.z}`).toBe(false);
  });

  it('keeps a species\' plants off another\'s by the larger of their two clearOthers, the species keeping more (or the earlier) staying, whichever chunk asks', () => {
    const grass: DressingSpecies = { model: 'grass', class: 'cover', density: 6 };
    const flower: DressingSpecies = { model: 'flower', class: 'cover', density: 0.5, spacing: 1, clearOthers: 0.8 };
    const out = voxelCoverOfCells(flat, MIDDLE, table([grass, flower]));
    const grassPts = pointsOf(out, 0);
    const flowers = pointsOf(out, 1);
    // The flowers keep more: they are their own rules' alone, and no grass stands within 0.8 m of one.
    expect(flowers.map((p) => [p.x, p.z])).toEqual(pointsOf(voxelCoverOfCells(flat, MIDDLE, table([grass, { ...flower, clearOthers: undefined }])), 1).map((p) => [p.x, p.z]));
    expect(flowers.length).toBeGreaterThan(50);
    const alone = pointsOf(voxelCoverOfCells(flat, MIDDLE, table([grass])), 0);
    expect(grassPts.length).toBeLessThan(alone.length - 100);
    // Every flower of the chunk and the reach round it (the job's area): those past the chunk clear its grass too.
    const area = pointsOf(voxelCoverOfCells(flat, [8 - 0.8, 8 - 0.8, 24 + 0.8, 24 + 0.8], table([{ ...grass, density: 0.0001 }, flower])), 1);
    let nearest = Infinity;
    for (const g of grassPts) for (const f of area) nearest = Math.min(nearest, Math.hypot(g.x - f.x, g.z - f.z));
    // Places are stored in steps of 16 m / 4,095 (a little more across the grown box).
    expect(nearest).toBeGreaterThan(0.8 - 0.01);
    // A plant's fate reads its neighbourhood only: two half chunks make the whole chunk's plants.
    const halves = [[8, 8, 16, 24], [16, 8, 24, 24]].flatMap((r) => pointsOf(voxelCoverOfCells(flat, r as ScatterRect, table([grass, flower])), 0));
    expect(halves.length).toBe(grassPts.length);
    // The same places (each stored in steps of its own chunk's width).
    for (const p of halves) expect(grassPts.some((q) => Math.abs(q.x - p.x) < 0.01 && Math.abs(q.z - p.z) < 0.01), `${p.x}, ${p.z}`).toBe(true);
    // Listed the other way round (each at other places: a place in the list is part of the seed): the flowers still keep more.
    const swapped = voxelCoverOfCells(flat, MIDDLE, table([flower, grass]));
    expect(pointsOf(swapped, 0).length).toBe(pointsOf(voxelCoverOfCells(flat, MIDDLE, table([flower])), 0).length);
    expect(pointsOf(swapped, 1).length).toBeLessThan(pointsOf(voxelCoverOfCells(flat, MIDDLE, table([{ ...flower, density: 0.0001 }, grass])), 1).length - 100);
    // Equal distances: the earlier species stays, the later gives way.
    const tie = voxelCoverOfCells(flat, MIDDLE, table([{ ...grass, clearOthers: 0.8 }, flower]));
    expect(pointsOf(tie, 0).length).toBe(alone.length);
    expect(pointsOf(tie, 1).length).toBeLessThan(flowers.length);
  });

  it('keeps cover off a stamped tree\'s solid cells by the larger of the tree species\' clearOthers and its own: none within it, grown past it', () => {
    // A trunk 1 m across and 3 m tall in the tree's solid stamp material (7) on flat ground, at (16, 16) m.
    const SOLID = 7;
    const trunk = (x: number, z: number): boolean => x >= 31 && x <= 32 && z >= 31 && z <= 32;
    const stood = box(64, 24, 64, (x, y, z) => (y < 4 ? ground(GRASS) : trunk(x, z) && y < 10 ? recordValue(SOLID, R.prop, SHAPE_FULL, 0) : 0));
    const grass: DressingSpecies = { model: 'grass', class: 'cover', density: 6 };
    const oak: DressingSpecies = { model: 'oak', class: 'large', density: 0.02, clearOthers: 1.5 };
    const tableOf = (species: DressingSpecies[]): VoxelCoverTable =>
      voxelCoverTable({ materials: [{ materialId: 'grass', name: 'Grass', shader: 'standard', params: {}, textures: {}, voxel: { id: GRASS, use: 'terrain', dressing: 'd' } }] as never, dressings: [{ dressingFormat: 1, dressingId: 'd', name: 'D', species }], assets: [{ assetId: 'oak', kind: 'model', voxelStamp: { solid: SOLID, cover: 8 } }] });
    const t = tableOf([grass, oak]);
    expect(t.stamps).toEqual([[SOLID, 1.5]]);
    // From the trunk's square (15.5-16.5 m on each axis) across the ground.
    const fromTrunk = (p: CoverPoint): number => Math.hypot(Math.max(15.5 - p.x, 0, p.x - 16.5), Math.max(15.5 - p.z, 0, p.z - 16.5));
    const pts = pointsOf(voxelCoverOfCells(stood, MIDDLE, t), 0);
    expect(pts.filter((p) => fromTrunk(p) < 1.5)).toEqual([]);
    expect(pts.filter((p) => fromTrunk(p) < 2.5).length).toBeGreaterThan(20);
    // Without the tree's distance the grass grows to its trunk's foot; with a grass of its own 2 m, that is kept.
    const plain = pointsOf(voxelCoverOfCells(stood, MIDDLE, tableOf([grass, { ...oak, clearOthers: undefined }])), 0);
    expect(plain.filter((p) => fromTrunk(p) < 1.5).length).toBeGreaterThan(20);
    const shy = pointsOf(voxelCoverOfCells(stood, MIDDLE, tableOf([{ ...grass, clearOthers: 2 }, oak])), 0);
    expect(shy.filter((p) => fromTrunk(p) < 2)).toEqual([]);
    // Nothing keeps others clear: no stamps are listed (nothing reads them).
    expect(tableOf([grass, { ...oak, clearOthers: undefined }]).stamps).toBeUndefined();
  });

  it('keeps the share of candidates the conditions give, each picked by its own point: the kept ones are a subset of the full set', () => {
    // Flat ground at 2 m; a height range ending 1 m under it with a 2 m fade holds half everywhere.
    const full: DressingSpecies = { model: 'grass', class: 'cover', density: 4, seed: 9 };
    const half: DressingSpecies = { ...full, conditions: { height: { max: 1, fade: 2 } } };
    expect(dressingRule(half.conditions).conditions.height).toEqual({ max: 1, fade: 2 });
    const all = pointsOf(voxelCoverOfCells(flat, MIDDLE, table([full])), 0);
    const kept = pointsOf(voxelCoverOfCells(flat, MIDDLE, table([half])), 0);
    expect(all.length).toBe(1024);
    // Half of 1,024 picks: within six standard deviations (16) of 512.
    expect(kept.length).toBeGreaterThan(512 - 96);
    expect(kept.length).toBeLessThan(512 + 96);
    const key = (p: CoverPoint): string => `${p.x.toFixed(4)},${p.z.toFixed(4)}`;
    const places = new Set(all.map(key));
    for (const p of kept) expect(places.has(key(p))).toBe(true);
    // The same pick again; another seed picks other candidates.
    expect(pointsOf(voxelCoverOfCells(flat, MIDDLE, table([half])), 0).map(key)).toEqual(kept.map(key));
    expect(scatterRuleSeed({ id: 's0', seed: 9 })).not.toBe(scatterRuleSeed({ id: 's0', seed: 10 }));
    // A share of none grows nothing, and no set is made for it.
    expect(voxelCoverOfCells(flat, MIDDLE, table([{ ...full, conditions: { height: { max: -5 } } }])).sets).toEqual([]);
  });

  it('never places the large class: the entry is skipped where it stands in the list, and the same entry as cover is placed', () => {
    const tree: DressingSpecies = { model: 'oak', class: 'large', density: 0.05, spacing: 6 };
    const grass: DressingSpecies = { model: 'grass', class: 'cover', density: 2 };
    const out = voxelCoverOfCells(flat, MIDDLE, table([tree, grass, { ...tree, model: 'boulder' }]));
    // Only the cover entry, under its own place in the list (1), so its plants do not move when the large class is placed too.
    expect(out.sets.map((s) => [s.species, s.rule.asset.assetId, s.rule.id])).toEqual([[1, 'grass', 's1']]);
    expect(voxelCoverOfCells(flat, MIDDLE, table([tree])).sets).toEqual([]);
    const asCover = voxelCoverOfCells(flat, MIDDLE, table([{ ...tree, class: 'cover' }]));
    expect(asCover.sets.length).toBe(1);
    expect(asCover.sets[0]!.points.count).toBeGreaterThan(0);
  });

  it('grows nothing for a table with no dressing or no material, and nothing on a material that names none', () => {
    const grass: DressingSpecies = { model: 'grass', class: 'cover', density: 2 };
    expect(voxelCoverOfCells(flat, MIDDLE, { dressings: [], materials: [] }).sets).toEqual([]);
    expect(voxelCoverOfCells(flat, MIDDLE, table([grass], [])).sets).toEqual([]);
    expect(voxelCoverOfCells(flat, MIDDLE, table([grass], [ROAD])).sets).toEqual([]);
  });
});
