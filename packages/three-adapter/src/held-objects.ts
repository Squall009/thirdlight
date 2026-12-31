/**
 * The objects held in a view (`viewAttach`), each frame: put in their place
 * by the very camera that view is drawn with, and their meshes marked for
 * what culls, lights and draws them (held-sight.ts, held-draws.ts).
 *
 * The simulation has them where its last step's view is. A frame is drawn
 * between two steps, where the camera is somewhere else, and at arm's length
 * a millimetre shows: here they are placed from their places in the camera's
 * own axes, so nothing is between the camera and them.
 *
 * The meshes are looked at each frame: a model that arrives, or a level of
 * detail that is switched in, is drawn right from its first frame on. While
 * nothing comes or goes there only what others set on them since is put right;
 * what is held is a few dozen parts, and going down to each in every frame
 * took longer than placing them. What is held in a camera the view is not at
 * is marked as well, though nothing shows it: its programs are built ahead, so
 * the picture does not wait for a weapon that is drawn for the first time.
 *
 * Marked, a mesh is always drawn (it is in front of the camera or its owner
 * has hidden it; by its own field of view it may show where the camera's
 * would not have it), casts no shadow (it is a few centimetres from the
 * player's eyes, where nobody carries it), and is drawn on its own.
 */
import { emptied } from '@thirdlight/shared';
import type { HeldObject, WorldMatrices } from '@thirdlight/runtime';
import * as THREE from 'three';

import { setHeldSight, type HeldSight } from './held-sight';
import { drawsItself } from './left-out-view';
import { keepFromOcclusion } from './view-hidden';

/** The node of an object that is held or rides on one. */
export interface HeldNode extends THREE.Object3D {
  /** Another number whenever something came or went below it (but for what is hung on a mesh, or on a LOD beside its levels). */
  readonly changes: number;
}

export interface HeldObjectsHost {
  /** Every object of the loaded scenes that is held in some camera's view. */
  ids(): ReadonlySet<string>;
  /** The nodes of an object and of every object below it, as far as they are realized. */
  nodes(entityId: string): readonly HeldNode[];
  readonly world: Pick<WorldMatrices, 'setWorld' | 'parentOf'>;
  /** Compose what was set in `world`, and place the meshes by it. */
  update(): void;
  /** The meshes under `o` are grouped again (they became batchable or not). */
  regroup(o: THREE.Object3D): void;
  /** One that casts shadows does so no longer, or again: the maps kept over frames are drawn anew. */
  shadowsChanged(): void;
}

/** What a mesh had before it was held. */
interface Before {
  frustumCulled: boolean;
  castShadow: boolean;
}

interface Seen extends HeldSight {
  /** The last frame it was placed in. */
  frame: number;
}

/** What was held when the meshes were last gone through, and all that tells whether it is still the same. */
interface Marked {
  /** The nodes of each object, one after another, and their {@link HeldNode.changes}. */
  nodes: HeldNode[];
  changes: number[];
  /** What is not told of what is hung on it, and how much that was. */
  untold: THREE.Object3D[];
  hung: number[];
}

const nothingMarked = (): Marked => ({ nodes: [], changes: [], untold: [], hung: [] });

export class HeldObjects {
  private readonly sights = new Map<string, Seen>();
  /** What the runtime shows of them this frame, by whose view it is in: its camera. */
  private shown = new Map<string, THREE.PerspectiveCamera>();
  /** The meshes marked now, and by the last frame. */
  private now = new Map<THREE.Object3D, Before>();
  private last = new Map<THREE.Object3D, Before>();
  private marked = nothingMarked();
  /** Placed since the world was composed. */
  private placed = new Set<string>();
  private frame = 0;
  private readonly at = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly turnTo = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();

  constructor(private readonly host: HeldObjectsHost) {}

  /** A frame begins: nothing is held until its views say so ({@link place}). */
  begin(): void {
    this.shown = emptied(this.shown);
    this.frame += 1;
  }

  /**
   * Once a view's camera is set: each object held in it to its place before it, `between` (0–1) its places at the last
   * two steps. (Two views of one camera on their way to different shots may hold the same: it is where the first has it.)
   */
  place(camera: THREE.PerspectiveCamera, held: readonly HeldObject[] | undefined, between: number): void {
    if (held === undefined || held.length === 0) return;
    const { host } = this;
    camera.updateMatrixWorld();
    const wide = Math.tan((camera.fov * Math.PI) / 360) / camera.zoom;
    this.placed = emptied(this.placed);
    for (const h of held) {
      if (this.shown.has(h.id)) continue;
      this.shown.set(h.id, camera);
      // Below another held one: under it as it stands now.
      if (this.belowPlaced(h.id)) {
        host.update();
        this.placed = emptied(this.placed);
      }
      host.world.setWorld(h.id, this.inWorld(camera, h, between).elements);
      this.placed.add(h.id);
      const s = this.sightOf(h.id);
      const across = h.fovY === undefined ? 1 : wide / Math.tan((h.fovY * Math.PI) / 360);
      // One that comes into the picture has no last place in it.
      s.acrossWas = s.frame === this.frame - 1 ? s.across : across;
      s.across = across;
      s.camera = camera;
      s.frame = this.frame;
      // Its nodes at once: whether it is posed and where its effects are asks them before its meshes are marked.
      for (const node of host.nodes(h.id)) setHeldSight(node, s);
    }
    host.update();
  }

