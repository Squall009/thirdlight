/**
 * What the passes of a view need of a set of copies, found from the spheres of its blocks: as much as each block asked
 * by itself, whatever is read off the set's whole sphere at once. Pure three.js in Node.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { CopyBlocksCull, litWithin, NEEDS_LIT, NEEDS_SEEN } from './copies-cull';
import { BLOCK_FLOATS, prepareCopies, type PreparedCopies } from './copies-prepare';
import type { CopyDrawEnd } from './copy-rows-rule';
import { CullView, SphereSide, ViewCuller, type ShadowCover } from './view-cull';

/** Numbers in [0, 1) that are the same in every run. */
const numbers = (seed: number) => (): number => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};

const end = (perScale: number, min: number, max: number): CopyDrawEnd => ({ perScale, min, max, share: 0.1, fadeS: 0.2 });

/** What the culler reads of the copies in `floats`, their model reaching `reach` metres from its origin, and a sphere round the spheres of all their blocks. */
function setOf(floats: Float32Array, middle: THREE.Vector3, reach: number): { prepared: PreparedCopies; blocks: CopyBlocksCull; bounds: THREE.Sphere } {
  const prepared = prepareCopies(floats, floats.length / INSTANCE_FLOATS);
  const bounds = new THREE.Sphere(middle, 0);
  const { blocks } = prepared;
  for (let o = 0; o < blocks.length; o += BLOCK_FLOATS) bounds.radius = Math.max(bounds.radius, Math.hypot(blocks[o]! - middle.x, blocks[o + 1]! - middle.y, blocks[o + 2]! - middle.z) + blocks[o + 3]! + reach * blocks[o + 5]!);
  return { prepared, blocks: new CopyBlocksCull(prepared, reach), bounds };
}

/**
 * Copies scattered `wide` metres round the set's origin, of sizes `least` to `most`, with a model that reaches `reach`
 * metres from its origin.
 */
function scattered(next: () => number, count: number, wide: number, least: number, most: number, reach: number): ReturnType<typeof setOf> {
  const floats = new Float32Array(count * INSTANCE_FLOATS);
  for (let i = 0; i < count; i += 1) {
    const size = least + (most - least) * next();
    floats.set([(next() - 0.5) * wide, next() * 4, (next() - 0.5) * wide, 0, 0, 0, 1, size, size, size], i * INSTANCE_FLOATS);
  }
  return setOf(floats, new THREE.Vector3(0, 2, 0), reach);
}

/** What `view` needs of the set, each block asked by itself. */
function eachBlock(view: CullView, { prepared, reach }: { prepared: PreparedCopies; reach: number }, world: THREE.Matrix4, of: CopyDrawEnd | null, casts: boolean): number {
  const scale = world.getMaxScaleOnAxis();
  const at = new THREE.Vector3();
  let needs = 0;
  for (let o = 0; o < prepared.blocks.length; o += BLOCK_FLOATS) {
    const [x, y, z, radius, , largest] = prepared.blocks.subarray(o, o + 6) as unknown as [number, number, number, number, number, number];
    at.set(x, y, z).applyMatrix4(world);
    const own = (radius + reach * largest) * scale;
    const across = Math.min(...Array.from({ length: view.eyeCount }, (_, i) => Math.hypot(at.x - view.eyes[i * 3]!, at.z - view.eyes[i * 3 + 2]!)));
    if (of !== null && of.perScale > 0 && across > Math.min(of.max, Math.max(of.min, of.perScale * largest * scale)) + own + view.guardM) continue;
    if (view.camera === null || view.side(at.x, at.y, at.z, own) !== SphereSide.Outside) needs |= NEEDS_SEEN;
    if (casts && litWithin(view, at.x, at.y, at.z, own + view.guardM)) needs |= NEEDS_LIT;
  }
  return needs;
}

