/**
 * Culling instanced copies against the depth pyramid, without a GPU: the
 * rules `occlusion-instances.ts` runs in compute and the CPU references the
 * tests hold them to.
 *
 * Every culled draw has a range of copies in shared pools, each copy at its
 * slot, and its drawn order (the slot at each place: what the view sees
 * first, nearest first). A frame tests its first `n` places (the copies in
 * the frustum) in two steps:
 *
 * 1. Before the first pass: every copy but those tested hidden in the frame
 *    before, in their order, makes the first pass's list (only for a draw the
 *    first pass draws, an occluder; a draw new to the pools counts every copy
 *    visible). What is kept for a copy names the frame it was last tested in,
 *    so a copy not tested last frame (out of the view, new to a list, a
 *    frame without the test) is drawn whatever it held.
 * 2. After the pyramid: each copy's sphere is tested against this frame's
 *    pyramid; its answer is kept for the next frame, and the visible copies
 *    the first pass did not draw make the second pass's list.
 *
 * The second pass draws that list only for the draws that keep it (`same`,
 * and rows tested as boxes: a terrain node or a large surface missing for a
 * frame is a hole in the world). Every other draw's late copies are drawn by
 * the next frame's first pass: a copy uncovered this frame shows one frame
 * late, and the second pass hands three only what draws after the pyramid.
 * A cut (another camera or lens, a long move, a sharp turn) draws every
 * copy first; the late test grows each sphere by the camera's travel since the
 * last frame, so what it keeps leans to drawn.
 *
 * So with `same` every copy visible in the finished frame is drawn once: drawn
 * in the first pass, or else not hidden by the first pass's depth (which is
 * only ever farther than the finished frame's) and drawn in the second. A list
 * keeps the copies' order and names them by their place in the draw's order;
 * the vertex stage reads the slot at that place and the copy's 16 floats at
 * that slot as written, so its paint slot (the matrix's fourth row) travels
 * with it unchanged.
 *
 * The pictures of a split screen take these steps one after another, each
 * against its own pyramid. A draw's `n` copies are then those in any of the
 * pictures' views, so the first list holds what lies in the picture's own
 * alone, and the answers are kept for each view: a bit of the one word a copy
 * has ({@link hiddenBefore}, {@link keptAfter}).
 *
 * Depth is compared as the pyramid stores it (standard and logarithmic
 * depth: larger is farther; reversed Z: smaller), with a margin that only
 * ever keeps a copy.
 */
import { occludeeClassOf, OCCLUSION_MIN_TRIANGLES } from '@thirdlight/runtime';
import { pageFlagOn } from '@thirdlight/shared';

import { INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import { farNdcDepthCpu } from './far-depth';
import { fartherDepth, type PyramidLayout } from './occlusion-pyramid-rule';
import type { RangeAllocator } from './range-allocator';
import { MOST_VIEWS } from './view-cull';

/**
 * Whether an instanced draw is worth culling copy by copy: opaque, worth a
 * test by the runtime's rule, and drawing at least
 * `OCCLUSION_MIN_TRIANGLES` with every copy it holds. A draw of one
 * copy (copies drawn per room often are) is tested as its one copy; the
 * runtime calls it a whole draw, which no other path culls.
 */
export function copiesWorthCulling(triangles: number, copies: number, transparent: boolean): boolean {
  return !transparent && occludeeClassOf({ kind: 'instanced', triangles, items: copies, screenShare: 0 }) !== 'never';
}

/**
 * Whether an instanced draw's copies in view this frame are worth its test: they draw at least
 * `OCCLUSION_MIN_TRIANGLES` together (else it is drawn whole that frame). Both paths ask it.
 */
export function copiesInViewWorthCulling(copiesInView: number, triangles: number): boolean {
  return copiesInView * triangles >= OCCLUSION_MIN_TRIANGLES;
}

/** Floats a copy's matrix takes in the pools (column-major, as drawn: the drawn buffer's own layout). */
export const COPY_FLOATS = INSTANCE_MATRIX_FLOATS;

/**
 * Where a copy tested as a box keeps it in its 16 floats (terrain nodes, which use the first eight, and draws
 * culled whole, which use none): its world box's min xyz from this float, its max xyz four floats later.
 */
export const COPY_BOX_FLOAT = 8;
/** Where a far draw's copy says which pictures (bits by their numbers) leave it out: their near field draws there. */
export const COPY_LEFT_OUT_FLOAT = COPY_BOX_FLOAT + 7;

/** The WebGPU limits a pool of copies is bound under (structural: a GPUSupportedLimits). */
export interface PoolDeviceLimits {
  readonly maxStorageBufferBindingSize?: number;
  readonly maxBufferSize?: number;
}

/**
 * The most copies a pool may hold on a device: its largest per-copy buffer (the matrices, {@link COPY_FLOATS}
 * floats a copy) bound whole must stay within the storage binding and buffer size limits (null limits: no bound
 * known). A pool past it is refused, not made: past the binding limit the GPU refuses the bind group and draws
 * nothing, with no error the page sees.
 */
export function poolCopiesLimit(limits: PoolDeviceLimits | null | undefined): number {
  const bytes = Math.min(limits?.maxStorageBufferBindingSize ?? Number.POSITIVE_INFINITY, limits?.maxBufferSize ?? Number.POSITIVE_INFINITY);
  return Number.isFinite(bytes) ? Math.floor(bytes / (COPY_FLOATS * 4)) : Number.POSITIVE_INFINITY;
}

/** u32 a place of a pool's lists takes (its place in each of a draw's two passes' lists): the largest buffer kept by place. */
export const LIST_WORDS = 2;

/** As {@link poolCopiesLimit}, for the pool of places (lists, their order, the copies' state). */
export function poolPlacesLimit(limits: PoolDeviceLimits | null | undefined): number {
  // One word ahead of the lists says which pass reads them.
  return Math.floor((poolCopiesLimit(limits) * COPY_FLOATS - 1) / LIST_WORDS);
}

/** From this many copies in the pools on, a scene counts as large ({@link largeScenePools}). */
export const LARGE_SCENE_COPIES = 65_536;
/** The share of the graphics memory a game may take that a large scene's pools get at once, and the most they get so (bytes). */
const LARGE_SCENE_SHARE = 1 / 48;
const LARGE_SCENE_MOST_BYTES = 256 * 1024 * 1024;
/** Rows a large scene's tables hold from the start (each some 400 bytes in all; a city lists about a thousand). */
export const LARGE_SCENE_ROWS = 4096;
/** Places in lists a stored copy takes, about: each draw that may list it has one for it. */
const PLACES_A_COPY = 2;
/** What a copy (its matrix, its sphere) and a place (its slot, its state, its lists) take in the pools' buffers (bytes). */
export const COPY_BYTES = COPY_FLOATS * 4 + 16;
export const PLACE_BYTES = 4 + 4 + LIST_WORDS * 4;

/**
 * The copies and places a large scene's pools hold from the start where a game may take `bytes` of graphics memory.
 *
 * Every draw that reads a pool is bound anew once the pool is another buffer: hundreds of draws at once, in a scene
 * large enough to fill one, which is one late picture. Pools that double as a city streams in do that again and again,
 * the last times while it is already being walked through. A scene past {@link LARGE_SCENE_COPIES} is one that goes on
 * growing: its pools take a small share of what the graphics card has in one step, behind its loading screen.
 */
export function largeScenePools(bytes: number): { copies: number; places: number } {
  const copies = Math.floor(Math.min(LARGE_SCENE_MOST_BYTES, bytes * LARGE_SCENE_SHARE) / (COPY_BYTES + PLACES_A_COPY * PLACE_BYTES));
  return { copies, places: copies * PLACES_A_COPY };
}

/**
 * A copy is hidden only when its nearest depth is past the pyramid's
 * farthest by more than this (in depth units): a 24-bit depth buffer
 * rounds a surface's depth by 2^-24, which must never cull a copy whose
 * fragments would pass the depth test.
 */
export const HIDDEN_DEPTH_MARGIN = 2 ** -20;
/** The nearest point of a copy's sphere is moved this much nearer (metres, plus a share of its distance) before its depth is taken. */
export const HIDDEN_NEAR_MARGIN_M = 1e-3;
export const HIDDEN_NEAR_MARGIN_SHARE = 1e-4;

/**
 * What asked a pool for places it cannot hold within its limit: each named once, in the diagnostics and as a
 * Problem (it is drawn without the culled table, or not at all for a copy set, instead of every draw going black).
 */
export class PoolRefusals {
  private readonly refused = new Set<string>();

  constructor(
    private readonly copies: RangeAllocator,
    private readonly places: RangeAllocator,
    private readonly onProblem?: (code: string, message: string) => void,
  ) {}

  tell(what: string, places: number): void {
    if (this.refused.has(what)) return;
    this.refused.add(what);
    // The pool nearer its limit is the one that refused.
    const full = this.places.size / this.places.limit > this.copies.size / this.copies.limit;
    const a = full ? this.places : this.copies;
    this.onProblem?.('copy_pool_limit', `${what} was refused ${places} places in the instance pools: they hold ${a.size} of the ${a.limit} ${full ? 'list places' : 'copies'} the GPU's storage binding limit allows (${a.freeCopies()} free); it is not drawn by the culled table`);
  }

  names(): string[] {
    return [...this.refused];
  }
}

/**
 * How the copies the pyramid admits after the first pass are drawn: `next`, by the next frame's first pass (the
 * second pass draws no copies but boxes'); `same`, by this frame's second pass (every copy in the frame it is seen,
 * each row handed to three twice); `tight`, as `next` without the travel's growth (a measurement's A/B).
 */
export type LateCopies = 'next' | 'same' | 'tight';

/** The page flag that picks it (`?lateCopies=same|tight`; absent or anything else: `next`). */
export const LATE_COPIES_URL_PARAM = 'lateCopies';

export function lateCopiesFromUrl(search: string): LateCopies {
  const v = new URLSearchParams(search).get(LATE_COPIES_URL_PARAM);
  return v === 'same' || v === 'tight' ? v : 'next';
}

/**
 * How copy rows find their per-draw table entry: `first-instance` reads
 * `rangeToRow[instance_index]` (requires the WebGPU `indirect-first-instance`
 * feature); `per-row` draws one render object per row whose only per-object
 * value is its row index, reading the same per-draw table.
 */
export type CopyMergedPath = 'first-instance' | 'per-row';

/** Page flag that forces the per-row path (`?rowMerge=off`; on by default). */
export const ROW_MERGE_URL_PARAM = 'rowMerge';

/** Whether the page's query string leaves row merging enabled (default true). */
export function rowMergeFromUrl(search: string): boolean {
  return pageFlagOn(search, ROW_MERGE_URL_PARAM);
}

/** Whether `renderer`'s device draws an indirect draw's instances from a first one (a shared draw's rows are found by it). */
export function drawsFirstInstance(renderer: unknown): boolean {
  const device = (renderer as { backend?: { device?: { features?: { has?(name: string): boolean } } | null } } | null)?.backend?.device;
  return device?.features?.has?.('indirect-first-instance') === true;
}

/** Choose the copy-row lookup path once from the device feature and page flag. */
export function selectCopyMergedPath(deviceHasFirstInstance: boolean, allowMerge: boolean): CopyMergedPath {
  return deviceHasFirstInstance && allowMerge ? 'first-instance' : 'per-row';
}

/** A camera move longer than this since the last frame (m) is a cut: every copy is drawn in the first pass. */
export const VIEW_CUT_MOVE_M = 16;
/** A turn sharper than this since the last frame (degrees) is a cut too. */
export const VIEW_CUT_TURN_DEG = 45;

/**
 * What is kept of a copy is one word: a bit for each view that tested it hidden in the last frame that tested it, a
 * bit for each that had in the frame before that one (what the views drawn later in a frame go by), and above them
 * that frame's stamp. A view whose bit is not set drew it, or did not test it: 0 is a copy never tested.
 */
export const KEPT_VIEWS = (1 << MOST_VIEWS) - 1;
export const KEPT_STAMP_SHIFT = 2 * MOST_VIEWS;
/** The stamps there are: they come round again after some days of frames, where an answer that old may count once. */
export const KEPT_STAMPS = 2 ** (32 - KEPT_STAMP_SHIFT);

/** The views (bits) that tested a copy hidden in the frame before `stamp`, by the word kept of it. */
export function hiddenBefore(kept: number, stamp: number): number {
  const at = kept >>> KEPT_STAMP_SHIFT;
  if (at === stamp) return (kept >>> MOST_VIEWS) & KEPT_VIEWS;
  return at === (stamp + KEPT_STAMPS - 1) % KEPT_STAMPS ? kept & KEPT_VIEWS : 0;
}

/** The word kept of a copy once the view of bit `view` has tested it in frame `stamp`. */
export function keptAfter(kept: number, stamp: number, view: number, hidden: boolean): number {
  const others = kept >>> KEPT_STAMP_SHIFT === stamp ? kept & ~view : (stamp << KEPT_STAMP_SHIFT) | (hiddenBefore(kept, stamp) << MOST_VIEWS);
  return (others | (hidden ? view : 0)) >>> 0;
}

/** Whether this frame's second pass draws a first-pass row's late copies (else the next frame's first pass does). */
export function lateDrawnSamePass(row: { readonly firstPass: boolean; readonly box: boolean }, mode: LateCopies): boolean {
  return row.firstPass && (mode === 'same' || row.box);
}

/** A view as the cut and travel compare it: its camera, projection (16 numbers), eye and forward direction (world). */
export interface ViewPose {
  readonly camera: object;
  readonly projection: ArrayLike<number>;
  readonly eye: readonly [number, number, number];
  readonly forward: readonly [number, number, number];
}

/**
 * Whether `now` is a cut from `prev` (none: the first frame is one): another camera or lens, a long move or a sharp turn.
 * Another depth range is none (the projection's third row: the far plane follows how far a world is seen, every frame
 * of a walk): what it brings into view was not tested, so it is drawn first whatever it held.
 */
export function viewCut(prev: ViewPose | null, now: ViewPose): boolean {
  if (prev === null || prev.camera !== now.camera) return true;
  for (let i = 0; i < 16; i += 1) if (i % 4 !== 2 && prev.projection[i] !== now.projection[i]) return true;
  if (Math.hypot(now.eye[0] - prev.eye[0], now.eye[1] - prev.eye[1], now.eye[2] - prev.eye[2]) > VIEW_CUT_MOVE_M) return true;
  const dot = now.forward[0] * prev.forward[0] + now.forward[1] * prev.forward[1] + now.forward[2] * prev.forward[2];
  return dot < Math.cos((VIEW_CUT_TURN_DEG * Math.PI) / 180);
}

/** How much the late test grows each copy's sphere this frame (m): the eye's travel since the last frame, under `next` only. */
export function lateTravel(prev: ViewPose | null, now: ViewPose, mode: LateCopies): number {
  if (mode !== 'next' || prev === null) return 0;
  return Math.hypot(now.eye[0] - prev.eye[0], now.eye[1] - prev.eye[1], now.eye[2] - prev.eye[2]);
}

/** One draw's step in a frame, as the compute passes see it. */
export interface CopyStep {
  /** Copies tested (the first `n` of the draw's order: those in the frustum). */
  readonly n: number;
  /** Whether the first pass draws this draw (an occluder); else only the second does. */
  readonly firstPass: boolean;
  /** New to the pools: no answer kept yet (every copy counts as visible last frame). */
  readonly fresh: boolean;
  /** Each tested copy's slot (its place in the draw's own slots), by its place in the order. */
  readonly slots: ArrayLike<number>;
  /** The word kept by slot ({@link hiddenBefore}); written by {@link secondPassList}. */
  readonly visible: Uint32Array;
  /** This frame's stamp, the view's bit, and whether its first pass leaves out what it tested hidden in the frame before (not after a cut). */
  readonly stamp: number;
  readonly view: number;
  readonly hides: boolean;
  /** Whether the copy at a place lies in the view, where the draw holds those of several (absent: it holds this view's alone). */
  readonly inView?: (place: number) => boolean;
}

const drawnFirst = (s: CopyStep, slot: number): boolean => s.firstPass && (s.fresh || !s.hides || (hiddenBefore(s.visible[slot]!, s.stamp) & s.view) === 0);

/** The first pass's list: the places, in order, of the copies in view that the frame before did not test hidden (none for a draw the first pass does not draw). */
export function firstPassList(s: CopyStep): number[] {
  const out: number[] = [];
  for (let p = 0; p < s.n; p += 1) if (drawnFirst(s, s.slots[p]!) && s.inView?.(p) !== false) out.push(p);
  return out;
}

/**
 * The late list from this frame's test (`seen(p)`: copy at place p not hidden by the pyramid, `'off'` when its bounds
 * do not lie wholly on the screen: off it, or across its edge): the visible copies the first pass did not draw, in
 * order. Keeps each tested copy's answer for the next frame. Bounds not wholly on the screen are kept as not hidden:
 * what of them a turn brings into view was never tested, so it is drawn first.
 */
export function secondPassList(s: CopyStep, seen: (place: number) => boolean | 'off'): number[] {
  const out: number[] = [];
  for (let p = 0; p < s.n; p += 1) {
    const slot = s.slots[p]!;
    const was = drawnFirst(s, slot);
    const answer = seen(p);
    const now = answer === true;
    s.visible[slot] = keptAfter(s.visible[slot]!, s.stamp, s.view, !now && answer !== 'off');
    if (now && !was) out.push(p);
  }
  return out;
}

/**
 * The 16 floats the vertex stage reads for list entry `i` of a draw whose range starts at `base`: the slot its
 * order (`slots`, by place, the pools' own) holds at the listed place, and the copy there as written (the paint
 * slot rides in float 3).
 */
export function listedCopy(pool: Float32Array, slots: ArrayLike<number>, base: number, list: readonly number[], i: number): Float32Array {
  const at = (base + slots[base + list[i]!]!) * COPY_FLOATS;
  return pool.slice(at, at + COPY_FLOATS);
}

/** What a sphere is tested with: the view (column-major view and projection matrices), its planes, the depth buffer's kind and the pyramid. */
export interface SphereTest {
  readonly view: ArrayLike<number>;
  readonly projection: ArrayLike<number>;
  readonly near: number;
  readonly far: number;
  readonly perspective: boolean;
  readonly reversed: boolean;
  readonly logarithmic: boolean;
  readonly layout: PyramidLayout;
  readonly pyramid: ArrayLike<number>;
}

/** The depth buffer's value at view-space z (negative ahead), as three writes it on WebGPU (z from 0 near to 1 far; reversed: 1 to 0). */
export function depthOfViewZ(viewZ: number, t: Pick<SphereTest, 'near' | 'far' | 'perspective' | 'reversed' | 'logarithmic'>): number {
  const { near, far } = t;
  if (t.perspective && t.logarithmic) return Math.log2(-viewZ / near) / Math.log2(far / near);
  const d = t.perspective ? ((near + viewZ) * far) / ((far - near) * viewZ) : (viewZ + near) / (near - far);
  return t.reversed ? 1 - d : d;
}

/**
 * The finest pyramid level whose 2 × 2 texels cover pixel columns x0..x1 and rows y0..y1 (each texel of level L
 * covers 2^(L+1) pixels a side). It starts at the level whose texels are at least half the rectangle's pixels, where
 * the rectangle spans two or three texels, and goes one coarser only for three: starting where one texel holds the
 * whole rectangle reads texels up to twice as wide as needed, and a draw just behind a wall's edge then reads the
 * sky beyond it, so it is culled at one render size and not at another.
 */
export function levelFor(x0: number, x1: number, y0: number, y1: number, levels: number): number {
  const span = Math.max(x1 - x0, y1 - y0);
  let l = span > 0 ? Math.max(0, Math.ceil(Math.log2(span + 1)) - 2) : 0;
  if ((x1 >> (l + 1)) - (x0 >> (l + 1)) > 1 || (y1 >> (l + 1)) - (y0 >> (l + 1)) > 1) l += 1;
  return Math.min(l, levels - 1);
}

const mul4 = (m: ArrayLike<number>, x: number, y: number, z: number): [number, number, number, number] => [
  m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
  m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
  m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
  m[3]! * x + m[7]! * y + m[11]! * z + m[15]!,
];

/**
 * Whether a world-space sphere (centre, radius) may show a pixel: false only
 * when the pyramid's farthest depth over every pixel its projection can
 * touch is nearer than the sphere's nearest point. A sphere reaching the near
 * plane is always kept.
 */
export function sphereMayShow(t: SphereTest, cx: number, cy: number, cz: number, r: number): boolean {
  const [vx, vy, vz] = mul4(t.view, cx, cy, cz);
  const corners: [number, number, number][] = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) corners.push([vx + sx * r, vy + sy * r, vz + sz * r]);
  return rectMayShow(t, corners, vz + r);
}

