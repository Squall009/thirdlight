/**
 * How sharp a texture is seen: what a picture shows is measured against its own projection, a pixel's step at a time.
 */
import { describe, expect, it } from 'vitest';

import * as THREE from 'three';

import { boxSightAt, levelSeen, levelSeenPx, MaterialTiles, metresFiner, pictureSight, sharperSight, sightView } from './voxel-material-sight';

const LINES = 1440;

/** The most pixels a metre covers on a surface that looks at the eye from one metre away, in the direction of a point of the picture (−1 … 1 each way). */
function shownAt(camera: THREE.PerspectiveCamera, x: number, y: number): number {
  const ray = new THREE.Vector3(x, y, 0.5).unproject(camera).normalize();
  const side = new THREE.Vector3(0, 1, 0).cross(ray).normalize();
  const up = ray.clone().cross(side);
  const width = (LINES * camera.projectionMatrix.elements[5]!) / camera.projectionMatrix.elements[0]!;
  const pixel = (p: THREE.Vector3): THREE.Vector2 => {
    const q = p.clone().project(camera);
    return new THREE.Vector2((q.x * width) / 2, (q.y * LINES) / 2);
  };
  const step = 1e-4;
  let most = 0;
  for (let turn = 0; turn < 180; turn += 1) {
    const a = (turn * Math.PI) / 180;
    const along = side.clone().multiplyScalar(Math.cos(a) * step).addScaledVector(up, Math.sin(a) * step);
    most = Math.max(most, pixel(ray.clone().add(along)).distanceTo(pixel(ray)) / step);
  }
  return most;
}

describe('how sharp a picture shows what is near', () => {
  it('is what its corners show in the end, and at first enough for most of it, whatever its shape and lens', () => {
    for (const [fov, aspect] of [[60, 16 / 9], [60, 32 / 9], [48, 32 / 9], [75, 4 / 3], [10, 16 / 9], [60, 9 / 16]] as const) {
      const camera = new THREE.PerspectiveCamera(fov, aspect, 0.1, 100);
      camera.updateProjectionMatrix();
      const sight = pictureSight(camera.projectionMatrix.elements, LINES)!;
      const shown = [0, 0.2, 0.4, 0.6, 0.8, 1].flatMap((x) => [0, 0.5, 1].map((y) => ({ x, y, at: shownAt(camera, x, y) })));
      const most = Math.max(...shown.map((s) => s.at));
      expect(sight.whole / most, `${fov}°, ${aspect}`).toBeGreaterThan(0.99);
      expect(shown.find((s) => s.x === 1 && s.y === 1)!.at).toBe(most);
      expect(sight.first).toBeLessThanOrEqual(sight.whole);
      for (const s of shown) if (s.x <= 0.6) expect(sight.first / s.at, `${fov}°, ${aspect}, at ${s.x}, ${s.y}`).toBeGreaterThan(0.99);
      // At the corner of a very wide picture it is less than a level short.
      expect(most / sight.first).toBeLessThan(2);
    }
  });

  it('is what the farthest corner shows of one that is a part of a larger picture', () => {
    const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 100);
    for (const [x, y] of [[1200, 600], [0, 0]] as const) {
      camera.setViewOffset(2000, 1000, x, y, 800, 400);
      const corners = [-1, 1].flatMap((right) => [-1, 1].map((up) => shownAt(camera, right, up)));
      expect(pictureSight(camera.projectionMatrix.elements, LINES)!.whole / Math.max(...corners)).toBeCloseTo(1, 2);
    }
  });

  it('is not known of one that shows near and far alike, nor of one with no lines, nor of two when it is not of one', () => {
    const flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    flat.updateProjectionMatrix();
    expect(pictureSight(flat.projectionMatrix.elements, LINES)).toBeNull();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    expect(pictureSight(camera.projectionMatrix.elements, 0)).toBeNull();
    const [wide, near] = [{ first: 10, whole: 90 }, { first: 20, whole: 30 }];
    expect(sharperSight(wide, near)).toEqual({ first: 20, whole: 90 });
    expect(sharperSight(wide, null)).toBeNull();
  });

  it('asks for a level where a sampler reads it, and for the next finer one within the metres that says', () => {
    // A thousand texels a metre, a thousand pixels a metre at one metre: a texel a pixel there.
    expect([0.5, 1, 1.99, 2, 3.99, 4, 8].map((d) => levelSeen(1000, d, 1000))).toEqual([0, 0, 0, 1, 1, 2, 3]);
    for (const level of [1, 2, 3]) {
      const d = metresFiner(level, 700, 3100);
      expect([levelSeen(700, d * 0.999, 3100), levelSeen(700, d * 1.001, 3100)]).toEqual([level - 1, level]);
    }
  });

  it('goes by the tile each material is laid in: the larger, the fewer texels a metre and the farther it is asked for', () => {
    const tiles = new MaterialTiles();
    const sight = { first: 1000, whole: 4000 };
    expect(tiles.finerWithin(2, 4096, sight)).toBeNull();
    tiles.lay([1, 2, 3], (m) => (m === 2 ? 4 : 2));
    expect(tiles.finerWithin(2, 4096, null)).toBeNull();
    // 1,024 texels a metre in the largest tile: four to a pixel of the corner's.
    expect(tiles.finerWithin(2, 4096, sight)).toBe((4 * 4000) / 1024);
    expect(tiles.seen(1, 4096, 4, sight)).toEqual({ first: 3, whole: 1 });
    expect(tiles.seen(2, 4096, 4, sight)).toEqual({ first: 2, whole: 0 });
    tiles.lay([1], () => 1);
    expect(tiles.finerWithin(2, 4096, sight)).toBe((4 * 4000) / 4096);
  });

  it('measures per-box sight across center, ultrawide corner, far behind, and close turn-around halo', () => {
    const camera = new THREE.PerspectiveCamera(60, 32 / 9, 0.1, 200);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -10);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const view = sightView(camera.projectionMatrix.elements, camera.matrixWorld.elements, LINES, [0, 0, 0])!;
    expect(view).not.toBeNull();

    const center = { first: 0, whole: 0 };
    boxSightAt(view, 0, 0, 0, 0, 0, -10, 0.5, 0.5, 0.5, 0, center);
    const cornerLen = Math.hypot(view.tx * 0.95, view.ty * 0.95, 1);
    const corner = { first: 0, whole: 0 };
    boxSightAt(view, 0, 0, 0, (view.tx * 0.95 * 10) / cornerLen, (view.ty * 0.95 * 10) / cornerLen, -10 / cornerLen, 0.5, 0.5, 0.5, 0, corner);
    const behindFar = { first: 0, whole: 0 };
    boxSightAt(view, 0, 0, 0, 0, 0, 10, 0.5, 0.5, 0.5, 0, behindFar);
    const behindClose = { first: 0, whole: 0 };
    boxSightAt(view, 0, 0, 0, 0, 0, 2, 0.5, 0.5, 0.5, 0, behindClose);

    expect(center.whole).toBeGreaterThan(0);
    expect(corner.whole).toBeGreaterThan(center.whole * 2);
    expect(behindFar).toEqual({ first: 0, whole: 0 });
    expect(behindClose.first).toBeGreaterThan(0);
    expect(levelSeenPx(1024, behindFar.whole)).toBe(Infinity);
  });
});
