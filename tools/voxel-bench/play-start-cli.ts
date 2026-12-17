/**
 * Play's start to its first drawn voxels (`node tools/voxel-bench/run.mjs play-start …`): the editor opened on a
 * project on WebGPU, at the viewport's size and the display's cap (never uncapped), its Scene view let settle, then
 * Play pressed `--plays` times in the same page (stopped between): the first as the caches are, the later ones with
 * everything the first made in place. Each play is read stage by stage from one clock (ms since the press):
 *
 * - the backend's part, from the start answer's `timings` (`closure.*`: the content closure's stages, the texture
 *   arrays among them);
 * - the game page's own start timings (`startTimings` in the play's diagnostics: the bundle, handshake, manifest,
 *   start scenes, the simulation worker, the assets, the renderer's start, the precompile, the first frame; the
 *   voxel stages the page marks);
 * - what a recorder in the page sees each animation frame of the voxel draws (`__tlVoxelPlay.stats()`): the first
 *   chunk batch arrived, the first near chunk in view, the first far node, textured, and the near and far counts
 *   still for 3 s;
 * - the simulation's row for the world (`collisionReady`, `ready` when it has them).
 *
 * - the page's profiled frames from the press to the counts' settle (`shares`): each span's own ms over the start and
 *   its share of the page's, the named costs 50–52 added to a start (impostor bakes, the fog window's fill), the
 *   draw submit of the first round (the first frames after the first one drawn), and the fades running on the way
 *   (plants coming in, stamped models fading: their largest counts, sampled four times a second).
 *
 * `--quality` is set on the project for the run (`setEnvironment`, its levels and presets kept) and the project's own
 * tier put back after (bench-tier.ts); a project already at it is not written.
 *
 * `--starter` runs on a fresh backend of its own (a temporary data root) with a project made from
 * `templates/starter-3d`: its first play is cold by construction (no import cache, no far cache, no Play build made
 * ahead). Otherwise on a running backend (staging, `tools/staging.sh start`; project voxel-slice, world `far`).
 *
 *   --origin URL (http://127.0.0.1:4180)  --token-file FILE (~/thirdlight-staging-p45/owner-token)
 *   --project ID (voxel-slice)  --world NAME (far; the starter's: ground)  --starter
 *   --press-connected  Play pressed once the editor is connected, not after its Scene view settled
 *   --shot DIR  a picture of the game a play, taken when its counts settled (or at the timeout)
 *   --plays N (2)  --quality low|medium|high (low)  --viewport WxH (1280x720)  --timeout S a play (240)
 *   --out FILE (default ~/.cache/thirdlight-voxel-bench/play-start/<time>.json)
 *   --folder DIR  a folder project (holding thirdlight.json; `--project` its id) registered and taken over first,
 *                 released and unregistered after (the demo, in place; its tier put back as above)
 *   --pin-quality  the level pinned in the game page (its `?quality=` flag, added by an init script) instead of set
 *                 on the project: nothing written (a project whose environment the bench cannot write back); a
 *                 pinned level wins over `--switch`'s choices
 *   --page-flags LIST  flags set on the game page's query before its scripts run (`shareRows=off,batching=off`: the
 *                 page's diagnostic comparisons)
 *   --switch LIST  after the last play settled, each level of LIST chosen in turn in that play (`high,low`) and traced
 *                 until the world is still again (play-quality-switch.ts)
 *   --render-cpu N  after the last play settled (and 5 s more), N drawn frames' render CPU pass by pass, with the
 *                 profiled spans of the same frames (render-cpu.ts); before any `--switch`
 *   --fly NAME     after that, the debug command NAME sent twice (a camera flight the project's behaviour flies, e.g.
 *                 instance-sets-cli's `--fly`), `--fly-seconds` (16) read each: the first the profiled page frames
 *                 alone, the second with the render CPU counted (objects walked); the renderer's model and copy counts
 *                 every 2 s (with the instance sets' diagnostics and memory reading) and the browser's process memory
 *                 before and after
 *   --away NAME    after that, the debug command NAME sent (a camera put far from every instance set), the held sets
 *                 waited down to none, then the render CPU read as `--render-cpu` (needs `--render-cpu N`)
 *   --cpu-profile  the game page under the browser's sampling profiler (cpu-profile-page.ts): after `--render-cpu`'s
 *                 capture, 4 s of the settled view split by function (the sets' cull, the copy table's list and writes,
 *                 three's walk and draws); with `--fly`, a third flight profiled, every animation frame over the
 *                 cap's interval + 10 ms split by what it spent its time on (assets parsed, sets attached, pipelines,
 *                 textures, first render objects, pool growth, sets let go)
 *
 * In a capped scope, nothing else on the GPU. Not part of `npm test`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, loadavg, uptime } from 'node:os';
import { dirname, join } from 'node:path';
import type { Frame as PageFrame, Page } from '@playwright/test';
import { launchGpuBrowser } from '../perf/frame-run';
import { startBackend, type E2EBackend } from '../../tests/e2e/backend';
import { benchDir } from './bench-dirs';
import { setBenchTier } from './bench-tier';
import { benchApi, type BenchApi } from './flight-camera';
import { spanMeans, type SpanFrame } from './travel';
import { readProfileSpikes } from './travel-page';
import { materialPoolCounts, SUBMIT_SPANS, traceQualitySwitch } from './play-quality-switch';
import { readRenderCpu, startRenderCpu, summarizeRenderCpu } from './render-cpu';
import { processMemory } from './browser-memory';
import { hitches, profiledWindow, viewSplit } from './cpu-profile-page';
import type { CDPSession } from '@playwright/test';

const args = process.argv.slice(2);
const opt = (name: string, d: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : d;
};
const STARTER = args.includes('--starter');
/** `--press-connected`: Play pressed as soon as the editor is connected (a user who does not wait for the Scene view). */
const PRESS_CONNECTED = args.includes('--press-connected');
const SHOT = args.includes('--shot') ? opt('shot', '') : null;
const DATA_ROOT = join(homedir(), 'thirdlight-staging-p45');
const PLAYS = Number(opt('plays', '2'));
const QUALITY = opt('quality', 'low');
const WORLD = opt('world', STARTER ? 'ground' : 'far');
const [VW, VH] = opt('viewport', '1280x720').split('x').map(Number) as [number, number];
const TIMEOUT_MS = Number(opt('timeout', '240')) * 1000;
const FOLDER = args.includes('--folder') ? opt('folder', '') : null;
const PIN_QUALITY = args.includes('--pin-quality');
/** `--page-flags`: name=value pairs set on the game page's query. */
const PAGE_FLAGS = (args.includes('--page-flags') ? opt('page-flags', '') : '').split(',').filter((x) => x.includes('=')).map((x) => x.split('=', 2) as [string, string]);
const SWITCH = args.includes('--switch') ? opt('switch', '').split(',').filter((x) => x !== '') : [];
const RENDER_CPU = args.includes('--render-cpu') ? Number(opt('render-cpu', '120')) : 0;
const FLY = args.includes('--fly') ? opt('fly', 'fly') : null;
const FLY_SECONDS = Number(opt('fly-seconds', '16'));
const AWAY = args.includes('--away') ? opt('away', 'away') : null;
/** The display cap the frames are read against (the project's 30 Hz); a frame over its interval + 10 ms is a hitch. */
const CAP_HZ = 30;
let cdpBrowser: CDPSession | null = null;
const CPU_PROFILE = args.includes('--cpu-profile');

