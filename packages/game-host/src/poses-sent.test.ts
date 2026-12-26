/** What a frame's message says of the animators' poses: those that changed, and who has none any more. */
import type { AnimatorPose } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import { PosesSent } from './poses-sent';

const pose = (time: number, more: Partial<AnimatorPose> = {}): AnimatorPose => ({ state: 'Walk', clips: [{ assetId: 'person', clip: 'walk', time, weight: 1 }], ...more });

describe('the poses a frame sends', () => {
  it('are all of them at first, then those that say something else than what was sent', () => {
    const sent = new PosesSent();
    const now = new Map([['near', pose(0)], ['far', pose(0.5, { since: 0 })], ['stands', pose(0.1)]]);
    expect(sent.changes(now).map(([id]) => id)).toEqual(['near', 'far', 'stands']);
    expect(sent.changes(now)).toEqual([]);
    const next = pose(0.016);
    now.set('near', next);
    // Another object that says the same: an animator that runs and holds still.
    now.set('stands', pose(0.1));
    expect(sent.changes(now)).toEqual([['near', next]]);
    now.set('stands', pose(0.1, { morphs: { smile: 0.5 } }));
    expect(sent.changes(now).map(([id]) => id)).toEqual(['stands']);
    now.set('stands', pose(0.1));
    expect(sent.changes(now).map(([id]) => id)).toEqual(['stands']);
  });

  it('say who has none any more, once, and send it again to one who comes back', () => {
    const sent = new PosesSent();
    const now = new Map([['a', pose(0)], ['b', pose(0)]]);
    sent.changes(now);
    now.delete('a');
    now.set('c', pose(1));
    expect(sent.changes(now)).toEqual([['c', pose(1)], ['a', null]]);
    expect(sent.changes(now)).toEqual([]);
    now.set('a', pose(0));
    expect(sent.changes(now)).toEqual([['a', pose(0)]]);
  });
});
