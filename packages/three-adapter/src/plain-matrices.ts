/**
 * A matrix keeps its numbers as bare numbers.
 *
 * V8 keeps a list of numbers as the bare numbers, until code that has also read lists of the general kind (each entry
 * an object of its own) reads it: that code makes the general kind of it for good, and every number written to it from
 * then on is a new object. Each list that came from another thread is of the general kind: a model's JSON, what the
 * simulation tells. three reads a matrix's columns by the same `fromArray` it reads those with, so a matrix read
 * there became of the general kind, then each one multiplied with it, and so on: 44,000 of the 175,000 matrices of a town with
 * people. Multiplying, reading and uploading them took two to three times as long, and thousands of objects a frame
 * were left to tidy up.
 *
 * Here a matrix's numbers are read by code that reads nothing but matrices. What it gives is what three gives.
 */
import * as THREE from 'three';

let installed = false;

/** Keep the numbers of matrices from code that reads other lists (idempotent; before the first model is read). */
export function installPlainMatrices(): void {
  if (installed) return;
  installed = true;
  THREE.Vector3.prototype.setFromMatrixColumn = function setFromMatrixColumn(this: THREE.Vector3, m: THREE.Matrix4, index: number): THREE.Vector3 {
    const e = m.elements;
    const at = index * 4;
    this.x = e[at]!;
    this.y = e[at + 1]!;
    this.z = e[at + 2]!;
    return this;
  } as typeof THREE.Vector3.prototype.setFromMatrixColumn;
  THREE.Vector3.prototype.setFromMatrix3Column = function setFromMatrix3Column(this: THREE.Vector3, m: THREE.Matrix3, index: number): THREE.Vector3 {
    const e = m.elements;
    const at = index * 3;
    this.x = e[at]!;
    this.y = e[at + 1]!;
    this.z = e[at + 2]!;
    return this;
  } as typeof THREE.Vector3.prototype.setFromMatrix3Column;
  THREE.Matrix4.prototype.clone = function clone(this: THREE.Matrix4): THREE.Matrix4 {
    return new THREE.Matrix4().copy(this);
  } as typeof THREE.Matrix4.prototype.clone;
  THREE.Matrix3.prototype.clone = function clone(this: THREE.Matrix3): THREE.Matrix3 {
    return new THREE.Matrix3().copy(this);
  } as typeof THREE.Matrix3.prototype.clone;
}
