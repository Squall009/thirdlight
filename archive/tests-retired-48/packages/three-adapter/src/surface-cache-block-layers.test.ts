/**
 * Archived in 48.2 (block layers removed): cases moved out of surface-cache.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { mulberry32 } from '@thirdlight/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { TerrainField, buildDistanceBrickSet, encodeDistanceBricks, type ArchitectureComponent, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';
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
import { SurfaceScene, type ArchTile, type BlockTile, type ModelTile, type SurfaceSceneInput } from './surface-cache-scene';
import { TERRAIN_RING_BYTES } from './surface-cache-terrain';
import { traceRayCpu, sceneView, type V3 } from './tracer-cpu';
import { opaqueByBlockTypes, traceBlockLayerOf, traceTerrainOf } from './tracer-sources';
import { HIT_WORDS, TRACE_ARCH, TRACE_BLOCKS, TRACE_BRICKS, TRACE_MISS, TRACE_TERRAIN, TRACE_UNFINISHED, packTraceScene, worldToLocalOf } from './tracer-scene';
import { packResolveTable, resolveHitCpu, texelWords } from './surface-resolve';
import { SURFACE_READ, lookupSurfaceCpu, packSurfaceLookup } from './surface-cache-lookup';
import { TERRAIN_RINGS_MAX } from './surface-cache-terrain';
import { TEXEL_POINT_FLOATS, patchTexelAddresses, patchTexelPoints, tileTexelAddresses, tileTexelPoints } from './surface-texels';

describe('surface-cache.test.ts: block layers (retired)', () => {
  it('block faces: coplanar faces share charts, every visible face has its own texels, hidden faces none', () => {
    const { grid } = blockRoom();
    const c = blockChunkCharts(grid, OPAQUE, 0, 0);
    // The floor's top inside the walls, the walls' faces: far fewer charts than faces.
    expect(c.faces).toBeGreaterThan(300);
    expect(c.charts.length).toBeLessThan(c.faces / 4);
    // The 16-cell floor row's top (y = 0, +y) is one chart wide where nothing stands on it.
    const tops = c.charts.filter((ch) => ch.kind === 'area' && ch.w >= 8);
    expect(tops.length).toBeGreaterThan(0);
    // The face under the floor is visible (open below); the face between two floor cells is not.
    expect(c.keys.length).toBe(c.faces);
    const scene = new SurfaceScene(sceneInput());
    const cache = new SurfaceCache(256 * 1024 * 1024);
    cache.update([4, 2, 4], scene.tiles, scene.terrains, true);
    expect(cache.levelOf('room/0,0')).toBe(0);
    // Each visible face's centre at level 0 (10 cm texels, 1 m cells) has its own texel inside its chart.
    const seen = new Map<string, number>();
    const tile = scene.blockTile(0, 0, 0)!;
    const made = tile.made!;
    for (let i = 0; i < made.keys.length; i += 1) {
      const key = made.keys[i]!;
      const face = key % 6;
      const li = Math.floor(key / 6);
      const cell = [li % 16, Math.floor(li / 256) + grid.min[1]!, Math.floor(li / 16) % 16];
      const dx = grid.max[0]! - grid.min[0]!;
      const dz = grid.max[2]! - grid.min[2]!;
      const local = [cell[0]! - grid.min[0]!, cell[1]! - grid.min[1]!, cell[2]! - grid.min[2]!];
      const hit = { kind: TRACE_BLOCKS, t: 1, normal: [0, 0, 0] as V3, face, object: 0, a0: (local[1]! * dz + local[2]!) * dx + local[0]!, a1: 32768 | (32768 << 16) };
      const t = scene.resolve(cache, hit)!;
      expect(t).not.toBeNull();
      const k = texelKey(t);
      expect(seen.has(k), `face ${key} shares texel ${k}`).toBe(false);
      seen.set(k, key);
    }
    expect(seen.size).toBe(made.faces);
    // A face behind an opaque neighbour has no texel: the top of a floor cell under a wall.
    const hidden = { kind: TRACE_BLOCKS, t: 1, normal: [0, 1, 0] as V3, face: 2, object: 0, a0: ((0 - 0) * (16) + (0 + 4)) * 32 + 4, a1: 0 };
    expect(scene.resolve(cache, hidden)).toBeNull();
    expectAtlasDisjoint(cache);
  });
});
