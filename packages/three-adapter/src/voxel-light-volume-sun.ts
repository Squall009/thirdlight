/**
 * The sun's first bounce sampled at its source: the sun-lit faces under cover (a room's floor lit through its window,
 * the window's sill) of each kept level-0 brick as emitters the cells under cover round it aim a ray at (next-event
 * estimation), so a small sun patch indoors is found by every update of the cells round it instead of by the few rays
 * that happen to meet it.
 *
 * - **A brick's sun records.** A level-0 brick keeps three, one an axis (its facing toward the sun). A record is the
 *   faces of one plane of the brick (of its four along the axis, the one whose lit faces give most) between an open
 *   cell under cover (a walk straight up from it stops within the rays' reach) and the solid behind it, each lit by
 *   the share of its four points whose walk toward the sun passes: which of the plane's 4 × 4 faces it counts (a
 *   mask), and their light given off (the bounce colour × the sun on them / π) times their area summed (its power),
 *   spread over the counted faces' bounding rectangle, as a glowing brick's emitter is. The update writes them: the
 *   workgroup of a level-0 brick's face toward the sun makes that axis's record, so it follows the sun, an edit and a
 *   look switch as the brick's light does. Faces open to the sky are left out: outdoors the sun's bounce comes from
 *   wide sunny ground the rays find well, and a room's cells must not aim at the street behind their wall.
 * - **What a brick's face picks.** The workgroup of a brick's face f weighs the records of the box of bricks within
 *   {@link VOLUME_SUN_REACH_BRICKS} of it that have a slot (power over the squared distance from the brick's centre;
 *   none of facing f, none wholly behind the brick's faces f, none whose lit side the brick is wholly behind) and keeps
 *   the {@link VOLUME_SUN_PICKS} that weigh most (a packed maximum: equal weights, the later candidate).
 * - **The aimed ray.** A cell under cover casts one ray more than its tier's, aimed at the picks: each pick's light on
 *   the cell's face without its shadow (π L × the form factor to its rectangle), one pick chosen by that light and a
 *   walk to a point of it (its own sequence, {@link volumeSunAimNumbers}): that light × the walk's pass / its share,
 *   added to π × the mean of the face's rays. An extra ray, not one of the tier's: in a room lit mostly by the sky
 *   through its windows the rays' share of the sky must not fall (taking one of four rays for the sun raised the
 *   room's blotches on the town's noon). A cell open to the sky casts its rays as before.
 * - **Counted once.** A ray of an aiming cell that meets a face a picked record counts (its brick, plane, facing and
 *   mask bit) takes no sun there: the aimed ray counts it. Faces no pick counts (past the reach, past the picks, no
 *   point of them lit, a brick with no slot) are found by the rays, as all of them were before. Which records are
 *   picked hangs on fixed points of the faces, never on the rays' numbers, so no face is counted by both on a draw.
 *
 * This module is the CPU twin of the update's WGSL for all of it (voxel-light-volume-sun-wgsl.ts and the update's
 * entry point in voxel-light-volume-wgsl.ts), held to it by tests.
 */
import { VOLUME_BRICK_CELLS, VOLUME_BRICK_M } from './voxel-light-volume-layout';
import { volumeGlowFormFactor } from './voxel-light-volume-emitters';
import { volumeRayUv } from './voxel-light-volume-lanes';

/** Words a sun record takes: its faces (mask, plane, facing; {@link volumeSunWord}) and its power (rgb). */
export const VOLUME_SUN_RECORD_WORDS = 4;
/** Records a brick keeps: one an axis (its facing toward the sun). */
export const VOLUME_SUN_RECORDS = 3;
/** Bricks (each axis, either way) round a brick whose sun records its faces pick from: a room's sun patch 4 m off. */
export const VOLUME_SUN_REACH_BRICKS = 2;
/** Bricks a side of the box a brick's face picks from. */
export const VOLUME_SUN_SIDE = 2 * VOLUME_SUN_REACH_BRICKS + 1;
/** The records a brick's face can pick from: an axis's of each brick of the box. */
export const VOLUME_SUN_CANDIDATES = VOLUME_SUN_SIDE ** 3 * 3;
/** Records a brick's face picks (the aimed ray chooses among them by their light on the cell's face). */
export const VOLUME_SUN_PICKS = 4;
/** Low bits of a packed weight that carry the candidate's number (the weights' maximum is taken over the packed words). */
export const VOLUME_SUN_PACK_BITS = 9;
/** Points of a face whose walks toward the sun say how much of it is lit (2 × 2, a quarter of the face each). */
export const VOLUME_SUN_FACE_POINTS = 4;

