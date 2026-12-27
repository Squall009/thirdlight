import type { AnimatorPose } from '@thirdlight/runtime';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { carriedIn, carrierOf, strayOf } from './carried-body';

const round = (v: THREE.Vector3): number[] => v.toArray().map((n) => Math.round(n * 1e6) / 1e6 + 0);

/** A model as Blender writes one: its armature turned on its back and in centimetres, the hips a metre above the ground. */
function model(): THREE.Object3D {
  const root = new THREE.Group(), armature = new THREE.Group(), hips = new THREE.Bone();
  armature.rotation.x = -Math.PI / 2;
  armature.scale.setScalar(0.01);
  hips.name = 'hips';
  hips.position.set(0, 4, 100);
  new THREE.Group().add(root.add(armature.add(hips)));
  return root;
}

describe('where a figure is drawn', () => {
  it('is as far from its object as the bone that carries it is from its place at rest, over the ground', () => {
    const carrier = carrierOf(model(), 'hips');
    const world = new THREE.Matrix4().compose(new THREE.Vector3(5, 1, -3), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2), new THREE.Vector3(2, 2, 2));
    const out = new THREE.Vector3();
    expect(round(strayOf(carrier, [0, 4, 100], world, out))).toEqual([0, 0, 0]);
    // 20 cm ahead of itself and a little lower: along +X for one that faces there, twice as large.
    expect(round(strayOf(carrier, [0, -16, 95], world, out))).toEqual([0.4, 0, 0]);
  });

  it('is where its object is when no bone carries it, or its model has none of that name', () => {
    const pose = { state: 'walk', clips: [], placed: [{ node: 'thigh', rotation: [0, 0, 0, 1] }] } as unknown as AnimatorPose;
    expect(carriedIn(pose)).toBeNull();
    expect(carriedIn({ ...pose, placed: [...pose.placed!, { node: 'root', rotation: [0, 0, 0, 1], translation: [1, 0, 0] }] })).toEqual({ node: 'root', translation: [1, 0, 0] });
    expect(round(strayOf(carrierOf(model(), 'root'), [1, 0, 0], new THREE.Matrix4().makeTranslation(3, 0, 0), new THREE.Vector3()))).toEqual([0, 0, 0]);
  });
});
