/** The little arithmetic the scripts need, on [x, y, z]. */
export type Vec3 = readonly [number, number, number];
export type Quat = readonly [number, number, number, number];

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
/** From 0 to 1 with a soft start and end. */
export const smooth = (t: number): number => t * t * (3 - 2 * t);
/** `now` brought nearer to `goal` by at most `most`. */
export const toward = (now: number, goal: number, most: number): number => now + clamp(goal - now, -most, most);
/** `now` drawn to `goal`, most of the way in `seconds`, whatever the step's length. */
export const settle = (now: number, goal: number, seconds: number, dt: number): number => goal + (now - goal) * Math.exp(-dt / seconds);

/** `a` and `k` times `b`. */
export const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const from = (a: Vec3, b: Vec3): Vec3 => add(b, a, -1);
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (v: Vec3): number => Math.hypot(v[0], v[1], v[2]);
export const unit = (v: Vec3): Vec3 => {
  const l = length(v);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
};
export const between = (a: Vec3, b: Vec3, t: number): Vec3 => add(a, from(a, b), t);

/** Which way is right, and which up, for one who looks along `way`. */
export function sides(way: Vec3): { readonly right: Vec3; readonly up: Vec3 } {
  const right = unit(Math.abs(way[1]) < 0.999 ? cross(way, [0, 1, 0]) : [1, 0, 0]);
  return { right, up: cross(right, way) };
}

/** A direction within `degrees` of `way`, more often near its middle. */
export function scattered(way: Vec3, degrees: number, random: { next(): number }): Vec3 {
  const off = Math.tan((degrees * Math.PI) / 180) * random.next();
  const round = random.next() * Math.PI * 2;
  const { right, up } = sides(way);
  return unit(add(add(way, right, Math.cos(round) * off), up, Math.sin(round) * off));
}

/** A turn by degrees: nodded (x), then swung (y), then rolled (z) about its own axes, as the Inspector's rotation. */
export function turn(x: number, y: number, z: number): Quat {
  const [a, b, c] = [(x * Math.PI) / 360, (y * Math.PI) / 360, (z * Math.PI) / 360];
  const [sx, cx, sy, cy, sz, cz] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
  return [cy * sx * cz + sy * cx * sz, sy * cx * cz - cy * sx * sz, cy * cx * sz - sy * sx * cz, cy * cx * cz + sy * sx * sz];
}

/** First `b`, then `a`. */
export const times = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

/** `v` turned by `q`. */
export function turned(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  const t = cross([x, y, z], v);
  const d: Vec3 = [t[0] * 2, t[1] * 2, t[2] * 2];
  return add(add(v, d, w), cross([x, y, z], d));
}
