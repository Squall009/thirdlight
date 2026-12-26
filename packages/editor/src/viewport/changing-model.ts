/**
 * The preview of a model that keeps becoming another one, as its settings
 * move. The one that is shown stays until the next is ready, and the camera
 * stays where it was turned until the thing is much larger or smaller.
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';

import type { PreviewStage, PreviewSubject } from './preview-renderer';
import { sideBySide } from './side-by-side';

/** The way it is first looked at from. */
const FROM = new THREE.Vector3(1, 0.6, 1.2);
/** Sizes are told apart by steps of this many to a doubling: another step, and the camera moves. */
const STEPS = 2;
/** The largest size of a step: the camera stands so far away that all of its sizes fit. */
const largestOf = (step: number): number => 2 ** ((step + 0.5) / STEPS);
/** A little air round it. */
const MARGIN = 1.06;

/** How much nearer than for a ball round a box the camera may stand for all of the box to be in its picture: a flat one fills it too. */
function nearness(box: THREE.Box3, from: THREE.Vector3, camera: THREE.PerspectiveCamera): number {
  const half = (camera.fov * Math.PI) / 360;
  const back = from.clone().normalize();
  const right = new THREE.Vector3(0, 1, 0).cross(back).normalize();
  const up = back.clone().cross(right);
  const size = box.getSize(new THREE.Vector3());
  const away = [-0.5, 0.5].flatMap((x) => [-0.5, 0.5].flatMap((y) => [-0.5, 0.5].map((z) => {
    const corner = new THREE.Vector3(x, y, z).multiply(size);
    return corner.dot(back) + Math.max(Math.abs(corner.dot(up)), Math.abs(corner.dot(right)) / camera.aspect) / Math.tan(half);
  })));
  return (Math.max(...away) * MARGIN * Math.sin(half)) / Math.max(0.1, size.length() / 2);
}

export class ChangingModel implements PreviewSubject {
  readonly key = 'changing-model';
  private stage: PreviewStage | null = null;
  private readonly holder = new THREE.Group();
  private shown: { dispose(): void } | null = null;
  private asked = 0;
  private step: number | null = null;

  attach(stage: PreviewStage): void {
    this.stage = stage;
    stage.scene.add(this.holder);
    stage.setGrid(true);
  }

  /**
   * Show the model that `read` answers once it is there. It answers the model's width, height and depth, or why it cannot
   * be shown; null: another one was asked for meanwhile, and this one is let go of.
   */
  async show(read: () => Promise<{ readonly root: THREE.Object3D; dispose(): void } | string>): Promise<readonly [number, number, number] | string | null> {
    this.asked += 1;
    const mine = this.asked;
    const model = await read();
    const { stage } = this;
    if (stage === null || mine !== this.asked) {
      if (typeof model !== 'string') model.dispose();
      return null;
    }
    if (typeof model === 'string') return model;
    const next = sideBySide(this.holder, [model]);
    this.shown?.dispose();
    this.shown = next;
    const { size } = next.standing[0]!;
    const largest = Math.max(0.01, ...size);
    const step = Math.round(Math.log2(largest) * STEPS);
    if (step !== this.step) {
      const from = this.step === null ? FROM : stage.camera.getWorldDirection(new THREE.Vector3()).negate();
      this.step = step;
      // It stands at the origin, so it grows from there.
      const box = new THREE.Box3().setFromObject(next.root);
      for (const end of [box.min, box.max]) end.multiplyScalar(largestOf(step) / largest);
      stage.frame(box, from, nearness(box, from, stage.camera));
    }
    return size;
  }

  dispose(): void {
    this.shown?.dispose();
    this.shown = null;
    this.holder.removeFromParent();
    this.stage?.setGrid(false);
    this.stage = null;
  }
}
