/**
 * How the light volume's update spreads its work over a workgroup's threads
 * (voxel-light-volume-wgsl.ts writes it from these definitions; this is its
 * CPU twin, which the tests hold equal to the one-thread-a-face layout).
 *
 * A workgroup is a brick's face. Its first 64 threads find which cells hold
 * light and list those in cell order; then every holding cell has
 * {@link VOLUME_RAY_LANES} threads ("lanes") side by side, and a face's rays
 * are dealt round them (ray r to lane r mod lanes). A dispatch's time is so
 * one ray's walk, not a face's rays one after another (a small dispatch was
 * bound by that one thread's latency whatever it held), and the threads past
 * the holding cells' have no rays at all: the GPU's lanes go to cells that
 * hold light, not to the solid or open-air cells of a brick. Each lane sums
 * its own rays in order into the workgroup's memory; after the barrier each
 * holding cell's own thread adds its lanes' sums in lane order and writes
 * the face (blend, filter, glow's emitters) as one thread did before. Same
 * rays, same sequence numbers: only the order the sum is taken in differs.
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

const f32 = Math.fround;
const add = (a: V3, b: readonly number[]): V3 => [f32(a[0] + b[0]!), f32(a[1] + b[1]!), f32(a[2] + b[2]!)];

/** The holding cell (its place in the cells holding light, in cell order) and lane invocation `lid` casts rays for. */
export function volumeLaneOf(lid: number): { readonly slot: number; readonly lane: number } {
  return { slot: Math.floor(lid / VOLUME_RAY_LANES), lane: lid % VOLUME_RAY_LANES };
}

/** The cells of a brick (0 … 63) holding light, in cell order, and each cell's place among them (the workgroup's list). */
export function volumeHeldCells(holds: readonly boolean[]): { readonly cells: number[]; readonly rank: number[] } {
  const cells: number[] = [];
  const rank: number[] = [];
  for (let cell = 0; cell < VOLUME_BRICK_VOLUME; cell++) {
    rank.push(cells.length);
    if (holds[cell] === true) cells.push(cell);
  }
  return { cells, rank };
}

/**
 * A brick face's ray sums as its workgroup makes them, thread by thread (f32 at each add): the holding cells listed,
 * each thread summing its lane's rays of its slot's cell into the workgroup's memory, then each holding cell's thread
 * adding its lanes' sums in lane order; null for a cell that holds no light. `radiance(cell, r)`: what ray r of a
 * cell's face sees.
 */
export function volumeWorkgroupSums(holds: readonly boolean[], rays: number, radiance: (cell: number, r: number) => readonly number[]): (V3 | null)[] {
  const { cells, rank } = volumeHeldCells(holds);
  const sums: V3[] = [];
  for (let lid = 0; lid < VOLUME_WORKGROUP; lid++) {
    const { slot, lane } = volumeLaneOf(lid);
    let s: V3 = [0, 0, 0];
    if (slot < cells.length) for (const r of volumeLaneRays(lane, rays)) s = add(s, radiance(cells[slot]!, r));
    sums.push(s);
  }
  const out: (V3 | null)[] = [];
  for (let cell = 0; cell < VOLUME_BRICK_VOLUME; cell++) {
    if (holds[cell] !== true) {
      out.push(null);
      continue;
    }
    const first = rank[cell]! * VOLUME_RAY_LANES;
    let total = sums[first]!;
    for (let k = 1; k < VOLUME_RAY_LANES; k++) total = add(total, sums[first + k]!);
    out.push(total);
  }
  return out;
}

/**
 * A brick face's estimates as its workgroup makes them with the sun's aimed ray (f32 at each add): each holding cell's
 * lanes cast its rays as {@link volumeWorkgroupSums} deals them, and the lane after its last ray's
 * ({@link volumeAimLane}) casts the cell's aimed ray (`aimed(cell)`, null: none) after its own; each holding cell's
 * estimate is then π / the rays × its lanes' sum in lane order, plus its aimed ray's light. Null for a cell that holds
 * no light.
 */
export function volumeWorkgroupEstimates(holds: readonly boolean[], rays: number, radiance: (cell: number, r: number) => readonly number[], aimed: (cell: number) => readonly number[] | null): (V3 | null)[] {
  const { cells, rank } = volumeHeldCells(holds);
  const sums: V3[] = [];
  const shots: (readonly number[] | null)[] = cells.map(() => null);
  for (let lid = 0; lid < VOLUME_WORKGROUP; lid++) {
    const { slot, lane } = volumeLaneOf(lid);
    let s: V3 = [0, 0, 0];
    if (slot < cells.length) {
      for (const r of volumeLaneRays(lane, rays)) s = add(s, radiance(cells[slot]!, r));
      if (lane === volumeAimLane(rays)) shots[slot] = aimed(cells[slot]!);
    }
    sums.push(s);
  }
  const out: (V3 | null)[] = [];
  const scale = f32(Math.PI / Math.max(rays, 1));
  for (let cell = 0; cell < VOLUME_BRICK_VOLUME; cell++) {
    if (holds[cell] !== true) {
      out.push(null);
      continue;
    }
    const first = rank[cell]! * VOLUME_RAY_LANES;
    let total = sums[first]!;
    for (let k = 1; k < VOLUME_RAY_LANES; k++) total = add(total, sums[first + k]!);
    const shot = shots[rank[cell]!] ?? null;
    out.push([0, 1, 2].map((ch) => f32(f32(total[ch]! * scale) + (shot?.[ch] ?? 0))) as V3);
  }
  return out;
}

/** The lane that casts a holding cell's aimed ray: the one its face's next ray would go to (the lanes stay even). */
export function volumeAimLane(rays: number): number {
  return rays % VOLUME_RAY_LANES;
}

/** The ray indices lane `lane` casts of a face's `rays`, in its order. */
export function volumeLaneRays(lane: number, rays: number): number[] {
  const out: number[] = [];
  for (let r = lane; r < rays; r += VOLUME_RAY_LANES) out.push(r);
  return out;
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
