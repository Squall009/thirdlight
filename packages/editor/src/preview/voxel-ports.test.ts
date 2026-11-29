import { describe, expect, it } from 'vitest';
import { PLAY_CHANGES_KEPT_MAX, PlayChangeQueue } from './voxel-ports';

describe('the changes a play page keeps while it starts', () => {
  it('keeps them in order, and past its bound one read again whole a world at its newest revision', () => {
    const q = new PlayChangeQueue();
    q.push({ world: 'a', revision: 1 });
    q.push({ world: 'b', revision: 4 });
    expect(q.take()).toEqual([{ world: 'a', revision: 1 }, { world: 'b', revision: 4 }]);
    expect(q.take()).toEqual([]);
    for (let i = 1; i <= PLAY_CHANGES_KEPT_MAX + 1; i++) q.push({ world: i % 2 === 0 ? 'a' : 'b', revision: i });
    expect(q.take()).toEqual([
      { world: 'b', revision: PLAY_CHANGES_KEPT_MAX + 1, whole: true },
      { world: 'a', revision: PLAY_CHANGES_KEPT_MAX, whole: true },
    ]);
  });
});
