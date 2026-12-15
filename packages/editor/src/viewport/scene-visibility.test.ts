/**
 * When the editor's voxel workers yield to Play's: only while Play runs with the Game view in front and the Scene
 * view's canvas not lent (the four cases that matter, then every combination against the rule).
 */
import { describe, expect, it } from 'vitest';
import { voxelWorkersYielded } from './scene-visibility';

describe('voxelWorkersYielded', () => {
  it('playing + Game in front + not lent yields; the Scene tab in front, a lent canvas or no Play do not', () => {
    expect(voxelWorkersYielded(true, true, false)).toBe(true);
    expect(voxelWorkersYielded(true, false, false)).toBe(false);
    expect(voxelWorkersYielded(true, true, true)).toBe(false);
    expect(voxelWorkersYielded(false, true, false)).toBe(false);
  });

  it('only the one combination yields', () => {
    let yielded = 0;
    for (const playing of [false, true]) for (const game of [false, true]) for (const lent of [false, true]) if (voxelWorkersYielded(playing, game, lent)) yielded++;
    expect(yielded).toBe(1);
  });
});
