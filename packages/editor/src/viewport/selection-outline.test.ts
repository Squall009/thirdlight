/** The outlines of the chosen objects. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { boxEdges } from './selection-outline';

describe('the outlines of several objects', () => {
  it('are each box\'s twelve edges, one after the other', () => {
    const boxes = [new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 2, 3)), new THREE.Box3(new THREE.Vector3(5, 5, 5), new THREE.Vector3(6, 6, 6))];
    const points = boxEdges(boxes);
    expect(points.length).toBe(2 * 12 * 2 * 3);
    const edges = (from: number): { along: string; length: number }[] =>
      Array.from({ length: 12 }, (_, i) => {
        const p = points.subarray(from + i * 6, from + i * 6 + 6);
        const d = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!];
        const along = d.flatMap((v, k) => (v !== 0 ? ['xyz'[k]!] : []));
        expect(along).toHaveLength(1);
        return { along: along[0]!, length: Math.max(...d) };
      });
    const count = (list: { along: string; length: number }[]): Record<string, number> => Object.fromEntries(['x1', 'y2', 'z3', 'y1', 'z1'].map((k) => [k, list.filter((e) => `${e.along}${e.length}` === k).length]));
    expect(count(edges(0))).toEqual({ x1: 4, y2: 4, z3: 4, y1: 0, z1: 0 });
    expect(count(edges(72))).toEqual({ x1: 4, y1: 4, z1: 4, y2: 0, z3: 0 });
    // No edge twice.
    expect(new Set(Array.from({ length: 12 }, (_, i) => [...points.subarray(i * 6, i * 6 + 6)].join())).size).toBe(12);
  });
});
