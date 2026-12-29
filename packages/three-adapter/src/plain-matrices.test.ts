import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { installPlainMatrices } from './plain-matrices';

const column4 = THREE.Vector3.prototype.setFromMatrixColumn;
const column3 = THREE.Vector3.prototype.setFromMatrix3Column;

// What V8 keeps the numbers as is looked at in tests/plain-matrices.test.ts.
describe('matrices read apart from other lists', () => {
  it('gives what three gives: every column, and copies that are their own', () => {
    installPlainMatrices();
    installPlainMatrices();
    const m = new THREE.Matrix4().compose(new THREE.Vector3(1.5, -2.25, 3.125), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -1.1, 0.7)), new THREE.Vector3(1.5, 0.5, 2.5));
    const n = new THREE.Matrix3().getNormalMatrix(m);
    for (let i = 0; i < 4; i += 1) expect(new THREE.Vector3().setFromMatrixColumn(m, i).toArray()).toEqual(column4.call(new THREE.Vector3(), m, i).toArray());
    for (let i = 0; i < 3; i += 1) expect(new THREE.Vector3().setFromMatrix3Column(n, i).toArray()).toEqual(column3.call(new THREE.Vector3(), n, i).toArray());
    const v = new THREE.Vector3();
    expect(v.setFromMatrixColumn(m, 0)).toBe(v);
    expect(v.setFromMatrix3Column(n, 0)).toBe(v);
    const m2 = m.clone();
    const n2 = n.clone();
    expect(m2).toBeInstanceOf(THREE.Matrix4);
    expect(n2).toBeInstanceOf(THREE.Matrix3);
    expect(m2.elements).toEqual(m.elements);
    expect(n2.elements).toEqual(n.elements);
    m2.elements[0] = 9;
    n2.elements[0] = 9;
    expect(m.elements[0]).not.toBe(9);
    expect(n.elements[0]).not.toBe(9);
  });
});
