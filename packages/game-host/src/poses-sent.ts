/**
 * Which animators' poses the page does not have yet: a level holds far more
 * people than move in a frame. The runtime hands out the same pose for as long
 * as an animator has not run, and a new one may say the same as the last
 * (somebody who stands still in it).
 */
import { sameData } from '@thirdlight/shared';
import type { AnimatorPose } from '@thirdlight/runtime';

/** A pose by the object it is of (null: the object has none any more). */
export type PoseRow = readonly [string, AnimatorPose | null];

export class PosesSent {
  private readonly sent = new Map<string, AnimatorPose>();

  /** What of the poses `now` has not been sent, or says something else than what was: it counts as sent. */
  changes(now: ReadonlyMap<string, AnimatorPose>): PoseRow[] {
    const { sent } = this;
    const rows: PoseRow[] = [];
    for (const [id, pose] of now) {
      const last = sent.get(id);
      if (last === pose) continue;
      sent.set(id, pose);
      if (last === undefined || !sameData(last, pose)) rows.push([id, pose]);
    }
    if (sent.size === now.size) return rows;
    for (const id of sent.keys()) {
      if (now.has(id)) continue;
      sent.delete(id);
      rows.push([id, null]);
    }
    return rows;
  }
}
