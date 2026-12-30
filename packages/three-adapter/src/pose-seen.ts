/**
 * Which posed characters a frame draws, asked before their poses are set.
 *
 * An animator player's pose is set, never integrated (animator-player.ts): a
 * character whose pose is skipped for some frames and set again shows exactly
 * the pose of the frame it is set in. So a character no view and no shadow
 * draws this frame is not posed: its clips are not mixed and its hierarchy is
 * not composed (render-graph.ts `poseAnimated`).
 *
 * A character is **seen** when its sphere meets a view's frustum (a split
 * screen has several), the key light's dynamic shadow map's reach (the map that draws moving casters) or a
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
 *
 * A character the view does draw is **kept** as it was last posed while nobody
 * could tell: past its model's cull size it is not drawn at all, and far away
 * what moved on it since comes to less than half a pixel. So a crowd at the
 * other end of a large level costs next to nothing, though the view looks at
 * it: a person a kilometre away is posed sixteen times a second.
 */
import * as THREE from 'three';

import { relativeTo } from './character-parts';
import { heldSightOf } from './held-sight';
import { LOD_CULL_LEVEL_KEY } from './lod-switch';
import { CHARACTER_SPHERE_MARGIN } from './skinned-spheres';
import { acrossLight, maxScaleOf, type ShadowCover } from './view-cull';
import type { ViewLens } from './view-eyes';

/** The page flag that turns pose skipping off (`?poseSkip=off`: every character posed every frame, a diagnostic comparison). */
export const POSE_SKIP_URL_PARAM = 'poseSkip';

/** Whether the page skips the poses of characters nothing draws (`?poseSkip=off`: no). */
export function poseSkipFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(POSE_SKIP_URL_PARAM) !== 'off';
}

/** What draws characters this frame. */
export interface PoseViews {
  /** The frustum of each view this frame (null: no view, every character counts as seen). */
  readonly frustums: readonly THREE.Frustum[] | null;
  /** Where the key light's maps take casters from (null: no key light shadow). Its `moving` reach is the one used. */
  readonly keyCover: ShadowCover | null;
  /** The shadowed local lights: x, y, z and reach (m) per light. */
  readonly lights: ArrayLike<number>;
  /** Whether a mesh's view draw was hidden by occlusion at its last answer (counting only; absent: no occlusion). */
  readonly hiddenWhole?: (mesh: THREE.Object3D) => boolean;
  /** Each view's camera and how many lines its picture has (absent: every change is taken to be seen). */
  readonly lenses?: readonly ViewLens<THREE.PerspectiveCamera>[];
}

/** What is asked of the render graph the characters are in. */
export interface PosedGraph {
  endsBefore(id: string, cameras: readonly THREE.PerspectiveCamera[], nearer: number): boolean;
}

/** An object's node: `changes` is another number whenever what it draws is. */
export type PosedNode = THREE.Object3D & { readonly changes: number };

/** How a character is seen: not at all, by the view, or only by a shadow. */
export const SeenBy = { None: 0, View: 1, Shadow: 2 } as const;
export type SeenBy = (typeof SeenBy)[keyof typeof SeenBy];

/** A model's pose-independent sphere in its entity's frame, and its meshes. */
interface Bound {
  /** Its node's {@link PosedNode.changes} when it was made. */
  readonly changes: number;
  readonly root: THREE.Object3D;
  readonly center: THREE.Vector3;
  readonly radius: number;
  readonly meshes: readonly THREE.Mesh[];
  /** It has a level of detail that draws nothing: its model's cull size. */
  readonly ends: boolean;
}

/** A character as it was last posed. */
interface Posed {
  /** Its world sphere (x, y, z, r), its node's matrix and the meshes of its model. */
  readonly sphere: Float64Array;
  readonly node: Float64Array;
  meshes: readonly THREE.Mesh[];
  /** The moment it was posed for (s). */
  seconds: number;
  /** How far ahead of the clock its turns are (s): another time for each, so that a crowd is not posed in one frame. */
  readonly ahead: number;
}

/** What may have moved in the picture, in pixels, before a character is posed again: too little for its outline to change. */
export const UNSEEN_PIXELS = 0.5;
/** How far a part of a character moves in a second, in radii of its sphere: a hand or a foot of somebody who runs. */
const LIMBS = 3;
/** The meshes of one that is posed again in any case. */
const NOT_AS_IT_WILL_BE: readonly THREE.Mesh[] = [];
/** s: the turns of one after another are this much ahead. Its multiples lie evenly in any span of time, however many there are (the golden ratio). */
const NEXT_AHEAD = (Math.sqrt(5) - 1) / 2;

