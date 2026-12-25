/**
 * A bake's saved light as what the live light starts from (`surface-seed.ts`),
 * given a few tiles and bricks a frame: each takes it once, and what the scene
 * changed since the bake is marked round the change wherever the light was
 * given before or after it was found.
 */
import { describe, expect, it } from 'vitest';

import { SurfaceCache, type SavedSurfaceTile, type SurfaceTile } from './surface-cache';
import type { AtlasBlock } from './surface-cache-atlas';
import { SurfaceChanges, type CacheLight } from './surface-changes';
import { ProbeMarks } from './probe-bricks';
import { LiveProbes, PROBE_FLOATS, liveProbeTileKey } from './surface-probes';
import { SurfaceRelight, boxesTouch } from './surface-relight';
import { SurfaceSeeding, type SurfaceSeed } from './surface-seed';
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
  return { tiles: saved, texels: new Uint16Array(4), probes: () => null, lights };
}

/** The live light over `tiles`: all of them resident, as the page's cache host has them. */
function live(tiles: readonly SurfaceTile[], lights: readonly CacheLight[] = []) {
  const cache = new SurfaceCache(BYTES);
  const relight = new SurfaceRelight(1, true);
  const changes = new SurfaceChanges(relight);
  const probes = new LiveProbes(2, 1);
  relight.onStale((regions) => probes.markBoxes(regions));
  const by = new Map(tiles.map((t) => [t.key, t]));
  const seeding = new SurfaceSeeding({ cache, relight, changes, probes, tile: (key) => by.get(key), listed: () => tiles, unitsOf: (key) => [key] });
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
    for (const t of tiles) expect(copied.get(nameOf(cache.residentOf(t.key)!.blocks[0]!)), t.key).toBe(nameOf(seed.tiles.get(t.key)!.blocks[0]!));
    // From 51 m to 69 m: the things at 52 … 68, and the one at 48 only if it reached so far.
    expect(stale()).toEqual(['t13', 't14', 't15', 't16', 't17']);
    // Nothing more once all have it.
    for (const key of stale()) relight.settle(key);
    seeding.frame(true, NEVER);
    expect(stale()).toEqual([]);
    expect(seeding.take()).toEqual({ clear: [], copies: [] });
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
