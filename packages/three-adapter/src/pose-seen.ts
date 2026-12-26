/**
 * Which posed characters a frame draws, asked before their poses are set.
 *
 * An animator player's pose is set, never integrated (animator-player.ts): a
 * character whose pose is skipped for some frames and set again shows exactly
 * the pose of the frame it is set in. So a character no view and no shadow
 * draws this frame is not posed: its clips are not mixed and its hierarchy is
 * not composed (render-graph.ts `poseAnimated`).
 *
 * A character is **seen** when its sphere meets the view's frustum, the key
 * light's dynamic shadow map's reach (the map that draws moving casters) or a
 * shadowed local light's reach. The sphere is pose-independent: the bind
 * bounds of every mesh of its model in its entity's frame, with the character
 * sphere's margin, placed by the entity's transform this frame. It is never
 * read from the parts' matrices (they stop moving while the pose is skipped)
 * nor from the last frame's cull.
 *
 * Occlusion is left out of the test: a draw hidden at its last answer is shown
 * by this frame's depth pyramid on the GPU, before the page can know, so a
 * character behind a wall stays posed (counted as occluded).
 *
 * A skipped character's drawables stay where its last pose left them. The
 * sphere it had then is tested too: when that place is drawn (the view turns
 * to where it was), it is posed and its drawables move to where it is, so a
 * stale pose is never drawn.
 */
import * as THREE from 'three';

import { relativeTo } from './character-parts';
import { heldSightOf } from './held-sight';
import { CHARACTER_SPHERE_MARGIN } from './skinned-spheres';
import { acrossLight, maxScaleOf, type ShadowCover } from './view-cull';

/** The page flag that turns pose skipping off (`?poseSkip=off`: every character posed every frame, a diagnostic comparison). */
export const POSE_SKIP_URL_PARAM = 'poseSkip';

/** Whether the page skips the poses of characters nothing draws (`?poseSkip=off`: no). */
export function poseSkipFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(POSE_SKIP_URL_PARAM) !== 'off';
}

/** What draws characters this frame. */
export interface PoseViews {
  /** The view's frustum this frame (null: no view, every character counts as seen). */
  readonly frustum: THREE.Frustum | null;
  /** Where the key light's maps take casters from (null: no key light shadow). Its `moving` reach is the one used. */
  readonly keyCover: ShadowCover | null;
  /** The shadowed local lights: x, y, z and reach (m) per light. */
  readonly lights: ArrayLike<number>;
  /** Whether a mesh's view draw was hidden by occlusion at its last answer (counting only; absent: no occlusion). */
  readonly hiddenWhole?: (mesh: THREE.Object3D) => boolean;
}

/** How a character is seen: not at all, by the view, or only by a shadow. */
export const SeenBy = { None: 0, View: 1, Shadow: 2 } as const;
export type SeenBy = (typeof SeenBy)[keyof typeof SeenBy];

/** A model's pose-independent sphere in its entity's frame, and its meshes. */
interface Bound {
  readonly revision: number;
  readonly root: THREE.Object3D;
  readonly center: THREE.Vector3;
  readonly radius: number;
  readonly meshes: readonly THREE.Mesh[];
}

/** The frame's pose counts. */
export interface PoseCounts {
  /** Characters with an animator posed this frame. */
  readonly posed: number;
  /** Characters with an animator not posed this frame (no view or shadow draws them). */
  readonly skipped: number;
  /** Of those posed, the ones in the view whose drawn meshes occlusion hid at their last answer. */
  readonly occluded: number;
}

const _sphere = new THREE.Sphere();
const _m = new THREE.Matrix4();

/** Whether a world sphere (x, y, z, r) is drawn by any of `views`, and by what. */
export function seenBy(views: PoseViews, x: number, y: number, z: number, r: number): SeenBy {
  if (views.frustum === null) return SeenBy.View;
  _sphere.center.set(x, y, z);
  _sphere.radius = r;
  if (views.frustum.intersectsSphere(_sphere)) return SeenBy.View;
  const cover = views.keyCover;
  if (cover !== null && acrossLight(cover, x, y, z) - r <= (cover.moving ?? cover.across)) return SeenBy.Shadow;
  const l = views.lights;
  for (let i = 0; i + 3 < l.length; i += 4) {
    const reach = l[i + 3]! + r;
    const dx = x - l[i]!, dy = y - l[i + 1]!, dz = z - l[i + 2]!;
    if (dx * dx + dy * dy + dz * dz <= reach * reach) return SeenBy.Shadow;
  }
  return SeenBy.None;
}

