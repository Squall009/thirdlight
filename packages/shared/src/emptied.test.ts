import { describe, expect, it } from 'vitest';

import { emptied } from './emptied';

describe('emptying a Map or Set that is filled again', () => {
  it('gives an empty one of its kind, and leaves what the old one held to whoever keeps it', () => {
    const map = new Map([['a', 1]]);
    const set = new Set([3]);
    const nextMap = emptied(map);
    const nextSet = emptied(set);
    expect([nextMap, nextSet]).toEqual([new Map(), new Set()]);
    expect([nextMap === map, nextSet === set]).toEqual([false, false]);
    expect([map.get('a'), set.has(3)]).toEqual([1, true]);
  });

  it('makes none where nothing is to be emptied', () => {
    const map = new Map<string, number>();
    const set = new Set<number>();
    expect(emptied(map)).toBe(map);
    expect(emptied(set)).toBe(set);
  });
});
