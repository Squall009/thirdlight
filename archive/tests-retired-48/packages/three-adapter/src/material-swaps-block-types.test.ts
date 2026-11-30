/**
 * Archived in 48.2 (block layers removed): cases moved out of material-swaps.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { MaterialSwapView, type MaterialMappingLike } from './material-swaps';

describe('material-swaps.test.ts: block layers (retired)', () => {
  it('block types: every changed type loads what it will wear, then all go on together', async () => {
    const h = harness();
    h.view.update(undefined, map([['grass', { '*': 'mat-ash' }]]));
    expect(h.loads[0]!.ids).toEqual(['tex-mat-ash']);
    expect(h.applied).toEqual([]);
    h.loads[0]!.resolve();
    await h.tick();
    expect(h.applied).toEqual(['blocks:[["grass",{"*":"mat-ash"}]]']);
    h.view.update(undefined, map([]));
    expect(h.loads[1]!.ids).toEqual(['tex-mat-grass']);
  });
});
