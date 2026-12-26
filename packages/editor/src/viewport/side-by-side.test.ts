import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { sideBySide } from './side-by-side';

const box = (w: number, h: number, d: number, at: [number, number, number]) => {
  const root = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial());
  root.position.set(...at);
  let gone = 0;
  return { root, dispose: () => void (gone += 1), gone: () => gone };
};

describe('models side by side', () => {
  it('stand on one floor next to each other at their own size, wherever their files put them', () => {
    const scene = new THREE.Scene();
    const [old, next] = [box(2, 1, 1, [5, 3, -2]), box(1, 4, 1, [0, 0, 0])];
    const row = sideBySide(scene, [old, next]);
    const seen = [old, next].map(({ root }) => new THREE.Box3().setFromObject(root));
    expect(seen.map((b) => [b.min.x, b.max.x, b.min.y, b.max.y])).toEqual([[-1.75, 0.25, 0, 1], [0.75, 1.75, 0, 4]]);
    expect(row.standing.map((s) => s.size)).toEqual([[2, 1, 1], [1, 4, 1]]);
    expect(row.standing.map((s) => s.foot.toArray())).toEqual([[-0.75, 0, 0.5], [1.25, 0, 0.5]]);

    row.dispose();
    expect([scene.children.length, old.gone(), next.gone()]).toEqual([0, 1, 1]);
  });
});
