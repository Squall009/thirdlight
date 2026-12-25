/**
 * How a sprite stands to a light: the shader's own arithmetic (three-adapter `sprite-light.ts`) evaluated on the CPU
 * node by node, the way the GPU runs its WGSL (tests/support/tsl-cpu.ts), with the cameras a shadow is drawn by. The
 * card a picture throws its shadow from, the place on it where a pixel is looked up, and how far light comes round.
 */
import * as TSLTyped from 'three/tsl';
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { offTheCard, placeOnCard, towardLight, turnedTo, wrappedLight } from '../packages/three-adapter/src/sprite-light';
import { evaluate, evaluateVector } from './support/tsl-cpu';

const TSL: N = TSLTyped;
const DEG = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);

const node = (v: THREE.Vector3): N => TSL.uniform(v);
const yes = (v: boolean): N => TSL.uniform(v ? 1 : 0).greaterThan(0.5);
const vector = (n: N): THREE.Vector3 => new THREE.Vector3(...evaluateVector(n));
const number = (n: N): number => evaluate(n, (v) => v) as number;

/** The way to a sun `yaw` degrees round from behind a viewer that looks along -Z, `up` degrees above the ground. */
const sunAt = (yaw: number, up: number): THREE.Vector3 => new THREE.Vector3(Math.sin(yaw * DEG) * Math.cos(up * DEG), Math.sin(up * DEG), Math.cos(yaw * DEG) * Math.cos(up * DEG));

const card = (toLight: THREE.Vector3, o: { up?: THREE.Vector3; runs?: THREE.Vector3; whole?: boolean } = {}): { right: THREE.Vector3; up: THREE.Vector3 } => {
  const c = turnedTo(node(toLight), node(o.up ?? UP), node(o.runs ?? new THREE.Vector3(1, 0, 0)), yes(o.whole ?? false));
  return { right: vector(c.right), up: vector(c.up) };
};
/** How long `v` looks from along `way`. */
const seenAlong = (way: THREE.Vector3, v: THREE.Vector3): number => v.clone().addScaledVector(way, -v.dot(way)).length();

describe('the card a picture throws its shadow from', () => {
  it.each([0, 45, 90, 135, 180, 270])('shows a sun %i degrees round its whole width, and runs with the view', (yaw) => {
    const way = sunAt(yaw, 40);
    const { right, up } = card(way);
    expect(seenAlong(way, right)).toBeCloseTo(1, 9);
    expect(up.toArray()).toEqual([0, 1, 0]);
    // A light from the side leaves the two ways it can run equal; from anywhere else it is the view's.
    expect(right.x).toBeGreaterThan(yaw % 180 === 90 ? -1e-9 : 0.5);
  });

  it('is seen whole by the light of a picture that looks at the view, its head up', () => {
    for (const yaw of [0, 45, 90, 180]) {
      const way = sunAt(yaw, 60);
      const { right, up } = card(way, { whole: true });
      expect([seenAlong(way, right), seenAlong(way, up)].map((v) => Math.round(v * 1e9) / 1e9)).toEqual([1, 1]);
      expect(right.dot(up)).toBeCloseTo(0, 9);
      expect(up.y).toBeGreaterThan(0);
    }
  });

  it('runs as the picture does where a light straight above turns it no way', () => {
    const runs = new THREE.Vector3(Math.SQRT1_2, 0, Math.SQRT1_2);
    expect(card(UP, { runs }).right.distanceTo(runs)).toBeLessThan(1e-9);
    // The picture lies on the ground, its head away from the view.
    expect(card(UP, { whole: true }).up.toArray().map((v) => Math.round(v) + 0)).toEqual([0, 0, -1]);
  });

  it('is one card in all the views of a lamp, and turned to the sun by how its view looks', () => {
    const place = new THREE.Vector3(3, 0, -2);
    const toLightFrom = (camera: THREE.Camera): THREE.Vector3 => {
      camera.updateMatrixWorld();
      return vector(towardLight(TSL.uniform(camera.projectionMatrix), TSL.uniform(camera.matrixWorld), node(new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld)), node(place)));
    };
    const lamp = new THREE.Vector3(1.5, 2.5, 0.25);
    const ways = [[1, 0, 0], [-1, 0, 0], [0, 1, 0.001], [0, -1, 0.001], [0, 0, 1], [0, 0, -1]].map((d) => {
      const face = new THREE.PerspectiveCamera(90, 1, 0.1, 20);
      face.position.copy(lamp);
      face.lookAt(new THREE.Vector3(...(d as [number, number, number])).add(lamp));
      return toLightFrom(face);
    });
    const cards = ways.map((way) => card(way));
    for (const c of cards) expect([c.right.distanceTo(cards[0]!.right), c.up.distanceTo(cards[0]!.up)]).toEqual([0, 0]);
    expect(ways[0]!.distanceTo(lamp.clone().sub(place))).toBe(0);

    const sun = new THREE.OrthographicCamera(-24, 24, 24, -24, 0.5, 100);
    sun.position.copy(sunAt(45, 30)).multiplyScalar(50);
    sun.lookAt(0, 0, 0);
    expect(toLightFrom(sun).distanceTo(sunAt(45, 30))).toBeLessThan(1e-9);
  });
});

