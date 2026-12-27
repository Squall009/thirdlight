/**
 * A camera whose view need not have its middle in the middle of the picture.
 *
 * On a screen that is one picture while its players are together, each player's picture is the size of the whole screen
 * and seen in their part of it alone. Its middle lies in the middle of that part: the lens is moved, as one does to
 * photograph a building without tilting the camera, so nothing in the picture is bent and the pictures of players who
 * look the same way from the same place are the same one.
 */
import * as THREE from 'three';

import { SeenPart } from './seen-part';

export class AimedCamera extends THREE.PerspectiveCamera {
  /** Where the middle of the view lies in the picture, from the picture's own middle: shares of its width (to the right) and of its height (up). */
  readonly aim = new THREE.Vector2();
  /** What of the picture is seen. */
  readonly seen = new SeenPart();

  override updateProjectionMatrix(): void {
    super.updateProjectionMatrix();
    // (three's constructor asks for the matrix before this class has its fields.)
    const aim = this.aim as THREE.Vector2 | undefined;
    if (aim === undefined || (aim.x === 0 && aim.y === 0)) return;
    // A share of the picture is twice as much from −1 to 1, and what is ahead counts negative.
    const e = this.projectionMatrix.elements;
    e[8]! -= 2 * aim.x;
    e[9]! -= 2 * aim.y;
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert();
  }
}

const AHEAD = Object.freeze(new THREE.Vector2());

/** Where the middle of a camera's view lies in its picture ({@link AimedCamera.aim}; any other camera's: in the middle). */
export function aimOf(camera: THREE.Camera): Readonly<THREE.Vector2> {
  return camera instanceof AimedCamera ? camera.aim : AHEAD;
}

/** What is seen of a camera's picture (null: a camera whose picture is always seen whole). */
export function seenOf(camera: THREE.Camera): SeenPart | null {
  return camera instanceof AimedCamera ? camera.seen : null;
}

const _clip = new THREE.Matrix4();

/** The room `camera` looks into, as far as its picture is seen, into `frustum` (its first four planes are the sides). */
export function seenFrustum(camera: THREE.Camera, frustum: THREE.Frustum): THREE.Frustum {
  _clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  frustum.setFromProjectionMatrix(_clip, camera.coordinateSystem, camera.reversedDepth === true);
  const seen = seenOf(camera);
  if (seen === null || seen.whole) return frustum;
  const e = _clip.elements;
  for (let k = 0; k < 4; k += 1) {
    const [a, b, c] = [seen.sides[k * 3]!, seen.sides[k * 3 + 1]!, seen.sides[k * 3 + 2]!];
    const of = (axis: number): number => a * e[axis]! + b * e[axis + 1]! + c * e[axis + 3]!;
    frustum.planes[k]!.setComponents(of(0), of(4), of(8), of(12)).normalize();
  }
  return frustum;
}
