/**
 * Where things are in the Scene view: an entity's world matrix and frame,
 * its subtree, the meshes it draws and their bounds, what a ray from the
 * view or from a world point hits, which entity a click picks, where a drop
 * lands, and the model data "Fit to model" and "collider from model outline"
 * read. All of it reads the adapter's drawn world (synced first where a
 * stale world would answer wrong).
 *
 * Browser-only (three.js, the scene adapter).
 */
import { BATCHED_LAYER, drawOwner, type SceneAdapter } from '@thirdlight/three-adapter';
import * as THREE from 'three';
import { isStampedObject } from '@thirdlight/project-model/model-stamp';
import type { ProjectedEntity } from '../session/projection';
import type { EffectiveEntityFlags } from '../session/hierarchy';
import { getSnapSettings } from '../session/snapping';
import type { HelperOverlay } from './helper-overlay';
import { OVERLAY_KEY } from './entity-overlays';
import type { ViewIsolationState } from './view-isolation';

/**
 * An object outside the scene whose world matrix is set by hand: the parent
 * frame of the gizmo's and the copy gizmo's stand-ins, and an entity's frame
 * for the handles and the bake.
 */
export function frameObject(): THREE.Object3D {
  const o = new THREE.Object3D();
  o.matrixAutoUpdate = false;
  o.matrixWorldAutoUpdate = false;
  return o;
}

/** A pointer's screen rectangle: the element the client coordinates are measured against (CSS pixels). */
export interface PointerRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Aim a raycaster from a camera through a pointer: client coordinates (CSS pixels, as pointer events give them)
 * over the element's rectangle to normalised device coordinates. The device pixel ratio does not enter: client
 * coordinates and the rectangle are both CSS pixels.
 */
export function aimAtPointer(raycaster: THREE.Raycaster, camera: THREE.Camera, clientX: number, clientY: number, rect: PointerRect): void {
  raycaster.setFromCamera(new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1), camera);
}

/** The meshes at and under a drawn object, added to `out`; an entity's overlays are left out. */
function meshesUnder(o: THREE.Object3D, out: THREE.Mesh[]): THREE.Mesh[] {
  if (o.userData[OVERLAY_KEY] === true) return out;
  if ((o as THREE.Mesh).isMesh === true) out.push(o as THREE.Mesh);
  for (const c of o.children) meshesUnder(c, out);
  return out;
}

/** The box round what a mesh draws, in the world or in the frame `into` takes the world to. */
function boxOf(mesh: THREE.Mesh, into: THREE.Matrix4 | undefined): THREE.Box3 {
  if (into === undefined) return new THREE.Box3().expandByObject(mesh, false);
  // A skinned mesh and an instanced one have a box of their own.
  const posed = mesh as THREE.Mesh & { boundingBox?: THREE.Box3 | null; computeBoundingBox?(): void };
  if (posed.boundingBox === null) posed.computeBoundingBox?.();
  if (mesh.geometry.boundingBox === null) mesh.geometry.computeBoundingBox();
  const box = posed.boundingBox ?? mesh.geometry.boundingBox;
  return box === null ? new THREE.Box3() : box.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(into, mesh.matrixWorld));
}

export interface SceneQueriesHost {
  readonly adapter: () => SceneAdapter;
  readonly root: () => HTMLElement;
  readonly camera: THREE.PerspectiveCamera;
  /** The view's own drawing (never hit). */
  readonly overlay: THREE.Object3D;
  readonly synced: ReadonlyMap<string, ProjectedEntity>;
  readonly projected: () => readonly ProjectedEntity[];
  readonly flags: () => ReadonlyMap<string, EffectiveEntityFlags>;
  readonly isolation: ViewIsolationState;
  readonly helpers: HelperOverlay;
  /** Where the camera looks (a drop that hits nothing lands there). */
  readonly focus: () => THREE.Vector3;
  readonly snapping: () => boolean;
}

export class SceneQueries {
  readonly raycaster = new THREE.Raycaster();
  /** How far along the ray the last {@link pick} found its object (Infinity: none): a voxel pick answers only nearer. */
  pickedAt = Infinity;

