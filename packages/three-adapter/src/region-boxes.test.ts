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
    const check = (S: number, bytes: number, byteOffset = 0): void => {
      const origins: THREE.Vector3[] = [];
      for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 3; x++) origins.push(new THREE.Vector3(x * S, y * S, z * S));
      const len = origins.length * S ** 3 * bytes;
      const backing = new Uint8Array(byteOffset + len);
      const data = backing.subarray(byteOffset, byteOffset + len);
      for (let i = 0; i < data.length; i++) data[i] = (i * 7 + (i >> 8)) & 0xff;
      const [box] = regionBoxes(origins, S);
      const out = boxTexels(box!, data, S, bytes);
      const want = new Uint8Array(len);
      origins.forEach((o, k) => {
        for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) for (let b = 0; b < bytes; b++) {
          want[(((o.z + z) * (2 * S) + o.y + y) * (3 * S) + o.x + x) * bytes + b] = data[(((k * S + z) * S + y) * S + x) * bytes + b]!;
        }
      });
      expect(out).toEqual(want);
    };
    for (const S of [3, 4, 10]) {
      for (const bytes of [1, 2, 4]) check(S, bytes, 0);
    }
    check(4, 1, 1);
    check(4, 1, 2);
  });

  it('handles across === 1 multi-row/deep stacks and non-zero byteOffset for 1, 2, and 4 byte texels', () => {
    const S = 3;
    for (const bytes of [1, 2, 4]) {
      const origins: THREE.Vector3[] = [];
      for (let z = 0; z < 2; z++) for (let y = 0; y < 3; y++) origins.push(at(0, y, z));
      const pad = bytes === 1 ? 3 : bytes;
      const len = origins.length * S ** 3 * bytes;
      const backing = new Uint8Array(pad + len);
      for (let i = 0; i < len; i++) backing[pad + i] = (i * 11 + 5) & 0xff;
      const data = backing.subarray(pad, pad + len);
      const [box] = regionBoxes(origins, S);
      expect([box!.across, box!.down, box!.deep]).toEqual([1, 3, 2]);
      const out = boxTexels(box!, data, S, bytes);
      const want = new Uint8Array(len);
      origins.forEach((o, k) => {
        for (let z = 0; z < S; z++) for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) for (let b = 0; b < bytes; b++) {
          want[(((o.z + z) * (S * 3) + o.y + y) * S + o.x + x) * bytes + b] = data[(((k * S + z) * S + y) * S + x) * bytes + b]!;
        }
      });
      expect(out).toEqual(want);
    }
  });
});
