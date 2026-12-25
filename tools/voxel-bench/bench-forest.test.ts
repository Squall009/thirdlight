/**
 * The bench forest's generator: its dressing grown by the engine's own large-plant tile job on a world written to disk
 * (same seed, same plants; another seed, other plants; the count following the density), its paint strokes made from a
 * heights grid of the whole square (each within one edit's undo budget by the engine's count, every column's top cell
 * painted once, steep ground left), the heights reads that cover the square, and the cameras that look at it.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalDressing, decodePlantTile, dressingSpeciesRule, SCATTER_LIMITS, validateDressing, type LargePlant, type ModelErrorV2, type VoxelCoverTable } from '@thirdlight/project-model';
import { canonicalEditCommand, chunkGrid, createWorldStore, editChunks, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { plantTileJob, QUERY_POINTS_MAX, writeVoxelWorld } from '@thirdlight/workspace';
import { BENCH_FOREST, benchForestDressing, withImpostorSize, FOREST_DAB_HALF_HEIGHTS, forestHeightQueries, forestPaintStrokes, joinForestHeights, kitTreeSpecies, type ForestHeights } from './bench-forest';
import { BENCH_FOREST_SQUARE } from './bench-places';
import { FOREST_CAMERAS, FOREST_RING_M } from './lighting-cameras';
import { grid } from './prop-world';
import { REPO } from './stream-node';
import { loadAreaCached } from './world-cache';
import { MAT } from './world-kit';
import { plainWorld } from './worlds';

/** The ground (cells): a square of the plain world 128 m a side round the corner where four tiles meet (256 m, 256 m). */
const AREA = { lo: 384, hi: 640 };
const TILES: Array<[number, number]> = [[0, 0], [1, 0], [0, 1], [1, 1]];

let base = '';
let worldDir = '';

/** The plants the engine grows on the plain world's grass named by the forest's dressing at `seed` and `density`. */
function grown(seed: number, density?: number): LargePlant[] {
  const table: VoxelCoverTable = { dressings: [benchForestDressing({ seed, ...(density !== undefined ? { density } : {}) })], materials: [[MAT.grass, 0]] };
  return TILES.flatMap((tile) => {
    const r = plantTileJob({ worldDir, grids: [], tile, table, whole: new Int32Array(0) });
    return r.bytes === null ? [] : [...decodePlantTile(r.bytes).plants];
  });
}