type V3 = [number, number, number];
const f32 = Math.fround;

if (VOLUME_SUN_CANDIDATES > 1 << VOLUME_SUN_PACK_BITS) throw new Error('the sun candidates outgrow their packed number');

/** The grey of an rgb (what candidates and choices are weighed by), f32 as the update's. */
export const volumeSunGrey = (c: readonly number[]): number => f32(f32(f32(c[0]! + c[1]!) + c[2]!) / 3);

/** The unit normal of facing `g`. */
export function volumeFacingNormal(g: number): V3 {
  const n: V3 = [0, 0, 0];
  n[g >> 1] = (g & 1) === 1 ? -1 : 1;
  return n;
}

/**
 * A record's first word: the faces it counts (bit `i1 + 4 i2` for the face at `i1` along the axis's first tangent and
 * `i2` along its second, within the brick), the plane (the open cells' place along the axis in the brick, 0 … 3) and
 * whether it faces down the axis. Under 2^19: exact in an f32.
 */
export function volumeSunWord(mask: number, plane: number, negative: boolean): number {
  return mask | (plane << 16) | ((negative ? 1 : 0) << 18);
}

/** A record's faces, plane and facing sign from its first word. */
export function volumeSunUnword(word: number): { readonly mask: number; readonly plane: number; readonly negative: boolean } {
  return { mask: word & 0xffff, plane: (word >>> 16) & 3, negative: ((word >>> 18) & 1) === 1 };
}

/** What a sun record's build reads of the world (the update's walk, solidity and bounce colours). */
export interface VolumeSunWorld {
  /** A level-0 cell stops light. */
  solid(x: number, y: number, z: number): boolean;
  /** What of the light from `len` m along `d` reaches `q` (0 where something stops it). */
  pass(q: readonly number[], d: readonly number[], len: number): number;
  /** The colour bounced by the solid across face `face` of open cell `air`. */
  albedo(air: readonly number[], face: number): readonly number[];
}

/**
 * Point `k` (0 … {@link VOLUME_SUN_FACE_POINTS} − 1) of the face between open cell `c` and the solid behind it against
 * facing `g`: the centres of the face's quarters. Fixed points, not a sequence: which records a brick picks must not
 * hang on the numbers its rays draw, or a face lit on a draw would be counted by the aimed ray when picked and by the
 * rays when not (a patch's edge counted up to twice).
 */
export function volumeSunFacePoint(c: readonly number[], g: number, k: number): V3 {
  const axis = g >> 1;
  const sgn = (g & 1) === 1 ? -1 : 1;
  const p: V3 = [(c[0]! + 0.5) * 0.5, (c[1]! + 0.5) * 0.5, (c[2]! + 0.5) * 0.5];
  p[axis] = p[axis]! - sgn * 0.25;
  p[(axis + 1) % 3] = p[(axis + 1) % 3]! + ((k & 1) === 0 ? -0.125 : 0.125);
  p[(axis + 2) % 3] = p[(axis + 2) % 3]! + ((k & 2) === 0 ? -0.125 : 0.125);
  return p;
}

/** Whether open cell `c` of `level` (0: 0.5 m cells) lies under cover: a walk straight up from its centre stops within `reach` metres. */
export function volumeSunCovered(w: Pick<VolumeSunWorld, 'pass'>, c: readonly number[], reach: number, level = 0): boolean {
  const m = 0.5 * 2 ** level;
  return !(w.pass([(c[0]! + 0.5) * m, (c[1]! + 0.5) * m, (c[2]! + 0.5) * m], [0, 1, 0], reach) > 0);
}

/**
 * Level-0 brick `b`'s sun record for facing `g` ({@link VOLUME_SUN_RECORD_WORDS} words, all 0 where no face under cover
 * is lit, `g` faces away from the sun or it is off): its cells in cell order (x fastest, then y, then z), each open one
 * under cover ({@link volumeSunCovered}, `coverReach`) with a solid behind its face against `g` a face, lit by the
 * share of its four points (lifted 1 cm) whose walk toward the sun passes. Of the brick's four planes along the axis
 * it keeps the one whose lit faces give most (the first of equals). `sun`: the pass's 7 words (toward it, on, colour ×
 * intensity); `sunReach` its walk's metres.
 */
