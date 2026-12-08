/**
 * A ray through the fog volumes (the post pass's boxes, environment-nodes.ts): each box's span along the ray, the fog
 * it holds there (soft toward the box's edge, thinning upward by its height falloff, integrated in closed form) and
 * the middle of that span. The pass lights a pixel's fog at the middle of its rays' fog weighed by how much each volume
 * holds ({@link fogVolumesAlong}): there the fog term (fog-light.ts) reads the sun and the ambient, which change slowly
 * across a box. A lamp in or near a box does not: read at one point, rays leaving by the far face would read it from
 * beside the lamp and rays leaving by a side from nearer the eye, drawing the box's faces. So the lamps are gathered at
 * points spread along each box's span ({@link fogVolumeLampStep}), each by its share of what the eye sees of the box's
 * fog (the fog it holds, less what the fog before it hides).
 *
 * Written once over `FogOps`: the post pass runs it on nodes, {@link fogVolumesAlong} on numbers.
 */
import { CPU_FOG_OPS, fogSlab, fogSmoothstep, fogStepShare, type FogOps } from './fog-march';

/** A fog volume as the pass draws it: a world box, its density a metre, its edge's softness and its height falloff. */
export interface FogVolumeShape {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly density: number;
  readonly falloff: number;
  readonly heightFalloff: number;
}

/** Where a ray from `origin` along unit `dir`, `dist` metres long, is inside the box `lo` … `hi`: entry and exit (no fog where exit ≤ entry). */
export function fogVolumeSpan<F, B>(o: FogOps<F, B>, origin: readonly F[], dir: readonly F[], dist: F, lo: readonly F[], hi: readonly F[]): [F, F] {
  const s = [0, 1, 2].map((k) => fogSlab(o, origin[k]!, dir[k]!, lo[k]!, hi[k]!));
  return [o.max(o.max(s[0]![0], s[1]![0]), o.max(s[2]![0], o.n(0))), o.min(o.min(s[0]![1], s[1]![1]), o.min(s[2]![1], dist))];
}

/** A box's soft edge at point `p`: 1 in its middle, down by `falloff` at its faces (the larger axis's distance out decides). */
function fogVolumeEdge<F, B>(o: FogOps<F, B>, p: readonly F[], lo: readonly F[], hi: readonly F[], falloff: F): F {
  const q = [0, 1, 2].map((a) => {
    const half = o.mul(o.sub(hi[a]!, lo[a]!), o.n(0.5));
    const off = o.sub(p[a]!, o.mul(o.add(lo[a]!, hi[a]!), o.n(0.5)));
    return o.div(o.max(off, o.sub(o.n(0), off)), o.max(half, o.n(1e-4)));
  });
  return o.sub(o.n(1), o.mul(falloff, fogSmoothstep(o, o.max(o.max(q[0]!, q[1]!), q[2]!))));
}

/**
 * The fog a box holds over the ray's span `tin` … `tout` (its optical depth: `density` a metre × the span's metres,
 * less toward the box's edge by `falloff`, thinning upward from the box's bottom by e^(−`k` · height)) and the span's
 * middle, where its light is read.
 */
export function fogVolumeOptical<F, B>(o: FogOps<F, B>, origin: readonly F[], dir: readonly F[], tin: F, tout: F, lo: readonly F[], hi: readonly F[], density: F, falloff: F, k: F): { readonly od: F; readonly mid: [F, F, F] } {
  const len = o.max(o.sub(tout, tin), o.n(0));
  const middle = o.mul(o.add(tin, tout), o.n(0.5));
  const mid = [0, 1, 2].map((a) => o.add(origin[a]!, o.mul(dir[a]!, middle))) as [F, F, F];
  // Soft edges: less fog where the span's middle is near the box's edge.
  const edge = fogVolumeEdge(o, mid, lo, hi, falloff);
  // Height falloff: density × e^(−k·(y − bottom)), integrated along the span in closed form (the span's length where k is 0).
  const atIn = o.exp(o.sub(o.n(0), o.mul(k, o.sub(o.add(origin[1]!, o.mul(dir[1]!, tin)), lo[1]!))));
  const kd = o.mul(k, dir[1]!);
  const level = o.lt(o.max(o.mul(kd, len), o.sub(o.n(0), o.mul(kd, len))), o.n(1e-4));
  const safeKd = o.select(level, o.n(1), kd);
  const sloped = o.div(o.mul(atIn, o.sub(o.n(1), o.exp(o.sub(o.n(0), o.mul(safeKd, len))))), safeKd);
  const heightLen = o.select(o.lt(o.n(0), k), o.select(level, o.mul(atIn, len), sloped), len);
  return { od: o.mul(o.mul(density, heightLen), edge), mid };
}

