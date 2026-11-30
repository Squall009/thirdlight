/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of surface-cache.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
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
import { traceTerrainOf } from './tracer-sources';
import { HIT_WORDS, TRACE_ARCH, TRACE_BRICKS, TRACE_MISS, TRACE_TERRAIN, TRACE_UNFINISHED, packTraceScene, worldToLocalOf } from './tracer-scene';
import { packResolveTable, resolveHitCpu, texelWords } from './surface-resolve';
import { SURFACE_READ, lookupSurfaceCpu, packSurfaceLookup } from './surface-cache-lookup';
import { TEXEL_POINT_FLOATS, patchTexelAddresses, patchTexelPoints, tileTexelAddresses, tileTexelPoints } from './surface-texels';
import { TERRAIN_RINGS_MAX, TERRAIN_RING_BYTES } from './surface-cache-atlas';

describe('surface-cache.test.ts: heightfield terrain (retired)', () => {
  it('terrain rings: a point is in the finest ring that holds it, and beyond the last it is not resident', () => {
    const scene = new SurfaceScene(sceneInput());
    const cache = new SurfaceCache(64 * 1024 * 1024);
    cache.update([50, 0, -10], scene.tiles, scene.terrains, true);
    const d = cache.diagnostics();
    // 64 × 32 m of terrain: three rings reach across it from anywhere on it (ring 2 holds 95.6 m either side of the eye).
    expect(d.rings['land']).toBe(3);
    expect(d.ringBytes).toBe(3 * TERRAIN_RING_BYTES);
    const near = cache.ringTexelOf('land', 51, -10)!;
    expect(near.ring).toBe(0);
    const far = cache.ringTexelOf('land', 50 + 40, -10)!;
    expect(far.ring).toBe(1);
    expect(cache.ringTexelOf('land', 50 + 200, -10)).toBeNull();
    // Ten centimetres apart near the eye: neighbouring texels.
    const next = cache.ringTexelOf('land', 51.1, -10)!;
    expect((next.x - near.x + 512) % 512).toBe(1);
  });
});
