/**
 * The page's frame statistics: one snapshot per window with the frame
 * interval, the page work and the GPU time (average and worst), the GPU
 * null where nothing measures it; and the overlay's text.
 */
import { describe, expect, it } from 'vitest';

import { engineStatsOf, engineStatsReportOf, worldBudgetsOfReport, graphicsOfReport, programsStateOfReport, type BehaviorStats, type BehaviorStatsLighting, type ProgramsState } from '@thirdlight/runtime';
import type { GraphicsChoices } from '@thirdlight/project-model';

import { createFrameStats, createHostStats, geometryBytesOf, withNearLight } from './frame-stats';
import { statsOverlayLines, statsOverlayModeOf } from './stats-overlay';

const sources = (gpu: { ms: number; frames: number; worst: number } | null) => ({
  frame: () => ({ drawCalls: 12, triangles: 3400 }),
  gpu: () => gpu,
  textures: () => ({ residentBytes: 64 * 1024 * 1024, budgetBytes: 512 * 1024 * 1024 }),
  geometryBytes: () => 2048,
  entities: () => 9,
  quality: () => 'low',
  frameRateCap: () => 60,
});

describe('frame stats', () => {
  it('averages frames over the window and keeps the worst; a new snapshot each window', () => {
    const s = createFrameStats(sources({ ms: 30, frames: 5, worst: 9 }), 500);
    let t = 1000;
    expect(s.frame(2, t)).toBe(false);
    // 16 ms frames and one 50 ms hitch.
    const gaps = [16, 16, 50, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16];
    let ended = false;
    for (const [i, g] of gaps.entries()) {
      t += g;
      ended = s.frame(i === 2 ? 12 : 3, t);
      if (ended) break;
    }
    expect(ended).toBe(true);
    const snap = s.snapshot()!;
    expect(snap.frameMs.worst).toBe(50);
    expect(snap.frameMs.avg).toBeGreaterThan(16);
    expect(snap.fps).toBeCloseTo(1000 / snap.frameMs.avg, 0);
    expect(snap.cpuMs.worst).toBe(12);
    expect(snap.gpuMs).toEqual({ avg: 6, worst: 9 });
    expect(snap).toMatchObject({ drawCalls: 12, triangles: 3400, textureBytes: 64 * 1024 * 1024, textureBudgetBytes: 512 * 1024 * 1024, geometryBytes: 2048, entities: 9, quality: 'low', frameRateCap: 60 });
    expect(snap.windowMs).toBeGreaterThanOrEqual(500);
  });

  it('says the GPU time is not measured (null) without timestamp queries; the overlay writes so', () => {
    const s = createFrameStats(sources(null), 100);
    for (let t = 0; t <= 200; t += 20) s.frame(1, t);
    const snap = s.snapshot()!;
    expect(snap.gpuMs).toBeNull();
    const lines = statsOverlayLines(snap);
    expect(lines.find((l) => l.startsWith('gpu'))).toBe('gpu   not measured');
    expect(lines.find((l) => l.startsWith('tex'))).toBe('tex   64.0 MiB / 512.0 MiB');
  });

  it('says how many programs were built ahead, of those asked for (none on a host that builds none)', () => {
    const s = createFrameStats({ ...sources(null), prepared: () => ({ done: 12, total: 60 }) }, 100);
    for (let t = 0; t <= 200; t += 20) s.frame(1, t);
    const snap = s.snapshot()!;
    expect(snap.prepared).toEqual({ done: 12, total: 60 });
    // The simulation takes it as reported; a report without it reads as none, one that makes no sense is refused.
    expect(engineStatsOf(snap)?.prepared).toEqual({ done: 12, total: 60 });
    expect(engineStatsOf({ ...snap, prepared: undefined })?.prepared).toEqual({ done: 0, total: 0 });
    expect(engineStatsOf({ ...snap, prepared: { done: 3, total: 2 } })).toBeNull();
  });

  it('adds a line a connection and one for the networked objects when the simulation has them', () => {
    const s = createFrameStats(sources(null), 100);
    for (let t = 0; t <= 200; t += 20) s.frame(1, t);
    const snap = s.snapshot()!;
    expect(statsOverlayLines(snap).some((l) => l.startsWith('net'))).toBe(false);
    const link = { endpoint: 'game', state: 'open' as const, rttMs: 84.4, messagesIn: 9, bytesIn: 90, messagesOut: 3, bytesOut: 30, messagesInPerSecond: 20, bytesInPerSecond: 12_000, messagesOutPerSecond: 4, bytesOutPerSecond: 64, queued: 2 };
    const lines = statsOverlayLines(snap, { links: [link], objects: { count: 300, moving: 300, correctionsPerSecond: 3, spawnQueued: 40, pooled: 5 } });
    expect(lines.slice(-2)).toEqual(['net game open rtt 84 ms  in 20/s 12.0 k B/s  out 4/s 64 B/s  queued 2', 'netobj 300  corrections 3/s  spawn queue 40  pooled 5']);
  });

  it('reports the adapter\'s lighting at the frame it changes, not at the window\'s end, in stats the runtime takes', () => {
    let lighting: Omit<BehaviorStatsLighting, 'nearSettled'> & { nearSettled?: boolean } = { tier: 'medium', live: true, settled: false };
    const published: BehaviorStats[] = [];
    const host = createHostStats({ adapter: () => ({ qualityLevel: () => 'medium', lightingState: () => lighting }), entities: () => 0, worker: true, frameRateCap: () => 60, published: (s) => void published.push(s) });
    const frame = (): void => {
      host.begin();
      host.end();
    };
    frame();
    // The first frame reports the lighting at once (before any window ended): nothing measured yet, the level drawn.
    expect(published).toHaveLength(1);
    // An adapter that says nothing of the light round the camera has none to wait for.
    expect(published[0]).toMatchObject({ fps: 0, quality: 'medium', frameRateCap: 60, lighting: { tier: 'medium', live: true, settled: false, nearSettled: true } });
    frame();
    expect(published).toHaveLength(1);
    lighting = { tier: 'medium', live: true, settled: true };
    frame();
    expect(published).toHaveLength(2);
    expect(published[1]!.lighting.settled).toBe(true);
    // What the page publishes, the runtime takes.
    expect(engineStatsOf(published[1])).toEqual(published[1]);
    // The light round the camera (a page's voxel light volume) going unsettled and settled is reported at its frame too.
    lighting = { tier: 'medium', live: true, settled: true, nearSettled: false };
    frame();
    lighting = { tier: 'medium', live: true, settled: true, nearSettled: true };
    frame();
    frame();
    expect(published.map((p) => p.lighting.nearSettled)).toEqual([true, true, false, true]);
    expect(engineStatsOf(published[2])!.lighting.nearSettled).toBe(false);
  });

  it('reports the programs\' state at the frame it changes, for the scenes\' readiness only: the runtime reads it from the report, scripts\' stats never carry it', () => {
    let programs: ProgramsState = 'waiting';
    const published: BehaviorStats[] = [];
    const host = createHostStats({ adapter: () => ({ lightingState: () => ({ tier: 'low' as const, live: false, settled: true, nearSettled: true, programs }) }), entities: () => 0, worker: true, frameRateCap: () => 30, published: (s) => void published.push(s) });
    const frame = (): void => {
      host.begin();
      host.end();
    };
    frame();
    frame();
    programs = 'far';
    frame();
    programs = 'settled';
    frame();
    expect(published.map((p) => programsStateOfReport(p))).toEqual(['waiting', 'far', 'settled']);
    expect('programs' in engineStatsOf(published[0])!.lighting).toBe(false);
    // What a simulation in a worker is sent (checked, structured-cloned) keeps the state for its readiness.
    expect(published.map((p) => programsStateOfReport(structuredClone(engineStatsReportOf(p))))).toEqual(['waiting', 'far', 'settled']);
    expect(engineStatsReportOf({ ...published[0], lighting: { ...published[0]!.lighting, programs: 'soon' } })!.lighting).not.toHaveProperty('programs');
  });

  it('reports the light round the camera settled only for a presented frame: a frame the adapter skipped (a precompile holding the present) reads as unsettled', () => {
    const published: BehaviorStats[] = [];
    let skipped = true;
    const adapter = withNearLight({ qualityLevel: () => 'low', lightingState: () => ({ tier: 'low' as const, live: true, settled: true }), frameSkipped: () => skipped }, { nearSettled: () => true });
    const host = createHostStats({ adapter: () => adapter, entities: () => 0, worker: true, frameRateCap: () => 30, published: (s) => void published.push(s) });
    const frame = (): void => {
      host.begin();
      host.end();
    };
    // Frames held while the programs build: the draws' light is settled, but nothing was shown.
    for (let i = 0; i < 5; i++) frame();
    expect(published.map((p) => p.lighting.nearSettled)).toEqual([false]);
    // The first presented frame: reported settled at once, which is what a scene's readiness waits for.
    skipped = false;
    frame();
    expect(published.map((p) => p.lighting.nearSettled)).toEqual([false, true]);
    expect(engineStatsOf(published[1])!.lighting.nearSettled).toBe(true);
    // Held again (a scene attached, a new precompile): unsettled again until the next present.
    skipped = true;
    frame();
    expect(published.at(-1)!.lighting.nearSettled).toBe(false);
    // Draws not settled stay unsettled whether or not the frame was presented.
    const unlit = withNearLight({ lightingState: () => ({ tier: 'low' as const, live: true, settled: true }), frameSkipped: () => false }, { nearSettled: () => false });
    expect((unlit.lightingState() as unknown as { nearSettled: boolean }).nearSettled).toBe(false);
  });

  it('reports the sound turning on at its frame (ctx.stats.audio), between windows, and the runtime takes it', () => {
    const published: BehaviorStats[] = [];
    let sound: 'locked' | 'unlocked' = 'locked';
    const host = createHostStats({ adapter: () => null, entities: () => 0, worker: true, frameRateCap: () => 30, audio: () => sound, published: (s) => void published.push(s) });
    const frame = (): void => {
      host.begin();
      host.end();
    };
    frame();
    frame();
    expect(published.map((p) => p.audio)).toEqual(['locked']);
    sound = 'unlocked';
    frame();
    expect(published.map((p) => p.audio)).toEqual(['locked', 'unlocked']);
    expect(engineStatsOf(published[1])!.audio).toBe('unlocked');
    // A report that says nothing of the sound reads as locked; a state it does not know is not stats.
    expect(engineStatsOf({ ...published[1], audio: undefined })!.audio).toBe('locked');
    expect(engineStatsOf({ ...published[1], audio: 'loud' })).toBeNull();
  });

  it('prefers adapter frameStats over full diagnostics when present', () => {
    const published: BehaviorStats[] = [];
    let frameStatsCalls = 0;
    let diagnosticsCalls = 0;
    const origNow = performance.now.bind(performance);
    let nowMs = 1000;
    performance.now = () => nowMs;
    try {
      const host = createHostStats({
        adapter: () => ({
          frameStats: () => {
            frameStatsCalls += 1;
            return { frame: { drawCalls: 42, triangles: 9001 }, occlusion: { path: 'hiz', tested: 120, culled: 35 } };
          },
          diagnostics: () => {
            diagnosticsCalls += 1;
            return { ok: true, diagnostics: { frame: { drawCalls: 1, triangles: 1 } } };
          },
        }),
        entities: () => 5,
        worker: true,
        frameRateCap: () => 60,
        published: (s) => void published.push(s),
      });
      host.begin();
      host.end();
      nowMs = 1600;
      host.begin();
      nowMs = 1608;
      host.end();
    } finally {
      performance.now = origNow;
    }
    expect(frameStatsCalls).toBe(1);
    expect(diagnosticsCalls).toBe(0);
    const snap = published.at(-1)!;
    expect(snap.drawCalls).toBe(42);
    expect(snap.triangles).toBe(9001);
    expect(snap.occlusion).toEqual({ path: 'hiz', tested: 120, culled: 35 });
  });

  it('reads geometry bytes from the model kinds without their embedded images, and the overlay setting', () => {
    expect(geometryBytesOf({ model: { bytes: 1000, textures: { bytes: 600 } }, 'effect-model': { bytes: 50 }, texture: { bytes: 9999 } })).toBe(450);
    expect(statsOverlayModeOf({})).toBe('off');
    expect(statsOverlayModeOf({ stats_overlay: 0 })).toBe('off');
    expect(statsOverlayModeOf({ stats_overlay: 1 })).toBe('shown');
    expect(statsOverlayModeOf({ stats_overlay: 2 })).toBe('hidden');
  });
});

