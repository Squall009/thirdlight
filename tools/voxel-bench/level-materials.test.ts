/**
 * The material a coarse level shows on the ground is the one level 0 shows
 * at the same place: a surface layer thinner than a coarse cell (grass over
 * earth) must not give way, at that level, to what lies under it. While the
 * downsample took the dominant material and the shader read a quarter of a
 * coarse cell deep, 21 % (level 1) and 71 % (level 2) of the columns of a
 * 128 m square of the slice's hills, and 74 % / 85 % of the hard cases',
 * showed earth where level 0 shows grass.
 *
 * The pick is the shader's modelled in TypeScript (level-materials.ts) from
 * the same layout constants the shader is built from: the shader runs only
 * on a GPU, and a pixel check in the browser test would cost its time. A
 * change to the shader's pick must change the model with it.
 */
import { chunkGrid, createWorldStore, TERRAIN_RULES, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { FEATURE_BASE, FEATURE_PAD, FEATURE_TOP, FEATURE_WIDTH, featuresStore } from './features';
import { levelMaterialMismatch, levelSurfaces, type LevelMaterialResult } from './level-materials';
import { surfaceY } from './regions';
import { loadAreaCached } from './world-cache';
import { hillyWorld } from './worlds';

const grid = chunkGrid(32);
/** The slice page's blend distance (metres). */
const BLEND_M = VOXEL_SIZE_M / 2;
/** Share of columns a level may show another material than level 0 (where the two surfaces lie a cell apart, at creases). */
const MISMATCH_BOUND = 0.005;
/**
 * The hard cases' share at level 2: the soft fit rounds a lip over about a cell at every level, and a 2 m cell's
 * rounding reaches up to three level-0 columns past level 0's, where it shows the face's material under the top's.
 * Across the window the cases hold ten straight lines of it (three columns at the bank's, the first terraces' and
 * the overhang's lips, one at the second terraces'), 48 columns each: 480 of 42 240. The material pick this file
 * tests plays no part in them (level 1 matches level 0 within the bound everywhere).
 */
const HARD_CASES_LEVEL_2_BOUND = MISMATCH_BOUND + (10 * 48) / 42_240;

function expectMatch(r: readonly LevelMaterialResult[], level2Bound = MISMATCH_BOUND): void {
  expect(r.map((l) => l.level)).toEqual([1, 2]);
  for (const l of r) {
    expect(l.samples).toBeGreaterThan(10_000);
    expect(l.share, `level ${l.level}: ${JSON.stringify(l.pairs)}`).toBeLessThanOrEqual(l.level === 2 ? level2Bound : MISMATCH_BOUND);
  }
}

describe('the material shown at every level', () => {
  it("matches level 0 on the slice's hills at levels 1 and 2", () => {
    const store = createWorldStore(grid);
    // A hilly 64 m square of the slice world (its generator, slopes on every side, above the lakes), a level-2 node of margin round it.
    const [x0, z0] = [-256, 0];
    const size = 128;
    loadAreaCached(hillyWorld({ footprint: 1024 }).grids[0]!, store, x0 - 128, z0 - 128, x0 + size + 128, z0 + size + 128);
    let lo = Infinity, hi = -Infinity;
    for (let x = x0; x < x0 + size; x += 8) for (let z = z0; z < z0 + size; z += 8) {
      const y = surfaceY(store, x, z, 400, -64)!;
      lo = Math.min(lo, y);
      hi = Math.max(hi, y);
    }
    expect(hi - lo).toBeGreaterThan(16);
    const s = levelSurfaces(store, TERRAIN_RULES, { x0, x1: x0 + size, z0, z1: z0 + size, y0: lo - 8, y1: hi + 8 }, 2);
    expectMatch(levelMaterialMismatch(s, { margin: 8, blendM: BLEND_M }));
  }, 120_000);

  it('matches level 0 on every hard case at levels 1 and 2', () => {
    // All 14 cases, the thin ones too (what of them is left at a coarse level must show level 0's material).
    const s = levelSurfaces(featuresStore(), TERRAIN_RULES, { x0: 0, x1: FEATURE_WIDTH, z0: 0, z1: FEATURE_PAD, y0: FEATURE_BASE, y1: FEATURE_TOP }, 2);
    expectMatch(levelMaterialMismatch(s, { margin: 8, blendM: BLEND_M }), HARD_CASES_LEVEL_2_BOUND);
  }, 240_000);
});
