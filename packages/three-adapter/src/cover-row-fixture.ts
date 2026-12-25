/**
 * Test-only: what a cover rule's rows should hold, by the reference's own arithmetic, and slices a test gives out.
 * NOT part of the public surface — imported only by .test.ts files.
 */
import { coverPointAt, coverPointCopy, type CoverPointSet, type ScatterRule } from '@thirdlight/project-model';
import { FRAME_SLICE_DEFAULTS, frameArbiter } from '@thirdlight/shared';

import type { CoverRowSlice } from './cover-row-writer';

/** Point `i` of `set` as the copy the other path's vertex stage places, in the table's layout. */
export function referenceRow(set: CoverPointSet, i: number, rule: Pick<ScatterRule, 'align' | 'yaw' | 'scale' | 'sink' | 'hang'>): Float32Array {
  const p = coverPointAt(set, i);
  const { rotation, scale } = coverPointCopy(p, rule);
  return Float32Array.of(p.x, p.y - (rule.sink ?? 0), p.z, p.threshold, ...rotation, scale, scale, scale, 0, scale, 0, 0, 1);
}

/** Every frame has time for all the cover there is: what a few of them draw does not hang on how fast the machine is. */
export function unhurriedCover(): void {
  frameArbiter.install({ ...FRAME_SLICE_DEFAULTS, voxelCover: { ...FRAME_SLICE_DEFAULTS.voxelCover, ms: 60_000 } });
}

/** A slice of so many blocks a frame (Infinity: all there are), and how many were written in all. */
export function blockSlice(blocks = Infinity): CoverRowSlice & { left: number; written: number; asked: number } {
  return {
    left: blocks,
    written: 0,
    asked: 0,
    more() {
      this.asked += 1;
      if (this.left <= 0) return false;
      this.left -= 1;
      this.written += 1;
      return true;
    },
    done() {},
  };
}