  /**
   * Before the batches are grouped: mark what is held, and let go what no longer is. `camera`: the first view's, where
   * what is in no view now would be seen (null: there is no view that holds anything).
   */
  mark(camera: THREE.Camera | null): void {
    const { host, sights } = this;
    const ids = host.ids();
    if (camera === null || (ids.size === 0 && this.shown.size === 0)) {
      if (this.last.size > 0 || this.now.size > 0) this.letGoAll();
      return;
    }
    const again = !this.asMarked(ids);
    if (again) {
      [this.now, this.last] = [emptied(this.last), this.now];
      this.marked = nothingMarked();
    }
    // The objects themselves, then what rides on them: one below another has a sight of its own.
    for (const id of ids) this.hold(id, this.shown.get(id) ?? camera, again);
    for (const [id, own] of this.shown) if (!ids.has(id)) this.hold(id, own, again);
    if (!again) {
      for (const [o, before] of this.now) if (drawsItself(o)) this.keep(o, before);
      return;
    }
    for (const [o, before] of this.last) if (!this.now.has(o)) this.letGo(o, before);
    this.last = emptied(this.last);
    for (const id of sights.keys()) if (!ids.has(id) && !this.shown.has(id)) sights.delete(id);
  }

  dispose(): void {
    this.shown.clear();
    this.letGoAll();
  }

  private sightOf(id: string): Seen {
    let s = this.sights.get(id);
    if (s === undefined) this.sights.set(id, (s = { camera: null, across: 1, acrossWas: 1, frame: -1 }));
    return s;
  }

  private belowPlaced(id: string): boolean {
    if (this.placed.size === 0) return false;
    for (let at = this.host.world.parentOf(id); at !== null && at !== undefined; at = this.host.world.parentOf(at)) if (this.placed.has(at)) return true;
    return false;
  }

  /** Where a held object stands in the world as this camera sees it. */
  private inWorld(camera: THREE.Camera, h: HeldObject, between: number): THREE.Matrix4 {
    const { at, to, turn, turnTo, scale, matrix } = this;
    at.fromArray(h.was, 0);
    turn.fromArray(h.was, 3);
    scale.fromArray(h.was, 7);
    if (h.now !== h.was) {
      at.lerp(to.fromArray(h.now, 0), between);
      turn.slerp(turnTo.fromArray(h.now, 3), between);
      scale.lerp(to.fromArray(h.now, 7), between);
    }
    return matrix.compose(at, turn, scale).premultiply(camera.matrixWorld);
  }

  /** Whether what is held are the very nodes whose meshes were last gone through, and nothing came or went below them. */
  private asMarked(ids: ReadonlySet<string>): boolean {
    const { nodes, changes, untold, hung } = this.marked;
    let k = 0;
    const same = (id: string): boolean => {
      for (const node of this.host.nodes(id)) {
        if (nodes[k] !== node || changes[k] !== node.changes) return false;
        k += 1;
      }
      return true;
    };
    for (const id of ids) if (!same(id)) return false;
    for (const id of this.shown.keys()) if (!ids.has(id) && !same(id)) return false;
    return k === nodes.length && untold.every((o, n) => o.children.length === hung[n]);
  }

  /** `again`: its meshes are gone through. */
  private hold(id: string, camera: THREE.Camera, again: boolean): void {
    const s = this.sightOf(id);
    s.camera = camera;
    for (const node of this.host.nodes(id)) {
      setHeldSight(node, s);
      if (again) this.goThrough(node, s);
    }
  }

  private goThrough(node: HeldNode, s: Seen): void {
    const { marked } = this;
    marked.nodes.push(node);
    marked.changes.push(node.changes);
    if (!this.now.has(node)) this.now.set(node, this.last.get(node) ?? { frustumCulled: node.frustumCulled, castShadow: node.castShadow });
    node.traverse((o) => {
      const draws = drawsItself(o);
      if (draws || (o as THREE.LOD).isLOD === true) {
        marked.untold.push(o);
        marked.hung.push(o.children.length);
      }
      if (draws) this.holdMesh(o, s);
    });
  }

  private holdMesh(o: THREE.Object3D, s: Seen): void {
    const before = this.now.get(o) ?? this.last.get(o) ?? { frustumCulled: o.frustumCulled, castShadow: o.castShadow };
    this.now.set(o, before);
    this.keep(o, before);
    if (setHeldSight(o, s)) this.host.regroup(o);
  }

  /** Always drawn, and without a shadow, whatever others set since. */
  private keep(o: THREE.Object3D, before: Before): void {
    if (o.castShadow) {
      // (Set by others while it is held: what it gets back.)
      before.castShadow = true;
      o.castShadow = false;
      this.host.shadowsChanged();
    }
    o.frustumCulled = false;
    keepFromOcclusion(o, true);
  }

  private letGo(o: THREE.Object3D, before: Before): void {
    setHeldSight(o, null);
    if (!drawsItself(o)) return;
    o.frustumCulled = before.frustumCulled;
    o.castShadow = before.castShadow;
    if (o.castShadow) this.host.shadowsChanged();
    keepFromOcclusion(o, false);
    this.host.regroup(o);
  }

  private letGoAll(): void {
    for (const [o, before] of this.now) this.letGo(o, before);
    this.now.clear();
    this.sights.clear();
    this.marked = nothingMarked();
  }
}
