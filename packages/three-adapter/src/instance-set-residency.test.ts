/**
 * The residency's hold rule on a fake clock: sets held round the eye and its lead point (the eye a second ahead at
 * its speed, capped at a tile), let go past both; stopped, only the margin round the eye holds; a jump is not motion;
 * a set's end by its model's import box times its largest scale, the band's end without a box; a holder that moves
 * takes its tiles along; reads answering within a second at 150 m/s bring no set in late.
 */
import { describe, expect, it } from 'vitest';
import { PLANT_TILE_M } from '@thirdlight/voxel';
import { objectDrawEndOfBand, type InstanceBounds } from '@thirdlight/project-model';

import type { CopyBandEnd } from './copies-gpu';
import { InstanceSetResidency } from './instance-set-residency';
import { eyeAt } from './view-eyes';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** 30 Hz frames. */
const FRAME_MS = 1000 / 30;

interface FakeSet {
  bounds: InstanceBounds;
  size: number | null;
  world: number[];
  moves?: boolean;
}

function stage(band: CopyBandEnd, sets: Record<string, FakeSet>): { r: InstanceSetResidency; holds: string[]; releases: string[] } {
  const holds: string[] = [];
  const releases: string[] = [];
  const r = new InstanceSetResidency({
    boundsOf: (id) => sets[id]?.bounds,
    endOf: () => band,
    movesByItself: (id) => sets[id]?.moves === true,
    worldOf: (id) => sets[id]?.world ?? null,
    modelSizeOf: (id) => sets[id]?.size ?? null,
    hold: (id) => holds.push(id),
    release: (id) => releases.push(id),
  });
  for (const id of Object.keys(sets)) r.add(id);
  return { r, holds, releases };
}

/** A set of copies at one point (x, z), scale `scale`. */
const at = (x: number, z: number, scale = 1, size: number | null = null): FakeSet => ({ bounds: { min: [x, 0, z], max: [x, 0, z], scale }, size, world: IDENTITY.slice() });

/** No size known: every set ends at the band's end, 124 m (held within 156 m, kept to 188 m). */
const BAND: CopyBandEnd = { metresPerSize: 20, min: 64, max: 124, share: 0.1, fadeS: 0.5 };

