/** The small vector and quaternion helpers the movement's scripts share (quaternions are [x, y, z, w]). */
import { quatFromRotation, quatMultiply, type Quat } from '@thirdlight/shared';

export type Vec3 = [number, number, number];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
export const mix = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => scale(a, 1 / Math.max(1e-9, length(a)));

export const inverse = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
/** The turns applied from the last to the first. */
export const turns = (...qs: Quat[]): Quat => qs.reduce((a, b) => quatMultiply(a, b));
export function rotate(q: Quat, v: Vec3): Vec3 {
  const u: Vec3 = [q[0], q[1], q[2]];
  const t = scale(cross(u, v), 2);
  return add(add(v, scale(t, q[3])), cross(u, t));
}
/** The turn about an axis (a unit vector) by an angle in radians. */
export const about = (axis: Vec3, angle: number): Quat => [axis[0] * Math.sin(angle / 2), axis[1] * Math.sin(angle / 2), axis[2] * Math.sin(angle / 2), Math.cos(angle / 2)];
export const yawTurn = (angle: number): Quat => about([0, 1, 0], angle);
/** The shortest turn that takes the direction `from` to the direction `to`. */
export function between(from: Vec3, to: Vec3): Quat {
  const a = unit(from);
  const b = unit(to);
  const c = cross(a, b);
  const w = 1 + dot(a, b);
  if (w < 1e-6) return about(unit(Math.abs(a[0]) < 0.9 ? cross(a, [1, 0, 0]) : cross(a, [0, 1, 0])), Math.PI);
  const n = Math.hypot(c[0], c[1], c[2], w);
  return [c[0] / n, c[1] / n, c[2] / n, w / n];
}
/** The turn whose own axes are x, y and z (unit vectors at right angles). */
export function fromAxes(x: Vec3, y: Vec3, z: Vec3): Quat {
  const q: Quat = [0, 0, 0, 1];
  quatFromRotation(q, x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]);
  return q;
}
/** The signed angle about `axis` from `a` to `b`, both taken at right angles to it. */
export function angleAbout(axis: Vec3, a: Vec3, b: Vec3): number {
  const flat = (v: Vec3): Vec3 => unit(sub(v, scale(axis, dot(v, axis))));
  const p = flat(a);
  const q = flat(b);
  return Math.atan2(dot(cross(p, q), axis), dot(p, q));
}
