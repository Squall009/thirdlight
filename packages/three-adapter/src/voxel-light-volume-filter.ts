/**
 * The light volume update's same-face filter (voxel-light-volume-wgsl.ts writes it from these definitions; this is its
 * CPU twin, used by the update's Node model and held equal to the workgroup's layout by the tests).
 *
 * Each face the update writes is blended into its history, then set against the same face of the four cells beside it
 * along the surface (the two axes across the face's), each neighbour taken against the face's own light as held, so a
 * field the same everywhere stays as it is and no energy moves while bounces build.
 *
 * - **Its share follows the noise, not the update count.** A face's light is a blended mean of its updates' estimates;
 *   the variance of that mean, in units of one update's, is tracked through every blend
 *   ({@link volumeHistoryVariance}: 1 after a replace, falling as the mean holds more), and the rays the face holds are
 *   its rays an update over it. The share is {@link VOLUME_FILTER_STRENGTH} over the square root of the rays held: it
 *   falls as the noise's spread falls, so the filter keeps smoothing while the cells are noisy (a share that fell as
 *   1 / (updates + 1) was a ninth at the settle and nearly nothing refined, while the noise had only halved: the cells'
 *   own noise came back as blotches). A brick's first update after a start takes none: its neighbours may still hold a
 *   light that went.
 * - **It stays on one surface and one side of the cover.** A neighbour counts only where it holds light, a solid lies
 *   behind its face exactly when one lies behind this cell's (a surface's light is filtered with the light of the same
 *   flat surface, never with the open air in front of a window or past an edge), and it lies under cover exactly when
 *   this cell does (a walk straight up from its centre stops within the rays' reach: a room's cells are never set
 *   against the street's through a door or a window, nor the street's ground against the eaves'). Cover is the open
 *   regions' indoors read where the update can read it (the regions live in the derive workers; the walk's occupancy
 *   is on the GPU).
 * - **Every level.** The coarse levels' cells (1, 2, 4 m) are filtered as level 0's are, by their own neighbours,
 *   backing and cover (a coarse cell is solid where any level-0 cell in it stops light).
 *
 * The workgroup (a brick's face) reads what the rule needs once into its memory: a tile of the brick's cells and the
 * ring one cell round it across the face's axis (6 × 6 cells a plane, the brick's 4 planes along the axis), each with
 * its backing and cover; the brick's own cells by their own threads, the ring's 64 cells that are a neighbour by the
 * threads after them.
 */
import { VOLUME_BRICK_VOLUME, VOLUME_INDEX_ROW_BASE, VOLUME_LEVEL_WINDOWS, VOLUME_LEVELS } from './voxel-light-volume-layout';

/**
 * The filter's share at one ray held: a face holding N rays' weight takes this / √N a neighbour (4 rays a face: 0.35 at
 * the second update, about 0.23 at the settle of 8, 0.09 refined at 64). Chosen on the bench room in the update's model
 * against the path-traced reference (vitest `voxel-light-volume-filter.test.ts`): the neighbours' spread at the settle
 * and refined fell clearly while the mean error against the reference did not rise.
 */
export const VOLUME_FILTER_STRENGTH = 1;

/**
 * The most a neighbour takes, whatever the rays held (a tier of one or two rays a face): past about this the four
 * neighbours, read as last written, hold so much of a write that a checkerboard of cells keeps flipping instead of
 * fading (in the model a share of 0.7 at the second update left the settle's spread higher than 0.35 did).
 */
export const VOLUME_FILTER_MAX_SHARE = 0.5;

/**
 * The variance of a face's blended mean, in units of one update's estimate, after an update blended in by `blend` over
 * a history of variance `was` (1 where the estimate replaces what was held).
 */
export function volumeHistoryVariance(was: number, blend: number): number {
  return blend >= 1 ? 1 : (1 - blend) * (1 - blend) * was + blend * blend;
}

/** The rays a face holds: its rays an update over its history's variance. */
export function volumeRaysHeld(rays: number, variance: number): number {
  return rays / Math.max(variance, 1e-6);
}

/** The weight each same-face neighbour takes in a face's write when the face holds `raysHeld` rays' weight (0: none). */
export function volumeFilterShare(raysHeld: number): number {
  return raysHeld > 0 ? Math.min(VOLUME_FILTER_MAX_SHARE, VOLUME_FILTER_STRENGTH / Math.sqrt(raysHeld)) : 0;
}

