/**
 * Where a unit's texels are in the world: the point and normal each texel's
 * light is computed at (the inverse of the cache's addressing). A unit's
 * texels are counted as the scheduler hands them out (`RelightSlice`): a
 * tile's charts in order, each its rectangle on the atlas row by row (an
 * area chart's border texels sit at its nearest interior texel), a ring
 * patch's texels row by row along +z.
 *
 * A texel with no place on a surface (a surfel rectangle's spare texels, a
 * UV1 square's texels off the unwrap, a terrain hole) gets a zero normal:
 * the lighting pass leaves it.
 *
 * Pure (no three.js).
 */

import { SURFACE_CHART_BORDER, SURFACE_CHART_METRES, areaTexels, surfelLevelFor, type AtlasBlock, type SurfaceChart, type TilePacking } from './surface-cache-atlas';
import { RESOLVE_PAGE } from './surface-resolve';
import type { ModelTile } from './surface-cache-scene';
import { invertAffine } from './tracer-words';

/** Floats per texel point: position xyz, normal xyz. */
export const TEXEL_POINT_FLOATS = 6;

/** Texels per side of a chart's unit: a chart is lit and marked in squares of this many texels (6.4 m at 10 cm). */
export const CHART_UNIT_TEXELS = 64;

/** A part of an area chart's rectangle on the atlas (texels, from its place's corner, its border included). */
export interface ChartRect {
  readonly chart: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A resident tile with its packing at its level and its atlas blocks; `rect`: only that part of one chart (a chart's unit), its texels row by row. */
export interface TileTexels {
  readonly tile: ModelTile;
  readonly level: number;
  readonly packing: TilePacking;
  readonly charts: readonly SurfaceChart[];
  readonly blocks: readonly AtlasBlock[];
  readonly rect?: ChartRect;
}

/**
 * Where texels [from, to) of a resident tile are on the atlas, two words
 * each from word `at`: `RESOLVE_PAGE << 30 | page`, then `x | y << 16` (the
 * resolve pass's encoding, `surface-resolve.ts`).
 */
export function tileTexelAddresses(src: TileTexels, from: number, to: number, out: Uint32Array, at: number): void {
  const { packing, blocks } = src;
  /** Texels [a, b) of a rectangle `w` wide whose corner is texel (x0, y0) of chart `c`'s place, row by row. */
  const put = (c: number, x0: number, y0: number, w: number, a: number, b: number, o: number): void => {
    const pl = packing.places[c]!;
    const block = blocks[pl.block]!;
    const page = ((RESOLVE_PAGE << 30) | block.page) >>> 0;
    const left = block.x + pl.x + x0;
    let x = a % w;
    let y = block.y + pl.y + y0 + Math.floor(a / w);
    for (let i = a; i < b; i += 1, o += 2) {
      out[o] = page;
      out[o + 1] = (left + x) | (y << 16);
      x += 1;
      if (x < w) continue;
      x = 0;
      y += 1;
    }
  };
  const rect = src.rect;
  if (rect !== undefined) {
    put(rect.chart, rect.x, rect.y, rect.w, from, to, at);
    return;
  }
  let first = 0;
  let o = at;
  for (let c = 0; c < packing.places.length && first < to; c += 1) {
    const place = packing.places[c]!;
    const n = place.w * place.h;
    const a = Math.max(from, first) - first;
    const b = Math.min(to, first + n) - first;
    if (b > a) {
      put(c, 0, 0, place.w, a, b, o);
      o += (b - a) * 2;
    }
    first += n;
  }
}

/** A set's surfels on a grid over UV1: cell `c`'s are `surfels` from `starts[c]` to `starts[c + 1]`, in their order. */
interface UvGrid {
  readonly side: number;
  readonly starts: Int32Array;
  readonly surfels: Int32Array;
}

/** Kept with the set. */
const uvGrids = new WeakMap<object, UvGrid>();

function uvGridOf(s: NonNullable<ModelTile['set']['surfels']>): UvGrid {
  const had = uvGrids.get(s);
  if (had !== undefined) return had;
  const n = s.levels[0] ?? 0;
  const uv = s.uv1!;
  const side = Math.max(1, Math.ceil(Math.sqrt(n)));
  const along = (v: number): number => Math.min(side - 1, Math.max(0, Math.floor(v * side)));
  const cellOf = (i: number): number => along(uv[i * 2 + 1]!) * side + along(uv[i * 2]!);
  // Counted, then put in place: a large model has tens of thousands of cells, and a list for each took many times as long.
  const starts = new Int32Array(side * side + 1);
  for (let i = 0; i < n; i += 1) starts[cellOf(i) + 1]! += 1;
  for (let c = 0; c < side * side; c += 1) starts[c + 1]! += starts[c]!;
  const next = starts.slice();
  const surfels = new Int32Array(n);
  for (let i = 0; i < n; i += 1) {
    const c = cellOf(i);
    surfels[next[c]!] = i;
    next[c]! += 1;
  }
  const g = { side, starts, surfels };
  uvGrids.set(s, g);
  return g;
}

/** Not looked for yet, and none near, in a UV1 square's table of surfels. */
const UNKNOWN = -2;
const NONE = -1;

/** Per set, the surfel nearest each texel of its UV1 square at a size (texels a side): every copy of the model at that size, each time it is lit, asks the same. */
const uvSurfels = new WeakMap<object, Map<number, Int32Array>>();

/**
 * A UV1 model's square: a texel's point is the surfel nearest its UV1 (the
 * model's surface as its surfels sample it); a texel farther than a couple
 * of texels or surfel spacings from every surfel's UV1 lies off the unwrap
 * and gets none. The surfels of texels (tx, ty) of a square `side` texels wide
 * are looked for once.
 */
function uvSurfelsOf(set: ModelTile['set'], side: number): (tx: number, ty: number) => number {
  const s = set.surfels!;
  let bySide = uvSurfels.get(s);
  if (bySide === undefined) uvSurfels.set(s, (bySide = new Map()));
  let table = bySide.get(side);
  if (table === undefined) bySide.set(side, (table = new Int32Array(side * side).fill(UNKNOWN)));
  const known = table;
  const grid = uvGridOf(s);
  const uv = s.uv1!;
  const reach = Math.max(2 / side, (3 * s.spacing) / Math.sqrt(Math.max(s.area, 1e-9)));
  const r = Math.ceil(reach * grid.side);
  const nearest = (u: number, v: number): number => {
    const cx = Math.floor(u * grid.side);
    const cy = Math.floor(v * grid.side);
    let best = NONE;
    let bestD = reach * reach;
    for (let y = Math.max(0, cy - r); y <= Math.min(grid.side - 1, cy + r); y += 1) {
      for (let x = Math.max(0, cx - r); x <= Math.min(grid.side - 1, cx + r); x += 1) {
        const c = y * grid.side + x;
        for (let k = grid.starts[c]!; k < grid.starts[c + 1]!; k += 1) {
          const i = grid.surfels[k]!;
          const d = (uv[i * 2]! - u) ** 2 + (uv[i * 2 + 1]! - v) ** 2;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      }
    }
    return best;
  };
  return (tx, ty) => {
    const at = ty * side + tx;
    const had = known[at]!;
    return had !== UNKNOWN ? had : (known[at] = nearest((tx + 0.5) / side, (ty + 0.5) / side));
  };
}

/** The surfels of a stretch of a UV1 square's texels (used at once by `tileTexelPoints`). */
let stretch = new Int32Array(1024);

/** Points of texels [from, to) of a resident tile into `out` from float `at`. */
export function tileTexelPoints(src: TileTexels, from: number, to: number, out: Float32Array, at: number): void {
  const { tile, level, packing, charts } = src;
  const uv = tile.chart?.kind === 'area' && tile.set.surfels?.uv1 != null;
  /** Texels [a, b) of a rectangle `w` wide whose corner is texel (x0, y0) of an area chart's place, its border included. */
  const areaPoints = (chart: SurfaceChart, x0: number, y0: number, w: number, a: number, b: number, o: number): void => {
    if (!uv || chart.kind !== 'area') {
      out.fill(0, o, o + (b - a) * TEXEL_POINT_FLOATS);
      return;
    }
    // A model's UV1 chart is a square (`modelChart`).
    const side = areaTexels(chart.w, level);
    const surfelAt = uvSurfelsOf(tile.set, side);
    if (stretch.length < b - a) stretch = new Int32Array((b - a) * 2);
    for (let i = a; i < b; i += 1) {
      const tx = Math.min(side - 1, Math.max(0, x0 + (i % w) - SURFACE_CHART_BORDER));
      const ty = Math.min(side - 1, Math.max(0, y0 + Math.floor(i / w) - SURFACE_CHART_BORDER));
      stretch[i - a] = surfelAt(tx, ty);
    }
    surfelPoints(tile, stretch, 0, b - a, out, o);
  };
  const rect = src.rect;
  if (rect !== undefined) {
    areaPoints(charts[rect.chart]!, rect.x, rect.y, rect.w, from, to, at);
    return;
  }
  let first = 0;
  let o = at;
  for (let c = 0; c < charts.length && first < to; c += 1) {
    const place = packing.places[c]!;
    const n = place.w * place.h;
    const a = Math.max(from, first) - first;
    const b = Math.min(to, first + n) - first;
    first += n;
    if (b <= a) continue;
    const chart = charts[c]!;
    if (chart.kind === 'area') areaPoints(chart, 0, 0, place.w, a, b, o);
    else {
      // A texel a surfel, in their order; the rectangle's last texels hold none.
      const some = Math.max(a, Math.min(b, chart.levels[surfelLevelFor(chart, level)] ?? 0));
      surfelPoints(tile, null, a, some - a, out, o);
      out.fill(0, o + (some - a) * TEXEL_POINT_FLOATS, o + (b - a) * TEXEL_POINT_FLOATS);
    }
    o += (b - a) * TEXEL_POINT_FLOATS;
  }
}

/** A chart's unit: its part of the chart, its world box and its plane (normal and offset: n · p = d on it). */
export interface ChartUnitShape {
  readonly rect: ChartRect;
  readonly min: number[];
  readonly max: number[];
  readonly plane: [number, number, number, number];
}


/**
 * How far (voxels of the model's distance field) a surfel's point is lifted
 * off the mesh along its normal: the field's zero level is trilinear over
 * byte-quantized samples, so within about a voxel of the mesh a ray may
 * start inside it and shadow its own surface.
 */
export const SURFEL_LIFT_VOXELS = 1;

const toWorlds = new WeakMap<object, number[]>();

/**
 * The points of `n` of a placed model's surfels: `which` names them (`NONE`:
 * a texel without one), else they are those from `from` on. A frame writes
 * tens of thousands, so nothing is made for each.
 */
function surfelPoints(tile: ModelTile, which: Int32Array | null, from: number, n: number, out: Float32Array, o: number): void {
  const s = tile.set.surfels;
  if (s === null) {
    out.fill(0, o, o + n * TEXEL_POINT_FLOATS);
    return;
  }
  let toWorld = toWorlds.get(tile);
  if (toWorld === undefined) toWorlds.set(tile, (toWorld = invertAffine(tile.worldToLocal)));
  const m = toWorld;
  // Normals go through the inverse transpose: the world → local map's columns.
  const w = tile.worldToLocal;
  const { positions, normals } = s;
  // Off the mesh to where the model's distance field reads outside: its zero level is only as exact as its voxels.
  const lift = SURFEL_LIFT_VOXELS * tile.set.voxel;
  for (let k = 0; k < n; k += 1, o += TEXEL_POINT_FLOATS) {
    const i = which === null ? from + k : which[k]!;
    if (i < 0) {
      for (let r = 0; r < TEXEL_POINT_FLOATS; r += 1) out[o + r] = 0;
      continue;
    }
    const nx = normals[i * 3]!;
    const ny = normals[i * 3 + 1]!;
    const nz = normals[i * 3 + 2]!;
    const px = positions[i * 3]! + nx * lift;
    const py = positions[i * 3 + 1]! + ny * lift;
    const pz = positions[i * 3 + 2]! + nz * lift;
    out[o] = m[0]! * px + m[1]! * py + m[2]! * pz + m[3]!;
    out[o + 1] = m[4]! * px + m[5]! * py + m[6]! * pz + m[7]!;
    out[o + 2] = m[8]! * px + m[9]! * py + m[10]! * pz + m[11]!;
    const x = w[0]! * nx + w[4]! * ny + w[8]! * nz;
    const y = w[1]! * nx + w[5]! * ny + w[9]! * nz;
    const z = w[2]! * nx + w[6]! * ny + w[10]! * nz;
    const len = Math.sqrt(x * x + y * y + z * z) || 1;
    out[o + 3] = x / len;
    out[o + 4] = y / len;
    out[o + 5] = z / len;
  }
}
