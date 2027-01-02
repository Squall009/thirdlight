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

interface OwnMatricesCarrier extends THREE.Object3D {
  _tlOwnMatrices?: boolean;
}

/** Mark `root` as self-managed so non-forced {@link updateSceneMatrices} calls skip its descendants. */
export function markOwnMatrices(root: THREE.Object3D): void {
  root.userData[OWN_MATRICES_KEY] = true;
  (root as OwnMatricesCarrier)._tlOwnMatrices = true;
}

function isIdentityMat(e: readonly number[]): boolean {
  return (
    e[0] === 1 && e[1] === 0 && e[2] === 0 && e[3] === 0 &&
    e[4] === 0 && e[5] === 1 && e[6] === 0 && e[7] === 0 &&
    e[8] === 0 && e[9] === 0 && e[10] === 1 && e[11] === 0 &&
    e[12] === 0 && e[13] === 0 && e[14] === 0 && e[15] === 1
  );
}

function copyMat16(src: readonly number[], dst: number[]): void {
  dst[0] = src[0]!; dst[1] = src[1]!; dst[2] = src[2]!; dst[3] = src[3]!;
  dst[4] = src[4]!; dst[5] = src[5]!; dst[6] = src[6]!; dst[7] = src[7]!;
  dst[8] = src[8]!; dst[9] = src[9]!; dst[10] = src[10]!; dst[11] = src[11]!;
  dst[12] = src[12]!; dst[13] = src[13]!; dst[14] = src[14]!; dst[15] = src[15]!;
}

function mulParentLocal(a: readonly number[], b: readonly number[], out: number[]): void {
  if (isIdentityMat(a)) {
    copyMat16(b, out);
    return;
  }
  const a00 = a[0]!, a01 = a[4]!, a02 = a[8]!, a03 = a[12]!;
  const a10 = a[1]!, a11 = a[5]!, a12 = a[9]!, a13 = a[13]!;
  const a20 = a[2]!, a21 = a[6]!, a22 = a[10]!, a23 = a[14]!;
  if (a[3] === 0 && a[7] === 0 && a[11] === 0 && a[15] === 1 && b[3] === 0 && b[7] === 0 && b[11] === 0 && b[15] === 1) {
    let b0 = b[0]!, b1 = b[1]!, b2 = b[2]!;
    out[0] = a00 * b0 + a01 * b1 + a02 * b2;
    out[1] = a10 * b0 + a11 * b1 + a12 * b2;
    out[2] = a20 * b0 + a21 * b1 + a22 * b2;
    out[3] = 0;
    b0 = b[4]!; b1 = b[5]!; b2 = b[6]!;
    out[4] = a00 * b0 + a01 * b1 + a02 * b2;
    out[5] = a10 * b0 + a11 * b1 + a12 * b2;
    out[6] = a20 * b0 + a21 * b1 + a22 * b2;
    out[7] = 0;
    b0 = b[8]!; b1 = b[9]!; b2 = b[10]!;
    out[8] = a00 * b0 + a01 * b1 + a02 * b2;
    out[9] = a10 * b0 + a11 * b1 + a12 * b2;
    out[10] = a20 * b0 + a21 * b1 + a22 * b2;
    out[11] = 0;
    b0 = b[12]!; b1 = b[13]!; b2 = b[14]!;
    out[12] = a00 * b0 + a01 * b1 + a02 * b2 + a03;
    out[13] = a10 * b0 + a11 * b1 + a12 * b2 + a13;
    out[14] = a20 * b0 + a21 * b1 + a22 * b2 + a23;
    out[15] = 1;
    return;
  }
  const a30 = a[3]!, a31 = a[7]!, a32 = a[11]!, a33 = a[15]!;
  for (let c = 0; c < 16; c += 4) {
    const b0 = b[c]!, b1 = b[c + 1]!, b2 = b[c + 2]!, b3 = b[c + 3]!;
    out[c] = a00 * b0 + a01 * b1 + a02 * b2 + a03 * b3;
    out[c + 1] = a10 * b0 + a11 * b1 + a12 * b2 + a13 * b3;
    out[c + 2] = a20 * b0 + a21 * b1 + a22 * b2 + a23 * b3;
    out[c + 3] = a30 * b0 + a31 * b1 + a32 * b2 + a33 * b3;
  }
}

