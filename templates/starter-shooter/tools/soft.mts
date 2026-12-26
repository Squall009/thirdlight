/**
 * Soft shapes from distances: a glove, a sleeve, a helmet. A shape says how
 * far a point is from its surface (below 0: inside); shapes grow together
 * where they meet, and the surface they make is found cell by cell.
 */
import { MeshoptSimplifier } from 'meshoptimizer';

import { add, dot, length, rotate, scale, sub, unit, type Vec3 } from '../../starter-motion/tools/math.mts';
import type { Quat } from '@thirdlight/shared';
import type { Skin } from './model.mts';

export type Shape = (p: Vec3) => number;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** A round-ended rod from `a` to `b`, `ra` thick at the one end and `rb` at the other. */
export function rounded(a: Vec3, b: Vec3, ra: number, rb: number = ra): Shape {
  const way = sub(b, a);
  const l2 = Math.max(1e-12, dot(way, way));
  return (p) => {
    const from = sub(p, a);
    const t = clamp(dot(from, way) / l2, 0, 1);
    return length(sub(from, scale(way, t))) - (ra + (rb - ra) * t);
  };
}

/** A finger: round-ended rods joint to joint. */
export const bent = (points: readonly Vec3[], thick: readonly number[]): Shape => {
  const parts = points.slice(1).map((p, i) => rounded(points[i]!, p, thick[i]!, thick[i + 1]!));
  return (p) => Math.min(...parts.map((s) => s(p)));
};

/** A block with round edges about `at`, turned by `turn`. */
export function cushion(at: Vec3, half: Vec3, round: number, turn: Quat = [0, 0, 0, 1]): Shape {
  const back: Quat = [-turn[0], -turn[1], -turn[2], turn[3]];
  return (p) => {
    const q = rotate(back, sub(p, at));
    const d: Vec3 = [Math.abs(q[0]) - half[0] + round, Math.abs(q[1]) - half[1] + round, Math.abs(q[2]) - half[2] + round];
    return Math.hypot(Math.max(d[0], 0), Math.max(d[1], 0), Math.max(d[2], 0)) + Math.min(0, Math.max(d[0], d[1], d[2])) - round;
  };
}

/** An egg about `at` (near enough to a true distance for these uses). */
export const egg = (at: Vec3, [x, y, z]: Vec3): Shape => (p) => {
  const q: Vec3 = [(p[0] - at[0]) / x, (p[1] - at[1]) / y, (p[2] - at[2]) / z];
  const k0 = length(q);
  const k1 = Math.hypot(q[0] / x, q[1] / y, q[2] / z);
  return k1 < 1e-9 ? -Math.min(x, y, z) : (k0 * (k0 - 1)) / k1;
};

/** Grown together over `soft` metres. */
export const together = (soft: number, ...shapes: readonly Shape[]): Shape => (p) => {
  let d = shapes[0]!(p);
  for (let i = 1; i < shapes.length; i += 1) {
    const e = shapes[i]!(p);
    const h = clamp(0.5 + (0.5 * (e - d)) / soft, 0, 1);
    d = e + (d - e) * h - soft * h * (1 - h);
  }
  return d;
};
/** What is in the first and in none of the others, the edge between them rounded over `soft`. */
export const without = (soft: number, from: Shape, ...cut: readonly Shape[]): Shape => {
  const rest = together(soft, (p) => -from(p), ...cut);
  return (p) => -rest(p);
};
export const both = (a: Shape, b: Shape): Shape => (p) => Math.max(a(p), b(p));

const slope = (s: Shape, p: Vec3, e: number): Vec3 => {
  const g: Vec3 = [
    s([p[0] + e, p[1], p[2]]) - s([p[0] - e, p[1], p[2]]),
    s([p[0], p[1] + e, p[2]]) - s([p[0], p[1] - e, p[2]]),
    s([p[0], p[1], p[2] + e]) - s([p[0], p[1], p[2] - e]),
  ];
  return unit(g);
};

export interface Net {
  readonly position: Vec3[];
  readonly normal: Vec3[];
  readonly triangles: [number, number, number][];
}

