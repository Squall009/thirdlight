/**
 * Scene world-matrix updates that skip self-managed static subtrees while
 * preserving Three.js's exact `Object3D.updateMatrixWorld` semantics on normal
 * hierarchies.
 *
 * Subtree owners whose placement and origin-rebase paths already call
 * `updateMatrixWorld(true)` on their own objects mark their root with
 * {@link markOwnMatrices}. Normal nodes still propagate `force` identically to
 * Three.js (so holders updated via `updateWorldMatrix(true, false)` still
 * push down to their descendants), while a separate `ancestorChanged` flag
 * tracks whether an explicit force or an actual `matrixWorld` change occurred
 * above a self-managed root.
 */
import * as THREE from 'three';

import { knownFlatScene, notePlacedBelow, placedBelow, stillBelow } from './flat-scene';

/** `object.userData[OWN_MATRICES_KEY] = true`: owner updates this subtree's world matrices on change. */
export const OWN_MATRICES_KEY = '__tlOwnMatrices';

const baseUpdateMatrixWorld = THREE.Object3D.prototype.updateMatrixWorld;

/** Mark `root` as self-managed so non-forced {@link updateSceneMatrices} calls skip its descendants. */
export function markOwnMatrices(root: THREE.Object3D): void {
  root.userData[OWN_MATRICES_KEY] = true;
}

/** Nothing at rest of the scene being walked was written to since it was last looked at: where all below an object rests, nothing asks to be placed. */
let quiet = false;

function walkSceneMatrices(root: THREE.Object3D, force: boolean, ancestorChanged: boolean): void {
  if (root.updateMatrixWorld !== baseUpdateMatrixWorld) {
    root.updateMatrixWorld(force);
    return;
  }
  const children = root.children;
  // At rest (its place set by hand and not since, nothing above it moved): only what is below it may have.
  if (!force && !ancestorChanged && !root.matrixAutoUpdate && !root.matrixWorldNeedsUpdate) {
    if (children.length === 0 || root.userData[OWN_MATRICES_KEY] === true) return;
    if (quiet && stillBelow(root)) return;
    eachBelow(root, false, false);
    return;
  }
  if (root.userData[OWN_MATRICES_KEY] === true) {
    const wasDirty = root.matrixWorldNeedsUpdate;
    const w = root.matrixWorld.elements;
    const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3];
    const w4 = w[4], w5 = w[5], w6 = w[6], w7 = w[7];
    const w8 = w[8], w9 = w[9], w10 = w[10], w11 = w[11];
    const w12 = w[12], w13 = w[13], w14 = w[14], w15 = w[15];
    if (root.matrixAutoUpdate) root.updateMatrix();
    if (root.matrixWorldNeedsUpdate || force || ancestorChanged) {
      if (root.matrixWorldAutoUpdate === true) {
        if (root.parent === null) root.matrixWorld.copy(root.matrix);
        else root.matrixWorld.multiplyMatrices(root.parent.matrixWorld, root.matrix);
      }
      root.matrixWorldNeedsUpdate = false;
    }
    const worldChanged =
      w[0] !== w0 || w[1] !== w1 || w[2] !== w2 || w[3] !== w3 ||
      w[4] !== w4 || w[5] !== w5 || w[6] !== w6 || w[7] !== w7 ||
      w[8] !== w8 || w[9] !== w9 || w[10] !== w10 || w[11] !== w11 ||
      w[12] !== w12 || w[13] !== w13 || w[14] !== w14 || w[15] !== w15;
    if (!ancestorChanged && !wasDirty && !worldChanged) return;
    for (let i = 0, l = children.length; i < l; i += 1) {
      children[i]!.updateMatrixWorld(true);
    }
    return;
  }

  const checkWorld = !ancestorChanged && children.length > 0;
  let w0 = 0, w1 = 0, w2 = 0, w3 = 0;
  let w4 = 0, w5 = 0, w6 = 0, w7 = 0;
  let w8 = 0, w9 = 0, w10 = 0, w11 = 0;
  let w12 = 0, w13 = 0, w14 = 0, w15 = 0;
  const w = root.matrixWorld.elements;
  if (checkWorld) {
    w0 = w[0]!; w1 = w[1]!; w2 = w[2]!; w3 = w[3]!;
    w4 = w[4]!; w5 = w[5]!; w6 = w[6]!; w7 = w[7]!;
    w8 = w[8]!; w9 = w[9]!; w10 = w[10]!; w11 = w[11]!;
    w12 = w[12]!; w13 = w[13]!; w14 = w[14]!; w15 = w[15]!;
  }
  if (root.matrixAutoUpdate) root.updateMatrix();
  let nextAncestorChanged = ancestorChanged;
  if (root.matrixWorldNeedsUpdate || force) {
    if (root.matrixWorldAutoUpdate === true) {
      if (root.parent === null) root.matrixWorld.copy(root.matrix);
      else root.matrixWorld.multiplyMatrices(root.parent.matrixWorld, root.matrix);
    }
    root.matrixWorldNeedsUpdate = false;
    force = true;
    if (
      checkWorld &&
      (w[0] !== w0 || w[1] !== w1 || w[2] !== w2 || w[3] !== w3 ||
        w[4] !== w4 || w[5] !== w5 || w[6] !== w6 || w[7] !== w7 ||
        w[8] !== w8 || w[9] !== w9 || w[10] !== w10 || w[11] !== w11 ||
        w[12] !== w12 || w[13] !== w13 || w[14] !== w14 || w[15] !== w15)
    ) {
      nextAncestorChanged = true;
    }
  }
  // (An object that is placed every time tells all below it to be: where that rests, only another place of it counts.)
  const still = quiet && children.length > 0 && stillBelow(root);
  if (still && !nextAncestorChanged && placedBelow(root)) return;
  eachBelow(root, force, nextAncestorChanged);
  if (still) notePlacedBelow(root);
}

/** The children of `root`; of a scene's, those at rest are left alone (`resting.ts`: they are placed by their owner, and one that asks to be placed says so). */
function eachBelow(root: THREE.Object3D, force: boolean, ancestorChanged: boolean): void {
  const { children } = root;
  const flat = (root as THREE.Scene).isScene === true ? knownFlatScene(root) : null;
  if (flat !== null) flat.eachAwake(children, (o) => walkSceneMatrices(o, force, ancestorChanged));
  else for (let i = 0, l = children.length; i < l; i += 1) walkSceneMatrices(children[i]!, force, ancestorChanged);
}

/** Update world matrices matching `Object3D.updateMatrixWorld(force)`, skipping unchanged self-managed subtrees when `!force`. */
export function updateSceneMatrices(root: THREE.Object3D, force = false): void {
  quiet = knownFlatScene(root)?.quiet === true;
  walkSceneMatrices(root, force, force);
}
