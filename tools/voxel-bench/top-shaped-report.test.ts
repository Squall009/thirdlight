import { describe, expect, it } from 'vitest';

import type { ProfiledWindow } from './cpu-profile-page';
import { frameReport, walkSplit, type SpanFrame } from './top-shaped-report';

describe('top-shaped-report', () => {
  it('computes 60 Hz interval quantiles, capOver split, and worst20 ordering', () => {
    const capMs = 1000 / 60;
    const page: SpanFrame[] = [
      [0, 10, [['render / main', 8]]],
      [16.6, 12, [['render / main', 9]]],
      [33.2, 20, [['shadows / key light static shadow map', 14], ['render / main', 6]]],
      [60.0, 19, [['render / main', 16]]],
      [76.6, 11, [['render / main', 9]]],
      [93.2, 31, [['shadows / key light static shadow map', 22], ['render / main', 9]]],
      [130.0, 10, [['render / main', 8]]],
    ];
    const report = frameReport(page, [[0, 1.5, [['sim / step', 1.5]]]], [], capMs, 6) as {
      boundMs: number;
      interval: { mean: number; p50: number; p90: number; p95: number; p99: number; max: number };
      intervalsOver: number;
      capOver: { frames: number; staticFrames: number; otherFrames: number };
      staticMap: { frames: number; mapMean: number; mapMax: number };
      worst20: Array<{ at: number; ownMs: number; gapMs: number; spans: Array<[string, number]> }>;
    };

    expect(report.boundMs).toBeCloseTo(22.67, 2);
    expect(report.interval.p50).toBe(16.6);
    expect(report.interval.p90).toBe(36.8);
    expect(report.interval.p95).toBe(36.8);
    expect(report.interval.p99).toBe(36.8);
    expect(report.interval.max).toBe(36.8);
    expect(report.intervalsOver).toBe(2);
    expect(report.capOver).toEqual({ frames: 3, staticFrames: 2, otherFrames: 1 });
    expect(report.staticMap.frames).toBe(2);
    expect(report.staticMap.mapMean).toBe(18);
    expect(report.staticMap.mapMax).toBe(22);
    expect(report.worst20.length).toBe(page.length);
    expect(report.worst20[0]?.at).toBe(93.2);
    expect(report.worst20[0]?.gapMs).toBe(36.8);
    expect(report.worst20[0]?.spans[0]?.[0]).toBe('shadows / key light static shadow map');
    expect(report.worst20[1]?.at).toBe(33.2);
  });

  it('splits steady-state ms/f strictly from hitch-only samples in walkSplit', () => {
    const window: ProfiledWindow = {
      profile: { nodes: [], startTime: 0, endTime: 100_000, samples: [], timeDeltas: [] },
      offsetUs: 1000,
      frames: [0, 16, 32, 62, 78],
      samples: [
        // Steady frame 0: [1000, 17000)
        { t: 5000, dt: 4000, stack: ['three-adapter/occlusion-passes.ts render', 'three-adapter/copy-rows.ts draw'] },
        // Steady frame 1: [17000, 33000)
        { t: 20000, dt: 8000, stack: ['three-adapter/occlusion-passes.ts render'] },
        // Hitch frame 2: [33000, 63000) (dt = 30 ms > 22.67 ms)
        { t: 40000, dt: 20000, stack: ['three-adapter/cached-shadow.ts update'] },
        { t: 50000, dt: 5000, stack: ['(garbage collector)'] },
        // Steady frame 3: [63000, 79000]
        { t: 70000, dt: 3000, stack: ['three-adapter/occlusion-passes.ts render'] },
      ],
    };

    const res = walkSplit(window, 1000 / 60 + 6) as {
      animationFrames: number;
      steadyFrames: number;
      steadyMsPerFrame: Record<string, number>;
      steadyInclusiveTop: Array<[string, number]>;
      steadySelfTop: Array<[string, number]>;
      over: number;
      worstMs: number;
      hitchOnly: {
        count: number;
        worstMs: number;
        totalByCategory: Record<string, number>;
        inclusiveTop: Array<[string, number]>;
        selfTop: Array<[string, number]>;
        worst20: Array<{ at: number; ms: number }>;
      };
    };

    expect(res.animationFrames).toBe(4);
    expect(res.steadyFrames).toBe(3);
    // Steady total: 4 + 8 + 3 = 15 ms across 3 steady frames = 5.0 ms/f; zero hitch samples leaked in.
    expect(res.steadyMsPerFrame).toEqual({ 'main passes (draws)': 5 });
    expect(res.steadyInclusiveTop).toContainEqual(['three-adapter/occlusion-passes.ts render', 5]);
    expect(res.steadyInclusiveTop.find(([k]) => k.includes('cached-shadow'))).toBeUndefined();
    expect(res.steadySelfTop).toContainEqual(['three-adapter/copy-rows.ts draw', 1.33]);

    expect(res.over).toBe(1);
    expect(res.worstMs).toBe(30);
    expect(res.hitchOnly.count).toBe(1);
    expect(res.hitchOnly.worstMs).toBe(30);
    expect(res.hitchOnly.totalByCategory).toEqual({
      'shadow map pass (draws)': 20,
      'garbage collector': 5,
    });
    expect(res.hitchOnly.inclusiveTop).toContainEqual(['three-adapter/cached-shadow.ts update', 20]);
    expect(res.hitchOnly.selfTop).toContainEqual(['(garbage collector)', 5]);
    expect(res.hitchOnly.worst20).toHaveLength(1);
    expect(res.hitchOnly.worst20[0]?.at).toBe(32);
    expect(res.hitchOnly.worst20[0]?.ms).toBe(30);
  });
});
