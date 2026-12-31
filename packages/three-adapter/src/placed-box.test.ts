import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { unionPlacedBox } from './placed-box';

/** A fraction that repeats from run to run. */
const at = (n: number): number => {
  const v = Math.sin(n * 127.1) * 43758.5453;
  return v - Math.floor(v);
};

describe('a box placed by a matrix', () => {
  it('is the one round its eight corners, turned, mirrored and scaled as it may be', () => {
    for (let k = 0; k < 200; k += 1) {
      const r = (n: number, span: number): number => (at(k * 31 + n) - 0.5) * 2 * span;
      const box = new THREE.Box3().setFromPoints([new THREE.Vector3(r(1, 3), r(2, 3), r(3, 3)), new THREE.Vector3(r(4, 3), r(5, 3), r(6, 3))]);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(r(7, 900), r(8, 60), r(9, 900)),
        new THREE.Quaternion(r(10, 1), r(11, 1), r(12, 1), r(13, 1)).normalize(),
        new THREE.Vector3(r(14, 2), r(15, 2), r(16, 2)),
      );
      // (A shear too: what a turned part below a part scaled unevenly has.)
      if (k % 2 === 1) m.multiply(new THREE.Matrix4().makeRotationY(r(17, 3))).multiply(new THREE.Matrix4().makeScale(1, 3, 0.5));
      const got = unionPlacedBox(new THREE.Box3(), box, m);
      const want = box.clone().applyMatrix4(m);
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(got.min[axis]).toBeCloseTo(want.min[axis], 9);
        expect(got.max[axis]).toBeCloseTo(want.max[axis], 9);
      }
    }
  });

  it('is taken into what is there', () => {
    const out = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const unit = new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 1, 1));
    expect(unionPlacedBox(out, unit, new THREE.Matrix4().makeTranslation(4, -3, 0))).toBe(out);
    expect([...out.min, ...out.max]).toEqual([-1, -3, -1, 5, 1, 1]);
    unionPlacedBox(out, unit, new THREE.Matrix4());
    expect([...out.min, ...out.max]).toEqual([-1, -3, -1, 5, 1, 1]);
  });
});
