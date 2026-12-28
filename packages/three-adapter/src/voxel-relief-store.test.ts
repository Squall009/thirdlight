/** The room the carved surfaces' patches take on the GPU: where each surface's lie, what is sent, and how it comes free. */
import { RELIEF_PATCH_WORDS } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { RELIEF_PAGE_PATCHES, RELIEF_PAGES, ReliefPatchStore } from './voxel-relief-store';

const PAGE_WORDS = RELIEF_PAGE_PATCHES * RELIEF_PATCH_WORDS;
/** `n` patches, their words `from` on. */
const patches = (n: number, from: number): Uint32Array => Uint32Array.from({ length: n * RELIEF_PATCH_WORDS }, (_, i) => from + i);

describe('the store of relief patches', () => {
  it('gives a surface the pages it needs, holds its patches there in order, and sends those pages alone', () => {
    const s = new ReliefPatchStore();
    const small = s.take(patches(3, 1))!;
    const large = s.take(patches(2 * RELIEF_PAGE_PATCHES + 5, 1000))!;
    expect([small.pages.length, small.patches, large.pages.length, large.patches, s.used]).toEqual([1, 3, 3, 2 * RELIEF_PAGE_PATCHES + 5, 4]);
    expect(new Set([...small.pages, ...large.pages]).size).toBe(4);
    const all = s.buffer.array;
    for (const [lease, words] of [[small, patches(3, 1)], [large, patches(2 * RELIEF_PAGE_PATCHES + 5, 1000)]] as const)
      words.forEach((w, i) => {
        if (all[lease.pages[Math.floor(i / PAGE_WORDS)]! * PAGE_WORDS + (i % PAGE_WORDS)] !== w) throw new Error(`word ${i}`);
      });
    const sent = new Set(s.buffer.updateRanges.flatMap(({ start, count }) => Array.from({ length: Math.ceil(count / PAGE_WORDS) }, (_, k) => start / PAGE_WORDS + k)));
    expect([...sent].sort()).toEqual([...small.pages, ...large.pages].sort());
    expect(s.buffer.updateRanges.reduce((n, r) => n + r.count, 0)).toBe((small.patches + large.patches) * RELIEF_PATCH_WORDS);
  });

  it('refuses a surface it has no room for, changing nothing, and gives the room of one that went to the next', () => {
    const s = new ReliefPatchStore();
    const most = s.take(patches((RELIEF_PAGES - 1) * RELIEF_PAGE_PATCHES, 0))!;
    const [version, ranges] = [s.buffer.version, s.buffer.updateRanges.length];
    expect(s.take(patches(RELIEF_PAGE_PATCHES + 1, 0))).toBeNull();
    expect([s.used, s.buffer.version, s.buffer.updateRanges.length]).toEqual([RELIEF_PAGES - 1, version, ranges]);
    s.give(most);
    expect(s.used).toBe(0);
    expect(s.take(patches(RELIEF_PAGE_PATCHES + 1, 0))!.pages.length).toBe(2);
  });
});
