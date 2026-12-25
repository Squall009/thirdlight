/** Where the drawn camera stands while the simulation's pans, turns, follows and blends. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { CameraSteps } from './camera-steps';

const STEP = 1 / 32;
type View = Parameters<CameraSteps['apply']>[1];

/** A camera that looks down a little and to the side, and its axes. */
const turned = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.5, 0.7, 0, 'YXZ'));
const axis = (x: number, y: number, z: number, q = turned): THREE.Vector3 => new THREE.Vector3(x, y, z).applyQuaternion(q);

/** One frame: the camera the simulation has, as it is drawn. */
function frame(steps: CameraSteps, at: THREE.Vector3, view: View, target: THREE.Vector3 | null, q = turned, step = STEP): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 100);
  camera.position.copy(at);
  camera.quaternion.copy(q);
  steps.apply(camera, view, step, target);
  camera.updateMatrixWorld();
  return camera;
}

/** Where `p` is in the picture of `camera`, in steps to the right and up at `distance`. */
function inPicture(camera: THREE.PerspectiveCamera, p: THREE.Vector3, distance: number): [number, number] {
  const v = p.clone().applyMatrix4(camera.matrixWorldInverse);
  return [((v.x / -v.z) * distance) / STEP, ((v.y / -v.z) * distance) / STEP];
}
const parts = (values: readonly number[]): number[] => values.map((v) => v - Math.round(v));
const largest = (values: readonly number[]): number => Math.max(...values.map(Math.abs));