  constructor(private readonly host: SceneQueriesHost) {
    this.raycaster.layers.enable(BATCHED_LAYER);
  }

  /** An entity's world matrix (composed by the adapter), or null when it is not drawn here. */
  worldOf(id: string): THREE.Matrix4 | null {
    const m = new THREE.Matrix4();
    return this.host.adapter().worldMatrix?.(id, m) === true ? m : null;
  }

  /** An object standing at an entity's world matrix (handles and the bake read frames from it). */
  frameOf(id: string): THREE.Object3D | null {
    const m = this.worldOf(id);
    if (m === null) return null;
    const o = frameObject();
    o.matrix.copy(m);
    o.matrixWorld.copy(m);
    return o;
  }

  /** An entity and the ones below it (bounds and outlines of a model built from parts). */
  subtreeIds(rootId: string): string[] {
    return this.subtreesOf([rootId])[0]!;
  }

  /** The same for each of several entities, in one pass over the scene. */
  subtreesOf(rootIds: readonly string[]): string[][] {
    const kids = new Map<string, string[]>();
    for (const e of this.host.projected()) {
      if (e.parentId === null) continue;
      let list = kids.get(e.parentId);
      if (list === undefined) kids.set(e.parentId, (list = []));
      list.push(e.id);
    }
    const walk = (id: string, depth: number, out: string[]): string[] => {
      out.push(id);
      if (depth < 64) for (const c of kids.get(id) ?? []) walk(c, depth + 1, out);
      return out;
    };
    return rootIds.map((id) => walk(id, 0, []));
  }

  /** Every mesh an entity's node draws (not its overlays, not its children's), with current world matrices. */
  drawnMeshes(id: string): THREE.Mesh[] {
    const node = this.host.adapter().entityObject?.(id) ?? null;
    return node === null ? [] : meshesUnder(node, []);
  }

  /**
   * Every mesh each of these entities draws itself, in one pass over the view: `drawnMeshes`, with what it generates
   * outside its node too (a building's or a spline's chunks carry its id, not its node). An entity that draws none
   * is left out.
   */
  drawnBy(ids: Iterable<string>): Map<string, THREE.Mesh[]> {
    const adapter = this.host.adapter();
    const by = new Map<string, THREE.Mesh[]>();
    for (const id of ids) by.set(id, this.drawnMeshes(id));
    for (const o of adapter.pickables?.() ?? []) {
      if (o === this.host.overlay || (adapter.entityOf?.(o) ?? null) !== null) continue;
      const own = by.get(adapter.paintOwnerOf?.(o) ?? '');
      if (own !== undefined) meshesUnder(o, own);
    }
    for (const [id, meshes] of by) if (meshes.every((m) => m.userData['tlBatch'] === true)) by.delete(id);
    return by;
  }

  /** The world box round what each of these entities draws itself (the ones that draw something); `into`: the box in the frame that matrix takes the world to. */
  boxesOf(ids: Iterable<string>, into?: THREE.Matrix4): Map<string, THREE.Box3> {
    const out = new Map<string, THREE.Box3>();
    for (const [id, meshes] of this.drawnBy(ids)) {
      const box = new THREE.Box3();
      for (const mesh of meshes) {
        if (mesh.userData['tlBatch'] === true) continue;
        mesh.updateWorldMatrix(true, false);
        box.union(boxOf(mesh, into));
      }
      if (!box.isEmpty()) out.set(id, box);
    }
    return out;
  }

  /** The world box round what these entities draw together (empty: they draw nothing). */
  boundsOf(ids: readonly string[], include: (e: ProjectedEntity | undefined) => boolean): THREE.Box3 {
    const all = new THREE.Box3();
    for (const box of this.boxesOf(ids.filter((id) => include(this.host.synced.get(id)))).values()) all.union(box);
    return all;
  }

