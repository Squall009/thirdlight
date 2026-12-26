/**
 * Places a body goes through with the way it faces there, and the steps from
 * one to the next in its own eyes: x to its left, y up, z ahead.
 */

/** A place (its height 0 on the ground) and a facing (radians about +Y, 0 along +Z). */
export interface PathPoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

/** (x, z) as seen from something that faces `yaw`. */
export const seen = (yaw: number, x: number, z: number): [number, number] => {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [x * c - z * s, x * s + z * c];
};

/** `by` (a step in `at`'s own frame) taken from `at`. */
export function goOn(at: PathPoint, by: PathPoint): PathPoint {
  const c = Math.cos(at.yaw);
  const s = Math.sin(at.yaw);
  return { x: at.x + by.x * c + by.z * s, y: at.y + by.y, z: at.z - by.x * s + by.z * c, yaw: at.yaw + by.yaw };
}

/** The step that takes `from` to `to`, in `from`'s own frame. */
export function stepTo(from: PathPoint, to: PathPoint): PathPoint {
  const [x, z] = seen(from.yaw, to.x - from.x, to.z - from.z);
  return { x, y: to.y - from.y, z, yaw: to.yaw - from.yaw };
}
