/**
 * The two tables that say where a model piece's light lies, the materials' lookup and the resolve pass's, made a part a
 * frame: a piece is read once its model's surfels are listed and not before, and then exactly as from tables made at once.
 */
import { mulberry32 } from '@thirdlight/shared';
import { buildDistanceBrickSet } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { PageWords } from './block-table';
import { SurfaceCache } from './surface-cache';
import { SURFACE_READ, SurfaceLookup, lookupSurfaceCpu, packSurfaceLookup } from './surface-cache-lookup';
import { SurfaceScene, type ModelTile } from './surface-cache-scene';
import { SurfaceResolveTable, packResolveTable, resolveHitCpu } from './surface-resolve';
import { sceneView, traceRayCpu, type V3 } from './tracer-cpu';
import { HIT_WORDS, TRACE_BRICKS, packTraceScene, worldToLocalOf } from './tracer-scene';

/** A closed box of `size` metres about the origin. */
function box(size: V3): { positions: V3[]; triangles: V3[] } {
  const positions = Array.from({ length: 8 }, (_, i) => [0, 1, 2].map((k) => (i & (1 << k) ? 0.5 : -0.5) * size[k]!) as V3);
  const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return { positions, triangles: quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as V3[]) };
}

/** A small box, a large one (thousands of surfels), a small one of another shape and a copy of the large one, in a row. */
function row(): { scene: SurfaceScene; tiles: ModelTile[]; cache: SurfaceCache } {
  const sets = ([[1, 1, 1], [4.4, 4.4, 4.4], [1.3, 0.8, 1]] as V3[]).map((s) => buildDistanceBrickSet('', [{ ...box(s), uv1: null }])!);
  const at: [string, number, V3][] = [['small', 0, [0, 1, 0]], ['large', 1, [6, 3, 0]], ['other', 2, [11, 1, 0]], ['copy', 1, [17, 3, 0]]];
  const scene = new SurfaceScene({ models: at.map(([key, i, p]) => ({ key, worldToLocal: worldToLocalOf(p, [0, Math.sin(0.2), 0, Math.cos(0.2)], [1, 1, 1]), bricks: { sets: [sets[i]!] }, version: 1 })) });
  const cache = new SurfaceCache(256 * 1024 * 1024);
  cache.update([8, 2, 4], scene.tiles, true);
  return { scene, tiles: scene.tiles as ModelTile[], cache };
}

/** Time for `n` more steps in each frame, beside the one it takes anyway. */
const time = (n: number): (() => boolean) => () => n-- > 0;

/** Points of the boxes' surfaces with their normals (rays from around), and the hits as a trace writes them. */
function looks(scene: SurfaceScene, tiles: readonly ModelTile[]): { tile: ModelTile; p: V3; n: V3; hit: Uint32Array }[] {
  const s = sceneView(packTraceScene(scene.traceSource()));
  const r = mulberry32(11);
  const out: { tile: ModelTile; p: V3; n: V3; hit: Uint32Array }[] = [];
  while (out.length < 1200) {
    const to = tiles[Math.floor(r() * tiles.length)]!;
    const c = [0, 1, 2].map((k) => (to.min[k]! + to.max[k]!) / 2);
    const o = c.map((v) => v + (r() - 0.5) * 16) as V3;
    const l = Math.hypot(...o.map((v, k) => c[k]! - v));
    const d = o.map((v, k) => (c[k]! - v) / l) as V3;
    const h = traceRayCpu(s, o, d, 0, 40);
    if (h.kind !== TRACE_BRICKS || h.t < 1e-3) continue;
    const hit = new Uint32Array(HIT_WORDS);
    new Float32Array(hit.buffer).set([h.t, ...h.normal]);
    hit.set([h.kind | (h.face << 8), h.object, h.a0, h.a1], 4);
    out.push({ tile: tiles[h.object]!, p: o.map((v, k) => v + d[k]! * h.t) as V3, n: h.normal as V3, hit });
  }
  return out;
}

