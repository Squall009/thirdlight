/** The pictures one frame's effects are drawn in (a split screen has several): which of them see a play, and from where. */
import * as THREE from 'three/webgpu';

import { EYE } from './view-cull';
import { viewNumberOf } from './view-hidden';

export interface EffectView {
  /** Its bit, by its number. */
  bit: number;
  readonly eye: THREE.Vector3;
  readonly frustum: THREE.Frustum;
}

const bitOf = (camera: THREE.Camera): number => 1 << viewNumberOf(camera);

export class EffectViews {
  readonly all: EffectView[] = [];
  /** Where they are seen from (three numbers each). */
  readonly eyes: number[] = [];
  /** The bits of all of them. */
  every = 0;
  private readonly clip = new THREE.Matrix4();

  /** A frame begins: it is drawn for these cameras. */
  look(cameras: readonly THREE.Camera[], coordinates: THREE.CoordinateSystem): void {
    this.all.length = Math.min(this.all.length, cameras.length);
    this.eyes.length = cameras.length * EYE;
    this.every = 0;
    cameras.forEach((camera, i) => {
      const v = (this.all[i] ??= { bit: 0, eye: new THREE.Vector3(), frustum: new THREE.Frustum() });
      camera.updateMatrixWorld();
      v.frustum.setFromProjectionMatrix(this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), coordinates);
      v.eye.setFromMatrixPosition(camera.matrixWorld).toArray(this.eyes, i * EYE);
      v.bit = bitOf(camera);
      this.every |= v.bit;
    });
  }

  /** Those that have some of `box` in view (their bits). */
  seeing(box: THREE.Box3): number {
    let seen = 0;
    for (const v of this.all) if (v.frustum.intersectsBox(box)) seen |= v.bit;
    return seen;
  }

  /** The one `camera` is that of. */
  of(camera: THREE.Camera): EffectView | undefined {
    const bit = bitOf(camera);
    return this.all.find((v) => v.bit === bit);
  }
}
