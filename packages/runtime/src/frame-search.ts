/**
 * How a moment of a clip is described, and the search among many of them for
 * the one that fits a wanted description best.
 *
 * - **A description**: the path ahead (where the object will be and face a
 *   third, two thirds and a whole second later, in its own frame), and the
 *   body: how high the hips are and how they move, where both feet are and how
 *   they move, and where both hands are. On foot the hands say nothing: arms
 *   swing as they like.
 * - **Alike in weight.** Each group of numbers is divided by a measure, so
 *   centimetres and metres a second count alike: over clips to go about with,
 *   how much the group varies in them; for everything else a share of the
 *   legs' length, for a handful of clips varies by chance.
 * - **The search** is over every frame of the clips for one use. Frames lie in
 *   groups with the least and the most each number reaches in them, and a group
 *   that cannot hold a better frame is passed over.
 *
 * Pure and deterministic.
 */
import type { PathPoint } from './path-point';

/** How far ahead the path is compared (seconds). */
export const MATCH_AHEAD: readonly number[] = Object.freeze([1 / 3, 2 / 3, 1]);

/** The path ahead: where it is (two numbers a point), then which way it faces (two numbers a point). */
const PATH_AT = 0;
export const PATH_FACING = 6;
export const AHEAD_SIZE = 12;

/** The body's numbers. */
export const HIPS_AT = 0;
export const HIPS_SPEED = 1;
export const FEET_SPEED = 4;
export const FEET_AT = 10;
export const HANDS_AT = 16;
export const BODY_SIZE = 22;

/** The groups of a body's numbers that are scaled together: where they start, how many, how much they count, and their measure (of the legs' length, and a second). */
const GROUPS: readonly (readonly [at: number, size: number, weight: number, measure: number])[] = [
  [HIPS_AT, 1, 0.5, 0.15], [HIPS_SPEED, 3, 1, 0.8], [FEET_SPEED, 3, 1, 1.5], [FEET_SPEED + 3, 3, 1, 1.5], [FEET_AT, 3, 0.75, 0.25], [FEET_AT + 3, 3, 0.75, 0.25], [HANDS_AT, 3, 0.75, 0.25], [HANDS_AT + 3, 3, 0.75, 0.25],
];
/** The same of the path's. */
const PATH_GROUPS: typeof GROUPS = [[PATH_AT, 6, 1, 0.3], [PATH_FACING, 6, 1.5, 0.5]];

/**
 * A fade hides a small jump of the body well and any large one about as badly: a body this far from a frame's counts
 * half of it, one further away ever less. So a set of few clips, with nothing between a walk and a run, still gets from
 * the one to the other once the path asks for it.
 */
const FAR = 20;
export const counted = (d: number): number => (d * FAR) / (d + FAR);
/** The distance that counts `c`. */
const uncounted = (c: number): number => (c < FAR ? (c * FAR) / (FAR - c) : Infinity);

/**
 * How a clip would go on past its end is a guess, and it has to be left before it gets there: a frame counts this much
 * further away when all of the path ahead is guessed. And one that stands now but not for these seconds counts a little
 * further away than one that does: before a walk begins somebody stands as well as anybody, but only for that moment.
 */
const GUESSED = 8;
const RESTLESS = 1;
const RESTS_FOR = 3;

/** Frames in a group the search can pass over, and groups in a larger one. */
const SMALL = 16;
const LARGE = 4;

/** Write the path ahead (steps in its own frame, one for each of {@link MATCH_AHEAD}); `wall`: it goes across and up one, not over the ground. */
export function describeAhead(out: Float64Array | Float32Array, at: number, ahead: readonly PathPoint[], wall: boolean): void {
  ahead.forEach((p, k) => {
    out[at + PATH_AT + k * 2] = p.x;
    out[at + PATH_AT + k * 2 + 1] = wall ? p.y : p.z;
    out[at + PATH_FACING + k * 2] = Math.sin(p.yaw);
    out[at + PATH_FACING + k * 2 + 1] = Math.cos(p.yaw);
  });
}

/** What a body's numbers are multiplied by to compare two of them: a share of the legs' length. */
export function bodyMeasure(legs: number): Float64Array {
  const out = new Float64Array(BODY_SIZE);
  for (const [at, size, weight, measure] of GROUPS) out.fill(weight / (measure * legs), at, at + size);
  return out;
}