describe('instance set residency', () => {
  it('at 150 m/s past the smoothing window: a set 100 m beyond end + 32 m ahead is held, one as far behind is not', () => {
    // The eye ends at z 512: tile 3 (z 768…1024) starts 256 m ahead, tile 0 (0…256) ends 256 m behind; 256 = 124 + 32 + 100.
    const { r } = stage(BAND, { ahead: at(128, 800), behind: at(128, 100) });
    let now = 0;
    for (let z = 512 - 150 * 1.5; z <= 512; z += 5, now += FRAME_MS) r.focus(eyeAt(128, 30, z), now);
    expect(r.heldSets().has('ahead')).toBe(true);
    expect(r.heldSets().has('behind')).toBe(false);
  });

  it('holds what is near any of the eyes, each with what lies ahead of it, until all of them are past it', () => {
    const { r } = stage(BAND, { here: at(128, 100), there: at(5128, 100), ahead: at(5128, 800), nowhere: at(2500, 100) });
    const both = (z: number, now: number): void => r.focus({ eyes: [128, 30, 100, 5128, 30, z], count: 2 }, now);
    let now = 0;
    both(512 - 150 * 1.5, now);
    expect([...r.heldSets()].sort()).toEqual(['here', 'there']);
    // The first stands; the second travels as in the first test.
    for (let z = 512 - 150 * 1.5; z <= 512; z += 5, now += FRAME_MS) both(z, now);
    expect([...r.heldSets()].sort()).toEqual(['ahead', 'here']);
    // One of them left: what only it was near goes.
    r.focus(eyeAt(128, 30, 100), now + 3000);
    expect([...r.heldSets()]).toEqual(['here']);
  });

  it('stopped, only the margin round the eye: held within end + 32 m, kept to end + 64 m', () => {
    const { r: r2 } = stage(BAND, { inside: at(400, 100), outside: at(672, 100) });
    // The eye at x 112: tile (1, 0) (x 256…512) is 144 m away (within 156), tile (2, 0) 400 m.
    for (let i = 0, now = 0; i < 30; i++, now += FRAME_MS) r2.focus(eyeAt(112, 30, 100), now);
    expect([...r2.heldSets()]).toEqual(['inside']);
    // Moving off to 180 m from tile 1 (past 156, inside 188) keeps it; past 188 lets it go.
    r2.focus(eyeAt(256 - 180, 30, 100), 2000);
    r2.focus(eyeAt(256 - 180, 30, 100), 3000);
    expect(r2.heldSets().has('inside')).toBe(true);
    r2.focus(eyeAt(256 - 190, 30, 100), 4000);
    expect(r2.heldSets().has('inside')).toBe(false);
  });

  it('stopped, the lead is the eye: the set 100 m beyond end + 32 m ahead is not held', () => {
    const { r } = stage(BAND, { ahead: at(128, 800) });
    let now = 0;
    for (let z = 512 - 150 * 1.5; z <= 512; z += 5, now += FRAME_MS) r.focus(eyeAt(128, 30, z), now);
    expect(r.heldSets().has('ahead')).toBe(true);
    // Standing still past the stillness time: only the eye holds, 256 m from the tile, past 188 m.
    r.focus(eyeAt(128, 30, 512), now + 1000);
    expect(r.heldSets().has('ahead')).toBe(false);
  });

  it('a jump is not motion: no lead after it', () => {
    const { r } = stage(BAND, { ahead: at(128, 2048 + 800) });
    let now = 0;
    for (let z = 512 - 150 * 1.5; z <= 512; z += 5, now += FRAME_MS) r.focus(eyeAt(128, 30, z), now);
    // Jumped 2 km north: the set is now 100 m past end + 32 m ahead of the eye, and nothing leads to it.
    r.focus(eyeAt(128, 30, 2048 + 512), now + FRAME_MS);
    expect(r.heldSets().has('ahead')).toBe(false);
    r.focus(eyeAt(128, 30, 2048 + 512 + 5), now + 2 * FRAME_MS);
    expect(r.heldSets().has('ahead')).toBe(false);
  });

  it('a set ends by its import box times its largest scale on the band; without a box at the band end', () => {
    const band: CopyBandEnd = { metresPerSize: 10, min: 30, max: 400, share: 0.1, fadeS: 0.5 };
    const sets = { small: at(128, 1000, 2, 3), big: at(128, 1000, 1.5, 12), unknown: at(128, 1000, 1, null) };
    const { r } = stage(band, sets);
    expect(r.endM('small')).toBe(objectDrawEndOfBand(6, band));
    expect(r.endM('small')).toBe(60);
    expect(r.endM('big')).toBe(180);
    expect(r.endM('unknown')).toBe(400);
    // The eye still at z 768 - d: tile 3 is d away. Held: each whose end + 32 ≥ d.
    for (const [d, want] of [[80, ['small', 'big', 'unknown']], [200, ['big', 'unknown']], [420, ['unknown']], [440, []]] as const) {
      const s = stage(band, sets).r;
      s.focus(eyeAt(128, 30, 768 - d), 0);
      expect([...s.heldSets()].sort(), `at ${d} m`).toEqual([...want].sort());
    }
  });

  it('a set no end, no bounds or a moving parent loads whole; a moved holder takes its tiles along', () => {
    const sets: Record<string, FakeSet> = { tiled: at(128, 128), mover: { ...at(128, 128), moves: true } };
    const { r, holds, releases } = stage(BAND, sets);
    expect(r.isTiled('tiled')).toBe(true);
    expect(r.isTiled('mover')).toBe(false);
    expect(r.wants('mover')).toBe(true);
    r.focus(eyeAt(128, 30, 128), 0);
    expect(holds).toEqual(['tiled']);
    // A script carries the holder 3 km east: let go at the next focus, nothing read.
    sets['tiled']!.world[12] = 3000;
    r.focus(eyeAt(128, 30, 128), 1000);
    expect(releases).toEqual(['tiled']);
    r.focus(eyeAt(3128, 30, 128), 1000 + FRAME_MS);
    expect(holds).toEqual(['tiled', 'tiled']);
    expect(r.counters()).toEqual({ total: 2, tiled: 1, held: 1, whole: 1, late: 0 });
  });

  it('reads answering within a second at 150 m/s: no set comes in inside its end over a 2 km flight', () => {
    // A set a tile over an 8 × 8 square of tiles, ends 64–160 m by size; the eye flies north along x 0 from 600 m south.
    const band: CopyBandEnd = { metresPerSize: 20, min: 64, max: 400, share: 0.1, fadeS: 0.5 };
    const sets: Record<string, FakeSet> = {};
    for (let tx = -4; tx < 4; tx++) for (let tz = 0; tz < 8; tz++) sets[`${tx},${tz}`] = { bounds: { min: [tx * PLANT_TILE_M + 10, 0, tz * PLANT_TILE_M + 10], max: [tx * PLANT_TILE_M + 246, 0, tz * PLANT_TILE_M + 246], scale: 1.5 }, size: 2 + ((tx + 4) * 8 + tz) % 6, world: IDENTITY.slice() };
    const pending: { id: string; at: number }[] = [];
    let now = 0;
    const r = new InstanceSetResidency({
      boundsOf: (id) => sets[id]?.bounds,
      endOf: () => band,
      movesByItself: () => false,
      worldOf: (id) => sets[id]?.world ?? null,
      modelSizeOf: (id) => sets[id]?.size ?? null,
      hold: (id) => pending.push({ id, at: now + 900 }),
      release: () => undefined,
    });
    for (const id of Object.keys(sets)) r.add(id);
    let arrivals = 0;
    for (let z = -600; z <= 2400; z += 5, now += FRAME_MS) {
      r.focus(eyeAt(0, 30, z), now);
      for (let i = pending.length - 1; i >= 0; i--) {
        const p = pending[i]!;
        if (p.at > now) continue;
        pending.splice(i, 1);
        if (!r.wants(p.id)) continue;
        r.attached(p.id);
        arrivals += 1;
      }
    }
    // The two columns either side of the line, every tile of them.
    expect(arrivals).toBe(16);
    expect(r.counters().late).toBe(0);
  });

  it('tracksMoves and endVersion match uncached focus with zero endOf/modelSizeOf/worldOf calls on steady frames', () => {
    const bandA: CopyBandEnd = { metresPerSize: 10, min: 40, max: 200, share: 0.1, fadeS: 0.5 };
    const bandB: CopyBandEnd = { metresPerSize: 20, min: 80, max: 400, share: 0.1, fadeS: 0.5 };
    const makeSets = (): Record<string, FakeSet> => ({
      s1: at(100, 100, 1, 5),
      s2: at(400, 100, 1, 6),
      s3: at(1200, 100, 1, 8),
    });
    const uncachedSets = makeSets();
    const cachedSets = makeSets();
    let band: CopyBandEnd | null = bandA;
    let endVersion = 0;
    let endCalls = 0;
    let sizeCalls = 0;
    let worldCalls = 0;
    const uncached = new InstanceSetResidency({
      boundsOf: (id) => uncachedSets[id]?.bounds,
      endOf: () => band,
      movesByItself: () => false,
      worldOf: (id) => uncachedSets[id]?.world ?? null,
      modelSizeOf: (id) => uncachedSets[id]?.size ?? null,
      hold: () => undefined,
      release: () => undefined,
    });
    const cached = new InstanceSetResidency({
      boundsOf: (id) => cachedSets[id]?.bounds,
      endOf: () => {
        endCalls += 1;
        return band;
      },
      endVersion: () => endVersion,
      tracksMoves: true,
      movesByItself: () => false,
      worldOf: (id) => {
        worldCalls += 1;
        return cachedSets[id]?.world ?? null;
      },
      modelSizeOf: (id) => {
        sizeCalls += 1;
        return cachedSets[id]?.size ?? null;
      },
      hold: () => undefined,
      release: () => undefined,
    });
    for (const id of Object.keys(uncachedSets)) {
      uncached.add(id);
      cached.add(id);
    }

    // Prime endVersion cache on the first focus.
    uncached.focus(eyeAt(100, 0, 100), 0);
    cached.focus(eyeAt(100, 0, 100), 0);
    expect([...cached.heldSets()].sort()).toEqual([...uncached.heldSets()].sort());

    endCalls = 0;
    sizeCalls = 0;
    worldCalls = 0;
    for (let i = 1; i <= 20; i += 1) {
      const x = 100 + i * 20;
      uncached.focus(eyeAt(x, 0, 100), i * FRAME_MS);
      cached.focus(eyeAt(x, 0, 100), i * FRAME_MS);
      expect([...cached.heldSets()].sort()).toEqual([...uncached.heldSets()].sort());
    }
    expect(endCalls).toBe(0);
    expect(sizeCalls).toBe(0);
    expect(worldCalls).toBe(0);

    // Moving a holder via moved(id) updates its tiles and matches uncached.
    uncachedSets['s3']!.world[12] = -700;
    cachedSets['s3']!.world[12] = -700;
    cached.moved('s3');
    uncached.focus(eyeAt(500, 0, 100), 1000);
    cached.focus(eyeAt(500, 0, 100), 1000);
    expect([...cached.heldSets()].sort()).toEqual([...uncached.heldSets()].sort());
    expect(worldCalls).toBe(1);

    // Changing band + endVersion refreshes cached ends.
    band = bandB;
    endVersion += 1;
    uncached.focus(eyeAt(500, 0, 100), 2000);
    cached.focus(eyeAt(500, 0, 100), 2000);
    expect([...cached.heldSets()].sort()).toEqual([...uncached.heldSets()].sort());
    expect(endCalls).toBeGreaterThan(0);

    // World removal (endOf -> null) promotes all tiled sets to whole.
    band = null;
    endVersion += 1;
    uncached.focus(eyeAt(500, 0, 100), 3000);
    cached.focus(eyeAt(500, 0, 100), 3000);
    expect(cached.counters().tiled).toBe(0);
    expect(cached.counters().whole).toBe(3);
    expect(uncached.counters().whole).toBe(3);
  });
});
