/**
 * Where a stamped object's model stops being drawn: at its voxel world's
 * detail reach. A stamped object (project-model `isStampedObject`: Static,
 * a model whose row names stamp materials, in its scene's one voxel world)
 * is also cells of the world's prop overlay; the near mesher draws no face
 * for those cells, so inside the reach the model is what shows. Past it the
 * world's coarser levels draw the cells (the mesh rings, then the bricks),
 * and the model is cut there: a pop, since nothing fades the model into
 * the rings' cells yet.
 *
 * **The reach** is the world's detail ring as its resolved draw distances
 * name it at the quality level drawn (project-model `resolveVoxelWorld`'s
 * `draw.detailM`: the level-0 distance, never inside the collision ring, as
 * the streamer draws it), measured across the ground from the camera to the
 * object's origin. The streamer chooses its levels a chunk at a time
 * round where the camera looks, so the two can disagree by about a chunk
 * near the edge (both drawn, or neither: the known pop).
 *
 * Kept apart from the models' realization: it knows nothing of files or
 * materials, only which realized objects are stamped, where they stand and
 * how far the camera is; the render graph takes the set it cuts
 * (`RenderGraph.setCut`), as the simulation's hidden objects.
 */
import { isStampedObject, resolveVoxelWorld, type QualityLevelConfig, type VoxelWorldComponent } from '@thirdlight/project-model';
import type * as THREE from 'three';
import type { SceneAdapterModels } from './models';
import type { RenderGraph } from './render-graph';

/** A realized object as the cut reads it: its id, its Static flag and its components. */
export interface StampCandidateDoc {
  readonly id: string;
  readonly static?: boolean;
  readonly components: Readonly<Record<string, unknown>>;
}

/** The detail reach of a world (metres): its detail ring at `level` (null: the scene's own), as the streamer draws it. */
export function stampedDrawReach(c: VoxelWorldComponent, level: QualityLevelConfig | null): number {
  return resolveVoxelWorld(c, level).draw.detailM;
}

/** Where a world's mesh rings end (metres): its load ring at `level`, past which the far field draws it. */
export function meshRingsReach(c: VoxelWorldComponent, level: QualityLevelConfig | null): number {
  return resolveVoxelWorld(c, level).draw.meshRingsEndM;
}

/** The farthest a world's ground cover reaches at `level` (metres): its detail ring, cover's host. */
export function coverReach(c: VoxelWorldComponent, level: QualityLevelConfig | null): number {
  return resolveVoxelWorld(c, level).draw.coverReachM;
}

/** The objects of `objects` (id, x, z, reach) farther than their reach from the camera at (x, z), across the ground. */
export function cutBeyondReach(objects: Iterable<readonly [string, number, number, number]>, camX: number, camZ: number): Set<string> {
  const out = new Set<string>();
  for (const [id, x, z, reach] of objects) {
    const dx = x - camX;
    const dz = z - camZ;
    if (dx * dx + dz * dz > reach * reach) out.add(id);
  }
  return out;
}

const NONE: ReadonlySet<string> = new Set();

export class StampedDrawCut {
  /** The model rows given at creation that are stamped (read once; rows found later are asked of `rowOf`). */
  givenStamped: ReadonlySet<string> | null = null;
  /** Each loaded scene's voxel world objects (its one world names the reach; none or several: nothing is stamped). */
  private readonly worlds = new Map<string, Map<string, VoxelWorldComponent>>();
  /** Realized objects the stamp rule takes, by id: their scene and model. */
  private readonly candidates = new Map<string, { readonly sceneId: string; readonly assetId: string }>();
  private cut: ReadonlySet<string> = NONE;
  /** Objects drawn at the last update (stamped, inside the reach) and cut (stamped, past it): what a test counts. */
  counts = { drawn: 0, cut: 0 };
  /** Every stamped object cut whatever its distance (a GPU measurement's `stamped` ring hidden; the counts stay the reach's). */
  private hidden = false;

  /** Cuts every stamped object from the next update on (true), or only those past their reach again (false). */
  hide(hidden: boolean): void {
    this.hidden = hidden;
  }

