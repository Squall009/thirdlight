/** The little arithmetic the scripts need, on [x, y, z]; how far and which way count on the ground. */
export type Vec3 = readonly [number, number, number];

export const far = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);
/** `a`, and `k` times `b` from there. */
export const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const over = (a: Vec3, up: number): Vec3 => [a[0], a[1] + up, a[2]];
/** Which way it is from `a` to `b`, a metre long. */
export function way(a: Vec3, b: Vec3): Vec3 {
  const long = far(a, b);
  return long < 1e-6 ? [0, 0, 1] : [(b[0] - a[0]) / long, 0, (b[2] - a[2]) / long];
}
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[2] * b[2];
/** `v` turned to its left by so many degrees. */
export function left(v: Vec3, degrees: number): Vec3 {
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return [v[0] * c + v[2] * s, v[1], v[2] * c - v[0] * s];
}
/** The way an object faces that is turned like this. */
export const ahead = ([x, y, z, w]: readonly number[]): Vec3 => {
  const [ax, az] = [2 * (x * z + w * y), 1 - 2 * (x * x + y * y)];
  const long = Math.hypot(ax, az);
  return long < 1e-6 ? [0, 0, 1] : [ax / long, 0, az / long];
};
