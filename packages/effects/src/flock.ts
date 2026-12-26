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
 * - **near** cells, an edge as long as the distance kept: how many, where,
 *   and the first and the last of them (by their place). The 27 round a
 *   particle hold every one closer than that distance, and it is pushed off
 *   each: up to three in a cell are told apart (the first, the last, and what
 *   the sum leaves of the third), more than three count as the first, the
 *   last and the middle of the rest. A push off the middle of them all would
 *   hide one close by behind another across its cell, and a crowded flock
 *   would gather in knots.
 *
 * Space has no end and a table has, so a cell's place in it is its hash, and
 * every particle adds its cell's tag to the count too: where two cells share
 * a place the count does not fit the tags, and the place reads as empty (a
 * particle misses a few neighbours; it never sees any that are not there).
 * Each step has places of its own, so none is missed for long: a crowd would
 * gather in a near cell that stayed missed, where nothing pushes it apart.
 * And a near cell has two places, and is read at either where it is alone,
 * which keeps the push steady from step to step.
 *
 * All of it is whole numbers, so it comes out the same in whatever order
 * the particles are added: the WebGPU executor adds them from many threads
 * at once (three-adapter `effects-gpu-flock.ts`) and reads what this
 * reference reads.
 */
import type { Vec3 } from './math';
import { hash3, hashStart } from './rng';

/** What a system's Flock block asks of its cells (lengths in metres). */
export interface FlockSpec {
  /** A wide cell's edge. */
  readonly radius: number;
  /** A near cell's edge. */
  readonly separation: number;
  /** Places for wide cells in the table: a power of two (`FLOCK_LAYOUT` has more for the near ones). */
  readonly cells: number;
}

/**
 * The table, in whole numbers: a place of `wide` for each wide cell (its count, place and velocity), then `nearPlaces`
 * times as many of `near.size` for the near ones (count, place, and which place in the cell is the first and the last:
 * both the largest of what is added, 2^30 less the place's number and one more than it, so that nothing yet is 0).
 * `stride`: how many there are in all for each wide place.
 */
export const FLOCK_LAYOUT = Object.freeze({
  count: 0,
  place: 1,
  velocity: 4,
  wide: 7,
  near: Object.freeze({ count: 0, place: 1, first: 4, last: 5, size: 6 }),
  nearPlaces: 4,
  stride: 7 + 4 * 6,
});
/** Steps of a wide cell's edge a place in it is counted in, and a velocity a second. */
export const FLOCK_PLACE_STEPS = 4096;
export const FLOCK_SPEED_STEPS = 256;
/** A near cell's edge is 2^this steps: a place in it, the steps of its three axes side by side, is one whole number. */
export const FLOCK_NEAR_BITS = 10;
/** What a near cell's hash is multiplied by for its second place (its highest bits; the first is the hash's lowest). */
export const FLOCK_NEAR_OTHER = 0x9e3779b1;
/** The largest velocity counted (steps: 32 wide cells a second): the sums of the most particles a table takes fit 32 bits. */
export const FLOCK_SPEED_MAX = 8191;
/** The bits of a count that hold it; the ones above hold the tags. */
export const FLOCK_COUNT_BITS = 18;
/** A table's places are its step's: they come round again after this many steps (whole numbers a 32-bit float holds). */
export const FLOCK_STEPS = 2 ** 24;
/** The push away from the nearest is at most this many times one touching neighbour's. */
export const FLOCK_PUSH_MAX = 4;

const COUNT = 2 ** FLOCK_COUNT_BITS - 1;
const TAG = ~COUNT;
const L = FLOCK_LAYOUT;
const NEAR = FLOCK_LAYOUT.near;
const NEAR_STEPS = 2 ** FLOCK_NEAR_BITS;
const NEAR_CODES = 2 ** (3 * FLOCK_NEAR_BITS);