/** The frame's pose counts. */
export interface PoseCounts {
  /** Characters with an animator posed this frame. */
  readonly posed: number;
  /** Characters with an animator not posed this frame: no view or shadow draws them, */
  readonly skipped: number;
  /** or the view does and nobody could tell: what moved on them is too small to be seen, or they are past their model's cull size. */
  readonly kept: number;
  /** Of those posed, the ones in the view whose drawn meshes occlusion hid at their last answer. */
  readonly occluded: number;
}

const _sphere = new THREE.Sphere();
const _m = new THREE.Matrix4();
const square = (v: number): number => v * v;
/** From the middle of a sphere to a point (`Math.hypot` takes several times as long). */
const between = (sphere: Float64Array, x: number, y: number, z: number): number => Math.sqrt(square(sphere[0]! - x) + square(sphere[1]! - y) + square(sphere[2]! - z));

/** Whether a world sphere (x, y, z, r) is drawn by any of `views`, and by what. */
export function seenBy(views: PoseViews, x: number, y: number, z: number, r: number): SeenBy {
  if (views.frustums === null) return SeenBy.View;
  _sphere.center.set(x, y, z);
  _sphere.radius = r;
  for (const f of views.frustums) if (f.intersectsSphere(_sphere)) return SeenBy.View;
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
  private readonly lastPosed = new Map<string, Posed>();
  /** {@link Posed.ahead} of the last one that was new. */
  private ahead = 0;
  private views: PoseViews | null = null;
  private graph: PosedGraph | null = null;
  private seconds = 0;
  /** The views' cameras, and of each where it looks from and the metres that may go unseen for each metre of distance. */
  private readonly cameras: THREE.PerspectiveCamera[] = [];
  private readonly eyes: number[] = [];
  private posed = 0;
  private skipped = 0;
  private kept = 0;
  private occluded = 0;
  private last: PoseCounts = { posed: 0, skipped: 0, kept: 0, occluded: 0 };
  private readonly world = new Float64Array(4);

  /** A new frame: what draws in it, the graph they are drawn from, and the moment they are posed for (s). */
  begin(views: PoseViews | null, graph: PosedGraph, seconds: number): void {
    this.views = views;
    this.graph = graph;
    this.seconds = seconds;
    this.posed = 0;
    this.skipped = 0;
    this.kept = 0;
    this.occluded = 0;
    this.cameras.length = this.eyes.length = 0;
    for (const { camera, lines } of views?.lenses ?? []) {
      const e = camera.matrixWorld.elements;
      this.cameras.push(camera);
      this.eyes.push(e[12]!, e[13]!, e[14]!, (UNSEEN_PIXELS * 2 * Math.tan((camera.fov * Math.PI) / 360)) / (camera.zoom * lines));
    }
  }

  /** The metres a part of what fills the sphere `w` may move without anybody seeing it. */
  private unseenIn(w: Float64Array): number {
    const { eyes } = this;
    let least = Number.POSITIVE_INFINITY;
    for (let i = 0; i < eyes.length; i += 4) least = Math.min(least, eyes[i + 3]! * (between(w, eyes[i]!, eyes[i + 1]!, eyes[i + 2]!) - w[3]!));
    return least;
  }

  /** The frame's counts are final (after every pose of it). */
  end(): void {
    this.last = { posed: this.posed, skipped: this.skipped, kept: this.kept, occluded: this.occluded };
  }

  counts(): PoseCounts {
    return this.last;
  }

  /**
   * Whether the character of entity `id` (its node placed for this frame, its model's root below it) is drawn this
   * frame, here or where its last pose left it. Counted either way.
   */
  wanted(id: string, node: PosedNode, root: THREE.Object3D, hidden: boolean): boolean {
    const views = this.views;
    if (views === null) return true;
    // In front of the camera, wherever its bones reach.
    if (!hidden && heldSightOf(node) !== undefined) return true;
    const b = this.boundOf(id, node, root);
    const w = this.placed(node, b);
    // A hidden entity's drawables are out of the scene wherever they are.
    let by = hidden ? SeenBy.None : seenBy(views, w[0]!, w[1]!, w[2]!, w[3]!);
    if (by === SeenBy.None && !hidden) {
      const was = this.lastPosed.get(id)?.sphere;
      if (was !== undefined) by = seenBy(views, was[0]!, was[1]!, was[2]!, was[3]!);
    }
    if (by === SeenBy.None) {
      this.skipped += 1;
      return false;
    }
    if (this.cameras.length > 0 && this.keeps(id, node, b, w, by)) {
      this.kept += 1;
      return false;
    }
    if (by === SeenBy.View && views.hiddenWhole !== undefined && b.meshes.length > 0 && b.meshes.every((m) => views.hiddenWhole!(m))) this.occluded += 1;
    return true;
  }

  /** Whether a character that is seen `by` a view or a shadow, its sphere `w` now, may stay as it was last posed: nobody could tell. */
  private keeps(id: string, node: THREE.Object3D, b: Bound, w: Float64Array, by: SeenBy): boolean {
    const was = this.lastPosed.get(id);
    // (What was put on it since is nowhere yet, and another size is another distance to its levels of detail.)
    if (was === undefined || was.meshes !== b.meshes || Math.abs(w[3]! - was.sphere[3]!) > 1e-6 * w[3]!) return false;
    // How far something may move unseen, less what its limbs may have done. (The shadow of one out of the view may fall near.)
    const unseen = by === SeenBy.View ? this.unseenIn(w) : 0;
    const passed = Math.abs(this.seconds - was.seconds);
    const swung = LIMBS * w[3]! * passed;
    if (swung >= unseen && !b.ends) return false;
    // How far any of it has moved with its object: its middle, and what turns about that.
    const e = node.matrixWorld.elements;
    const { sphere, node: at } = was;
    let turned = 0;
    for (let i = 0; i < 11; i += 4) turned += square(e[i]! - at[i]!) + square(e[i + 1]! - at[i + 1]!) + square(e[i + 2]! - at[i + 2]!);
    const moved = between(w, sphere[0]!, sphere[1]!, sphere[2]!) + b.radius * Math.sqrt(turned);
    if (b.ends && this.graph!.endsBefore(id, this.cameras, moved + w[3]!)) return true;
    if (moved + swung >= unseen) return false;
    if (passed === 0) return true;
    // Its turns come as often as that takes, in powers of two a second, so that they stay its turns as it goes farther and nearer.
    const often = 2 ** Math.ceil(Math.log2((moved + swung) / passed / unseen));
    return Math.floor((this.seconds + was.ahead) * often) === Math.floor((was.seconds + was.ahead) * often);
  }

  /** The character was posed this frame where its entity stands now; `whole`: with all it plays (a clip still to come in would change it). */
  posedNow(id: string, node: PosedNode, root: THREE.Object3D, whole = true): void {
    this.posed += 1;
    const b = this.boundOf(id, node, root);
    const w = this.placed(node, b);
    let at = this.lastPosed.get(id);
    if (at === undefined) {
      this.ahead += NEXT_AHEAD;
      this.lastPosed.set(id, (at = { sphere: new Float64Array(4), node: new Float64Array(16), meshes: b.meshes, seconds: 0, ahead: this.ahead }));
    }
    at.sphere.set(w);
    at.node.set(node.matrixWorld.elements);
    at.meshes = whole ? b.meshes : NOT_AS_IT_WILL_BE;
    at.seconds = this.seconds;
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

  /** (Somebody comes, goes or fires in most frames of a crowded level: what the others draw is as it was.) */
  private boundOf(id: string, node: PosedNode, root: THREE.Object3D): Bound {
    const have = this.bounds.get(id);
    const { changes } = node;
    if (have !== undefined && have.changes === changes && have.root === root) return have;
    const sphere = new THREE.Sphere();
    let any = false;
    const meshes: THREE.Mesh[] = [];
    const s = new THREE.Sphere();
    let ends = false;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (o.userData[LOD_CULL_LEVEL_KEY] === true) ends = true;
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
    const same = have !== undefined && have.meshes.length === meshes.length && meshes.every((m, i) => m === have.meshes[i]);
    const b: Bound = { changes, root, center: any ? sphere.center : new THREE.Vector3(), radius: any ? sphere.radius * (1 + CHARACTER_SPHERE_MARGIN) : 0, meshes: same ? have.meshes : meshes, ends };
    this.bounds.set(id, b);
    return b;
  }
}