export function volumeSunRecord(w: VolumeSunWorld, b: readonly number[], g: number, sun: ArrayLike<number>, sunReach: number, coverReach: number): Float32Array {
  const out = new Float32Array(VOLUME_SUN_RECORD_WORDS);
  const axis = g >> 1;
  const sgn = (g & 1) === 1 ? -1 : 1;
  const ns = f32(sun[axis]! * sgn);
  if (!(sun[3]! > 0.5) || !(ns > 0)) return out;
  const t1 = (axis + 1) % 3;
  const t2 = (axis + 2) % 3;
  // Per plane: power and the faces counted.
  const power = Array.from({ length: 4 }, () => [0, 0, 0]);
  const mask = [0, 0, 0, 0];
  const s = [sun[0]!, sun[1]!, sun[2]!];
  for (let cell = 0; cell < VOLUME_BRICK_CELLS ** 3; cell++) {
    const c = [b[0]! * 4 + (cell & 3), b[1]! * 4 + ((cell >> 2) & 3), b[2]! * 4 + (cell >> 4)];
    const back = [...c];
    back[axis] = back[axis]! - sgn;
    if (w.solid(c[0]!, c[1]!, c[2]!) || !w.solid(back[0]!, back[1]!, back[2]!) || !volumeSunCovered(w, c, coverReach)) continue;
    let tr = 0;
    for (let k = 0; k < VOLUME_SUN_FACE_POINTS; k++) {
      const p = volumeSunFacePoint(c, g, k);
      p[axis] = p[axis]! + sgn * 0.01;
      tr = f32(tr + w.pass(p, s, sunReach));
    }
    if (!(tr > 0)) continue;
    const a = w.albedo(c, g);
    const pl = c[axis]! & 3;
    // The face's light given off × its area: the bounce colour × the sun on it / π × a quarter of a square metre,
    // the share of its points lit.
    const lit = f32(f32(ns * tr) * f32(0.25 / (VOLUME_SUN_FACE_POINTS * Math.PI)));
    for (let ch = 0; ch < 3; ch++) power[pl]![ch] = f32(power[pl]![ch]! + f32(f32(a[ch]! * sun[4 + ch]!) * lit));
    mask[pl] = mask[pl]! | (1 << ((c[t1]! & 3) + 4 * (c[t2]! & 3)));
  }
  let best = -1;
  for (let plane = 0; plane < 4; plane++) {
    const e = volumeSunGrey(power[plane]!);
    if (e > 0 && (best < 0 || e > volumeSunGrey(power[best]!))) best = plane;
  }
  if (best >= 0) out.set([volumeSunWord(mask[best]!, best, sgn < 0), ...power[best]!]);
  return out;
}

/** A record's facing (0 … 5) on `axis`. */
export const volumeSunFacing = (rec: ArrayLike<number>, axis: number): number => axis * 2 + (volumeSunUnword(rec[0]!).negative ? 1 : 0);

/**
 * Record `rec` of level-0 brick `b` on `axis` as the emitters' form factor takes it: the bounding rectangle of its
 * faces in their plane (centre, u and v, u × v along its facing: the lit side) and its area.
 */
export function volumeSunRect(rec: ArrayLike<number>, b: readonly number[], axis: number): { c: V3; u: V3; v: V3; area: number } {
  const { mask, plane, negative } = volumeSunUnword(rec[0]!);
  const t1 = (axis + 1) % 3;
  const t2 = (axis + 2) % 3;
  const lo = [4, 4];
  const hi = [-1, -1];
  for (let i = 0; i < 16; i++) {
    if (((mask >>> i) & 1) === 0) continue;
    lo[0] = Math.min(lo[0]!, i & 3);
    hi[0] = Math.max(hi[0]!, i & 3);
    lo[1] = Math.min(lo[1]!, i >> 2);
    hi[1] = Math.max(hi[1]!, i >> 2);
  }
  const c: V3 = [0, 0, 0];
  c[axis] = (b[axis]! * 4 + plane + (negative ? 1 : 0)) * 0.5;
  c[t1] = (b[t1]! * 8 + lo[0]! + hi[0]! + 1) * 0.25;
  c[t2] = (b[t2]! * 8 + lo[1]! + hi[1]! + 1) * 0.25;
  const hu = (hi[0]! - lo[0]! + 1) * 0.25;
  const hv = (hi[1]! - lo[1]! + 1) * 0.25;
  const u: V3 = [0, 0, 0];
  const v: V3 = [0, 0, 0];
  u[t1] = hu;
  v[t2] = negative ? -hv : hv;
  return { c, u, v, area: 4 * hu * hv };
}

