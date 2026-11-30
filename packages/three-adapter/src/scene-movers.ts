/**
 * What moved since the last drawn frame, as spheres (x, y, z, r): the shadow
 * atlas draws again the maps of the shadowed lamps they are near.
 *
 * It hears the render graph's membership: a listed mesh (not three's
 * instanced meshes: their copies are noted by whoever writes them, through
 * `noteMoved`) that the graph moves is noted at once; one that moves on its
 * own (a skinned mesh, one whose matrix updates itself) is looked at only
 * when `movers` is asked, so a page without shadowed lamps never pays for it.
 */
import * as THREE from 'three';

import type { BatchMembership } from './batching';

const _v = new THREE.Vector3();

export class SceneMovers implements BatchMembership {
  /** The listed meshes, and whether each moves without the graph telling. */
  private readonly tracked = new Map<THREE.Object3D, boolean>();
  private readonly dynamics = new Set<THREE.Object3D>();
  /** Where each dynamic mesh was when last looked at. */
  private readonly lastAt = new WeakMap<THREE.Object3D, THREE.Vector3>();
  /** Spheres of what moved the frame before (what `movers` answers) and this frame (filling). */
  private moving: number[] = [];
  private movingFrame: number[] = [];
  /** Whether `movers` looked at the dynamic meshes since the last drawn frame. */
  private scanned = false;

  listed(o: THREE.Object3D): void {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true || (m as THREE.InstancedMesh).isInstancedMesh === true) return;
    const dynamic = (o as THREE.SkinnedMesh).isSkinnedMesh === true || o.matrixWorldAutoUpdate || o.matrixAutoUpdate;
    this.tracked.set(o, dynamic);
    if (dynamic) this.dynamics.add(o);
  }

  unlisted(o: THREE.Object3D): void {
    this.tracked.delete(o);
    this.dynamics.delete(o);
  }

  moved(o: THREE.Object3D): void {
    if (this.tracked.has(o)) this.noteMover(o, this.movingFrame);
  }

  dropped(o: THREE.Object3D): void {
    this.unlisted(o);
  }

  /** Spheres (x, y, z, r) of what moved outside the render graph's hearing (copies of an instance set written in place). */
  noteMoved(spheres: ArrayLike<number>): void {
    for (let i = 0; i < spheres.length; i++) this.movingFrame.push(spheres[i]!);
  }

  /** Once a drawn frame: what moved since the last one becomes what `movers` answers. */
  update(): void {
    [this.moving, this.movingFrame] = [this.movingFrame, this.moving];
    this.movingFrame.length = 0;
    this.scanned = false;
  }

  /** Spheres (x, y, z, r) of the meshes that moved since the last drawn frame. */
  movers(): ArrayLike<number> {
    if (!this.scanned) {
      this.scanned = true;
      for (const o of this.dynamics) {
        const e = o.matrixWorld.elements;
        const at = this.lastAt.get(o);
        if (at !== undefined && at.x === e[12] && at.y === e[13] && at.z === e[14] && (o as THREE.SkinnedMesh).isSkinnedMesh !== true) continue;
        if (at === undefined) this.lastAt.set(o, new THREE.Vector3(e[12], e[13], e[14]));
        else at.set(e[12]!, e[13]!, e[14]!);
        this.noteMover(o, this.moving);
      }
    }
    return this.moving;
  }

  private noteMover(o: THREE.Object3D, into: number[]): void {
    const geo = (o as THREE.Mesh).geometry;
    if (geo === undefined) return;
    if (geo.boundingSphere === null) geo.computeBoundingSphere();
    const bs = geo.boundingSphere;
    if (bs === null) return;
    _v.copy(bs.center).applyMatrix4(o.matrixWorld);
    into.push(_v.x, _v.y, _v.z, bs.radius * o.matrixWorld.getMaxScaleOnAxis());
  }
}
