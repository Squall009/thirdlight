import { describe, expect, it } from 'vitest';
import { frameArbiter } from '@thirdlight/shared';

import { pageSliceMs } from './voxel-batch-stage';

describe('pageSliceMs', () => {
  it('caps slice by active frame headroom and restores when the frame ends', () => {
    try {
      const interval = 1000 / 60;
      frameArbiter.setInterval(interval);
      expect(pageSliceMs('voxelBatch', interval)).toBeCloseTo(0.25 * interval, 5);

      frameArbiter.beginFrame(performance.now() - 12, interval);
      expect(pageSliceMs('voxelBatch', interval)).toBeLessThan(0.25 * interval);

      frameArbiter.beginFrame(performance.now() - 20, interval);
      expect(pageSliceMs('voxelBatch', interval)).toBe(0);

      frameArbiter.endFrame();
      expect(pageSliceMs('voxelBatch', interval)).toBeCloseTo(0.25 * interval, 5);
    } finally {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
    }
  });
});