/** What a cell's face is to the filter: a solid behind it (a surface reads it), and the cell under cover. */
export interface VolumeFilterSide {
  readonly backed: boolean;
  readonly covered: boolean;
}

/** Whether a neighbour holding light counts in a face's filter: the same surface and the same side of the cover. */
export function volumeFilterTakes(mine: VolumeFilterSide, theirs: VolumeFilterSide): boolean {
  return mine.backed === theirs.backed && mine.covered === theirs.covered;
}

/**
 * A face's write after its blend (one channel): `v` blended, `was` its light as held before (the estimate itself at a
 * first update), `sum` and `n` the counted neighbours' light and count, `share` its filter share.
 */
export function volumeFilterWrite(v: number, was: number, sum: number, n: number, share: number): number {
  return Math.max(0, v + (share * (sum - n * was)) / (1 + share * n));
}

/** The cell beside cell `c` (level cells) on the side of face `face`'s back: where a surface reading the face lies. */
export function volumeFaceBack(c: readonly number[], face: number): [number, number, number] {
  const b: [number, number, number] = [c[0]!, c[1]!, c[2]!];
  b[face >> 1] = b[face >> 1]! - ((face & 1) === 1 ? -1 : 1);
  return b;
}

/** The two axes across face `face`'s (the filter's neighbours lie along them), in the WGSL's order. */
export function volumeFilterAxes(face: number): [number, number] {
  const axis = face >> 1;
  return [(axis + 1) % 3, (axis + 2) % 3];
}

/** Cells a plane of the workgroup's tile is across (the brick's 4 and one either side). */
export const VOLUME_FILTER_TILE_SIDE = 6;
/** Cells of the workgroup's tile: 6 × 6 a plane, 4 planes along the face's axis. */
export const VOLUME_FILTER_TILE = VOLUME_FILTER_TILE_SIDE * VOLUME_FILTER_TILE_SIDE * 4;
/** Ring cells that are a neighbour of a brick's cell (a plane's 16: the ring's corners are no one's). */
export const VOLUME_FILTER_RING = 64;

/** The tile's index of a cell at brick-local place `l` (−1 … 4 across, 0 … 3 along the face's axis). */
export function volumeFilterTileIndex(l: readonly number[], face: number): number {
  const [t1, t2] = volumeFilterAxes(face);
  return (l[face >> 1]! * VOLUME_FILTER_TILE_SIDE + l[t2]! + 1) * VOLUME_FILTER_TILE_SIDE + l[t1]! + 1;
}

/** Brick-local place of ring cell `k` (0 … 63, the threads after the brick's cells): a plane's 16 in turn, 4 planes. */
export function volumeFilterRingCell(k: number, face: number): [number, number, number] {
  const [t1, t2] = volumeFilterAxes(face);
  const r = k & 15;
  const l: [number, number, number] = [0, 0, 0];
  l[face >> 1] = k >> 4;
  const s = r & 3;
  const side = r >> 2;
  // Sides: t2 = −1, t2 = 4, t1 = −1, t1 = 4; along each the four cells of the brick's width.
  l[t1] = side < 2 ? s : side === 2 ? -1 : 4;
  l[t2] = side < 2 ? (side === 0 ? -1 : 4) : s;
  return l;
}

/** Brick-local place of cell `cell` (0 … 63) of a brick (x fastest, then y, then z: the update's `brick_cell`). */
export function volumeBrickLocal(cell: number): [number, number, number] {
  return [cell & 3, (cell >> 2) & 3, cell >> 4];
}

/**
 * A brick face's filter as its workgroup takes it: the tile of sides filled from the brick's cells (`side(l)` for each
 * holding cell, null where it holds none) and the ring's 64 (`ringSide(l)`, called only where that cell holds light at
 * this face: its word is not 0), then each holding cell's four neighbours read from the tile. Returns for each of the
 * brick's cells the brick-local places of the neighbours its face counts (null for a cell holding none).
 */
