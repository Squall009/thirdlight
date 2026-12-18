/**
 * One page measured the same way whatever draws it — a Thirdlight export or
 * the plain three.js page (tools/perf/bare/): 1920×1080 at device pixel
 * ratio 1, uncapped (no vsync, no frame-rate limit), on the host's GPU.
 *
 * In order, once the scene has settled:
 * 1. frames (rendered-frame intervals, draws, triangles, counted at the
 *    graphics API by instrument.ts) and the renderer process's main-thread
 *    task time per frame (CDP), with nothing else switched on;
 * 2. the scene three walks and the live GPU objects, uniform buffers among them;
 * 3. GPU time per render pass (three's timestamp queries, frame-probe.ts);
 * 4. a CPU profile split by package (profile.ts);
 * 5. optionally a dump of the drawn scene (scene-dump.ts) and a screenshot.
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

import { chromium, type Browser, type Page } from '@playwright/test';

import { FRAME_RATE_CAP_URL_PARAM } from '@thirdlight/runtime';

import { browserLaunchEnv, GPU_ARGS } from '../../tests/e2e/browser-env.mjs';
import { installFrameProbe, probeGpuPasses, probeOcclusionOracle, probeSceneCounts, probeSetGpuTiming, type GpuTimings, type SceneCounts } from './frame-probe';
import type { OracleResult } from '@thirdlight/three-adapter';
import { installFrameCallCounts, installPerfInstrumentation, readSample, startRecording, type FrameEvent, type PageSample } from './instrument';
import { profileSplit, type ProfileSplit } from './profile';
import { gpuMeasureOnPage, measureGpuOnPage } from './gpu-measure-page';
import type { GpuMeasurement } from '@thirdlight/game-host';
import { profileSummary, type ProfileReport, type ProfileSummary } from '@thirdlight/game-host';
import { dumpScene, type DumpSummary } from './scene-dump';
import { histogram, summarize, type Summary } from './stats';

export const FRAME_VIEWPORT = { width: 1920, height: 1080 } as const;

/**
 * A `--viewport WxH` value (e.g. `1280x720`): the page size a run measures at. The low tier's goal is 720p, the
 * records before it are 1080p, so a run names the size it measured rather than assuming one.
 */
export function parseViewport(value: string | undefined, dflt: { width: number; height: number } = FRAME_VIEWPORT): { width: number; height: number } {
  if (value === undefined) return { width: dflt.width, height: dflt.height };
  const m = /^(\d+)x(\d+)$/.exec(value);
  const width = m === null ? NaN : Number(m[1]);
  const height = m === null ? NaN : Number(m[2]);
  if (!(width >= 64 && width <= 7680 && height >= 64 && height <= 4320)) throw new Error(`--viewport: WxH in pixels (e.g. 1280x720), not ${value}`);
  return { width, height };
}
/** No vsync and no frame-rate cap: the frame costs what it costs. */
export const UNCAPPED_ARGS = ['--disable-gpu-vsync', '--disable-frame-rate-limit'];

/**
 * A measured page's URL with the game's own frame-rate cap pinned off
 * (`?frameRateCap=none`; Play takes it from the editor's URL): the browser
 * flags above lift the browser's cap, this one a game's. Pages without a
 * game ignore it.
 */
export function uncappedUrl(url: string): string {
  const hash = url.indexOf('#');
  const [base, frag] = hash < 0 ? [url, ''] : [url.slice(0, hash), url.slice(hash)];
  return `${base}${base.includes('?') ? '&' : '?'}${FRAME_RATE_CAP_URL_PARAM}=none${frag}`;
}

export type FrameRenderer = 'webgpu' | 'webgl2';

/** A frame longer than this (ms) missed 60 Hz (the soft targets count them while streaming and re-baking). */
export const LONG_FRAME_MS = 16.7;

/** A step before measuring (a game copy reaches its view this way); `down` holds a key (a player walking) until an `up` of it. */
export type PageStep = { wait: number } | { key: string } | { down: string } | { up: string } | { click: [number, number] };

