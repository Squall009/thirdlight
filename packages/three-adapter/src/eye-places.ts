/**
 * Where a frame is seen from, for what is worked out without three.js: three numbers an eye (world metres), the first
 * picture's first. The players at one machine see one scene, so what goes by how near something is goes by the eye
 * nearest to it, and what stands until an eye moves goes by the one that moved farthest.
 */
export type EyePlaces = ArrayLike<number>;

/** How far a box is from the nearest of `eyes` (m; 0: one is in it). */
export function boxDistance(min: ArrayLike<number>, max: ArrayLike<number>, eyes: EyePlaces): number {
  let least = Infinity;
  for (let i = 0; i < eyes.length; i += 3) {
    let s = 0;
    for (let a = 0; a < 3; a += 1) {
      const d = Math.max(min[a]! - eyes[i + a]!, 0, eyes[i + a]! - max[a]!);
      s += d * d;
    }
    least = Math.min(least, s);
  }
  return Math.sqrt(least);
}

/** The farthest any of `eyes` is from where it was (m; Infinity: they are not as many as they were). */
export function eyesMoved(eyes: EyePlaces, was: EyePlaces): number {
  if (eyes.length !== was.length) return Infinity;
  let most = 0;
  for (let i = 0; i < eyes.length; i += 3) most = Math.max(most, Math.hypot(eyes[i]! - was[i]!, eyes[i + 1]! - was[i + 1]!, eyes[i + 2]! - was[i + 2]!));
  return most;
}