describe('a camera that moves by whole pixels of the art', () => {
  const DISTANCE = 12;
  const target = new THREE.Vector3(3, 1, -2);
  const view: View = { live: 'cam', blend: null, target: 'hero', focus: { distance: DISTANCE, share: 1 } };

  it('pans over what stands still by whole steps at its distance, never further than half a step behind', () => {
    const steps = new CameraSteps();
    const at = target.clone().addScaledVector(axis(0, 0, 1), DISTANCE);
    // Slowly to the right and more slowly up: a third and a ninth of a step a frame.
    const pan = axis(1, 0, 0).multiplyScalar(STEP * 0.31).addScaledVector(axis(0, 1, 0), STEP * 0.11);
    const seen: [number, number][] = [];
    for (let i = 0; i < 100; i++) {
      const camera = frame(steps, at, view, target);
      expect(camera.position.distanceTo(at)).toBeLessThanOrEqual(STEP * Math.SQRT1_2 + 1e-9);
      seen.push(inPicture(camera, target, DISTANCE));
      at.add(pan);
    }
    const jumps = seen.slice(1).map(([x, y], i) => [x - seen[i]![0], y - seen[i]![1]]);
    expect(largest(parts(jumps.flat()))).toBeLessThan(1e-6);
    // It came as far as the simulation's, in single steps with rests between them.
    expect([Math.round(seen[99]![0] - seen[0]![0]), Math.round(seen[99]![1] - seen[0]![1])]).toEqual([-31, -11]);
    expect(new Set(jumps.map(([x]) => Math.round(x!) + 0))).toEqual(new Set([0, -1]));
  });

  it('turns by whole steps as well: what counts is how far the picture moves at the target\'s distance', () => {
    const steps = new CameraSteps();
    const at = target.clone().addScaledVector(axis(0, 0, 1), DISTANCE);
    const seen: number[] = [];
    for (let i = 0; i < 120; i++) {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.5, 0.7 + i * 0.0004, 0, 'YXZ'));
      seen.push(inPicture(frame(steps, at, view, target, q), target, DISTANCE)[0]);
    }
    const jumps = seen.slice(1).map((x, i) => x - seen[i]!);
    expect(largest(parts(jumps))).toBeLessThan(0.01);
    expect(jumps.filter((j) => Math.round(j) !== 0).length).toBeGreaterThan(10);
  });

  it('does not step with somebody it follows: they stand still in the picture', () => {
    const steps = new CameraSteps();
    const hero = target.clone();
    const seen: [number, number][] = [];
    for (let i = 0; i < 60; i++) {
      seen.push(inPicture(frame(steps, hero.clone().addScaledVector(axis(0, 0, 1), DISTANCE), view, hero), hero, DISTANCE));
      hero.add(new THREE.Vector3(0.013, 0, 0.004));
    }
    expect(largest(seen.flat())).toBeLessThan(1e-6);
  });

  it('steps through the ease that catches up with them once they stand', () => {
    const steps = new CameraSteps();
    const hero = target.clone();
    const pivot = hero.clone();
    const seen: number[] = [];
    for (let i = 0; i < 90; i++) {
      if (i < 30) hero.addScaledVector(axis(1, 0, 0), 0.02);
      pivot.lerp(hero, 0.1);
      seen.push(inPicture(frame(steps, pivot.clone().addScaledVector(axis(0, 0, 1), DISTANCE), view, hero), hero, DISTANCE)[0]);
    }
    // They stand from the 30th frame on; the camera is still on its way.
    const jumps = seen.slice(31).map((x, i) => x - seen[30 + i]!);
    expect(largest(parts(jumps))).toBeLessThan(1e-6);
    expect(jumps.reduce((a, b) => a + b, 0)).toBeLessThan(-3);
  });

  it('is the simulation\'s camera after a cut, without the setting, and once a blend has gone on for a while', () => {
    const steps = new CameraSteps();
    const at = target.clone().addScaledVector(axis(0, 0, 1), DISTANCE);
    const off = (v: View, step = STEP): number => frame(steps, at.addScaledVector(axis(1, 0, 0), STEP * 0.4), v, target, turned, step).position.distanceTo(at) / STEP;
    expect(off(view)).toBe(0);
    expect(off(view)).toBeCloseTo(0.4, 6);
    // A blend draws it in without a jump.
    const blend = { from: 'cam', progress: 0.1, style: 'eased' } as const;
    const eased = Array.from({ length: 60 }, () => off({ ...view, live: 'other', blend }));
    expect(eased[0]).toBeCloseTo(0.36, 6);
    expect(eased.at(-1)).toBeLessThan(0.001);
    expect(off({ ...view, live: 'other' })).toBeCloseTo(0.4, 2);
    expect(off(view)).toBe(0);
    expect(Array.from({ length: 3 }, () => off(view, 0))).toEqual([0, 0, 0]);
  });

  it('takes its steps from the live camera\'s settings, over its target where that is drawn', () => {
    const docs = new Map([
      ['art', { components: { virtualCamera: { pixelsPerMetre: 1 / STEP } } }],
      ['plain', { components: { virtualCamera: {} } }],
    ]);
    const drawn = new Map([['hero', target.clone()]]);
    const graph = {
      worldMatrixOf: (id: string, out: THREE.Matrix4): boolean => {
        const at = drawn.get(id);
        if (at !== undefined) out.makeTranslation(at);
        return at !== undefined;
      },
    };
    const steps = new CameraSteps();
    const at = target.clone().addScaledVector(axis(0, 0, 1), DISTANCE);
    const behind = (live: string, by: number): number => {
      const camera = new THREE.PerspectiveCamera();
      camera.position.copy(at.addScaledVector(axis(1, 0, 0), by));
      camera.quaternion.copy(turned);
      steps.follow(camera, { ...view, live }, docs, graph);
      return camera.position.distanceTo(at) / STEP;
    };
    behind('art', 0);
    // By itself; then together with its target, which takes no steps.
    expect(behind('art', STEP * 0.4)).toBeCloseTo(0.4, 6);
    drawn.get('hero')!.addScaledVector(axis(1, 0, 0), STEP * 0.4);
    expect(behind('art', STEP * 0.4)).toBeCloseTo(0.4, 6);
    // Its target is not drawn (it is gone): every move is the camera's own.
    drawn.clear();
    expect(behind('art', STEP * 0.8)).toBeCloseTo(0.2, 6);
    behind('plain', 0);
    expect(behind('plain', STEP * 0.4)).toBe(0);
  });
});
