/** The part of a lamp's view that is drawn again after a static change: what changed lies in it, and its camera puts everything on the texels, and at the depth, the view's own does. */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import type { TexelRect } from './cached-shadow-shift';
import { seesPart, ViewPatch } from './shadow-patch';

const SIZE = 512;

/** Numbers from 0 to 1, the same each run. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return (s >>> 0) / 2 ** 32;
  };
}

function lampView(reversed: boolean): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(90, 1, 0.5, 15);
  c.coordinateSystem = THREE.WebGPUCoordinateSystem;
  (c as unknown as { _reversedDepth: boolean })._reversedDepth = reversed;
  c.position.set(4, 3, -7);
  c.lookAt(9, 1, -2);
  c.updateProjectionMatrix();
  c.updateMatrixWorld(true);
  return c;
}

/** The texel a camera puts `p` on in a tile (or a part of one) `width` by `height` from (`x`, `y`), and its depth; null: nearer than its near plane. */
function texelOf(c: THREE.PerspectiveCamera, p: THREE.Vector3, r: TexelRect): [number, number, number] | null {
  const v = new THREE.Vector4(p.x, p.y, p.z, 1).applyMatrix4(c.matrixWorldInverse).applyMatrix4(c.projectionMatrix);
  if (v.w < 0.5) return null;
  return [r.x + ((v.x / v.w + 1) / 2) * r.width, r.y + ((1 - v.y / v.w) / 2) * r.height, v.z / v.w];
}

describe("the part of a lamp's view in which something changed", () => {
  it('holds every texel a point of what changed lands on, also where that reaches past the lamp', () => {
    const view = lampView(false);
    const next = numbers(7);
    const whole = { x: 0, y: 0, width: SIZE, height: SIZE };
    const rect = { x: 0, y: 0, width: 0, height: 0 };
    let [met, small] = [0, 0];
    for (let n = 0; n < 400; n += 1) {
      const min = new THREE.Vector3(4 + (next() - 0.5) * 16, 3 + (next() - 0.5) * 8, -7 + (next() - 0.5) * 16);
      const max = min.clone().add(new THREE.Vector3(next() * 4, next() * 4, next() * 4));
      const patch = new ViewPatch();
      patch.add(view, min, max);
      const some = patch.texels(SIZE, rect);
      if (some && rect.width * rect.height < (SIZE * SIZE) / 4) small += 1;
      for (let k = 0; k < 40; k += 1) {
        const at = texelOf(view, new THREE.Vector3(min.x + next() * (max.x - min.x), min.y + next() * (max.y - min.y), min.z + next() * (max.z - min.z)), whole);
        if (at === null || at[0] < 0 || at[0] >= SIZE || at[1] < 0 || at[1] >= SIZE) continue;
        met += 1;
        expect(some).toBe(true);
        expect(at[0]).toBeGreaterThanOrEqual(rect.x);
        expect(at[0]).toBeLessThanOrEqual(rect.x + rect.width);
        expect(at[1]).toBeGreaterThanOrEqual(rect.y);
        expect(at[1]).toBeLessThanOrEqual(rect.y + rect.height);
      }
    }
    expect(met).toBeGreaterThan(1000);
    expect(small).toBeGreaterThan(50);
  });

  it('is empty until something is added and once it was handed on', () => {
    const [a, b] = [new ViewPatch(), new ViewPatch()];
    expect(a.empty).toBe(true);
    b.add(lampView(false), new THREE.Vector3(7, 1, -4), new THREE.Vector3(8, 2, -3));
    a.take(b);
    expect([a.empty, b.empty]).toEqual([false, true]);
  });

  it.each([false, true])('is seen by its camera on the same texels and at the same depth (depth reversed: %s)', (reversed) => {
    const view = lampView(reversed);
    const part = new THREE.PerspectiveCamera();
    const rect = { x: 131, y: 40, width: 77, height: 210 };
    seesPart(part, view, rect, SIZE);
    expect(part.reversedDepth).toBe(reversed);
    expect(part.coordinateSystem).toBe(view.coordinateSystem);
    const next = numbers(3);
    for (let n = 0; n < 200; n += 1) {
      const p = new THREE.Vector3(4 + next() * 9, 3 + (next() - 0.5) * 8, -7 + next() * 9);
      const [own, whole] = [texelOf(part, p, rect), texelOf(view, p, { x: 0, y: 0, width: SIZE, height: SIZE })];
      expect(own === null).toBe(whole === null);
      if (own === null) continue;
      expect(own[0]).toBeCloseTo(whole![0], 6);
      expect(own[1]).toBeCloseTo(whole![1], 6);
      expect(own[2]).toBeCloseTo(whole![2], 9);
    }
  });
});
