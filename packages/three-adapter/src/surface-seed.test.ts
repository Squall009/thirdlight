/**
 * A bake's saved light as what the live light starts from (`surface-seed.ts`),
 * given a few tiles and bricks a frame: each takes it once, and what the scene
 * changed since the bake is marked round the change wherever the light was
 * given before or after it was found.
 */
import { describe, expect, it } from 'vitest';

import { SurfaceCache, type SavedSurfaceTile, type SurfaceTile } from './surface-cache';
import { SURFACE_PAGE_TEXELS, type AtlasBlock } from './surface-cache-atlas';
import { SurfaceChanges, type CacheLight } from './surface-changes';
import { ProbeMarks } from './probe-bricks';
import { LiveProbes, PROBE_FLOATS, liveProbeTileKey } from './surface-probes';
import { SurfaceRelight, boxesTouch } from './surface-relight';
import { SEEDED_BYTES, SurfaceSeeding, savedBlock, type SurfaceSeed } from './surface-seed';
import { bounceRayMetres } from './tracer-scene';

const EYE = [100, 0, 0];
const BYTES = 64 * 1024 * 1024;
/** Time for nothing beyond what a frame does whatever there is. */
const NEVER = (): boolean => false;

/** A metre-wide thing on the ground. */
function thing(key: string, x: number): SurfaceTile {
  return { key, min: [x, 0, 0], max: [x + 1, 1, 1], version: 1, charts: () => [{ kind: 'area', w: 1, h: 1 }] };
}

/** Fifty of them in a row, four metres apart. */
const row = (): SurfaceTile[] => Array.from({ length: 50 }, (_, i) => thing(`t${i}`, i * 4));

/** What a bake of these saved: each one's level, blocks, digest and box. */
function bakeOf(tiles: readonly SurfaceTile[], lights: readonly CacheLight[] = []): SurfaceSeed {
  const cache = new SurfaceCache(BYTES);
  cache.update(EYE, tiles, true);
  const saved = new Map<string, SavedSurfaceTile>();
  for (const t of tiles) {
    const r = cache.residentOf(t.key)!;
    saved.set(t.key, { digest: cache.digestOf(t), level: r.level, blocks: r.blocks, min: t.min, max: t.max });
  }
  return { parts: [{ tiles: saved, texels: new Uint16Array(4) }], probes: () => null, lights };
}

/** The live light over `tiles`: all of them resident, as the page's cache host has them. */
function live(tiles: readonly SurfaceTile[], lights: readonly CacheLight[] = [], bytes = BYTES) {
  const cache = new SurfaceCache(bytes);
  const relight = new SurfaceRelight(1, true);
  const changes = new SurfaceChanges(relight);
  const probes = new LiveProbes(2, 1);
  relight.onStale((regions) => probes.markBoxes(regions));
  const by = new Map(tiles.map((t) => [t.key, t]));
  const seeding = new SurfaceSeeding({ cache, relight, changes, probes, tile: (key) => by.get(key), listed: () => tiles, eyes: EYE });
  changes.setLights(lights);
  cache.update(EYE, tiles, true);
  for (const key of cache.takeChanges().allocated) {
    relight.add({ key, ...cache.residentUnit(key)! });
    seeding.handOut(key, cache.residentOf(key)!.blocks);
  }
  seeding.take();
  const stale = (): string[] => tiles.map((t) => t.key).filter((key) => relight.isStale(key));
  return { cache, relight, changes, probes, seeding, stale };
}

const nameOf = (b: AtlasBlock): string => `${b.page}:${b.x}:${b.y}`;
const bytesOf = (blocks: readonly AtlasBlock[]): number => blocks.reduce((n, { side }) => n + side * side * 8, 0);
/** A hall beside the eye whose walls take three pages. */
const hall = (): SurfaceTile => ({ key: 'hall', min: [90, 0, 0], max: [115, 25, 25], version: 1, charts: () => [1, 2, 3].map(() => ({ kind: 'area' as const, w: 25, h: 25 })) });

