/**
 * A brick of live probes as the probe lighting reads it: its probes' records (`surface-probes.ts`) into the texels
 * `probe-pack.ts` lays out for a tile, which `packProbeTile` makes from a baked tile's file.
 *
 * It runs for every brick a frame sends, so it is written out for a brick's one size and its records: the numbers are
 * laid out in the order of the texels first and made half floats in one go.
 */
import { PROBE_ATLAS_PADDING, PROBE_FILLED, PROBE_MOVED, PROBE_VALID } from '@thirdlight/project-model';

import { halfOf } from './half-floats';
import { PROBE_BRICK_SIDE as N } from './probe-bricks';
import { PROBE_NEVER_LIT, PROBE_WEIGHT_FILLED } from './probe-weights';
import { PROBE_AXES_AT, PROBE_FLOATS, type LiveProbes } from './surface-probes';

const PROBES = N * N * N;
/** Slices from one of a probe's texels to the next. */
const TEXEL_SLICES = N + 2 * PROBE_ATLAS_PADDING;
/** A probe's texels: its light in four, its walls in two. */
const TEXELS = 6;
/** Numbers of all probes' one texel, and of one slice of them. */
const TEXEL = PROBES * 4;
const SLICE = N * N * 4;
/** Where the walls' texels start. */
const WALLS = 4 * TEXEL;
/** From a probe to the next along each axis, within the brick. */
const NEXT = [1, N, N * N] as const;

/** A brick's numbers, one texel of all its probes after the other, and the same as bits. */
const NUMBERS = new Float32Array(TEXELS * TEXEL);
const BITS = new Uint32Array(NUMBERS.buffer);

/** What probe `i` is, as a tile says it of its probes. */
function validityOf(p: LiveProbes, i: number, weight: number): number {
  if (!p.probeLit(i)) return PROBE_NEVER_LIT;
  if (weight <= PROBE_WEIGHT_FILLED) return PROBE_FILLED;
  return p.probeMoved(i) ? PROBE_MOVED : PROBE_VALID;
}

/**
 * The walls of the brick's probe `l`, whose axis rays' record starts at `rays`: one stands between it and the next
 * along an axis where each of the two sees a surface before the other, in the middle of the two surfaces (a share of
 * the way).
 */
function layWalls(p: LiveProbes, first: number, l: number, rays: number, step: number): void {
  const { state, lattice } = p;
  for (let a = 0; a < 3; a += 1) {
    const o = WALLS + (a === 2 ? TEXEL : 0) + l * 4 + (a === 1 ? 2 : 0);
    NUMBERS[o] = NUMBERS[o + 1] = 0;
    const next = NEXT[a]!;
    if (Math.floor(l / next) % N === N - 1) continue;
    const here = state[rays + a * 2]!;
    const there = state[lattice[first + l + next]! * PROBE_FLOATS + PROBE_AXES_AT + a * 2 + 1]!;
    if (!(here > 0 && here < step && there > 0 && there < step)) continue;
    NUMBERS[o] = 1;
    NUMBERS[o + 1] = (here / step + (1 - there / step)) / 2;
  }
}

/**
 * Brick `gi` of `p` into `out` from `at` on, `slice` numbers from one slice of its texels to the next (more than its
 * own where bricks are written side by side); `validity` takes what its probes are. Whether that changed.
 */
export function packLiveBrick(p: LiveProbes, gi: number, out: Uint16Array, at: number, slice: number, validity: Float32Array): boolean {
  const { state, lattice } = p;
  const g = p.grids[gi]!;
  const step = (g.max[0] - g.min[0]) / (N - 1);
  let changed = false;
  for (let l = 0; l < PROBES; l += 1) {
    const i = lattice[g.at + l]!;
    const rec = i * PROBE_FLOATS;
    const w = p.probeWeight(i);
    const is = validityOf(p, i, w);
    if (validity[l] !== is) {
      validity[l] = is;
      changed = true;
    }
    // The first band's three numbers and the weight, then the second's nine: light times the weight, as the filter goes between them.
    const o = l * 4;
    NUMBERS[o] = state[rec]! * w;
    NUMBERS[o + 1] = state[rec + 1]! * w;
    NUMBERS[o + 2] = state[rec + 2]! * w;
    NUMBERS[o + 3] = w;
    for (let c = 0; c < 4; c += 1) {
      NUMBERS[o + TEXEL + c] = state[rec + 3 + c]! * w;
      NUMBERS[o + 2 * TEXEL + c] = state[rec + 7 + c]! * w;
    }
    NUMBERS[o + 3 * TEXEL] = state[rec + 11]! * w;
    layWalls(p, g.at, l, rec + PROBE_AXES_AT, step);
  }
  for (let t = 0; t < TEXELS; t += 1) {
    const first = at + (t * TEXEL_SLICES + PROBE_ATLAS_PADDING) * slice;
    for (let z = 0; z < N; z += 1) {
      const from = t * TEXEL + z * SLICE;
      const to = first + z * slice;
      for (let k = 0; k < SLICE; k += 1) out[to + k] = halfOf(NUMBERS[from + k]!, BITS[from + k]!);
    }
    // The padding slices hold what the outermost ones do.
    const last = first + (N - 1) * slice;
    for (let s = 1; s <= PROBE_ATLAS_PADDING; s += 1) {
      out.copyWithin(first - s * slice, first, first + SLICE);
      out.copyWithin(last + s * slice, last, last + SLICE);
    }
  }
  return changed;
}
