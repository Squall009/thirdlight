/**
 * A quality change traced in a running play (play-start's `--switch high,low`): each level is chosen through the play
 * control (`setQuality`, as a player's menu does), then the page is read until its voxel counts are still again (or a
 * timeout): the page's profiled frames (which frames drew, the longest stretch with none drawn, the frames over 100 ms
 * and their heaviest spans, each span's own ms over the switch), the animation-frame gaps the page's recorder saw, the
 * precompile's counts before and after (held present, gave up), the voxel material arrays' bytes over the switch, and
 * the voxel job pool (queued, the longest jobs). What rebuilds and for how long is read from these; nothing is
 * asserted. Bench data only: no production path.
 */
import type { Frame as PageFrame } from '@playwright/test';
import type { BenchApi } from './flight-camera';
import { spanMeans, type SpanFrame } from './travel';
import { readProfileSpikes } from './travel-page';

/** The spans that submit a frame's draws: a page frame with none drew nothing (a held present). */
export const SUBMIT_SPANS = ['render / draw submit', 'render / two-pass first render', 'render / two-pass second render', 'render / two-pass pyramid and lists'];

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** Finds the first object under `v` that has `key` (the diagnostics' nesting differs by section). */
function findKey(v: unknown, key: string, depth = 0): unknown {
  if (v === null || typeof v !== 'object' || depth > 6) return undefined;
  if (key in (v as Record<string, unknown>)) return (v as Record<string, unknown>)[key];
  for (const x of Object.values(v as Record<string, unknown>)) {
    const f = findKey(x, key, depth + 1);
    if (f !== undefined) return f;
  }
  return undefined;
}

/** The page's voxel material arrays' bytes now (the memory report's `voxelMaterials` row; null: no row). */
function voxelMaterialBytes(): number | null {
  const p = (globalThis as unknown as { __tlProfiler?: { read(): { counters?: { memory?: { rows?: Array<{ id: string; resident: number | null }> } } } } }).__tlProfiler;
  const row = p?.read().counters?.memory?.rows?.find((x) => x.id === 'voxelMaterials');
  return row?.resident ?? null;
}

/** The voxel material pool's counts a world (the page's draws; null: no hook or no pool): arrays, writes, classes. */
export function materialPoolCounts(): Record<string, unknown> | null {
  const h = (globalThis as unknown as { __tlVoxelPlay?: { stats(): { worlds: Record<string, { materialPool: Record<string, any> | null }> } } }).__tlVoxelPlay;
  if (h === undefined) return null;
  const out: Record<string, unknown> = {};
  for (const [name, w] of Object.entries(h.stats().worlds)) {
    const p = w.materialPool;
    out[name] = p === null ? null : { slots: p['slots'], slotEdge: p['slotEdge'], remakes: p['remakes'], bytes: p['bytes'], quarterPlanned: p['quarterPlanned'], fullPlanned: p['fullPlanned'], resident: p['resident'], wanted: p['wanted'], misses: p['misses'], overflow: p['overflow'], uploads: p['uploads'], bands: p['bands'], growSteps: p['growSteps'], promotions: p['promotions'], demotions: p['demotions'], stalls: p['stalls'], ready: p['ready'] };
  }
  return out;
}

/** What one frame of the recorder in the page holds that the switch reads (see play-start-cli's RECORDER). */
interface RecorderView {
  key: string;
  changed: number | null;
  epoch: number;
  gaps: Array<[number, number]>;
}

/** The longest run of page frames without a draw (ms from the last drawn frame's start to the next one's). */
export function longestUndrawn(frames: readonly SpanFrame[]): { ms: number; from: number | null; frames: number } {
  let best = { ms: 0, from: null as number | null, frames: 0 };
  let lastDrawn: number | null = null;
  let skipped = 0;
  for (const [start, , spans] of frames) {
    const drew = spans.some(([k]) => SUBMIT_SPANS.includes(k));
    if (!drew) {
      skipped++;
      continue;
    }
    if (lastDrawn !== null && start - lastDrawn > best.ms) best = { ms: start - lastDrawn, from: lastDrawn, frames: skipped };
    lastDrawn = start;
    skipped = 0;
  }
  return { ms: r2(best.ms), from: best.from, frames: best.frames };
}

/** One level chosen in the play and traced until the world's counts are still (or `timeoutMs`). */
export async function traceQualitySwitch(b: BenchApi, frame: () => Promise<PageFrame | null>, psid: string, level: string, o: { stillMs: number; timeoutMs: number; world: string }): Promise<Record<string, unknown>> {
  const diag = async (sections: string[]): Promise<Record<string, unknown> | undefined> => (await b.api(`play/${psid}/diagnostics`, { sections }).catch(() => ({ json: {} as Record<string, unknown> }))).json['diagnostics'] as Record<string, unknown> | undefined;
  const precompileOf = async (): Promise<unknown> => findKey(await diag(['renderer']), 'precompile') ?? null;
  const before = await precompileOf();
  let f = await frame();
  if (f === null) return { level, error: 'no game frame' };
  // Read the profile from now on (the cursor), so the window holds only the switch's frames.
  let cursor: unknown = (await f.evaluate(readProfileSpikes, null).catch(() => null))?.seq ?? null;
  const gapsBefore = ((await f.evaluate(() => (globalThis as { __tlPlayStart?: { gaps: unknown[] } }).__tlPlayStart?.gaps.length ?? 0).catch(() => 0)) as number) ?? 0;
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    const r = await b.api(`play/${psid}/control`, { command: 'setQuality', level });
    if (r.status === 200) break;
    if (i > 40) return { level, error: `setQuality: ${JSON.stringify(r.json).slice(0, 300)}` };
    await new Promise((res) => setTimeout(res, 250));
  }
  const sentMs = Date.now() - t0;
  const frames: SpanFrame[] = [];
  const material: Array<[number, number | null]> = [];
  const poolSeries: Array<[number, unknown]> = [];
  const pool: unknown[] = [];
  const holds: Array<[number, boolean]> = [];
  let settledAt: number | null = null;
  let polled = 0;
  while (Date.now() - t0 < o.timeoutMs) {
    await new Promise((res) => setTimeout(res, 250));
    f = (await frame().catch(() => null)) ?? f;
    const pr = await f!.evaluate(readProfileSpikes, cursor).catch(() => null);
    if (pr !== null) {
      cursor = pr.seq;
      frames.push(...pr.frames.page);
    }
    if (Date.now() - polled >= 1000) {
      polled = Date.now();
      const t = polled - t0;
      material.push([t, await f!.evaluate(voxelMaterialBytes).catch(() => null)]);
      poolSeries.push([t, await f!.evaluate(materialPoolCounts).catch(() => null)]);
      const pre = (await precompileOf()) as { running?: boolean } | null;
      holds.push([t, pre?.running === true]);
      const w = ((await diag(['runtime']))?.['runtime'] as { voxelWorlds?: Array<Record<string, any>> } | undefined)?.voxelWorlds?.find((x) => x['world'] === o.world);
      if (w?.['pool'] !== undefined) pool.push({ t, queued: w['pool'].queued, inFlight: w['pool'].inFlight, done: w['pool'].done, kinds: w['pool'].queuedKinds });
    }
    const rec = (await f!.evaluate(() => (globalThis as { __tlPlayStart?: unknown }).__tlPlayStart ?? null).catch(() => null)) as RecorderView | null;
    // Still: the counts unchanged for `stillMs`, and not before the switch had 5 s to start its work.
    if (rec !== null && rec.changed !== null && Date.now() - t0 > 5000 && rec.epoch + rec.changed < Date.now() - o.stillMs && holds[holds.length - 1]?.[1] !== true) {
      settledAt = Date.now() - t0;
      break;
    }
  }
  const after = await precompileOf();
  const rec = (await f!.evaluate(() => (globalThis as { __tlPlayStart?: unknown }).__tlPlayStart ?? null).catch(() => null)) as RecorderView | null;
  const gaps = (rec?.gaps ?? []).slice(gapsBefore).map(([at, ms]) => [Math.round(rec!.epoch + at - t0), r2(ms)]);
  const m = spanMeans(frames, 16);
  const longFrames = frames
    .filter(([, ms]) => ms > 100)
    .map(([start, ms, spans]) => ({ at: Math.round(start - t0), ms: r2(ms), top: [...spans].sort((a, c) => c[1] - a[1]).slice(0, 4).map(([k, v]) => [k, r2(v)]) }));
  const sim = ((await diag(['runtime']))?.['runtime'] as { voxelWorlds?: Array<Record<string, any>> } | undefined)?.voxelWorlds?.find((x) => x['world'] === o.world);
  return {
    level,
    startedAt: t0,
    sentMs,
    settledMs: settledAt,
    frames: frames.length,
    drawnFrames: frames.filter(([, , s]) => s.some(([k]) => SUBMIT_SPANS.includes(k))).length,
    longestUndrawn: longestUndrawn(frames),
    longFrames: longFrames.slice(0, 20),
    longFrameCount: longFrames.length,
    rafGapsOver100: gaps.slice(0, 30),
    spans: m.spans.map(([k, mean, worst]) => [k, r2(mean * m.frames), r2(worst)]),
    pageMs: r2(m.msPerFrame * m.frames),
    precompile: { before, after },
    holdsSampled: holds,
    voxelMaterialBytes: material,
    materialPool: poolSeries,
    programsAfterReady: (findKey(await diag(['renderer']), 'programsAfterReady') ?? null),
    pool,
    longestJobs: sim?.['pool']?.longest ?? null,
  };
}
