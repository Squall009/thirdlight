/**
 * Draws culled whole on the GPU (occlusion culling's depth pyramid path,
 * WebGPU): block chunks, architecture chunks, merged static cells and models
 * drawn alone. Each is one row of the instanced copies' table
 * (occlusion-instances.ts), tested as one copy of itself: its world box
 * against the depth pyramid (a wall chunk is long and thin: its sphere would
 * reach far past it), by the same dispatch, writing its indirect draw's
 * instance count 0 or 1.
 *
 * Each draw is encoded once a picture, in one of the two passes:
 *
 * - in the first, drawn whole, when it fills the depth (an occluder) and the
 *   last answer read back said the picture's view saw it (or none came yet);
 * - else in the second, through its indirect draw: drawn when this frame's
 *   pyramid shows it may be seen.
 *
 * The test after the pyramid runs for both, so a draw in the first pass that
 * other occluders now hide is answered hidden, and moves to the second pass a
 * few frames later (the answer's read-back). A late answer only delays a
 * saving: what the first pass draws is drawn, what the second pass draws is
 * tested against this frame's depth, which is only ever farther than the
 * finished frame's.
 *
 * Only the view's draws in the two passes change: shadow maps, probe bakes, the
 * cached static shadow and every other camera draw them as before. A draw with
 * several groups (one draw a material) or a wireframe stays drawn whole: an
 * indirect draw has one range.
 */
import * as THREE from 'three';
import { occludeeClassOf, occludeeScreenShare, OCCLUSION_MIN_TRIANGLES, type OccludeeKind } from '@thirdlight/runtime';

import { seenFrustum } from './aimed-camera';
import type { Occludee } from './occludees';
import type { InstanceOcclusion, WholeRow } from './occlusion-instances';
import { mergedViewDrawOf } from './static-merge';
import { vertexReachOf } from './vertex-reach';
import { MOST_VIEWS } from './view-cull';
import { occlusionMayTestFor } from './view-hidden';

/** The kinds tested whole here (instanced copies and terrain nodes are tested one by one; what is blended hides nothing and stays last). */
const WHOLE_KINDS: ReadonlySet<OccludeeKind> = new Set(['merged', 'blocks', 'architecture', 'single']);

/** Whether `kind` is culled whole (as one copy of itself). */
export function culledWhole(kind: OccludeeKind): boolean {
  return WHOLE_KINDS.has(kind);
}

/** What the view's draw of a mesh draws: its index (or vertex) range, as three's renderer would take it (null: not one range). */
export function viewRangeOf(mesh: THREE.Mesh, camera: THREE.Camera): { count: number; first: number } | null {
  const g = mesh.geometry;
  if (g.groups.length > 1) return null;
  const { material } = mesh;
  if (Array.isArray(material) ? material.length > 1 || (material[0] as THREE.MeshBasicMaterial | undefined)?.wireframe === true : (material as THREE.MeshBasicMaterial).wireframe === true) return null;
  const total = g.index !== null ? g.index.count : (g.getAttribute('position')?.count ?? 0);
  const merged = mergedViewDrawOf(mesh, camera);
  const start = Math.max(0, g.drawRange.start);
  let end = Math.min(total, start + (merged !== null ? merged.count : g.drawRange.count));
  let first = start;
  const group = g.groups[0];
  if (group !== undefined) {
    first = Math.max(first, group.start);
    end = Math.min(end, group.start + group.count);
  }
  return { count: Math.max(0, end - first), first };
}

/** A draw tested whole: its place in the pools, its row this frame and the last answers. */
interface Entry extends WholeRow {
  readonly mesh: THREE.Mesh;
  second: number;
  count: number;
  first: number;
  /** The views (bits) it was answered hidden for at their last read-back. */
  hidden: number;
  stamp: number;
}

/** A camera's frustum, eye and vertical half-angle, as the tests of one frame read them. */
export class TestView {
  readonly frustum = new THREE.Frustum();
  readonly eye = new THREE.Vector3();
  /** The tangent of the vertical half-angle over the zoom (0: not a perspective view: nothing is small on screen). */
  tanHalf = 0;

  set(camera: THREE.Camera): this {
    seenFrustum(camera, this.frustum);
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    const p = camera as THREE.PerspectiveCamera;
    this.tanHalf = p.isPerspectiveCamera === true ? Math.tan(THREE.MathUtils.degToRad(p.fov) / 2) / Math.max(1e-6, p.zoom) : 0;
    return this;
  }
}

const _sphere = new THREE.Sphere();
const _box = new THREE.Box3();
const _corners = new Float64Array(6);

/** A mesh's world box and its sphere, with the geometry, its box and the matrix they were made from. */
interface WorldBox {
  geometry: THREE.BufferGeometry;
  box: THREE.Box3;
  readonly at: Float64Array;
  readonly corners: Float64Array;
  readonly sphere: THREE.Sphere;
  empty: boolean;
}
const worldBoxes = new WeakMap<THREE.Mesh, WorldBox>();