describe('where a pixel of a picture is looked up', () => {
  /** A camera that looks down at the scene from the side, as a view has it. */
  const view = new THREE.PerspectiveCamera();
  view.position.set(4, 3, 9);
  view.lookAt(1, 1, 0);
  view.updateMatrixWorld();
  const toView = (v: THREE.Vector3): THREE.Vector3 => v.clone().applyMatrix4(view.matrixWorldInverse);
  const turned = (v: THREE.Vector3): THREE.Vector3 => v.clone().transformDirection(view.matrixWorldInverse);

  const pivot = new THREE.Vector3(1, 0.5, 0);
  const runs = new THREE.Vector3(1, 0, 0);
  const place = new THREE.Vector3(1.2, 0.9, 0.3);
  const TEXEL = 0.05;
  /** Where the pixel `across` and `along` from the pivot is looked up for a light, in the world. */
  const lookedUp = (toLight: (from: THREE.Vector3) => THREE.Vector3, at: readonly [number, number], o: { whole?: boolean; fixed?: boolean } = {}): THREE.Vector3 => {
    const inView = (from: N): N => node(turnedWay(toLight, vector(from)));
    const p = placeOnCard(
      { pivot: node(toView(pivot)), runs: node(turned(runs)), across: TSL.uniform(at[0]), along: TSL.uniform(at[1]), whole: yes(o.whole ?? false), fixed: yes(o.fixed ?? false), place: node(toView(place)), face: node(turned(new THREE.Vector3(0, 0, 1))) },
      node(turned(UP)),
      inView,
      TSL.uniform(TEXEL),
    );
    return vector(p).applyMatrix4(view.matrixWorld);
  };
  /** The way to the light from a place in the view, there. */
  const turnedWay = (toLight: (from: THREE.Vector3) => THREE.Vector3, from: THREE.Vector3): THREE.Vector3 => {
    const w = toLight(from.clone().applyMatrix4(view.matrixWorld));
    return turned(w).multiplyScalar(w.length());
  };
  const lamp = new THREE.Vector3(-1, 2.2, 1.5);
  const toLamp = (from: THREE.Vector3): THREE.Vector3 => lamp.clone().sub(from);

  it.each([
    ['the sun half to the side', () => sunAt(45, 40), false],
    ['the sun straight from the side', () => sunAt(90, 20), false],
    ['the sun behind it, for a picture that looks at the view', () => sunAt(170, 50), true],
    ['a lamp', toLamp, false],
    ['a lamp, for a picture that looks at the view', toLamp, true],
  ] as const)('is its own texel on the card, a little toward the light (%s)', (_name, toLight, whole) => {
    for (const at of [[0, 0], [0.4, 1.1], [-0.6, 0.2]] as const) {
      const { right, up } = card(toLight(pivot), { runs, whole });
      const texel = pivot.clone().addScaledVector(right, at[0]).addScaledVector(up, at[1]);
      const off = lookedUp(toLight, at, { whole }).sub(texel);
      const way = toLight(texel).normalize();
      expect(off.clone().normalize().distanceTo(way)).toBeLessThan(1e-6);
      expect(off.length()).toBeCloseTo(number(offTheCard(TSL.uniform(right.clone().cross(up).dot(way)), TSL.uniform(TEXEL))), 6);
    }
  });

  it('is the place itself for a picture that stands still, as far toward the light', () => {
    const off = lookedUp(() => sunAt(45, 0), [9, 9], { fixed: true }).sub(place);
    expect(off.clone().normalize().distanceTo(sunAt(45, 0))).toBeLessThan(1e-6);
    expect(off.length()).toBeCloseTo(3 * TEXEL, 6);
  });

  it('lies before all the card that the texels round it hold', () => {
    const off = (slant: number): number => number(offTheCard(TSL.uniform(Math.cos(slant * DEG)), TSL.uniform(1)));
    // A lookup reads up to a texel and a half to a side, where the card is that much nearer to the light by its slant.
    for (let slant = 0; slant <= 75; slant += 5) expect(off(slant)).toBeGreaterThan(1.5 * Math.tan(slant * DEG) + 0.5);
    expect([off(0), off(180)]).toEqual([1, 1]);
    // A light along the card itself is no reason to leave it for good.
    expect([off(89), off(90)]).toEqual([9, 9]);
  });
});

describe('light that comes round to the front', () => {
  const more = (n: number, wrap: number): number => number(wrappedLight(TSL.uniform(n), TSL.uniform(wrap)));

  it('adds nothing to what the light meets straight on, or without a wrap', () => {
    expect([more(1, 0.5), more(1, 1), more(0.3, 0), more(-1, 0)]).toEqual([0, 0, 0, 0]);
  });

  it('gives a third of a light from the side at one half, and ends as far behind', () => {
    expect(more(0, 0.5)).toBeCloseTo(1 / 3, 9);
    expect(more(-0.25, 0.5)).toBeCloseTo(1 / 6, 9);
    expect([more(-0.5, 0.5), more(-1, 0.5), more(-1, 1)]).toEqual([0, 0, 0]);
    expect(more(0, 1)).toBeCloseTo(0.5, 9);
  });
});
