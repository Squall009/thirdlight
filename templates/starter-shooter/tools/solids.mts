/**
 * Machined shapes from numbers: plates cut to an outline with their edges
 * broken, turned rods, blocks. A shape is a list of flat faces, each wound so
 * that it faces out, with the paint it wears; what they make together is
 * placed, turned and mirrored as one.
 *
 * Models face +Z with +Y up, so +X is their left.
 */
import { about, add, cross, dot, rotate, scale, sub, turns, unit, type Vec3 } from '../../starter-motion/tools/math.mts';

export interface Face {
  readonly points: readonly Vec3[];
  readonly paint: string;
  /** Which way the paint's picture runs down the face (the grain of a plank; left out: down). */
  readonly grain?: Vec3;
  /** By how much the picture is moved on it (m), so that boards side by side differ. */
  readonly shift?: readonly [number, number];
}
export type Solid = readonly Face[];
/** A point of a side view: how far ahead, how far up. */
export type Side = readonly [z: number, y: number];

const RAD = Math.PI / 180;

/** Moved to `at`, turned about its own X, Y and Z (degrees; Z first, then X, then Y). */
export function placed(s: Solid, at: Vec3, [x, y, z]: Vec3 = [0, 0, 0]): Solid {
  const q = turns(about([0, 1, 0], y * RAD), about([1, 0, 0], x * RAD), about([0, 0, 1], z * RAD));
  return s.map((f) => ({ ...f, points: f.points.map((p) => add(rotate(q, p), at)), ...(f.grain !== undefined ? { grain: rotate(q, f.grain) } : {}) }));
}
/** Cut from its paint's picture another way: its grain along `grain`, from another place in it. */
export const cut = (s: Solid, grain: Vec3, shift: readonly [number, number] = [0, 0]): Solid => s.map((f) => ({ ...f, grain, shift }));
/** The same on the other side. */
export const mirrored = (s: Solid): Solid => s.map((f) => ({ ...f, points: f.points.map(([x, y, z]): Vec3 => [-x, y, z]).reverse(), ...(f.grain !== undefined ? { grain: [-f.grain[0], f.grain[1], f.grain[2]] as Vec3 } : {}) }));
export const painted = (s: Solid, paint: string): Solid => s.map((f) => ({ ...f, paint }));

/** A face turned to face `out`. */
function facing(points: readonly Vec3[], out: Vec3, paint: string): Face {
  const n = cross(sub(points[1]!, points[0]!), sub(points[2]!, points[0]!));
  return { points: dot(n, out) < 0 ? [...points].reverse() : points, paint };
}

const area = (o: readonly Side[]): number => o.reduce((sum, [z, y], i) => sum + z * o[(i + 1) % o.length]![1] - o[(i + 1) % o.length]![0] * y, 0) / 2;

/** An outline whose corners are rounded with radius `r` (a number a corner where they differ), `n` steps each (1: cut off). */
export function rounded(outline: readonly Side[], r: number | readonly number[], n = 3): Side[] {
  return outline.flatMap((p, i): Side[] => {
    const radius = typeof r === 'number' ? r : r[i]!;
    if (radius <= 0) return [p];
    const before = outline[(i + outline.length - 1) % outline.length]!;
    const after = outline[(i + 1) % outline.length]!;
    const to = (q: Side): [Side, number] => {
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      return [[(q[0] - p[0]) / d, (q[1] - p[1]) / d], d];
    };
    const [a, la] = to(before);
    const [b, lb] = to(after);
    const half = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) / 2;
    const back = Math.min(radius / Math.tan(half), la / 2, lb / 2);
    const from: Side = [p[0] + a[0] * back, p[1] + a[1] * back];
    const till: Side = [p[0] + b[0] * back, p[1] + b[1] * back];
    // A quadratic curve with the corner as its middle point: near enough to the arc at these sizes.
    return Array.from({ length: n + 1 }, (_, k): Side => {
      const t = k / n;
      const w = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t] as const;
      return [w[0] * from[0] + w[1] * p[0] + w[2] * till[0], w[0] * from[1] + w[1] * p[1] + w[2] * till[1]];
    });
  });
}

/** The outline moved in by `by`, corner for corner. */
function inset(outline: readonly Side[], by: number): Side[] {
  const n = outline.length;
  const sign = area(outline) > 0 ? 1 : -1;
  return outline.map((p, i) => {
    const edge = (a: Side, b: Side): Side => {
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(-(b[1] - a[1]) / d) * sign, ((b[0] - a[0]) / d) * sign];
    };
    const a = edge(outline[(i + n - 1) % n]!, p);
    const b = edge(p, outline[(i + 1) % n]!);
    const m: Side = [a[0] + b[0], a[1] + b[1]];
    const k = by / Math.max(0.35, (m[0] * m[0] + m[1] * m[1]) / 2);
    return [p[0] + m[0] * k, p[1] + m[1] * k];
  });
}

