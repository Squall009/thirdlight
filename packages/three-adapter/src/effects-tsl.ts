/**
 * TSL twins of the effect reference maths (`@thirdlight/effects`)
 * for the WebGPU compute executor — each function mirrors its CPU
 * counterpart operation by operation so the GPU draws the same random
 * numbers and follows the same formulas:
 *
 * - `hash32` (murmur3-style mixing) and the mulberry32 `Rng` on u32 — bit
 *   exact (WGSL u32 arithmetic wraps like `Math.imul`); a float draw is the
 *   top 24 bits (the CPU divides all 32 bits by 2^32: they differ below
 *   2^-24);
 * - quaternion rotation and the effect-origin transforms of `math.ts`;
 * - curves and gradients (keys and stops are node data: unrolled);
 * - the seeded improved Perlin noise and its curl (the permutation table is
 *   a small storage buffer per effect seed).
 *
 * Pure node construction: needs no GPU (unit-tested in Node).
 */
import * as TSLTyped from 'three/tsl';

import { CURL_OFFSETS, srgbToLinear } from '@thirdlight/effects';

import { ProgramFunctionNode } from './program-function';

export type N = any;
/** TSL untyped: node types here follow the effect graph's port types, which the checker cannot see. */
const TSL: N = TSLTyped;

const { uint, float, vec3, vec4, If, select } = TSL;

/** One murmur3 mixing round of `h` with the 32-bit value `v` (h is a u32 var). */
function mixInto(h: N, v: N): void {
  const k = uint(v).toVar();
  k.assign(k.mul(uint(0xcc9e2d51)));
  k.assign(k.shiftLeft(uint(15)).bitOr(k.shiftRight(uint(17))));
  k.assign(k.mul(uint(0x1b873593)));
  h.assign(h.bitXor(k));
  h.assign(h.shiftLeft(uint(13)).bitOr(h.shiftRight(uint(19))));
  h.assign(h.mul(uint(5)).add(uint(0xe6546b64)));
}

function finish(h: N): N {
  h.assign(h.bitXor(h.shiftRight(uint(16))));
  h.assign(h.mul(uint(0x85ebca6b)));
  h.assign(h.bitXor(h.shiftRight(uint(13))));
  h.assign(h.mul(uint(0xc2b2ae35)));
  h.assign(h.bitXor(h.shiftRight(uint(16))));
  return h;
}

const START = 0x9e3779b9;

/** `hash32(...values)` of the reference (values are u32 nodes or numbers). */
export function hash32(...values: N[]): N {
  const h = uint(START).toVar();
  for (const v of values) mixInto(h, typeof v === 'number' ? uint(v >>> 0) : v);
  return finish(h);
}

/** `hashStart` and `hash3` of the reference: `hash32(v, a, b, c)`, its first round done once for many. */
export function hashStart(v: N): N {
  const h = uint(START).toVar();
  mixInto(h, v);
  return h;
}

export function hash3(start: N, a: N, b: N, c: N): N {
  const h = start.toVar();
  for (const v of [a, b, c]) mixInto(h, v);
  return finish(h);
}

/** A u32 → [0, 1) (the top 24 bits: exact in f32). */
export function unitFloat(h: N): N {
  return float(uint(h).shiftRight(uint(8))).mul(1 / 16777216);
}

/** `hashFloat(...values)`. */
export function hashFloat(...values: N[]): N {
  return unitFloat(hash32(...values));
}

/** The reference's mulberry32 generator on a u32 state var: `next()` in [0, 1), `range(a, b)`. */
export class TslRng {
  private readonly state: N;
  constructor(seed: N) {
    this.state = uint(seed).toVar();
  }
  next(): N {
    this.state.assign(this.state.add(uint(0x6d2b79f5)));
    const t = this.state.toVar();
    t.assign(t.bitXor(t.shiftRight(uint(15))).mul(t.bitOr(uint(1))));
    t.assign(t.bitXor(t.add(t.bitXor(t.shiftRight(uint(7))).mul(t.bitOr(uint(61))))));
    // A var: every later use reads this draw (the node tree would otherwise re-evaluate it).
    return unitFloat(t.bitXor(t.shiftRight(uint(14)))).toVar();
  }
  range(a: N, b: N): N {
    const x = this.next();
    return float(a).add(float(b).sub(a).mul(x));
  }
}

// ---- vectors and the effect origin -------------------------------------------------------

