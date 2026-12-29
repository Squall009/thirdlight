/**
 * Matrices keep bare numbers in V8, whatever other lists the page reads: seen with V8's own functions, in a test of the
 * repository because the package may not import Node's.
 */
import { setFlagsFromString } from 'node:v8';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { installPlainMatrices } from '../packages/three-adapter/src/plain-matrices';

/** A function of V8's own, by its text (its `%` functions are known from here on). */
const native = <A, R>(body: string): ((of: A) => R) => {
  setFlagsFromString('--allow-natives-syntax');
  return new Function('of', body) as (of: A) => R;
};
/** Whether every entry of a list is an object of its own. */
const boxed = native<readonly number[], boolean>('return %HasObjectElements(of)');
const prepared = native<unknown, void>('%PrepareFunctionForOptimization(of)');
const optimized = native<unknown, void>('%OptimizeFunctionOnNextCall(of)');

describe('matrices keep bare numbers', () => {
  it('a matrix read for its columns keeps them, also where lists of another thread were read before', () => {
    // As a list comes out of a message: every entry an object.
    const told = structuredClone([1.5, 2.5, 3.5]);
    expect(boxed(told)).toBe(true);
    // `fromArray` as machine code made for both kinds of list, as it is in time in every game.
    const v = new THREE.Vector3();
    const both = (): void => {
      for (let i = 0; i < 20; i += 1) {
        v.fromArray(told);
        v.fromArray([0.5, i + 0.25, 1.5]);
      }
    };
    prepared(THREE.Vector3.prototype.fromArray);
    both();
    optimized(THREE.Vector3.prototype.fromArray);
    both();

    installPlainMatrices();
    const m = new THREE.Matrix4().makeRotationY(0.5).setPosition(1.5, 2.5, 3.5);
    v.setFromMatrixColumn(m, 1);
    new THREE.Matrix4().extractRotation(m);
    const n = new THREE.Matrix3().getNormalMatrix(m);
    v.setFromMatrix3Column(n, 1);
    const copies = [m.clone(), n.clone(), new THREE.Matrix4().multiplyMatrices(m, m.clone())];
    for (const kept of [m, n, ...copies]) expect(boxed(kept.elements)).toBe(false);
  });
});
