/**
 * The far bricks' shading normal and occlusion as the draw takes them from
 * the stored samples (three-adapter voxel-far-brick-field.ts runs the same on
 * the GPU; this is its CPU form, which the tests measure).
 *
 * Why not the samples' gradient a cell either side alone: a sample is the
 * distance to the finer cells' columns, a staircase of flat tops, so on a
 * slope every sample above the surface reads short by about a quarter of the
 * slope's sine (node cells) and every one below reads long by as much. The
 * surface the trilinear field draws then leans toward each horizontal plane
 * of samples it crosses, and a normal taken over a cell either side, clamped
 * inside the hit's brick, swings by a few degrees with every node cell of
 * height (contour bands round each hill) and jumps at every brick face. Over
 * two cells either side, read across the brick's faces from its neighbours,
 * the swing is about a third and the faces do not show. Where the two
 * normals disagree by more than ground's noise (a building's edge, a lip) the
 * narrow one is kept, so edges stay sharp.
 *
 * Why the occlusion is read as open above {@link FAR_BRICK_AO_OPEN}: the
 * baked occlusion (the field one and two cells out) reads the same short
 * samples, so open ground of any slope bakes between about 0.72 and 1, in
 * the same bands; what is darker than that is a real recess.
 */
import { DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, distanceOfSample } from './distance-brick-format';
import type { FarBricks } from './far-bricks';
import { FAR_BRICK_GRADIENT_MIN, farBrickGradient } from './far-bricks-shade';

/** Half the span (cells) of the soft normal's central differences, read across brick faces. */
export const FAR_BRICK_SOFT_SPAN_CELLS = 2;

/**
 * The cosines between the narrow normal (a cell either side) and the soft one over which the soft one fades out:
 * at or above {@link FAR_BRICK_SOFT_COS_FULL} (about 6°, nine in ten of ground's points) the soft normal, at or below
 * {@link FAR_BRICK_SOFT_COS_NONE} (about 10°, a building's edge a cell off) the narrow one.
 */
export const FAR_BRICK_SOFT_COS_FULL = 0.9945;
export const FAR_BRICK_SOFT_COS_NONE = 0.985;

/** Baked occlusion at or above this reads open (1); below it, the share of it. */
export const FAR_BRICK_AO_OPEN = 0.75;

/** The draw's occlusion (0 shut … 1 open) of a baked occlusion read (0 … 1). */
export function farOpenOcclusion(baked: number): number {
  return Math.min(1, Math.max(0, baked) / FAR_BRICK_AO_OPEN);
}

const C = DISTANCE_BRICK_CELLS;
const S = DISTANCE_BRICK_SIDE;

/** A stored block's distance (cells) at a point of it (0–8 an axis, clamped), trilinear as the GPU's filtered read. */
function blockDistance(samples: Uint8Array, block: number, q: readonly number[]): number {
  const c = q.map((v) => Math.min(C, Math.max(0, v)));
  const i = c.map((v) => Math.min(C - 1, Math.floor(v)));
  const f = c.map((v, a) => v - i[a]!);
  const o = block * DISTANCE_BRICK_SAMPLES;
  let sum = 0;
  for (let k = 0; k < 8; k++) {
    const dx = k & 1, dy = (k >> 1) & 1, dz = (k >> 2) & 1;
    sum += (dx ? f[0]! : 1 - f[0]!) * (dy ? f[1]! : 1 - f[1]!) * (dz ? f[2]! : 1 - f[2]!) * samples[o + ((i[2]! + dz) * S + i[1]! + dy) * S + i[0]! + dx]!;
  }
  return distanceOfSample(sum, DISTANCE_BRICK_BAND_VOXELS);
}

/**
 * One tap of the soft normal: brick `cell` (its place in the node) at point `q` of it, moved `d` cells along `axis`.
 * Past the brick's face along that axis it is read from the neighbour there when the node stores one; else it is
 * held at the face. Answers the distance and where it was read along the axis (brick cells, from `cell`'s corner).
 */
export function farSoftTap(b: FarBricks, cell: readonly number[], q: readonly number[], axis: number, d: number): { value: number; at: number } {
  const own = b.bricks[(cell[2]! * b.side + cell[1]!) * b.side + cell[0]!]!;
  const t = q[axis]! + d;
  const step = t < 0 ? -1 : t > C ? 1 : 0;
  const n = [cell[0]!, cell[1]!, cell[2]!];
  n[axis]! += step;
  const inNode = n.every((v) => v >= 0 && v < b.side);
  const other = step !== 0 && inNode ? b.bricks[(n[2]! * b.side + n[1]!) * b.side + n[0]!]! : -1;
  const at = [q[0]!, q[1]!, q[2]!];
  if (other >= 0) {
    at[axis] = t - step * C;
    return { value: blockDistance(b.samples, other, at), at: t };
  }
  at[axis] = Math.min(C, Math.max(0, t));
  return { value: blockDistance(b.samples, own, at), at: at[axis]! };
}

const unit = (v: readonly number[]): number[] => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};

/** The soft gradient at point `q` (cells) of brick `cell`: central differences over {@link FAR_BRICK_SOFT_SPAN_CELLS} either side, across its faces. */
export function farSoftGradient(b: FarBricks, cell: readonly number[], q: readonly number[]): number[] {
  const h = FAR_BRICK_SOFT_SPAN_CELLS;
  return [0, 1, 2].map((axis) => {
    const hi = farSoftTap(b, cell, q, axis, h);
    const lo = farSoftTap(b, cell, q, axis, -h);
    return (hi.value - lo.value) / Math.max(hi.at - lo.at, 1e-3);
  });
}

/**
 * The draw's shading normal at point `q` (cells, 0–8 an axis) of the stored brick at `cell` (its place in the node):
 * the soft normal where it agrees with the narrow one within ground's noise, the narrow one at an edge, blended
 * between; up (no gradient) where the samples are clamped.
 */
export function farSoftNormal(b: FarBricks, cell: readonly number[], q: readonly number[]): number[] {
  const block = b.bricks[(cell[2]! * b.side + cell[1]!) * b.side + cell[0]!]!;
  if (block < 0) throw new RangeError(`far soft normal: brick ${cell.join(', ')} is not stored`);
  const g1 = farBrickGradient(b.samples, block, q);
  if (Math.hypot(g1[0]!, g1[1]!, g1[2]!) <= FAR_BRICK_GRADIENT_MIN) return [0, 1, 0];
  const n1 = unit(g1);
  const n2 = unit(farSoftGradient(b, cell, q));
  const c = n1[0]! * n2[0]! + n1[1]! * n2[1]! + n1[2]! * n2[2]!;
  const x = Math.min(1, Math.max(0, (c - FAR_BRICK_SOFT_COS_NONE) / (FAR_BRICK_SOFT_COS_FULL - FAR_BRICK_SOFT_COS_NONE)));
  const w = x * x * (3 - 2 * x);
  return unit([n1[0]! + (n2[0]! - n1[0]!) * w, n1[1]! + (n2[1]! - n1[1]!) * w, n1[2]! + (n2[2]! - n1[2]!) * w]);
}
