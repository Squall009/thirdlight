import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { GPU_PASS_CATEGORIES } from '@thirdlight/project-model';

import { categoriesOf, latestReport, median, overRounds, perfNumbers, perfReport } from './perf-report.mjs';

/** A headroom result trimmed to the fields the report reads. */
const headroom = (meanMs, gpuMs) => ({
  quality: 'low',
  gpuCategories: GPU_PASS_CATEGORIES,
  viewport: { width: 1280, height: 720 },
  cap: { fps: 30 },
  start: { load: [1.2, 1.1, 1.0] },
  fillS: 9,
  memory: { pageHeapMiB: 553, gpuMiB: 978 },
  rounds: [{ noLoad: { frames: 89, missed: 0, meanMs, p50: 33.2, p95: 38.3 }, gpu: { frameMs: gpuMs, resolutionMs: 0.4, categories: [{ category: 'near', medianMs: 3.1, spreadMs: 0.5 }, { category: 'shadows', medianMs: 0.6, spreadMs: 0.2 }] } }],
});

describe('the phase performance report', () => {
  it('reads frame rate, frame time, GPU time and memory from a headroom run', () => {
    const n = perfNumbers(headroom(33.42, 9.14));
    expect(n).toMatchObject({ fps: 29.9, missed: 0, frames: 89, frameP50Ms: 33.2, frameP95Ms: 38.3, gpuFrameMs: 9.14, pageHeapMiB: 553, gpuMiB: 978, capFps: 30 });
    expect(n.gpuMs).toEqual({ near: 3.1, far: null, shadows: 0.6, lighting: null, post: null, effects: null, fluids: null, plants: null, fog: null, relief: null });
  });

  it('reads its categories from the list the bench wrote, so every category of the engine shows', () => {
    const md = perfReport(perfNumbers(headroom(33.42, 9.14)), null);
    for (const c of GPU_PASS_CATEGORIES) expect(md).toContain(`| GPU ${c}`);
    // post and fog both hold the gas's march: the report says so beside both.
    expect(md.match(/\| GPU (post|fog) \([^)]*march[^)]*\) \|/g)).toHaveLength(2);
    expect(md).toContain('| GPU plants | — | — |');
    // A result from before the bench wrote its list: the categories its rounds measured.
    const old = headroom(33.42, 9.14);
    delete old.gpuCategories;
    expect(categoriesOf(old)).toEqual(['near', 'shadows']);
    // A kept report from before: its categories are its readings' keys, beside this run's.
    const kept = perfNumbers(old);
    delete kept.categories;
    expect(perfReport(kept, perfNumbers(headroom(40, 11)))).toContain('| GPU fog (its march also inside post) | — | — |');
  });

  it('shows the previous run beside this one, and dashes where a number is missing', () => {
    const md = perfReport(perfNumbers(headroom(33.42, 9.14)), perfNumbers(headroom(40, 11)), { previous: 'last phase' });
    expect(md).toContain("| GPU frame (the ballast line's intercept) | 9.14 ms | 11 ms |");
    expect(md).toContain('| GPU near | 3.1 ms (spread 0.5) | 3.1 ms (spread 0.5) |');
    expect(md).toContain("| GPU categories' sum (readable ones) | 3.7 ms | 3.7 ms |");
    expect(md).toContain('| GPU far | — | — |');
    expect(md).toContain('one round, with its repeats');
    const post = perfNumbers(headroom(33.42, 9.14));
    post.gpuMs.post = -6.15;
    expect(perfReport(post, null)).toContain('| GPU post (holds the gas\'s march, also in fog) | not readable (-6.15 ms) | — |');
    expect(md).toContain('never a gate');
    expect(perfReport(perfNumbers({ error: 'world not settled' }), null)).toContain('The bench reported an error: world not settled');
  });

  it('takes the median over rounds with the lowest and highest round, the readable categories\' sum and the round count', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([null, Number.NaN])).toBeNull();
    expect(overRounds([2.5], 0.3)).toEqual({ ms: 2.5, rounds: 1, min: 2.5, max: 2.5, ownSpread: 0.3 });
    expect(overRounds([3, null, 1, 2], 0.3)).toEqual({ ms: 2, rounds: 3, min: 1, max: 3, ownSpread: null });
    const h = headroom(33.42, 9.14);
    const round = (frameMs, near, post, postBelow, fluids) => ({
      noLoad: h.rounds[0].noLoad,
      gpu: {
        frameMs,
        resolutionMs: 0.4,
        categories: [
          { category: 'near', medianMs: near, spreadMs: 0.5, belowResolution: false },
          { category: 'post', medianMs: post, spreadMs: 0.3, belowResolution: postBelow },
          { category: 'fluids', medianMs: fluids, spreadMs: 0.6, belowResolution: true },
        ],
      },
    });
    // The third round gave no GPU reading, the fifth found no frame past the cap (every category 0): neither is a reading.
    const empty = { ...round(Number.NaN, 0, 0, true, 0), gpu: { ...round(0, 0, 0, true, 0).gpu, frameMs: null } };
    const n = perfNumbers({ ...h, rounds: [round(11, 2.2, 1.4, false, 0.1), round(8, 2.6, 1.1, false, 0.2), { noLoad: h.rounds[0].noLoad, gpu: null }, round(14, 2.4, 0.2, true, 0.3), empty] });
    expect(n.rounds).toBe(5);
    expect(n.gpuRounds).toBe(3);
    expect(n.gpuFrame).toEqual({ ms: 11, rounds: 3, min: 8, max: 14, ownSpread: null });
    expect(n.gpuFrameMs).toBe(11);
    expect(n.gpu.near).toEqual({ ms: 2.4, rounds: 3, min: 2.2, max: 2.6, ownSpread: null, belowResolution: false });
    // Two rounds of three read post above resolution: it is a number.
    expect(n.gpu.post).toMatchObject({ ms: 1.1, min: 0.2, max: 1.4, belowResolution: false });
    expect(n.gpu.fluids).toMatchObject({ ms: 0.2, belowResolution: true });
    expect(n.gpuMs).toMatchObject({ near: 2.4, post: 1.1, fluids: 0.2, far: null });
    // Near and post are summed; fluids, below resolution, is not.
    expect(n.gpuSumMs).toBe(3.5);
    const md = perfReport(n, null);
    expect(md).toContain("| GPU frame (the ballast line's intercept) | 11 ms (8–14, 3 rounds) | — |");
    expect(md).toContain('| GPU post (holds the gas\'s march, also in fog) | 1.1 ms (0.2–1.4, 3 rounds) | — |');
    expect(md).toContain('| GPU fluids | below resolution (0.2 ms, 0.1–0.3, 3 rounds) | — |');
    expect(md).toContain("| GPU categories' sum (readable ones) | 3.5 ms | — |");
    expect(md).toContain('the median over 3 rounds, with the lowest and highest round (2 of 5 rounds gave no GPU reading)');
    // A category reading negative above resolution is left out of the sum.
    const neg = perfNumbers({ ...h, rounds: [round(11, 2.2, -1.6, false, 0.1)] });
    expect(neg.gpu.post).toMatchObject({ ms: -1.6, belowResolution: false });
    expect(neg.gpuSumMs).toBe(2.2);
  });

  it('reads the newest kept report beside the one kept before it, and nothing when none is kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'perf-reports-'));
    try {
      expect(latestReport(join(dir, 'none'))).toBeNull();
      writeFileSync(join(dir, '2026-11-25T00-00-00-000Z-aaaa.json'), JSON.stringify(perfNumbers(headroom(40, 11))));
      expect(latestReport(dir)).toContain("| GPU frame (the ballast line's intercept) | 11 ms | — |");
      writeFileSync(join(dir, '2026-11-26T00-00-00-000Z-bbbb.json'), JSON.stringify(perfNumbers(headroom(33.42, 9.14))));
      const md = latestReport(dir);
      expect(md).toContain('(2026-11-26T00-00-00-000Z-bbbb)');
      expect(md).toContain("| GPU frame (the ballast line's intercept) | 9.14 ms | 11 ms |");
      expect(md).toContain('previous (2026-11-25T00-00-00-000Z-aaaa)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
