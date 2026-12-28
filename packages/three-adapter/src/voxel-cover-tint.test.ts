/**
 * The ground's colour past cover's end: a covered material's ground takes its cover's mean colour by the cover's
 * share as the clumps thin away, whole at the reach and past it (near surface and mesh rings by distance, the far
 * colour whole). Proven on the CPU twins (the same `ScalarOps` steps the program runs, and the far colour's mix), on
 * the table's texels as written, and on the cover plan's reach (no clump past it). Only where the view grazes the
 * ground: the weight falls to none as the surface turns toward the eye.
 */
import { describe, expect, it } from 'vitest';
import { COVER_FADE_START, coverReachOf, DEFAULT_QUALITY_LEVELS, resolveVoxelWorld } from '@thirdlight/project-model';

import { coverShare, coverShrinkAt, planCover } from './cover-placement';
import { COVER_GRAZE_FULL_NV, COVER_GRAZE_NONE_NV, coverGrazeAt, coverTintAt, coverTinted, coverTintIndex, CoverTintNodes, coverTintWord, writeCoverTints, type CoverTint } from './voxel-cover-tint';
import { COVER_TINT_BLOCK, MEAN_BLOCK, ORM_MEAN_BLOCK, QUARTER_LAYER_BLOCK, TABLE_BLOCK_ENTRIES, TABLE_BLOCKS } from './voxel-surface-sets';