/** A description to look for: its numbers (scaled) and how many of them count (a body that is in none of the frames is matched by its path alone). */
export interface WantedFrame {
  readonly numbers: Float64Array;
  size: number;
}

export const wantedFrame = (): WantedFrame => ({ numbers: new Float64Array(AHEAD_SIZE + BODY_SIZE), size: AHEAD_SIZE + BODY_SIZE });

/** The frames of the clips for one use, as they are read. */
export interface SearchedFrames {
  /** Their first and how many (of all the frames of the motion). */
  readonly first: number;
  readonly count: number;
  /** By frame of the motion: the path ahead and the body, in the model's units. */
  readonly ahead: Float32Array;
  readonly bodies: Float32Array;
  /** By frame of the motion: 1: the search may pick it. */
  readonly open: Uint8Array;
  /** By frame of the motion: the seconds a character may play on from it, and for how many of them it goes on standing (0: it goes somewhere). */
  readonly left: Float32Array;
  readonly rests: Float32Array;
  /** How many of these are for every day: the rest is only looked at when it is asked for, and no measure of what is usual. */
  readonly usual: number;
}

export class FrameSearch {
  /** Numbers in a description. */
  readonly size: number;
  private readonly described: Float32Array;
  /** How much further away each frame counts because its clip has to be left soon. */
  private readonly brief: Float32Array;
  private readonly mean: Float64Array;
  private readonly scale: Float64Array;
  /** Least and most of each number in groups of frames, and in groups of those. */
  private readonly small: Float32Array;
  private readonly large: Float32Array;

  /** `legs`: groups are measured by it; null: by how much they vary over these frames. `hands`: they count. */
  constructor(private readonly of: SearchedFrames, legs: number | null, hands: boolean) {
    this.size = AHEAD_SIZE + (hands ? BODY_SIZE : HANDS_AT);
    this.mean = new Float64Array(this.size);
    this.scale = new Float64Array(this.size);
    if (legs === null) this.byVariance();
    else {
      this.scale.set(bodyMeasure(legs).subarray(0, this.size - AHEAD_SIZE), AHEAD_SIZE);
      for (const [at, size, weight, measure] of PATH_GROUPS) this.scale.fill(weight / (at === PATH_FACING ? measure : measure * legs), at, at + size);
    }
    this.described = new Float32Array(of.count * this.size);
    for (let i = 0; i < of.count; i += 1) for (let k = 0; k < this.size; k += 1) this.described[i * this.size + k] = (this.read(i, k) - this.mean[k]!) * this.scale[k]!;
    const all = MATCH_AHEAD[MATCH_AHEAD.length - 1]!;
    this.brief = Float32Array.from({ length: of.count }, (_, i) => {
      const [left, rests] = [of.left[of.first + i]!, of.rests[of.first + i]!];
      return GUESSED * Math.max(0, 1 - left / all) + (rests > 0 ? RESTLESS * Math.max(0, 1 - rests / RESTS_FOR) : 0);
    });
    this.small = this.bounds(SMALL);
    this.large = this.bounds(SMALL * LARGE);
  }

  /** Number `k` of frame `i` of these as it was read. */
  private read(i: number, k: number): number {
    const { first, ahead, bodies } = this.of;
    return k < AHEAD_SIZE ? ahead[(first + i) * AHEAD_SIZE + k]! : bodies[(first + i) * BODY_SIZE + k - AHEAD_SIZE]!;
  }

  /** Measure each group of numbers by how much it varies over the frames the search may pick. */
  private byVariance(): void {
    const { first, usual: count, open } = this.of;
    let n = 0;
    for (let i = 0; i < count; i += 1) {
      if (open[first + i] === 0) continue;
      n += 1;
      for (let k = 0; k < this.size; k += 1) this.mean[k]! += this.read(i, k);
    }
    for (let k = 0; k < this.size; k += 1) this.mean[k]! /= Math.max(1, n);
    const spread = new Float64Array(this.size);
    for (let i = 0; i < count; i += 1) if (open[first + i] === 1) for (let k = 0; k < this.size; k += 1) spread[k]! += (this.read(i, k) - this.mean[k]!) ** 2;
    for (const [groups, from] of [[PATH_GROUPS, 0], [GROUPS, AHEAD_SIZE]] as const) {
      for (const [at, size, weight] of groups) {
        if (from + at >= this.size) continue;
        let sum = 0;
        for (let k = from + at; k < from + at + size; k += 1) sum += Math.sqrt(spread[k]! / Math.max(1, n)) / size;
        this.scale.fill(sum > 1e-6 ? weight / sum : 0, from + at, from + at + size);
      }
    }
  }