/**
 * A candidate's weight for the face `f` of level-0 brick `b` (f32 as the update's `sun_weight`): 0 for an empty record,
 * one of facing `f`, one wholly behind the brick's faces f (its centre over a metre behind the brick's centre along
 * f), or one the brick lies wholly behind (its centre over a metre behind the record's lit side); else its power's
 * grey over (its squared distance from the brick's centre + 1 m²). `rb`: the record's brick.
 */
export function volumeSunWeight(rec: ArrayLike<number>, rb: readonly number[], axis: number, b: readonly number[], f: number): number {
  const g = volumeSunFacing(rec, axis);
  const lum = volumeSunGrey([rec[1]!, rec[2]!, rec[3]!]);
  if (g === f || !(lum > 0)) return 0;
  const half = VOLUME_BRICK_M / 2;
  const { c } = volumeSunRect(rec, rb, axis);
  const d = [0, 1, 2].map((a) => f32(c[a]! - f32(f32(b[a]! * VOLUME_BRICK_M) + half)));
  if (f32(d[f >> 1]! * ((f & 1) === 1 ? -1 : 1)) < -half) return 0;
  if (f32(-d[axis]! * ((g & 1) === 1 ? -1 : 1)) < -half) return 0;
  const d2 = f32(f32(f32(d[0]! * d[0]!) + f32(d[1]! * d[1]!)) + f32(d[2]! * d[2]!));
  return f32(lum / f32(d2 + 1));
}

/** A weight packed with its candidate's number in its low bits (the workgroup's maximum; 0: none). */
export function volumeSunPack(weight: number, candidate: number): number {
  const bits = new Uint32Array(new Float32Array([weight]).buffer)[0]!;
  const top = (bits & ~((1 << VOLUME_SUN_PACK_BITS) - 1)) >>> 0;
  return top === 0 ? 0 : (top | candidate) >>> 0;
}

/** Candidate `i`'s brick offset (each axis −R … R, z fastest) and axis. */
export function volumeSunCandidate(i: number): { readonly offset: V3; readonly axis: number } {
  const axis = i % 3;
  const k = Math.floor(i / 3);
  const R = VOLUME_SUN_REACH_BRICKS;
  return { offset: [Math.floor(k / (VOLUME_SUN_SIDE * VOLUME_SUN_SIDE)) - R, (Math.floor(k / VOLUME_SUN_SIDE) % VOLUME_SUN_SIDE) - R, (k % VOLUME_SUN_SIDE) - R], axis };
}

/** A record a brick's face picked: its brick, axis and words. */
export interface VolumeSunPick {
  readonly brick: V3;
  readonly axis: number;
  readonly rec: ArrayLike<number>;
}

/**
 * The records face `f` of level-0 brick `b` picks (at most {@link VOLUME_SUN_PICKS}, best first): every candidate of
 * the box round it weighed, the highest packed word taken {@link VOLUME_SUN_PICKS} times. `recordOf(brick, axis)`: the
 * record a brick with a slot holds (null: no slot).
 */
export function volumeSunPicks(b: readonly number[], f: number, sun: ArrayLike<number>, recordOf: (brick: V3, axis: number) => ArrayLike<number> | null): VolumeSunPick[] {
  if (!(sun[3]! > 0.5)) return [];
  const packed: number[] = [];
  const found: (VolumeSunPick | null)[] = [];
  for (let i = 0; i < VOLUME_SUN_CANDIDATES; i++) {
    const { offset, axis } = volumeSunCandidate(i);
    const brick: V3 = [b[0]! + offset[0], b[1]! + offset[1], b[2]! + offset[2]];
    const rec = recordOf(brick, axis);
    packed.push(rec === null ? 0 : volumeSunPack(volumeSunWeight(rec, brick, axis, b, f), i));
    found.push(rec === null ? null : { brick, axis, rec });
  }
  const out: VolumeSunPick[] = [];
  for (let k = 0; k < VOLUME_SUN_PICKS; k++) {
    let best = 0;
    for (const p of packed) if (p > best) best = p;
    if (best === 0) break;
    const i = best & ((1 << VOLUME_SUN_PACK_BITS) - 1);
    out.push(found[i]!);
    packed[i] = 0;
  }
  return out;
}

