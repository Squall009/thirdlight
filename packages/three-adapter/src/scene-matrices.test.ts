/**
 * Scene matrix traversal skipping self-managed static subtrees while
 * preserving Three.js's update semantics for normal hierarchies and
 * propagating ancestor moves.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { flatSceneOf } from './flat-scene';
import type { PassedBy } from './resting-draws';
import { markOwnMatrices, updateSceneMatrices } from './scene-matrices';

describe('updateSceneMatrices', () => {
  it('updates normal hierarchies identically to Object3D.updateMatrixWorld', () => {
    const a = new THREE.Scene();
    const b = new THREE.Scene();
    for (const s of [a, b]) {
      const parent = new THREE.Group();
      parent.position.set(2, 3, 4);
      const child = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      child.position.set(5, -1, 2);
      child.rotation.y = 0.5;
      parent.add(child);
      s.add(parent);
    }
    a.updateMatrixWorld();
    updateSceneMatrices(b);
    expect(b.children[0]!.children[0]!.matrixWorld.elements).toEqual(a.children[0]!.children[0]!.matrixWorld.elements);
  });

  it('skips recursing into self-managed subtrees when unforced (even with matrixAutoUpdate=true) and still recurses when forced by a parent move', () => {
    const scene = new THREE.Scene();
    const owned = new THREE.Group();
    markOwnMatrices(owned);
    const child = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    child.position.set(1, 0, 0);
    owned.add(child);
    scene.add(owned);

    // Initial pass populates world matrices.
    scene.updateMatrixWorld(true);
    expect(child.matrixWorld.elements[12]).toBe(1);

    // Child mutates without owner updating it: unforced walk skips descendants of owned root even when scene/owned keep matrixAutoUpdate=true.
    child.position.set(9, 0, 0);
    updateSceneMatrices(scene);
    expect(child.matrixWorld.elements[12]).toBe(1);

    // Moving the ancestor forces recursion into the self-managed subtree.
    owned.position.set(10, 0, 0);
    updateSceneMatrices(scene);
    expect(child.matrixWorld.elements[12]).toBe(19);
  });

  it('updates descendants of a normal holder that previously called updateWorldMatrix(true, false)', () => {
    const a = new THREE.Scene();
    const b = new THREE.Scene();
    for (const s of [a, b]) {
      const holder = new THREE.Group();
      const bone = new THREE.Group();
      bone.position.set(1, 2, 3);
      holder.add(bone);
      s.add(holder);
      holder.position.set(40, 2, -30);
      holder.updateWorldMatrix(true, false);
      expect(bone.matrixWorld.elements[12]).toBe(0);
    }
    a.updateMatrixWorld();
    updateSceneMatrices(b);
    expect(b.children[0]!.children[0]!.matrixWorld.elements).toEqual(a.children[0]!.children[0]!.matrixWorld.elements);
    expect(b.children[0]!.children[0]!.matrixWorld.elements[12]).toBe(41);
  });

  it('propagates scene moves into self-managed subtrees and updates fresh self-managed roots under non-identity parents', () => {
    const scene = new THREE.Scene();
    const owned = new THREE.Group();
    markOwnMatrices(owned);
    const child = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    child.position.set(1, 0, 0);
    owned.add(child);
    scene.add(owned);
    scene.updateMatrixWorld(true);
    expect(child.matrixWorld.elements[12]).toBe(1);

    // Moving scene propagates into the self-managed subtree.
    scene.position.set(5, 0, 0);
    updateSceneMatrices(scene);
    expect(child.matrixWorld.elements[12]).toBe(6);

    // A fresh self-managed root attached under a non-identity parent updates its children on the first walk.
    const parent = new THREE.Group();
    parent.position.set(20, 0, 0);
    scene.add(parent);
    scene.updateMatrixWorld(true);

    const freshOwned = new THREE.Group();
    markOwnMatrices(freshOwned);
    const freshChild = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    freshChild.position.set(3, 0, 0);
    freshOwned.add(freshChild);
    parent.add(freshOwned);
    updateSceneMatrices(scene);
    expect(freshChild.matrixWorld.elements[12]).toBe(28);
  });

  it('delegates to subclass updateMatrixWorld overrides such as SkinnedMesh and Camera', () => {
    const a = new THREE.Scene();
    const b = new THREE.Scene();
    const skinnedPair: THREE.SkinnedMesh[] = [];
    const camPair: THREE.PerspectiveCamera[] = [];
    for (const s of [a, b]) {
      const holder = new THREE.Group();
      holder.position.set(12, -3, 7);
      const skinned = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
      cam.position.set(2, 4, -6);
      holder.add(skinned, cam);
      s.add(holder);
      skinnedPair.push(skinned);
      camPair.push(cam);
    }
    a.updateMatrixWorld();
    updateSceneMatrices(b);
    expect(skinnedPair[1]!.bindMatrixInverse.elements).toEqual(skinnedPair[0]!.bindMatrixInverse.elements);
    expect(camPair[1]!.matrixWorldInverse.elements).toEqual(camPair[0]!.matrixWorldInverse.elements);
    expect(skinnedPair[1]!.bindMatrixInverse.elements[12]).toBeCloseTo(-12, 6);
  });

  it('leaves the same matrices as three where groups placed by hand hold nodes that move themselves', () => {
    const build = (): { scene: THREE.Scene; rest: THREE.Group; deep: THREE.Object3D; leaf: THREE.Object3D } => {
      const scene = new THREE.Scene();
      const rest = new THREE.Group();
      rest.position.set(3, 0, 0);
      const deep = new THREE.Group();
      deep.position.set(0, 2, 0);
      const leaf = new THREE.Object3D();
      leaf.position.set(0, 0, 1);
      for (const o of [rest, leaf]) {
        o.updateMatrix();
        o.matrixAutoUpdate = false;
      }
      scene.add(rest.add(deep.add(leaf)));
      return { scene, rest, deep, leaf };
    };
    const a = build();
    const b = build();
    const step = (change: (s: ReturnType<typeof build>) => void): void => {
      for (const s of [a, b]) change(s);
      a.scene.updateMatrixWorld();
      updateSceneMatrices(b.scene);
      for (const k of ['rest', 'deep', 'leaf'] as const) expect(b[k].matrixWorld.elements, k).toEqual(a[k].matrixWorld.elements);
    };
    step(() => undefined);
    step(() => undefined);
    step((s) => s.deep.position.setX(7));
    // A place written by hand counts once it is said.
    step((s) => {
      s.rest.position.set(9, 9, 9);
      s.rest.updateMatrix();
      s.rest.matrixWorldNeedsUpdate = true;
    });
    step((s) => {
      s.leaf.matrix.makeTranslation(1, 2, 3);
      s.leaf.matrixWorldNeedsUpdate = true;
    });
    expect(b.leaf.matrixWorld.elements[12]).toBe(17);
  });

  it('leaves the same matrices as three where drawables have both of their matrices written by their owner, with and without something below them', () => {
    const build = () => {
      const scene = new THREE.Scene();
      const make = (x: number): THREE.Object3D => {
        const o = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
        o.matrixAutoUpdate = o.matrixWorldAutoUpdate = false;
        o.matrixWorld.makeTranslation(x, 0, 0);
        return o;
      };
      const leaf = make(1);
      const holder = make(2);
      const below = new THREE.Object3D();
      below.position.set(0, 5, 0);
      scene.add(leaf, holder.add(below));
      return { scene, leaf, holder, below };
    };
    const a = build();
    const b = build();
    const step = (change: (s: ReturnType<typeof build>) => void): void => {
      for (const s of [a, b]) change(s);
      a.scene.updateMatrixWorld();
      updateSceneMatrices(b.scene);
      for (const k of ['leaf', 'holder', 'below'] as const) {
        expect(b[k].matrixWorld.elements, k).toEqual(a[k].matrixWorld.elements);
        expect(b[k].matrixWorldNeedsUpdate, k).toBe(a[k].matrixWorldNeedsUpdate);
      }
    };
    step(() => undefined);
    step((s) => s.scene.position.setX(3));
    step((s) => {
      s.leaf.matrixWorld.makeTranslation(7, 0, 0);
      s.leaf.matrixWorldNeedsUpdate = true;
    });
    // Something put below one that had nothing: it is entered from then on.
    step((s) => {
      const late = new THREE.Object3D();
      late.position.set(0, 0, 4);
      s.leaf.add(late);
    });
    expect(b.leaf.children[0]!.matrixWorld.elements).toEqual(a.leaf.children[0]!.matrixWorld.elements);
    expect(b.leaf.children[0]!.matrixWorld.elements[12]).toBe(7);
  });

  it('looks at none of the scene\'s children that rest where they are known to, and at every other', () => {
    const scene = new THREE.Scene();
    let looks = 0;
    const rests = Array.from({ length: 4 }, (_, x) => {
      const o = new THREE.Object3D();
      o.position.x = x + 1;
      o.updateMatrixWorld();
      o.matrixAutoUpdate = false;
      Object.defineProperty(o, 'matrixWorldAutoUpdate', { get: () => ((looks += 1), false) });
      return o;
    });
    const moves = new THREE.Object3D();
    moves.position.x = 7;
    const holder = new THREE.Group();
    const below = new THREE.Object3D();
    below.position.y = 2;
    holder.add(below);
    scene.add(rests[0]!, moves, rests[1]!, holder, rests[2]!);
    const passed: (THREE.Object3D | undefined)[] = [rests[0], undefined, rests[1], undefined, rests[2]];
    flatSceneOf(scene).rests = { passed } as unknown as PassedBy;
    updateSceneMatrices(scene);
    expect(looks).toBe(0);
    expect(moves.matrixWorld.elements[12]).toBe(7);
    expect(below.matrixWorld.elements[13]).toBe(2);
    // One comes before them all: none is where it is known to rest, and each is looked at.
    scene.children.unshift(rests[3]!);
    updateSceneMatrices(scene);
    expect(looks).toBeGreaterThanOrEqual(4);
    expect(rests[1]!.matrixWorld.elements[12]).toBe(2);
  });
});