/** `m`'s world box, made again only when it moved or its geometry changed: most of what is tested whole never moves (null: it is empty). */
function worldBoxOf(m: THREE.Mesh): WorldBox | null {
  const g = m.geometry;
  if (g.boundingBox === null) g.computeBoundingBox();
  const box = g.boundingBox!;
  const e = m.matrixWorld.elements;
  let w = worldBoxes.get(m);
  if (w !== undefined && w.geometry === g && w.box === box) {
    let same = true;
    for (let k = 0; k < 16 && same; k += 1) same = w.at[k] === e[k];
    if (same) return w.empty ? null : w;
  } else if (w === undefined) {
    w = { geometry: g, box, at: new Float64Array(16), corners: new Float64Array(6), sphere: new THREE.Sphere(), empty: true };
    worldBoxes.set(m, w);
  }
  w.geometry = g;
  w.box = box;
  w.at.set(e);
  _box.copy(box).applyMatrix4(m.matrixWorld);
  w.empty = _box.isEmpty();
  if (w.empty) return null;
  _box.getBoundingSphere(w.sphere);
  w.corners.set([_box.min.x, _box.min.y, _box.min.z, _box.max.x, _box.max.y, _box.max.z]);
  return w;
}

const _views = Array.from({ length: MOST_VIEWS }, () => new TestView());

/**
 * Whether a draw culled whole is worth a test in one of `views` (of `camera`, and of
 * those drawn in the same frame), and what it is tested by: its range as the view draws it (returned; null: not
 * worth a test, or out of view), its world box written into `corners`
 * (min xyz, max xyz; a merged cell's over its members in view), grown by how
 * far its vertices may move (vertex-reach.ts). Worth a test: vertices with a
 * known reach, one range, at least `OCCLUSION_MIN_TRIANGLES`, in the
 * frustum, and not so large on screen that it is never hidden whole (the
 * runtime's `occludeeClassOf`).
 */
export function wholeTestOf(o: Occludee, camera: THREE.Camera, views: readonly TestView[], corners: Float64Array): { count: number; first: number } | null {
  const m = o.object;
  const range = viewRangeOf(m, camera);
  // Enough triangles to win back its test: asked first, it is the cheapest.
  const triangles = range === null ? 0 : Math.floor(range.count / 3);
  if (range === null || triangles < OCCLUSION_MIN_TRIANGLES) return null;
  // Asked now, not when it was listed: a material compiled again in place may have gained a vertex offset.
  const reach = vertexReachOf(m);
  if (reach === null) return null;
  const merged = o.kind === 'merged' ? mergedViewDrawOf(m, camera) : null;
  if (merged !== null) {
    corners.set(merged.box);
    _sphere.set(_sphere.center.set(merged.sphere[0]!, merged.sphere[1]!, merged.sphere[2]!), merged.sphere[3]!);
  } else {
    const w = worldBoxOf(m);
    if (w === null) return null;
    corners.set(w.corners);
    _sphere.copy(w.sphere);
  }
  if (reach > 0) {
    for (let a = 0; a < 3; a += 1) {
      corners[a] = corners[a]! - reach;
      corners[a + 3] = corners[a + 3]! + reach;
    }
    _sphere.radius += reach;
  }
  if (!(_sphere.radius >= 0)) return null;
  for (let i = 0; i < views.length; i += 1) if (worthInView(o.kind, triangles, _sphere, views[i]!)) return range;
  return null;
}

/** Whether what lies in `sphere` is in the view, and not so large on its screen that it is never hidden whole. */
function worthInView(kind: OccludeeKind, triangles: number, sphere: THREE.Sphere, view: TestView): boolean {
  if (!view.frustum.intersectsSphere(sphere)) return false;
  const screenShare = view.tanHalf > 0 ? occludeeScreenShare(sphere.radius, sphere.center.distanceTo(view.eye), view.tanHalf) : Number.POSITIVE_INFINITY;
  return occludeeClassOf({ kind, triangles, items: 1, screenShare }) === 'whole';
}

const NO_WHOLE_UPDATE = (): void => undefined;

/** The frames in which what each geometry holds is counted once. */
const SMALL_FRAMES = 32;

/** The triangles `g` holds, of which a view draws a part. */
function trianglesOf(g: THREE.BufferGeometry): number {
  return (g.index?.count ?? g.getAttribute('position')?.count ?? 0) / 3;
}

export class WholeOcclusion {
  private readonly entries = new Map<THREE.Mesh, Entry>();
  private stamp = 0;
  /** The draws listed this frame (their rows are this frame's). */
  private listed = 0;
  /** The views (bits) with draws moved to their second pass this frame. */
  private moved = 0;

  constructor(private readonly instances: InstanceOcclusion) {}

