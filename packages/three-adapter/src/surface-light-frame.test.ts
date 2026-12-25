/**
 * What one frame of the live light takes on (`surface-light-frame.ts`): as
 * many of the planned texels as its rays and the page's time allow, the rest
 * left for the next frames; and the points those texels are lit at
 * (`surface-texels.ts`), the same made in parts as at once.
 */
import { describe, expect, it } from 'vitest';
import { buildDistanceBrickSet } from '@thirdlight/project-model';

import { SurfaceCache } from './surface-cache';
import { SURFACE_CHART_BORDER, areaTexels } from './surface-cache-atlas';
import type { SurfaceCacheHost } from './surface-cache-host';
import { SurfaceScene, type ModelTile } from './surface-cache-scene';
import type { CacheLight } from './surface-changes';
import { lightFrameOf, sliceRays, type LightFrameRoom } from './surface-light-frame';
import { SurfaceRelight, cutSlices, type RelightSlice } from './surface-relight';
import { SURFEL_LIFT_VOXELS, TEXEL_POINT_FLOATS, tileTexelPoints, type TileTexels } from './surface-texels';
import type { V3 } from './tracer-cpu';
import { worldToLocalOf } from './tracer-scene';

/** A box of `size` metres on the ground, with a UV1 that lays its six faces side by side over a part of the square, or none. */
function box(size: V3, unwrapped: boolean): { positions: V3[]; triangles: V3[]; uv1: number[] | null } {
  const positions: V3[] = [];
  const triangles: V3[] = [];
  const uv1: number[] = [];
  for (let axis = 0; axis < 3; axis += 1) for (const side of [0, 1]) {
    const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
    const first = positions.length;
    const slot = axis * 2 + side;
    for (const [i, j] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
      const p: V3 = [0, 0, 0];
      p[axis] = side * size[axis]!;
      p[a] = i * size[a]!;
      p[b] = j * size[b]!;
      positions.push(p);
      uv1.push((slot % 3 + 0.05 + i * 0.9) * 0.2, (Math.floor(slot / 3) + 0.05 + j * 0.9) * 0.35);
    }
    const [x, y, z, w] = [first, first + 1, first + 2, first + 3];
    triangles.push(...(side === 1 ? [[x, y, z], [x, z, w]] : [[x, z, y], [x, w, z]]) as V3[]);
  }
  return { positions, triangles, uv1: unwrapped ? uv1 : null };
}

/** Props with surfels and with an unwrap, near and far (so at several levels), all resident. */
function props(): { tiles: ModelTile[]; texelsOf: (key: string) => TileTexels | null; cache: SurfaceCache } {
  const surfels = buildDistanceBrickSet('', [box([1.2, 0.8, 1], false)])!;
  const unwrapped = buildDistanceBrickSet('', [box([1.4, 0.9, 1.1], true)])!;
  const scene = new SurfaceScene({
    models: Array.from({ length: 24 }, (_, i) => ({ key: `p${i}`, worldToLocal: worldToLocalOf([i * 5, 0, 2], [0, Math.sin(i), 0, Math.cos(i)], [1 + (i % 3) * 0.4, 1, 1.2]), bricks: { sets: [i % 2 === 0 ? surfels : unwrapped] }, version: 1 })),
  });
  const cache = new SurfaceCache(64 * 1024 * 1024);
  const tiles = scene.tiles as ModelTile[];
  cache.update([0, 1, 0], tiles, true);
  const by = new Map(tiles.map((t) => [t.key, t]));
  const texelsOf = (key: string): TileTexels | null => {
    const r = cache.residentOf(key);
    const tile = by.get(key);
    return r === null || tile === undefined ? null : { tile, level: r.level, packing: r.packing, charts: r.charts, blocks: r.blocks };
  };
  return { tiles, texelsOf, cache };
}

