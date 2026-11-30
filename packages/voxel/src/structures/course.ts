/**
 * A spline's course as a line through its samples, measured column by
 * column: the one arithmetic of "where on the course is this place" that
 * the spline writer (what a road or a river writes) and the flow guides
 * (which way the fluid along a spline flows) share.
 *
 * The course is segments between consecutive samples (world metres: x, y,
 * z and the width there; a closed course joins its last sample to its
 * first). A place's nearest segment is the one it lies least far past the
 * edge of (its distance from the line less the half width there), so a
 * narrow segment beside a wide one does not take a column the wide one
 * covers; ties go to the earlier segment. An open course ends square at its
 * first and last points: a place before the first or past the last is
 * nowhere on it. Segments are found through 16 m buckets of the ground,
 * each listing the segments within `reach` past their half width.
 *
 * A course's segments are plain numbers ({@link CourseSegments}), so a
 * subset of them (the ones reaching a chunk) answers every place within
 * that reach exactly as the whole does: what a worker is handed.
 */

/** Metres of the buckets segments are indexed by. */
export const COURSE_BUCKET_M = 16;

/** Numbers a segment holds: ax, az, bx, bz, ay, by, and the half widths at a and b. */
export const COURSE_SEGMENT_FLOATS = 8;

/**
 * A course's segments ({@link COURSE_SEGMENT_FLOATS} each, in course order)
 * and, for an open course, its square ends: the first point and the way the
 * course leaves it, the last point and the way it arrives (null: closed, or
 * no end to cut at).
 */
export interface CourseSegments {
  readonly seg: Float64Array;
  /** Each segment's index along the whole course (ties between segments go to the lower). */
  readonly order: Int32Array;
  readonly cap: readonly number[] | null;
}

/** A course's segments indexed by the buckets of ground they reach. */
export interface CourseIndex extends CourseSegments {
  readonly buckets: Map<number, number[]>;
  /** How far past its half width a segment is listed in a bucket (metres). */
  readonly reach: number;
}

/** A place's nearest point on a course: metres from its line, the course's height and half width there, and the segment's way along xz (unit). */
export interface CourseNear {
  d: number;
  y: number;
  half: number;
  tx: number;
  tz: number;
}

/** A bucket's key in the index. */
export const courseBucketKey = (bx: number, bz: number): number => (bx + 32768) * 65536 + (bz + 32768);

/** The course through `samples` (x, y, z, width a sample, metres): its segments and its ends. */
export function courseSegments(samples: readonly number[], closed: boolean): CourseSegments {
  const p = samples;
  const n = Math.floor(p.length / 4);
  const segs = closed && n >= 3 ? n : n - 1;
  const seg = new Float64Array(Math.max(0, segs) * COURSE_SEGMENT_FLOATS);
  const order = new Int32Array(Math.max(0, segs));
  for (let k = 0; k < segs; k++) {
    const a = k * 4;
    const b = ((k + 1) % n) * 4;
    seg.set([p[a]!, p[a + 2]!, p[b]!, p[b + 2]!, p[a + 1]!, p[b + 1]!, p[a + 3]! / 2, p[b + 3]! / 2], k * COURSE_SEGMENT_FLOATS);
    order[k] = k;
  }
  let cap: number[] | null = null;
  if (!(closed && n >= 3) && n >= 2) {
    // The directions at the ends from the first and last samples far enough apart to give one.
    const dir = (from: number, step: number): [number, number] => {
      for (let j = from + step; j >= 0 && j < n; j += step) {
        const dx = (p[j * 4]! - p[from * 4]!) * step;
        const dz = (p[j * 4 + 2]! - p[from * 4 + 2]!) * step;
        if (Math.hypot(dx, dz) > 1e-6) return [dx, dz];
      }
      return [0, 0];
    };
    const [sdx, sdz] = dir(0, 1);
    const [edx, edz] = dir(n - 1, -1);
    cap = [p[0]!, p[2]!, sdx, sdz, p[(n - 1) * 4]!, p[(n - 1) * 4 + 2]!, edx, edz];
  }
  return { seg, order, cap };
}

/** Segment k's box on the ground, `reach` past its half width: [x0, x1, z0, z1]. */
export function segmentBox(seg: Float64Array, k: number, reach: number): [number, number, number, number] {
  const o = k * COURSE_SEGMENT_FLOATS;
  const r = Math.max(seg[o + 6]!, seg[o + 7]!) + reach;
  return [Math.min(seg[o]!, seg[o + 2]!) - r, Math.max(seg[o]!, seg[o + 2]!) + r, Math.min(seg[o + 1]!, seg[o + 3]!) - r, Math.max(seg[o + 1]!, seg[o + 3]!) + r];
}

/**
 * The course's segments indexed by bucket, each listed where it reaches within `reach` metres past its half width;
 * `listed(key, k)` hears each listing (what a caller keeps per bucket beside it).
 */
export function courseIndex(c: CourseSegments, reach: number, listed?: (key: number, k: number) => void): CourseIndex {
  const buckets = new Map<number, number[]>();
  const count = c.seg.length / COURSE_SEGMENT_FLOATS;
  for (let k = 0; k < count; k++) {
    const [x0, x1, z0, z1] = segmentBox(c.seg, k, reach);
    for (let bx = Math.floor(x0 / COURSE_BUCKET_M); bx <= Math.floor(x1 / COURSE_BUCKET_M); bx++) {
      for (let bz = Math.floor(z0 / COURSE_BUCKET_M); bz <= Math.floor(z1 / COURSE_BUCKET_M); bz++) {
        const key = courseBucketKey(bx, bz);
        const list = buckets.get(key);
        if (list === undefined) buckets.set(key, [k]);
        else list.push(k);
        listed?.(key, k);
      }
    }
  }
  return { ...c, buckets, reach };
}

/** The nearest place on the course to (x, z) among the segments listed where it stands (false: none, or past an open end). */
export function courseNearest(c: CourseIndex, x: number, z: number, out: CourseNear): boolean {
  const list = c.buckets.get(courseBucketKey(Math.floor(x / COURSE_BUCKET_M), Math.floor(z / COURSE_BUCKET_M)));
  if (list === undefined) return false;
  const e = c.cap;
  if (e !== null && ((x - e[0]!) * e[2]! + (z - e[1]!) * e[3]! < 0 || (x - e[4]!) * e[6]! + (z - e[5]!) * e[7]! > 0)) return false;
  let best = Infinity;
  let bestOrder = 0;
  const s = c.seg;
  for (const k of list) {
    const o = k * COURSE_SEGMENT_FLOATS;
    const ax = s[o]!;
    const az = s[o + 1]!;
    const dx = s[o + 2]! - ax;
    const dz = s[o + 3]! - az;
    const len2 = dx * dx + dz * dz;
    const u = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
    const px = ax + dx * u - x;
    const pz = az + dz * u - z;
    const d = Math.hypot(px, pz);
    const half = s[o + 6]! + (s[o + 7]! - s[o + 6]!) * u;
    const past = d - half;
    const ord = c.order[k]!;
    if (past > best || (past === best && ord > bestOrder)) continue;
    best = past;
    bestOrder = ord;
    out.d = d;
    out.half = half;
    out.y = s[o + 4]! + (s[o + 5]! - s[o + 4]!) * u;
    const len = Math.sqrt(len2);
    out.tx = len > 0 ? dx / len : 0;
    out.tz = len > 0 ? dz / len : 0;
  }
  return Number.isFinite(best);
}