  /**
   * Once a frame, after the view's culling: the draws worth testing whole (of `occludees`, those the views of
   * `cameras` draw now) are given their places and listed in the instanced copies' table, each for every view in the
   * pass its last answer says. `occluder(o)`: whether `o` fills the depth (the first pass may draw it).
   */
  update(occludees: ReadonlySet<Occludee>, cameras: readonly THREE.Camera[], occluder: (o: Occludee) => boolean): (host: InstanceOcclusion) => void {
    this.stamp += 1;
    this.listed = 0;
    this.moved = 0;
    if (this.entries.size === 0 && occludees.size === 0) return NO_WHOLE_UPDATE;
    if (this.entries.size > 0) for (const e of this.entries.values()) e.row = -1;
    return (host) => {
      if (cameras.length === 0) return;
      const views = _views.slice(0, cameras.length);
      cameras.forEach((c, i) => views[i]!.set(c));
      const { all, fresh } = this.instances.lateCopies;
      // A view new in this frame has no answers yet (its bit was another's).
      if (fresh !== 0) for (const e of this.entries.values()) e.hidden &= ~fresh;
      let turn = this.stamp;
      for (const o of occludees) {
        const m = o.object;
        // (Most are too small whatever a view draws of them. What a geometry holds is counted again in turns: it may be written anew where it is.)
        if (o.small === undefined || (turn += 1) % SMALL_FRAMES === 0) o.small = trianglesOf(m.geometry) < OCCLUSION_MIN_TRIANGLES;
        if (o.small || !occlusionMayTestFor(m, cameras)) continue;
        const range = wholeTestOf(o, cameras[0]!, views, _corners);
        if (range === null) continue;
        let e = this.entries.get(m);
        if (e === undefined) {
          // No place within the pools' limit: drawn untested.
          const base = this.instances.placeWhole();
          if (base < 0) continue;
          e = this.make(m, base);
          this.entries.set(m, e);
        }
        e.stamp = this.stamp;
        e.count = range.count;
        e.first = range.first;
        e.second = occluder(o) ? e.hidden & all : all;
        this.moved |= e.second;
        host.wholeBox(e.base, _corners);
        host.addWhole(e);
        this.listed += 1;
      }
      // Draws not listed for a while give their places back (one listed again gets a new place and no answer).
      for (const [mesh, e] of this.entries) {
        if (this.stamp - e.stamp < FORGET_FRAMES) continue;
        this.instances.releaseWhole(e.base);
        this.entries.delete(mesh);
      }
    };
  }

  /** Whether the draw of `object` for the view drawn now is encoded in its second pass this frame (tested against its pyramid). */
  second(object: THREE.Object3D): boolean {
    const view = this.moved & this.instances.lateCopies.bit;
    if (view === 0) return false;
    const e = this.entries.get(object as THREE.Mesh);
    return e !== undefined && e.row >= 0 && (e.second & view) !== 0;
  }

  /**
   * Draw `object`'s view draw in the second pass: through its indirect draw when this frame's test ran (`draw`
   * runs with the geometry's indirect slot set, cleared after), else whole.
   */
  drawSecond(object: THREE.Object3D, geometry: THREE.BufferGeometry, draw: () => void): void {
    const e = this.entries.get(object as THREE.Mesh);
    if (e === undefined || e.row < 0 || (e.second & this.instances.lateCopies.bit) === 0 || !this.instances.secondListed) {
      draw();
      return;
    }
    const { args, offset } = this.instances.secondArgs(e.row);
    const g = geometry as THREE.BufferGeometry & { indirect: unknown; indirectOffset: number | number[] };
    const was = { indirect: g.indirect, offset: g.indirectOffset };
    g.indirect = args;
    g.indirectOffset = offset;
    try {
      draw();
    } finally {
      g.indirect = was.indirect;
      g.indirectOffset = was.offset;
    }
  }

  /** The draws listed this frame whose last answer said hidden in the view drawn now (its second pass draws them only if its pyramid shows them). */
  *hidden(): IterableIterator<THREE.Mesh> {
    const { bit } = this.instances.lateCopies;
    for (const e of this.entries.values()) if (e.row >= 0 && (e.hidden & bit) !== 0) yield e.mesh;
  }

  /** Whether every view's draw of `object` was answered hidden at its last read-back (false: one saw it, or never tested it). */
  answeredHidden(object: THREE.Object3D): boolean {
    const hidden = this.entries.get(object as THREE.Mesh)?.hidden ?? 0;
    return hidden !== 0 && (this.instances.lateCopies.all & ~hidden) === 0;
  }

  /** Draws listed this frame. */
  get count(): number {
    return this.listed;
  }

  /** Every place given back, every answer forgotten (the path turned off, or the culling stopped). */
  clear(): void {
    for (const e of this.entries.values()) this.instances.releaseWhole(e.base);
    this.entries.clear();
    this.listed = 0;
    this.moved = 0;
  }

  private make(mesh: THREE.Mesh, base: number): Entry {
    const entries = this.entries;
    const e: Entry = {
      whole: true,
      mesh,
      base,
      second: 0,
      count: 0,
      first: 0,
      row: -1,
      hidden: 0,
      stamp: this.stamp,
      answer(seen, asked) {
        if (entries.get(mesh) === e) e.hidden = (e.hidden & ~asked) | (asked & ~seen);
      },
    };
    return e;
  }
}

/** Frames a draw may go unlisted (out of view, hidden by rooms) before it gives its place back. */
const FORGET_FRAMES = 120;