export interface FrameRunOptions {
  /** Page URL (query included). */
  url: string;
  warmupMs: number;
  recordMs: number;
  /** 0 skips the GPU pass timings. */
  gpuMs: number;
  /** 0 skips the CPU profile. */
  profileMs: number;
  steps?: readonly PageStep[];
  /** Steps taken while the frames are recorded (from its start; the record lasts at least `recordMs`). */
  during?: readonly PageStep[];
  /** Count each frame's heavy GPU-side calls (`missedCalls`, `heavyCalls`; a little main-thread cost per call). */
  frameCalls?: boolean;
  /** Read a script's text for the profile's attribution (null: by file name). */
  sourceOf?: (url: string) => string | null;
  /** Dump the drawn scene through the page's origin (the server writes it). */
  dump?: boolean;
  shot?: string;
  /** Trace this long (ms) for each thread's busy time (0 or absent: no trace). */
  busyMs?: number;
  /** After the record, the page's GPU measurement (game-host gpu-measure.ts: ms per pass category) with these options. */
  gpuMeasure?: { readonly repeats?: number; readonly only?: readonly string[] };
  /** The longest wait (ms) for the scene to settle (absent: 90 s; a flying camera's scene never stops changing). */
  settleMs?: number;
  /** Last, after everything else (it makes the page build its programs again): the occlusion oracle's count. */
  oracle?: boolean;
  /**
   * With `oracle`: then leave out of the view every draw the oracle found wholly hidden and measure the frames
   * again (frames, draws, main thread, GPU passes): what an ideal culling of whole draws would save here.
   */
  oracleCull?: boolean;
  /** The page size (absent: {@link FRAME_VIEWPORT}), at device pixel ratio 1. */
  viewport?: { width: number; height: number };
}

/** The frames measured again with the draws the oracle found wholly hidden left out of the view. */
export interface OracleCulledRun {
  hiddenDraws: number;
  frames: { n: number; fps: number; p50: number; p95: number; p99: number; mean: number };
  draws: Summary;
  tris: Summary;
  mainThread: { taskMsPerFrame: number };
  gpu: GpuTimings | null;
}

/**
 * Busy time per second of wall clock, from a Chrome trace's top-level tasks: the page's main thread, its
 * workers (the simulation, mesh workers) and the GPU process's threads (the work the page's draws hand it), and
 * frames drawn per second. Tracing adds its own cost to every thread, so compare runs with each other, not with
 * the untraced main-thread time. The GPU's own busy time is not here: three's pass timestamps include the waits
 * between passes and grow with idle time at a capped rate, so they do not measure it.
 */
export interface ThreadBusy {
  readonly seconds: number;
  readonly fps: number;
  readonly mainMsPerS: number;
  readonly workerMsPerS: number;
  readonly gpuProcessMsPerS: number;
}

/** The integrated GPU's clock files (i915/xe sysfs), or null on a host without them. */
function gpuClockFile(name: 'gt_cur_freq_mhz' | 'gt_RP0_freq_mhz'): string | null {
  for (let i = 0; i < 4; i++) {
    const f = `/sys/class/drm/card${i}/${name}`;
    if (existsSync(f)) return f;
  }
  return null;
}
export const gpuMaxMhz = (): number | null => {
  const f = gpuClockFile('gt_RP0_freq_mhz');
  return f === null ? null : Number(readFileSync(f, 'utf8'));
};
/** Samples the GPU's requested clock every 50 ms until `stop()`, which returns the mean (MHz). */
export function gpuClockSampler(): { stop(): number } | null {
  const f = gpuClockFile('gt_cur_freq_mhz');
  if (f === null) return null;
  const seen: number[] = [];
  const take = (): void => {
    const v = Number(readFileSync(f, 'utf8'));
    if (Number.isFinite(v)) seen.push(v);
  };
  take();
  const timer = setInterval(take, 50);
  return {
    stop: () => {
      clearInterval(timer);
      take();
      return Math.round(seen.reduce((a, b) => a + b, 0) / seen.length);
    },
  };
}

