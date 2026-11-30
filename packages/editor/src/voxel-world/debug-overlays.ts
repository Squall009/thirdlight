/**
 * The voxel debug overlays over a streamer's resident chunks round a target:
 * the open regions' tint (region-overlay.ts) and the walk graph
 * (walk-overlay.ts), set up together in the scene that draws the world, on
 * the thread its streamer runs on. Their faces are made by the builders the
 * Scene view's Regions and Walk graph views use too (debug-overlay-geometry.ts,
 * drawn by debug-overlay-mesh.ts), so both views draw the same overlay; the
 * voxel world page starts each from its URL (`?regions=1`, `?walk=1`) and
 * serves their hooks.
 */
import type * as THREE from 'three';
import type { ChunkGrid, FloatingOrigin, VoxelStreamer } from '@thirdlight/voxel';
import { pageRegions, type PageRegions } from './region-overlay';
import { pageWalk, type PageWalk } from './walk-overlay';

export interface VoxelDebugOverlays {
  readonly regions: PageRegions;
  readonly walk: PageWalk;
  /** Both overlays' hooks (`regions`, `walk`). */
  hooks(): Record<string, unknown>;
}

/** Sets up both overlays over `streamer`'s chunks round `target` (cells), each on from the start when its flag says so. */
export function voxelDebugOverlays(opts: { readonly streamer: VoxelStreamer; readonly grid: ChunkGrid; readonly origin: FloatingOrigin; readonly scene: THREE.Scene; readonly target: { readonly x: number; readonly y: number; readonly z: number }; readonly regions: boolean; readonly walk: boolean }): VoxelDebugOverlays {
  const { streamer, grid, origin, scene, target } = opts;
  const regions = pageRegions({ streamer, grid, origin, scene, target, on: opts.regions });
  const walk = pageWalk({ streamer, grid, origin, scene, target, on: opts.walk });
  return { regions, walk, hooks: () => ({ ...regions.hooks(), ...walk.hooks() }) };
}