describe('what a view needs of a set of copies', () => {
  it('is what its blocks asked one by one would say, seen, lit, ended or not, for a view and for one with a guard band', () => {
    const next = numbers(7);
    const culler = new ViewCuller();
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 400);
    const met = new Map<string, number>();
    let hidden = 0;
    for (let round = 0; round < 3000; round += 1) {
      // Every sixth is of many small blocks, and all of its copies end at the same distance, somewhere near its far side.
      const many = round % 6 === 0;
      const reach = many ? 0.3 : 0.5 + 3 * next();
      const wide = many ? 60 + 40 * next() : next() < 0.3 ? 8 : 40 + 160 * next();
      const { prepared, blocks, bounds } = scattered(next, many ? 1200 : 1 + Math.floor(next() * 300), wide, 0.4, 0.5 + 2 * next(), reach);
      const far = many ? 260 : 500;
      const world = new THREE.Matrix4().compose(
        new THREE.Vector3((next() - 0.5) * far, 0, (next() - 0.5) * far),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), next() * 6),
        new THREE.Vector3().setScalar(many ? 1 : 0.5 + 1.5 * next()),
      );
      camera.position.set((next() - 0.5) * 0.6 * far, 2 + (many ? 4 : 60) * next(), (next() - 0.5) * 0.6 * far);
      camera.rotation.set(-0.4 * next(), next() * 6.28, 0, 'YXZ');
      camera.updateMatrixWorld();
      const cover: ShadowCover | null = next() < 0.2 ? null : { point: [camera.position.x, 0, camera.position.z], direction: [0.6, -0.8, 0], across: 10 + 110 * next() };
      culler.view.setShadowCover(cover, false);
      culler.update(camera);
      const exact = culler.view;
      const view = next() < 0.5 ? exact : exact.guard!;
      expect(view.camera).toBe(camera);
      const of = many ? end(1, 60 + 60 * next(), 200) : next() < 0.25 ? null : end(next() < 0.1 ? 0 : 20 + 120 * next(), 10 + 40 * next(), 60 + 200 * next());
      const casts = next() < 0.6;
      const e = world.elements;
      const side = blocks.wholeSide(view, bounds, e);
      const each = eachBlock(view, { prepared, reach }, world, of, casts);
      expect(blocks.needs(view, side, of, casts, e), `round ${round}`).toBe(each);
      // What the whole sphere rules out, no block asks for.
      const none = blocks.unneeded(view, side, of, casts);
      if (none) expect(each, `round ${round}`).toBe(0);
      hidden += none ? 1 : 0;
      const kind = `${each} ${casts ? 'casts' : 'casts not'}`;
      met.set(kind, (met.get(kind) ?? 0) + 1);
    }
    // Every answer was met often, and most of what nothing needs is told from the whole sphere.
    for (const kind of ['0 casts', `${NEEDS_SEEN} casts`, `${NEEDS_LIT} casts`, `${NEEDS_SEEN | NEEDS_LIT} casts`, '0 casts not', `${NEEDS_SEEN} casts not`]) expect(met.get(kind) ?? 0, kind).toBeGreaterThan(40);
    expect(hidden).toBeGreaterThan(((met.get('0 casts') ?? 0) + (met.get('0 casts not') ?? 0)) / 2);
  });

  it('is told from the whole sphere alone for a set past its end, and for one behind the view that casts into none of the light\'s maps', () => {
    const { blocks, bounds } = scattered(numbers(5), 60, 20, 1, 1, 1);
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 400);
    camera.updateMatrixWorld();
    const culler = new ViewCuller();
    culler.view.setShadowCover({ point: [0, 0, 0], direction: [0, -1, 0], across: 50 }, false);
    culler.update(camera);
    /** Whether it is ruled out standing `z` metres behind the camera (which looks down −Z). */
    const ruledOut = (z: number, of: CopyDrawEnd | null, casts: boolean): boolean => {
      blocks.forget();
      return blocks.unneeded(culler.view, blocks.wholeSide(culler.view, bounds, new THREE.Matrix4().makeTranslation(0, 0, z).elements), of, casts);
    };
    expect([ruledOut(-100, null, true), ruledOut(-100, end(80, 10, 200), true), ruledOut(-100, end(40, 10, 60), true)]).toEqual([false, false, true]);
    expect([ruledOut(40, null, false), ruledOut(40, null, true), ruledOut(100, null, true)]).toEqual([true, false, true]);
  });

  it('is asked of its blocks where the set reaches past its end or past the light\'s maps, though its middle lies within', () => {
    // Half of it stands 30 m behind the eye and is taken away, half of it 70 m before it.
    const floats = new Float32Array(128 * INSTANCE_FLOATS);
    for (let i = 0; i < 128; i += 1) floats.set([(i % 8) * 0.1, 0, (i < 64 ? 30 : -70) + (i % 5) * 0.1, 0, 0, 0, 1, 1, 1, 1], i * INSTANCE_FLOATS);
    const { prepared, blocks, bounds } = setOf(floats, new THREE.Vector3(0, 0, -20), 1);
    expect(prepared.blocks.length).toBe(2 * BLOCK_FLOATS);
    for (let o = 0; o < prepared.blocks.length; o += BLOCK_FLOATS) if (prepared.blocks[o + 2]! > 0) prepared.blocks[o + 5] = 0;
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 400);
    camera.updateMatrixWorld();
    const world = new THREE.Matrix4().elements;
    const needs = (of: CopyDrawEnd | null, across: number): number => {
      const culler = new ViewCuller();
      culler.view.setShadowCover({ point: [0, 0, 0], direction: [0, -1, 0], across }, false);
      culler.update(camera);
      return blocks.needs(culler.view, blocks.wholeSide(culler.view, bounds, world), of, true, world);
    };
    expect([needs(end(1, 60, 60), 60), needs(end(1, 75, 75), 60), needs(null, 60), needs(null, 75)]).toEqual([0, NEEDS_SEEN, NEEDS_SEEN, NEEDS_SEEN | NEEDS_LIT]);
  });

  it('is nothing where no copy has a size, and everything the light takes with no view at all', () => {
    const next = numbers(3);
    const none = scattered(next, 40, 30, 1, 1, 1);
    // (The largest scale of each block: its copies were taken away.)
    for (let o = 0; o < none.prepared.blocks.length; o += BLOCK_FLOATS) none.prepared.blocks[o + 5] = 0;
    const some = scattered(next, 40, 30, 1, 1, 1);
    const world = new THREE.Matrix4().elements;
    const view = new CullView();
    expect(none.blocks.needs(view, none.blocks.wholeSide(view, none.bounds, world), null, true, world)).toBe(0);
    expect(some.blocks.needs(view, some.blocks.wholeSide(view, some.bounds, world), null, true, world)).toBe(NEEDS_SEEN | NEEDS_LIT);
    expect(some.blocks.needs(view, some.blocks.wholeSide(view, some.bounds, world), null, false, world)).toBe(NEEDS_SEEN);
    expect(some.blocks.unneeded(view, SphereSide.Inside, null, false)).toBe(false);
  });
});