  /** An object realized with its scene (null: spawned, never stamped). */
  realized(e: StampCandidateDoc, sceneId: string | null): void {
    this.released(e.id);
    if (sceneId === null) return;
    const world = e.components['voxelWorld'] as VoxelWorldComponent | undefined;
    if (world !== undefined) {
      let m = this.worlds.get(sceneId);
      if (m === undefined) this.worlds.set(sceneId, (m = new Map()));
      m.set(e.id, world);
    }
    if (!isStampedObject(e)) return;
    const assetId = (e.components['model'] as { asset: { assetId: string } }).asset.assetId;
    this.candidates.set(e.id, { sceneId, assetId });
  }

  /**
   * The detail reach of world `world` at `level` (metres): as its stamped objects' (a scene whose voxel world objects
   * name it alone); null: no loaded scene draws it so. The large plants are cut at it too (voxel-plants-draw.ts).
   */
  reachOf(world: string, level: QualityLevelConfig | null, of: (c: VoxelWorldComponent, level: QualityLevelConfig | null) => number = stampedDrawReach): number | null {
    for (const m of this.worlds.values()) {
      const first = m.values().next().value!;
      if (first.world === world && [...m.values()].every((c) => c.world === world)) return of(first, level);
    }
    return null;
  }

  /** An object went. */
  released(id: string): void {
    this.candidates.delete(id);
    for (const [scene, m] of this.worlds) if (m.delete(id) && m.size === 0) this.worlds.delete(scene);
  }

  /**
   * The objects cut for a camera at (x, z): each stamped one (its model's row says so, `stamped`) farther than its
   * world's reach at `level`. Returns the new set when it changed, else null. `positionOf`: an object's world position
   * (null: not placed yet, drawn).
   */
  update(camX: number, camZ: number, level: QualityLevelConfig | null, stamped: (assetId: string) => boolean, positionOf: (id: string) => readonly number[] | null): ReadonlySet<string> | null {
    const reaches = new Map<string, number | null>();
    const reachOf = (sceneId: string): number | null => {
      let r = reaches.get(sceneId);
      if (r === undefined) {
        const m = this.worlds.get(sceneId);
        r = m === undefined || new Set([...m.values()].map((c) => c.world)).size !== 1 ? null : stampedDrawReach(m.values().next().value!, level);
        reaches.set(sceneId, r);
      }
      return r;
    };
    const placed: [string, number, number, number][] = [];
    for (const [id, c] of this.candidates) {
      const reach = reachOf(c.sceneId);
      if (reach === null || !stamped(c.assetId)) continue;
      const p = positionOf(id);
      if (p !== null) placed.push([id, p[0]!, p[2]!, reach]);
    }
    const byReach = cutBeyondReach(placed, camX, camZ);
    this.counts = { drawn: placed.length - byReach.size, cut: byReach.size };
    const next = this.hidden ? new Set(placed.map((p) => p[0])) : byReach;
    const same = next.size === this.cut.size && [...next].every((id) => this.cut.has(id));
    if (same) return null;
    this.cut = next;
    return next;
  }
}

/**
 * A frame's cut: the stamped objects of `cut` past their world's reach from `camera` at `level`, given the render graph
 * when the set changed. Whether a model is stamped is its row's word (`stamped`): a row given at creation (Play and
 * exports) or one `rowOf` answers (the Scene view's live rows, rows a build's catalog found later).
 */
export function applyStampedCut(cut: StampedDrawCut, graph: Pick<RenderGraph, 'world' | 'setCut'>, models: SceneAdapterModels | undefined, level: QualityLevelConfig | null, camera: THREE.Camera): void {
  if (models === undefined) return;
  const given = (cut.givenStamped ??= new Set(models.assets.filter((r) => r.stamped === true).map((r) => r.assetId)));
  const stamped = (assetId: string): boolean => given.has(assetId) || models.rowOf?.(assetId)?.stamped === true;
  const world = graph.world;
  camera.updateMatrixWorld();
  const eye = camera.matrixWorld.elements;
  const next = cut.update(eye[12]!, eye[14]!, level, stamped, (id) => {
    const i = world.indexOf(id);
    return i === undefined ? null : [world.world[i * 16 + 12]!, world.world[i * 16 + 13]!, world.world[i * 16 + 14]!];
  });
  if (next !== null) graph.setCut(next);
}
