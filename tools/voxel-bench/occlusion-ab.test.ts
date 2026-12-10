/**
 * What a bench keeps to compare culling's paths at a view: the page's draws and triangles a frame from the profile's
 * counters, and the culler's facts from the adapter's diagnostics.
 */
import { describe, expect, it } from 'vitest';

import { frameDraws, occlusionFacts } from './occlusion-ab';

const counters = (frames: Array<[number, number]>) => ({ counters: { frames: frames.map(([drawCalls, triangles], i) => ({ frame: i, drawCalls, triangles, heapBytes: null })) } }) as unknown as Parameters<typeof frameDraws>[0];

describe('the culling A/B facts', () => {
  it('averages the draws and triangles over the counted frames and keeps the largest', () => {
    expect(frameDraws(counters([[100, 1000], [120, 3000], [110, 2000]]))).toEqual({ frames: 3, drawCalls: 110, triangles: 2000, drawCallsMax: 120, trianglesMax: 3000 });
  });

  it('has nothing to say without counted frames', () => {
    expect(frameDraws(null)).toBeNull();
    expect(frameDraws(counters([]))).toBeNull();
  });

  it('reads the culler\'s path, counts and times, with no table or pyramid as null', () => {
    const on = occlusionFacts({ occlusion: { path: 'hiz', source: 'setting', setting: 'auto', occludees: 40, tested: 900, culled: 300, pass1Culled: 280, pass2Drawn: 12, secondSkipped: { subtrees: 5, draws: 30, of: 50 }, ms: 0.4, gpuMs: 0.2, pyramid: { size: [640, 360], levels: 9, bytes: 1, frames: 77 }, copies: { inView: 600, drawn: 410 } } });
    expect(on).toEqual({ path: 'hiz', source: 'setting', setting: 'auto', occludees: 40, tested: 900, culled: 300, pass1Culled: 280, pass2Drawn: 12, secondSkipped: { subtrees: 5, draws: 30, of: 50 }, ms: 0.4, gpuMs: 0.2, pyramidFrames: 77, copiesInView: 600, copiesDrawn: 410 });
    const off = occlusionFacts({ occlusion: { path: 'off', source: 'page', setting: 'auto', occludees: 40, tested: 0, culled: 0, pass1Culled: 0, pass2Drawn: 0, ms: 0.01, gpuMs: null, pyramid: null, copies: null } });
    expect(off).toMatchObject({ path: 'off', source: 'page', secondSkipped: null, pyramidFrames: null, copiesInView: null, copiesDrawn: null, gpuMs: null });
    expect(occlusionFacts({})).toBeNull();
    expect(occlusionFacts(null)).toBeNull();
  });
});
