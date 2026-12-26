/**
 * What a particle of a flock knows of the ones near it (the Flock block).
 *
 * Comparing every particle with every other costs the square of their
 * number, and a list of each one's neighbours has no bound where a flock
 * bunches up. So near ones are added up instead: each step every particle
 * adds itself to the cell of space it is in, a cell holds only sums, and a
 * particle reads the few cells round it. The cost is the same for each
 * however tightly they fly.
 *
 * Two sizes of cell:
 * - **wide** cells, an edge as long as the block sees: how many, where, how
 *   fast. The eight round a particle, each weighed by how near it is, give
 *   the way the others go and their middle, with no jump as the particle
 *   passes from one cell to the next;
 * - **near** cells, an edge as long as the distance kept: how many, where.
 *   The 27 round a particle hold every one closer than that distance, and it
 *   is pushed off the middle of each (one alone in its cell: off itself).
 *
 * Space has no end and a table has, so a cell's place in it is its hash, and
 * every particle adds its cell's tag to the count too: where two cells share
 * a place the count does not fit the tags, and the place reads as empty (a
 * particle misses a few neighbours for a moment; it never sees any that are
 * not there).
 *
 * The sums are whole numbers, so they come out the same in whatever order
 * the particles are added: the WebGPU executor adds them from many threads
 * at once (three-adapter `effects-gpu-flock.ts`) and reads what this
 * reference reads.
 */
import type { Vec3 } from './math';
import { hash3 } from './rng';

/** What a system's Flock block asks of its cells (lengths in metres). */
export interface FlockSpec {
  /** A wide cell's edge. */
  readonly radius: number;
  /** A near cell's edge. */
  readonly separation: number;
  /** Places in the table: a power of two. */
  readonly cells: number;
}

/** Whole numbers a place holds: the wide cell's count, place and velocity, then (from `near`) the near cell's count and place. */
export const FLOCK_LAYOUT = Object.freeze({ count: 0, place: 1, velocity: 4, near: 7, nearPlace: 8, stride: 11 });
/** Steps of its cell's edge a place is counted in; of a wide cell's edge a second a velocity is. */
export const FLOCK_PLACE_STEPS = 4096;
export const FLOCK_SPEED_STEPS = 256;
/** The largest velocity counted (steps: 32 wide cells a second): the sums of the most particles a table takes fit 32 bits. */
export const FLOCK_SPEED_MAX = 8191;
/** The bits of a count that hold it; the ones above hold the tags. */
export const FLOCK_COUNT_BITS = 18;
/** The push away from the nearest is at most this many times one touching neighbour's. */
export const FLOCK_PUSH_MAX = 4;

const COUNT = 2 ** FLOCK_COUNT_BITS - 1;
const TAG = ~COUNT;
const L = FLOCK_LAYOUT;

/**
 * Places for a system of `capacity` particles: two a particle at least. Spread one to a cell, up to a third of the near
 * cells share a place and are missed for a moment; tables 4 and 16 times as large space a flock no better.
 */
export const flockCells = (capacity: number): number => 2 ** Math.ceil(Math.log2(Math.max(128, capacity) * 2));

/** What one particle reads: of the others, never of itself. */
export interface FlockView {
  /** How many are near (each counted by how near it is). */
  near: number;
  /** From the particle to their middle (metres), and how they move (metres a second). */
  readonly middle: Vec3;
  readonly velocity: Vec3;
  /** Away from those closer than the distance kept: up to 1 for each, `FLOCK_PUSH_MAX` in all. */
  readonly push: Vec3;
}

/** One system's cells, filled from its particles at the start of each step. */
export class FlockCells {
  private readonly table: Int32Array;
  private readonly mask: number;
  private readonly view: FlockView = { near: 0, middle: [0, 0, 0], velocity: [0, 0, 0], push: [0, 0, 0] };

  constructor(readonly spec: FlockSpec) {
    this.table = new Int32Array(spec.cells * L.stride);
    this.mask = spec.cells - 1;
  }

  /** Every particle into its two cells (x, y, z triples). */
  fill(position: Float32Array, velocity: Float32Array, count: number): void {
    const t = this.table;
    t.fill(0);
    const R = this.spec.radius;
    const S = this.spec.separation;
    for (let i = 0; i < count * 3; i += 3) {
      let x = position[i]! / R;
      let y = position[i + 1]! / R;
      let z = position[i + 2]! / R;
      let cx = Math.floor(x);
      let cy = Math.floor(y);
      let cz = Math.floor(z);
      let h = hash3(cx, cy, cz);
      let o = (h & this.mask) * L.stride;
      t[o] = t[o]! + 1 + (h & TAG);
      t[o + L.place] = t[o + L.place]! + placeSteps(x - cx);
      t[o + L.place + 1] = t[o + L.place + 1]! + placeSteps(y - cy);
      t[o + L.place + 2] = t[o + L.place + 2]! + placeSteps(z - cz);
      for (let k = 0; k < 3; k++) t[o + L.velocity + k] = t[o + L.velocity + k]! + speedSteps(velocity[i + k]! / R);
      x = position[i]! / S;
      y = position[i + 1]! / S;
      z = position[i + 2]! / S;
      cx = Math.floor(x);
      cy = Math.floor(y);
      cz = Math.floor(z);
      h = hash3(cx, cy, cz);
      o = (h & this.mask) * L.stride;
      t[o + L.near] = t[o + L.near]! + 1 + (h & TAG);
      t[o + L.nearPlace] = t[o + L.nearPlace]! + placeSteps(x - cx);
      t[o + L.nearPlace + 1] = t[o + L.nearPlace + 1]! + placeSteps(y - cy);
      t[o + L.nearPlace + 2] = t[o + L.nearPlace + 2]! + placeSteps(z - cz);
    }
  }

