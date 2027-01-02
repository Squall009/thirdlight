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
import { VOLUME_WINDOW_BRICKS } from './voxel-light-volume-layout';
import { brickGap3, eyeBricks, type RefineBrick } from './voxel-light-volume-refine';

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

const MAX_REACH = Math.max(...VOLUME_WINDOW_BRICKS);
const lateScratch: StaleBrick[] = [];
const coarseBucketsScratch: StaleBrick[][] = Array.from({ length: MAX_REACH + 1 }, () => []);
const fineBucketsScratch: StaleBrick[][] = Array.from({ length: MAX_REACH + 1 }, () => []);

/**
 * Up to `n` of the stale bricks with a slot, in the order the update takes them: those stale for `overdue` dispatches
 * or more at `clock` first, the longest waiting first, but no more than `share` of `n` ({@link VOLUME_OVERDUE_SHARE}); then
 * every other one nearest an eye first (waiting long or not), of those as near the coarse levels' first: a new level-0
 * brick starts from the coarse light round it (voxel-light-volume-start.ts), so that light is there first; then, with
 * room left, the rest of those waiting long. `eyes`: metres, three numbers an eye.
 */
export function volumeStaleOrder<B extends StaleBrick>(stale: Iterable<B>, eyes: readonly number[], clock: number, overdue: number, n: number, share = VOLUME_OVERDUE_SHARE): B[] {
  if (n <= 0) return [];
  const e = eyeBricks(eyes);
  const ex = e[0]!;
  const ey = e[1]!;
  const ez = e[2]!;
  const lateLimit = Math.min(n, Math.ceil(n * share));
  const nearCap = n + lateLimit;
  const cutoff = clock - overdue;
  let worstLate = Infinity;
  let capDist = MAX_REACH;
  let maxDist = -1;
  let nearTotal = 0;
  lateScratch.length = 0;
  try {
    for (const b of stale) {
      if (b.slot < 0) continue;
      if (lateLimit > 0 && b.staleAt <= cutoff) {
        if (lateScratch.length < lateLimit) {
          let pos = lateScratch.length;
          while (pos > 0 && lateScratch[pos - 1]!.staleAt > b.staleAt) {
            lateScratch[pos] = lateScratch[pos - 1]!;
            pos--;
          }
          lateScratch[pos] = b;
          if (lateScratch.length === lateLimit) worstLate = lateScratch[lateLimit - 1]!.staleAt;
        } else if (b.staleAt < worstLate) {
          let pos = lateLimit - 1;
          while (pos > 0 && lateScratch[pos - 1]!.staleAt > b.staleAt) {
            lateScratch[pos] = lateScratch[pos - 1]!;
            pos--;
          }
          lateScratch[pos] = b;
          worstLate = lateScratch[lateLimit - 1]!.staleAt;
        }
      }
      let d: number;
      if (b.level === 0) {
        const dx = ex - b.bx;
        const dy = ey - b.by;
        const dz = ez - b.bz;
        d = Math.max(dx < 0 ? -dx : dx, dy < 0 ? -dy : dy, dz < 0 ? -dz : dz);
      } else {
        const span = 1 << b.level;
        const lx = b.bx * span;
        const ly = b.by * span;
        const lz = b.bz * span;
        const gx = ex < lx ? lx - ex : ex >= lx + span ? ex - lx - span + 1 : 0;
        const gy = ey < ly ? ly - ey : ey >= ly + span ? ey - ly - span + 1 : 0;
        const gz = ez < lz ? lz - ez : ez >= lz + span ? ez - lz - span + 1 : 0;
        d = Math.max(gx, gy, gz);
      }
      for (let k = 3; k < e.length; k += 3) d = Math.min(d, brickGap3(b, e[k]!, e[k + 1]!, e[k + 2]!));
      if (d > MAX_REACH) d = MAX_REACH;
      if (d > capDist) continue;
      const cBucket = coarseBucketsScratch[d]!;
      if (b.level > 0) {
        if (cBucket.length < nearCap) {
          cBucket.push(b);
          nearTotal += 1;
          if (d > maxDist) maxDist = d;
          while (capDist > 0 && nearTotal >= nearCap) {
            const drop = coarseBucketsScratch[capDist]!.length + fineBucketsScratch[capDist]!.length;
            if (nearTotal - drop < nearCap) break;
            nearTotal -= drop;
            capDist -= 1;
          }
        }
      } else {
        const fBucket = fineBucketsScratch[d]!;
        if (cBucket.length + fBucket.length < nearCap) {
          fBucket.push(b);
          nearTotal += 1;
          if (d > maxDist) maxDist = d;
          while (capDist > 0 && nearTotal >= nearCap) {
            const drop = coarseBucketsScratch[capDist]!.length + fineBucketsScratch[capDist]!.length;
            if (nearTotal - drop < nearCap) break;
            nearTotal -= drop;
            capDist -= 1;
          }
        }
      }
    }
    const out: B[] = [];
    for (let i = 0; i < lateScratch.length; i++) {
      out.push(lateScratch[i] as B);
    }
    if (out.length < n) {
      const taken = out.length > 0 ? new Set<StaleBrick>(out) : null;
      for (let d = 0; d <= maxDist && out.length < n; d++) {
        const cBucket = coarseBucketsScratch[d]!;
        for (let i = 0; i < cBucket.length; i++) {
          const b = cBucket[i] as B;
          if (taken?.has(b) === true) continue;
          out.push(b);
          if (out.length >= n) break;
        }
        if (out.length >= n) break;
        const fBucket = fineBucketsScratch[d]!;
        for (let i = 0; i < fBucket.length; i++) {
          const b = fBucket[i] as B;
          if (taken?.has(b) === true) continue;
          out.push(b);
          if (out.length >= n) break;
        }
      }
    }
    return out;
  } finally {
    lateScratch.length = 0;
    for (let d = 0; d <= maxDist; d++) {
      coarseBucketsScratch[d]!.length = 0;
      fineBucketsScratch[d]!.length = 0;
    }
  }
}