  /**
   * The world boxes of the static model objects among `entities` (six floats each: least corner, then greatest), by id:
   * what rule-grown ground cover keeps clear of. `pending`: one of them draws nothing yet (its model is loading).
   * An object stamped into its world's prop overlay (its model's row says `stamped`, `stamped(assetId)`) keeps the
   * cover off by its whole cells instead, and has no box here.
   */
  staticModelBoxes(entities: readonly ProjectedEntity[], stamped: (assetId: string) => boolean = () => false): { ids: string[]; boxes: Float32Array; pending: boolean } {
    const flags = this.host.flags();
    const out: number[] = [];
    const ids: string[] = [];
    let pending = false;
    let synced = false;
    for (const e of entities) {
      if (e.kind !== 'model' || flags.get(e.id)?.static !== true || flags.get(e.id)?.active === false || e.components['voxelPortal'] !== undefined) continue;
      // Static by its effective flag (a parent's counts), then the one rule of which objects the overlay stamps.
      const assetId = (e.components['model'] as { asset?: { assetId?: unknown } } | undefined)?.asset?.assetId;
      if (isStampedObject({ static: true, components: e.components }) && typeof assetId === 'string' && stamped(assetId)) continue;
      if (!synced) this.host.adapter().sync?.();
      synced = true;
      const box = this.boundsOf([e.id], () => true);
      if (box.isEmpty()) pending = true;
      else {
        out.push(box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z);
        ids.push(e.id);
      }
    }
    return { ids, boxes: new Float32Array(out), pending };
  }

  /** The models drawn for an entity (its own and its children's), relative to its world position (null: none loaded). `own`: in its own frame, whichever way it is turned and however it is scaled. */
  modelBounds(entityId: string, own = false): { min: number[]; max: number[] } | null {
    this.host.adapter().sync?.();
    const world = this.worldOf(entityId);
    if (world === null) return null;
    const into = own ? world.clone().invert() : new THREE.Matrix4().makeTranslation(new THREE.Vector3().setFromMatrixPosition(world).negate());
    const box = new THREE.Box3();
    const models = this.subtreeIds(entityId).filter((id) => this.host.synced.get(id)?.kind === 'model');
    for (const b of this.boxesOf(models, into).values()) box.union(b);
    return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
  }

  /**
   * Whether an object, or one below it, still waits for its model: the models of a figure and of what it wears arrive one
   * by one. One whose file could not be read waits no longer, and one switched off for none.
   */
  awaitsModels(rootId: string): boolean {
    const failures = this.host.adapter().modelFailures?.();
    const flags = this.host.flags();
    const models = this.subtreeIds(rootId).filter((id) => {
      const assetId = (this.host.synced.get(id)?.components['model'] as { asset?: { assetId?: unknown } } | undefined)?.asset?.assetId;
      return typeof assetId === 'string' && failures?.has(assetId) !== true && flags.get(id)?.active !== false;
    });
    const drawn = this.boxesOf(models);
    return models.some((id) => !drawn.has(id));
  }

  /** The drawn objects that collide (shown and switched on; instance sets and `exceptId` left out): what the brush paints on besides block layers. */
  colliderObjects(exceptId: string): THREE.Object3D[] {
    const adapter = this.host.adapter();
    adapter.sync?.();
    const flags = this.host.flags();
    const out: THREE.Object3D[] = [];
    for (const e of this.host.projected()) {
      if (e.collider === undefined || e.instances !== undefined || e.id === exceptId || flags.get(e.id)?.active === false) continue;
      const node = adapter.entityObject?.(e.id) ?? null;
      if (node !== null) out.push(node);
    }
    return out;
  }

  /** The raycaster aimed from the camera through a pointer position. */
  aim(clientX: number, clientY: number): void {
    aimAtPointer(this.raycaster, this.host.camera, clientX, clientY, this.host.root().getBoundingClientRect());
  }

  /** What a ray from the view hits among the drawn objects and the entities' overlays (nearest first); `all`: what an edit mode cannot pick too (a decal is placed on any surface). */
  castScene(clientX: number, clientY: number, all = false): THREE.Intersection[] {
    this.aim(clientX, clientY);
    const hits = this.castTargets();
    if (all) return hits;
    // In an edit mode only the edited objects are hit (the rest, shown as context or not, is never picked or painted).
    const adapter = this.host.adapter();
    const entityOf = (o: THREE.Object3D): string | null => adapter.entityOf?.(o) ?? null;
    return this.host.isolation.hits(hits, (o) => drawOwner(o, entityOf));
  }