/** A profiler session on the game frame's own process if it has one, else on its page (the same process). */
async function profilerSession(f: PageFrame): Promise<CDPSession> {
  const context = f.page().context();
  return await context.newCDPSession(f).catch(() => context.newCDPSession(f.page()));
}
const OUT = opt('out', join(benchDir('play-start'), `${STARTER ? 'starter' : 'town'}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.json`));
const host = () => ({ at: new Date().toISOString(), uptimeDays: Number((uptime() / 86400).toFixed(2)), load: loadavg().map((x) => Number(x.toFixed(2))) });
/** Near and far counts unchanged this long: the start's streaming has settled. */
const STILL_MS = 3000;

/**
 * Runs in every frame of the context from its first script: in the game's page (the one with the voxel hook) it
 * notes, each animation frame, the first time the draws had a batch, a near chunk, a far node, a texture array, and
 * when the near and far counts last changed. Times are the frame's `performance.now()`; `epoch` its time origin.
 */
const RECORDER = `(() => {
  const r = { gaps: [], lastTick: null, epoch: performance.timeOrigin, hook: null, batch: null, chunk: null, far: null, textured: null, changed: null, settled: null, key: '', frames: 0, sampled: -1e9, series: [], plants: { drawnMax: 0, comingMax: 0, comingFrames: 0, firstComing: null, firstDrawn: null } };
  globalThis.__tlPlayStart = r;
  const tick = () => {
    const h = globalThis.__tlVoxelPlay;
    const now = performance.now();
    // Animation frames more than 100 ms apart: the page's thread held (a long task), whatever it drew.
    if (r.lastTick !== null && now - r.lastTick > 100 && r.gaps.length < 2000) r.gaps.push([now, now - r.lastTick]);
    r.lastTick = now;
    if (h !== undefined) {
      r.frames++;
      if (r.hook === null) r.hook = now;
      const s = h.stats();
      let chunks = 0, far = 0, textured = false;
      for (const w of Object.values(s.worlds)) { chunks += w.chunks; far += w.far.nodes; textured = textured || w.textured; }
      if (r.batch === null && s.batches > 0) r.batch = now;
      if (r.chunk === null && chunks > 0) r.chunk = now;
      if (r.far === null && far > 0) r.far = now;
      if (r.textured === null && textured) r.textured = now;
      // The plants each frame (a fade lasts a quarter second: a poll would miss it): drawn, and on their way in.
      // (Asked before the page's adapter exists, the hook throws: read as none.)
      let p = null;
      try { p = h.plants === undefined ? null : h.plants(); } catch { p = null; }
      if (p !== null) {
        const pl = r.plants;
        pl.drawnMax = Math.max(pl.drawnMax, p.drawn);
        pl.comingMax = Math.max(pl.comingMax, p.coming);
        if (p.coming > 0) { pl.comingFrames++; if (pl.firstComing === null) pl.firstComing = now; }
        if (pl.firstDrawn === null && p.drawn > 0) pl.firstDrawn = now;
      }
      if (now - r.sampled >= 500) { r.sampled = now; r.series.push([Math.round(now), s.batches, s.waiting, chunks, far, s.applied]); }
      const key = chunks + '/' + far + '/' + s.waiting;
      if (key !== r.key) { r.key = key; r.changed = now; r.settled = null; }
      else if (r.settled === null && chunks > 0 && now - r.changed >= ${STILL_MS}) r.settled = r.changed;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

interface Recorded {
  epoch: number;
  hook: number | null;
  batch: number | null;
  chunk: number | null;
  far: number | null;
  textured: number | null;
  settled: number | null;
  key: string;
  frames: number;
  /** Every half second: [ms, batches arrived, batches waiting, near chunks, far nodes, applied]. */
  series: number[][];
  /** Animation frames more than 100 ms apart: [frame time, gap ms]. */
  gaps: Array<[number, number]>;
  /** The plants read each frame: the most drawn, the most on their way in, frames with any coming, the first such frame and the first with any drawn. */
  plants: { drawnMax: number; comingMax: number; comingFrames: number; firstComing: number | null; firstDrawn: number | null };
}

const r0 = (v: number): number => Math.round(v);
const r2 = (v: number): number => Math.round(v * 100) / 100;

/** The spans a start's shares name (the profile's "category / name"). */
const NAMED = { impostorBakes: 'props / impostor bakes', fogWindowFill: 'voxelApply / fog window fill', voxelDraws: 'voxelApply / voxel draws made', copies: 'props / stored copies and cover', batches: 'props / batches', staticShadow: 'render / key light static shadow map' } as const;
/** Page frames counted as the first round's draw submit, from the first frame drawn on. */
const FIRST_ROUND_FRAMES = 30;

/**
 * Where the page's own time went from the press to the settle: `frames` (the profile's, `start` on the page's clock)
 * with `t` turning a start (wall clock) into ms since the press. Every span's own ms summed over the start and its share of the
 * page's, the named ones, and the draw submit of the first round.
 */
function startShares(frames: readonly SpanFrame[], t: (start: number) => number, from: number, to: number, firstFrame: number | null): Record<string, unknown> {
  const inStart = frames.filter((f) => t(f[0]) >= from && t(f[0]) <= to);
  const m = spanMeans(inStart, 1000);
  const total = m.msPerFrame * m.frames;
  const sumOf = (k: string): number => (m.spans.find((x) => x[0] === k)?.[1] ?? 0) * m.frames;
  const named = Object.fromEntries(Object.entries(NAMED).map(([id, k]) => [id, { ms: r2(sumOf(k)), share: total > 0 ? r2((100 * sumOf(k)) / total) : 0, worstMs: r2(m.spans.find((x) => x[0] === k)?.[2] ?? 0) }]));
  const round = firstFrame === null ? [] : frames.filter((f) => t(f[0]) >= firstFrame - 1).slice(0, FIRST_ROUND_FRAMES);
  const submitOf = (f: SpanFrame): number => f[2].filter(([k]) => SUBMIT_SPANS.includes(k)).reduce((n, [, v]) => n + v, 0);
  return {
    frames: m.frames,
    pageMs: r2(total),
    named,
    firstRound: { frames: round.length, submitMs: r2(round.reduce((n, f) => n + submitOf(f), 0)), submitWorstMs: r2(Math.max(0, ...round.map(submitOf))), pageMs: r2(round.reduce((n, f) => n + f[1], 0)) },
    top: m.spans.slice(0, 14).map(([k, mean, worst]) => [k, r2(mean * m.frames), total > 0 ? r2((100 * mean * m.frames) / total) : 0, r2(worst)]),
  };
}

/** The fades and bakes running in the game's page now: plants coming in and going out, stamped models fading, the impostors' store. */
function fadeCounts(): { coming: number; leaving: number; fading: number; impostors: unknown } | null {
  const h = (globalThis as unknown as { __tlVoxelPlay?: { plants(): { coming: number; leaving: number; impostors?: unknown } | null; stampedModels(): { fading?: number } | null } }).__tlVoxelPlay;
  if (h === undefined) return null;
  const p = h.plants();
  const s = h.stampedModels();
  return { coming: p?.coming ?? 0, leaving: p?.leaving ?? 0, fading: s?.fading ?? 0, impostors: p?.impostors ?? null };
}

/**
 * The settled page's render CPU: N drawn frames counted pass by pass (render-cpu.ts), and the profiler's page spans
 * over the same time and over the 5 s before it without the counting wrappers (means a profiled frame).
 */
async function renderCpu(frame: () => Promise<PageFrame | null>): Promise<Record<string, unknown>> {
  const f = await frame();
  if (f === null) return { error: 'no game frame' };
  // 5 s profiled without the wrappers first: the same spans with no counting cost in them.
  const plain0 = await f.evaluate(readProfileSpikes, null).catch(() => null);
  const plainFrom = Date.now();
  await new Promise((r) => setTimeout(r, 5000));
  const before = await f.evaluate(readProfileSpikes, plain0?.seq ?? null).catch(() => null);
  const plainMeans = spanMeans((before?.frames.page ?? []).filter((x) => x[0] >= plainFrom), 24);
  const from = Date.now();
  if (!(await f.evaluate(startRenderCpu, RENDER_CPU))) return { error: 'no renderer on the voxel play hook' };
  const deadline = Date.now() + 120_000;
  let state = await f.evaluate(readRenderCpu);
  while (state?.capturing === true && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    state = await f.evaluate(readRenderCpu);
  }
  const to = Date.now();
  const spans = await f.evaluate(readProfileSpikes, before?.seq ?? null).catch(() => null);
  const page = (spans?.frames.page ?? []).filter((x) => x[0] >= from && x[0] <= to);
  const means = spanMeans(page, 24);
  const out: Record<string, unknown> = { capturedMs: to - from, idle: state?.idle ?? null, timedOut: state?.capturing === true, ...summarizeRenderCpu(state?.frames ?? []), profiled: { frames: means.frames, msPerFrame: means.msPerFrame, spans: means.spans }, profiledPlain: { frames: plainMeans.frames, msPerFrame: plainMeans.msPerFrame, spans: plainMeans.spans } };
  if (CPU_PROFILE) {
    const session = await profilerSession(f);
    out['cpuProfile'] = viewSplit(await profiledWindow(session, f, 100, () => new Promise((ok) => setTimeout(ok, 4000))), CAP_HZ);
    await session.detach().catch(() => undefined);
  }
  return out;
}

/**
 * The renderer's model and instance-set counts now (diagnostics: `models`, `lod.instances` with its `sets`), and the
 * `instanceSets` memory reading in MiB (the profile digest's `counters.memoryMiB`).
 */
async function modelCounts(b: BenchApi, psid: string): Promise<Record<string, unknown>> {
  const d = (await b.api(`play/${psid}/diagnostics`, { sections: ['renderer', 'profile'] }).catch(() => ({ json: {} as Record<string, unknown> }))).json['diagnostics'] as { renderer?: { models?: unknown; lod?: { instances?: { copies?: number; inView?: number; sets?: unknown } }; gpu?: unknown; occlusion?: { draws?: number; copies?: Record<string, unknown> } }; profile?: { counters?: { memoryMiB?: { rows?: Record<string, readonly [number | null, number | null]> } } } } | undefined;
  const r = d?.renderer;
  const instanceSets = d?.profile?.counters?.memoryMiB?.rows?.['instanceSets']?.[0] ?? null;
  // The parts characters wear are the game's observation (its `parts` section), not the page's diagnostics.
  const o = (await b.api(`play/${psid}/observe`, { sections: ['parts'] }).catch(() => ({ json: {} as Record<string, unknown> }))).json as { parts?: Record<string, unknown> };
  const parts = o.parts === undefined ? null : Object.fromEntries(Object.entries(o.parts).filter(([k]) => k !== 'failures'));
  // The culled-instance table's copy rows: sets, rows and lists in the last frame's table, and the selection data it wrote.
  const c = r?.occlusion?.copies;
  const rows = c === undefined ? null : { sets: c['sets'], shared: c['shared'], models: c['models'], rows: c['rows'], lists: c['lists'], inView: c['inView'], drawn: c['drawn'], runs: c['runs'], skipped: c['skipped'], selectionWrites: c['selectionWrites'], tableDraws: r?.occlusion?.draws };
  return { models: r?.models ?? null, copies: r?.lod?.instances?.copies ?? null, inView: r?.lod?.instances?.inView ?? null, sets: r?.lod?.instances?.sets ?? null, rows, instanceSets, gpu: r?.gpu ?? null, parts };
}

/** Sends the debug command `name` to the play, again while the page is not presenting yet. */
async function sendDebug(b: BenchApi, psid: string, name: string): Promise<void> {
  for (let i = 0; ; i++) {
    const r = await b.api(`play/${psid}/control`, { command: 'debugCommand', name });
    if (r.status === 200) return;
    const e = r.json['error'] as { reason?: string; code?: string } | undefined;
    if ((e?.reason !== 'not_presented' && e?.code !== 'input_relay_conflict') || i > 120) throw new Error(`${name}: ${JSON.stringify(r.json).slice(0, 300)}`);
    await new Promise((ok) => setTimeout(ok, 250));
  }
}

/**
 * `--away`: the debug command sent (a camera put far from every instance set), the held sets waited down to none
 * (30 s at most), then the render CPU read as `--render-cpu` reads it: what the let-go sets' holders still cost.
 */
async function away(b: BenchApi, psid: string, frame: () => Promise<PageFrame | null>): Promise<Record<string, unknown>> {
  if (AWAY === null) return { error: 'no away command' };
  await sendDebug(b, psid, AWAY);
  const from = Date.now();
  let counts = await modelCounts(b, psid);
  while (Date.now() - from < 30_000 && (counts['sets'] as { held?: number } | null)?.held !== 0) {
    await new Promise((ok) => setTimeout(ok, 1000));
    counts = await modelCounts(b, psid);
  }
  await new Promise((ok) => setTimeout(ok, 3000));
  return { command: AWAY, waitedMs: Date.now() - from, counts, renderCpu: await renderCpu(frame), after: await modelCounts(b, psid) };
}

/**
 * `--fly`: the flight read twice from the settled play (see the option), and with `--shot` pictured on a third. Page frames from the profiler (own ms, the
 * worst, those over the cap's interval + 10 ms), the render CPU's walk on the second, the renderer's counts on the way.
 */
async function flights(b: BenchApi, psid: string, frame: () => Promise<PageFrame | null>, shoot: ((name: string) => Promise<string>) | null): Promise<Record<string, unknown>> {
  const f = await frame();
  if (f === null || FLY === null) return { error: 'no game frame' };
  const send = (): Promise<void> => sendDebug(b, psid, FLY);
  const hitchMs = 1000 / CAP_HZ + 10;
  const out: Record<string, unknown> = { command: FLY, seconds: FLY_SECONDS, hitchOverMs: r2(hitchMs), before: { counts: await modelCounts(b, psid), memory: cdpBrowser === null ? null : await processMemory(cdpBrowser) } };
  const runs: unknown[] = [];
  for (const counted of [false, true]) {
    // The profiler keeps a short ring of frames: read on from a cursor every half second.
    let cursor: unknown = (await f.evaluate(readProfileSpikes, null).catch(() => null))?.seq ?? null;
    const read: SpanFrame[] = [];
    const readOn = async (): Promise<void> => {
      const r = await f.evaluate(readProfileSpikes, cursor).catch(() => null);
      if (r === null) return;
      cursor = r.seq;
      read.push(...r.frames.page);
    };
    if (counted && !(await f.evaluate(startRenderCpu, Math.round(FLY_SECONDS * CAP_HZ)))) return { ...out, error: 'no renderer on the voxel play hook' };
    const from = Date.now();
    await send();
    const samples: unknown[] = [];
    let sampled = from;
    while (Date.now() - from < FLY_SECONDS * 1000) {
      await new Promise((ok) => setTimeout(ok, 500));
      await readOn();
      if (Date.now() - sampled < 2000) continue;
      sampled = Date.now();
      const c = await modelCounts(b, psid);
      samples.push({ t: Date.now() - from, assets: (c['models'] as { assets?: number } | null)?.assets ?? null, copies: c['copies'], inView: c['inView'], sets: c['sets'], instanceSets: c['instanceSets'], selectionWrites: (c['rows'] as { selectionWrites?: unknown } | null)?.selectionWrites ?? null });
    }
    const to = Date.now();
    await readOn();
    const page = read.filter((x) => x[0] >= from && x[0] <= to);
    const means = spanMeans(page, 12);
    const run: Record<string, unknown> = { counted, ms: to - from, frames: page.length, pageMsMean: r2(means.msPerFrame), pageMsWorst: r2(Math.max(0, ...page.map((x) => x[1]))), overHitch: page.filter((x) => x[1] > hitchMs).length, spans: means.spans, samples };
    if (counted) {
      let state = await f.evaluate(readRenderCpu);
      const deadline = Date.now() + 60_000;
      while (state?.capturing === true && Date.now() < deadline) {
        await new Promise((ok) => setTimeout(ok, 500));
        state = await f.evaluate(readRenderCpu);
      }
      const frames = state?.frames ?? [];
      const walked = frames.map((x) => Object.values(x.passes).reduce((n, p) => n + p.walked, 0));
      run['renderCpu'] = { ...summarizeRenderCpu(frames, 12), walkedMax: Math.max(0, ...walked), walkedMin: walked.length === 0 ? 0 : Math.min(...walked), timedOut: state?.capturing === true };
    }
    runs.push(run);
  }
  out['runs'] = runs;
  // With `--cpu-profile`: a third flight under the sampling profiler, its frames over the bound split by cause.
  if (CPU_PROFILE) {
    const session = await profilerSession(f);
    const before = await modelCounts(b, psid);
    const w = await profiledWindow(session, f, 250, async () => {
      await send();
      await new Promise((ok) => setTimeout(ok, FLY_SECONDS * 1000));
    });
    await session.detach().catch(() => undefined);
    // The flight's profile kept beside the result (DevTools opens it), with the page's frame times.
    const kept = OUT.replace(/\.json$/, '') + '-flight.cpuprofile';
    mkdirSync(dirname(kept), { recursive: true });
    writeFileSync(kept, JSON.stringify(w.profile));
    writeFileSync(`${kept}.frames.json`, JSON.stringify({ frames: w.frames, offsetUs: w.offsetUs }));
    out['profiled'] = { profile: kept, hitches: hitches(w, hitchMs), sets: { before: before['sets'], after: (await modelCounts(b, psid))['sets'] } };
  }
  // With `--shot`: a third flight, not measured, pictured half way (the pictures cost frames of their own).
  if (shoot !== null) {
    await send();
    await new Promise((ok) => setTimeout(ok, (FLY_SECONDS * 1000) / 2));
    out['shot'] = await shoot('flight.png');
  }
  out['after'] = { counts: await modelCounts(b, psid), memory: cdpBrowser === null ? null : await processMemory(cdpBrowser) };
  return out;
}

async function onePlay(b: BenchApi, page: Page, n: number): Promise<Record<string, unknown>> {
  const started = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/play'), { timeout: TIMEOUT_MS });
  started.catch(() => undefined);
  const pressedAt = Date.now();
  await page.getByTitle('Start an isolated play preview').click();
  const answer = await started;
  const answeredAt = Date.now();
  const json = (await answer.json()) as { playSessionId?: string; timings?: Record<string, number>; error?: unknown };
  const out: Record<string, unknown> = { play: n, status: answer.status(), answerMs: answeredAt - pressedAt, backend: json.timings ?? null };
  if (json.playSessionId === undefined) return { ...out, error: json.error ?? 'no play session' };
  const psid = json.playSessionId;
  const frame = async () => (await (await page.locator('iframe.tl-app__preview-frame').elementHandle({ timeout: 1000 }))?.contentFrame()) ?? null;
  // Until the first near chunk and far node are drawn and both counts are still, or the timeout.
  let rec: Recorded | null = null;
  const deadline = pressedAt + TIMEOUT_MS;
  // The simulation's streaming each second on the way (reads, derives, swaps, the job pool): where a stage waits.
  const series: unknown[] = [];
  let polled = 0;
  // The page's profiled frames since the press (read on from a cursor), and the fades' largest counts on the way.
  const frames: SpanFrame[] = [];
  let cursor: unknown = null;
  const fades = { comingMax: 0, leavingMax: 0, fadingMax: 0, samplesWithFades: 0, samples: 0, impostors: null as unknown };
  while (Date.now() < deadline) {
    await page.waitForTimeout(250);
    if (Date.now() - polled >= 1000) {
      polled = Date.now();
      const w = (((await b.api(`play/${psid}/diagnostics`, { sections: ['runtime'] }).catch(() => ({ json: {} as Record<string, unknown> }))).json['diagnostics'] as { runtime?: { voxelWorlds?: Array<Record<string, any>> } } | undefined)?.runtime?.voxelWorlds ?? []).find((x) => x['world'] === WORLD);
      if (w !== undefined) {
        const c = w['stream']?.counters ?? {};
        series.push({ t: polled - pressedAt, ready: w['ready'], readiness: w['readiness'], open: w['open'], resident: w['resident'], holds: c.detailHolds, speedRings: c.speedRings, ground: c.ground, coverage: w['coverage'], loads: c.loads, derives: c.derives, collisionDerives: c.collisionDerives, swaps: c.swaps, cutDerives: c.cutDerives, cutJobs: c.cutJobs, reading: w['stream']?.reading, decoding: w['stream']?.decoding, deriving: w['stream']?.deriving, pool: w['pool'] === undefined ? null : { workers: w['pool'].workers, queued: w['pool'].queued, kinds: w['pool'].queuedKinds, inFlight: w['pool'].inFlight, done: w['pool'].done }, far: w['far'] === undefined ? null : { drawn: w['far'].drawn, pending: w['far'].pending } });
      }
    }
    const f = await frame().catch(() => null);
    if (f !== null) {
      const pr = await f.evaluate(readProfileSpikes, cursor).catch(() => null);
      if (pr !== null) {
        cursor = pr.seq;
        frames.push(...pr.frames.page);
      }
      const fc = await f.evaluate(fadeCounts).catch(() => null);
      if (fc !== null) {
        fades.samples++;
        if (fc.coming + fc.leaving + fc.fading > 0) fades.samplesWithFades++;
        fades.comingMax = Math.max(fades.comingMax, fc.coming);
        fades.leavingMax = Math.max(fades.leavingMax, fc.leaving);
        fades.fadingMax = Math.max(fades.fadingMax, fc.fading);
        fades.impostors = fc.impostors;
      }
    }
    rec = f === null ? null : ((await f.evaluate(() => (globalThis as { __tlPlayStart?: unknown }).__tlPlayStart ?? null).catch(() => null)) as Recorded | null);
    if (rec !== null && rec.hook !== null && rec.chunk !== null && rec.far !== null && rec.settled !== null) break;
  }
  const at = (v: number | null | undefined): number | null => (rec === null || v === null || v === undefined ? null : r0(rec.epoch + v - pressedAt));
  out['page'] = rec === null ? null : { timeOriginMs: r0(rec.epoch - pressedAt), hook: at(rec.hook), firstBatch: at(rec.batch), firstChunk: at(rec.chunk), firstFar: at(rec.far), textured: at(rec.textured), settled: at(rec.settled), counts: rec.key, frames: rec.frames, plants: { ...rec.plants, firstComing: at(rec.plants.firstComing), firstDrawn: at(rec.plants.firstDrawn) }, series: rec.series.slice(0, 120).map(([t, ...v]) => [r0(rec!.epoch + t! - pressedAt), ...v]) };
  const diag = (await b.api(`play/${psid}/diagnostics`, { sections: ['startTimings', 'runtime'] })).json['diagnostics'] as { startTimings?: { epochMs: number; stages: Array<{ name: string; startMs: number; endMs: number | null; note?: string }>; firstFrameMs: number | null; counts: Record<string, number> }; runtime?: { voxelWorlds?: Array<Record<string, unknown>> } } | undefined;
  const st = diag?.startTimings;
  if (st !== undefined) {
    const t = (ms: number | null): number | null => (ms === null ? null : r0(st.epochMs + ms - pressedAt));
    out['stages'] = st.stages.map((s) => ({ name: s.name, from: t(s.startMs), to: t(s.endMs), ...(s.note !== undefined ? { note: s.note } : {}) }));
    out['firstFrame'] = t(st.firstFrameMs);
    out['counts'] = st.counts;
  }
  if (rec !== null) {
    const settledAt = at(rec.settled) ?? Date.now() - pressedAt;
    // The profile's frames start on the wall clock (`wallClock`: the page's time origin + now).
    out['shares'] = startShares(frames, (start) => start - pressedAt, 0, settledAt, (out['firstFrame'] as number | null | undefined) ?? null);
  }
  out['fades'] = fades;
  // The frames of the start: own page ms over 100 and 250 ms, and the page's animation-frame gaps (a held thread).
  {
    const settledAt = rec === null ? Date.now() - pressedAt : (at(rec.settled) ?? Date.now() - pressedAt);
    const inStart = frames.filter((f) => f[0] - pressedAt >= 0 && f[0] - pressedAt <= settledAt);
    const gaps = (rec?.gaps ?? []).map(([t, ms]) => [r0(rec!.epoch + t - pressedAt), r2(ms)] as const).filter(([t]) => t <= settledAt);
    out['longFrames'] = {
      pageFrames: inStart.length,
      over100: inStart.filter((f) => f[1] > 100).length,
      over250: inStart.filter((f) => f[1] > 250).length,
      worstMs: r2(Math.max(0, ...inStart.map((f) => f[1]))),
      worst: [...inStart].sort((a, c) => c[1] - a[1]).slice(0, 6).map((f) => ({ at: r0(f[0] - pressedAt), ms: r2(f[1]), top: [...f[2]].sort((a, c) => c[1] - a[1]).slice(0, 4).map(([k, v]) => [k, r2(v)]) })),
      rafGaps: { over100: gaps.length, over250: gaps.filter(([, ms]) => ms > 250).length, worst: gaps.slice().sort((a, c) => c[1] - a[1]).slice(0, 8) },
    };
    // When the world first read ready in the simulation's row (1 s polls), and what it waited for before.
    const firstReady = (series as Array<{ t: number; ready?: unknown; readiness?: unknown }>).find((x) => x.ready === true);
    out['readyAt'] = firstReady?.t ?? null;
    out['readinessBefore'] = (series as Array<{ t: number; ready?: unknown; readiness?: unknown }>).filter((x) => x.ready !== true).slice(-3).map((x) => ({ t: x.t, readiness: x.readiness }));
  }
  const digest = (await b.api(`play/${psid}/diagnostics`, { sections: ['profile', 'watchdog'] }).catch(() => ({ json: {} as Record<string, unknown> }))).json['diagnostics'] as Record<string, any> | undefined;
  out['digest'] = digest === undefined ? null : { queues: digest['profile']?.counters?.queues ?? null, spikes: digest['profile']?.spikes ?? null, overBudget: digest['profile']?.overBudget ?? null, watchdog: digest['watchdog'] ?? null };
  const runtimeText = JSON.stringify((await b.api(`play/${psid}/diagnostics`, { sections: ['runtime'] }).catch(() => ({ json: {} }))).json);
  out['readyTimeout'] = /scene_ready_timeout|was not ready \d+ s after it loaded[^"]*/.exec(runtimeText)?.[0] ?? null;
  // The programs drawn frames built after the scene was ready, by material and pass (the adapter's count; the aim is none).
  const rendererDiag = (await b.api(`play/${psid}/diagnostics`, { sections: ['renderer'] }).catch(() => ({ json: {} as Record<string, unknown> }))).json['diagnostics'] as { renderer?: { programsAfterReady?: unknown; precompile?: unknown; warm?: unknown } } | undefined;
  out['programsAfterReady'] = rendererDiag?.renderer?.programsAfterReady ?? null;
  // The precompiles run and the draws whose programs were built ahead (by kind), at this read.
  out['programsBuilt'] = { precompile: rendererDiag?.renderer?.precompile ?? null, warm: rendererDiag?.renderer?.warm ?? null };
  // The voxel material pool's counts at the settle (bands, grow steps, classes), from the page's draws.
  {
    const f = await frame().catch(() => null);
    out['materialPool'] = f === null ? null : await f.evaluate(materialPoolCounts).catch(() => null);
  }
  // `--shot DIR`: the game as it is when the counts settled (or the timeout), a picture a play.
  if (SHOT !== null) {
    mkdirSync(SHOT, { recursive: true });
    out['shot'] = join(SHOT, `play-${n}.png`);
    await page.locator('iframe.tl-app__preview-frame').screenshot({ path: out['shot'] as string }).catch((e: unknown) => (out['shot'] = `failed: ${String(e).slice(0, 200)}`));
  }
  // A reading that fails (the game's frame gone) is kept as the play's error: what was read before it is still reported.
  try {
    if (RENDER_CPU > 0 && n === PLAYS) {
      out['renderCpu'] = await renderCpu(frame);
      out['viewCounts'] = await modelCounts(b, psid);
    }
    const shoot = async (name: string): Promise<string> => {
      const path = join(SHOT ?? '', name);
      return await page.locator('iframe.tl-app__preview-frame').screenshot({ path }).then(() => path, (e: unknown) => `failed: ${String(e).slice(0, 200)}`);
    };
    if (FLY !== null && n === PLAYS) out['flights'] = await flights(b, psid, frame, SHOT === null ? null : shoot);
    if (AWAY !== null && n === PLAYS) out['away'] = await away(b, psid, frame);
  } catch (e) {
    out['error'] = String(e).slice(0, 600);
    if (SHOT !== null) out['errorShot'] = await page.screenshot({ path: join(SHOT, `editor-${n}.png`) }).then(() => join(SHOT, `editor-${n}.png`), (x: unknown) => `failed: ${String(x).slice(0, 200)}`);
  }
  if (SWITCH.length > 0 && n === PLAYS) {
    const traces: unknown[] = [];
    for (const level of SWITCH) {
      const tr = await traceQualitySwitch(b, frame, psid, level, { stillMs: STILL_MS, timeoutMs: TIMEOUT_MS, world: WORLD });
      console.log(`switch ${level}: ${JSON.stringify(tr).slice(0, 2000)}`);
      traces.push(tr);
    }
    out['switches'] = traces;
  }
  const row = diag?.runtime?.voxelWorlds?.find((w) => w['world'] === WORLD) ?? null;
  out['sim'] = row === null ? null : Object.fromEntries(Object.entries(row).filter(([k]) => ['resident', 'collisionReady', 'ready', 'readiness', 'startStages', 'far', 'pool'].includes(k)));
  out['series'] = series;
  out['timedOut'] = rec?.settled === null || rec?.settled === undefined;
  console.log(`play ${n}: ${JSON.stringify(out)}`);
  // The play ended by the backend's stop route (the pinned preview covers the toolbar's Stop).
  const stopped = await b.api(`play/${psid}/stop`, {}).catch((e: unknown) => ({ status: 0, json: { error: String(e) } }));
  if (stopped.status !== 200) console.log(`play ${n}: stop answered ${stopped.status} ${JSON.stringify(stopped.json).slice(0, 300)}`);
  await page.waitForTimeout(3000);
  return out;
}

const result: Record<string, unknown> = { bench: 'play-start', starter: STARTER, world: WORLD, quality: QUALITY, viewport: `${VW}x${VH}`, start: host() };
let be: E2EBackend | null = null;
const browser = await launchGpuBrowser({ vsync: true });
if (FLY !== null) cdpBrowser = await browser.newBrowserCDPSession();
let restoreTier: (() => Promise<void>) | null = null;
let released: (() => Promise<void>) | null = null;
try {
  let b: BenchApi;
  let projectDir: string;
  if (STARTER) {
    be = await startBackend('play-start-starter', 'starter-3d');
    b = benchApi({ origin: be.origin, token: be.token, project: be.projectId, clientId: 'voxel-bench-play-start' });
    projectDir = be.projectDir;
  } else {
    const token = readFileSync(opt('token-file', join(DATA_ROOT, 'owner-token')), 'utf8').trim();
    b = benchApi({ origin: opt('origin', 'http://127.0.0.1:4180'), token, project: opt('project', 'voxel-slice'), clientId: 'voxel-bench-play-start' });
    projectDir = join(DATA_ROOT, 'projects', b.project);
    if (FOLDER !== null) {
      // The folder project in place: registered and taken over (a project no live backend holds needs no takeover).
      const reg = await b.api('admin/projects/register', { folder: FOLDER });
      if (reg.status !== 200 && reg.status !== 201) throw new Error(`register: ${JSON.stringify(reg.json).slice(0, 300)}`);
      const take = await b.api(`admin/projects/${b.project}/takeover`, {});
      if (take.status !== 200 && (take.json['error'] as { code?: string } | undefined)?.code === 'ownership_conflict') throw new Error(`takeover: another live backend holds ${b.project}`);
      released = async () => {
        const rel = await b.api(`admin/projects/${b.project}/release`, {});
        const unreg = await b.api(`admin/projects/${b.project}/unregister`, {});
        result['released'] = { release: rel.status, unregister: unreg.status };
      };
      projectDir = join(FOLDER, (JSON.parse(readFileSync(join(FOLDER, 'thirdlight.json'), 'utf8')) as { projectDir?: string }).projectDir ?? '.');
    }
  }
  // The tier the result names is the one the page draws at: set for the run, the project's own put back after.
  if (PIN_QUALITY) result['tier'] = { pinned: QUALITY };
  else {
    const tier = await setBenchTier(projectDir, QUALITY, (op, a) => b.command(op, a));
    restoreTier = tier.restore;
    result['tier'] = { set: QUALITY, had: tier.had };
  }
  const context = await browser.newContext({ viewport: { width: VW, height: VH }, deviceScaleFactor: 1 });
  await context.addInitScript({ content: RECORDER });
  // The game page (its address names the play) reads its level from its own query: added before its scripts run.
  if (PIN_QUALITY) await context.addInitScript({ content: `(() => { const u = new URL(location.href); if (u.searchParams.has('play') && !u.searchParams.has('quality')) { u.searchParams.set('quality', ${JSON.stringify(QUALITY)}); history.replaceState(history.state, '', u.href); } })();` });
  if (PAGE_FLAGS.length > 0) {
    await context.addInitScript({ content: `(() => { const u = new URL(location.href); if (!u.searchParams.has('play')) return; for (const [k, v] of ${JSON.stringify(PAGE_FLAGS)}) u.searchParams.set(k, v); history.replaceState(history.state, '', u.href); })();` });
    result['pageFlags'] = Object.fromEntries(PAGE_FLAGS);
  }
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => void ((m.type() === 'error' || /external image/i.test(m.text())) && errors.push(`${Date.now()} ${m.type()} ${m.location().url.slice(0, 120)} ${m.text().slice(0, 1200)}`)));
  page.on('pageerror', (e) => void errors.push(`${Date.now()} pageerror ${String(e.message).slice(0, 300)}`));
  // Each play from the editor opened again (the browser's caches kept): the preview is pinned over the page at the
  // viewport's size, and the Scene view settles first (its own streaming is not Play's start), at most two minutes.
  const plays: Record<string, unknown>[] = [];
  const settledMs: number[] = [];
  for (let n = 1; n <= PLAYS; n++) {
    const openedAt = Date.now();
    await page.goto(`${b.origin}/?project=${b.project}&renderer=webgpu#token=${b.token}`);
    await page.locator('.tl-statusbar').filter({ hasText: 'connected' }).waitFor({ timeout: 120_000 });
    await page.addStyleTag({ content: `iframe.tl-app__preview-frame { position: fixed !important; left: 0 !important; top: 0 !important; width: ${VW}px !important; height: ${VH}px !important; z-index: 2147483647 !important; }` });
    if (!PRESS_CONNECTED) await page.locator('[data-frame-wanted="0"]').first().waitFor({ timeout: 120_000 }).catch(() => undefined);
    settledMs.push(Date.now() - openedAt);
    plays.push(await onePlay(b, page, n));
  }
  result['editorSettledMs'] = settledMs;
  result['plays'] = plays;
  result['pageErrors'] = errors.slice(0, 400);
  result['pageErrorCount'] = errors.length;
} catch (e) {
  result['error'] = String(e instanceof Error ? (e.stack ?? e.message) : e).slice(0, 1500);
  console.error(result['error']);
} finally {
  await browser.close().catch(() => undefined);
  await restoreTier?.().catch((e: unknown) => {
    result['tierNotRestored'] = String(e).slice(0, 300);
    console.error(`the project's tier not put back: ${String(e)}`);
  });
  await released?.().catch((e: unknown) => console.error(`not released: ${String(e)}`));
  await be?.stop().catch(() => undefined);
}
result['end'] = host();
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(result, null, 1)}\n`);
console.log(`play-start: ${OUT}`);
process.exit(result['error'] === undefined ? 0 : 1);