/** An outline as triangles (ears cut one by one): it may have bays. */
function triangles(outline: readonly Side[]): [number, number, number][] {
  const left = outline.map((_, i) => i);
  if (area(outline) < 0) left.reverse();
  const at = (i: number): Side => outline[i]!;
  const turn = (a: Side, b: Side, c: Side): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const out: [number, number, number][] = [];
  while (left.length > 3) {
    const n = left.length;
    let best = -1;
    let widest = -Infinity;
    for (let i = 0; i < n; i += 1) {
      const [a, b, c] = [left[(i + n - 1) % n]!, left[i]!, left[(i + 1) % n]!];
      if (turn(at(a), at(b), at(c)) <= 1e-14) continue;
      const inside = left.some((k) => k !== a && k !== b && k !== c && turn(at(a), at(b), at(k)) >= -1e-14 && turn(at(b), at(c), at(k)) >= -1e-14 && turn(at(c), at(a), at(k)) >= -1e-14);
      // The ear whose cut is shortest: no slivers across the whole shape.
      const cut = -Math.hypot(at(a)[0] - at(c)[0], at(a)[1] - at(c)[1]);
      if (!inside && cut > widest) [best, widest] = [i, cut];
    }
    if (best < 0) best = 0;
    out.push([left[(best + n - 1) % n]!, left[best]!, left[(best + 1) % n]!]);
    left.splice(best, 1);
  }
  out.push([left[0]!, left[1]!, left[2]!]);
  return out;
}

/** A plate: a side view given `width` from side to side about x = `at`, its rims broken by `bevel`. */
export function plate(outline: readonly Side[], width: number, paint: string, { bevel = 0.0015, at = 0 }: { bevel?: number; at?: number } = {}): Solid {
  const half = width / 2;
  const b = Math.min(bevel, half * 0.9);
  const small = b > 0 ? inset(outline, b) : [...outline];
  const sign = area(outline) > 0 ? 1 : -1;
  const faces: Face[] = [];
  const pieces = triangles(small);
  for (const side of [1, -1] as const) for (const t of pieces) faces.push(facing(t.map((i): Vec3 => [at + side * half, small[i]![1], small[i]![0]]), [side, 0, 0], paint));
  outline.forEach((p, i) => {
    const k = (i + 1) % outline.length;
    const q = outline[k]!;
    const out: Vec3 = [0, -(q[0] - p[0]) * sign, (q[1] - p[1]) * sign];
    const inner = half - b;
    faces.push(facing([[at + inner, p[1], p[0]], [at - inner, p[1], p[0]], [at - inner, q[1], q[0]], [at + inner, q[1], q[0]]], out, paint));
    if (b > 0) for (const side of [1, -1] as const) faces.push(facing([[at + side * inner, p[1], p[0]], [at + side * inner, q[1], q[0]], [at + side * half, small[k]![1], small[k]![0]], [at + side * half, small[i]![1], small[i]![0]]], add(unit(out), [side, 0, 0]), paint));
  });
  return faces;
}

/** A block about its middle, width (X), height (Y) and depth (Z), every edge broken by `bevel`. */
export function block([w, h, d]: Vec3, paint: string, bevel = 0.0015): Solid {
  const [z, y] = [d / 2, h / 2];
  return plate(rounded([[z, y], [z, -y], [-z, -y], [-z, y]], Math.min(bevel, z * 0.8, y * 0.8), 1), w, paint, { bevel });
}

/** Something turned on a lathe along Z: how far ahead and how thick, from back to front, with `n` sides (a side's middle is up when `flat`). */
export function rod(profile: readonly (readonly [z: number, radius: number])[], n: number, paint: string, { at = [0, 0] as Side, flat = false }: { at?: Side; flat?: boolean } = {}): Solid {
  const ring = ([z, r]: readonly [number, number]): Vec3[] => Array.from({ length: n }, (_, k): Vec3 => {
    const a = ((k + (flat ? 0.5 : 0)) / n) * 2 * Math.PI + Math.PI / 2;
    return [at[0] + Math.cos(a) * r, at[1] + Math.sin(a) * r, z];
  });
  const rings = profile.map(ring);
  const faces: Face[] = [];
  for (let i = 0; i + 1 < rings.length; i += 1) {
    const [z0, r0] = profile[i]!;
    const [z1, r1] = profile[i + 1]!;
    for (let k = 0; k < n; k += 1) {
      const l = (k + 1) % n;
      const quad = r0 === 0 ? [rings[i]![k]!, rings[i + 1]![k]!, rings[i + 1]![l]!] : r1 === 0 ? [rings[i]![k]!, rings[i + 1]![k]!, rings[i]![l]!] : [rings[i]![k]!, rings[i + 1]![k]!, rings[i + 1]![l]!, rings[i]![l]!];
      const middle = scale(quad.reduce((a, b) => add(a, b)), 1 / quad.length);
      // Out of the surface: away from the axis as far as it goes along it, along the axis as far as its radius changes.
      const away = unit([middle[0] - at[0], middle[1] - at[1], 0]);
      faces.push(facing(quad, add(scale(away, z1 - z0), [0, 0, -(r1 - r0)]), paint));
    }
  }
  if (profile[0]![1] > 0) faces.push(facing(rings[0]!, [0, 0, -1], paint));
  if (profile[profile.length - 1]![1] > 0) faces.push(facing(rings[rings.length - 1]!, [0, 0, 1], paint));
  return faces;
}

/** The same shape again and again along Z, `step` apart. */
export const row = (s: Solid, count: number, step: number): Solid => Array.from({ length: count }, (_, i) => placed(s, [0, 0, i * step])).flat();
