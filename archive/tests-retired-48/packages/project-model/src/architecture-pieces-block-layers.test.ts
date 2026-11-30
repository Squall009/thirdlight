/**
 * Archived in 48.2 (block layers removed): cases moved out of architecture-pieces.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { architectureCopies } from './arch-generate';
import { expandArchitecture } from './arch-rooms';
import { architectureStylesOf } from './arch-style';
import { architectureModelAssets, validateArchitectureComponent, type ArchitectureComponent, type ArchitectureRepeat } from './architecture';
import type { ModelErrorV2 } from './errors';

describe('architecture-pieces.test.ts: block layers (retired)', () => {
  it("follows the layer's cell along the segment (non-1 m cells), and stands once at its own size with stretch off", () => {
    // 2 m cells along x (two copies on 4 m), 3 m along z (two on 6 m).
    expect(copies(wall([{ segment: 0 }, { segment: 1 }], [2, 1, 3]))).toEqual([
      ['w:seg0', 1, 0, 1],
      ['w:seg0.1', 3, 0, 1],
      ['w:seg1', 4, 1.5, 1],
      ['w:seg1.1', 4, 4.5, 1],
    ]);
    expect(copies(wall([{ segment: 1, stretch: false }], [2, 1, 3]))).toEqual([['w:seg1', 4, 3, 1]]);
  });
});
