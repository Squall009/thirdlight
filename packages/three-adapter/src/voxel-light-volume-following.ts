/**
 * The light volume's stale bricks under a moving eye (voxel-light-volume.ts): its windows follow the eye a brick step at
 * a time, and each step takes in a row of bricks new from nothing at the window's leading side. An eye that never stops
 * (an orbiting camera, a walk) brings new bricks every second, so the stale set is never empty:
 *
 * - **The order** ({@link volumeStaleOrder}): nearest the eye first, as before, but bricks stale for half the bound or
 *   more take up to half of each dispatch first, the longest waiting first. Nearest first alone starved what lies far
 *   (the coarse levels' far bricks waited behind every new level-0 row for as long as the eye moved); waiting first alone
 *   starved what lies round the eye after a start or a jump, when the whole window goes stale at once and all of it
 *   waits past the bound within a second: the room the eye stands in then waited behind the window's thousands of bricks
 *   in the order they were found, at the stand-in's light for 16 s and more.
 * - **Settled round a moving eye** ({@link volumeFollowingOnly}): while the windows have moved within the bound, the
 *   volume counts as settled when every brick still stale lies in its windows' edge rows (the rows a step takes in, 18
 *   to 24 m off at level 0); anything stale nearer the eye keeps it unsettled, and an update that falls behind the eye
 *   leaves rows stale that the moving window brings inside the edge. With the windows still, settled means nothing
 *   stale, as before. (On the town's orbit at low every stale brick lay in the edge rows from about a minute in, waiting
 *   3 to 10 s: the update only just keeps up with the rows; an age bound never let it count as settled.)
 *
 * The bound is the tier's `historyUpdates`, in the volume's dispatches (one a frame while it has work).
 */
import { VOLUME_WINDOW_BRICKS, volumeCellM } from './voxel-light-volume-layout';
import { brickGap3, type RefineBrick } from './voxel-light-volume-refine';

/** A stale brick as the order reads it: also the volume's dispatch count when it went stale. */
export interface StaleBrick extends RefineBrick {
  readonly staleAt: number;
}

/** A level's window: its corner and size, in that level's bricks. */
export interface VolumeWindowBox {
  readonly origin: readonly number[];
  readonly dims: readonly number[];
}

/** Of a window's bricks across, the share at each side that a following step's new rows count as. */
export const VOLUME_FOLLOW_EDGE_SHARE = 1 / 8;

/** Of a dispatch, the most the bricks waiting long take before those nearest the eye (the rest is nearest first). */
export const VOLUME_OVERDUE_SHARE = 1 / 2;

const BRICK_M = volumeCellM(0) * 4;
const MAX_REACH = Math.max(...VOLUME_WINDOW_BRICKS);
const lateScratch: StaleBrick[] = [];
const takenScratch = new Set<StaleBrick>();
const fineScratch: StaleBrick[] = [];
const bucketsScratch: StaleBrick[][] = Array.from({ length: MAX_REACH + 1 }, () => []);

/**
 * Up to `n` of the stale bricks with a slot, in the order the update takes them: those stale for `overdue` dispatches
 * or more at `clock` first, the longest waiting first, but no more than `share` of `n` ({@link VOLUME_OVERDUE_SHARE}); then
 * every other one nearest the eye first (`volumeNearestFirst`, waiting long or not); then, with room left, the rest of
 * those waiting long.
 */
export function volumeStaleOrder<B extends StaleBrick>(stale: Iterable<B>, eye: readonly number[], clock: number, overdue: number, n: number, share = VOLUME_OVERDUE_SHARE): B[] {
  const ex = Math.floor(eye[0]! / BRICK_M);
  const ey = Math.floor(eye[1]! / BRICK_M);
  const ez = Math.floor(eye[2]! / BRICK_M);
  lateScratch.length = 0;
  takenScratch.clear();
  fineScratch.length = 0;
  let maxDist = -1;
  try {
    for (const b of stale) {
      if (b.slot < 0) continue;
      if (clock - b.staleAt >= overdue) lateScratch.push(b);
      if (b.level === 0) fineScratch.push(b);
      else {
        const d = Math.min(MAX_REACH, brickGap3(b, ex, ey, ez));
        if (d > maxDist) maxDist = d;
        bucketsScratch[d]!.push(b);
      }
    }
    lateScratch.sort((a, b) => a.staleAt - b.staleAt);
    const lateLimit = Math.min(n, Math.ceil(n * share));
    const out: B[] = [];
    for (let i = 0; i < lateScratch.length && i < lateLimit; i++) {
      const b = lateScratch[i] as B;
      out.push(b);
      takenScratch.add(b);
    }
    if (out.length < n) {
      for (let i = 0; i < fineScratch.length; i++) {
        const b = fineScratch[i]!;
        const d = Math.min(MAX_REACH, brickGap3(b, ex, ey, ez));
        if (d > maxDist) maxDist = d;
        bucketsScratch[d]!.push(b);
      }
      for (let d = 0; d <= maxDist && out.length < n; d++) {
        const bucket = bucketsScratch[d]!;
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i] as B;
          if (takenScratch.has(b)) continue;
          out.push(b);
          if (out.length >= n) break;
        }
      }
    }
    return out;
  } finally {
    lateScratch.length = 0;
    takenScratch.clear();
    fineScratch.length = 0;
    for (let d = 0; d <= maxDist; d++) bucketsScratch[d]!.length = 0;
  }
}

/** Whether brick b lies in the edge rows of its level's window (`box`), along x or z (the windows follow the eye across). */
export function volumeAtWindowEdge(b: Pick<RefineBrick, 'bx' | 'bz'>, box: VolumeWindowBox): boolean {
  const ex = Math.max(1, Math.round(box.dims[0]! * VOLUME_FOLLOW_EDGE_SHARE));
  const ez = Math.max(1, Math.round(box.dims[2]! * VOLUME_FOLLOW_EDGE_SHARE));
  const x = b.bx - box.origin[0]!;
  const z = b.bz - box.origin[2]!;
  return x < ex || x >= box.dims[0]! - ex || z < ez || z >= box.dims[2]! - ez;
}

/**
 * Whether the stale bricks leave the volume settled round a moving eye: the windows moved within `bound` dispatches of
 * `clock` (`movedAt`), and every stale brick lies in its window's edge rows ({@link volumeAtWindowEdge}; `box(level)`),
 * however long it has waited: an update that falls behind leaves rows stale as the window moves on, and they are inside
 * the edge then. False with the windows still (settled is nothing stale).
 */
export function volumeFollowingOnly<B extends StaleBrick>(stale: Iterable<B>, clock: number, movedAt: number, bound: number, box: (level: number) => VolumeWindowBox): boolean {
  if (clock - movedAt >= bound) return false;
  for (const b of stale) if (!volumeAtWindowEdge(b, box(b.level))) return false;
  return true;
}

/** The stale bricks' waits at `clock` (dispatches): the longest, the median, and how many lie in their windows' edge rows (diagnostics). */
export function volumeStaleWaits<B extends StaleBrick>(stale: Iterable<B>, clock: number, box: (level: number) => VolumeWindowBox): { readonly longest: number; readonly median: number; readonly atEdge: number; readonly count: number } {
  const waits: number[] = [];
  let atEdge = 0;
  for (const b of stale) {
    waits.push(clock - b.staleAt);
    if (volumeAtWindowEdge(b, box(b.level))) atEdge++;
  }
  waits.sort((a, b) => a - b);
  return { longest: waits.length === 0 ? 0 : waits[waits.length - 1]!, median: waits.length === 0 ? 0 : waits[waits.length >> 1]!, atEdge, count: waits.length };
}
