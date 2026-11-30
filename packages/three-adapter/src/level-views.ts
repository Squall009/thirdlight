/**
 * The adapter's level geometry view of terrains (`terrain-view.ts`), made
 * with what it needs from the adapter: the scene's static drawables,
 * materials, the cached static shadow, the scatter sink and, on a game page,
 * world streaming.
 *
 * Kept apart from the adapter so the level's views grow in one place.
 */
import * as THREE from 'three';

import { createBrowserMeshWorker } from './worker-port';
import type { MaterialLibrary } from './material-library';
import type { ScatterSink } from './stored-scatter';
import type { StaticShadowRevision } from './shadow-casters';
import { TerrainTileStore } from './terrain-tile-store';
import { TerrainView } from './terrain-view';
import type { PageWorldStream } from './world-stream';

export interface LevelViewsDeps {
  readonly materials: MaterialLibrary | null;
  readonly staticShadows: StaticShadowRevision | null;
  /** The scene's static drawables. */
  listStatic(o: THREE.Object3D): void;
  unlistStatic(o: THREE.Object3D): void;
  /** The LOD bias in force. */
  lodBias(): number;
  readonly scatter: ScatterSink | undefined;
  readonly stream: PageWorldStream | null;
  readonly meshWorkerUrl: string | undefined;
  /** A game page's decoded tiles (shared with collision), else the views read their own through `read`. */
  readonly tiles: TerrainTileStore | undefined;
  readonly read: ((digest: string) => Promise<ArrayBuffer>) | null;
  /** The direction toward the key light (null: none): the far ground's horizon shadows. */
  sun(): readonly [number, number, number] | null;
  /** The far ground's horizon light (false: left out, a diagnostic comparison). */
  readonly horizon: boolean;
  onChange(): void;
}

/** The terrains' view and the tile store the adapter made for itself (null: the page's). */
export function createLevelViews(d: LevelViewsDeps): { terrains: TerrainView; ownTiles: TerrainTileStore | null } {
  // Terrains — CDLOD over their tiles' texture arrays. The page's decoded tiles (a game page's, shared with collision), else the adapter's own.
  const ownTiles = d.tiles === undefined ? new TerrainTileStore({ read: d.read, worker: d.meshWorkerUrl !== undefined ? () => createBrowserMeshWorker(d.meshWorkerUrl!, 'thirdlight-terrain') : null }) : null;
  const terrains = new TerrainView({
    tiles: d.tiles ?? ownTiles!,
    place: (mesh, shown) => (shown ? d.listStatic(mesh) : d.unlistStatic(mesh)),
    shapeChanged: () => d.staticShadows?.bump(),
    shapeChangedWithin: (x, y, z, r) => d.staticShadows?.changedWithin(x, y, z, r),
    materials: d.materials,
    changed: () => d.onChange(),
    lodBias: () => d.lodBias(),
    stream: d.stream,
    sun: () => d.sun(),
    horizon: d.horizon,
    ...(d.scatter !== undefined ? { scatter: d.scatter } : {}),
  });
  return { terrains, ownTiles };
}