  /** What a ray from a world point hits within `far` metres among the drawn objects (nearest first; a decal scatter's drop). */
  castRay(origin: readonly number[], dir: readonly number[], far: number): THREE.Intersection[] {
    this.raycaster.set(new THREE.Vector3(origin[0], origin[1], origin[2]), new THREE.Vector3(dir[0], dir[1], dir[2]).normalize());
    this.raycaster.far = far;
    // A sprite is hit as it faces the view, whichever way the ray goes.
    this.raycaster.camera = this.host.camera;
    const hits = this.castTargets();
    this.raycaster.far = Infinity;
    return hits;
  }

  /** The raycaster's hits among the drawables (those drawn through batches too; the batches' own meshes stand for objects picked themselves) — not the view's overlay group. */
  private castTargets(): THREE.Intersection[] {
    const adapter = this.host.adapter();
    adapter.sync?.();
    const scene = adapter.threeScene?.();
    if (scene === undefined) return [];
    const targets = (adapter.pickables?.() ?? scene.children).filter((o) => o !== this.host.overlay && o.userData['tlBatch'] !== true);
    // A light's reach and direction lines are drawn only: a line is hit within the raycaster's line threshold
    // (three's default 1 m), so a range circle would take every click near it and the light inside its range;
    // the light is picked by its icon.
    return this.raycaster.intersectObjects(targets, true).filter((h) => h.object.visible && h.object.userData['gizmo'] !== 'light');
  }

  /**
   * Where something dropped at a pointer position lands: the first visible
   * surface under the pointer, else the ground plane (y = 0), else the focus
   * point. Snapped to the translate step when snapping is on.
   */
  dropPoint(clientX: number, clientY: number): [number, number, number] {
    let point: THREE.Vector3 | null = null;
    for (const h of this.castScene(clientX, clientY)) {
      if ((h.object as THREE.Mesh).isMesh === true) {
        point = h.point.clone();
        break;
      }
    }
    if (point === null) point = this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    const p = point ?? this.host.focus().clone();
    const step = this.host.snapping() ? getSnapSettings().translateM : 0.001;
    const snap = (v: number): number => {
      const r = Math.round(v / step) * step;
      return Math.abs(r) < 1e-9 ? 0 : Number(r.toFixed(3));
    };
    return [snap(p.x), snap(p.y), snap(p.z)];
  }

  /** Pick the entity under a pointer position (client coords in the canvas). */
  pick(clientX: number, clientY: number): string | null {
    // The player's capsule outline selects the player (before
    // whatever model is drawn over it); inside the outline it does when
    // nothing else is hit.
    const flags = this.host.flags();
    const capsule = this.host.helpers.capsuleAt(clientX, clientY);
    const capsuleId = capsule !== null && (flags.get(capsule.entityId) === undefined || (flags.get(capsule.entityId)!.active && !flags.get(capsule.entityId)!.locked)) ? capsule.entityId : null;
    if (capsuleId !== null && capsule!.onOutline) return capsuleId;
    const hit = this.pickMesh(clientX, clientY);
    return hit ?? capsuleId;
  }

  private pickMesh(clientX: number, clientY: number): string | null {
    const adapter = this.host.adapter();
    const flags = this.host.flags();
    this.pickedAt = Infinity;
    for (const h of this.castScene(clientX, clientY)) {
      // The drawable's entity (its logical parents up to the entity's node in the adapter).
      const id = adapter.entityOf?.(h.object) ?? null;
      if (id === null || !this.host.synced.has(id)) continue;
      // Hidden or locked entities are not pickable (try the next hit).
      if (this.pickable(id)) {
        this.pickedAt = h.distance;
        return id;
      }
    }
    return null;
  }

  /** Whether a click may pick an entity: shown and not locked. */
  pickable(id: string): boolean {
    const f = this.host.flags().get(id);
    return f === undefined || (f.active && !f.locked);
  }
}
