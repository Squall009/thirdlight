/**
 * The surface cache's view of a scene: its static geometry as cache tiles,
 * in the same order the tracer packs it, so a traced hit's address (the
 * kind, the object by packing order and the kind's address words) resolves
 * to the texel that holds the light there, or to "not resident".
 *
 * - Imported static models: a tile per placed piece (`modelChart`).
 *
 * The tracer's terrain and architecture inputs stay in its source, fed
 * nothing (both retired), so its format is unchanged.
 *
 * Pure (no three.js, no device).
 */
import { DISTANCE_BRICK_CELLS, type DistanceBricks, type DistanceBrickSet } from '@thirdlight/project-model';

import { brickHitPoint, localNormal, locateModelPoint, modelChart } from './surface-cache-models';
import type { SurfaceCache, SurfaceTexel, SurfaceTile } from './surface-cache';
import type { SurfaceChart } from './surface-cache-atlas';
import type { TraceHit } from './tracer-cpu-math';
import type { TraceModelInstance } from './tracer-objects';
import { TRACE_BRICKS, type TraceSceneSource } from './tracer-scene';
import { invertAffine, type Affine } from './tracer-words';

export interface SurfaceModel {
  readonly key: string;
  readonly worldToLocal: Affine;
  readonly bricks: DistanceBricks;
  /** The one piece placed (null: the whole model). */
  readonly piece?: string | null;
  readonly version: number;
}

export interface SurfaceSceneInput {
  readonly models?: readonly SurfaceModel[];
  /** Placed models' tiles already made (after `models`'s, in this order). */
  readonly modelTiles?: readonly ModelTile[];
}

export interface ModelTile extends SurfaceTile {
  readonly kind: 'model';
  /** The placed object's key (`SurfaceModel.key`): its pieces' tiles share it, and its drawn copies read by it. */
  readonly owner: string;
  readonly set: DistanceBrickSet;
  readonly worldToLocal: Affine;
  readonly chart: SurfaceChart | null;
}

/** The world box of an affine map's local box. */
function worldBox(toWorld: readonly number[], lo: readonly number[], hi: readonly number[]): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c += 1) {
    const p = [c & 1 ? hi[0]! : lo[0]!, c & 2 ? hi[1]! : lo[1]!, c & 4 ? hi[2]! : lo[2]!];
    for (let r = 0; r < 3; r += 1) {
      const v = toWorld[r * 4]! * p[0]! + toWorld[r * 4 + 1]! * p[1]! + toWorld[r * 4 + 2]! * p[2]! + toWorld[r * 4 + 3]!;
      min[r] = Math.min(min[r]!, v);
      max[r] = Math.max(max[r]!, v);
    }
  }
  return { min, max };
}

/** The tiles of a placed model: one per piece placed (a piece without surfels has no chart). */
export function modelPieceTiles(m: SurfaceModel): ModelTile[] {
  const toWorld = invertAffine(m.worldToLocal);
  const out: ModelTile[] = [];
  for (const set of m.bricks.sets) {
    if (m.piece !== undefined && m.piece !== null && set.piece !== m.piece) continue;
    const size = set.voxel * DISTANCE_BRICK_CELLS;
    const box = worldBox(toWorld, set.min, [0, 1, 2].map((k) => set.min[k]! + set.dims[k]! * size));
    const chart = modelChart(set, m.worldToLocal);
    out.push({ kind: 'model', key: `${m.key}/${set.piece}`, owner: m.key, min: box.min, max: box.max, version: m.version, set, worldToLocal: m.worldToLocal, chart, charts: () => (chart === null ? [] : [chart]) });
  }
  return out;
}

export class SurfaceScene {
  readonly tiles: SurfaceTile[] = [];
  private readonly modelTiles: ModelTile[] = [];

  constructor(readonly input: SurfaceSceneInput) {
    for (const tile of [...(input.models ?? []).flatMap((m) => modelPieceTiles(m)), ...(input.modelTiles ?? [])]) {
      this.modelTiles.push(tile);
      if (tile.chart !== null) this.tiles.push(tile);
    }
  }

  /** What the tracer packs, in the order the hits name objects by. */
  traceSource(): TraceSceneSource {
    const bricks: TraceModelInstance[] = this.modelTiles.map((t) => ({ worldToLocal: t.worldToLocal, set: t.set }));
    return {
      // The tracer's terrain list and architecture stay in its source, fed nothing (both retired).
      terrain: [],
      arch: { boxes: [], triangles: new Float32Array(0) },
      bricks,
    };
  }

  /** The texel a traced hit's light is in (null: a miss, an unfinished ray, or not resident). */
  resolve(cache: SurfaceCache, hit: TraceHit): SurfaceTexel | null {
    if (hit.kind === TRACE_BRICKS) {
      const tile = this.modelTiles[hit.object];
      if (tile === undefined || tile.chart === null) return null;
      const level = cache.levelOf(tile.key);
      if (level === null) return null;
      const at = locateModelPoint(tile.set, tile.chart, brickHitPoint(tile.set, hit.a0), localNormal(tile.worldToLocal, hit.normal), level);
      return at === null ? null : cache.texelOf(tile.key, 0, at);
    }
    return null;
  }

  /** What the GPU resolve's tables are packed from (`surface-resolve.ts`), in the tracer's packing order. */
  resolveView(): { models: readonly ModelTile[] } {
    return { models: this.modelTiles };
  }

}