/** The surface of a shape inside a box, by cells of `cell` metres: one point a cell it passes through, joined across the edges it crosses. */
export function surface(shape: Shape, min: Vec3, max: Vec3, cell: number): Net {
  const n = [0, 1, 2].map((a) => Math.ceil((max[a]! - min[a]!) / cell) + 1) as Vec3;
  const at = (x: number, y: number, z: number): number => x + n[0] * (y + n[1] * z);
  const values = new Float32Array(n[0] * n[1] * n[2]);
  for (let z = 0; z < n[2]; z += 1) for (let y = 0; y < n[1]; y += 1) for (let x = 0; x < n[0]; x += 1) values[at(x, y, z)] = shape([min[0] + x * cell, min[1] + y * cell, min[2] + z * cell]);
  const points = new Int32Array(values.length).fill(-1);
  const net: Net = { position: [], normal: [], triangles: [] };
  for (let z = 0; z + 1 < n[2]; z += 1) {
    for (let y = 0; y + 1 < n[1]; y += 1) {
      for (let x = 0; x + 1 < n[0]; x += 1) {
        let sum: Vec3 = [0, 0, 0];
        let count = 0;
        for (let e = 0; e < 12; e += 1) {
          const axis = Math.floor(e / 4);
          const [u, v] = [e & 1, (e >> 1) & 1];
          const from: Vec3 = axis === 0 ? [0, u, v] : axis === 1 ? [u, 0, v] : [u, v, 0];
          const to: Vec3 = [...from];
          to[axis] = 1;
          const a = values[at(x + from[0], y + from[1], z + from[2])]!;
          const b = values[at(x + to[0], y + to[1], z + to[2])]!;
          if (a < 0 === b < 0) continue;
          const t = a / (a - b);
          sum = add(sum, [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t, from[2] + (to[2] - from[2]) * t]);
          count += 1;
        }
        if (count === 0) continue;
        points[at(x, y, z)] = net.position.length;
        const p: Vec3 = [min[0] + (x + sum[0] / count) * cell, min[1] + (y + sum[1] / count) * cell, min[2] + (z + sum[2] / count) * cell];
        net.position.push(p);
        net.normal.push(slope(shape, p, cell * 0.5));
      }
    }
  }
  const quad = (a: number, b: number, c: number, d: number, out: boolean): void => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    if (out) net.triangles.push([a, b, c], [a, c, d]);
    else net.triangles.push([a, c, b], [a, d, c]);
  };
  for (let z = 1; z + 1 < n[2]; z += 1) {
    for (let y = 1; y + 1 < n[1]; y += 1) {
      for (let x = 1; x + 1 < n[0]; x += 1) {
        const a = values[at(x, y, z)]! < 0;
        if (a !== values[at(x + 1, y, z)]! < 0) quad(points[at(x, y - 1, z - 1)]!, points[at(x, y, z - 1)]!, points[at(x, y, z)]!, points[at(x, y - 1, z)]!, a);
        if (a !== values[at(x, y + 1, z)]! < 0) quad(points[at(x - 1, y, z - 1)]!, points[at(x - 1, y, z)]!, points[at(x, y, z)]!, points[at(x, y, z - 1)]!, a);
        if (a !== values[at(x, y, z + 1)]! < 0) quad(points[at(x - 1, y - 1, z)]!, points[at(x, y - 1, z)]!, points[at(x, y, z)]!, points[at(x - 1, y, z)]!, a);
      }
    }
  }
  return net;
}

/** Fewer triangles for the same look: at most `error` metres off, and no fewer than `share` of them. */
export async function lighter(net: Net, share: number, error: number): Promise<Net> {
  await MeshoptSimplifier.ready;
  const position = new Float32Array(net.position.flat());
  const [index] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(net.triangles.flat()), position, 3, new Float32Array(net.normal.flat()), 3, [0.4, 0.4, 0.4], null, Math.floor(net.triangles.length * share) * 3, error, ['ErrorAbsolute']);
  const map = new Map<number, number>();
  const out: Net = { position: [], normal: [], triangles: [] };
  const use = (i: number): number => {
    let k = map.get(i);
    if (k === undefined) {
      k = out.position.length;
      map.set(i, k);
      out.position.push(net.position[i]!);
      out.normal.push(net.normal[i]!);
    }
    return k;
  };
  for (let i = 0; i < index.length; i += 3) out.triangles.push([use(index[i]!), use(index[i + 1]!), use(index[i + 2]!)]);
  return out;
}

/** A net as skins, each triangle in the paint of its middle. */
export function worn(net: Net, paintAt: (p: Vec3) => string): Skin[] {
  const skins = new Map<string, { position: number[]; normal: number[]; index: number[]; seen: Map<number, number> }>();
  for (const t of net.triangles) {
    const paint = paintAt(scale(add(add(net.position[t[0]]!, net.position[t[1]]!), net.position[t[2]]!), 1 / 3));
    let s = skins.get(paint);
    if (s === undefined) skins.set(paint, (s = { position: [], normal: [], index: [], seen: new Map() }));
    for (const i of t) {
      let k = s.seen.get(i);
      if (k === undefined) {
        k = s.position.length / 3;
        s.seen.set(i, k);
        s.position.push(...net.position[i]!);
        s.normal.push(...net.normal[i]!);
      }
      s.index.push(k);
    }
  }
  return [...skins].map(([paint, s]) => ({ paint, position: s.position, normal: s.normal, index: s.index }));
}
