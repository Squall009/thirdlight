import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { PageAtlas, SURFACE_BLOCK_MIN, SURFACE_PAGE_TEXELS, type AtlasBlock } from './surface-cache-atlas';
import { cellsOf } from './surface-clear-pass';

const SIDE = SURFACE_PAGE_TEXELS / SURFACE_BLOCK_MIN;

describe('the blocks cleared for new tiles', () => {
  it('are named cell by cell: every texel of theirs once, none of another\'s', () => {
    const r = mulberry32(2);
    const atlas = new PageAtlas(60);
    const kept: AtlasBlock[] = [];
    const cleared: AtlasBlock[] = [];
    for (let i = 0; i < 160; i += 1) {
      const b = atlas.alloc(SURFACE_BLOCK_MIN << Math.floor(r() * 6));
      if (b !== null) (i % 3 === 0 ? cleared : kept).push(b);
    }
    expect(new Set(cleared.map((b) => b.page)).size).toBeGreaterThan(1);
    expect(new Set(cleared.map((b) => b.side)).size).toBeGreaterThan(3);
    const cells = cellsOf(cleared);
    // Whole rows of the dispatch, the rest of the last one empty.
    expect(cells.length % 256).toBe(0);
    const named = [...cells].filter((c) => c !== 0xffffffff);
    expect(cells.length - named.length).toBeLessThan(256);
    expect(new Set(named).size).toBe(named.length);
    // A cell as the pass takes it apart: its page, its column and its row.
    const inOne = (c: number, blocks: readonly AtlasBlock[]): boolean => {
      const [page, x, y] = [Math.floor(c / (SIDE * SIDE)), (Math.floor(c / SIDE) % SIDE) * SURFACE_BLOCK_MIN, (c % SIDE) * SURFACE_BLOCK_MIN];
      return blocks.some((b) => b.page === page && x >= b.x && x < b.x + b.side && y >= b.y && y < b.y + b.side);
    };
    expect(named.every((c) => inOne(c, cleared))).toBe(true);
    expect(named.some((c) => inOne(c, kept))).toBe(false);
    expect(named.length).toBe(cleared.reduce((n, b) => n + (b.side / SURFACE_BLOCK_MIN) ** 2, 0));
    expect(cellsOf([])).toHaveLength(0);
  });
});
