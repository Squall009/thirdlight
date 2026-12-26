import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { packRows } from './pack-rows';

const box = (wide: number, deep: number, x = 0, z = 0): THREE.Box3 => new THREE.Box3(new THREE.Vector3(x, 0, z), new THREE.Vector3(x + wide, 1, z + deep));
const placed = (boxes: THREE.Box3[]): number[][] => packRows(boxes).map(({ x, z }, i) => [boxes[i]!.min.x + x, boxes[i]!.max.x + x, boxes[i]!.min.z + z, boxes[i]!.max.z + z].map((n) => Number(n.toFixed(4))));

describe('the pieces of a pack laid out', () => {
  it('stand beside each other in rows, wherever each is in its file', () => {
    // About as wide as deep, the first ones at the back: these are the places Studio gives them.
    expect(placed([box(1, 1), box(1, 1, 5, -3), box(1, 1), box(1, 1)])).toEqual([[-1.125, -0.125, -1.25, -0.25], [0.125, 1.125, -1.25, -0.25], [-1.125, -0.125, 0, 1], [0.125, 1.125, 0, 1]]);
    // A row stands in the middle, however wide its pieces are.
    expect(placed([box(2, 1), box(1, 1, 5, -3)])).toEqual([[-1, 1, -1.375, -0.375], [-0.5, 0.5, 0.125, 1.125]]);
    expect(packRows([])).toEqual([]);
  });

  it('never overlap', () => {
    const sizes = [[3, 1], [0.5, 2], [1, 1], [2.5, 0.2], [0.1, 0.1], [1.7, 3]] as const;
    const at = placed(sizes.map(([w, d]) => box(w, d, -w / 2, -d / 2)));
    const over = at.flatMap((a, i) => at.slice(i + 1).filter((b) => a[0]! < b[1]! && b[0]! < a[1]! && a[2]! < b[3]! && b[2]! < a[3]!));
    expect(over).toEqual([]);
  });
});
