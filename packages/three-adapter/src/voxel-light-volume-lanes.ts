/**
 * How the light volume's update spreads its work over a workgroup's threads
 * (voxel-light-volume-wgsl.ts writes it from these definitions; this is its
 * CPU twin, which the tests hold equal to the one-thread-a-face layout).
 *
 * A workgroup is a brick's face: every cell of the brick has
 * {@link VOLUME_RAY_LANES} threads ("lanes"), and a face's rays are dealt
 * round them (ray r to lane r mod lanes), so a dispatch's time is one ray's
 * walk, not a face's whole set of rays one after another: a small dispatch
 * was bound by that one thread's latency whatever it held. Each lane sums its
 * own rays in order into the workgroup's memory; after the barrier the
 * cell's first lane adds the lanes' sums in lane order and writes the face
 * (blend, filter, glow's emitters) as one thread did before. Same rays, same
 * sequence numbers: only the order the sum is taken in differs.
 *
 * The thread index puts the lanes of one ray index next to each other across
 * cells (lid = cell + lane × cells), so the threads a GPU runs together walk
 * rays of neighbouring cells with the same sequence number: as alike as the
 * layout before.
 *
 * Also here: the CPU twin of the rays' sequence (the per-cell jitter hash and
 * the 2D low-discrepancy step), so a test can cast a face's rays as the GPU
 * casts them.
 */
import { VOLUME_BRICK_VOLUME } from './voxel-light-volume-layout';

/** Threads a cell and face (a face's rays dealt round them). */
export const VOLUME_RAY_LANES = 4;
/** Threads a workgroup: a lane of each cell of a brick. */
export const VOLUME_WORKGROUP = VOLUME_BRICK_VOLUME * VOLUME_RAY_LANES;
/** The rays' 2D low-discrepancy step (the plastic number's R2 sequence). */
export const VOLUME_RAY_STEP: readonly [number, number] = [0.7548776662, 0.569840291];

type V3 = [number, number, number];

/** The cell of the brick (0 … 63) and lane invocation `lid` of a workgroup works for. */
export function volumeLaneOf(lid: number): { readonly cell: number; readonly lane: number } {
  return { cell: lid % VOLUME_BRICK_VOLUME, lane: Math.floor(lid / VOLUME_BRICK_VOLUME) };
}

/** The ray indices lane `lane` casts of a face's `rays`, in its order. */
export function volumeLaneRays(lane: number, rays: number): number[] {
  const out: number[] = [];
  for (let r = lane; r < rays; r += VOLUME_RAY_LANES) out.push(r);
  return out;
}

const f32 = Math.fround;
const add = (a: V3, b: readonly number[]): V3 => [f32(a[0] + b[0]!), f32(a[1] + b[1]!), f32(a[2] + b[2]!)];

/**
 * A face's ray sum as one workgroup makes it (f32 at each add): each lane's rays in its order, then the cell's first
 * lane adding the lanes' sums in lane order. `radiance(r)`: what ray r of the face sees.
 */
export function volumeWideRaySum(rays: number, radiance: (r: number) => readonly number[]): V3 {
  const lanes: V3[] = [];
  for (let lane = 0; lane < VOLUME_RAY_LANES; lane++) {
    let s: V3 = [0, 0, 0];
    for (const r of volumeLaneRays(lane, rays)) s = add(s, radiance(r));
    lanes.push(s);
  }
  let total = lanes[0]!;
  for (let k = 1; k < VOLUME_RAY_LANES; k++) total = add(total, lanes[k]!);
  return total;
}

/** A face's ray sum as one thread a face made it (the rays in order, f32 at each add). */
export function volumeSerialRaySum(rays: number, radiance: (r: number) => readonly number[]): V3 {
  let s: V3 = [0, 0, 0];
  for (let r = 0; r < rays; r++) s = add(s, radiance(r));
  return s;
}

/** The update's `hash3`: a cell's and face's jitter word (u32 arithmetic as WGSL's). */
export function volumeRayHash(c: readonly number[], f: number): number {
  let h = (Math.imul(c[0]! | 0, 0x9e3779b1) ^ Math.imul(c[1]! | 0, 0x85ebca77) ^ Math.imul(c[2]! | 0, 0xc2b2ae3d) ^ Math.imul(f, 0x27d4eb2f)) >>> 0;
  h = (h ^ (h >>> 15)) >>> 0;
  h = Math.imul(h, 0x2c1b3c6d) >>> 0;
  return (h ^ (h >>> 12)) >>> 0;
}

/**
 * The (u, v) in [0, 1)² of ray `r` of a face whose cell is `c` (level-0 or coarse cell coordinates) at `level`, its
 * brick's ray count so far `samples` (the update's): the cell's jitter plus the sequence's step times the ray's
 * number in the brick's sequence.
 */
export function volumeRayUv(c: readonly number[], face: number, level: number, samples: number, rays: number, r: number): [number, number] {
  const h = volumeRayHash(c, face + 8 * level);
  const j = [f32((h & 0xffff) / 65536), f32((h >>> 16) / 65536)];
  const k = f32(samples * rays + r);
  const fract = (x: number): number => f32(x - Math.floor(x));
  return [fract(f32(j[0]! + f32(k * f32(VOLUME_RAY_STEP[0])))), fract(f32(j[1]! + f32(k * f32(VOLUME_RAY_STEP[1]))))];
}