  private bounds(group: number): Float32Array {
    const { size } = this;
    const { first, count, open } = this.of;
    const groups = Math.ceil(count / group);
    const out = new Float32Array(groups * 2 * size);
    for (let g = 0; g < groups; g += 1) {
      const at = g * 2 * size;
      out.fill(Infinity, at, at + size);
      out.fill(-Infinity, at + size, at + 2 * size);
      for (let i = g * group; i < Math.min(count, (g + 1) * group); i += 1) {
        if (open[first + i] === 0) continue;
        for (let k = 0; k < size; k += 1) {
          const v = this.described[i * size + k]!;
          out[at + k] = Math.min(out[at + k]!, v);
          out[at + size + k] = Math.max(out[at + size + k]!, v);
        }
      }
    }
    return out;
  }

  /** Whether a frame (of the motion) is one of these. */
  has(frame: number): boolean {
    return frame >= this.of.first && frame < this.of.first + this.of.count;
  }

  /** Look for `body` (null: whatever it is) on the path `ahead` describes. */
  want(out: WantedFrame, body: Float64Array | null, ahead: Float64Array): void {
    const { numbers } = out;
    out.size = body === null ? AHEAD_SIZE : this.size;
    for (let k = 0; k < out.size; k += 1) numbers[k] = ((k < AHEAD_SIZE ? ahead[k]! : body![k - AHEAD_SIZE]!) - this.mean[k]!) * this.scale[k]!;
  }

  /** How far a frame (of the motion) is from a wanted description: the squared distance of the paths, how soon it has to be left, and what the bodies' counts (once it is past `most`, any number from there on). */
  distance(frame: number, wanted: WantedFrame, most = Infinity): number {
    const at = (frame - this.of.first) * this.size;
    const sum = (from: number, to: number, limit: number): number => {
      let d = 0;
      for (let k = from; k < to && d < limit; k += 1) d += (this.described[at + k]! - wanted.numbers[k]!) ** 2;
      return d;
    };
    const brief = this.brief[frame - this.of.first]!;
    const path = brief + sum(0, AHEAD_SIZE, most - brief);
    return path >= most || wanted.size === AHEAD_SIZE ? path : path + counted(sum(AHEAD_SIZE, wanted.size, uncounted(most - path)));
  }

  /** The frame nearest to a wanted description, if one is nearer than `within` (`all`: not only among those for every day). */
  nearest(wanted: WantedFrame, within = Infinity, all = false): { frame: number; distance: number } | null {
    const { numbers, size: counts } = wanted;
    const { size } = this;
    const { first, open } = this.of;
    const count = all ? this.of.count : this.of.usual;
    let best = within;
    let found = -1;
    /** Whether a group may hold a nearer frame. */
    const may = (bounds: Float32Array, group: number): boolean => {
      const at = group * 2 * size;
      const under = (from: number, to: number, limit: number): number => {
        let sum = 0;
        for (let k = from; k < to && sum < limit; k += 1) {
          const v = numbers[k]!;
          const d = v < bounds[at + k]! ? bounds[at + k]! - v : v > bounds[at + size + k]! ? v - bounds[at + size + k]! : 0;
          sum += d * d;
        }
        return sum;
      };
      const path = under(0, AHEAD_SIZE, best);
      if (path >= best || counts === AHEAD_SIZE) return path < best;
      const limit = uncounted(best - path);
      return under(AHEAD_SIZE, counts, limit) < limit;
    };
    const span = SMALL * LARGE;
    for (let g = 0; g * span < count; g += 1) {
      if (!may(this.large, g)) continue;
      for (let s = g * LARGE; s < (g + 1) * LARGE && s * SMALL < count; s += 1) {
        if (!may(this.small, s)) continue;
        for (let i = s * SMALL; i < Math.min(count, (s + 1) * SMALL); i += 1) {
          if (open[first + i] === 0) continue;
          const d = this.distance(first + i, wanted, best);
          if (d < best) {
            best = d;
            found = first + i;
          }
        }
      }
    }
    return found < 0 ? null : { frame: found, distance: best };
  }
}