beforeAll(() => {
  mkdirSync(join(REPO, 'dist', 'voxel-bench'), { recursive: true });
  base = mkdtempSync(join(REPO, 'dist', 'voxel-bench', 'bench-forest-'));
  worldDir = join(base, 'world');
  const store = createWorldStore(grid);
  loadAreaCached(plainWorld({ footprint: 1024 }).grids[0]!, store, AREA.lo, AREA.lo, AREA.hi, AREA.hi);
  writeVoxelWorld(worldDir, { worldId: '0a1b2c3d4e5f60718293a4b5c6d7e8f9', edge: 32, layout: 'stacked', footprint: 512 }, store);
}, 120_000);

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe('the bench forest', () => {
  it('carries the impostor size given into the dressing it writes, to the species\' rule, and leaves it out when none is given', () => {
    const kit = kitTreeSpecies();
    expect(kit.impostorSize).toBeUndefined();
    const d = benchForestDressing({ seed: 1, impostorSize: 0.12 });
    expect(d.species).toHaveLength(1);
    expect(d.species[0]).toEqual({ ...kit, seed: 1, density: kit.density, impostorSize: 0.12 });
    // As the backend takes it: no error, and the canonical form (what is written) keeps the field.
    const errors: ModelErrorV2[] = [];
    validateDressing(d, '/dressing', errors);
    expect(errors).toEqual([]);
    expect(canonicalDressing(d).species[0]!.impostorSize).toBe(0.12);
    expect(dressingSpeciesRule(canonicalDressing(d).species[0]!, 0).impostorSize).toBe(0.12);
    expect(Object.keys(benchForestDressing({ seed: 1 }).species[0]!)).not.toContain('impostorSize');
    // Set in place and taken off again (a later way's dressing step), the bounds the format's.
    const off = withImpostorSize(d.species[0]!, null);
    expect(Object.keys(off)).not.toContain('impostorSize');
    expect(withImpostorSize(off, 0.05).impostorSize).toBe(0.05);
    expect(() => benchForestDressing({ impostorSize: SCATTER_LIMITS.impostorSize.max * 2 })).toThrow(/impostorSize/);
    expect(() => benchForestDressing({ impostorSize: 0 })).toThrow(/impostorSize/);
    expect(() => benchForestDressing({ impostorSize: Number.NaN })).toThrow(/impostorSize/);
  });
  it('grows the tall tree when asked: its model, spacing, density and its own impostor size on the kit tree\'s conditions', () => {
    const kit = kitTreeSpecies();
    expect(() => benchForestDressing({ tree: 'tall' })).toThrow(/imported/);
    const d = benchForestDressing({ tree: 'tall', seed: 3 }, 'asset-tall');
    expect(d.species).toEqual([{ ...kit, model: 'asset-tall', seed: 3, density: BENCH_FOREST.tall.density, spacing: BENCH_FOREST.tall.spacing, impostorSize: BENCH_FOREST.tall.impostorSize }]);
    const errors: ModelErrorV2[] = [];
    validateDressing(d, '/dressing', errors);
    expect(errors).toEqual([]);
    expect(canonicalDressing(d)).toEqual(d);
    // An impostor size given still wins; the kit tree is the default.
    expect(benchForestDressing({ tree: 'tall', impostorSize: 0.05 }, 'asset-tall').species[0]!.impostorSize).toBe(0.05);
    expect(benchForestDressing({}, 'asset-tall').species[0]!.model).toBe(kit.model);
  });

  it('is the kit\'s Woodland tree at the seed and density given, grown by the engine: same seed same plants, another seed others, the count following the density', () => {
    const kit = kitTreeSpecies();
    const d = benchForestDressing({ seed: 7, density: 0.02 });
    expect(d.species).toEqual([{ ...kit, seed: 7, density: 0.02 }]);
    expect(benchForestDressing().species[0]).toMatchObject({ seed: BENCH_FOREST.seed, density: kit.density });
    expect(() => benchForestDressing({ density: 0 })).toThrow(/density/);

    const a = grown(7);
    const again = grown(7);
    const other = grown(8);
    expect(a.length).toBeGreaterThan(20);
    expect(again).toEqual(a);
    const places = (list: LargePlant[]): string => list.map((p) => p.at.map((v) => v.toFixed(2)).join(',')).join(';');
    expect(places(other)).not.toBe(places(a));
    // A quarter of the density grows about a quarter of the trees (the spacing thins the denser one a little more).
    const sparse = grown(7, kit.density / 4);
    expect(sparse.length / a.length).toBeGreaterThan(0.15);
    expect(sparse.length / a.length).toBeLessThan(0.45);
    expect(new Set([...a, ...sparse].map((p) => p.dressing))).toEqual(new Set([BENCH_FOREST.dressing]));
  }, 60_000);

  it('reads the whole square\'s columns in heights reads within the query\'s cap, row by row', () => {
    const qs = forestHeightQueries();
    const n = BENCH_FOREST.square.side / BENCH_FOREST.step;
    let rows = 0;
    for (const q of qs) {
      const nx = Math.round((q.max[0] - q.min[0]) / q.step) + 1;
      const nz = Math.round((q.max[1] - q.min[1]) / q.step) + 1;
      expect(nx).toBe(n);
      expect(nx * nz).toBeLessThanOrEqual(QUERY_POINTS_MAX);
      expect(q.min[1]).toBe(BENCH_FOREST.square.z0 + BENCH_FOREST.step / 2 + rows * BENCH_FOREST.step);
      rows += nz;
    }
    expect(rows).toBe(n);
  });

  it('paints every column\'s top cell once in strokes each within one edit\'s undo budget, steep ground left, the same strokes from the same heights', () => {
    const { square, step } = BENCH_FOREST;
    const n = square.side / step;
    // A valley floor rising north, a steeper west side, a cliff band where no tree grows, and a column not read.
    const height = (ix: number, iz: number): number | null => (ix === 3 && iz === 3 ? null : ix >= 60 && ix < 62 ? (ix === 61 ? 40 + iz * 0.1 : iz * 0.1) : iz * 0.1 + Math.max(0, 30 - ix) * 0.6);
    const parts: ForestHeights[] = forestHeightQueries().map((q) => {
      const nz = Math.round((q.max[1] - q.min[1]) / q.step) + 1;
      const iz0 = Math.round((q.min[1] - (square.z0 + step / 2)) / step);
      return { min: q.min, step, nx: n, nz, heights: Array.from({ length: n * nz }, (_, k) => height(k % n, iz0 + Math.floor(k / n))) };
    });
    const h = joinForestHeights(parts);
    const strokes = forestPaintStrokes(h, BENCH_FOREST.floor.id);
    expect(forestPaintStrokes(h, BENCH_FOREST.floor.id)).toEqual(strokes);
    const g = chunkGrid(32);
    const dabs = new Map<string, number[]>();
    for (const s of strokes) {
      // The engine's own count: each stroke is accepted whole.
      expect(() => editChunks(g, canonicalEditCommand(s))).not.toThrow();
      expect(JSON.stringify(s).length).toBeLessThan(1024 * 1024);
      expect(s).toMatchObject({ kind: 'brush', shape: 'box', mode: 'paint', voxel: { material: BENCH_FOREST.floor.id } });
      const [hx, hy] = s['size'] as number[];
      expect(hx).toBe(step / VOXEL_SIZE_M / 2);
      expect(FOREST_DAB_HALF_HEIGHTS).toContain(hy);
      const p = s['points'] as number[];
      for (let i = 0; i < p.length; i += 3) {
        const key = `${p[i]},${p[i + 2]}`;
        expect(dabs.has(key), `column ${key} painted twice`).toBe(false);
        dabs.set(key, [p[i + 1]!, hy!]);
      }
    }
    // Every column read and not steep is painted once, its top cell inside its dab's rows.
    let left = 0;
    for (let iz = 0; iz < n; iz++) for (let ix = 0; ix < n; ix++) {
      const top = height(ix, iz);
      const x = Math.floor((square.x0 + step / 2 + ix * step) / VOXEL_SIZE_M) + 0.5;
      const z = Math.floor((square.z0 + step / 2 + iz * step) / VOXEL_SIZE_M) + 0.5;
      const dab = dabs.get(`${x},${z}`);
      if (top === null || ix === 60 || ix === 61 || ix === 62) {
        // The cliff's two columns and the one past it rise too far for any dab; the unread column has none.
        if (dab === undefined) left++;
        continue;
      }
      expect(dab, `column ${ix},${iz}`).toBeDefined();
      const topCell = Math.ceil(top / VOXEL_SIZE_M) - 1;
      expect(Math.abs(topCell + 0.5 - dab![0]!)).toBeLessThanOrEqual(dab![1]!);
    }
    expect(left).toBe(1 + 3 * n);
    expect(dabs.size).toBe(n * n - left);
  });

  it('is looked at from its four distances and from inside: on the square\'s middle line, the near edge at the detail reach, 100 m, 300 m and 1 km, and 30 m in, looking north into it', () => {
    const s = BENCH_FOREST_SQUARE;
    expect(FOREST_CAMERAS.map((c) => c.name)).toEqual(['forest-ring', 'forest-100m', 'forest-300m', 'forest-1km', 'forest-inside']);
    expect(FOREST_RING_M).toBeGreaterThan(30);
    const back = FOREST_CAMERAS.map((c) => c.eye[2] - (s.z0 + s.side));
    [FOREST_RING_M, 100, 300, 1000, -30].forEach((d, i) => expect(back[i]).toBeCloseTo(d, 6));
    for (const c of FOREST_CAMERAS) {
      expect(c.eye[0]).toBe(s.x0 + s.side / 2);
      // Heading north (−z): yaw 0 looks along −z.
      expect(c.yaw).toBeCloseTo(0, 9);
      expect(Math.abs(c.pitch)).toBeLessThan(0.2);
    }
  });
});