export interface FrameRunResult {
  url: string;
  /** The page size measured at (reports before it was recorded: {@link FRAME_VIEWPORT}). */
  viewport?: { width: number; height: number };
  rendererChoice: PageSample['renderer'];
  apis: string[];
  firstFrameMs: number | null;
  settledMs: number;
  frames: { n: number; fps: number; p50: number; p95: number; p99: number; mean: number; max?: number; /** Share of frames per `FRAME_HISTOGRAM_EDGES_MS` bucket. */ histogram?: number[]; /** Frames longer than a 60 Hz frame ({@link LONG_FRAME_MS}), and those that missed a 60 Hz display's next refresh (half a frame longer: a vsync interval's jitter is not a miss). */ long?: number; missed?: number; /** When (page ms) the missed ones ended (at most 100). */ missedAt?: number[] };
  draws: Summary;
  /** Triangles per frame, indirect draws left out (the GPU writes their counts). */
  tris: Summary;
  /** Indirect draws per frame (present when any): the draws `tris` leaves out. */
  indirectDraws?: Summary;
  /**
   * The page's main thread per drawn frame: its tasks' wall time (`taskMsPerFrame`) and the CPU time the thread
   * actually ran (`cpuMsPerFrame`, CDP `ThreadTime`). Under host load a task's wall time grows with the time the
   * thread waited for a core; its CPU time does not, so a check that must not read host load uses the CPU time.
   */
  mainThread: { taskMsPerFrame: number; cpuMsPerFrame?: number; busyShare: number };
  scene: SceneCounts;
  live: PageSample['live'];
  /** WebGPU calls per frame (passes, pipeline and bind-group switches, buffer writes, texture uploads, submits). */
  gpuCalls?: PageSample['gpuCallsPerFrame'];
  /** The WebGPU shader modules the page made (distinct programs and their sizes). */
  shaders?: PageSample['shaderModules'];
  /** The most textures one program reads, and the API's per-stage limit. */
  textureUnits?: PageSample['textureUnits'];
  gpu: GpuTimings | null;
  /**
   * The GPU's requested clock (MHz, the kernel's `gt_cur_freq_mhz`) over the frame record and over the GPU-timing
   * window, and its maximum: at a capped rate the clock governor slows the GPU until its passes fill most of the
   * frame, so pass times alone do not rank two configs; ms × clock ÷ max is the time at full clock. Null where the
   * host does not expose it.
   */
  gpuClock?: { recordMhz: number; gpuWindowMhz: number | null; maxMhz: number } | null;
  profile: ProfileSplit | null;
  /** The engine's frame profile over the record's last frames (`__tlProfiler`): each thread's own ms a frame. */
  engineProfile?: ProfileSummary | null;
  busy?: ThreadBusy;
  dump?: DumpSummary | string;
  /** The engine's user-timing marks (`tl:…`) seen by the end of the run. */
  marks?: PageSample['marks'];
  /** Each missed frame and the frame before it, with their heavy GPU-side calls (uploads, allocations, program builds). */
  missedCalls?: FrameEvent[];
  /** The heavy GPU-side calls over the whole record, by name (count, and `name:bytes`), and how many frames made any. */
  heavyCalls?: { frames: number; calls: Record<string, number>; /** Frames that built programs or allocated textures (at most 60). */ builds: FrameEvent[] };
  /** What the view draws that no pixel shows (`oracle`), or why it could not be counted. */
  oracle?: OracleResult | { error: string };
  oracleCulled?: OracleCulledRun;
  /** The page's GPU measurement per pass category (`gpuMeasure`), or why it could not run. */
  gpuMeasure?: GpuMeasurement | { error: string };
  errors: string[];
}

/** `vsync`: draw at the display's rate as a player's browser does (frame drops show as long intervals) instead of uncapped. */
export async function launchGpuBrowser(o: { vsync?: boolean; headed?: boolean } = {}): Promise<Browser> {
  return chromium.launch({ ...(o.headed === true ? { headless: false } : {}), env: browserLaunchEnv() as Record<string, string>, args: [...GPU_ARGS, '--enable-precise-memory-info', '--js-flags=--expose-gc', '--autoplay-policy=no-user-gesture-required', ...(o.vsync === true ? [] : UNCAPPED_ARGS)] });
}

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.ktx2': 'image/ktx2', '.glb': 'model/gltf-binary', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ogg': 'audio/ogg', '.ttf': 'font/ttf', '.bin': 'application/octet-stream' };

