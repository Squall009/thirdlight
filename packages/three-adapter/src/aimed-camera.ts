/**
 * A camera whose view need not have its middle in the middle of the picture.
 *
 * On a screen that is one picture while its players are together, each player's picture is the size of the whole screen
 * and seen in their part of it alone. Its middle lies in the middle of that part: the lens is moved, as one does to
 * photograph a building without tilting the camera, so nothing in the picture is bent and the pictures of players who
 * look the same way from the same place are the same one.
 */
import * as THREE from 'three';

export class AimedCamera extends THREE.PerspectiveCamera {
  /** Where the middle of the view lies in the picture, from the picture's own middle: shares of its width (to the right) and of its height (up). */
  readonly aim = new THREE.Vector2();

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
