/**
 * The shadow atlas's plan (pure): tiles never overlap and stay inside the
 * atlas, sizes follow the rank, small rank changes move nothing, a full
 * atlas leaves the lowest-ranked lights unshadowed (and the light a better
 * one displaces fades out before its tile is given away), a light out of view
 * keeps its tiles until another needs them, and a frame draws no more views
 * than its limit without starving any.
 */
import { frameArbiter, mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { ATLAS_DUE_TEXELS, ATLAS_EVICT_MARGIN, ATLAS_FADE_SECONDS, ATLAS_FADE_STEP_MAX, ATLAS_HOLD_FRAMES, ATLAS_REDRAW_SHARE, atlasViewsAFrame, FACE_TILE_MAX, FACE_TILE_MIN, QuadAllocator, ShadowAtlasPlan, shadowRank, SPOT_TILE_MAX, SPOT_TILE_MIN, tileSizeFor, type AtlasGrant, type AtlasRequest, type AtlasTile } from './shadow-atlas';

function overlaps(a: AtlasTile, b: AtlasTile): boolean {
  return a.x < b.x + b.size && b.x < a.x + a.size && a.y < b.y + b.size && b.y < a.y + a.size;
}

function expectDisjoint(tiles: readonly AtlasTile[], side: number): void {
  for (const t of tiles) {
    expect(t.x).toBeGreaterThanOrEqual(0);
    expect(t.y).toBeGreaterThanOrEqual(0);
    expect(t.x + t.size).toBeLessThanOrEqual(side);
    expect(t.y + t.size).toBeLessThanOrEqual(side);
    expect(t.x % t.size).toBe(0);
    expect(t.y % t.size).toBe(0);
  }
  for (let i = 0; i < tiles.length; i += 1) for (let j = i + 1; j < tiles.length; j += 1) expect(overlaps(tiles[i]!, tiles[j]!), `${JSON.stringify(tiles[i])} ${JSON.stringify(tiles[j])}`).toBe(false);
}

const keys = Array.from({ length: 64 }, (_, i) => ({ light: i }));
/** A light with one view (a spot), and one seen through several (a point light's six), some of them `dirty` (bits). */
const req = (i: number, rank: number, dirty = 0): AtlasRequest => ({ key: keys[i]!, rank, fade: 1, dirty });
const cube = (i: number, rank: number, dirty = 0, faces = 6): AtlasRequest => ({ ...req(i, rank, dirty), faces });
const ALL = 0b111111;

/** The views (bits) a grant draws this frame, and how many. */
const viewsOf = (g: AtlasGrant | undefined): number => (g === undefined || g.draw === null ? 0 : g.views);
const count = (bits: number): number => bits.toString(2).replaceAll('0', '').length;
const viewsDrawn = (g: ReadonlyMap<object, AtlasGrant>): number => [...g.values()].reduce((n, x) => n + count(viewsOf(x)), 0);
const texelsDrawn = (g: ReadonlyMap<object, AtlasGrant>): number => [...g.values()].reduce((n, x) => n + count(viewsOf(x)) * (x.draw?.[0]?.size ?? 0) ** 2, 0);

/** Run frames of 1/60 s until the grants settle (fades done). */
function settle(plan: ShadowAtlasPlan, requests: readonly AtlasRequest[], frames = 40): ReadonlyMap<object, AtlasGrant> {
  let g: ReadonlyMap<object, AtlasGrant> = new Map();
  for (let f = 0; f < frames; f += 1) g = plan.update(requests, 1 / 60);
  return g;
}

describe('the quadtree allocator', () => {
  it('packs power-of-two tiles without overlap, merges freed siblings, and fails only when full', () => {
    const rnd = mulberry32(7);
    const side = 2048;
    const a = new QuadAllocator(side, 128);
    const held: AtlasTile[] = [];
    for (let step = 0; step < 4000; step += 1) {
      if (held.length > 0 && rnd() < 0.45) {
        a.release(held.splice(Math.floor(rnd() * held.length), 1)[0]!);
      } else {
        const size = 128 << Math.floor(rnd() * 4);
        const t = a.alloc(size);
        if (t !== null) held.push(t);
        else expect(a.freeTexels()).toBeLessThan(side * side);
      }
      if (step % 200 === 0) expectDisjoint(held, side);
      expect(a.freeTexels() + held.reduce((s, t) => s + t.size * t.size, 0)).toBe(side * side);
    }
    for (const t of held.splice(0)) a.release(t);
    // Everything freed merges back into the whole atlas.
    expect(a.alloc(side)).toEqual({ x: 0, y: 0, size: side });
  });
});

describe('the shadow atlas plan', () => {
  it('sizes tiles by rank (largest near, never past the atlas) and fades shadows with distance', () => {
    expect(tileSizeFor(2, 4096)).toBe(SPOT_TILE_MAX);
    expect(tileSizeFor(0.5, 4096)).toBe(SPOT_TILE_MAX);
    expect(tileSizeFor(0.25, 4096)).toBe(SPOT_TILE_MAX / 2);
    expect(tileSizeFor(0.01, 4096)).toBe(SPOT_TILE_MIN);
    expect(tileSizeFor(2, 512)).toBe(512);
    const near = shadowRank(8, 4, true);
    const far = shadowRank(8, 39, true);
    expect(near.rank).toBeGreaterThan(far.rank);
    expect(near.fade).toBe(1);
    expect(far.fade).toBeGreaterThan(0);
    expect(far.fade).toBeLessThan(0.1);
    expect(shadowRank(8, 4, false).rank).toBe(0);
    expect(shadowRank(8, 41, true).rank).toBe(0);
  });

  it('gives tiles best rank first, without overlap, and draws them; a light gaining a tile fades in', () => {
    const plan = new ShadowAtlasPlan(4096);
    const requests = Array.from({ length: 20 }, (_, i) => req(i, 2 / (i + 1)));
    const first = plan.update(requests, 1 / 60);
    // New tiles: drawn (one a frame: all casters go into one that is drawn for the first time, so it counts as several), not sampled until drawn, then faded in.
    expect(viewsDrawn(first)).toBe(1);
    const g0 = first.get(keys[0]!)!;
    expect(g0.draw).not.toBeNull();
    expect(g0.intensity).toBeGreaterThan(0);
    expect(g0.intensity).toBeLessThan(0.2);
    const g = settle(plan, requests);
    const tiles = [...g.values()].map((x) => x.tiles?.[0] ?? null).filter((t): t is AtlasTile => t !== null);
    expect(tiles.length).toBe(20);
    expectDisjoint(tiles, 4096);
    expect(g.get(keys[0]!)!.tiles![0]!.size).toBe(SPOT_TILE_MAX);
    expect(g.get(keys[19]!)!.tiles![0]!.size).toBeLessThan(SPOT_TILE_MAX);
    expect(g.get(keys[0]!)!.intensity).toBe(1);
    // Settled and clean: nothing is drawn again.
    expect([...plan.update(requests, 1 / 60).values()].every((x) => x.draw === null)).toBe(true);
    // A dirty light's tile only.
    const dirty = plan.update(requests.map((r, i) => (i === 3 ? { ...r, dirty: 1 } : r)), 1 / 60);
    expect([...dirty.entries()].filter(([, x]) => x.draw !== null).map(([k]) => k)).toEqual([keys[3]]);
  });

  it('fades a new tile in over frames after a long pause (a host drawing on demand), and says so until done', () => {
    const plan = new ShadowAtlasPlan(4096);
    plan.update([req(0, 1)], 1 / 60);
    settle(plan, [req(0, 1)]);
    // The next frame comes a second later (nothing moved meanwhile, or a precompile skipped frames) with new lights.
    const requests = [req(0, 1), req(1, 0.8), req(2, 0.6)];
    const late = plan.update(requests, 1);
    expect(late.get(keys[1]!)!.draw).not.toBeNull();
    expect(late.get(keys[1]!)!.intensity).toBeCloseTo(ATLAS_FADE_STEP_MAX / ATLAS_FADE_SECONDS, 5);
    expect(plan.moving()).toBe(true);
    let frames = 1;
    while (plan.moving() && frames < 100) {
      plan.update(requests, 1);
      frames += 1;
    }
    // (The second of them is drawn in the frame after the first's.)
    expect(frames).toBe(1 + Math.ceil(ATLAS_FADE_SECONDS / ATLAS_FADE_STEP_MAX));
    // The frame that settles it draws nothing: a host's last frame says the atlas is still.
    expect(plan.diagnostics()).toMatchObject({ tiled: 3, waiting: 0, drawn: 0 });
    expect(plan.update(requests, 1).get(keys[2]!)!.intensity).toBe(1);
  });

  it('keeps a tile size through small rank changes, and changes it after the hold, sampling the old tile until the new one is drawn', () => {
    const plan = new ShadowAtlasPlan(4096);
    settle(plan, [req(0, 1)]);
    const before = plan.update([req(0, 1)], 1 / 60).get(keys[0]!)!.tiles![0]!;
    expect(before.size).toBe(SPOT_TILE_MAX);
    // Asking for a quarter of the size, one frame in two: never held long enough.
    for (let f = 0; f < 3 * ATLAS_HOLD_FRAMES; f += 1) expect(plan.update([req(0, f % 2 === 0 ? 0.1 : 1)], 1 / 60).get(keys[0]!)!.tiles?.[0]).toEqual(before);
    // Asking for it steadily: after the hold, the smaller tile, drawn the frame it is taken (no frame unshadowed).
    let after: AtlasGrant | undefined;
    for (let f = 0; f < ATLAS_HOLD_FRAMES + 1; f += 1) {
      after = plan.update([req(0, 0.1)], 1 / 60).get(keys[0]!)!;
      expect(after.tiles).not.toBeNull();
      expect(after.intensity).toBe(1);
    }
    expect(after!.tiles![0]!.size).toBe(tileSizeFor(0.1, 4096));
  });

  it('asks a host drawing on demand for the frames a resize waits for, and not for one that found no room', () => {
    const plan = new ShadowAtlasPlan(4096);
    settle(plan, [req(0, 0.1)]);
    expect(plan.moving()).toBe(false);
    // The view comes closer in one step (one frame): the light asks for a larger tile, and the frames come until it has it.
    let frames = 0;
    do {
      plan.update([req(0, 1)], 1 / 60);
      frames += 1;
    } while (plan.moving() && frames < 100);
    expect(frames).toBe(ATLAS_HOLD_FRAMES);
    expect(plan.update([req(0, 1)], 1 / 60).get(keys[0]!)!.tiles![0]!.size).toBe(SPOT_TILE_MAX);
    // Four lights fill a 1,024 atlas with 512 tiles; one asks for the whole atlas: after the hold it finds no room,
    // keeps its tile, and the view stops drawing.
    const full = new ShadowAtlasPlan(1024);
    const four = [0, 1, 2, 3].map((i) => req(i, 0.2));
    settle(full, four);
    expect([...full.update(four, 1 / 60).values()].map((g) => g.tiles?.[0]?.size)).toEqual([512, 512, 512, 512]);
    const asks = [...four.slice(0, 3), req(3, 1)];
    let more = 0;
    do {
      full.update(asks, 1 / 60);
      more += 1;
    } while (full.moving() && more < 200);
    expect(more).toBe(ATLAS_HOLD_FRAMES);
    expect(full.update(asks, 1 / 60).get(keys[3]!)!.tiles![0]!.size).toBe(512);
    expect(full.moving()).toBe(false);
  });

  it('leaves the lowest-ranked lights unshadowed when the atlas is full, and a displaced light fades out before its tile is given away', () => {
    const plan = new ShadowAtlasPlan(512);
    // A 512 atlas: the best light takes it whole; the second waits, unshadowed.
    let g = settle(plan, [req(0, 2), req(1, 1)]);
    expect(g.get(keys[0]!)!.tiles?.[0]).toEqual({ x: 0, y: 0, size: 512 });
    expect(g.get(keys[1]!)!.tiles).toBeNull();
    expect(g.get(keys[1]!)!.intensity).toBe(0);
    expect(plan.diagnostics()).toMatchObject({ side: 512, lights: 2, tiled: 1, waiting: 1 });
    // The second light comes nearer and outranks the first: the first fades out over the fade time, keeping its
    // tile (still drawn) meanwhile; then the second takes it.
    const fadeFrames = Math.ceil(ATLAS_FADE_SECONDS * 60);
    const firstIntensity: number[] = [];
    for (let f = 0; f < fadeFrames + 4; f += 1) {
      g = plan.update([req(0, 1), req(1, 2)], 1 / 60);
      firstIntensity.push(g.get(keys[0]!)!.intensity);
      // Never both sampling one tile.
      const a = g.get(keys[0]!)!.tiles?.[0];
      const b = g.get(keys[1]!)!.tiles?.[0];
      if (a !== undefined && b !== undefined) expect(overlaps(a, b)).toBe(false);
    }
    for (let i = 1; i < firstIntensity.length; i += 1) expect(firstIntensity[i]!).toBeLessThanOrEqual(firstIntensity[i - 1]!);
    // A host drawing on demand is asked for every frame of it, up to the one where the waiting light takes the tile.
    expect(plan.moving()).toBe(true);
    expect(firstIntensity[0]!).toBeGreaterThan(0.9);
    expect(firstIntensity.at(-1)).toBe(0);
    g = settle(plan, [req(0, 1), req(1, 2)]);
    expect(g.get(keys[1]!)!.tiles?.[0]).toEqual({ x: 0, y: 0, size: 512 });
    expect(g.get(keys[1]!)!.intensity).toBe(1);
    expect(g.get(keys[0]!)!.tiles).toBeNull();
  });

  it('gives a light with faces all of them or none, one size, inside the face sizes, beside spots', () => {
    const plan = new ShadowAtlasPlan(2048);
    let g = settle(plan, [req(0, 1), cube(1, 1), cube(2, 0.05, 0, 5)]);
    const spot = g.get(keys[0]!)!.tiles!;
    const point = g.get(keys[1]!)!.tiles!;
    const area = g.get(keys[2]!)!.tiles!;
    expect(spot.length).toBe(1);
    expect(point.length).toBe(6);
    expect(area.length).toBe(5);
    expect(new Set(point.map((t) => t.size))).toEqual(new Set([FACE_TILE_MAX]));
    expect(area[0]!.size).toBeGreaterThanOrEqual(FACE_TILE_MIN);
    expect(area[0]!.size).toBeLessThan(FACE_TILE_MAX);
    expectDisjoint([...spot, ...point, ...area], 2048);
    // A full atlas: a 512 atlas holds one point light's six 64–128 faces, not a second's; that one waits whole.
    const small = new ShadowAtlasPlan(512);
    g = settle(small, [cube(0, 1), cube(1, 0.9)]);
    const first = g.get(keys[0]!)!.tiles;
    expect(first?.length).toBe(6);
    expectDisjoint(first!, 512);
    const second = g.get(keys[1]!)!.tiles;
    expect(second === null || second.length === 6).toBe(true);
    expect(small.diagnostics().used).toBeLessThanOrEqual(1);
  });

  it('keeps a full atlas\'s holder against a light of about its rank, and gives way to one clearly better', () => {
    const plan = new ShadowAtlasPlan(512);
    settle(plan, [req(0, 1), req(1, 0.5)]);
    // Ranks within the margin, the newcomer just ahead: the holder keeps its tile for good.
    const close = [req(0, 1), req(1, 1 * ATLAS_EVICT_MARGIN * 0.99)];
    const g = settle(plan, close, 120);
    expect(g.get(keys[0]!)!.tiles?.[0]).toEqual({ x: 0, y: 0, size: 512 });
    expect(g.get(keys[1]!)!.tiles).toBeNull();
    // Past the margin: it fades out and the better light takes the tile.
    const clear = [req(0, 1), req(1, 1 * ATLAS_EVICT_MARGIN * 1.01)];
    const h = settle(plan, clear, 60);
    expect(h.get(keys[1]!)!.tiles?.[0]).toEqual({ x: 0, y: 0, size: 512 });
    expect(h.get(keys[0]!)!.tiles).toBeNull();
  });

  it('keeps the tiles of a light out of view, and draws in them only what changed meanwhile when it is seen again', () => {
    const plan = new ShadowAtlasPlan(2048);
    const seen = [req(0, 1), cube(1, 0.6)];
    const before = settle(plan, seen).get(keys[1]!)!.tiles;
    // The view turns away for a second: the light is unlit and unshadowed, its tiles stay; something moves in one view.
    for (let f = 0; f < 60; f += 1) expect(plan.update([req(0, 1), cube(1, 0, f === 30 ? 0b100 : 0)], 1 / 60).get(keys[1]!)).toBeUndefined();
    expect(plan.diagnostics()).toMatchObject({ tiled: 1, unseen: 1, drawn: 0 });
    expect(plan.moving(), 'a still view ends though a light out of it has something to draw').toBe(false);
    const back = plan.update(seen, 1 / 60).get(keys[1]!)!;
    // At once, at its full strength, from the tiles it had: one view drawn, not six.
    expect(back.tiles).toEqual(before);
    expect(back.intensity).toBe(1);
    expect(viewsOf(back)).toBe(0b100);
    // One that moved while it was out of view has nothing worth keeping: new tiles, faded in.
    plan.update([req(0, 1), { ...cube(1, 0), moved: true }], 1 / 60);
    expect(plan.diagnostics().unseen).toBe(0);
    expect(plan.update(seen, 1 / 60).get(keys[1]!)!.intensity).toBeLessThan(0.2);
  });

  it('takes the room a light in view asks for from the lights out of view, the one unseen the longest first', () => {
    // A 1,024 atlas: four 512 tiles, all held.
    const plan = new ShadowAtlasPlan(1024);
    const four = (unseen: readonly number[]): AtlasRequest[] => [0, 1, 2, 3].map((i) => req(i, unseen.includes(i) ? 0 : 0.2));
    settle(plan, four([]));
    plan.update(four([2]), 1 / 60);
    plan.update(four([2, 1]), 1 / 60);
    // A new light has a tile at once, at the size it asks for (nobody fades out for it), in the place of light 2's.
    const g = plan.update([...four([2, 1]), req(4, 0.2)], 1 / 60);
    expect(g.get(keys[4]!)!.draw?.[0]?.size).toBe(512);
    expect(plan.holds(keys[2]!)).toBe(false);
    expect(plan.holds(keys[1]!)).toBe(true);
    // Light 2 comes back and takes light 1's; light 1 comes back to a full atlas, and one in view does not give way to its like.
    plan.update([...four([1]), req(4, 0.2)], 1 / 60);
    expect(plan.holds(keys[1]!)).toBe(false);
    const full = settle(plan, [...four([]), req(4, 0.2)]);
    expect([...full.entries()].filter(([, x]) => x.tiles === null).map(([k]) => k)).toEqual([keys[1]]);
  });

  it('draws no more views a frame than its limit, however many lights are dirty, and every view within its turn', () => {
    const views = (hz: number | null): number[] => [512, 1024, 2048, 4096, 8192].map((side) => atlasViewsAFrame(side, hz === null ? null : 1000 / hz));
    expect(views(null)).toEqual([2, 2, 2, 3, 4]);
    expect(views(30)).toEqual(views(null));
    expect(views(60)).toEqual(views(null));
    // As many a second on a faster display, not as many a frame.
    expect(views(90)).toEqual([2, 2, 2, 2, 3]);
    expect(views(120)).toEqual([2, 2, 2, 2, 2]);
    for (const side of [512, 1024, 2048, 4096, 8192]) {
      const plan = new ShadowAtlasPlan(side);
      const limit = atlasViewsAFrame(side);
      // Spots and point lights, all in the atlas: something moves in every view of every one of them, every frame.
      const lights = Array.from({ length: 12 }, (_, i) => (i % 3 === 2 ? cube(i, 0.1 / (i + 1), ALL) : req(i, 0.1 / (i + 1), 1)));
      const held = settle(plan, lights, 120);
      const views = [...held.values()].reduce((n, g) => n + (g.tiles?.length ?? 0), 0);
      expect(views).toBeGreaterThan(limit);
      const drawnAt = new Map<string, number>();
      let longest = 0;
      let reported = 0;
      const frames = 240;
      for (let f = 0; f < frames; f += 1) {
        const g = plan.update(lights, 1 / 60);
        expect(viewsDrawn(g)).toBe(limit);
        expect(texelsDrawn(g)).toBeLessThanOrEqual(side * side * ATLAS_REDRAW_SHARE);
        expect(plan.diagnostics()).toMatchObject({ drawn: viewsDrawn(g), drawnTexels: texelsDrawn(g) });
        reported = Math.max(reported, plan.diagnostics().longestWait);
        for (const [key, x] of g) {
          for (let v = 0; v < (x.tiles?.length ?? 0); v += 1) {
            const name = `${(key as { light: number }).light}/${v}`;
            if ((viewsOf(x) & (1 << v)) !== 0) drawnAt.set(name, f);
            if (f >= views) longest = Math.max(longest, f - (drawnAt.get(name) ?? -1));
          }
        }
      }
      // All far from the eye and as wrong as each other: they take turns.
      expect(drawnAt.size).toBe(views);
      const round = Math.ceil(views / limit) + 1;
      expect(reported, `${side}: the longest a light waited`).toBeLessThanOrEqual(round);
      expect(longest, `${side}: the longest a view waited`).toBeLessThanOrEqual(round);
    }
  });

  it('draws no more views in a frame that comes late: as many as fit what a frame is to take', () => {
    const plan = new ShadowAtlasPlan(8192);
    const lights = Array.from({ length: 12 }, (_, i) => req(i, 0.1 / (i + 1), 1));
    settle(plan, lights, 120);
    const drawn = (ms: number, aimMs: number | null): number => {
      frameArbiter.setInterval(ms, aimMs);
      return viewsDrawn(plan.update(lights, ms / 1000));
    };
    try {
      expect(drawn(1000 / 60, null)).toBe(4);
      expect(drawn(1000 / 120, null)).toBe(2);
      // A page that is to draw 120 a second and only gets to 70.
      expect(drawn(1000 / 70, 1000 / 120)).toBe(2);
    } finally {
      frameArbiter.setInterval(null);
    }
  });

  it('draws a view once what moved in it can be a texel of its tile from where the tile shows it, and not before', () => {
    const plan = new ShadowAtlasPlan(4096);
    const near = cube(0, 1);
    const far = cube(1, 0.1);
    settle(plan, [near, far], 80);
    const sizes = [near, far].map((r) => plan.update([near, far], 1 / 60).get(r.key)!.tiles![0]!.size);
    expect(sizes).toEqual([FACE_TILE_MAX, FACE_TILE_MAX / 4]);
    // A curtain sways in one view of each: a quarter of a texel of the near one's tile a frame, a sixteenth of the far one's.
    const step = (2 * ATLAS_DUE_TEXELS) / FACE_TILE_MAX / 4;
    const sway = [0, step, 0, 0, 0, 0];
    const drawn = [0, 0];
    for (let f = 0; f < 64; f += 1) {
      const g = plan.update([near, far].map((r) => ({ ...r, strayed: sway, moving: 0b10 })), 1 / 60);
      [near, far].forEach((r, i) => {
        const views = viewsOf(g.get(r.key));
        expect([0, 0b10]).toContain(views);
        drawn[i]! += count(views);
      });
    }
    expect(drawn).toEqual([16, 4]);
    // It comes to rest before it went as far again: the tiles show it well enough, and a still view stops drawing.
    const rest = plan.update([near, far].map((r) => ({ ...r, strayed: sway, moving: 0b10 })), 1 / 60);
    expect(viewsDrawn(rest)).toBe(0);
    expect(plan.moving()).toBe(false);
  });

  it('gives the views their turns by how wrong they are on screen, and leaves none waiting, a newcomer neither', () => {
    // Far more is due than two views a frame.
    const plan = new ShadowAtlasPlan(2048);
    const step = 0.02;
    /** Runners in every view of a near lamp and of two far ones, a curtain that sways in the first view of a second near one. */
    const lamps: { r: AtlasRequest; strayed: number[] }[] = [
      { r: cube(0, 1), strayed: Array(6).fill(step) },
      { r: req(1, 0.9), strayed: [step / 4] },
      { r: cube(2, 0.2), strayed: Array(6).fill(step) },
      { r: cube(3, 0.05), strayed: Array(6).fill(step) },
    ];
    settle(plan, lamps.map((l) => l.r), 120);
    const drawnAt = lamps.map((l) => l.strayed.map(() => 0));
    const longest = lamps.map(() => 0);
    const turns = lamps.map(() => 0);
    let newcomerShown = -1;
    const frames = 600;
    for (let f = 1; f <= frames; f += 1) {
      const g = plan.update([...lamps.map((l) => ({ ...l.r, strayed: l.strayed, moving: ALL })), ...(f >= 300 ? [req(4, 0.3)] : [])], 1 / 60);
      // (The newcomer's only view is drawn for the first time, which is a frame's work.)
      expect(viewsDrawn(g)).toBe(viewsOf(g.get(keys[4]!)) !== 0 && newcomerShown < 0 ? 1 : atlasViewsAFrame(2048));
      lamps.forEach((l, i) => {
        for (let v = 0; v < l.strayed.length; v += 1) {
          if ((viewsOf(g.get(l.r.key)) & (1 << v)) === 0) continue;
          longest[i] = Math.max(longest[i]!, f - drawnAt[i]![v]!);
          turns[i]! += 1 / l.strayed.length;
          drawnAt[i]![v] = f;
        }
      });
      if (newcomerShown < 0 && (g.get(keys[4]!)?.intensity ?? 0) > 0) newcomerShown = f;
    }
    // The near lamp's runners the most often, about twice as often as the far one's and the slow curtain; the farthest too.
    expect(turns[0]!).toBeGreaterThan(1.6 * turns[1]!);
    expect(turns[0]!).toBeGreaterThan(1.6 * turns[2]!);
    expect(turns[2]!).toBeGreaterThan(turns[3]!);
    expect(Math.max(...longest)).toBeLessThanOrEqual(30);
    expect(newcomerShown).toBeGreaterThanOrEqual(300);
    expect(newcomerShown).toBeLessThanOrEqual(310);
  });

  it('draws the views of one light together where two lights\' are about as due, and those of both in the end', () => {
    const plan = new ShadowAtlasPlan(8192);
    const lamps = [cube(0, 0.9), cube(1, 0.8), cube(2, 0.7)];
    settle(plan, lamps, 120);
    const strayed = Array(6).fill(0.03) as number[];
    const drawn = lamps.map(() => 0);
    let lights = 0;
    const frames = 90;
    for (let f = 0; f < frames; f += 1) {
      const g = plan.update(lamps.map((r) => ({ ...r, strayed, moving: ALL })), 1 / 60);
      const views = lamps.map((r) => viewsOf(g.get(r.key)));
      expect(viewsDrawn(g)).toBe(atlasViewsAFrame(8192));
      views.forEach((v, i) => { for (let b = v; b !== 0; b &= b - 1) drawn[i]! += 1; });
      lights += views.filter((v) => v !== 0).length;
    }
    // Four views a frame are mostly one light's or two's, and each light has its share of them.
    expect(lights / frames).toBeLessThan(1.8);
    for (const n of drawn) expect(n).toBeGreaterThan((frames * atlasViewsAFrame(8192)) / 3 * 0.75);
  });

  it('draws a view whose casters are all drawn anew beside fewer others, so no frame draws much more than the next', () => {
    const plan = new ShadowAtlasPlan(8192);
    const lamps = [cube(0, 1), cube(1, 0.8)];
    settle(plan, lamps, 80);
    // Something moves in every view of both; a wall falls beside the second.
    const moves = lamps.map((r) => ({ ...r, strayed: Array(6).fill(0.02), moving: ALL }));
    for (let f = 0; f < 12; f += 1) expect(viewsDrawn(plan.update(moves, 1 / 60))).toBe(4);
    const wall = [moves[0]!, { ...moves[1]!, dirty: 0b11, anew: 0b11 }];
    const seen: number[] = [];
    let anew = 0b11;
    for (let f = 0; f < 12; f += 1) {
      const g = plan.update(f === 0 ? wall : [moves[0]!, { ...moves[1]!, anew }], 1 / 60);
      const walls = count(viewsOf(g.get(keys[1]!)) & anew);
      expect(viewsDrawn(g)).toBe(walls > 0 ? 2 : 4);
      anew &= ~viewsOf(g.get(keys[1]!));
      seen.push(walls);
    }
    expect(Math.max(...seen)).toBe(1);
    expect(anew).toBe(0);
  });

  it('draws only the views told dirty, once more when what moved there has left, and none of a light nothing changed for', () => {
    const plan = new ShadowAtlasPlan(4096);
    settle(plan, [cube(0, 1), cube(1, 0.8)]);
    const frame = (dirty: number, moving: number): number => {
      const g = plan.update([cube(0, 1), { ...cube(1, 0.8, dirty), moving }], 1 / 60);
      expect(viewsOf(g.get(keys[0]!))).toBe(0);
      return viewsOf(g.get(keys[1]!));
    };
    expect(frame(0b10, 0b10)).toBe(0b10);
    // It stands there: nothing to draw.
    expect(frame(0, 0b10)).toBe(0);
    // It walks on into the next view: that one, and the one it left, which still showed it.
    expect(frame(0b100, 0b100)).toBe(0b110);
    expect(frame(0, 0b100)).toBe(0);
    // It is gone.
    expect(frame(0, 0)).toBe(0b100);
    expect(frame(0, 0)).toBe(0);
  });

  it('draws a new light\'s views over several frames and samples them once all are there; a resized one keeps its old tiles until then', () => {
    const plan = new ShadowAtlasPlan(1024);
    let drawn = 0;
    let frames = 0;
    for (; drawn !== ALL; frames += 1) {
      const g = plan.update([cube(0, 0.1)], 1 / 60).get(keys[0]!)!;
      expect(count(g.views)).toBe(1);
      drawn |= g.views;
      expect(g.tiles !== null).toBe(drawn === ALL);
    }
    expect(frames).toBe(6);
    settle(plan, [cube(0, 0.1)]);
    const old = plan.update([cube(0, 0.1)], 1 / 60).get(keys[0]!)!.tiles!;
    // Nearer: larger tiles after the hold. Every frame shows the light with six tiles that were all drawn.
    drawn = 0;
    for (let f = 0; f < ATLAS_HOLD_FRAMES + 8; f += 1) {
      const g = plan.update([cube(0, 0.25)], 1 / 60).get(keys[0]!)!;
      drawn |= g.views;
      expect(g.intensity).toBe(1);
      expect(g.tiles![0]!.size).toBe(drawn === ALL ? old[0]!.size * 2 : old[0]!.size);
    }
    expect(drawn).toBe(ALL);
  });

  it('draws the views of a light that moved together, and says it is not in place until then', () => {
    const plan = new ShadowAtlasPlan(4096);
    const best = req(0, 1, 1);
    settle(plan, [best, cube(1, 0.5)]);
    const moved = { ...cube(1, 0.5), moved: true };
    // A frame draws three views: six at once are more, so it goes when two frames had room for them, before the rest.
    const first = plan.update([best, moved], 1 / 60).get(keys[1]!)!;
    expect(viewsOf(first)).toBe(0);
    expect(first.inPlace).toBe(false);
    expect(first.tiles).not.toBeNull();
    const second = plan.update([best, cube(1, 0.5)], 1 / 60).get(keys[1]!)!;
    expect(viewsOf(second)).toBe(ALL);
    expect(second.inPlace).toBe(true);
    // One carried about (it moves every frame): all its views every second frame, never a part of them.
    for (let f = 0; f < 20; f += 1) {
      const g = plan.update([best, moved], 1 / 60).get(keys[1]!)!;
      expect(viewsOf(g)).toBe(f % 2 === 1 ? ALL : 0);
      expect(g.inPlace).toBe(f % 2 === 1);
    }
    // The light largest on screen is drawn where it is every frame.
    for (let f = 0; f < 5; f += 1) expect(viewsOf(plan.update([{ ...cube(1, 2), moved: true }, best], 1 / 60).get(keys[1]!))).toBe(ALL);
  });

  it('draws nothing more once nothing moves, and tells a host drawing on demand when that is', () => {
    const plan = new ShadowAtlasPlan(2048);
    const lights = [req(0, 1), cube(1, 0.5), cube(2, 0.1), req(3, 0.2)];
    settle(plan, lights, 80);
    expect(plan.diagnostics()).toMatchObject({ tiled: 4, drawn: 0 });
    // Every view dirty in one frame (a change anywhere): the frames it asks for draw each view once.
    plan.update(lights.map((r) => ({ ...r, dirty: ALL })), 1 / 60);
    let views = plan.diagnostics().drawn;
    let frames = 1;
    while (plan.moving() && frames < 100) {
      plan.update(lights, 1 / 60);
      views += plan.diagnostics().drawn;
      frames += 1;
    }
    expect(views).toBe(14);
    expect(frames).toBe(Math.ceil(14 / atlasViewsAFrame(2048)));
  });
});