describe('the light\'s tables, made a part a frame', () => {
  it('the materials\' lookup: a piece is read once its model\'s surfels are listed, then as from one made at once', () => {
    const { scene, tiles, cache } = row();
    const slotOf = (key: string): number => tiles.findIndex((t) => t.key === key) + 1;
    const whole = packSurfaceLookup(scene, cache, slotOf);
    const seen = looks(scene, tiles);
    const read = (words: Uint32Array, l: (typeof seen)[number]): ReturnType<typeof lookupSurfaceCpu> => lookupSurfaceCpu(words, SURFACE_READ.model, l.p, l.n, { slot: slotOf(l.tile.key) });
    // The sets' lists were made for `whole` and are kept with them: these are others.
    const again = row();
    const lookup = new SurfaceLookup();
    const there: number[] = [];
    let words = whole;
    for (let frame = 0; frame < 200; frame += 1) {
      let looksAtTime = 0;
      const more = time(3);
      words = lookup.pack(again.tiles, again.cache, slotOf, () => ((looksAtTime += 1), more())).words;
      // It stops where its time is out: one look for each piece at most.
      expect(looksAtTime).toBeLessThanOrEqual(3 + 1 + tiles.length);
      const listed = tiles.filter((t) => seen.some((l) => l.tile === t && read(words, l) !== null));
      expect(lookup.waiting).toBe(tiles.length - listed.length);
      there.push(listed.length);
      if (lookup.waiting === 0) break;
    }
    // Not all at once, and the large model's copy with it: one list serves both.
    expect(there.length).toBeGreaterThan(8);
    expect(there.at(-1)).toBe(4);
    expect(there).toEqual([...there].sort((a, b) => a - b));
    expect(there).toContain(0);
    for (const l of seen) expect(read(words, l)).toEqual(read(whole, l));
  });

  it('the resolve table: a hit on a piece finds its light once its model\'s surfels are there, then as from one made at once', () => {
    const { scene, tiles, cache } = row();
    const whole = packResolveTable(scene, cache).words;
    const seen = looks(scene, tiles);
    const page = new PageWords(1024);
    const table = new SurfaceResolveTable(page);
    let frames = 0;
    let part = 0;
    do {
      const more = time(2);
      table.pack(tiles, cache, (t) => tiles.indexOf(t), more);
      frames += 1;
      const { words } = page.take();
      const lit = tiles.filter((t) => seen.some((l) => l.tile === t && resolveHitCpu(words, l.hit, 0)[0] !== 0));
      expect(table.waiting).toBe(tiles.length - lit.length);
      if (lit.length > 0 && lit.length < tiles.length) part += 1;
    } while (table.waiting > 0 && frames < 200);
    expect(frames).toBeGreaterThan(8);
    expect(part).toBeGreaterThan(0);
    const { words } = page.take();
    for (const l of seen) expect(resolveHitCpu(words, l.hit, 0)).toEqual(resolveHitCpu(whole, l.hit, 0));
  });

  it('a piece that leaves while its model\'s surfels are listed holds up none that stays', () => {
    const { tiles, cache } = row();
    const lookup = new SurfaceLookup();
    const page = new PageWords(1024);
    const table = new SurfaceResolveTable(page);
    const large = tiles.filter((t) => t.key.startsWith('large'));
    lookup.pack(large, cache, () => 1, time(4));
    table.pack(large, cache, () => 0, time(4));
    expect([lookup.waiting, table.waiting]).toEqual([1, 1]);
    const small = tiles.filter((t) => t.key.startsWith('small') || t.key.startsWith('other'));
    let frames = 0;
    do {
      lookup.pack(small, cache, (key) => (key.startsWith('small') ? 1 : 2), time(4));
      table.pack(small, cache, (t) => small.indexOf(t), time(4));
      frames += 1;
    } while ((lookup.waiting > 0 || table.waiting > 0) && frames < 100);
    expect(frames).toBeLessThan(100);
  });
});
