/**
 * The light volume's stale bricks under a moving eye (voxel-light-volume.ts): its windows follow the eye a brick step at
 * a time, and each step takes in a row of bricks new from nothing at the window's leading side. An eye that never stops
 * (an orbiting camera, a walk) brings new bricks every second, so the stale set is never empty:
 *
 * - **The order** ({@link volumeStaleOrder}): nearest the eye first, as before, but a brick stale for half the bound or
 *   more goes first, the longest waiting first. Nearest first alone starved what lies far (the coarse levels' far
 *   bricks waited behind every new level-0 row for as long as the eye moved).
 * - **Settled round a moving eye** ({@link volumeFollowingOnly}): while the windows have moved within the bound, the
 *   volume counts as settled when every brick still stale lies at its window's edge (the rows a step takes in) and has
 *   waited less than the bound; anything else stale (a brick nearer the eye, one waiting longer) keeps it unsettled.
 *   With the windows still, settled means nothing stale, as before.
 *
 * The bound is the tier's `historyUpdates`, in the volume's dispatches (one a frame while it has work).
 */
import { volumeNearestFirst, type RefineBrick } from './voxel-light-volume-refine';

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

/**
 * Up to `n` of the stale bricks with a slot, in the order the update takes them: those stale for `overdue` dispatches
 * or more at `clock` first, the longest waiting first; then the rest nearest the eye first (`volumeNearestFirst`).
 */
export function volumeStaleOrder<B extends StaleBrick>(stale: Iterable<B>, eye: readonly number[], clock: number, overdue: number, n: number): B[] {
  const late: B[] = [];
  const rest: B[] = [];
  for (const b of stale) {
    if (b.slot < 0) continue;
    (clock - b.staleAt >= overdue ? late : rest).push(b);
  }
  late.sort((a, b) => a.staleAt - b.staleAt);
  const out = late.slice(0, n);
  if (out.length >= n) return out;
  for (const bucket of volumeNearestFirst(rest, eye)) {
    for (const b of bucket) {
      if (out.length >= n) return out;
      out.push(b);
    }
  }
  return out;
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
 * `clock` (`movedAt`), and every stale brick lies in its window's edge rows ({@link volumeAtWindowEdge}; `box(level)`) and
 * has been stale for fewer than `bound` dispatches. False with the windows still (settled is nothing stale).
 */
export function volumeFollowingOnly<B extends StaleBrick>(stale: Iterable<B>, clock: number, movedAt: number, bound: number, box: (level: number) => VolumeWindowBox): boolean {
  if (clock - movedAt >= bound) return false;
  for (const b of stale) if (clock - b.staleAt >= bound || !volumeAtWindowEdge(b, box(b.level))) return false;
  return true;
}