/**
 * Places for a system of `capacity` particles: two a particle at least, and eight for near cells. Flying one to a cell,
 * at most one near cell in twenty shares both of its places and is missed for the step.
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
  private readonly wideMask: number;
  /** Where the near cells' places start; which of them is a hash's first, and its other one. */
  private readonly nearStart: number;
  private readonly nearMask: number;
  private readonly nearShift: number;
  /** Every cell's hash starts from this step's number. */
  private start = 0;
  private readonly view: FlockView = { near: 0, middle: [0, 0, 0], velocity: [0, 0, 0], push: [0, 0, 0] };

  constructor(readonly spec: FlockSpec) {
    this.table = new Int32Array(spec.cells * L.stride);
    this.wideMask = spec.cells - 1;
    this.nearStart = spec.cells * L.wide;
    this.nearMask = spec.cells * L.nearPlaces - 1;
    this.nearShift = 32 - Math.log2(spec.cells * L.nearPlaces);
  }

  private wideAt(h: number): number {
    return (h & this.wideMask) * L.wide;
  }

  private nearAt(h: number): number {
    return this.nearStart + (h & this.nearMask) * NEAR.size;
  }

  /** The near cell's other place: never its first. */
  private nearOther(h: number): number {
    const first = h & this.nearMask;
    const other = Math.imul(h, FLOCK_NEAR_OTHER) >>> this.nearShift;
    return this.nearStart + (other === first ? other ^ 1 : other) * NEAR.size;
  }

  /** Every particle into its two cells (x, y, z triples). `step`: how many the play took before this one. */
  fill(position: Float32Array, velocity: Float32Array, count: number, step: number): void {
    this.table.fill(0);
    this.start = hashStart(step % FLOCK_STEPS);
    for (let i = 0; i < count * 3; i += 3) {
      this.addWide(position, velocity, i);
      const x = nearSteps(position[i]! / this.spec.separation);
      const y = nearSteps(position[i + 1]! / this.spec.separation);
      const z = nearSteps(position[i + 2]! / this.spec.separation);
      const h = hash3(this.start, nearCell(x), nearCell(y), nearCell(z));
      this.addNear(this.nearAt(h), h, inCell(x), inCell(y), inCell(z));
      this.addNear(this.nearOther(h), h, inCell(x), inCell(y), inCell(z));
    }
  }

  private addWide(position: Float32Array, velocity: Float32Array, i: number): void {
    const t = this.table;
    const R = this.spec.radius;
    const x = position[i]! / R;
    const y = position[i + 1]! / R;
    const z = position[i + 2]! / R;
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const cz = Math.floor(z);
    const h = hash3(this.start, cx, cy, cz);
    const o = this.wideAt(h);
    t[o] = t[o]! + 1 + (h & TAG);
    t[o + L.place] = t[o + L.place]! + placeSteps(x - cx);
    t[o + L.place + 1] = t[o + L.place + 1]! + placeSteps(y - cy);
    t[o + L.place + 2] = t[o + L.place + 2]! + placeSteps(z - cz);
    for (let k = 0; k < 3; k++) t[o + L.velocity + k] = t[o + L.velocity + k]! + speedSteps(velocity[i + k]! / R);
  }

  private addNear(o: number, h: number, x: number, y: number, z: number): void {
    const t = this.table;
    const code = nearCode(x, y, z);
    t[o] = t[o]! + 1 + (h & TAG);
    t[o + NEAR.place] = t[o + NEAR.place]! + x;
    t[o + NEAR.place + 1] = t[o + NEAR.place + 1]! + y;
    t[o + NEAR.place + 2] = t[o + NEAR.place + 2]! + z;
    t[o + NEAR.first] = Math.max(t[o + NEAR.first]!, NEAR_CODES - code);
    t[o + NEAR.last] = Math.max(t[o + NEAR.last]!, code + 1);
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
      const h = hash3(this.start, cx, cy, cz);
      const o = this.wideAt(h);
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
    // All in whole steps, as the particle was added: it tells its own place from the others', and one on the same spot is no way off.
    const x = nearSteps(p[0] / this.spec.separation);
    const y = nearSteps(p[1] / this.spec.separation);
    const z = nearSteps(p[2] / this.spec.separation);
    const mine = nearCode(inCell(x), inCell(y), inCell(z));
    const hx = nearCell(x);
    const hy = nearCell(y);
    const hz = nearCell(z);
    const push = this.view.push;
    set(push, 0, 0, 0);
    for (let k = 0; k < 27; k++) {
      const cx = hx - 1 + (k % 3);
      const cy = hy - 1 + (((k / 3) | 0) % 3);
      const cz = hz - 1 + ((k / 9) | 0);
      const h = hash3(this.start, cx, cy, cz);
      let o = this.nearAt(h);
      let n = this.countAt(o, h);
      if (n === 0 && t[o] !== 0) {
        o = this.nearOther(h);
        n = this.countAt(o, h);
      }
      // The middle one of the 27 is its own.
      const own = k === 13;
      if (n === 0 || (own && n === 1)) continue;
      // From the cell's corner to the particle.
      const fx = x - cx * NEAR_STEPS;
      const fy = y - cy * NEAR_STEPS;
      const fz = z - cz * NEAR_STEPS;
      const first = NEAR_CODES - t[o + NEAR.first]!;
      const isFirst = own && first === mine;
      if (!isFirst) pushOff(push, fx - codeX(first), fy - codeY(first), fz - codeZ(first), 1);
      if (n === 1) continue;
      const last = t[o + NEAR.last]! - 1;
      const isLast = own && !isFirst && last === mine;
      if (!isLast) pushOff(push, fx - codeX(last), fy - codeY(last), fz - codeZ(last), 1);
      const self = own && !isFirst && !isLast ? 1 : 0;
      const rest = n - 2 - self;
      if (rest === 0) continue;
      const rx = t[o + NEAR.place]! - codeX(first) - codeX(last) - self * fx;
      const ry = t[o + NEAR.place + 1]! - codeY(first) - codeY(last) - self * fy;
      const rz = t[o + NEAR.place + 2]! - codeZ(first) - codeZ(last) - self * fz;
      pushOff(push, fx - rx / rest, fy - ry / rest, fz - rz / rest, rest);
    }
    const l = Math.sqrt(push[0] * push[0] + push[1] * push[1] + push[2] * push[2]);
    const k = l > FLOCK_PUSH_MAX ? FLOCK_PUSH_MAX / l : 1;
    set(push, push[0] * k, push[1] * k, push[2] * k);
  }
}

