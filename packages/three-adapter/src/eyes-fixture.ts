/** Cameras for the tests of what follows the eye: only where they stand counts. */
import * as THREE from 'three';

/** Cameras that stand at `places` (world metres), a frame's pictures' in their order. */
export function eyesAt(...places: readonly (readonly [number, number, number])[]): THREE.PerspectiveCamera[] {
  return places.map((at) => moveEye(new THREE.PerspectiveCamera(), ...at));
}

/** `camera` stands at (x, y, z) from now on. */
export function moveEye<C extends THREE.Camera>(camera: C, x: number, y = 0, z = 0): C {
  camera.position.set(x, y, z);
  camera.updateMatrixWorld();
  return camera;
}
