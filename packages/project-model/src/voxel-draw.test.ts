/**
 * A voxel world's draw distances: one `resolveVoxelWorld` call gives every
 * distance it is drawn by at each tier (the rings, the far error and its
 * hold, the fine fade, the read ring, cover's reach, the plant band, the
 * fade time and band, the pieces' end), a scene's own level 0 moves the
 * detail ring's readers together, an object ends by its size, a cover
 * species never reaches past the ring, and the detail ring holds the fog
 * window's corner at each tier's defaults.
 */
import { describe, expect, it } from 'vitest';
import { FAR_VIEW_PIXELS_PER_RADIAN } from '@thirdlight/voxel';

import { DEFAULT_QUALITY_LEVELS, LIGHTING_TIER_SETTINGS, type QualityLevelConfig } from './quality-levels';
import { COVER_FADE_START, SCATTER_COVER_DISTANCE_DEFAULT } from './scatter';
import { COPY_LEVEL_FADE_S, coverReachOf, DRAW_FADE_BAND_SHARE, objectDrawEndM, resolveVoxelDraw } from './voxel-draw';
import { resolveVoxelWorld } from './voxel-world';

const level = (id: 'low' | 'medium' | 'high'): QualityLevelConfig => DEFAULT_QUALITY_LEVELS.find((l) => l.id === id)!;
const round = (v: number): number => Math.round(v * 100) / 100;

describe('one resolver call gives every draw distance a tier', () => {
  it('low, medium and high: the rings, far error and hold, fine fade, read ring, cover, band, fade and pieces', () => {
    const rows = (['low', 'medium', 'high'] as const).map((id) => {
      const d = resolveVoxelWorld({ world: 'w' }, level(id)).draw;
      return [id, round(d.loadM), round(d.unloadM), round(d.collisionM), round(d.detailM), round(d.level1M), round(d.meshRingsEndM), d.levelHysteresisM, d.farErrorPixels, d.fineHoldM, d.fineFadeShare, d.fineFade.map(round), round(d.readRingM), round(d.coverReachM), d.coverThinShare, d.propCellsLevel, round(d.bandEndM), d.fadeS, d.fadeBandShare, round(d.piecesEndM)];
    });
    expect(rows).toEqual([
      ['low', 192, 224, 33.94, 45.25, 128, 192, 8, 8, 156, 0.5, [78, 156], 125.25, 45.25, COVER_FADE_START, 3, 235.31, COPY_LEVEL_FADE_S, DRAW_FADE_BAND_SHARE, 45.25],
      ['medium', 192, 224, 48, 64, 128, 192, 8, 4, 156, 0.5, [155.88, 311.77], 144, 64, COVER_FADE_START, 3, 235.31, COPY_LEVEL_FADE_S, DRAW_FADE_BAND_SHARE, 64],
      ['high', 271.53, 316.78, 67.88, 90.51, 181.02, 271.53, 8, 3, 156, 0.5, [207.85, 415.69], 170.51, 90.51, COVER_FADE_START, 3, 328.1, COPY_LEVEL_FADE_S, DRAW_FADE_BAND_SHARE, 90.51],
    ]);
    // The far error is measured on the nominal view (720 rows over 60°), at every tier.
    for (const id of ['low', 'medium', 'high'] as const) expect(resolveVoxelWorld({ world: 'w' }, level(id)).draw.pixelsPerRadian).toBe(FAR_VIEW_PIXELS_PER_RADIAN);
  });

  it('the streamer\'s far view and the draw block are one: its error, hold and fade share are the block\'s', () => {
    for (const id of ['low', 'medium', 'high'] as const) {
      const w = resolveVoxelWorld({ world: 'w' }, level(id));
      expect([w.far.errorPixels, w.far.fineHoldM, w.far.fineFadeShare]).toEqual([w.draw.farErrorPixels, w.draw.fineHoldM, w.draw.fineFadeShare]);
    }
  });

  it('a scene\'s own level 0 moves the detail ring, cover\'s reach and the pieces\' end together, at a tier and without one', () => {
    for (const at of [level('low'), level('medium'), null]) {
      const d = resolveVoxelWorld({ world: 'w', levels: { level0: 80 } }, at).draw;
      const expected = at === null ? 80 : 80 * (at.id === 'low' ? Math.SQRT1_2 : 1);
      expect(d.detailM).toBeCloseTo(expected, 9);
      expect([d.coverReachM, d.piecesEndM]).toEqual([d.detailM, d.detailM]);
      // A level's own entry replaces the scaled distance.
      if (at !== null) expect(resolveVoxelWorld({ world: 'w', levels: { level0: 80 }, quality: { [at.id]: { levels: { level0: 100 } } } }, at).draw.detailM).toBe(100);
    }
    // Never inside the collision ring and its hysteresis (as the streamer draws it).
    expect(resolveVoxelWorld({ world: 'w', levels: { level0: 20 }, collision: { radius: 24 } }).draw.detailM).toBe(32);
  });

  it('the plant band ends at the edge of the last level that leaves prop cells out, the mesh rings\' as far as a node stays drawn', () => {
    const base = { ring: { loadRadius: 192, unloadRadius: 224 }, collision: { radius: 48 }, levels: { level0: 64, level1: 128 }, farErrorPixels: 4, fineHoldM: 156 };
    // The mesh rings: the unload ring and half a 16 m chunk's diagonal (a node over chunks kept to the unload ring).
    const nodesReach = 224 + 8 * Math.SQRT2;
    expect([1, 2, 3].map((propCellsLevel) => resolveVoxelDraw({ ...base, propCellsLevel }).bandEndM)).toEqual([64, 128, nodesReach]);
    // A level-1 ring past the mesh rings ends where they do.
    expect(resolveVoxelDraw({ ...base, levels: { level0: 64, level1: 400 }, propCellsLevel: 2 }).bandEndM).toBe(nodesReach);
  });
});

