/**
 * Models side by side on one floor, in the order they are given: how one is
 * and how it would be, at the same scale. The preview stage frames and turns
 * them together.
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';

import type { PreviewObject } from './preview-subjects';

export interface StandingModel {
  /** Its width, height and depth, in metres. */
  readonly size: readonly [width: number, height: number, depth: number];
  /** Where its name goes: the middle of its foot. */
  readonly foot: THREE.Vector3;
}

/** The free space between two of them, as a share of the wider one. */
const GAP = 0.25;

/** Put `models` next to each other under `parent`; each is let go of when the row is. */
export function sideBySide(parent: THREE.Object3D, models: readonly { readonly root: THREE.Object3D; dispose(): void }[]): PreviewObject & { readonly standing: readonly StandingModel[] } {
  const row = new THREE.Group();
  parent.add(row);
  const boxes = models.map(({ root }) => {
    const holder = new THREE.Group();
    holder.add(root);
    row.add(holder);
    holder.updateMatrixWorld(true);
    return { holder, box: new THREE.Box3().setFromObject(root) };
  });
  const widths = boxes.map(({ box }) => (box.isEmpty() ? 0 : box.max.x - box.min.x));
  const gap = GAP * Math.max(...widths, 0);
  let x = -(widths.reduce((n, w) => n + w, 0) + gap * (models.length - 1)) / 2;
  const standing = boxes.map(({ holder, box }, i): StandingModel => {
    const width = widths[i]!;
    const middle = x + width / 2;
    x += width + gap;
    if (box.isEmpty()) return { size: [0, 0, 0], foot: new THREE.Vector3(middle, 0, 0) };
    // On the floor, wherever its file puts its own origin.
    holder.position.set(middle - (box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);
    const size = box.getSize(new THREE.Vector3());
    return { size: [size.x, size.y, size.z], foot: new THREE.Vector3(middle, 0, size.z / 2) };
  });
  row.updateMatrixWorld(true);
  return {
    root: row,
    from: new THREE.Vector3(0.35, 0.4, 1),
    standing,
    dispose: () => {
      row.removeFromParent();
      for (const m of models) m.dispose();
    },
  };
}