/** A place in its wide cell (0–1) in steps. */
const placeSteps = (f: number): number => Math.floor(f * FLOCK_PLACE_STEPS);
/** A place along an axis (near cells) in steps, the cell that is in, and how far into it. */
const nearSteps = (v: number): number => Math.floor(v * NEAR_STEPS);
const nearCell = (steps: number): number => Math.floor(steps / NEAR_STEPS);
const inCell = (steps: number): number => steps - nearCell(steps) * NEAR_STEPS;
/** A place in a near cell as one number, and its axes read back. */
const nearCode = (x: number, y: number, z: number): number => x + (y << FLOCK_NEAR_BITS) + (z << (2 * FLOCK_NEAR_BITS));
const codeX = (code: number): number => code & (NEAR_STEPS - 1);
const codeY = (code: number): number => (code >> FLOCK_NEAR_BITS) & (NEAR_STEPS - 1);
const codeZ = (code: number): number => code >> (2 * FLOCK_NEAR_BITS);
/** Adds the push off `n` that are the way (x, y, z) steps back from the particle: 1 each touching it, 0 from a cell's edge on. */
function pushOff(push: Vec3, x: number, y: number, z: number, n: number): void {
  const d = Math.sqrt(x * x + y * y + z * z) / NEAR_STEPS;
  if (d === 0 || d >= 1) return;
  const a = (n * (1 - d)) / (d * NEAR_STEPS);
  push[0] += x * a;
  push[1] += y * a;
  push[2] += z * a;
}
/** A velocity (cells a second) in steps, held to the largest counted. */
const speedSteps = (v: number): number => Math.max(-FLOCK_SPEED_MAX, Math.min(FLOCK_SPEED_MAX, Math.floor(v * FLOCK_SPEED_STEPS + 0.5)));

function set(out: Vec3, x: number, y: number, z: number): void {
  out[0] = x;
  out[1] = y;
  out[2] = z;
}
