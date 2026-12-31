import { describe, expect, it } from 'vitest';

import { withoutLast } from './without-last';

describe('withoutLast', () => {
  it('leaves out what is named, wherever it is, and keeps the order; the list given stays as it was', () => {
    const list = Array.from({ length: 200 }, (_, i) => `e${i}`);
    const as = (gone: readonly string[]): string[] => list.filter((id) => !gone.includes(id));
    for (const gone of [[], ['e199'], ['e0'], ['e150', 'e3', 'e151'], ['nobody', 'e7'], list.slice(20, 120), list]) {
      expect(withoutLast(list, new Set(gone))).toEqual(as(gone));
    }
    expect(list).toHaveLength(200);
  });
});
