import { describe, expect, it } from 'vitest';

import { CopyPlaces, placesFor, sameCopies } from './copy-places';
import type { BandCopies } from './stored-scatter';

/** Copies by address: each at `x`, with its presence word. */
function copies(...of: readonly { readonly at: number; readonly x: number; readonly presence?: number }[]): BandCopies {
  return {
    copies: Float32Array.from(of.flatMap(({ x }) => [x, 0, 0, 0, 0, 0, 1, 1, 1, 1])),
    cells: Int32Array.from(of.flatMap(({ at }) => [at, 0])),
    added: new Int32Array(0),
    erased: new Int32Array(0),
    ...(of.some((c) => c.presence !== undefined) ? { presence: Float32Array.from(of.map((c) => c.presence ?? 0)) } : {}),
  };
}

/** What a set holds after the writes it was told: the x of the copy at each place (null: nothing), and what each call wrote. */
function followed(size: number) {
  const places = new CopyPlaces(size);
  const held = new Array<number | null>(size).fill(null);
  const words = new Array<number>(size).fill(0);
  const take = (cell: string, next: BandCopies | undefined): { ok: boolean; placed: number[]; faded: number[]; emptied: number[] } => {
    const told = { placed: [] as number[], faded: [] as number[], emptied: [] as number[] };
    const ok = places.take(cell, next, (index, i, moved) => {
      if (i < 0) held[index] = null;
      else if (moved) held[index] = next!.copies[i * 10]!;
      words[index] = i < 0 ? 0 : (next!.presence?.[i] ?? 0);
      (i < 0 ? told.emptied : moved ? told.placed : told.faded).push(index);
    });
    return { ok, ...told };
  };
  const xs = (): number[] => held.filter((x) => x !== null).sort((a, b) => a - b);
  return { places, take, xs, words };
}

describe('the places of copies that come and go', () => {
  it('writes only what is another: a copy that comes, goes, moves or fades', () => {
    const { places, take, xs, words } = followed(8);
    expect(take('a', copies({ at: 0, x: 1 }, { at: 1, x: 2 }, { at: 2, x: 3 }))).toMatchObject({ ok: true, placed: [0, 1, 2] });
    expect(take('b', copies({ at: 0, x: 10 }))).toMatchObject({ placed: [3] });
    expect(places.taken).toBe(4);
    // The same copies in another list: nothing to write.
    expect(take('a', copies({ at: 0, x: 1 }, { at: 1, x: 2 }, { at: 2, x: 3 }))).toEqual({ ok: true, placed: [], faded: [], emptied: [] });
    // One fades: its place is told of, and that it did not move.
    expect(take('a', copies({ at: 0, x: 1 }, { at: 1, x: 2, presence: -7 }, { at: 2, x: 3 }))).toEqual({ ok: true, placed: [], faded: [1], emptied: [] });
    expect(words[1]).toBe(-7);
    // It is gone, and one of the others was moved.
    expect(take('a', copies({ at: 0, x: 1 }, { at: 2, x: 4 }))).toEqual({ ok: true, placed: [2], faded: [], emptied: [1] });
    expect(xs()).toEqual([1, 4, 10]);
    // A cell's address is its own: the other cell's copy of the same one is where it was.
    expect([places.of('a', 0, 0), places.of('b', 0, 0), places.of('a', 1, 0), places.of('c', 0, 0)]).toEqual([0, 3, -1, -1]);
    take('a', undefined);
    expect(xs()).toEqual([10]);
    expect(places.taken).toBe(1);
  });

  it('gives a place that was left to the next that comes, in the same call too', () => {
    const { take, xs } = followed(2);
    take('a', copies({ at: 0, x: 1 }, { at: 1, x: 2 }));
    // Full: one goes as another comes.
    expect(take('a', copies({ at: 1, x: 2 }, { at: 5, x: 6 }))).toEqual({ ok: true, placed: [0], faded: [], emptied: [] });
    expect(xs()).toEqual([2, 6]);
  });

  it('takes nothing where not all have room, and leaves everything as it was', () => {
    const { places, take, xs } = followed(3);
    take('a', copies({ at: 0, x: 1 }, { at: 1, x: 2 }));
    expect(take('a', copies({ at: 7, x: 7 }, { at: 8, x: 8 }, { at: 9, x: 9 }, { at: 10, x: 10 }))).toEqual({ ok: false, placed: [], faded: [], emptied: [] });
    expect(xs()).toEqual([1, 2]);
    expect(places.of('a', 1, 0)).toBe(1);
    expect(take('b', copies({ at: 0, x: 5 }))).toMatchObject({ ok: true, placed: [2] });
  });

  it('a set is made with places to spare, however few its copies are', () => {
    for (const n of [1, 5, 16, 40, 1000]) expect(placesFor(n)).toBeGreaterThanOrEqual(n + Math.min(n, 8) / 2);
    expect(placesFor(1)).toBeGreaterThan(8);
  });
});

describe('whether two cells hold the same copies', () => {
  it('tells apart another copy, another place and another presence', () => {
    const is = (a: BandCopies | undefined, b: BandCopies | undefined): boolean => sameCopies(a, b);
    const one = copies({ at: 0, x: 1 }, { at: 1, x: 2 });
    expect(is(one, copies({ at: 0, x: 1 }, { at: 1, x: 2 }))).toBe(true);
    expect(is(one, copies({ at: 0, x: 1 }, { at: 2, x: 2 }))).toBe(false);
    expect(is(one, copies({ at: 0, x: 1 }, { at: 1, x: 3 }))).toBe(false);
    expect(is(one, copies({ at: 0, x: 1 }, { at: 1, x: 2, presence: 4 }))).toBe(false);
    expect(is(one, copies({ at: 0, x: 1 }))).toBe(false);
    // No copies, or none said: the same.
    expect(is(undefined, copies())).toBe(true);
    expect(is(undefined, one)).toBe(false);
  });
});