/**
 * Whether a world-space box (min xyz, max xyz) may show a pixel: the same
 * test over its eight corners (a flat terrain node or a long wall is far
 * tighter as a box than as its sphere). `farDepth`: the box's draw writes
 * the far draws' depth (far-depth.ts), so its nearest point is compared in
 * that mapping.
 */
export function boxMayShow(t: SphereTest, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, farDepth = false): boolean {
  const corners: [number, number, number][] = [];
  let nearest = -Infinity;
  for (const x of [x0, x1]) {
    for (const y of [y0, y1]) {
      for (const z of [z0, z1]) {
        const [vx, vy, vz] = mul4(t.view, x, y, z);
        corners.push([vx, vy, vz]);
        nearest = Math.max(nearest, vz);
      }
    }
  }
  return rectMayShow(t, corners, nearest, farDepth);
}

/**
 * The test both bounds share: `corners` (view space) bound what may be drawn,
 * `nearest` is the view-space z of its nearest point (negative ahead). Hidden
 * when its projection lies wholly off the screen (the frustum's sides) or all
 * of it is behind the near plane, or when that point, moved a margin nearer, is
 * past the pyramid's farthest depth over every pixel the corners' projection
 * covers.
 */
function rectMayShow(t: SphereTest, corners: readonly (readonly [number, number, number])[], nearest: number, farDepth = false): boolean {
  const nearZ = nearest + HIDDEN_NEAR_MARGIN_M - nearest * HIDDEN_NEAR_MARGIN_SHARE;
  if (-nearZ <= t.near) return corners.some(([, , z]) => -z > t.near);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [vx, vy, vz] of corners) {
    const c = mul4(t.projection, vx, vy, vz);
    const nx = c[0] / c[3];
    const ny = c[1] / c[3];
    x0 = Math.min(x0, nx);
    x1 = Math.max(x1, nx);
    y0 = Math.min(y0, ny);
    y1 = Math.max(y1, ny);
  }
  // Every corner is ahead of the near plane here, so the projection bounds the bounds' pixels.
  if (x1 < -1 || x0 > 1 || y1 < -1 || y0 > 1) return false;
  const clamp = (v: number): number => Math.min(1, Math.max(0, v));
  const W = t.layout.sourceWidth;
  const H = t.layout.sourceHeight;
  const px0 = Math.min(Math.floor(clamp(x0 * 0.5 + 0.5) * W), W - 1);
  const px1 = Math.min(Math.floor(clamp(x1 * 0.5 + 0.5) * W), W - 1);
  const py0 = Math.min(Math.floor(clamp(0.5 - y1 * 0.5) * H), H - 1);
  const py1 = Math.min(Math.floor(clamp(0.5 - y0 * 0.5) * H), H - 1);
  const l = levelFor(px0, px1, py0, py1, t.layout.levels.length);
  const lv = t.layout.levels[l]!;
  const tx0 = Math.min(px0 >> (l + 1), lv.width - 1);
  const tx1 = Math.min(px1 >> (l + 1), lv.width - 1);
  const ty0 = Math.min(py0 >> (l + 1), lv.height - 1);
  const ty1 = Math.min(py1 >> (l + 1), lv.height - 1);
  const at = (x: number, y: number): number => t.pyramid[lv.offset + y * lv.width + x]!;
  const far = fartherDepth(fartherDepth(at(tx0, ty0), at(tx1, ty0), t.reversed), fartherDepth(at(tx0, ty1), at(tx1, ty1), t.reversed), t.reversed);
  const d = farDepth ? farNdcDepthCpu(nearZ, t.projection, t.far) : depthOfViewZ(nearZ, t);
  return t.reversed ? !(d < far - HIDDEN_DEPTH_MARGIN) : !(d > far + HIDDEN_DEPTH_MARGIN);
}
