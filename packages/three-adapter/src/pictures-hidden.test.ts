/** What the simulation hides from all pictures of a scene, and what only some of them show. */
import { describe, expect, it } from 'vitest';

import { HiddenInPictures, type HidesObjects } from './pictures-hidden';

const picture = (slot: number, ...ids: string[]): HidesObjects & { set: ReadonlySet<string> | undefined } => {
  const q = { slot, set: new Set(ids) as ReadonlySet<string> | undefined, hidden: () => q.set };
  return q;
};

describe('what the pictures of a scene hide', () => {
  it('is what the simulation says, for one picture', () => {
    const h = new HiddenInPictures();
    const only = picture(0, 'a', 'b');
    expect([h.read([only]), h.all === only.set, h.some]).toEqual([true, true, []]);
    expect(h.read([only])).toBe(false);
    // A set changed in place, another set, none at all.
    (only.set as Set<string>).add('c');
    expect([h.read([only]), h.all.has('c')]).toEqual([true, true]);
    only.set = undefined;
    expect([h.read([only]), h.all.size]).toEqual([true, 0]);
  });

  it('is hidden from the scene where none of several shows it, and left out of those that do not', () => {
    const h = new HiddenInPictures();
    const one = picture(0, 'taken', 'hers');
    const two = picture(2, 'taken', 'his', 'hers');
    expect(h.read([one, two])).toBe(true);
    expect([[...h.all], h.some]).toEqual([['taken', 'hers'], [{ id: 'his', views: 0b100 }]]);
    expect(h.read([one, two])).toBe(false);
    two.set = new Set(['taken']);
    expect([h.read([one, two]), [...h.all], h.some]).toEqual([true, ['taken'], [{ id: 'hers', views: 0b1 }]]);
    // The same for both: the simulation's own set again.
    two.set = one.set;
    expect([h.read([one, two]), h.all === one.set, h.some]).toEqual([true, true, []]);
    // One of them is not drawn now.
    two.set = new Set();
    h.read([one, two]);
    expect([h.read([one]), h.all === one.set, h.some]).toEqual([true, true, []]);
  });
});
