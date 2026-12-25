/**
 * A streamer whose pool closes while it settles, as when a scene is unloaded before its world has loaded: the
 * settling ends there, so the thread goes on (the Scene view's worker opens the next world on it).
 */
import { describe, expect, it } from 'vitest';
import { pool, streamer, useStreamWorld } from './stream-fixture';

useStreamWorld();

describe('a streamer whose pool closes', () => {
  it('stops settling with its chunks still out, and asks a closed pool for nothing', async () => {
    const p = pool(2);
    const s = streamer(p);
    let updates = 0;
    const update = s.update.bind(s);
    s.update = () => {
      updates++;
      update();
    };
    s.setFocus(0, 20, 0);
    const settling = s.settle(2_000);
    await new Promise<void>((ok) => s.on((e) => void (e.type === 'loaded' && ok())));
    expect(s.idle()).toBe(false);
    p.close();
    const before = updates;
    await settling;
    await s.settle(2_000);
    expect(updates).toBe(before);
  });
});
