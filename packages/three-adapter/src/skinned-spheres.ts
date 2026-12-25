/**
 * The sphere a model's skinned meshes are culled by.
 *
 * Three works out a skinned mesh's own sphere at its first draw, from its bones as they stand then, and keeps it. A
 * model placed away from the origin can come to that draw with its bones already there and the mesh itself not yet:
 * the sphere then lies as far beside the mesh as the mesh from the origin, and the mesh (a level's hair, a sleeve) is
 * culled for good. A sphere of the first pose also loses a small mesh its animation carries off: a head of hair is not
 * where it stood once its character lies down.
 *
 * So it is worked out once per file, at rest and at the origin: one sphere round all its skinned meshes, a margin over
 * them, on each in its own frame. The copies made of the file take it along.
 */
import * as THREE from 'three';

/**
 * How much a character's bind-pose sphere grows (a fraction of its
 * radius): ordinary clips (a swing of the arms, a step) stay inside it.
 */
export const CHARACTER_SPHERE_MARGIN = 0.25;

/** Give every skinned mesh under `root` (a file's scene, without a parent) the sphere round all of them. */
export function setRestSpheres(root: THREE.Object3D): void {
  const meshes: THREE.SkinnedMesh[] = [];
  root.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && meshes.push(o as THREE.SkinnedMesh)));
  if (meshes.length === 0) return;
  root.updateMatrixWorld(true);
  const whole = new THREE.Sphere().makeEmpty();
  const one = new THREE.Sphere();
  for (const m of meshes) {
    m.computeBoundingSphere();
    if (m.boundingSphere !== null && !m.boundingSphere.isEmpty()) whole.union(one.copy(m.boundingSphere).applyMatrix4(m.matrixWorld));
  }
  // Nothing to go by (no positions, or bones that are no numbers): left to three.
  const known = !whole.isEmpty() && Number.isFinite(whole.radius + whole.center.lengthSq());
  whole.radius *= 1 + CHARACTER_SPHERE_MARGIN;
  for (const m of meshes) (m as { boundingSphere: THREE.Sphere | null }).boundingSphere = known ? whole.clone().applyMatrix4(new THREE.Matrix4().copy(m.matrixWorld).invert()) : null;
}