describe('the live light starts from a bake', () => {
  it('its tiles take their saved light a few a frame, each once, and are settled; where a lamp the bake left out reaches, stale', () => {
    const lamp: CacheLight = { id: 'lamp', kind: 'point', on: true, position: [60, 1, 0], direction: [0, -1, 0], color: [40, 40, 40], range: 9, cone: 0, penumbra: 0 };
    const tiles = row();
    const seed = bakeOf(tiles);
    const { cache, relight, seeding, stale } = live(tiles, [lamp]);
    seeding.set(seed);
    const copied = new Map<string, string>();
    let frames = 0;
    do {
      seeding.frame(true, NEVER);
      const { copies, clear } = seeding.take();
      expect(clear).toEqual([]);
      expect(copies.length).toBe(Math.min(8, tiles.length - copied.size));
      for (const c of copies) {
        expect(copied.has(nameOf(c.to))).toBe(false);
        copied.set(nameOf(c.to), nameOf(c.from));
      }
      frames += 1;
    } while (seeding.waiting && frames < 100);
    expect(frames).toBe(Math.ceil(50 / 8));
    for (const t of tiles) expect(copied.get(nameOf(cache.residentOf(t.key)!.blocks[0]!)), t.key).toBe(nameOf(seed.parts[0]!.tiles.get(t.key)!.blocks[0]!));
    // From 51 m to 69 m: the things at 52 … 68, and the one at 48 only if it reached so far.
    expect(stale()).toEqual(['t13', 't14', 't15', 't16', 't17']);
    // Nothing more once all have it.
    for (const key of stale()) relight.settle(key);
    seeding.frame(true, NEVER);
    expect(stale()).toEqual([]);
    expect(seeding.take()).toEqual({ clear: [], copies: [] });
  });

  it('while frames are shown they are given a page of texels a frame, the nearest first', () => {
    const tiles = row();
    const { cache, seeding } = live(tiles);
    seeding.set(bakeOf(tiles));
    const at = new Map(tiles.map((t) => [nameOf(cache.residentOf(t.key)!.blocks[0]!), Math.max(t.min[0]! - EYE[0]!, 0, EYE[0]! - t.max[0]!)]));
    const most = 24 * 1024;
    const far: number[] = [];
    let frames = 0;
    for (; frames === 0 || seeding.waiting; frames += 1) {
      if (frames > 100) throw new Error('never done');
      seeding.frame(true, undefined, most);
      const to = seeding.take().copies.map((c) => c.to);
      expect(bytesOf(to)).toBeLessThanOrEqual(most);
      far.push(...to.map((b) => at.get(nameOf(b))!));
    }
    expect(far).toEqual([...at.values()].sort((a, b) => a - b));
    expect(frames).toBeGreaterThan(2);
    // Before a frame is shown (a loading screen) nothing waits.
    seeding.hold(true);
    seeding.hold(false);
    seeding.frame(true);
    expect([seeding.take().copies.length, seeding.waiting]).toEqual([50, false]);
  });

  it('four quarters of a page are more than a page: each block is a write of its own', () => {
    const tiles = Array.from({ length: 5 }, (_, i): SurfaceTile => ({ ...thing(`w${i}`, 98 + i), charts: () => [{ kind: 'area', w: 12, h: 12 }] }));
    const { seeding, cache } = live(tiles);
    seeding.set(bakeOf(tiles));
    expect(tiles.map((t) => cache.residentOf(t.key)!.blocks.map((b) => b.side))).toEqual(tiles.map(() => [SURFACE_PAGE_TEXELS / 2]));
    const given = [0, 1, 2].map(() => (seeding.frame(true, undefined, SEEDED_BYTES), seeding.take().copies.length));
    expect(given).toEqual([3, 2, 0]);
  });

  it('a thing of several pages takes one a frame, and is lit only once it has all of them: then where the bake left a lamp out', () => {
    const lamp: CacheLight = { id: 'lamp', kind: 'point', on: true, position: [100, 1, 0], direction: [0, -1, 0], color: [40, 40, 40], range: 9, cone: 0, penumbra: 0 };
    const tiles = [hall(), ...row()];
    const { relight, changes, seeding, cache } = live(tiles, [lamp]);
    seeding.set(bakeOf(tiles));
    const { blocks } = cache.residentOf('hall')!;
    expect(bytesOf(blocks)).toBe(3 * SEEDED_BYTES);
    const lit: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      // Marked in between: the bake's light is still to come over what would be lit.
      if (n > 0) relight.markUnit('hall');
      if (n === 2) changes.setLights([{ ...lamp, color: [80, 40, 40] }]);
      seeding.frame(true, undefined, SEEDED_BYTES);
      expect(seeding.take().copies.map((c) => nameOf(c.to))).toEqual([nameOf(blocks[n]!)]);
      expect(seeding.waiting).toBe(true);
      lit.push(relight.plan(EYE, n).some((s) => s.unit.key === 'hall') ? 'lit' : 'waits');
    }
    expect(lit).toEqual(['waits', 'waits', 'lit']);
  });

  it('a thing let go or packed again before it has all of its light takes no more of it into those blocks', () => {
    const tiles = [hall(), ...row()];
    // Its three pages and one for the rest: all the cache has.
    const { relight, seeding, cache } = live(tiles, [], 4 * SEEDED_BYTES);
    seeding.set(bakeOf(tiles));
    seeding.frame(true, undefined, SEEDED_BYTES);
    expect(seeding.take().copies).toHaveLength(1);
    const had = new Set(cache.residentOf('hall')!.blocks.map(nameOf));
    // Gone, and another thing stands in its blocks.
    const other: SurfaceTile = { ...hall(), key: 'other', max: [115, 20, 25] };
    cache.update(EYE, [other, ...row()], true);
    const { freed, allocated } = cache.takeChanges();
    expect([freed, allocated]).toEqual([['hall'], ['other']]);
    relight.remove('hall');
    relight.add({ key: 'other', ...cache.residentUnit('other')! });
    seeding.handOut('other', cache.residentOf('other')!.blocks);
    expect(cache.residentOf('other')!.blocks.map(nameOf).filter((b) => had.has(b))).toHaveLength(3);
    for (let n = 0; n === 0 || seeding.waiting; n += 1) {
      if (n > 100) throw new Error('never done');
      seeding.frame(true, undefined, SEEDED_BYTES);
      const { clear, copies } = seeding.take();
      expect(clear.map(nameOf)).toEqual(n === 0 ? cache.residentOf('other')!.blocks.map(nameOf) : []);
      expect(copies.filter((c) => had.has(nameOf(c.to)))).toEqual([]);
    }
    expect(relight.isStale('other')).toBe(true);
  });

  it('one that has part of its light when its bake goes, or another bake begins, is lit instead', () => {
    for (const end of [(s: SurfaceSeeding) => s.set(null), (s: SurfaceSeeding) => s.hold(true)]) {
      const { seeding, stale } = live([hall()]);
      seeding.set(bakeOf([hall()]));
      seeding.frame(true, undefined, SEEDED_BYTES);
      expect([seeding.take().copies.length, seeding.waiting, stale()]).toEqual([1, true, []]);
      end(seeding);
      seeding.frame(true, undefined, SEEDED_BYTES);
      expect([seeding.take().copies.length, seeding.waiting, seeding.seededTiles]).toEqual([0, false, 0]);
      expect(stale()).toEqual(['hall']);
    }
  });

  it('blocks handed to a tile on the live light are cleared at once, and take its saved light when its turn comes', () => {
    const tiles = row();
    const { cache, seeding, relight } = live(tiles.slice(0, 25));
    seeding.set(bakeOf(tiles.slice(0, 40)));
    seeding.frame(true);
    seeding.take();
    // Fifteen more that the bake lit come in, and ten that it did not.
    const at = live(tiles);
    at.seeding.set(bakeOf(tiles.slice(0, 40)));
    at.seeding.frame(true);
    at.seeding.take();
    cache.update(EYE, tiles, true);
    const came = cache.takeChanges().allocated;
    expect(came).toHaveLength(25);
    for (const key of came) {
      relight.add({ key, ...cache.residentUnit(key)! });
      at.seeding.handOut(key, cache.residentOf(key)!.blocks);
    }
    at.seeding.frame(true, NEVER);
    const first = at.seeding.take();
    expect(first.clear).toHaveLength(25);
    expect(first.copies).toHaveLength(8);
    at.seeding.frame(true, NEVER);
    expect(at.seeding.take()).toMatchObject({ clear: [], copies: { length: 7 } });
    expect(at.seeding.waiting).toBe(false);
  });

  it('a thing moved, one come and one gone since the bake mark what is round where they are and were, once, whichever is looked up first', () => {
    const then = row();
    const now = then.filter((t) => t.key !== 't40').map((t) => (t.key === 't20' ? thing('t20', 30.5) : t));
    now.push(thing('new', 122));
    const seed = bakeOf(then);
    const { relight, seeding, stale } = live(now);
    seeding.set(seed);
    for (let n = 0; n === 0 || seeding.waiting; n += 1) {
      if (n > 100) throw new Error('never done');
      seeding.frame(true, NEVER);
    }
    const r = bounceRayMetres(2);
    // Where it stood, where it stands, the one that came and the one that went.
    const changed = [80, 30.5, 122, 160].map((x) => ({ min: [x - r, -r, -r], max: [x + 1 + r, 1 + r, 1 + r] }));
    const want = now.filter((t) => changed.some((b) => boxesTouch(t.min, t.max, b.min, b.max))).map((t) => t.key);
    expect(want.length).toBeLessThan(now.length - 5);
    expect(stale()).toEqual(want);
    // Lit since: they are not marked for it again.
    for (const key of stale()) relight.settle(key);
    for (let n = 0; n < 3; n += 1) seeding.frame(true);
    expect(stale()).toEqual([]);
    // The moved one and the new one have no saved light: their own starts over.
    expect(seeding.seededTiles).toBe(48);
  });

  it('a thing that comes later is a change too for those that take their saved light after it', () => {
    const then = row();
    const now = [...then];
    const { cache, relight, seeding, stale } = live(now);
    seeding.set(bakeOf(then));
    seeding.frame(true);
    seeding.take();
    expect(stale()).toEqual([]);
    now.push(thing('new', 122));
    seeding.sceneChanged();
    seeding.frame(true);
    const near = stale();
    expect(near).toEqual(expect.arrayContaining(['t30', 't31']));
    expect(near.length).toBeLessThan(45);
    for (const key of near) relight.settle(key);
    // Given blocks again (a look from further away and back): what the bake saved lacks the new thing's shadow.
    for (const key of ['t0', 't30']) seeding.handOut(key, cache.residentOf(key)!.blocks);
    seeding.frame(true);
    expect(seeding.take().copies).toHaveLength(2);
    expect(stale()).toEqual(['t30']);
  });

  it('nothing is given while a bake runs, and all of it again once it has', () => {
    const tiles = row();
    const { relight, seeding, stale } = live(tiles);
    seeding.set(bakeOf(tiles));
    seeding.hold(true);
    seeding.frame(true);
    expect(seeding.take().copies).toEqual([]);
    expect(stale()).toHaveLength(50);
    seeding.hold(false);
    seeding.frame(true);
    expect(seeding.take().copies).toHaveLength(50);
    expect(stale()).toEqual([]);
    expect(relight.isSettled).toBe(true);
  });

  it('another scene\'s bake gives its own tiles their light when it comes, each time, and leaves the others what was lit on them since', () => {
    const tiles = row();
    const [a, b] = [tiles.slice(0, 25), tiles.slice(25)];
    const [ofA, ofB] = [bakeOf(a), bakeOf(b)];
    const { cache, relight, seeding, stale } = live(tiles);
    /** Everything given that is due: the tiles that got light from a bake, and those left stale, which are lit then. */
    const given = (...bakes: SurfaceSeed[]): { got: string[]; marked: string[] } => {
      seeding.set({ parts: bakes.flatMap((s) => s.parts), probes: () => null, lights: [] });
      const got: string[] = [];
      for (let n = 0; n === 0 || seeding.waiting; n += 1) {
        if (n > 100) throw new Error('never done');
        seeding.frame(true, NEVER);
        const to = new Set(seeding.take().copies.map((c) => nameOf(c.to)));
        got.push(...tiles.filter((t) => to.has(nameOf(cache.residentOf(t.key)!.blocks[0]!))).map((t) => t.key));
      }
      const marked = stale();
      for (const key of marked) relight.settle(key);
      return { got: got.sort(), marked };
    };
    const keys = (of: readonly SurfaceTile[]): string[] => of.map((t) => t.key).sort();
    // The second scene stands there already: what is new since the first one's bake.
    expect(given(ofA)).toMatchObject({ got: keys(a), marked: expect.arrayContaining(keys(b)) as string[] });
    expect(given(ofA, ofB)).toEqual({ got: keys(b), marked: [] });
    expect(given(ofA).got).toEqual([]);
    expect(given(ofA, ofB)).toEqual({ got: keys(b), marked: [] });
    // A bake ran on this page: all light went, and both give theirs again.
    seeding.hold(true);
    seeding.hold(false);
    expect(given(ofA, ofB).got).toEqual(keys(tiles));
  });

  it('what a scene changed since its bake is marked once, not again when another scene\'s bake comes', () => {
    const tiles = row();
    const [a, b] = [tiles.slice(0, 25), tiles.slice(25)];
    const [ofA, ofB] = [bakeOf(a), bakeOf(b)];
    const moved: Readonly<Record<string, number>> = { t10: 41.5, t24: 97.5 };
    const now = tiles.filter((t) => t.key !== 't3').map((t) => (moved[t.key] !== undefined ? thing(t.key, moved[t.key]!) : t));
    const { relight, seeding, stale } = live(now);
    const run = (...bakes: SurfaceSeed[]): string[] => {
      seeding.set({ parts: bakes.flatMap((s) => s.parts), probes: () => null, lights: [] });
      for (let n = 0; n === 0 || seeding.waiting; n += 1) seeding.frame(true);
      const marked = stale();
      for (const key of marked) relight.settle(key);
      return marked;
    };
    expect(run(ofA)).toEqual(expect.arrayContaining(['t2', 't4', 't9', 't10', 't11', 't23', 't24']));
    // The second one's own light knows nothing of what changed beside it: that much of it is.
    const r = bounceRayMetres(2);
    const near = b.filter((t) => [96, 97.5].some((x) => boxesTouch(t.min, t.max, [x - r, -r, -r], [x + 1 + r, 1 + r, 1 + r]))).map((t) => t.key);
    expect(near).toContain('t25');
    expect(run(ofA, ofB)).toEqual(near);
    // The same thing changed against the first one's bake made again: that one says so anew.
    expect(run(bakeOf(a), ofB)).toEqual(expect.arrayContaining(['t9', 't10', 't11']));
  });

  it('of two bakes with a tile of one key it has the later one\'s light', () => {
    const tiles = row();
    const [first, second] = [bakeOf(tiles), bakeOf(tiles.slice(10, 20))];
    const { seeding } = live(tiles);
    seeding.set({ parts: [...first.parts, ...second.parts], probes: () => null, lights: [] });
    seeding.frame(true);
    const { copies } = seeding.take();
    expect([first, second].map((s) => copies.filter((c) => c.texels === s.parts[0]!.texels).length)).toEqual([40, 10]);
  });

  it('the probes take theirs a few bricks a frame; placed again meanwhile, the new ones are given it from the start', () => {
    const tiles = row();
    const { probes, seeding } = live(tiles);
    const place = (key: string, far: number): void => {
      const marks = new ProbeMarks(2);
      for (let x = 0; x < far; x += 6) for (let z = 0; z < 60; z += 6) marks.mark([x + 3, 3, z + 3], [x + 3, 3, z + 3], 0);
      probes.place({ key, geometry: () => ({ marks: marks.finish(), solid: { solid: () => false } }) });
    };
    place('first', 200);
    let asked = 0;
    const seed: SurfaceSeed = {
      ...bakeOf(tiles),
      probes: (key) => {
        const g = probes.grids.find((l) => liveProbeTileKey(l) === key);
        if (g === undefined) return null;
        asked += 1;
        return { min: g.min, max: g.max, resolution: g.resolution, read: (_l, light) => (light.fill(0.5), { filled: false }) };
      },
    };
    seeding.set(seed);
    seeding.frame(true, NEVER);
    seeding.frame(true, NEVER);
    expect(seeding.waiting).toBe(true);
    expect(asked).toBeLessThan(probes.grids.length / 2);
    place('second', 120);
    let frames = 0;
    for (; frames === 0 || seeding.waiting; frames += 1) {
      if (frames > 1000) throw new Error('never done');
      seeding.frame(true, NEVER);
    }
    expect(frames).toBeGreaterThan(7);
    expect(probes.isSettled).toBe(true);
    for (let i = 0; i < probes.count; i += 1) expect(probes.state[i * PROBE_FLOATS]).toBe(0.5);
    const { layout } = probes;
    seeding.frame(true);
    expect([seeding.waiting, probes.layout]).toEqual([false, layout]);
  });
});

