import { FRAME_RATE_CAPS } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { pageGrantMs, voxelBatchFrameMs } from './voxel-batch-stage';

describe('the voxel page work\'s slices', () => {
  it('are taken from the frame interval, the slowest cap\'s at most', () => {
    expect(voxelBatchFrameMs(1000 / 60)).toBeCloseTo(0.25 * (1000 / 60), 5);
    const slowest = voxelBatchFrameMs(1000 / Math.min(...FRAME_RATE_CAPS));
    // No interval known yet, and a hidden page's frames, seconds apart.
    expect(voxelBatchFrameMs(null)).toBe(slowest);
    expect(voxelBatchFrameMs(5000)).toBe(slowest);
    // Off a game's page nothing else is counted against them.
    expect(pageGrantMs('voxelBatch', 1000 / 60)).toBe(voxelBatchFrameMs(1000 / 60));
  });
});