/** Rotate v by the unit quaternion q (vec4 x, y, z, w) — `math.ts rotate`. */
export function rotate(q: N, v: N): N {
  const t = TSL.cross(q.xyz, v).mul(2);
  return v.add(t.mul(q.w)).add(TSL.cross(q.xyz, t));
}
export const conjugate = (q: N): N => vec4(q.xyz.negate(), q.w);
/** Component-wise a / b with 0 where b is 0 (`div3`). */
export function div3(a: N, b: N): N {
  const safe = (x: N, y: N): N => select(y.equal(0), float(0), x.div(y));
  return vec3(safe(a.x, b.x), safe(a.y, b.y), safe(a.z, b.z));
}
/** `normalize` with 0 for a (near) zero vector. */
export function normalize0(v: N): N {
  const l = TSL.length(v);
  return select(l.greaterThan(1e-12), v.div(l), vec3(0));
}

/** The effect origin: position, rotation (quaternion), scale — as uniforms. */
export interface OriginNodes {
  position: N;
  rotation: N;
  scale: N;
}
export const toWorldPoint = (o: OriginNodes, p: N): N => rotate(o.rotation, o.scale.mul(p)).add(o.position);
export const toWorldVector = (o: OriginNodes, v: N): N => rotate(o.rotation, o.scale.mul(v));
export const toWorldDirection = (o: OriginNodes, d: N): N => normalize0(rotate(o.rotation, div3(d, o.scale)));
export const toLocalPoint = (o: OriginNodes, p: N): N => div3(rotate(conjugate(o.rotation), p.sub(o.position)), o.scale);
export const toLocalVector = (o: OriginNodes, v: N): N => div3(rotate(conjugate(o.rotation), v), o.scale);

// ---- curves and gradients ------------------------------------------------------------------

/** `evalCurve(keys, t)`: linear between keys, clamped outside (keys are data). */
export function curveNode(keys: readonly number[], t: N): N {
  const n = keys.length >> 1;
  if (n === 0) return float(0);
  const out = float(keys[n * 2 - 1]!).toVar();
  // Walk the segments backwards: the first segment whose end is ≥ t wins (as the reference's loop).
  for (let i = n - 1; i >= 1; i--) {
    const t0 = keys[i * 2 - 2]!;
    const v0 = keys[i * 2 - 1]!;
    const t1 = keys[i * 2]!;
    const v1 = keys[i * 2 + 1]!;
    const seg = t1 > t0 ? float(v0).add(float(v1 - v0).mul(t.sub(t0)).div(t1 - t0)) : float(v1);
    If(t.lessThanEqual(t1), () => {
      out.assign(seg);
    });
  }
  If(t.lessThanEqual(keys[0]!), () => {
    out.assign(float(keys[1]!));
  });
  return out;
}

const srgbChannel = (c: N): N => select(c.lessThanEqual(0.04045), c.div(12.92), TSL.pow(c.add(0.055).div(1.055), 2.4));

/** `evalGradient(stops, t)`: sRGB interpolation, then linear RGB with alpha (stops are data). */
export function gradientNode(stops: readonly number[], t: N): N {
  const n = Math.floor(stops.length / 5);
  if (n === 0) return vec4(1, 1, 1, 1);
  const at = (i: number): N => vec4(stops[i * 5 + 1]!, stops[i * 5 + 2]!, stops[i * 5 + 3]!, stops[i * 5 + 4]!);
  const out = at(n - 1).toVar();
  for (let i = n - 1; i >= 1; i--) {
    const t0 = stops[(i - 1) * 5]!;
    const t1 = stops[i * 5]!;
    const f = t1 > t0 ? t.sub(t0).div(t1 - t0) : float(1);
    const seg = TSL.mix(at(i - 1), at(i), f);
    If(t.lessThanEqual(t1), () => {
      out.assign(seg);
    });
  }
  If(t.lessThanEqual(stops[0]!), () => {
    out.assign(at(0));
  });
  return linearOf(out);
}
/** An sRGB colour with alpha as linear RGB. */
export const linearOf = (c: N): N => vec4(srgbChannel(c.x), srgbChannel(c.y), srgbChannel(c.z), c.w);

/** A colour constant "#rrggbb" + alpha as linear RGBA numbers (the reference's `hexToLinear`). */
export function hexLinear(hex: string, alpha = 1): [number, number, number, number] {
  const n = /^#[0-9a-fA-F]{6}$/.test(hex) ? parseInt(hex.slice(1), 16) : 0xffffff;
  return [srgbToLinear(((n >> 16) & 255) / 255), srgbToLinear(((n >> 8) & 255) / 255), srgbToLinear((n & 255) / 255), alpha];
}

// ---- noise -----------------------------------------------------------------------------------

/** The reference's `GradientNoise` over its 512-entry permutation table: `perm` is a storage node, `first` where in it the table begins (absent: it is the whole of it). */
export class TslNoise {
  constructor(
    private readonly perm: N,
    private readonly first: N | null = null,
  ) {}