describe("the voxel worlds' budgets beside the quality id", () => {
  it('ride the page’s report to the simulation (worker or page), never into scripts’ stats; none told: absent, the floor', () => {
    const GIB = 2 ** 30;
    const told = { farGpu: 3 * GIB, stream: 4 * GIB };
    let budgets: typeof told | null = told;
    const stats = createFrameStats({ ...sources(null), worldBudgets: () => budgets }, 10);
    stats.frame(1, 0);
    stats.frame(1, 20);
    const report = stats.snapshot()!;
    expect([report.quality, report.worldBudgets]).toEqual(['low', told]);
    expect('worldBudgets' in engineStatsOf(report)!).toBe(false);
    // What a worker is sent (structured clone), and what its runtime reads of it.
    const sent = structuredClone(engineStatsReportOf(report)!);
    expect(worldBudgetsOfReport(sent)).toEqual(told);
    budgets = null;
    stats.frame(1, 40);
    const none = stats.snapshot()!;
    expect('worldBudgets' in none).toBe(false);
    expect(worldBudgetsOfReport(engineStatsReportOf(none))).toBeNull();
  });
});

describe("the player's own graphics choices beside the quality id", () => {
  it('ride the report to the simulation, checked there, never into scripts’ stats; none: absent', () => {
    let choices: GraphicsChoices = { drawDistance: 0.5, reflections: 'off' };
    const stats = createFrameStats({ ...sources(null), graphics: () => choices }, 10);
    stats.frame(1, 0);
    stats.frame(1, 20);
    const report = stats.snapshot()!;
    expect(report.graphics).toEqual(choices);
    expect('graphics' in engineStatsOf(report)!).toBe(false);
    const sent = structuredClone(engineStatsReportOf({ ...report, graphics: { ...choices, nope: 1, water: 'sideways' } })!);
    expect(graphicsOfReport(sent)).toEqual(choices);
    choices = {};
    stats.frame(1, 40);
    expect('graphics' in stats.snapshot()!).toBe(false);
    expect(graphicsOfReport(stats.snapshot())).toEqual({});
  });
});
