import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { AimedCamera, seenFrustum } from './aimed-camera';
import { jitterKeepingAspect } from './post-taau';
import type { SeenCorner } from './seen-part';
import { CullView, GuardedView, SphereSide } from './view-cull';

const camera = (x = 0, y = 0): AimedCamera => {
  const c = new AimedCamera(60, 16 / 9, 0.1, 100);
  c.position.set(3, 2, 10);
  c.rotation.set(-0.2, 0.4, 0);
  c.aim.set(x, y);
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
};
/** Where a point of the world is in the picture (shares, from its top left). */
const placeOf = (c: THREE.Camera, p: THREE.Vector3): [number, number] => {
  const v = p.clone().project(c);
  return [(v.x + 1) / 2, (1 - v.y) / 2];
};
const POINTS = [[0, 0, 0], [4, 1, -3], [-6, 3, 2], [1, -2, 6]].map((p) => new THREE.Vector3(...p));

describe('a camera whose view has its middle elsewhere in the picture', () => {
  it('shows what it did, moved over the picture by that share of it', () => {
    const [plain, moved] = [camera(), camera(0.25, -0.1)];
    expect(plain.projectionMatrix.elements).toEqual(new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100).projectionMatrix.elements);
    for (const p of POINTS) {
      const [a, b] = [placeOf(plain, p), placeOf(moved, p)];
      expect([b[0] - a[0], b[1] - a[1]]).toEqual([expect.closeTo(0.25, 6), expect.closeTo(0.1, 6)]);
    }
    // What reads places back from the picture finds them where they are.
    const [x, y] = placeOf(moved, POINTS[1]!);
    const back = new THREE.Vector3(x * 2 - 1, 1 - y * 2, POINTS[1]!.clone().project(moved).z).unproject(moved);
    expect(back.distanceTo(POINTS[1]!)).toBeLessThan(1e-4);
  });

  it('keeps its place while the picture is moved within a pixel', () => {
    const c = camera(0.25, 0.1);
    const before = placeOf(c, POINTS[0]!);
    jitterKeepingAspect(c, () => c.setViewOffset(1920, 1080, 0.5, 0, 1920, 1080));
    const jittered = placeOf(c, POINTS[0]!);
    expect(jittered[0] - before[0]).toBeCloseTo(-0.5 / 1920, 8);
    c.clearViewOffset();
    expect(placeOf(c, POINTS[0]!)).toEqual(before);
  });

  it('is another view for what is culled for it, and within the band round it while its edges are', () => {
    const c = camera(0.25, 0);
    const exact = new CullView();
    exact.set(c);
    const guard = new GuardedView(exact);
    guard.follow();
    const [was, held] = [exact.stamp, guard.stamp];
    // The jitter is no new view.
    jitterKeepingAspect(c, () => c.setViewOffset(1920, 1080, 0.5, 0.5, 1920, 1080));
    expect(exact.is(c)).toBe(true);
    c.clearViewOffset();
    // A little further: another view, and the one in the band still tells what it may see.
    c.aim.set(0.24, 0.005);
    c.updateProjectionMatrix();
    expect(exact.is(c)).toBe(false);
    exact.set(c);
    guard.follow();
    expect(exact.stamp).not.toBe(was);
    expect(guard.stamp).toBe(held);
    // Zoomed or moved further than the band is wide: taken again.
    c.aim.set(0, 0);
    c.updateProjectionMatrix();
    exact.set(c);
    guard.follow();
    expect(guard.stamp).not.toBe(held);
    const zoomed = guard.stamp;
    c.fov = 75;
    c.updateProjectionMatrix();
    exact.set(c);
    guard.follow();
    expect(guard.stamp).not.toBe(zoomed);
  });

  it('has nothing in view that the band calls outside', () => {
    const c = camera(0.2, 0.05);
    const exact = new CullView();
    exact.set(c);
    const guard = new GuardedView(exact);
    guard.follow();
    const stamp = guard.stamp;
    c.aim.set(0.19, 0.06);
    c.fov = 61;
    c.rotation.y += 0.01;
    c.updateMatrixWorld();
    c.updateProjectionMatrix();
    exact.set(c);
    guard.follow();
    expect(guard.stamp).toBe(stamp);
    let seen = 0;
    for (let i = 0; i < 4000; i += 1) {
      const [x, y, z] = [((i * 37) % 101) - 50, ((i * 17) % 41) - 20, ((i * 53) % 97) - 80];
      if (exact.side(x, y, z, 0.5) === SphereSide.Outside) continue;
      seen += 1;
      expect(guard.side(x, y, z, 0.5)).not.toBe(SphereSide.Outside);
    }
    expect(seen).toBeGreaterThan(100);
  });
});

describe('a picture that is seen in part', () => {
  /** What lies right of a line from the upper border of the picture to the lower one. */
  const rightOf = (above: number, below: number): readonly SeenCorner[] => [[above, 0], [1, 0], [1, 1], [below, 1]];

  it('looks into the room behind that part alone, as near and as far as before', () => {
    const c = camera(0.25, 0);
    const plain = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse), c.coordinateSystem);
    expect(seenFrustum(c, new THREE.Frustum())).toEqual(plain);
    c.seen.set(rightOf(0.35, 0.65), c.aspect);
    const part = seenFrustum(c, new THREE.Frustum());
    expect(part.planes.slice(4)).toEqual(plain.planes.slice(4));
    let [held, left] = [0, 0];
    for (let i = 0; i < 2000; i += 1) {
      const [x, y] = [((i * 37) % 101) / 100, ((i * 17) % 41) / 40];
      const p = new THREE.Vector3(x * 2 - 1, 1 - y * 2, 0.5).unproject(c).sub(c.position).normalize().multiplyScalar(1 + (i % 60)).add(c.position);
      const right = x - (0.35 + 0.3 * y);
      // (A little round it is drawn as well.)
      if (right > 0) expect(part.containsPoint(p)).toBe(plain.containsPoint(p));
      if (right > 0) held += 1;
      if (right < -0.04) expect(part.containsPoint(p)).toBe(false);
      if (right < -0.04 && plain.containsPoint(p)) left += 1;
    }
    expect([held > 500, left > 500]).toEqual([true, true]);
  });

  it('is another view when another part is seen, and within the band round it while its side has hardly turned', () => {
    const c = camera(0.25, 0);
    c.seen.set(rightOf(0.5, 0.5), c.aspect);
    const exact = new CullView();
    exact.set(c);
    const guard = new GuardedView(exact);
    guard.follow();
    const held = guard.stamp;
    c.seen.set(rightOf(0.495, 0.505), c.aspect);
    expect(exact.is(c)).toBe(false);
    exact.set(c);
    guard.follow();
    expect(guard.stamp).toBe(held);
    let seen = 0;
    for (let i = 0; i < 4000; i += 1) {
      const [x, y, z] = [((i * 37) % 101) - 50, ((i * 17) % 41) - 20, ((i * 53) % 97) - 80];
      if (exact.side(x, y, z, 0.5) === SphereSide.Outside) continue;
      seen += 1;
      expect(guard.side(x, y, z, 0.5)).not.toBe(SphereSide.Outside);
    }
    expect(seen).toBeGreaterThan(50);
    // The line turned further, and then nothing hides a part any more.
    for (const outline of [rightOf(0.2, 0.8), null]) {
      const was = guard.stamp;
      c.seen.set(outline, c.aspect);
      exact.set(c);
      guard.follow();
      expect(guard.stamp).not.toBe(was);
    }
  });
});
