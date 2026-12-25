/**
 * A camera that moves by whole pixels of the game's art. Between two of them a pixel picture has columns of two widths,
 * and while the view slides slowly they change one after the other. Where a camera says how many such pixels a metre is
 * (`virtualCamera.pixelsPerMetre`), what it moves over the picture at its target's distance goes by whole ones.
 *
 * Only what is drawn is stepped: the simulation's camera moves as ever, and the one drawn stays within half a step of
 * it. What the camera moves together with its target is not stepped either: that picture stands still on the screen,
 * and steps would make it tremble. They are for what the camera moves by itself: a pan over somebody who stands, the
 * ease that catches up with them.
 */
import * as THREE from 'three';
import type { VirtualCameraComponent } from '@thirdlight/project-model';
import type { CameraViewInfo } from '@thirdlight/runtime';

/** What is left of the way to the simulation's camera after a frame that takes no steps (a blend to another camera). */
const LEFT_A_FRAME = 0.9;

const AXES = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)] as const;
const _axis = new THREE.Vector3();
const _ahead = new THREE.Vector3();
const _seen = new THREE.Vector3();
const _own = new THREE.Vector3();
const _place = new THREE.Matrix4();
const _at = new THREE.Vector3();

type View = Partial<Pick<CameraViewInfo, 'live' | 'blend' | 'target' | 'focus'>>;

export class CameraSteps {
  /** How far the drawn camera is behind the simulation's, to its right and up (m). */
  private readonly behind = [0, 0];
  /** The camera of the frame before, where it stood and looked, and where what it followed was drawn (null: it followed nothing). */
  private last: { live: string | null; position: THREE.Vector3; ahead: THREE.Vector3; target: { id: string; at: THREE.Vector3 } | null } | null = null;

  /** Move `camera`, placed as the simulation has it, to where `view` is drawn: `docs` has its camera's settings, `graph` where its target is drawn. */
  follow(camera: THREE.Camera, view: View, docs: { get(id: string): { readonly components: object } | undefined }, graph: { worldMatrixOf(id: string, out: THREE.Matrix4): boolean }): void {
    const live = docs.get(view.live ?? '')?.components as { readonly virtualCamera?: VirtualCameraComponent } | undefined;
    const pixels = live?.virtualCamera?.pixelsPerMetre;
    const there = view.target !== undefined && graph.worldMatrixOf(view.target, _place);
    this.apply(camera, view, pixels === undefined ? 0 : 1 / pixels, there ? _at.setFromMatrixPosition(_place) : null);
  }

  /**
   * Move `camera`, placed as the simulation has it, to where it is drawn. `step`: a pixel of the art (m; 0: the camera
   * takes no steps). `targetAt`: where the view's target is drawn (null: it has none).
   */
  apply(camera: THREE.Camera, view: View, step: number, targetAt: THREE.Vector3 | null): void {
    const { position, quaternion } = camera;
    const { behind, last } = this;
    const live = view.live ?? null;
    const blends = (view.blend ?? null) !== null;
    _ahead.set(0, 0, -1).applyQuaternion(quaternion);
    if (last === null || (last.live !== live && !blends)) behind.fill(0);
    else if (step === 0 || blends) AXES.forEach((_, i) => (behind[i]! *= LEFT_A_FRAME));
    else {
      // From where the middle of the picture was at the target's distance (a turn moves it as a pan does).
      _seen.copy(position).sub(last.position).addScaledVector(last.ahead, -(view.focus?.distance ?? 0));
      const follows = targetAt !== null && last.target !== null && last.target.id === view.target;
      if (follows) _own.copy(targetAt).sub(last.target!.at);
      AXES.forEach((side, i) => {
        _axis.copy(side).applyQuaternion(quaternion);
        const moved = _seen.dot(_axis);
        const own = follows ? _own.dot(_axis) : 0;
        const together = moved * own > 0 ? Math.sign(moved) * Math.min(Math.abs(moved), Math.abs(own)) : 0;
        const left = behind[i]! + moved - together;
        behind[i] = Math.abs(left) > step / 2 ? left - Math.round(left / step) * step : left;
      });
    }
    this.last = { live, position: (last?.position ?? new THREE.Vector3()).copy(position), ahead: (last?.ahead ?? new THREE.Vector3()).copy(_ahead), target: targetAt === null || view.target === undefined ? null : { id: view.target, at: targetAt.clone() } };
    AXES.forEach((side, i) => position.addScaledVector(_axis.copy(side).applyQuaternion(quaternion), -behind[i]!));
  }
}