  /** The noise's slope at a point: weight × direction plus the weight's slope × (direction · way), over the cell's corners. */
  private slope(p: N, first: N | null): N {
    const P = (i: N): N => TSL.int(this.perm.element(first === null ? i : first.add(uint(i))));
    const cell = TSL.floor(p).toVar();
    const at = p.sub(cell).toVar();
    const X = TSL.int(cell.x).bitAnd(255).toVar();
    const Y = TSL.int(cell.y).bitAnd(255).toVar();
    const Z = TSL.int(cell.z).bitAnd(255).toVar();
    const fade = at.mul(at).mul(at).mul(at.mul(at.mul(6).sub(15)).add(10)).toVar();
    const fadeSlope = at.mul(at).mul(at.mul(at.sub(2)).add(1)).mul(30).toVar();
    // A corner's weight along each axis: the fade on the far side, what it leaves on the near one.
    const weights = [float(1).sub(fade).toVar(), fade];
    const slopes = [fadeSlope.negate().toVar(), fadeSlope];
    const sum = vec3(0).toVar();
    for (const i of [0, 1] as const) {
      const a = P(X.add(i)).add(Y).toVar();
      for (const j of [0, 1] as const) {
        const b = P(a.add(j)).add(Z).toVar();
        for (const k of [0, 1] as const) {
          const h = P(b.add(k)).bitAnd(15).toVar();
          // One of the cube's twelve edges, picked by ones and zeros: a branch here is one of ninety in a visit, and compiles for as long.
          const s1 = float(1).sub(float(h.bitAnd(1)).mul(2)).toVar();
          const s2 = float(1).sub(float(h.bitAnd(2))).toVar();
          const low = float(h.lessThan(8)).toVar();
          const first4 = float(h.lessThan(4)).toVar();
          const crossed = float(h.equal(12).or(h.equal(14))).toVar();
          const g = vec3(
            low.mul(s1).add(crossed.mul(s2)),
            first4.mul(s2).add(float(1).sub(low).mul(s1)),
            float(1).sub(first4).sub(crossed).mul(s2),
          ).toVar();
          const w = vec3(weights[i]!.x, weights[j]!.y, weights[k]!.z).toVar();
          const along = TSL.dot(g, at.sub(vec3(i, j, k)));
          const turn = vec3(slopes[i]!.x.mul(w.y).mul(w.z), slopes[j]!.y.mul(w.x).mul(w.z), slopes[k]!.z.mul(w.x).mul(w.y));
          sum.addAssign(g.mul(w.x.mul(w.y).mul(w.z)).add(turn.mul(along)));
        }
      }
    }
    return sum;
  }

  /** The curl of the reference's three potentials at `p` (noise units), each `octaves` of noise (a node: counted as it runs). */
  curl(p: N, octaves: number | N): N {
    const { first } = this;
    const at = (q: N): N => new ProgramFunctionNode('vec3', 'tlNoiseSlope', { p: ['vec3', q], ...(first === null ? {} : { first: ['uint', first] }) }, (args) => this.slope(args['p'], args['first'] ?? null));
    if (typeof octaves !== 'number') {
      // One loop round one call: written out for each potential it is most of what a program of all blocks takes to compile.
      const n = uint(octaves).toVar();
      const sums = CURL_OFFSETS.map(() => vec3(0).toVar());
      TSL.Loop({ start: uint(0), end: n.mul(uint(3)), type: 'uint', condition: '<', name: 'octave' }, ({ octave }: Record<string, N>) => {
        const which = octave.div(n).toVar();
        const from = vec3(...CURL_OFFSETS[0]).toVar();
        for (const i of [1, 2]) If(which.equal(uint(i)), () => void from.assign(vec3(...CURL_OFFSETS[i]!)));
        const s = at(p.add(from).mul(float(uint(1).shiftLeft(octave.sub(which.mul(n)))))).toVar();
        sums.forEach((sum, i) => If(which.equal(uint(i)), () => void sum.addAssign(s)));
      });
      const [a, b, c] = sums as [N, N, N];
      return vec3(c.y.sub(b.z), a.z.sub(c.x), b.x.sub(a.y));
    }
    const [a, b, c] = CURL_OFFSETS.map((o) => {
      const from = p.add(vec3(o[0], o[1], o[2]));
      let sum: N = null;
      for (let i = 0, f = 1; i < octaves; i++, f *= 2) {
        const s = at(from.mul(f));
        sum = sum === null ? s : sum.add(s);
      }
      return sum.toVar();
    }) as [N, N, N];
    return vec3(c.y.sub(b.z), a.z.sub(c.x), b.x.sub(a.y));
  }
}

/** The 512-entry permutation table of the reference's `GradientNoise(seed)`. */
export function permutationTable(seed: number, rngNext: (s: number) => () => number): Uint32Array {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  const next = rngNext(seed ^ 0x5bd1e995);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const t = p[i]!;
    p[i] = p[j]!;
    p[j] = t;
  }
  const out = new Uint32Array(512);
  for (let i = 0; i < 512; i++) out[i] = p[i & 255]!;
  return out;
}
