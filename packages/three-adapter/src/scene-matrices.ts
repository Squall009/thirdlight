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

import { restingIn } from './flat-scene';

/** `object.userData[OWN_MATRICES_KEY] = true`: owner updates this subtree's world matrices on change. */
export const OWN_MATRICES_KEY = '__tlOwnMatrices';

const baseUpdateMatrixWorld = THREE.Object3D.prototype.updateMatrixWorld;

/** Mark `root` as self-managed so non-forced {@link updateSceneMatrices} calls skip its descendants. */
export function markOwnMatrices(root: THREE.Object3D): void {
  root.userData[OWN_MATRICES_KEY] = true;
}

/**
 * Below `root`, as far as something is left to do there. What draws nothing below it and has both of its matrices
 * written by its owner (each part of a model, by the render graph: most of a scene) takes nothing from a walk, forced or
 * not, so it is not entered. (The scene's own matrix is composed every frame, which forces all of its children.)
 * `resting`: those of which that is known, by their places.
 */
function walkChildren(children: readonly THREE.Object3D[], force: boolean, ancestorChanged: boolean, resting: readonly (THREE.Object3D | undefined)[] | null = null): void {
  for (let i = 0, l = children.length; i < l; i += 1) {
    const c = children[i]!;
    if (resting !== null && resting[i] === c) continue;
    if (!c.matrixAutoUpdate && !c.matrixWorldAutoUpdate && c.children.length === 0 && c.updateMatrixWorld === baseUpdateMatrixWorld) {
      if (c.matrixWorldNeedsUpdate) c.matrixWorldNeedsUpdate = false;
    } else walkSceneMatrices(c, force, ancestorChanged);
  }
}

function walkSceneMatrices(root: THREE.Object3D, force: boolean, ancestorChanged: boolean, resting: readonly (THREE.Object3D | undefined)[] | null = null): void {
  if (root.updateMatrixWorld !== baseUpdateMatrixWorld) {
    root.updateMatrixWorld(force);
    return;
  }
  const children = root.children;
  // At rest (its place set by hand and not since, nothing above it moved): only what is below it may have.
  if (!force && !ancestorChanged && !root.matrixAutoUpdate && !root.matrixWorldNeedsUpdate) {
    if (children.length === 0 || root.userData[OWN_MATRICES_KEY] === true) return;
    walkChildren(children, false, false, resting);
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
  walkChildren(children, force, nextAncestorChanged, resting);
}

/** Update world matrices matching `Object3D.updateMatrixWorld(force)`, skipping unchanged self-managed subtrees when `!force`. */
export function updateSceneMatrices(root: THREE.Object3D, force = false): void {
  walkSceneMatrices(root, force, force, restingIn(root));
}
