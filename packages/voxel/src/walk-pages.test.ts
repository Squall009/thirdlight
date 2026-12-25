import { describe, expect, it } from 'vitest';

import { OCCUPANCY } from './derived-data';
import { WALK_COVER_PAGES, WALK_COVER_WORDS, WALK_ENTRY_WORDS, WALK_PAGE_WORDS, WALK_SEGMENT_PAGES, WalkTable, type WalkPacked } from './walk-pages';

/** A mixed block whose every page word is `value`; with a cover of `value + 1` too when asked. */
const mixed = (value: number, cover = false): WalkPacked => ({
  solid: OCCUPANCY.mixed,
  light: OCCUPANCY.mixed,
  page: new Uint32Array(WALK_PAGE_WORDS).fill(value),
  cover: cover ? new Uint32Array(WALK_COVER_WORDS).fill(value + 1) : null,
});

const empty: WalkPacked = { solid: OCCUPANCY.empty, light: OCCUPANCY.empty, page: null };

/** A block's page and cover slots, from its entry (−1: none). */
function slotsOf(t: WalkTable, x: number): { page: number; cover: number } {
  const v = t.value(0, x, 0, 0);
  for (let at = 0; at < t.entries.length; at += WALK_ENTRY_WORDS) {
    if (t.entries[at + 2] === v && t.entries[at]! === (((x + 0x8000) & 0xffff) | (0x8000 << 16)) >>> 0) return { page: v >>> 4, cover: t.entries[at + 3]! - 1 };
  }
  return { page: -1, cover: -1 };
}

const words = (t: WalkTable, slot: number, n: number): readonly number[] => {
  const p = t.page(slot);
  return [...new Set(p.words.subarray(p.base, p.base + n))];
};

describe('the walk table\'s pages', () => {
  it('fill segment after segment, none of them copied, each block\'s page and cover whole in one', () => {
    const t = new WalkTable();
    const n = 2 * WALK_SEGMENT_PAGES;
    const seen = new Set<Uint32Array>();
    // Every third block has a cover: its slots lie side by side, whatever the single pages before it left.
    for (let x = 0; x < n; x++) {
      t.set(0, x, 0, 0, mixed(x + 1, x % 3 === 0));
      seen.add(t.page(slotsOf(t, x).page).words);
    }
    const covers = Math.ceil(n / 3);
    expect(t.pagesUsed).toBe(n + covers * WALK_COVER_PAGES);
    expect(t.pageSlots).toBeGreaterThanOrEqual(t.pagesUsed);
    // The segments are the arrays they were when each was first written.
    expect(seen.size).toBe(Math.ceil(t.pageSlots / WALK_SEGMENT_PAGES));
    expect(t.bytes).toBe(t.entries.byteLength + seen.size * WALK_SEGMENT_PAGES * WALK_PAGE_WORDS * 4);
    const taken = new Set<number>();
    for (let x = 0; x < n; x++) {
      const at = slotsOf(t, x);
      expect(seen.has(t.page(at.page).words)).toBe(true);
      expect(words(t, at.page, WALK_PAGE_WORDS)).toEqual([x + 1]);
      taken.add(at.page);
      if (x % 3 !== 0) continue;
      expect(Math.floor(at.cover / WALK_SEGMENT_PAGES)).toBe(Math.floor((at.cover + WALK_COVER_PAGES - 1) / WALK_SEGMENT_PAGES));
      expect(words(t, at.cover, WALK_COVER_WORDS)).toEqual([x + 2]);
      for (let k = 0; k < WALK_COVER_PAGES; k++) taken.add(at.cover + k);
    }
    // No slot is two blocks'.
    expect(taken.size).toBe(t.pagesUsed);
  });

  it('hand a slot given back out again, and list what was written once', () => {
    const t = new WalkTable();
    for (let x = 0; x < 8; x++) t.set(0, x, 0, 0, mixed(x + 1, true));
    const slots = t.pageSlots;
    const first = t.takeDirty();
    expect([first.rehashed, first.entries.length, first.pages.length]).toEqual([true, 8, 8 * (1 + WALK_COVER_PAGES)]);
    expect(t.takeDirty()).toEqual({ rehashed: false, entries: [], pages: [] });
    // Three blocks go, one loses its page: their slots serve the next ones.
    for (const x of [1, 4, 6]) t.delete(0, x, 0, 0);
    t.set(0, 7, 0, 0, empty);
    expect(t.pagesUsed).toBe(4 * (1 + WALK_COVER_PAGES));
    for (let x = 20; x < 24; x++) t.set(0, x, 0, 0, mixed(x, true));
    expect(t.pageSlots).toBe(slots);
    expect(t.takeDirty().pages.length).toBe(4 * (1 + WALK_COVER_PAGES));
    for (const [x, value] of [[0, 1], [2, 3], [3, 4], [5, 6], [20, 20], [23, 23]] as const) {
      const at = slotsOf(t, x);
      expect(words(t, at.page, WALK_PAGE_WORDS)).toEqual([value]);
      expect(words(t, at.cover, WALK_COVER_WORDS)).toEqual([value + 1]);
    }
  });

  it('stay where they are when the table is rehashed, and a view kept from before a change reads what it was', () => {
    const t = new WalkTable(8);
    t.set(0, 0, 0, 0, mixed(0xffffffff));
    const kept = t.viewCopy(0, 0, 0, 0, 'solid')!;
    const at = slotsOf(t, 0);
    t.takeDirty();
    for (let x = 1; x < 40; x++) t.set(0, x, 0, 0, empty);
    const d = t.takeDirty();
    expect([d.rehashed, d.pages]).toEqual([true, []]);
    expect(t.capacity).toBe(128);
    expect(slotsOf(t, 0)).toEqual(at);
    expect(t.view(0, 0, 0, 0, 'solid')!.cell(5)).toBe(true);
    t.set(0, 0, 0, 0, mixed(0));
    expect([t.view(0, 0, 0, 0, 'solid')!.cell(5), kept.cell(5)]).toEqual([false, true]);
  });
});