describe('an object\'s end by its size', () => {
  it('size (the box\'s largest extent) × pixels a radian ÷ the tier\'s far error, never inside the detail ring nor past the band\'s end', () => {
    const low = resolveVoxelWorld({ world: 'w' }, level('low')).draw;
    const medium = resolveVoxelWorld({ world: 'w' }, level('medium')).draw;
    // About 78 m a metre of height at low (8 px), 156 m at medium (4 px).
    expect(round(objectDrawEndM(1, { ...low, bandEndM: Infinity }))).toBe(77.94);
    expect(round(objectDrawEndM(1.5, low))).toBe(116.91);
    expect(round(objectDrawEndM(1, medium))).toBe(155.88);
    // A 5 m and a 20 m tree reach the mesh rings' end; a 0.2 m stone is held to the detail ring.
    expect([objectDrawEndM(5, low), objectDrawEndM(20, low)]).toEqual([low.bandEndM, low.bandEndM]);
    expect(objectDrawEndM(0.2, low)).toBe(low.detailM);
  });
});

describe('a cover species\' reach', () => {
  it('the nearer of its own coverDistance and the tier\'s cover reach; absent, 40 m clamped the same', () => {
    for (const id of ['low', 'medium', 'high'] as const) {
      const reach = resolveVoxelWorld({ world: 'w' }, level(id)).draw.coverReachM;
      expect(coverReachOf(20, reach)).toBe(20);
      expect(coverReachOf(500, reach)).toBe(reach);
      expect(coverReachOf(undefined, reach)).toBe(SCATTER_COVER_DISTANCE_DEFAULT);
    }
    expect(coverReachOf(undefined, 32)).toBe(32);
    // No world's reach known: its own.
    expect(coverReachOf(500, null)).toBe(500);
  });
});

describe('the detail ring and the fog window', () => {
  it('at each tier\'s defaults the detail ring reaches at least the density window\'s corner', () => {
    const out: Array<[string, number, number]> = [];
    for (const id of ['low', 'medium', 'high'] as const) {
      const fog = LIGHTING_TIER_SETTINGS[id].fog;
      const corner = ((fog.windowCellM * fog.windowCells[0]) / 2) * Math.SQRT2;
      const detail = resolveVoxelWorld({ world: 'w' }, level(id)).draw.detailM;
      out.push([id, round(detail), round(corner)]);
      expect(detail).toBeGreaterThanOrEqual(corner - 1e-9);
    }
    // Low's and high's rings meet their windows' corners exactly; medium's has 19 m to spare.
    expect(out).toEqual([['low', 45.25, 45.25], ['medium', 64, 45.25], ['high', 90.51, 90.51]]);
  });
});