  /** How many a place counts, when only cell `h` is in it. */
  private countAt(at: number, h: number): number {
    const word = this.table[at]!;
    const n = word & COUNT;
    return Math.imul(n, 1 + (h & TAG)) === word ? n : 0;
  }

  /** What the particle at `p` moving at `v` (as it was filled in) sees. The answer is overwritten by the next read. */
  read(p: Vec3, v: Vec3): FlockView {
    this.readWide(p, v);
    this.readNear(p);
    return this.view;
  }

  private readWide(p: Vec3, v: Vec3): void {
    const t = this.table;
    const R = this.spec.radius;
    const x = p[0] / R;
    const y = p[1] / R;
    const z = p[2] / R;
    // The eight cells whose middles are round it, and how far it is on its way from the first to the last.
    const bx = Math.floor(x - 0.5);
    const by = Math.floor(y - 0.5);
    const bz = Math.floor(z - 0.5);
    const fx = x - 0.5 - bx;
    const fy = y - 0.5 - by;
    const fz = z - 0.5 - bz;
    // Its own cell is one of them: which.
    const own = Math.floor(x) - bx + (Math.floor(y) - by) * 2 + (Math.floor(z) - bz) * 4;
    let near = 0;
    let mx = 0;
    let my = 0;
    let mz = 0;
    let vx = 0;
    let vy = 0;
    let vz = 0;
    for (let k = 0; k < 8; k++) {
      const cx = bx + (k & 1);
      const cy = by + ((k >> 1) & 1);
      const cz = bz + (k >> 2);
      const h = hash3(cx, cy, cz);
      const o = (h & this.mask) * L.stride;
      const self = k === own ? 1 : 0;
      const n = this.countAt(o, h) - self;
      if (n <= 0) continue;
      const w = ((k & 1) === 1 ? fx : 1 - fx) * (((k >> 1) & 1) === 1 ? fy : 1 - fy) * (k >> 2 === 1 ? fz : 1 - fz);
      near += w * n;
      mx += w * (n * (cx - x) + (t[o + L.place]! - self * placeSteps(x - cx)) / FLOCK_PLACE_STEPS);
      my += w * (n * (cy - y) + (t[o + L.place + 1]! - self * placeSteps(y - cy)) / FLOCK_PLACE_STEPS);
      mz += w * (n * (cz - z) + (t[o + L.place + 2]! - self * placeSteps(z - cz)) / FLOCK_PLACE_STEPS);
      vx += (w * (t[o + L.velocity]! - self * speedSteps(v[0] / R))) / FLOCK_SPEED_STEPS;
      vy += (w * (t[o + L.velocity + 1]! - self * speedSteps(v[1] / R))) / FLOCK_SPEED_STEPS;
      vz += (w * (t[o + L.velocity + 2]! - self * speedSteps(v[2] / R))) / FLOCK_SPEED_STEPS;
    }
    const out = this.view;
    const k = near > 1e-6 ? R / near : 0;
    out.near = near > 1e-6 ? near : 0;
    set(out.middle, mx * k, my * k, mz * k);
    set(out.velocity, vx * k, vy * k, vz * k);
  }

  private readNear(p: Vec3): void {
    const t = this.table;
    const S = this.spec.separation;
    const x = p[0] / S;
    const y = p[1] / S;
    const z = p[2] / S;
    const bx = Math.floor(x) - 1;
    const by = Math.floor(y) - 1;
    const bz = Math.floor(z) - 1;
    let px = 0;
    let py = 0;
    let pz = 0;
    for (let k = 0; k < 27; k++) {
      const cx = bx + (k % 3);
      const cy = by + (((k / 3) | 0) % 3);
      const cz = bz + ((k / 9) | 0);
      const h = hash3(cx, cy, cz);
      const o = (h & this.mask) * L.stride + L.near;
      // The middle one of the 27 is its own.
      const self = k === 13 ? 1 : 0;
      const n = this.countAt(o, h) - self;
      if (n <= 0) continue;
      // From the middle of the cell's others to the particle, in cells.
      const steps = FLOCK_PLACE_STEPS * n;
      const ex = x - cx - (t[o + 1]! - self * placeSteps(x - cx)) / steps;
      const ey = y - cy - (t[o + 2]! - self * placeSteps(y - cy)) / steps;
      const ez = z - cz - (t[o + 3]! - self * placeSteps(z - cz)) / steps;
      const d = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (d < 1e-4 || d >= 1) continue;
      const a = (n * (1 - d)) / d;
      px += ex * a;
      py += ey * a;
      pz += ez * a;
    }
    const l = Math.sqrt(px * px + py * py + pz * pz);
    const k = l > FLOCK_PUSH_MAX ? FLOCK_PUSH_MAX / l : 1;
    set(this.view.push, px * k, py * k, pz * k);
  }
}

/** A place in its cell (0–1) in steps. */
const placeSteps = (f: number): number => Math.floor(f * FLOCK_PLACE_STEPS);
/** A velocity (cells a second) in steps, held to the largest counted. */
const speedSteps = (v: number): number => Math.max(-FLOCK_SPEED_MAX, Math.min(FLOCK_SPEED_MAX, Math.floor(v * FLOCK_SPEED_STEPS + 0.5)));

function set(out: Vec3, x: number, y: number, z: number): void {
  out[0] = x;
  out[1] = y;
  out[2] = z;
}
