/** When what will be in the picture comes in unseen: a loading screen over a scene on its way, or one nobody saw yet. */
import { frameArbiter } from '@thirdlight/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { UnseenScene } from './unseen-scene';

afterEach(() => frameArbiter.cover(false));

/** Whether the page's systems have the time of frames nobody sees. */
const unhurried = (): boolean => frameArbiter.sliceMs('surfacePrepare') > 1;

describe('a scene that comes in unseen', () => {
  it('does from the moment it is on its way behind a screen until it is seen', () => {
    const unseen = new UnseenScene();
    // The first scene, as it is drawn for the first time.
    expect(unseen.on).toBe(false);
    unseen.presented();
    unseen.cover(true);
    unseen.setReady(false);
    expect([unseen.on, unhurried()]).toEqual([true, true]);
    unseen.came();
    unseen.presented();
    unseen.setReady(true);
    // It is ready, and the screen is still there.
    expect(unseen.on).toBe(true);
    unseen.cover(false);
    expect([unseen.on, unhurried()]).toEqual([false, false]);
    unseen.presented();
    unseen.cover(true);
    expect(unseen.on).toBe(false);
  });

  it('does not where its picture was seen: a menu over it changes nothing, nor a scene that joins it in view', () => {
    const unseen = new UnseenScene();
    unseen.presented();
    unseen.cover(true);
    unseen.presented();
    expect(unseen.on).toBe(false);
    unseen.cover(false);
    unseen.setReady(false);
    unseen.came();
    expect(unseen.on).toBe(false);
    unseen.presented();
    unseen.setReady(true);
    unseen.cover(true);
    expect([unseen.on, unhurried()]).toEqual([false, false]);
  });

  it('does at the start behind a screen that is there from the first frame', () => {
    const unseen = new UnseenScene();
    unseen.cover(true);
    unseen.presented();
    expect(unseen.on).toBe(true);
    unseen.cover(false);
    unseen.presented();
    unseen.cover(true);
    expect(unseen.on).toBe(false);
  });
});