export class PoseSeen {
  private readonly bounds = new Map<string, Bound>();
  /** Each character's world sphere when it was last posed (x, y, z, r). */
  private readonly lastPosed = new Map<string, Float64Array>();
  private views: PoseViews | null = null;
  private revision = -1;
  private posed = 0;
  private skipped = 0;
  private occluded = 0;
  private last: PoseCounts = { posed: 0, skipped: 0, occluded: 0 };
  private readonly world = new Float64Array(4);

  /** A new frame: what draws in it, and the render graph's revision (a model's meshes changed: its sphere is made again). */
  begin(views: PoseViews | null, revision: number): void {
    this.views = views;
    this.revision = revision;
    this.posed = 0;
    this.skipped = 0;
    this.occluded = 0;
  }

  /** The frame's counts are final (after every pose of it). */
  end(): void {
    this.last = { posed: this.posed, skipped: this.skipped, occluded: this.occluded };
  }

  counts(): PoseCounts {
    return this.last;
  }

  /**
   * Whether the character of entity `id` (its node placed for this frame, its model's root below it) is drawn this
   * frame, here or where its last pose left it. Counted either way.
   */
  wanted(id: string, node: THREE.Object3D, root: THREE.Object3D, hidden: boolean): boolean {
    const views = this.views;
    if (views === null) return true;
    // In front of the camera, wherever its bones reach.
    if (!hidden && heldSightOf(node) !== undefined) return true;
    const b = this.boundOf(id, node, root);
    const w = this.placed(node, b);
    // A hidden entity's drawables are out of the scene wherever they are.
    let by = hidden ? SeenBy.None : seenBy(views, w[0]!, w[1]!, w[2]!, w[3]!);
    if (by === SeenBy.None && !hidden) {
      const was = this.lastPosed.get(id);
      if (was !== undefined) by = seenBy(views, was[0]!, was[1]!, was[2]!, was[3]!);
    }
    if (by === SeenBy.None) {
      this.skipped += 1;
      return false;
    }
    if (by === SeenBy.View && views.hiddenWhole !== undefined && b.meshes.length > 0 && b.meshes.every((m) => views.hiddenWhole!(m))) this.occluded += 1;
    return true;
  }

  /** The character was posed this frame where its entity stands now. */
  posedNow(id: string, node: THREE.Object3D, root: THREE.Object3D): void {
    this.posed += 1;
    const w = this.placed(node, this.boundOf(id, node, root));
    let at = this.lastPosed.get(id);
    if (at === undefined) this.lastPosed.set(id, (at = new Float64Array(4)));
    at.set(w);
  }

  /** The character left the page (its player went). */
  forget(id: string): void {
    this.bounds.delete(id);
    this.lastPosed.delete(id);
  }

  /** The bound's sphere in the world for the node's matrix now (a scratch array). */
  private placed(node: THREE.Object3D, b: Bound): Float64Array {
    const e = node.matrixWorld.elements;
    const c = b.center;
    const w = this.world;
    w[0] = e[0]! * c.x + e[4]! * c.y + e[8]! * c.z + e[12]!;
    w[1] = e[1]! * c.x + e[5]! * c.y + e[9]! * c.z + e[13]!;
    w[2] = e[2]! * c.x + e[6]! * c.y + e[10]! * c.z + e[14]!;
    w[3] = b.radius * maxScaleOf(e);
    return w;
  }

  private boundOf(id: string, node: THREE.Object3D, root: THREE.Object3D): Bound {
    const have = this.bounds.get(id);
    if (have !== undefined && have.revision === this.revision && have.root === root) return have;
    const sphere = new THREE.Sphere();
    let any = false;
    const meshes: THREE.Mesh[] = [];
    const s = new THREE.Sphere();
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh !== true) return;
      meshes.push(m);
      // A character's own sphere on its skinned meshes (its bind bounds with the margin), else the geometry's bind sphere.
      let own = (m as { boundingSphere?: THREE.Sphere | null }).boundingSphere ?? null;
      if (own === null) {
        if (m.geometry.boundingSphere === null) m.geometry.computeBoundingSphere();
        own = m.geometry.boundingSphere;
      }
      if (own === null || !(own.radius >= 0)) return;
      s.copy(own).applyMatrix4(_m.copy(relativeTo(m, node)));
      if (!any) sphere.copy(s);
      else sphere.union(s);
      any = true;
    });
    const b: Bound = { revision: this.revision, root, center: any ? sphere.center : new THREE.Vector3(), radius: any ? sphere.radius * (1 + CHARACTER_SPHERE_MARGIN) : 0, meshes };
    this.bounds.set(id, b);
    return b;
  }
}
