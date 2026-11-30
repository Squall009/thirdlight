/**
 * Archived in 48.2 (block layers removed): cases moved out of co-op.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { BlockGrid, applyBlockEdits } from '@thirdlight/project-model';
import { physics3DConfigOf } from '@thirdlight/runtime';
import { behaviorModule, startHarness, type Mode } from '../m22-worker/harness';
import { MODULES_3D } from '../3d/character-kit';

describe('co-op.test.ts: block layers (retired)', () => {
  it('the first start and every restarted run are one run, players on the seam of two chunks; page and worker', async () => {
    for (const mode of ['single', 'worker'] as const) {
      const { logs, errors } = await restartedRuns(mode, [230, 12, 230, 230], 'blocks');
      expect(errors).toEqual([]);
      expect(logs[0]!.length).toBe(21);
      // Both walked, the second jumped.
      expect(logs[0]![15]![1][0]).toBeGreaterThan(-0.5);
      expect(logs[0]![15]![2][0]).toBeLessThan(4.5);
      expect(Math.max(...logs[0]!.map((r: Any) => r[2][1]))).toBeGreaterThan(1.7);
      // The short second run is the first one's start.
      expect(logs[1], `${mode} run 1`).toEqual(logs[0]!.slice(0, logs[1]!.length));
      for (let r = 2; r < logs.length; r += 1) expect(logs[r], `${mode} run ${r}`).toEqual(logs[0]);
    }
  }, 120_000);
});

/**
 * A 3D floor of blocks with the box floor's top (y 0): a block layer of 30 × 2 × 32 cells, 1 × 0.5 × 1 m each,
 * from x −1, whose chunks (16 × 16 cells, one collider each) meet at x 15 and z 0: the first player starts on
 * its edge and on a seam, the second walks and lands on the seam.
 */
function blockFloor(): { entity: Any; data: Any; types: Any[] } {
  const layer = { cellSize: [1, 0.5, 1], bounds: { min: [0, 0, 0], max: [30, 2, 32] } };
  const types = [{ blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' }];
  const g = new BlockGrid(layer as Any);
  applyBlockEdits(g, [{ kind: 'fill', box: [0, 0, 0, 30, 2, 32], cell: { block: 'stone' } }], { types: new Map(types.map((t) => [t.blockId, t as Any])), stamps: new Map() });
  return { entity: { id: 'floor-0001', components: { transform: T([-1, -1, -16]), blockLayer: layer } }, data: g.toData('floor-0001', null, g.takeDirty().chunks)!, types };
}