export function volumeWorkgroupFilterTakes(face: number, holds: readonly boolean[], side: (l: readonly number[]) => VolumeFilterSide, ringSide: (l: readonly number[]) => VolumeFilterSide | null): ([number, number, number][] | null)[] {
  const tile: (VolumeFilterSide | null)[] = Array.from({ length: VOLUME_FILTER_TILE }, () => null);
  for (let cell = 0; cell < VOLUME_BRICK_VOLUME; cell++) {
    const l = volumeBrickLocal(cell);
    if (holds[cell] === true) tile[volumeFilterTileIndex(l, face)] = side(l);
  }
  for (let k = 0; k < VOLUME_FILTER_RING; k++) {
    const l = volumeFilterRingCell(k, face);
    tile[volumeFilterTileIndex(l, face)] = ringSide(l);
  }
  const [t1, t2] = volumeFilterAxes(face);
  const out: ([number, number, number][] | null)[] = [];
  for (let cell = 0; cell < VOLUME_BRICK_VOLUME; cell++) {
    if (holds[cell] !== true) {
      out.push(null);
      continue;
    }
    const l = volumeBrickLocal(cell);
    const mine = tile[volumeFilterTileIndex(l, face)]!;
    const takes: [number, number, number][] = [];
    for (let k = 0; k < 4; k++) {
      const n: [number, number, number] = [l[0], l[1], l[2]];
      const t = k >= 2 ? t2 : t1;
      n[t] = n[t]! + ((k & 1) === 1 ? -1 : 1);
      const theirs = tile[volumeFilterTileIndex(n, face)] ?? null;
      if (theirs !== null && volumeFilterTakes(mine, theirs)) takes.push(n);
    }
    out.push(takes);
  }
  return out;
}

/**
 * The filter's WGSL helpers (after the update's `volume_word`, `volume_solid`, `volume_coarse_solid`, `volume_local`,
 * `pool_at`; its entry point fills the tile `filter_tile` in its workgroup memory and reads it).
 */
export const VOLUME_FILTER_WGSL = /* wgsl */ `
const FILTER_TILE_SIDE: i32 = ${VOLUME_FILTER_TILE_SIDE};

/** The word at face f of cell c of \`level\` (0: none held, or its brick not in that level's index). */
fn volume_level_word(level: u32, c: vec3<i32>, f: u32) -> u32 {
  if (level == 0u) { return volume_word(c, f); }
  var o = params.coarse[0].xyz;
  var dims = vec3<i32>(${VOLUME_LEVEL_WINDOWS[1]!.join(', ')});
  var row = ${VOLUME_INDEX_ROW_BASE[1]};
${Array.from({ length: VOLUME_LEVELS - 2 }, (_, k) => k + 2).map((l) => `  if (level == ${l}u) {
    o = params.coarse[${l - 1}].xyz;
    dims = vec3<i32>(${VOLUME_LEVEL_WINDOWS[l]!.join(', ')});
    row = ${VOLUME_INDEX_ROW_BASE[l]};
  }`).join('\n')}
  let b = c >> vec3<u32>(2u);
  if (any(b < o) || any(b >= o + dims)) { return 0u; }
  let s = ((b % dims) + dims) % dims;
  let v = textureLoad(index_tex, vec2<i32>(s.x + dims.x * s.z, row + s.y), 0).x;
  if (v == 0u) { return 0u; }
  return textureLoad(pool, pool_at(v - 1u, volume_local(c), f)).x;
}

/** Whether cell c of \`level\` stops light (a coarse cell: some level-0 cell in it does). */
fn volume_level_solid(level: u32, c: vec3<i32>) -> bool {
  if (level == 0u) { return volume_solid(c); }
  return volume_coarse_solid(level, c);
}

/** A cell's entry in the filter's tile: 0 none (it holds no light to filter with), else 1, 2 a solid behind its face, 4 under cover. */
fn filter_entry(backed: bool, covered: bool) -> u32 {
  return 1u | select(0u, 2u, backed) | select(0u, 4u, covered);
}

/** The tile's index of brick-local place l (−1 … 4 across, 0 … 3 along the face's axis; the twin is volumeFilterTileIndex). */
fn filter_tile_index(l: vec3<i32>, axis: u32) -> u32 {
  let t1 = (axis + 1u) % 3u;
  let t2 = (axis + 2u) % 3u;
  return u32((l[axis] * FILTER_TILE_SIDE + l[t2] + 1) * FILTER_TILE_SIDE + l[t1] + 1);
}

/** Brick-local place of ring cell k (the twin is volumeFilterRingCell). */
fn filter_ring_cell(k: u32, axis: u32) -> vec3<i32> {
  let t1 = (axis + 1u) % 3u;
  let t2 = (axis + 2u) % 3u;
  let r = k & 15u;
  let s = i32(r & 3u);
  let side = r >> 2u;
  var l = vec3<i32>(0);
  l[axis] = i32(k >> 4u);
  l[t1] = select(select(4, -1, side == 2u), s, side < 2u);
  l[t2] = select(s, select(4, -1, side == 0u), side < 2u);
  return l;
}
`;
