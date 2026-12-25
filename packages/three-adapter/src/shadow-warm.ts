/**
 * Shadow passes drawn only to build their casters' programs, before a frame draws them.
 *
 * They draw held draws alone (a set arriving, a voxel world's shadow stand-ins): a scene of their own lists them as
 * its children without taking them from their parents, and moves none of their matrices (three walks a pass's scene by
 * its children).
 */
import * as THREE from 'three';

export class CastersAlone {
  private readonly scene = new THREE.Scene();
  /** The view the passes are drawn for: it sees every layer (which layer a draw is on is nothing to its program). */
  private readonly camera = new THREE.Camera();

  constructor() {
    this.scene.name = 'shadow warm';
    this.scene.matrixWorldAutoUpdate = false;
    this.camera.layers.enableAll();
  }

  /** Run `passes` over `draws` (of `frameScene`) alone, each shown whatever its own `visible` and frustum test say. */
  draw(frameScene: THREE.Scene, draws: readonly THREE.Object3D[], passes: (scene: THREE.Scene, camera: THREE.Camera) => void): void {
    const { scene, camera } = this;
    // What a draw finds on its scene before its first draw (the culled-instance table a copy set joins, which gives
    // its geometry the layout its program is keyed by) is the frame's scene's.
    scene.userData = frameScene.userData;
    (scene as unknown as { children: THREE.Object3D[] }).children = [...draws];
    const shown: THREE.Object3D[] = [];
    const framed: THREE.Object3D[] = [];
    for (const o of draws) {
      if (!o.visible) {
        o.visible = true;
        shown.push(o);
      }
      if (o.frustumCulled) {
        o.frustumCulled = false;
        framed.push(o);
      }
    }
    try {
      passes(scene, camera);
    } finally {
      for (const o of shown) o.visible = false;
      for (const o of framed) o.frustumCulled = true;
      (scene as unknown as { children: THREE.Object3D[] }).children = [];
      scene.userData = {};
    }
  }
}
