/**
 * What fills a figure's sphere is measured once, and again when something came or went on that figure: not when it did on
 * another one, which happens in most frames of a crowd.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { PoseSeen, type PosedGraph, type PosedNode } from './pose-seen';

/** A camera at the origin that looks along -z, and what its picture shows. */
function view(): { frustums: THREE.Frustum[]; keyCover: null; lights: number[] } {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  camera.updateMatrixWorld();
  return { frustums: [new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))], keyCover: null, lights: [] };
}

const box = (size: number): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshBasicMaterial());

/** A figure of half a metre at `x`, 10 m ahead, and how often what it draws was measured. */
function figure(x: number): { node: PosedNode & { changes: number }; root: THREE.Group; measured(): number } {
  const node = Object.assign(new THREE.Object3D(), { changes: 0 });
  node.position.set(x, 0, -10);
  const root = new THREE.Group();
  root.add(box(0.5));
  node.add(root);
  node.updateMatrixWorld();
  let measured = 0;
  const { traverse } = root;
  root.traverse = (fn) => ((measured += 1), traverse.call(root, fn));
  return { node, root, measured: () => measured };
}

describe('a figure\'s sphere', () => {
  const graph: PosedGraph = { endsBefore: () => false };

  it('is measured again only when what that figure draws is another, and then holds what was put on it', () => {
    const seen = new PoseSeen();
    const [near, beside] = [figure(0), figure(20)];
    const frame = (): [boolean, boolean] => {
      seen.begin(view(), graph, 0);
      const wanted: [boolean, boolean] = [seen.wanted('near', near.node, near.root, false), seen.wanted('beside', beside.node, beside.root, false)];
      seen.end();
      return wanted;
    };
    expect(frame()).toEqual([true, false]);
    for (let i = 0; i < 5; i += 1) {
      near.root.add(box(0.1));
      near.node.changes += 1;
      expect(frame()).toEqual([true, false]);
    }
    expect([near.measured(), beside.measured()]).toEqual([6, 1]);
    // Something long that reaches into the picture.
    beside.root.add(box(30));
    beside.node.changes += 1;
    expect(frame()).toEqual([true, true]);
    expect(beside.measured()).toBe(2);
    beside.root.children.at(-1)!.removeFromParent();
    beside.node.changes += 1;
    expect(frame()).toEqual([true, false]);
  });

  it('is measured again for another model on the same node, and for one that comes back', () => {
    const seen = new PoseSeen();
    const { node, root, measured } = figure(20);
    const wanted = (r: THREE.Object3D): boolean => {
      seen.begin(view(), graph, 0);
      return seen.wanted('one', node, r, false);
    };
    expect(wanted(root)).toBe(false);
    const other = new THREE.Group();
    other.add(box(30));
    node.add(other);
    expect(wanted(other)).toBe(true);
    seen.forget('one');
    expect(wanted(root)).toBe(false);
    expect(measured()).toBe(2);
  });
});
