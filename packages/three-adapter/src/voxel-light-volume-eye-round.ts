/**
 * Round the eye, how far the light volume has got: a bench's trace of a start or a jump (which part of the wait is the
 * look queue, which the update), read with the volume's diagnostics.
 */
import { VOLUME_BLOCK_BRICKS, VOLUME_BRICK_CELLS, volumeCellM } from './voxel-light-volume-layout';

/** A level-0 or coarse brick as the trace reads it. */
interface EyeRoundBrick {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly published: boolean;
}

/**
 * Level-0 blocks still queued to be looked at within a block of the eye's (`lookQueued`; `lookQueue` all of them), and
 * level-0 bricks within `reach` bricks of the eye's: kept, stale (`stale` the volume's stale set) and published.
 */
export function volumeEyeRound<B extends EyeRoundBrick>(eye: readonly number[], toLook: Iterable<readonly [number, number, number]>, bricks: Iterable<B>, stale: ReadonlySet<B>, reach = 4): { readonly lookQueued: number; readonly lookQueue: number; readonly kept: number; readonly stale: number; readonly published: number } | null {
  if (!Number.isFinite(eye[0]!)) return null;
  const e = eye.map((v) => Math.floor(v / (volumeCellM(0) * VOLUME_BRICK_CELLS)));
  const blk = e.map((v) => Math.floor(v / VOLUME_BLOCK_BRICKS));
  let lookQueued = 0;
  let lookQueue = 0;
  for (const [x, y, z] of toLook) {
    lookQueue++;
    if (Math.max(Math.abs(x - blk[0]!), Math.abs(y - blk[1]!), Math.abs(z - blk[2]!)) <= 1) lookQueued++;
  }
  let kept = 0;
  let staleN = 0;
  let published = 0;
  for (const b of bricks) {
    if (b.level !== 0 || Math.max(Math.abs(b.bx - e[0]!), Math.abs(b.by - e[1]!), Math.abs(b.bz - e[2]!)) > reach) continue;
    kept++;
    if (stale.has(b)) staleN++;
    if (b.published) published++;
  }
  return { lookQueued, lookQueue, kept, stale: staleN, published };
}