describe('a saved block', () => {
  it('is its rows on its page, put together; a whole page is handed on as it lies there', () => {
    const P = SURFACE_PAGE_TEXELS;
    // Each texel names its place: page, row and column.
    const texels = new Uint16Array(2 * P * P * 4);
    for (let i = 0; i < 2 * P * P; i += 1) texels.set([Math.floor(i / (P * P)), Math.floor(i / P) % P, i % P, 7], i * 4);
    const into = new Uint16Array((P / 2) ** 2 * 4).fill(9);
    const copy = (from: AtlasBlock) => savedBlock({ to: from, from, texels }, into);
    const block = copy({ page: 1, x: 64, y: 128, side: 32 });
    expect(block.length).toBe(32 * 32 * 4);
    const wrong: number[] = [];
    for (let y = 0; y < 32; y += 1) for (let x = 0; x < 32; x += 1) if (String([...block.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)]) !== String([1, 128 + y, 64 + x, 7])) wrong.push(y * 32 + x);
    expect(wrong).toEqual([]);
    expect(copy({ page: 0, x: P / 2, y: 0, side: P / 2 }).length).toBe(into.length);
    const page = copy({ page: 1, x: 0, y: 0, side: P });
    expect([page.buffer === texels.buffer, page.byteOffset, page.length]).toEqual([true, P * P * 8, P * P * 4]);
  });
});
