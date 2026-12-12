/**
 * A bench's trace of who holds the voxel worlds' queues (`THIRDLIGHT_QUEUE_TRACE`): totals by holder, and the long
 * holds in the order they ended, rewritten to one file every two seconds. Never on unless the variable names a file.
 */
import { writeFileSync } from 'node:fs';
import { traceVoxelQueues } from '@thirdlight/workspace';

/** A hold at least this long is listed one by one. */
const LONG_HOLD_MS = 250;
/** Long holds listed at most (the first ones). */
const LONG_HOLDS_KEPT = 2000;

export function startQueueTrace(path: string): void {
  const t0 = performance.now();
  const totals: Record<string, { n: number; heldMs: number; maxHeldMs: number; waitedMs: number; maxWaitedMs: number }> = {};
  const long: Array<{ atS: number; world: string; holder: string; waitedMs: number; heldMs: number }> = [];
  traceVoxelQueues((world, holder, waitedMs, heldMs) => {
    const t = (totals[holder] ??= { n: 0, heldMs: 0, maxHeldMs: 0, waitedMs: 0, maxWaitedMs: 0 });
    t.n++;
    t.heldMs += heldMs;
    t.waitedMs += waitedMs;
    t.maxHeldMs = Math.max(t.maxHeldMs, heldMs);
    t.maxWaitedMs = Math.max(t.maxWaitedMs, waitedMs);
    if (heldMs >= LONG_HOLD_MS && long.length < LONG_HOLDS_KEPT) long.push({ atS: +((performance.now() - t0) / 1000).toFixed(2), world, holder, waitedMs: Math.round(waitedMs), heldMs: Math.round(heldMs) });
  });
  const write = (): void => writeFileSync(path, JSON.stringify({ totals, long }));
  setInterval(write, 2000).unref();
}