const low = resolveVoxelWorld({ world: 'w' }, DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low')!).draw;
/** A grass dressing's cover at low: its own default 40 m under the world's 45.25 m. */
const reach = coverReachOf(undefined, low.coverReachM);
const ground = [0.2, 0.25, 0.1] as const;
const grass = [0.1, 0.4, 0.05] as const;

describe('the tint across the ground (CPU twin of the near program)', () => {
  it('is none where every clump is drawn, the whole share at the reach and everywhere past it', () => {
    const share = 0.6;
    expect(reach).toBe(40);
    for (const d of [0, 10, reach * COVER_FADE_START]) expect(coverTintAt(d, reach, share)).toBe(0);
    for (const d of [reach, 50, 192, 2000]) expect(coverTintAt(d, reach, share)).toBe(share);
    let last = 0;
    for (let d = reach * COVER_FADE_START; d <= reach; d += 0.5) {
      const t = coverTintAt(d, reach, share);
      expect(t).toBeGreaterThanOrEqual(last);
      last = t;
    }
  });

  it('comes in exactly as the clumps go out: tint plus the clumps kept is the share at every distance', () => {
    const share = 0.45;
    const thinning = { full: reach, reach, min: 0 };
    for (let d = 0; d <= 60; d += 0.25) expect(coverTintAt(d, reach, share) + share * coverShare(thinning, d)).toBeCloseTo(share, 12);
  });

  it('stands for the clumps a level leaves out as well: tint plus the clumps drawn is the share at every distance', () => {
    const [reach, share, density] = [40, 0.6, 0.25];
    const thinning = { full: reach, reach, min: 0 };
    for (let d = 0; d <= 60; d += 0.25) expect(coverTintAt(d, reach, share, density) + share * Math.min(density, coverShare(thinning, d))).toBeCloseTo(share, 12);
    expect(coverTintAt(0, reach, share, 0)).toBe(share);
  });

  it("equals the cover's mean at the given share past the reach, near and far alike", () => {
    const share = 0.7;
    const near = coverTinted(ground, grass, coverTintAt(100, reach, share));
    const far = coverTinted(ground, grass, share);
    for (let k = 0; k < 3; k++) {
      expect(near[k]).toBeCloseTo(ground[k]! * (1 - share) + grass[k]! * share, 12);
      expect(far[k]).toBeCloseTo(near[k]!, 12);
    }
    // A material with no cover keeps its colour.
    expect(coverTinted(ground, [0, 0, 0], coverTintAt(100, 0, 0))).toEqual([...ground]);
  });

  it('a species reaching less than the world ends its tint where its own clumps end', () => {
    const own = coverReachOf(20, low.coverReachM);
    expect(own).toBe(20);
    expect(coverTintAt(20, own, 0.5)).toBe(0.5);
    expect(coverTintAt(11, own, 0.5)).toBe(0);
  });
});

describe('only where the view grazes the ground', () => {
  it('lays the whole tint at a grazing view, half midway between the edges (0.15), none from 0.25 toward the eye, never rising', () => {
    expect([COVER_GRAZE_FULL_NV, COVER_GRAZE_NONE_NV]).toEqual([0.05, 0.25]);
    for (const nv of [-1, -0.2, 0, 0.02, 0.05]) expect(coverGrazeAt(nv)).toBe(1);
    expect(coverGrazeAt(0.15)).toBeCloseTo(0.5, 12);
    for (const nv of [0.25, 0.35, 0.5, 0.8, 1]) expect(coverGrazeAt(nv)).toBe(0);
    let was = 1;
    for (let nv = -0.1; nv <= 1; nv += 0.005) {
      const k = coverGrazeAt(nv);
      expect(k).toBeLessThanOrEqual(was);
      expect(k).toBeGreaterThanOrEqual(0);
      was = k;
    }
  });

  it('grazing (a cosine of 0), the tint still comes in exactly as the clumps go out', () => {
    const share = 0.45;
    const thinning = { full: reach, reach, min: 0 };
    for (let d = 0; d <= 60; d += 0.25) expect(coverTintAt(d, reach, share) * coverGrazeAt(0) + share * coverShare(thinning, d)).toBeCloseTo(share, 12);
  });

  it('seen face-on (a cosine of 1) the far colour is the untinted ground, near past the reach as well', () => {
    const share = 0.7;
    expect(coverTinted(ground, grass, share * coverGrazeAt(1))).toEqual([...ground]);
    expect(coverTinted(ground, grass, coverTintAt(100, reach, share) * coverGrazeAt(1))).toEqual([...ground]);
    // Half-turned, half the tint: between the ground and its tint past the reach.
    const half = coverTinted(ground, grass, share * coverGrazeAt(0.15));
    for (let k = 0; k < 3; k++) expect(half[k]).toBeCloseTo(ground[k]! + (grass[k]! - ground[k]!) * share * 0.5, 12);
  });
});

describe('no clump drawn past the reach', () => {
  it("the cover plan's rings end at the species' reach, capped by the world's, and keep no share there", () => {
    const levels = { distances: [0], culls: false, radius: 0.3 };
    for (const own of [undefined, 20, 500]) {
      const r = coverReachOf(own, low.coverReachM);
      const plan = planCover({ density: 4 }, r, levels, 64);
      expect(Math.max(...plan.rings.map((g) => g.outer))).toBeLessThanOrEqual(r);
      expect(plan.thinning.reach).toBeLessThanOrEqual(low.coverReachM);
      for (const d of [r, r + 0.01, r + 50]) expect(coverShare(plan.thinning, d)).toBe(0);
    }
  });
});

describe('cover shrinks to nothing at its reach', () => {
  it('draws each clump whole to the band start, smaller farther, at no size at the reach and past it', () => {
    for (const reach of [20, 40, 45.25]) {
      const from = reach * COVER_FADE_START;
      for (const d of [0, from / 2, from]) expect(coverShrinkAt(d, reach)).toBe(1);
      expect(coverShrinkAt(reach, reach)).toBe(0);
      expect(coverShrinkAt(reach + 10, reach)).toBe(0);
      let was = 1;
      for (let d = from; d <= reach; d += 0.25) {
        const k = coverShrinkAt(d, reach);
        expect(k).toBeLessThanOrEqual(was);
        was = k;
      }
      expect(coverShrinkAt((from + reach) / 2, reach)).toBeCloseTo(0.5, 12);
    }
  });

  it('shrinks over the band the clumps thin over: past the screen share, the share kept is the scale drawn', () => {
    const reach = 40;
    const thinning = { full: reach, reach, min: 0 };
    for (let d = 0; d < reach; d += 0.25) expect(coverShare(thinning, d)).toBeCloseTo(coverShrinkAt(d, reach), 12);
  });
});

describe("the table's tint block", () => {
  it('is its own block after the means, a texel a material: colour, share and reach read back from its word', () => {
    expect(COVER_TINT_BLOCK).toBeGreaterThan(MEAN_BLOCK);
    expect(COVER_TINT_BLOCK).toBeLessThan(TABLE_BLOCKS);
    expect([QUARTER_LAYER_BLOCK, ORM_MEAN_BLOCK, ORM_MEAN_BLOCK + 1, ORM_MEAN_BLOCK + 2]).not.toContain(COVER_TINT_BLOCK);
    const data = new Float32Array(TABLE_BLOCKS * TABLE_BLOCK_ENTRIES * 4).fill(7);
    const tints = new Map<number, CoverTint>([[5, { rgb: grass, share: 0.62, reachM: 40 }], [4095, { rgb: ground, share: 1, reachM: 10000 }]]);
    const range = writeCoverTints(data, tints);
    expect(range).toEqual([COVER_TINT_BLOCK * TABLE_BLOCK_ENTRIES, (COVER_TINT_BLOCK + 1) * TABLE_BLOCK_ENTRIES]);
    const i = coverTintIndex(5) * 4;
    expect([...data.subarray(i, i + 3)]).toEqual([...grass].map(Math.fround));
    const a = data[i + 3]!;
    expect(Math.floor(a)).toBe(40);
    expect(a - Math.floor(a)).toBeCloseTo(0.62, 5);
    // The largest reach the format allows still keeps its share to a thousandth.
    const b = data[coverTintIndex(4095) * 4 + 3]!;
    expect(Math.floor(b)).toBe(10000);
    expect(b - Math.floor(b)).toBeCloseTo(0.999, 2);
    // Every other material of the block none; the blocks before it untouched.
    expect(data[coverTintIndex(6) * 4 + 3]).toBe(0);
    expect(data[coverTintIndex(0) * 4 - 1]).toBe(7);
    expect(coverTintWord(0, 0)).toBe(0);
  });

  it('a surface writes a tint map once: the same map again writes nothing, a new one the whole block', () => {
    const nodes = new CoverTintNodes(() => {
      throw new Error('no program built here');
    });
    const data = new Float32Array(TABLE_BLOCKS * TABLE_BLOCK_ENTRIES * 4);
    const tints = new Map<number, CoverTint>([[3, { rgb: grass, share: 0.5, reachM: 40 }]]);
    expect(nodes.write(data, tints)).not.toBeNull();
    expect(nodes.write(data, tints)).toBeNull();
    expect(nodes.write(data, new Map())).not.toBeNull();
    expect(data[coverTintIndex(3) * 4 + 3]).toBe(0);
  });
});