/** Of how many dispatches the order is made at once ({@link StaleTurns}): going over thousands of bricks at each cost more than the rest of an update. */
export const VOLUME_ORDER_AHEAD = 4;

/**
 * The bricks of each dispatch out of an order made {@link VOLUME_ORDER_AHEAD} dispatches ahead. A brick is updated
 * several times before it has settled, so what is nearest at one dispatch is nearly always what is nearest at the next:
 * those of the order still stale go again, and the ones behind them move up. A new order is made sooner when this one
 * runs out or the eye comes into another brick.
 */
export class StaleTurns<B extends StaleBrick> {
  private late: B[] = [];
  private near: B[] = [];
  private madeAt = -Infinity;
  private eyes = '';

  /** Up to `n` bricks for the dispatch at `clock`: {@link volumeStaleOrder}'s, of which `made` says how many orders were asked. */
  take(stale: ReadonlySet<B>, eyes: readonly number[], clock: number, overdue: number, n: number, share = VOLUME_OVERDUE_SHARE): B[] {
    if (n <= 0 || stale.size === 0) return [];
    const at = eyeBricks(eyes).join();
    let out = at === this.eyes && clock - this.madeAt < VOLUME_ORDER_AHEAD && clock >= this.madeAt ? this.next(stale, n, share) : [];
    if (out.length >= Math.min(n, stale.size)) return out;
    this.eyes = at;
    this.madeAt = clock;
    this.made += 1;
    const order = volumeStaleOrder(stale, eyes, clock, overdue, n * 2, share);
    // The ones waiting long come first in it, and only half as many may go before the nearest.
    const cutoff = clock - overdue;
    let late = 0;
    while (late < order.length && late < Math.ceil(n * 2 * share) && order[late]!.staleAt <= cutoff) late += 1;
    this.late = order.slice(0, late);
    this.near = order.slice(late);
    out = this.next(stale, n, share);
    return out;
  }

  /** Orders made (diagnostics). */
  made = 0;

  /** What is still stale of the order, no more than `share` of `n` of those waiting long before the nearest; with room left, the rest of them. */
  private next(stale: ReadonlySet<B>, n: number, share: number): B[] {
    const out: B[] = [];
    const first = Math.min(n, Math.ceil(n * share));
    const open = (b: B): boolean => b.slot >= 0 && stale.has(b);
    let i = 0;
    for (; i < this.late.length && out.length < first; i++) if (open(this.late[i]!)) out.push(this.late[i]!);
    for (let k = 0; k < this.near.length && out.length < n; k++) if (open(this.near[k]!)) out.push(this.near[k]!);
    for (; i < this.late.length && out.length < n; i++) if (open(this.late[i]!)) out.push(this.late[i]!);
    return out;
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
 * `clock` (`movedAt`), and every stale brick lies in the edge rows of a window (`atEdge`; {@link volumeAtWindowEdge}),
 * however long it has waited: an update that falls behind leaves rows stale as the window moves on, and they are inside
 * the edge then. False with the windows still (settled is nothing stale).
 */
export function volumeFollowingOnly<B extends StaleBrick>(stale: Iterable<B>, clock: number, movedAt: number, bound: number, atEdge: (b: B) => boolean): boolean {
  if (clock - movedAt >= bound) return false;
  for (const b of stale) if (!atEdge(b)) return false;
  return true;
}

/** The stale bricks' waits at `clock` (dispatches): the longest, the median, and how many lie in their windows' edge rows (diagnostics). */
export function volumeStaleWaits<B extends StaleBrick>(stale: Iterable<B>, clock: number, atEdge: (b: B) => boolean): { readonly longest: number; readonly median: number; readonly atEdge: number; readonly count: number } {
  const waits: number[] = [];
  let edge = 0;
  for (const b of stale) {
    waits.push(clock - b.staleAt);
    if (atEdge(b)) edge++;
  }
  waits.sort((a, b) => a - b);
  return { longest: waits.length === 0 ? 0 : waits[waits.length - 1]!, median: waits.length === 0 ? 0 : waits[waits.length >> 1]!, atEdge: edge, count: waits.length };
}
