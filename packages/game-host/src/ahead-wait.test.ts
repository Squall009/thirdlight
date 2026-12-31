/** How long a loading screen stays for what is only needed later: until that is in, never past its most, and never again for one scene. The clock is the test's. */
import { afterEach, describe, expect, it } from 'vitest';
import { frameArbiter } from '@thirdlight/shared';

import { AHEAD_WAIT_MS, AheadWait, aheadWaitFromUrl } from './ahead-wait';

function stage(mostMs?: number) {
  const isIn = { walls: false, textures: false };
  const told: string[] = [];
  let at = 1000;
  const wait = new AheadWait({ parts: { walls: () => isIn.walls, textures: () => isIn.textures }, mostMs, now: () => at, timings: { begin: (name) => void told.push(`${name} from ${at}`), end: (name) => void told.push(`${name} in ${at}`) } });
  return { isIn, told, wait, at: (ms: number) => ((at = ms), wait.over()) };
}

describe('the wait for what is loaded ahead', () => {
  afterEach(() => frameArbiter.cover(false));

  it('lasts until all of it is in, told of each part', () => {
    frameArbiter.cover(true);
    const s = stage();
    expect(s.at(1000)).toBe(false);
    s.isIn.textures = true;
    expect(s.at(1500)).toBe(false);
    s.isIn.walls = true;
    expect(s.at(2100)).toBe(true);
    expect(s.told).toEqual(['walls from 1000', 'textures from 1000', 'textures in 1500', 'walls in 2100', 'textures in 2100']);
  });

  it('lasts no longer than its most, counted from when it was first asked', () => {
    frameArbiter.cover(true);
    const s = stage(3000);
    expect([s.at(5000), s.at(7999), s.at(8000)]).toEqual([false, false, true]);
  });

  it('is not begun again for a scene it is through with, and is for the next one that comes in unseen', () => {
    frameArbiter.cover(true);
    const s = stage();
    s.isIn.walls = s.isIn.textures = true;
    expect(s.at(1000)).toBe(true);
    s.isIn.textures = false;
    expect(s.at(1016)).toBe(true);
    // Seen, nothing is waited for: it is needed or it is not.
    frameArbiter.cover(false);
    expect(s.at(5000)).toBe(true);
    frameArbiter.cover(true);
    expect([s.at(9000), s.at(9000 + AHEAD_WAIT_MS - 1), s.at(9000 + AHEAD_WAIT_MS)]).toEqual([false, false, true]);
  });

  it('goes by the page\'s flag', () => {
    expect(['', '?loadAhead=off', '?loadAhead=2000', '?loadAhead=soon'].map(aheadWaitFromUrl)).toEqual([AHEAD_WAIT_MS, 0, 2000, AHEAD_WAIT_MS]);
    frameArbiter.cover(true);
    const s0 = stage(0);
    expect(s0.at(1000)).toBe(true);
    expect(s0.told).toEqual([]);
  });
});