/** All a tile's texels' points, made at once. */
function pointsOf(src: TileTexels, texels: number): Float32Array {
  const out = new Float32Array(texels * TEXEL_POINT_FLOATS);
  tileTexelPoints(src, 0, texels, out, 0);
  return out;
}

const LAMPS: CacheLight[] = [10, 40, 42].map((x, i) => ({ id: `l${i}`, kind: 'point', on: true, position: [x, 3, 0], direction: [0, -1, 0], color: [20, 20, 20], range: 12, cone: 0, penumbra: 0 }));
const SUN: CacheLight = { id: 'sun', kind: 'directional', on: true, position: [0, 0, 0], direction: [0.6, 0.8, 0], color: [2, 2, 2], range: 0, cone: 0, penumbra: 0 };

describe('the live light\'s frame', () => {
  it('takes what its rays or the page\'s time allow, nearest first, and the next frames the rest: every texel once, at the point it has when all are lit at once', () => {
    const { tiles, texelsOf, cache } = props();
    const relight = new SurfaceRelight(1, true);
    for (const t of tiles) relight.add({ key: t.key, ...cache.residentUnit(t.key)! });
    const total = tiles.reduce((n, t) => n + cache.residentUnit(t.key)!.texels, 0);
    const want = new Map(tiles.map((t) => [t.key, pointsOf(texelsOf(t.key)!, cache.residentUnit(t.key)!.texels)]));
    const lit = new Map(tiles.map((t) => [t.key, new Uint8Array(cache.residentUnit(t.key)!.texels)]));
    let planned: readonly RelightSlice[] = [];
    const host = { slicesThisFrame: () => planned, texelsOf } as unknown as SurfaceCacheHost;
    /** Looks at the time a frame has, one after another; and its rays. */
    const rooms: (() => LightFrameRoom)[] = [
      () => ({ rays: 9000 }),
      () => ({ more: () => false }),
      () => {
        let left = 2;
        return { rays: 200_000, more: () => left-- > 0 };
      },
      // Not even one texel's: a frame lights that one all the same.
      () => ({ rays: 1 }),
    ];
    let points: Float32Array<ArrayBuffer> | null = null;
    let frames = 0;
    let done = 0;
    for (; done < total && frames < 500; frames += 1) {
      planned = relight.plan([0, 1, 0], frames * 16);
      const room = rooms[frames % rooms.length]!();
      const f = lightFrameOf(host, [...LAMPS, SUN], points, 1, undefined, room);
      points = f.points;
      const texels = f.slices.reduce((n, s) => n + s.texels, 0);
      const rays = f.slices.reduce((n, s) => n + s.texels * sliceRays(f, s), 0);
      expect(texels).toBeGreaterThan(0);
      if (frames % rooms.length === 3) expect(texels).toBe(1);
      else if (room.rays !== undefined) expect(rays).toBeLessThanOrEqual(room.rays);
      if (frames % rooms.length === 1) expect(texels).toBeLessThanOrEqual(1024);
      if (frames % rooms.length === 2) expect(texels).toBeLessThanOrEqual(3 * 1024);
      const { slices, left } = cutSlices(planned, texels);
      relight.giveBack(left);
      let at = 0;
      const wrong: string[] = [];
      slices.forEach(({ unit, from, to }, k) => {
        expect(f.slices[k]!.texels).toBe(to - from);
        for (let i = from; i < to; i += 1, at += 1) {
          lit.get(unit.key)![i]! += 1;
          for (let c = 0; c < TEXEL_POINT_FLOATS; c += 1) if (f.points[at * TEXEL_POINT_FLOATS + c] !== want.get(unit.key)![i * TEXEL_POINT_FLOATS + c]) wrong.push(`${unit.key} ${i}`);
        }
      });
      expect(wrong).toEqual([]);
      done += texels;
    }
    expect(done).toBe(total);
    expect(frames).toBeGreaterThan(8);
    for (const [key, times] of lit) expect(times.every((n) => n === 1), key).toBe(true);
    expect(relight.plan([0, 1, 0], frames * 16)).toEqual([]);
  });

  it('a tile that left since the plan has no points: its texels are passed over, those after it lit', () => {
    const { tiles, texelsOf, cache } = props();
    const units = [tiles[3]!, tiles[4]!].map((t) => ({ key: t.key, ...cache.residentUnit(t.key)! }));
    const host = { slicesThisFrame: () => units.map((unit) => ({ unit, from: 0, to: 40 })), texelsOf: (key: string) => (key === tiles[3]!.key ? null : texelsOf(key)) } as unknown as SurfaceCacheHost;
    // What the last frame left in the buffer is not taken for a place.
    const f = lightFrameOf(host, [SUN], new Float32Array(4096).fill(7));
    expect(f.slices.map((s) => s.texels)).toEqual([40, 40]);
    expect(f.points.subarray(0, 40 * TEXEL_POINT_FLOATS).every((v) => v === 0)).toBe(true);
    expect([...f.points.subarray(40 * TEXEL_POINT_FLOATS, 80 * TEXEL_POINT_FLOATS)]).toEqual([...pointsOf(texelsOf(tiles[4]!.key)!, 40)]);
  });

  it('a texel of an unwrap stands at the surfel nearest it there, as a search over every surfel finds, and nowhere where none is near', () => {
    const { tiles, texelsOf, cache } = props();
    const seen = new Set<number>();
    let off = 0;
    for (const tile of tiles) {
      const src = texelsOf(tile.key)!;
      const chart = src.charts[0]!;
      if (chart.kind !== 'area' || seen.has(src.level)) continue;
      seen.add(src.level);
      const s = tile.set.surfels!;
      const uv = s.uv1!;
      const side = areaTexels(chart.w, src.level);
      const place = src.packing.places[0]!;
      const got = pointsOf(src, cache.residentUnit(tile.key)!.texels);
      // Within two texels, or three spacings of the surfels over the unwrap.
      const reach = Math.max(2 / side, (3 * s.spacing) / Math.sqrt(s.area));
      const w = tile.worldToLocal;
      const wrong: number[] = [];
      for (let i = 0; i < place.w * place.h; i += 1) {
        const inside = (v: number): number => Math.min(side - 1, Math.max(0, v - SURFACE_CHART_BORDER));
        const u = (inside(i % place.w) + 0.5) / side;
        const v = (inside(Math.floor(i / place.w)) + 0.5) / side;
        let best = Infinity;
        for (let k = 0; k < s.levels[0]!; k += 1) best = Math.min(best, Math.hypot(uv[k * 2]! - u, uv[k * 2 + 1]! - v));
        const p = got.subarray(i * TEXEL_POINT_FLOATS, (i + 1) * TEXEL_POINT_FLOATS);
        const none = p[3] === 0 && p[4] === 0 && p[5] === 0;
        if (best >= reach) {
          off += 1;
          if (!none) wrong.push(i);
          continue;
        }
        // The point in the model, back on the surface it was lifted off: one of the surfels as near as the nearest.
        const l = [0, 1, 2].map((r) => w[r * 4]! * p[0]! + w[r * 4 + 1]! * p[1]! + w[r * 4 + 2]! * p[2]! + w[r * 4 + 3]!);
        let found = false;
        for (let k = 0; k < s.levels[0]! && !found; k += 1) {
          if (Math.hypot(uv[k * 2]! - u, uv[k * 2 + 1]! - v) > best + 1e-6) continue;
          found = [0, 1, 2].every((c) => Math.abs(s.positions[k * 3 + c]! + s.normals[k * 3 + c]! * SURFEL_LIFT_VOXELS * tile.set.voxel - l[c]!) < 1e-4);
        }
        if (none || !found) wrong.push(i);
      }
      expect(wrong, `level ${src.level}`).toEqual([]);
    }
    expect(seen.size).toBeGreaterThan(2);
    expect(off).toBeGreaterThan(0);
  });
});