export interface StaticSite {
  url: string;
  /** The file a URL path is served from (null: none). */
  fileOf(path: string): string | null;
  close(): Promise<void>;
}

/**
 * A static server over `root`, with extra mounts (`/three/` → node_modules/three)
 * and PUT `/__dump/<name>` writing into `dumpDir`.
 */
export function serveStatic(root: string, mounts: Record<string, string> = {}, dumpDir?: string): Promise<StaticSite> {
  const fileOf = (path: string): string | null => {
    const rel = normalize(decodeURIComponent(path.split('?')[0]!)).replace(/^\/+/, '') || 'index.html';
    for (const [prefix, dir] of Object.entries(mounts)) {
      if (rel.startsWith(prefix)) {
        const f = join(dir, rel.slice(prefix.length));
        return f.startsWith(dir) && existsSync(f) && statSync(f).isFile() ? f : null;
      }
    }
    const f = join(root, rel);
    return f.startsWith(root) && existsSync(f) && statSync(f).isFile() ? f : null;
  };
  const server = createServer((req, res) => {
    const path = req.url ?? '/';
    if (req.method === 'PUT' && path.startsWith('/__dump/') && dumpDir !== undefined) {
      const name = path.slice('/__dump/'.length).replace(/[^a-z0-9._-]/gi, '');
      const parts: Buffer[] = [];
      req.on('data', (d: Buffer) => parts.push(d));
      req.on('end', () => {
        mkdirSync(dumpDir, { recursive: true });
        writeFileSync(join(dumpDir, name), Buffer.concat(parts));
        res.end('ok');
      });
      return;
    }
    const file = fileOf(path);
    if (file === null) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      ok({ url: `http://127.0.0.1:${port}/`, fileOf, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

/** A site's scripts as text for the profile (by URL path). */
export function sourcesOf(site: StaticSite): (url: string) => string | null {
  const cache = new Map<string, string | null>();
  return (url) => {
    if (!url.startsWith(site.url)) return null;
    if (!cache.has(url)) {
      const f = site.fileOf(`/${url.slice(site.url.length)}`);
      cache.set(url, f === null ? null : readFileSync(f, 'utf8'));
    }
    return cache.get(url)!;
  };
}

/** Wait until the scene stops changing (its mesh count steady for 3 s) or `maxMs` passed. */
async function settle(page: import('@playwright/test').Page, maxMs: number): Promise<number> {
  const t0 = Date.now();
  let last = -1;
  let same = 0;
  while (Date.now() - t0 < maxMs) {
    const c = await page.evaluate(probeSceneCounts);
    const key = c.meshes * 100_000 + c.objects;
    same = key === last && key > 0 ? same + 1 : 0;
    last = key;
    if (same >= 3) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return Date.now() - t0;
}

async function runSteps(page: Page, steps: readonly PageStep[]): Promise<void> {
  for (const st of steps) {
    if ('wait' in st) await new Promise((r) => setTimeout(r, st.wait));
    if ('key' in st) await page.keyboard.press(st.key);
    if ('down' in st) await page.keyboard.down(st.down);
    if ('up' in st) await page.keyboard.up(st.up);
    if ('click' in st) await page.mouse.click(st.click[0], st.click[1]);
  }
}

export async function measurePage(browser: Browser, opts: FrameRunOptions): Promise<FrameRunResult> {
  const context = await browser.newContext({ viewport: { ...(opts.viewport ?? FRAME_VIEWPORT) }, deviceScaleFactor: 1 });
  await context.addInitScript(installPerfInstrumentation);
  if (opts.frameCalls === true) await context.addInitScript(installFrameCallCounts);
  // TL_PERF_STACKS=1: the frame calls also name where a program link or a large allocation came from.
  if (process.env['TL_PERF_STACKS'] === '1') await context.addInitScript(() => { (window as unknown as { __tlStacks?: boolean }).__tlStacks = true; });
  await context.addInitScript(installFrameProbe, { timestamps: opts.gpuMs > 0 });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`.slice(0, 500)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`.slice(0, 300));
  });
  try {
    await page.goto(uncappedUrl(opts.url));
    const first = await page
      .waitForFunction(() => (window as unknown as { __tlPerf?: { firstDrawAt: number | null } }).__tlPerf?.firstDrawAt ?? null, null, { timeout: 180_000 })
      .then((h) => h.jsonValue() as Promise<number>)
      // A page that never draws says why (its errors), not only that it timed out.
      .catch((e: unknown) => {
        throw new Error(`${e instanceof Error ? e.message : String(e)}; page errors: ${errors.join(' | ') || 'none'}`);
      });
    await runSteps(page, opts.steps ?? []);
    await page.evaluate(probeSetGpuTiming, false);
    const settledMs = await settle(page, opts.settleMs ?? 90_000);
    await new Promise((r) => setTimeout(r, opts.warmupMs));

    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = async (): Promise<Record<string, number>> => Object.fromEntries(((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.map((m) => [m.name, m.value]));
    const a = await metrics();
    const t0 = performance.now();
    await page.evaluate(startRecording);
    const recordClock = gpuClockSampler();
    const t1 = performance.now();
    await runSteps(page, opts.during ?? []);
    await new Promise((r) => setTimeout(r, Math.max(0, opts.recordMs - (performance.now() - t1))));
    const recordMhz = recordClock?.stop() ?? null;
    const sample = await page.evaluate(readSample, true);
    await dumpFragmentPrograms(page, opts.url);
    const b = await metrics();
    const wall = performance.now() - t0;
    const taskMs = ((b['TaskDuration'] ?? 0) - (a['TaskDuration'] ?? 0)) * 1000;
    const cpuMs = b['ThreadTime'] === undefined ? undefined : (b['ThreadTime'] - (a['ThreadTime'] ?? 0)) * 1000;
    const nFrames = Math.max(1, sample.frames.length);
    const s = summarize(sample.frames);
    const scene = await page.evaluate(probeSceneCounts);
    const report = (await page.evaluate(() => (window as unknown as { __tlProfiler?: { read(): unknown } }).__tlProfiler?.read() ?? null).catch(() => null)) as ProfileReport | null;

    let gpu: GpuTimings | null = null;
    let gpuWindowMhz: number | null = null;
    if (opts.gpuMs > 0) {
      const on = await page.evaluate(probeSetGpuTiming, true);
      const clock = gpuClockSampler();
      gpu = on ? await page.evaluate(probeGpuPasses, opts.gpuMs) : { available: false, frames: 0, msPerFrame: 0, passes: [] };
      gpuWindowMhz = clock?.stop() ?? null;
      await page.evaluate(probeSetGpuTiming, false);
    }
    const profile = opts.profileMs > 0 ? await profileSplit(cdp, opts.profileMs, opts.sourceOf ?? (() => null)) : null;
    const gpuMeasured = opts.gpuMeasure === undefined ? undefined : await measureGpuOnPage((call, options) => page.evaluate(gpuMeasureOnPage, { call, ...(options !== undefined ? { options } : {}) }), (ms) => page.waitForTimeout(ms), opts.gpuMeasure).catch((e: unknown) => ({ error: String(e).slice(0, 300) }));
    const busy = (opts.busyMs ?? 0) > 0 ? await threadBusy(browser, page, opts.busyMs!) : undefined;
    await cdp.detach().catch(() => undefined);
    const heavy: Record<string, number> = {};
    for (const e of sample.frameEvents) for (const [k, v] of Object.entries(e.calls)) heavy[k] = (heavy[k] ?? 0) + v;
    const missedCalls = sample.frameEvents.filter((e, i, all) => e.dt > 25 || (all[i + 1]?.dt ?? 0) > 25).slice(0, 60);
    const out: FrameRunResult = {
      ...(gpuMeasured !== undefined ? { gpuMeasure: gpuMeasured } : {}),
      ...(missedCalls.length > 0 ? { missedCalls } : {}),
      ...(opts.frameCalls === true ? { heavyCalls: { frames: sample.frameEvents.filter((e) => Object.keys(e.calls).length > 0).length, calls: heavy, builds: sample.frameEvents.filter((e) => Object.keys(e.calls).some((k) => /^(linkProgram|texStorage|texImage|createRenderPipeline|createTexture)/.test(k))).slice(0, 60) } } : {}),
      url: opts.url,
      viewport: { ...(opts.viewport ?? FRAME_VIEWPORT) },
      rendererChoice: sample.renderer,
      apis: sample.apis,
      firstFrameMs: first === null ? null : Math.round(first),
      settledMs,
      frames: { n: s.n, fps: s.mean > 0 ? Math.round((1000 / s.mean) * 10) / 10 : 0, p50: s.p50, p95: s.p95, p99: s.p99, mean: s.mean, max: s.max, histogram: histogram(sample.frames), long: sample.frames.filter((f) => f > LONG_FRAME_MS).length, missed: sample.frames.filter((f) => f > LONG_FRAME_MS * 1.5).length, ...(sample.missedAt.length > 0 ? { missedAt: sample.missedAt.slice(0, 100) } : {}) },
      draws: summarize(sample.frameDraws),
      tris: summarize(sample.frameTris),
      ...(sample.frameIndirectDraws.some((n) => n > 0) ? { indirectDraws: summarize(sample.frameIndirectDraws) } : {}),
      mainThread: { taskMsPerFrame: Math.round((taskMs / nFrames) * 100) / 100, ...(cpuMs !== undefined ? { cpuMsPerFrame: Math.round((cpuMs / nFrames) * 100) / 100 } : {}), busyShare: Math.round((taskMs / Math.max(1, wall)) * 1000) / 1000 },
      scene,
      live: sample.live,
      gpuCalls: sample.gpuCallsPerFrame,
      shaders: sample.shaderModules,
      ...(sample.textureUnits !== null ? { textureUnits: sample.textureUnits } : {}),
      gpu,
      gpuClock: recordMhz === null ? null : { recordMhz, gpuWindowMhz, maxMhz: gpuMaxMhz() ?? 0 },
      profile,
      engineProfile: report === null ? null : profileSummary(report),
      ...(busy !== undefined ? { busy } : {}),
      ...(sample.marks.length > 0 ? { marks: sample.marks } : {}),
      errors,
    };
    if (opts.dump === true) out.dump = await page.evaluate(dumpScene);
    if (opts.shot !== undefined) await page.screenshot({ path: opts.shot });
    if (opts.oracle === true) {
      out.oracle = await page
        .evaluate(probeOcclusionOracle, { hideHidden: opts.oracleCull === true })
        .then((o) => (o === null ? { error: 'no scene carries the oracle' } : (o as OracleResult)))
        .catch((e: unknown) => ({ error: String(e).slice(0, 500) }));
      if (opts.oracleCull === true && !('error' in out.oracle)) out.oracleCulled = await culledWindow(context, page, opts, out.oracle.hiddenNow ?? 0);
    }
    return out;
  } finally {
    await context.close();
  }
}

/** After the oracle hid the wholly hidden draws: the programs it changed built again, then a frame window and the GPU passes. */
async function culledWindow(context: import('@playwright/test').BrowserContext, page: import('@playwright/test').Page, opts: FrameRunOptions, hiddenDraws: number): Promise<OracleCulledRun> {
  await new Promise((r) => setTimeout(r, Math.max(3000, opts.warmupMs)));
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('Performance.enable');
    const task = async (): Promise<number> => ((await cdp.send('Performance.getMetrics')) as { metrics: { name: string; value: number }[] }).metrics.find((m) => m.name === 'TaskDuration')?.value ?? 0;
    const a = await task();
    await page.evaluate(startRecording);
    await new Promise((r) => setTimeout(r, opts.recordMs));
    const sample = await page.evaluate(readSample, true);
    const taskMs = ((await task()) - a) * 1000;
    const s = summarize(sample.frames);
    let gpu: GpuTimings | null = null;
    if (opts.gpuMs > 0) {
      const on = await page.evaluate(probeSetGpuTiming, true);
      gpu = on ? await page.evaluate(probeGpuPasses, opts.gpuMs) : { available: false, frames: 0, msPerFrame: 0, passes: [] };
      await page.evaluate(probeSetGpuTiming, false);
    }
    return { hiddenDraws, frames: { n: s.n, fps: s.mean > 0 ? Math.round((1000 / s.mean) * 10) / 10 : 0, p50: s.p50, p95: s.p95, p99: s.p99, mean: s.mean }, draws: summarize(sample.frameDraws), tris: summarize(sample.frameTris), mainThread: { taskMsPerFrame: Math.round((taskMs / Math.max(1, sample.frames.length)) * 100) / 100 }, gpu };
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

interface TraceEvent {
  readonly ph: string;
  readonly name: string;
  readonly pid: number;
  readonly tid: number;
  readonly ts: number;
  readonly dur?: number;
  readonly args?: { name?: string };
}

/** Trace `ms` of the page and sum each thread's top-level task time (see {@link ThreadBusy}). */
async function threadBusy(browser: Browser, page: import('@playwright/test').Page, ms: number): Promise<ThreadBusy> {
  await browser.startTracing(page, { categories: ['toplevel', 'disabled-by-default-devtools.timeline'] });
  await page.evaluate(startRecording);
  const w0 = performance.now();
  await new Promise((r) => setTimeout(r, ms));
  const sample = await page.evaluate(readSample, true);
  const wall = performance.now() - w0;
  const buf = await browser.stopTracing();
  const events = (JSON.parse(buf.toString('utf8')) as { traceEvents: TraceEvent[] }).traceEvents;
  const threadName = new Map<string, string>();
  for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') threadName.set(`${e.pid}:${e.tid}`, e.args?.name ?? '');
  let t0 = Infinity;
  let t1 = -Infinity;
  const byThread = new Map<string, number>();
  for (const e of events) {
    if (e.ph !== 'X' || (e.name !== 'ThreadControllerImpl::RunTask' && e.name !== 'RunTask') || e.dur === undefined) continue;
    const k = `${e.pid}:${e.tid}`;
    byThread.set(k, (byThread.get(k) ?? 0) + e.dur / 1000);
    t0 = Math.min(t0, e.ts);
    t1 = Math.max(t1, e.ts + e.dur);
  }
  const seconds = Math.max(1e-3, (t1 - t0) / 1e6);
  // The page's renderer main thread is the busiest of the renderers' main threads (another tab or a frame idles).
  let main = 0;
  let worker = 0;
  let gpuProcess = 0;
  for (const [k, msBusy] of byThread) {
    const name = threadName.get(k) ?? '';
    if (name === 'CrRendererMain') main = Math.max(main, msBusy);
    else if (name.startsWith('DedicatedWorker')) worker += msBusy;
    else if (name === 'CrGpuMain' || name === 'VizCompositorThread' || name.startsWith('GpuMemory') || name === 'CrGpuIO') gpuProcess += msBusy;
  }
  const r = (v: number): number => Math.round((v / seconds) * 10) / 10;
  const frames = sample.frames.length;
  return { seconds: Math.round(seconds * 100) / 100, fps: Math.round((frames / (wall / 1000)) * 10) / 10, mainMsPerS: r(main), workerMsPerS: r(worker), gpuProcessMsPerS: r(gpuProcess) };
}

/**
 * With `TL_PERF_WGSL_DIR` set, the page's WebGPU fragment programs that read the most textures go there
 * (`<n>-textures-<k>.wgsl`): what a program over the device's per-stage texture limit binds, to read by eye.
 */
async function dumpFragmentPrograms(page: Page, url: string): Promise<void> {
  const dir = process.env['TL_PERF_WGSL_DIR'];
  if (dir === undefined || dir === '') return;
  const programs = await page.evaluate(() => {
    const shaders = (window as unknown as { __tlPerf?: { shaders: Map<string, number> } }).__tlPerf?.shaders;
    const out: { n: number; code: string }[] = [];
    for (const code of shaders?.keys() ?? []) if (code.includes('@fragment')) out.push({ n: (code.match(/\bvar\s+\w+\s*:\s*texture_/g) ?? []).length, code });
    return out.sort((a, b) => b.n - a.n).slice(0, 6);
  });
  const sub = join(dir, url.replace(/[^a-z0-9]+/gi, '-').slice(-60));
  mkdirSync(sub, { recursive: true });
  programs.forEach((p, k) => writeFileSync(join(sub, `${p.n}-textures-${k}.wgsl`), p.code));
}
