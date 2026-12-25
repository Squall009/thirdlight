/** Saved bakes as the surface cache stands their tiles: where the bakes put them, and what a bake that comes or goes changes of it. */
import { describe, expect, it } from 'vitest';

import { SurfaceCache, type SavedSurfaceTile, type SurfaceTile } from './surface-cache';

const EYE = [100, 0, 0];
const BYTES = 64 * 1024 * 1024;

/** A thing on the ground, a metre wide and `w` long. */
const thing = (key: string, x: number, w = 1): SurfaceTile => ({ key, min: [x, 0, 0], max: [x + 1, 1, w], version: 1, charts: () => [{ kind: 'area', w: 1, h: w }] });

/** `count` of them in a row from `x`, four metres apart. */
const row = (name: string, x: number, count: number): SurfaceTile[] => Array.from({ length: count }, (_, i) => thing(`${name}${i}`, x + i * 4));

/** What a bake of these saved, on pages from `page` on. */
function bakeOf(tiles: readonly SurfaceTile[], page = 0): Map<string, SavedSurfaceTile> {
  const cache = new SurfaceCache(BYTES);
  cache.update(EYE, tiles, true);
  const place = (t: SurfaceTile): SavedSurfaceTile => {
    const r = cache.residentOf(t.key)!;
    return { digest: cache.digestOf(t), level: r.level, blocks: r.blocks.map((b) => ({ ...b, page: b.page + page })) };
  };
  return new Map(tiles.map((t) => [t.key, place(t)]));
}

const both = (a: Map<string, SavedSurfaceTile>, b: Map<string, SavedSurfaceTile>) => ({ get: (key: string) => a.get(key) ?? b.get(key) });

describe('saved bakes in the surface cache', () => {
  it('stand on their own blocks, a few a frame from the nearest on, while nothing else is resident', () => {
    const tiles = [...row('a', 0, 40), thing('new', 98)];
    const saved = bakeOf(row('a', 0, 40));
    const cache = new SurfaceCache(BYTES);
    cache.update(EYE, tiles, true);
    expect(cache.diagnostics().tiles.resident).toBe(41);
    cache.takeChanges();
    cache.setSaved(saved, 3);
    expect([cache.drawsSaved, cache.pageCount, cache.waiting > 0]).toEqual([true, 3, true]);
    expect(cache.takeChanges().freed).toHaveLength(41);
    const far = (key: string): number => Math.abs(Number(key.slice(1)) * 4 + 0.5 - EYE[0]!);
    const placed: string[] = [];
    let frames = 0;
    while (cache.waiting > 0) {
      cache.update(EYE, tiles, false, () => false);
      const { allocated } = cache.takeChanges();
      expect(allocated.length).toBeGreaterThan(0);
      placed.push(...allocated);
      frames += 1;
    }
    expect(frames).toBeGreaterThan(3);
    expect(placed).toHaveLength(40);
    for (let i = 1; i < placed.length; i += 1) expect(far(placed[i]!)).toBeGreaterThanOrEqual(far(placed[i - 1]!) - 1);
    for (const key of placed) expect(cache.residentOf(key)!.blocks).toEqual(saved.get(key)!.blocks);
    expect(cache.residentOf('new')).toBeNull();
    // Where the eye goes changes nothing of it.
    cache.update([0, 0, 0], tiles, false);
    expect(cache.takeChanges()).toMatchObject({ allocated: [], freed: [] });
    cache.setSaved(null);
    cache.update(EYE, tiles, false);
    expect(cache.diagnostics().tiles.resident).toBe(41);
  });

  it('stay as they are when another comes or goes; one made again is placed anew', () => {
    const [a, b] = [row('a', 0, 10), row('b', 60, 12)];
    const [savedA, savedB] = [bakeOf(a), bakeOf(b, 1)];
    const tiles = [...a, ...b];
    const cache = new SurfaceCache(BYTES);
    cache.setSaved(savedA, 1);
    cache.update(EYE, tiles, true);
    expect(cache.takeChanges()).toMatchObject({ allocated: { length: 10 }, freed: [] });
    cache.setSaved(both(savedA, savedB), 2);
    expect(cache.takeChanges()).toMatchObject({ allocated: [], freed: [] });
    cache.update(EYE, tiles, false);
    expect([...cache.takeChanges().allocated].sort()).toEqual([...savedB.keys()].sort());
    // The same ones again: nothing to do.
    cache.setSaved(both(savedA, savedB), 2);
    expect(cache.waiting).toBe(0);
    cache.setSaved(savedB, 2);
    expect([...cache.takeChanges().freed].sort()).toEqual([...savedA.keys()].sort());
    expect([cache.waiting, cache.residentOf('b3')!.blocks]).toEqual([0, savedB.get('b3')!.blocks]);
    const again = new Map(savedB).set('b3', { ...savedB.get('b3')! });
    cache.setSaved(again, 2);
    expect(cache.takeChanges().freed).toEqual(['b3']);
    cache.update(EYE, tiles, false);
    expect(cache.takeChanges().allocated).toEqual(['b3']);
  });

  it('leave out a thing changed since, and one on a page that is not there', () => {
    const then = row('a', 0, 5);
    const saved = bakeOf(then);
    saved.set('a4', { ...saved.get('a4')!, blocks: saved.get('a4')!.blocks.map((b) => ({ ...b, page: 1 })) });
    const now = then.map((t) => (t.key === 'a2' ? thing('a2', 8, 3) : t.key === 'a1' ? thing('a1', 4.5) : t));
    const cache = new SurfaceCache(BYTES);
    cache.setSaved(saved, 1);
    cache.update(EYE, now, true);
    expect(now.filter((t) => cache.residentOf(t.key) !== null).map((t) => t.key)).toEqual(['a0', 'a3']);
    expect(cache.waiting).toBe(0);
  });
});