/**
 * Whether a ray's hit at the face of open cell `air` facing `face` is a face a picked record counts (its brick, axis,
 * facing, plane and mask bit): its sun is then the aimed ray's to count, and the ray takes none there.
 */
export function volumeSunPicked(picks: readonly VolumeSunPick[], air: readonly number[], face: number): boolean {
  const axis = face >> 1;
  const bit = 1 << ((air[(axis + 1) % 3]! & 3) + 4 * (air[(axis + 2) % 3]! & 3));
  for (const p of picks) {
    const { mask, plane, negative } = volumeSunUnword(p.rec[0]!);
    if (p.axis !== axis || negative !== ((face & 1) === 1) || plane !== (air[axis]! & 3) || (mask & bit) === 0) continue;
    if (p.brick[0] === air[0]! >> 2 && p.brick[1] === air[1]! >> 2 && p.brick[2] === air[2]! >> 2) return true;
  }
  return false;
}

/** The face hash's offset for the aimed ray's numbers (the rays' faces take 0 … 31: face + 8 × level). */
export const VOLUME_SUN_AIM_HASH = 40;

/**
 * The aimed ray's numbers at face `face` of level-0 cell `c` for its brick's `samples`-th update: a point of the cell's
 * own 2D sequence (the rays' rule with the face hash offset by {@link VOLUME_SUN_AIM_HASH}, one step an update), the
 * pick from its first, the point on the pick from the pair turned and offset as the rays' area-light point is.
 */
export function volumeSunAimNumbers(c: readonly number[], face: number, samples: number): { readonly pick: number; readonly xi: [number, number] } {
  const [u, v] = volumeRayUv(c, face + VOLUME_SUN_AIM_HASH, 0, samples, 1, 0);
  const fract = (x: number): number => Math.fround(x - Math.floor(x));
  return { pick: u, xi: [fract(Math.fround(v + 0.3819660113)), fract(Math.fround(u + 0.6180339887))] };
}

/**
 * The aimed ray of a cell's face at `p` facing `n`: each pick's light on it without its shadow (π × its power over its
 * rectangle's area × the form factor), one chosen by `pick` (in [0, 1)) in proportion to that light's grey, a walk to
 * the point `xi` picks of it lifted a centimetre off it (whatever stands between shades it, a window's jamb beside
 * its sill too): that light × the walk's pass / its share. Null where no pick lights the face (the ray is then cast as
 * any).
 */
export function volumeSunAimed(p: readonly number[], n: readonly number[], picks: readonly VolumeSunPick[], pick: number, xi: readonly [number, number], pass: VolumeSunWorld['pass']): V3 | null {
  const lights: V3[] = [];
  let total = 0;
  for (const k of picks) {
    const r = volumeSunRect(k.rec, k.brick, k.axis);
    const f = volumeGlowFormFactor(p, n, r.c, r.u, r.v) / Math.max(r.area, 1e-8);
    const e: V3 = f > 0 ? [k.rec[1]! * Math.PI * f, k.rec[2]! * Math.PI * f, k.rec[3]! * Math.PI * f] : [0, 0, 0];
    lights.push(e);
    total += (e[0] + e[1] + e[2]) / 3;
  }
  if (!(total > 0)) return null;
  let at = pick * total;
  let i = 0;
  for (; i < lights.length - 1; i++) {
    const g = (lights[i]![0] + lights[i]![1] + lights[i]![2]) / 3;
    if (at < g) break;
    at -= g;
  }
  // Rounding past the others' sum lands on the last pick with light.
  while (i > 0 && !((lights[i]![0] + lights[i]![1] + lights[i]![2]) / 3 > 0)) i--;
  const e = lights[i]!;
  const share = (e[0] + e[1] + e[2]) / 3 / total;
  const k = picks[i]!;
  const r = volumeSunRect(k.rec, k.brick, k.axis);
  const lift = volumeFacingNormal(volumeSunFacing(k.rec, k.axis));
  const s = [0, 1, 2].map((a) => r.c[a]! + r.u[a]! * (2 * xi[0] - 1) + r.v[a]! * (2 * xi[1] - 1) + lift[a]! * 0.01 - p[a]!);
  const ds = Math.hypot(s[0]!, s[1]!, s[2]!);
  const tr = ds > 1e-3 ? pass(p, s.map((x) => x / ds), ds) : 1;
  return [(e[0] * tr) / share, (e[1] * tr) / share, (e[2] * tr) / share];
}
