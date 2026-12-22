/** The page's texture transcoder runs on the threads the machine has, never on fewer workers than three's own default. */
import { describe, expect, it } from 'vitest';

import { ktx2WorkerCount } from './ktx2';

describe('ktx2WorkerCount', () => {
  it('leaves the page its thread, between the loader\'s default and the most a page asks for', () => {
    expect([1, 2, 4, 5, 6, 8, 9, 16, 64].map(ktx2WorkerCount)).toEqual([4, 4, 4, 4, 5, 7, 8, 8, 8]);
  });

  it('keeps the loader\'s default where the browser does not say', () => {
    expect(ktx2WorkerCount(undefined)).toBe(4);
    expect(ktx2WorkerCount(Number.NaN)).toBe(4);
  });
});
