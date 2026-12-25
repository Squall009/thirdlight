import type { SurfelSet } from '@thirdlight/project-model';
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { surfelAt, surfelHashSteps } from './surface-cache-lookup';
import { runSteps } from './steps';

const FACINGS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;

/** `n` surfels in cells of their own on a model's surface: cell, then facing. */
function surfels(n: number, seed: number): { set: SurfelSet; at: { cell: number[]; facing: number }[] } {
  const r = mulberry32(seed);
  const taken = new Set<string>();
  const at: { cell: number[]; facing: number }[] = [];
  while (at.length < n) {
    const cell = [0, 1, 2].map(() => Math.floor(r() * 60) - 30);
    const facing = Math.floor(r() * 6);
    const key = `${cell}/${facing}`;
    if (taken.has(key)) continue;
    taken.add(key);
    at.push({ cell, facing });
  }
  const positions = new Float32Array(at.flatMap((s) => s.cell.map((c) => (c + 0.5) * 0.25)));
  const normals = new Float32Array(at.flatMap((s) => [...FACINGS[s.facing]!]));
  return { set: { spacing: 0.25, levels: [n], positions, normals, uv1: null } as unknown as SurfelSet, at };
}

describe('a model\'s surfel hash', () => {
  it('finds every surfel in one of its cell\'s two buckets, in no more room than a bucket a surfel', () => {
    for (const [i, n] of [1, 2, 3, 7, 100, 1000, 4096, 20_000].entries()) {
      const { set, at } = surfels(n, 11 + i);
      const h = runSteps(surfelHashSteps(set, 0));
      expect(h.buckets, `${n} surfels`).toBeLessThan(n * 2 + 1);
      at.forEach((s, j) => expect(surfelAt(h.words, 0, h.buckets, s.cell.map((c, a) => c - h.origin[a]!), s.facing)).toBe(j));
      // A cell with none finds none.
      expect(surfelAt(h.words, 0, h.buckets, [500, 500, 500], 0)).toBe(-1);
    }
  });

  it('keeps one surfel a cell and facing: a later one takes the slot', () => {
    const { set, at } = surfels(50, 3);
    const twice = { ...set, levels: [100], positions: new Float32Array([...set.positions, ...set.positions]), normals: new Float32Array([...set.normals, ...set.normals]) } as unknown as SurfelSet;
    const h = runSteps(surfelHashSteps(twice, 0));
    at.forEach((s, j) => expect(surfelAt(h.words, 0, h.buckets, s.cell.map((c, a) => c - h.origin[a]!), s.facing)).toBe(j + 50));
  });
});
