import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { boxTexels, regionBoxes } from './region-boxes';

const at = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x * 3, y * 3, z * 3);

describe('regionBoxes', () => {
  it('joins rows, layers and stacks that follow one another, and nothing else', () => {
    const block: THREE.Vector3[] = [];
    for (let z = 0; z < 2; z++) for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) block.push(at(x, y, z));
    const sizes = (o: readonly THREE.Vector3[]): number[][] => regionBoxes(o, 3).map((b) => [b.from, b.across, b.down, b.deep]);
    expect(sizes([])).toEqual([]);
    expect(sizes(block)).toEqual([[0, 4, 3, 2]]);
    expect(sizes(block.slice(2, 10))).toEqual([[0, 2, 1, 1], [2, 4, 1, 1], [6, 2, 1, 1]]);
    expect(sizes([at(1, 0, 0), at(0, 0, 0), at(5, 0, 0)])).toEqual([[0, 1, 1, 1], [1, 1, 1, 1], [2, 1, 1, 1]]);
  });

  it('lays the texels out in the box\'s rows, bytes and words alike', () => {
    const S = 3;
    for (const bytes of [1, 2, 4]) {
      const origins: THREE.Vector3[] = [];
      for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) origins.push(at(x, y, z));
      const data = new Uint8Array(origins.length * S ** 3 * bytes).map((_, i) => (i * 7 + (i >> 8)) & 0xff);
      const [box] = regionBoxes(origins, S);
      const out = boxTexels(box!, data, S, bytes);
      const want = new Uint8Array(data.length);
      origins.forEach((o, k) => {
        for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) for (let b = 0; b < bytes; b++) {
          want[(((o.z + z) * 6 + o.y + y) * 9 + o.x + x) * bytes + b] = data[(((k * S + z) * S + y) * S + x) * bytes + b]!;
        }
      });
      expect(out).toEqual(want);
    }
  });
});
