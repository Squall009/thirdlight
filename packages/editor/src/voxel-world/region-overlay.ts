/**
 * The voxel world page's open regions (open-region-stitch.ts, stitched on
 * this page's thread where its streamer runs) and a tint overlay to see
 * them (debug-overlay-geometry.ts: the Scene view's Regions view draws the
 * same): the surfaces round each enclosed region in a hue of its own, those
 * round a region that is not complete and not under sky in grey, and the
 * faces of each portal (door and window openings) in cyan. Outdoors is not
 * tinted. The overlay is built from the stitch within a box of chunks round
 * the camera's target when it is on and the regions changed, at most twice a
 * second, and drawn as one unlit mesh slightly inside the open cells.
 * `?regions=1` starts with the overlay on. The stitching runs in a frame
 * callback of its own, from every chunk already derived when it is made.
 */
import type * as THREE from 'three';
import { frameSliceMs } from '@thirdlight/shared';
import { DERIVED_PART, OpenRegionStitch, type ChunkGrid, type FloatingOrigin, type VoxelStreamer } from '@thirdlight/voxel';
import { OVERLAY_REBUILD_MS, PAGE_OVERLAY_REACH, regionOverlayGeometry } from './debug-overlay-geometry';
import { DebugOverlayMesh, REGION_LOOK } from './debug-overlay-mesh';

export interface PageRegions {
  readonly stitch: OpenRegionStitch;
  /** The page hooks: counts, a cell's region, the overlay switch and what it drew. */
  hooks(): Record<string, unknown>;
}

type Cells = { readonly x: number; readonly y: number; readonly z: number };

export function pageRegions(opts: { readonly streamer: VoxelStreamer; readonly grid: ChunkGrid; readonly origin: FloatingOrigin; readonly scene: THREE.Scene; readonly target: Cells; readonly on: boolean }): PageRegions {
  const { streamer, grid, origin, scene } = opts;
  const stitch = new OpenRegionStitch(streamer);
  streamer.on((e) => {
    if (e.type === 'unloaded' || (e.type === 'chunk' && (e.changed & DERIVED_PART.nav) !== 0)) stitch.touch(e.cx, e.cy, e.cz);
  });
  // What was derived before the stitching was made: its chunks, once each.
  const per = grid.edge / streamer.sections.edge;
  for (const d of streamer.derivedChunks()) stitch.touch(Math.floor(d.cx / per), Math.floor(d.cy / per), Math.floor(d.cz / per));
  const mesh = new DebugOverlayMesh(scene, REGION_LOOK);
  let on = opts.on;
  let builtAt = -Infinity;
  let builtChanges = -1;
  let builtRebases = -1;
  let builtTarget = '';
  const drawn = { faces: 0, enclosed: 0, unknown: 0, portal: 0, regions: 0, buildMs: 0 };

  function build(target: Cells): void {
    const t0 = performance.now();
    const g = regionOverlayGeometry(stitch, grid, target, PAGE_OVERLAY_REACH, origin.origin);
    mesh.set(g, on);
    Object.assign(drawn, { faces: g.positions.length / 18, ...g.counts, buildMs: Number((performance.now() - t0).toFixed(2)) });
  }

  /** Stitches what arrived (the derive slice) and rebuilds the overlay when due. */
  function update(target: Cells): void {
    if (stitch.pending) stitch.update(frameSliceMs('voxelDerive'));
    mesh.show(on);
    if (!on) return;
    const now = performance.now();
    const key = `${target.x >> grid.shift},${target.y >> grid.shift},${target.z >> grid.shift}`;
    const due = stitch.changes !== builtChanges || origin.rebases !== builtRebases || key !== builtTarget;
    if (!due || now - builtAt < OVERLAY_REBUILD_MS) return;
    builtAt = now;
    builtChanges = stitch.changes;
    builtRebases = origin.rebases;
    builtTarget = key;
    build(target);
  }
  const frame = (): void => {
    update(opts.target);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  return {
    stitch,
    hooks: () => ({
      regions: {
        /** Counts over what is stitched (regions, enclosed, portals, pieces). */
        stats: () => stitch.stats(),
        /** The region or portal of a world cell (null: solid or not stitched). */
        at: (x: number, y: number, z: number) => stitch.regionAt(x, y, z),
        /** The tint overlay on or off; what it drew last. */
        overlay(show: boolean): void {
          on = show;
          builtChanges = -1;
          builtAt = -Infinity;
        },
        drawn: () => ({ on, ...drawn }),
        bytes: () => stitch.bytes,
      },
    }),
  };
}
