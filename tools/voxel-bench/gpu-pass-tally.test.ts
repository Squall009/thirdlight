/**
 * The pass tally's summary: passes grouped by what they draw into, medians over the frames that drew, a frame that
 * drew nothing left out, and a key missing from a frame counted as nothing there.
 */
import { describe, expect, it } from 'vitest';

import { summarizePassTally, type TalliedFrame, type TalliedPass } from './gpu-pass-tally';

const pass = (key: string, ms: number, draws: number, pipelines: Record<string, number> = {}): TalliedPass => ({ kind: 'render', key, ms, draws, indirectDraws: 0, dispatches: 0, instances: draws, pipelineSwitches: 1, bindGroupSets: draws, pipelines });
const frame = (passes: TalliedPass[], writeBuffers = 0): TalliedFrame => ({ passes, writeBuffers, writeBufferBytes: writeBuffers * 64, writeSizes: { '64': [writeBuffers, writeBuffers * 0.5] }, writeTextures: 0, writeTextureBytes: 0, bindGroupsMade: 0, buffersMade: 0, copies: 0, submits: passes.length, maps: 0 });

describe('the pass tally\'s summary', () => {
  it('sums a key\'s passes within a frame and takes the median over the frames that drew', () => {
    const frames = [
      frame([pass('scene', 10, 300, { bark: 100, cards: 50 }), pass('scene', 2, 20, { bark: 10 }), pass('resolve', 1, 1)], 4),
      frame([], 9),
      frame([pass('scene', 14, 300, { bark: 100, cards: 50 }), pass('resolve', 1, 1)], 6),
      frame([pass('scene', 11, 300, { bark: 100, cards: 50 }), pass('scene', 3, 20, { bark: 10 }), pass('resolve', 2, 1)], 5),
    ];
    const s = summarizePassTally(frames);
    expect(s.frames).toBe(3);
    expect(s.skipped).toBe(1);
    const scene = s.passes.find((p) => p.key === 'scene')!;
    // Per frame 12, 14, 14 ms; 2, 1, 2 passes; 320, 300, 320 draws.
    expect(scene.ms).toBe(14);
    expect(scene.passes).toBe(2);
    expect(scene.draws).toBe(320);
    expect(scene.pipelines[0]).toEqual(['bark', 110]);
    expect(s.passes[0]!.key).toBe('scene');
    expect(s.calls['writeBuffers']).toBe(5);
    expect(s.writeSizes).toEqual([{ bytes: 64, calls: 5, ms: 2.5 }]);
    expect(s.calls['draws']).toBe(321);
    expect(s.gpuMs).toBe(15);
  });
});
