/**
 * `ctx.voxels.surfaceAt`: the surface fields at a point, where a world runs.
 * The arithmetic is `@thirdlight/voxel`'s (surface-fields.ts, the per-point
 * form: the same fields a dressing rule reads); this module reads the
 * world's loaded cells for it and names the grid that answers.
 *
 * - **Read as it is.** The cells are the world's as the game sees them now
 *   (its changes included, the same step), so an answer is never behind an
 *   edit. Where a cell it needs is not loaded the answer is null, never a
 *   guess; the open space over the surface is read as far up as the world is
 *   loaded there.
 * - **Structures.** A structure's surface under the point (its own grid's
 *   cells, by the snap of the per-point form) answers before the world's,
 *   the lower grid id first: a point on a house's floor reads the floor, in
 *   that grid's cells alone. The world's own cells read a structure through
 *   its stamp: a stamped cell is closed (no ground under a house's floor, no
 *   sky under its roof) and counts as construction.
 */
import { cellInWorld, composeSurface, STAMP_CLASS, streamerSurfaceSource, surfaceAnswerFields, surfacePointOut, VOXEL_SIZE_M, type PropLightChannel, type SurfaceHit, type SurfaceLattice, type SurfaceSource, type VoxelStreamer } from '@thirdlight/voxel';

import type { VoxelSurface } from './voxel-api';
import type { VoxelGridHost } from './voxel-grid-host';

const OUT = surfacePointOut();

/** A chunk box (inclusive) a grid's cells lie in; null: no bound (the world grid). */
type Extent = { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] } | null;

/**
 * A streamer's cells as the per-point form reads them, for a point in the
 * cell row `y` (`streamerSurfaceSource`); with `channel`, the world's
 * structure stamps as `built`.
 */
function sourceOf(s: VoxelStreamer, extent: Extent, y: number, channel: PropLightChannel | null): SurfaceSource {
  const src = streamerSurfaceSource(s, extent, y);
  if (channel === null) return src;
  const sh = s.grid.shift;
  const m = s.grid.mask;
  return {
    ...src,
    built: (x, r, z) => {
      if (!cellInWorld(x, r, z)) return false;
      const c = channel.rooms(x >> sh, r >> sh, z >> sh);
      return c !== null && c[((((x & m) << sh) | (z & m)) << sh) | (r & m)] === STAMP_CLASS.stop;
    },
  };
}

const cellOf = (v: number): number => Math.floor(v / VOXEL_SIZE_M);

/** The surface fields as a script reads them (frozen; the distances null when not asked for). */
function answer(hit: SurfaceHit, distances: boolean): VoxelSurface {
  const f = surfaceAnswerFields(hit, OUT, distances);
  return Object.freeze({
    ...f,
    at: Object.freeze(f.at),
    water: f.water === null ? null : Object.freeze(f.water),
    gas: f.gas === null ? null : Object.freeze(f.gas),
  });
}

/**
 * The surface under a world point (metres) and its fields: a structure's
 * (`grids` ascending by id) where one lies under the point, else the
 * world's own (`composeSurface`). Null: no surface within reach of the
 * point, or a cell needed is not loaded.
 */
export function surfaceAt(world: VoxelStreamer, channel: PropLightChannel | null, grids: readonly VoxelGridHost[], x: number, y: number, z: number, distances: boolean): VoxelSurface | null {
  const structures: SurfaceLattice[] = [];
  for (const g of grids) {
    const e = g.extent;
    if (e === null) continue;
    const sh = g.streamer.grid.shift;
    structures.push({
      grid: g.frame.gridId,
      cellAt: (px, py, pz) => {
        const p = g.frame.toGrid(px, py, pz);
        return [cellOf(p[0]), cellOf(p[1]), cellOf(p[2])];
      },
      // Only a grid whose chunks reach the point's column is asked.
      reaches: (c) => (c[0] >> sh) >= e.min[0] && (c[0] >> sh) <= e.max[0] && (c[2] >> sh) >= e.min[2] && (c[2] >> sh) <= e.max[2],
      source: (row) => sourceOf(g.streamer, e, row, null),
      toWorld: (px, py, pz) => g.frame.toWorld(px, py, pz),
    });
  }
  const own: SurfaceLattice = { grid: 0, cellAt: (px, py, pz) => [cellOf(px), cellOf(py), cellOf(pz)], source: (row) => sourceOf(world, null, row, channel) };
  const hit = composeSurface(structures, own, x, y, z, distances, OUT);
  return hit === null || hit === 'unknown' ? null : answer(hit, distances);
}
