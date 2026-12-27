/**
 * Where a character is drawn of the place its object has. A matching motion lets the body go where its feet take it, up to
 * a step from the object (`motion-match.ts` of the runtime): of the bones its pose puts in their place, the one with a
 * translation carries it. What has to meet the body, and not the object, asks here.
 */
import type { AnimatorPose } from '@thirdlight/runtime';
import * as THREE from 'three';

/** The bone that carries a model's body: where it rests in its parent, and that one's matrix in the frame of the model's object. */
export interface Carrier {
  readonly node: string;
  readonly rest: THREE.Vector3;
  readonly parent: THREE.Matrix4;
}

const _m = new THREE.Matrix4();
const _rest = new THREE.Vector3();

/** The bone `node` of the model `root`, which hangs right under its object. What is above it is at rest, as its own transforms say. (A model without it stays where its object is.) */
export function carrierOf(root: THREE.Object3D, node: string): Carrier {
  const bone = root.getObjectByName(node);
  if (bone === undefined) return { node, rest: new THREE.Vector3(), parent: new THREE.Matrix4().makeScale(0, 0, 0) };
  const parent = new THREE.Matrix4();
  for (let n = bone.parent; n !== null && n !== root.parent; n = n.parent) parent.premultiply(_m.compose(n.position, n.quaternion, n.scale));
  return { node, rest: bone.position.clone(), parent };
}

/** The name of the bone that carries the body in `pose`, and where it is in its parent (null: the body is where its object is). */
export function carriedIn(pose: AnimatorPose): { readonly node: string; readonly translation: readonly [number, number, number] } | null {
  for (const { node, translation } of pose.placed ?? []) if (translation !== undefined) return { node, translation };
  return null;
}

/** How far over the ground a body is drawn from where its object stands (m, in the world), into `out`: `translation` is where its carrier is, `world` its object's matrix. */
export function strayOf({ rest, parent }: Carrier, translation: readonly [number, number, number], world: THREE.Matrix4, out: THREE.Vector3): THREE.Vector3 {
  _m.multiplyMatrices(world, parent);
  out.fromArray(translation).applyMatrix4(_m).sub(_rest.copy(rest).applyMatrix4(_m));
  out.y = 0;
  return out;
}
