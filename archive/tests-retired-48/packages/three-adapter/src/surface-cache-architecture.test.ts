/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of surface-cache.test.ts, where they
 * tested generated architecture or level kits only. Kept as record; not run.
 */
import { mulberry32 } from '@thirdlight/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildDistanceBrickSet, encodeDistanceBricks, type ArchitectureComponent } from '@thirdlight/project-model';
import { SURFACE_PAGE_BYTES, SURFACE_PAGE_TEXELS, PageAtlas, areaTexels, packTile, type SurfaceChart } from './surface-cache-atlas';
import { SurfaceCache, surfaceLevelFor, type SurfaceTexel, type SurfaceTile } from './surface-cache';
import { surfelLevelFor } from './surface-cache-atlas';
import { invertAffine } from './tracer-words';
import { SurfaceCacheHost, SurfaceModelSlots } from './surface-cache-host';
import { markStaticModelRead } from './adapter-surface-cache';
import type { EntityDoc } from './adapter-entities';
import type { SceneAdapterOptions } from './adapter-types';
import { MODEL_PIECE_KEY, tagModelPieces } from './pieces';
import { surfaceSlotOf } from './surface-cache-read';
import { SurfaceScene, type ArchTile, type ModelTile, type SurfaceSceneInput } from './surface-cache-scene';
import { traceRayCpu, sceneView, type V3 } from './tracer-cpu';
import { HIT_WORDS, TRACE_ARCH, TRACE_BRICKS, TRACE_MISS, TRACE_UNFINISHED, packTraceScene, worldToLocalOf } from './tracer-scene';
import { packResolveTable, resolveHitCpu, texelWords } from './surface-resolve';
import { SURFACE_READ, lookupSurfaceCpu, packSurfaceLookup } from './surface-cache-lookup';
import { TEXEL_POINT_FLOATS, tileTexelAddresses, tileTexelPoints } from './surface-texels';

describe('surface-cache.test.ts: heightfield terrain (retired)', () => {
  it('a drawn pixel finds the texel the CPU addressing gives its point, from its position and normal alone (architecture: its rectangle found at a vertex of its triangle)', () => {
    const scene = new SurfaceScene(sceneInput());
    const cache = new SurfaceCache(256 * 1024 * 1024);
    cache.update([10, 3, 0], scene.tiles, true);
    const words = packSurfaceLookup(scene, cache);
    const s = sceneView(packTraceScene(scene.traceSource()));
    const r = mulberry32(9);
    const kindOf = new Map([[TRACE_ARCH, SURFACE_READ.arch]]);
    const tried = new Map<number, number>();
    const same = new Map<number, number>();
    let otherChart = 0;
    let fromVertex = 0;
    for (let i = 0; i < 6000; i += 1) {
      const o: V3 = [-6 + r() * 50, 1.6 + r() * 4.5, -22 + r() * 34];
      const d = unit([r() * 2 - 1, r() * 2 - 1.3, r() * 2 - 1]);
      let tmin = 0;
      let hit = traceRayCpu(s, o, d, tmin, 120);
      while (hit.kind === TRACE_UNFINISHED) {
        tmin = hit.t;
        hit = traceRayCpu(s, o, d, tmin, 120);
      }
      const kind = kindOf.get(hit.kind);
      if (kind === undefined || hit.t <= 1e-4) continue;
      const want = scene.resolve(cache, hit);
      if (want === null) continue;
      const p: V3 = [o[0] + d[0] * hit.t, o[1] + d[1] * hit.t, o[2] + d[2] * hit.t];
      const got = lookupSurfaceCpu(words, kind, p, hit.normal);
      tried.set(kind, (tried.get(kind) ?? 0) + 1);
      if (kind === SURFACE_READ.arch) {
        // A triangle's pixels read the rectangle its first vertex found: from a vertex elsewhere on the same plane the
        // pixel still reads its own chart (or nothing, the vertex on another rectangle it is off), never another chart.
        const n = hit.normal;
        const t = unit(Math.abs(n[1]) > 0.9 ? [n[2], 0, -n[0]] : [-n[2], 0, n[0]]);
        const vertex = [p[0] + t[0] * 1.5, p[1] + t[1] * 1.5 + 0.4, p[2] + t[2] * 1.5];
        const moved = lookupSurfaceCpu(words, kind, p, n, { vertex });
        if (moved !== null) {
          expect(moved).toEqual(got);
          fromVertex += 1;
        }
        expect(lookupSurfaceCpu(words, kind, p, n, { vertex: [p[0] + n[0] * 0.5, p[1] + n[1] * 0.5, p[2] + n[2] * 0.5] })).toBeNull();
      }
      expect(got, `kind ${kind} at ${p.map((v) => v.toFixed(3))}`).not.toBeNull();
      if ('page' in want) {
        expect(got!.texture).toBe('atlas');
        // f32 positions: a point within a hair of a texel's edge may land in the neighbour, never further.
        const off = Math.abs(Math.floor(got!.x) - want.x) + Math.abs(Math.floor(got!.y) - want.y);
        // Architecture: disjoint pieces on one plane whose rectangles overlap each hold that point's light; the lookup takes the first.
        if (kind === SURFACE_READ.arch && (got!.layer !== want.page || off > 1)) {
          otherChart += 1;
          continue;
        }
        expect(got!.layer).toBe(want.page);
        // f32 positions: a point within a hair of a texel's edge may land in the neighbour, never further.
        expect(off, `kind ${kind} at ${p.map((v) => v.toFixed(3))}`).toBeLessThanOrEqual(1);
        if (off === 0) same.set(kind, (same.get(kind) ?? 0) + 1);
      } else expect(got!.texture, 'no surface reads the terrain rings').toBe('atlas');
    }
    for (const kind of [SURFACE_READ.arch]) {
      expect(tried.get(kind) ?? 0, `kind ${kind}`).toBeGreaterThan(30);
      expect((same.get(kind) ?? 0) / tried.get(kind)!, `kind ${kind}`).toBeGreaterThan(kind === SURFACE_READ.arch ? 0.95 : 0.99);
    }
    expect(otherChart / tried.get(SURFACE_READ.arch)!).toBeLessThan(0.05);
    expect(fromVertex / tried.get(SURFACE_READ.arch)!).toBeGreaterThan(0.3);
    // Off every surface (in the air, a normal no chart faces) nothing is found.
    expect(lookupSurfaceCpu(words, SURFACE_READ.blocks, [100, 50, 100], [0, 1, 0])).toBeNull();
    expect(lookupSurfaceCpu(words, SURFACE_READ.arch, [4, 2, -12], [0, 1, 0])).toBeNull();
    // A tile let go is read by nobody.
    cache.update([10, 3, 0], [], true);
    const gone = packSurfaceLookup(scene, cache);
    expect(lookupSurfaceCpu(gone, SURFACE_READ.blocks, [0.5, 1.5, 3], [0, 1, 0])).toBeNull();
  });
});