/**
 * Below `root`, as far as something is left to do there. What draws nothing below it and has both of its matrices
 * written by its owner (each part of a model, by the render graph: most of a scene) takes nothing from a walk, forced or
 * not, so it is not entered. (The scene's own matrix is composed every frame, which forces all of its children.)
 * `resting`: those of which that is known, by their places.
 */
function walkRootChildren(children: readonly THREE.Object3D[], force: boolean, ancestorChanged: boolean, resting: readonly (THREE.Object3D | undefined)[]): void {
  for (let i = 0, l = children.length; i < l; i += 1) {
    const c = children[i]!;
    if (resting[i] === c) continue;
    if (!c.matrixAutoUpdate && !c.matrixWorldAutoUpdate && c.children.length === 0 && c.updateMatrixWorld === baseUpdateMatrixWorld) {
      if (c.matrixWorldNeedsUpdate) c.matrixWorldNeedsUpdate = false;
    } else walkSceneMatrices(c, force, ancestorChanged, null);
  }
}

function walkChildren(children: readonly THREE.Object3D[], force: boolean, ancestorChanged: boolean): void {
  for (let i = 0, l = children.length; i < l; i += 1) {
    const c = children[i]!;
    if (!c.matrixAutoUpdate && !c.matrixWorldAutoUpdate && c.children.length === 0 && c.updateMatrixWorld === baseUpdateMatrixWorld) {
      if (c.matrixWorldNeedsUpdate) c.matrixWorldNeedsUpdate = false;
    } else walkSceneMatrices(c, force, ancestorChanged, null);
  }
}

function walkSceneMatrices(root: THREE.Object3D, force: boolean, ancestorChanged: boolean, resting: readonly (THREE.Object3D | undefined)[] | null = null): void {
  if (root.updateMatrixWorld !== baseUpdateMatrixWorld) {
    root.updateMatrixWorld(force);
    return;
  }
  const children = root.children;
  const ownMat = (root as OwnMatricesCarrier)._tlOwnMatrices === true || root.userData[OWN_MATRICES_KEY] === true;
  // At rest (its place set by hand and not since, nothing above it moved): only what is below it may have.
  if (!force && !ancestorChanged && !root.matrixAutoUpdate && !root.matrixWorldNeedsUpdate) {
    if (children.length === 0 || ownMat) return;
    if (resting !== null) walkRootChildren(children, false, false, resting);
    else walkChildren(children, false, false);
    return;
  }
  if (ownMat) {
    if (children.length === 0) {
      if (root.matrixAutoUpdate) root.updateMatrix();
      if (root.matrixWorldNeedsUpdate || force || ancestorChanged) {
        if (root.matrixWorldAutoUpdate === true) {
          if (root.parent === null) copyMat16(root.matrix.elements, root.matrixWorld.elements);
          else mulParentLocal(root.parent.matrixWorld.elements, root.matrix.elements, root.matrixWorld.elements);
        }
        root.matrixWorldNeedsUpdate = false;
      }
      return;
    }
    const wasDirty = root.matrixWorldNeedsUpdate;
    const w = root.matrixWorld.elements;
    const w0 = w[0], w1 = w[1], w2 = w[2], w3 = w[3];
    const w4 = w[4], w5 = w[5], w6 = w[6], w7 = w[7];
    const w8 = w[8], w9 = w[9], w10 = w[10], w11 = w[11];
    const w12 = w[12], w13 = w[13], w14 = w[14], w15 = w[15];
    if (root.matrixAutoUpdate) root.updateMatrix();
    if (root.matrixWorldNeedsUpdate || force || ancestorChanged) {
      if (root.matrixWorldAutoUpdate === true) {
        if (root.parent === null) copyMat16(root.matrix.elements, w);
        else mulParentLocal(root.parent.matrixWorld.elements, root.matrix.elements, w);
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
      if (root.parent === null) copyMat16(root.matrix.elements, w);
      else mulParentLocal(root.parent.matrixWorld.elements, root.matrix.elements, w);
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
  if (children.length === 0) return;
  if (resting !== null) walkRootChildren(children, force, nextAncestorChanged, resting);
  else walkChildren(children, force, nextAncestorChanged);
}

/** Update world matrices matching `Object3D.updateMatrixWorld(force)`, skipping unchanged self-managed subtrees when `!force`. */
export function updateSceneMatrices(root: THREE.Object3D, force = false): void {
  walkSceneMatrices(root, force, force, restingIn(root));
}