/**
 * Step `i` (0 … `n` − 1) of the lamps' gather along a box's span `tin` … `tout`: a point in its `n`th of the span
 * (`jitter` of the way along it, 0 … 1: the pixel's, moved each frame), and the fog that part holds, its optical depth
 * `od` (`density` there by the box's soft edge and height falloff, × its metres): weighed by its share of what the eye
 * sees (fog-march.ts `fogStepShare`), the steps' mean of the lamps there stands for the span's. The points scale with the span, so where the span's end turns a corner (a ray leaving by
 * another face) they all turn with it: near a lamp, a fixed offset would draw that corner; the moving one averages to
 * the whole span over the frames.
 */
export function fogVolumeLampStep<F, B>(o: FogOps<F, B>, origin: readonly F[], dir: readonly F[], tin: F, tout: F, i: F, n: F, jitter: F, lo: readonly F[], hi: readonly F[], density: F, falloff: F, k: F): { readonly p: [F, F, F]; readonly od: F } {
  const dt = o.div(o.max(o.sub(tout, tin), o.n(0)), n);
  const along = o.add(tin, o.mul(dt, o.add(i, jitter)));
  const p = [0, 1, 2].map((a) => o.add(origin[a]!, o.mul(dir[a]!, along))) as [F, F, F];
  const height = o.exp(o.sub(o.n(0), o.mul(k, o.max(o.sub(p[1], lo[1]!), o.n(0)))));
  return { p, od: o.mul(o.mul(o.mul(density, height), fogVolumeEdge(o, p, lo, hi, falloff)), dt) };
}

/** What the CPU twin reads of the lamps: their irradiance at a world point, how many points a box's span takes, and the pixel's offset (absent: 0.5, each point in its part's middle). */
export interface FogVolumeLampRead {
  at(p: readonly number[]): readonly number[];
  readonly points: number;
  readonly jitter?: number;
}

/**
 * The CPU twin of a pixel's fog volumes: the optical depth its ray (from `origin` along unit `dir`, `dist` metres to
 * what it meets) gathers through `volumes`, the point its sun and ambient are read at (null: no fog on the ray), and
 * with `lamps` the lamps' irradiance gathered along each box's span (their steps' mean by each one's share of what the
 * eye sees; zero without fog).
 */
export function fogVolumesAlong(volumes: readonly FogVolumeShape[], origin: readonly number[], dir: readonly number[], dist: number, lamps?: FogVolumeLampRead): { optical: number; at: [number, number, number] | null; lamps: [number, number, number] } {
  const o = CPU_FOG_OPS;
  let optical = 0;
  const centre = [0, 0, 0];
  const lampSum: [number, number, number] = [0, 0, 0];
  let lampWeight = 0;
  for (const v of volumes) {
    const [tin, tout] = fogVolumeSpan(o, origin, dir, dist, v.min, v.max);
    if (!(tout > tin)) continue;
    const a = fogVolumeOptical(o, origin, dir, tin, tout, v.min, v.max, v.density, v.falloff, v.heightFalloff);
    optical += a.od;
    for (let k = 0; k < 3; k++) centre[k] = centre[k]! + a.mid[k]! * a.od;
    let seen = 1;
    for (let i = 0; lamps !== undefined && i < lamps.points; i++) {
      const s = fogVolumeLampStep(o, origin, dir, tin, tout, i, lamps.points, lamps.jitter ?? 0.5, v.min, v.max, v.density, v.falloff, v.heightFalloff);
      const share = fogStepShare(o, seen, s.od);
      seen = share.seen;
      const l = lamps.at(s.p);
      for (let c = 0; c < 3; c++) lampSum[c] = lampSum[c]! + l[c]! * share.w;
      lampWeight += share.w;
    }
  }
  const mean = lampWeight > 0 ? (lampSum.map((v) => v / lampWeight) as [number, number, number]) : lampSum;
  return { optical, at: optical > 0 ? [centre[0]! / optical, centre[1]! / optical, centre[2]! / optical] : null, lamps: mean };
}
