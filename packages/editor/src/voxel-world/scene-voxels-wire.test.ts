/**
 * The Scene view streams a world at the quality level it draws at: the level-0 chunks it loads at low are the ones
 * Play loads there (the level's rings), fewer than the scene's own distances give.
 */
import { describe, expect, it } from 'vitest';
import { engineQualityLevel, resolveVoxelWorld, type ResolvedVoxelWorld } from '@thirdlight/project-model/voxel-world';
import { chunkGrid, worldLevelRings } from '@thirdlight/voxel';

import { sceneWorldSettings } from './scene-voxels-wire';

const grid = chunkGrid(32);

/** Level-0 chunk columns round the focus (one layer): those whose nearest point is inside the level-0 ring. */
function level0Columns(s: ResolvedVoxelWorld): number {
  const r0 = worldLevelRings(s.levels, s.collision.radius).radii[0]!;
  const reach = Math.ceil(r0 / grid.edge) + 1;
  let n = 0;
  for (let cx = -reach; cx < reach; cx++) {
    for (let cz = -reach; cz < reach; cz++) {
      const dx = Math.max(0, cx * grid.edge, -(cx + 1) * grid.edge);
      const dz = Math.max(0, cz * grid.edge, -(cz + 1) * grid.edge);
      if (dx * dx + dz * dz <= r0 * r0) n++;
    }
  }
  return n;
}

describe('the Scene view\'s world settings', () => {
  it('resolves a world at the view\'s level: at low it loads the level-0 chunks Play loads, fewer than without a level', () => {
    const low = engineQualityLevel('low');
    const c = { world: 'w' };
    const own = sceneWorldSettings(c, null);
    const atLow = sceneWorldSettings(c, low);
    expect(atLow).toEqual(resolveVoxelWorld(c, low));
    expect(atLow.levels.level0).toBeLessThan(own.levels.level0);
    expect(level0Columns(atLow)).toBe(level0Columns(resolveVoxelWorld(c, low)));
    expect(level0Columns(atLow)).toBeLessThan(level0Columns(own));
  });
});
