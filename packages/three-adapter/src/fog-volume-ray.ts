/**
 * A ray through the fog volumes (the post pass's boxes, environment-nodes.ts): each box's span along the ray, the fog
 * it holds there (soft toward the box's edge, thinning upward by its height falloff, integrated in closed form) and
 * the middle of that span. The pass lights a pixel's fog once, at the middle of its rays' fog weighed by how much each
 * volume holds ({@link fogVolumesAlong}): there the fog term (fog-light.ts) reads the sun, the ambient and the local
 * lights.
 *
 * Written once over `FogOps`: the post pass runs it on nodes, {@link fogVolumesAlong} on numbers.
 */
import { CPU_FOG_OPS, fogSlab, fogSmoothstep, type FogOps } from './fog-march';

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
  const q = [0, 1, 2].map((a) => {
    const half = o.mul(o.sub(hi[a]!, lo[a]!), o.n(0.5));
    const off = o.sub(mid[a]!, o.mul(o.add(lo[a]!, hi[a]!), o.n(0.5)));
    return o.div(o.max(off, o.sub(o.n(0), off)), o.max(half, o.n(1e-4)));
  });
  const edge = o.sub(o.n(1), o.mul(falloff, fogSmoothstep(o, o.max(o.max(q[0]!, q[1]!), q[2]!))));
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
 * The CPU twin of a pixel's fog volumes: the optical depth its ray (from `origin` along unit `dir`, `dist` metres to
 * what it meets) gathers through `volumes`, and the point its light is read at (null: no fog on the ray).
 */
export function fogVolumesAlong(volumes: readonly FogVolumeShape[], origin: readonly number[], dir: readonly number[], dist: number): { optical: number; at: [number, number, number] | null } {
  const o = CPU_FOG_OPS;
  let optical = 0;
  const centre = [0, 0, 0];
  for (const v of volumes) {
    const [tin, tout] = fogVolumeSpan(o, origin, dir, dist, v.min, v.max);
    if (!(tout > tin)) continue;
    const a = fogVolumeOptical(o, origin, dir, tin, tout, v.min, v.max, v.density, v.falloff, v.heightFalloff);
    optical += a.od;
    for (let k = 0; k < 3; k++) centre[k] = centre[k]! + a.mid[k]! * a.od;
  }
  return { optical, at: optical > 0 ? [centre[0]! / optical, centre[1]! / optical, centre[2]! / optical] : null };
}
