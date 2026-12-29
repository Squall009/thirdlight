/**
 * Round the eye, how far the light volume has got: a bench's trace of a start or a jump (which part of the wait is the
 * look queue, which the update), read with the volume's diagnostics.
 */
import { VOLUME_BLOCK_BRICKS, VOLUME_BRICK_CELLS, volumeBrickKey, volumeCellM } from './voxel-light-volume-layout';

/**
 * Level-0 bricks round the eye (each way) whose light a scene's readiness waits for: 4 bricks of 2 m, the room about
 * the camera (what a loading screen should not lift before), small enough to be lit first (the update's order puts the
 * nearest first).
 */
export const VOLUME_NEAR_BRICKS = 4;

/** A level-0 or coarse brick as the trace reads it. */
interface NearBrick {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  /** Its pool slot (< 0: waiting for one). */
  readonly slot: number;
}

interface EyeRoundBrick extends Omit<NearBrick, 'slot'> {
  readonly published: boolean;
}

/**
 * Level-0 blocks still queued to be looked at within a block of the eye's (`lookQueued`; `lookQueue` all of them), and
 * level-0 bricks within `reach` bricks of the eye's: kept, stale (`stale` the volume's stale set) and published.
 */
export function volumeEyeRound<B extends EyeRoundBrick>(eye: readonly number[], toLook: Iterable<readonly [number, number, number]>, bricks: Iterable<B>, stale: ReadonlySet<B>, reach = VOLUME_NEAR_BRICKS): { readonly lookQueued: number; readonly lookQueue: number; readonly kept: number; readonly stale: number; readonly published: number } | null {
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

/**
 * Whether the light round the eye has settled: no level-0 block within a block of the eye's still waiting to be looked
 * at (`pending`: queued, or its walk change not yet read; null: none waits), and every kept level-0 brick within
 * {@link VOLUME_NEAR_BRICKS} of the eye's that holds a pool slot lit to its settle count (not `stale`). A brick waiting
 * for a slot (`slot` < 0: the pool full round the eye) is not updated until one is set free, which may not come while
 * the eye stays: it is not waited for (it reads its coarse levels meanwhile), so a scene's readiness does not run into
 * its bound for it. False while the eye is not known. Looked up by place (a few hundred bricks), or among the stale
 * ones where they are fewer, not over the window.
 */
export function volumeNearSettled<B extends NearBrick>(eye: readonly number[], pending: ((blockKey: string) => boolean) | null, bricks: ReadonlyMap<number, B>, stale: ReadonlySet<B>): boolean {
  if (!Number.isFinite(eye[0]!) || !Number.isFinite(eye[1]!) || !Number.isFinite(eye[2]!)) return false;
  if (pending === null && stale.size === 0) return true;
  const e = eye.map((v) => Math.floor(v / (volumeCellM(0) * VOLUME_BRICK_CELLS)));
  if (pending !== null) {
    const blk = e.map((v) => Math.floor(v / VOLUME_BLOCK_BRICKS));
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (pending(`${blk[0]! + x},${blk[1]! + y},${blk[2]! + z}`)) return false;
  }
  const r = VOLUME_NEAR_BRICKS;
  // A game asks in every picture, and a picture finds few stale once its scene has come in: fewer than there are places.
  if (stale.size < (2 * r + 1) ** 3) {
    for (const b of stale) if (b.level === 0 && b.slot >= 0 && Math.abs(b.bx - e[0]!) <= r && Math.abs(b.by - e[1]!) <= r && Math.abs(b.bz - e[2]!) <= r) return false;
    return true;
  }
  for (let x = e[0]! - r; x <= e[0]! + r; x++) for (let y = e[1]! - r; y <= e[1]! + r; y++) for (let z = e[2]! - r; z <= e[2]! + r; z++) {
    const b = bricks.get(volumeBrickKey(x, y, z, 0));
    if (b !== undefined && b.slot >= 0 && stale.has(b)) return false;
  }
  return true;
}
