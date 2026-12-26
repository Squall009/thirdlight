/**
 * A window of the game page under the browser's sampling profiler (play-start's `--cpu-profile`), read with
 * cpu-profile.ts: the page's animation frames timed in the page, the profiler's clock tied to the page's by a marked
 * busy loop the page runs at the window's start, and the bundles the samples name indexed from their own text.
 * Bench data only.
 */
import type { CDPSession, Frame } from '@playwright/test';

import { bundleIndex, cpuSamples, hitchSplit, inclusiveMs, markTime, selfMs, type BundleIndex, type CpuProfile, type CpuSample } from './cpu-profile';

/** Runs in the game page: its animation frames' times (`performance.now()` in each callback) until read. */
export function startFrameTimes(): void {
  const g = globalThis as unknown as { __tlFrameTimes?: { times: number[]; on: boolean } };
  const st = { times: [] as number[], on: true };
  g.__tlFrameTimes = st;
  const tick = (): void => {
    st.times.push(performance.now());
    if (st.on) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Runs in the game page: the frames' times so far, and the recording stopped. */
export function stopFrameTimes(): number[] {
  const g = globalThis as unknown as { __tlFrameTimes?: { times: number[]; on: boolean } };
  const st = g.__tlFrameTimes;
  if (st === undefined) return [];
  st.on = false;
  return st.times;
}

/** Runs in the game page: a 6 ms busy loop the profile can find by its name; the page's time at its start. */
export function clockMark(): number {
  function tlBenchClockMark(): number {
    const t0 = performance.now();
    let x = 0;
    while (performance.now() - t0 < 6) x += 1;
    return x >= 0 ? t0 : -1;
  }
  return tlBenchClockMark();
}

/** The marked loop's function name. */
export const CLOCK_MARK = 'tlBenchClockMark';

const indexes = new Map<string, Promise<BundleIndex | null>>();

/** A script's bundle index (fetched once a url; null: not a bundle of ours, or not reachable). */
async function indexOf(url: string): Promise<BundleIndex | null> {
  if (!/^https?:\/\//.test(url) || !/\.m?js(\?|$)/.test(url)) return null;
  let p = indexes.get(url);
  if (p === undefined) {
    p = fetch(url).then(
      async (r) => (r.ok ? bundleIndex(await r.text()) : null),
      () => null,
    );
    indexes.set(url, p);
  }
  return p;
}

export interface ProfiledWindow {
  /** The profile as the browser gave it (a `.cpuprofile` DevTools opens). */
  readonly profile: CpuProfile;
  readonly samples: readonly CpuSample[];
  /** The page's animation frames (page ms). */
  readonly frames: readonly number[];
  /** Profiler µs = page ms × 1000 + `offsetUs` (null: the mark was not found). */
  readonly offsetUs: number | null;
}

/** `during` run with the page's frames timed and the profiler sampling every `intervalUs`. */
export async function profiledWindow(session: CDPSession, f: Frame, intervalUs: number, during: () => Promise<void>): Promise<ProfiledWindow> {
  await session.send('Profiler.enable');
  await session.send('Profiler.setSamplingInterval', { interval: intervalUs });
  await session.send('Profiler.start');
  const mark = await f.evaluate(clockMark);
  await f.evaluate(startFrameTimes);
  let frames: number[] = [];
  try {
    await during();
  } finally {
    // The frames are read before the profiler stops (stopping serializes the profile on the page's thread).
    frames = await f.evaluate(stopFrameTimes).catch(() => [] as number[]);
  }
  const { profile } = (await session.send('Profiler.stop')) as unknown as { profile: CpuProfile };
  await session.send('Profiler.disable');
  const urls = [...new Set(profile.nodes.map((n) => n.callFrame.url).filter((u) => u !== ''))];
  const index = new Map<string, BundleIndex | null>();
  for (const u of urls) index.set(u, await indexOf(u));
  const samples = cpuSamples(profile, (u) => index.get(u) ?? null);
  const markedAt = markTime(samples, CLOCK_MARK);
  return { profile, samples, frames, offsetUs: markedAt === null ? null : markedAt - mark * 1000 };
}

/** The functions a settled view's split names (Q11's: the sets' cull, the copy table's work, three's per-draw work). */
export const WATCHED: ReadonlyArray<readonly [label: string, key: RegExp]> = [
  ['view cull (all draws)', /^three-adapter\/view-cull\.ts ViewCuller\.update$/],
  ['GpuCopySet.cull (every set)', /^three-adapter\/copies-gpu\.ts GpuCopySet\.cull$/],
  ['InstanceOcclusion.update', /^three-adapter\/occlusion-instances\.ts InstanceOcclusion\.update$/],
  ['CopyRowsTable.list', /^three-adapter\/copy-rows\.ts CopyRowsTable\.list$/],
  ['CopyRowsTable.writeCopies', /^three-adapter\/copy-rows\.ts CopyRowsTable\.writeCopies$/],
  ['CopyRowsTable.run', /^three-adapter\/copy-rows\.ts CopyRowsTable\.run$/],
  ['CopyRowsTable.writeData', /^three-adapter\/copy-rows\.ts CopyRowsTable\.writeData$/],
  ['CopyRowsTable.writeFloats', /^three-adapter\/copy-rows\.ts CopyRowsTable\.writeFloats$/],
  ['InstanceOcclusion.writeTable', /^three-adapter\/occlusion-instances\.ts InstanceOcclusion\.writeTable$/],
  ['dirty range flushes', /^three-adapter\/occlusion-instances\.ts \w+\.flush$/],
  ['GpuCopySet (other methods)', /^three-adapter\/copies-gpu\.ts GpuCopySet\.(?!cull$)\w+$/],
  ['three Renderer._renderScene', /^three\/build\/three\.webgpu\.js Renderer\._renderScene$/],
  ['three Renderer._projectObject (walk)', /^three\/build\/three\.webgpu\.js Renderer\._projectObject$/],
  ['three Renderer._renderObjectDirect', /^three\/build\/three\.webgpu\.js Renderer\._renderObjectDirect$/],
  ['three Skeleton.update', /^three\/build\/three\.core\.js Skeleton\.update$/],
  ['animator poses (mixed)', /^three-adapter\/model-pose\.ts ModelPose\.(play|end|write)$/],
  ['animator poses (matrices)', /^three-adapter\/model-pose\.ts ModelPose\.place$/],
  ['character parts', /^three-adapter\/character-\w+\.ts /],
];

const r2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * A settled window: busy page ms a drawn frame (the window's length at the display cap `capHz`: the page's animation
 * frames run at the display's rate and draw every n-th), the watched functions' ms a frame with what they call, the
 * top self times.
 */
export function viewSplit(w: ProfiledWindow, capHz: number): Record<string, unknown> {
  if (w.offsetUs === null || w.frames.length < 2) return { error: 'no clock mark or frames' };
  const from = w.frames[0]! * 1000 + w.offsetUs;
  const to = w.frames[w.frames.length - 1]! * 1000 + w.offsetUs;
  const n = ((to - from) / 1e6) * capHz;
  const all = inclusiveMs(w.samples, from, to);
  const busy = w.samples.filter((s) => s.t >= from && s.t <= to && s.stack[0] !== '(idle)' && s.stack[0] !== '(program)').reduce((a, s) => a + s.dt, 0) / 1000;
  const watched = WATCHED.map(([label, re]) => [label, r2([...all].filter(([k]) => re.test(k)).reduce((a, [, ms]) => a + ms, 0) / n)] as const);
  const ours = [...all].filter(([k]) => k.startsWith('three-adapter/') || k.startsWith('game-host/')).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, ms]) => [k, r2(ms / n)] as const);
  return { frames: r2(n), animationFrames: w.frames.length - 1, windowMs: r2((to - from) / 1000), busyMsPerFrame: r2(busy / n), watched: Object.fromEntries(watched), inclusiveTop: ours, selfTop: selfMs(w.samples, from, to, 30).map(([k, ms]) => [k, r2(ms / n)] as const) };
}

/**
 * Every animation frame longer than `boundMs` in the window (the page held past its cap's interval + 10 ms): when (ms
 * from the window's start), how long, and its time by hitch category; the categories summed over all of them.
 */
export function hitches(w: ProfiledWindow, boundMs: number): Record<string, unknown> {
  if (w.offsetUs === null || w.frames.length < 2) return { error: 'no clock mark or frames' };
  const list: Array<{ at: number; ms: number; split: Record<string, number>; top: Array<readonly [string, number]> }> = [];
  const total: Record<string, number> = {};
  for (let i = 1; i < w.frames.length; i += 1) {
    const ms = w.frames[i]! - w.frames[i - 1]!;
    if (ms <= boundMs) continue;
    const from = w.frames[i - 1]! * 1000 + w.offsetUs;
    const to = w.frames[i]! * 1000 + w.offsetUs;
    const split = hitchSplit(w.samples, from, to);
    for (const [k, v] of Object.entries(split)) total[k] = r2((total[k] ?? 0) + v);
    list.push({ at: Math.round(w.frames[i - 1]! - w.frames[0]!), ms: r2(ms), split, top: selfMs(w.samples, from, to, 5).map(([k, v]) => [k, r2(v)] as const) });
  }
  const worst = list.reduce((a, h) => Math.max(a, h.ms), 0);
  return { frames: w.frames.length - 1, boundMs: r2(boundMs), over: list.length, worstMs: worst, total, list };
}
