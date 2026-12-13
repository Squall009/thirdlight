/**
 * A project's own scene pictured and measured in Play from a fixed camera set (`node tools/voxel-bench/run.mjs
 * scene-shots …`), the project used in place: the demo's hand-over takes and its frame. On a running backend (a
 * fresh one from this checkout, `tools/staging.sh start` with its own `TL_STAGING_ROOT`): a folder project
 * (`--folder`) is registered and taken over first, then released and unregistered at the end (its files are never
 * written by hand). The cameras (scene-cameras.ts) are placed as bench data (one fixed-rig camera object and one
 * timeline each, played by an engine signal) and deleted after, so the scene's own objects and scripts are left as
 * they were; nothing is published. Play runs at `--quality` (a play control: the project's own starting level is
 * not changed), WebGPU, the viewport's size.
 *
 * In order: the start still (the game's own camera, `start.png`), then each camera (`<name>.png`), each once
 * streaming has settled (the near and far counts still for `--hold` s, the simulation's jobs and far work at zero),
 * or by the timeout (named in the report's `unsettled`). With `--measure`, at the start view before the cameras: the
 * presented frames over `--window` s (frame ms and their spread), the frame profile (page, simulation and job
 * threads: ms a frame, busy share, their heaviest spans) and the GPU measurement by category and by ring.
 *
 *   --origin URL (default http://127.0.0.1:4180)  --token-file FILE (default ~/thirdlight-staging-p45/owner-token)
 *   --folder DIR   a folder project (holding thirdlight.json) registered, taken over, released and unregistered after
 *   --project ID (default demo)  --scene ID (default scene-echo-watershed)  --world NAME (default echo-watershed-survey)
 *   --cameras NAME (default demo: DEMO_CAMERAS)  --only LIST  cameras by name (`none`: the start alone; at most 8 a run)
 *   --quality low|medium|high (default low)  --viewport WxH (default 1280x720)  --query Q (more of the page's query)
 *   --debug NAME=JSON  a game debug command run once Play has started (repeatable; the demo's weather held:
 *                  `--debug 'weather-set={"t":0}' --debug 'weather-pause={"on":true}'`)
 *   --hold S (default 3)  --timeout S a camera (default 180)  --start-wait S before the start still (default 20)
 *   --measure  the start view's frame, profile and GPU (categories and rings)   --window S (default 10)  --repeats N (5)
 *   --measure-at NAME  the same measured again at that camera, once its take is settled
 *   --gpu-by LIST (default category,ring)  what the GPU measurement hides a window at a time: category, ring, stage
 *                  (the post stack's stages inside `post`); `ring+antialias` reads the rings with that post stage held
 *                  out for the whole run (any stage's name after a `+`; `+plants`: the plants' passes held out)
 *   --memory-tally  with a measurement: the page's memory report by entry, its heap, the GPU textures counted at the
 *                  device (gpu-texture-tally.ts) and the browser's processes and GPU memory
 *   --pass-tally N  with a measurement: N frames counted pass by pass at the device (gpu-pass-tally.ts: each pass's
 *                  GPU ms from timestamp queries, its draws, dispatches and pipelines; the queue's writes and the bind
 *                  groups made a frame), before the GPU measurement
 *   (every measurement also keeps the draws' figures: the plants by rule and level with their triangles, the cover,
 *   the stamped models and the culled table's read-back)
 *   --out DIR (default ~/.cache/thirdlight-voxel-bench/scene-shots/<project>-<quality>-<time>)
 *
 * How to (one at a time, nothing else on the GPU):
 *
 *   sudo -n systemd-run --scope --quiet -p MemoryMax=7G -p MemorySwapMax=0 -- sudo -n -u $USER -- \
 *     env HOME=$HOME PATH=$PATH TMPDIR=$HOME/.cache/tmp/scene-shots node tools/voxel-bench/run.mjs scene-shots \
 *     --folder ~/projects/thirdlight-demo --token-file ROOT/owner-token --out DIR
 *
 * Not part of `npm test`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { CDPSession } from '@playwright/test';
import { homedir, loadavg, uptime } from 'node:os';
import { join, resolve } from 'node:path';
import { profileSummary, type ProfileReport } from '@thirdlight/game-host';
import { TIMELINE_LIMITS } from '@thirdlight/project-model';
import { launchGpuBrowser, parseViewport } from '../perf/frame-run';
import { gpuMeasureOnPage, gpuMeasureSummary, measureGpuOnPage } from '../perf/gpu-measure-page';
import { commandEnvelope } from '../../tests/support/commands';
import { gpuResidentMiB, processMemory } from './browser-memory';
import { textureTallyScript, type TextureTally } from './gpu-texture-tally';
import { passTallyScript, summarizePassTally, type PassTallyState } from './gpu-pass-tally';
import { benchDir } from './bench-dirs';
import { benchApi } from './flight-camera';
import { SCENE_CAMERA_SETS, sceneCameraEntity, sceneCameraSignal, sceneCameraTimeline } from './scene-cameras';
import { openPlay, type PlayGame } from './travel-page';
import { spanMeans, type SpanFrame } from './travel';
import { frameDraws, occlusionFacts } from './occlusion-ab';

const argv = process.argv.slice(2);
function arg(name: string, fallback: string): string {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
}
const ORIGIN = arg('origin', 'http://127.0.0.1:4180');
const TOKEN = readFileSync(arg('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
const FOLDER = argv.includes('--folder') ? resolve(arg('folder', '')) : null;
const PROJECT = arg('project', 'demo');
const SCENE = arg('scene', 'scene-echo-watershed');
const WORLD = arg('world', 'echo-watershed-survey');
const SET = SCENE_CAMERA_SETS[arg('cameras', 'demo')];
if (SET === undefined) throw new Error(`no camera set ${arg('cameras', 'demo')} (${Object.keys(SCENE_CAMERA_SETS).join(', ')})`);
const ONLY = arg('only', '');
const CAMERAS = ONLY === 'none' ? [] : ONLY === '' ? SET : SET.filter((c) => ONLY.split(',').includes(c.name));
// Each camera's timeline plays from its signal to the play's end, and only so many play at once: more cameras are
// taken in further runs (`--only`).
if (CAMERAS.length > TIMELINE_LIMITS.playing) throw new Error(`${CAMERAS.length} cameras: at most ${TIMELINE_LIMITS.playing} a run (TIMELINE_LIMITS.playing); split them with --only`);
const QUALITY = arg('quality', 'low');
const VIEWPORT = parseViewport(arg('viewport', '1280x720'));
const QUERY = arg('query', '');
const DEBUG = argv.flatMap((a, i) => (a === '--debug' ? [argv[i + 1]!] : [])).map((d) => {
  const eq = d.indexOf('=');
  return { name: eq < 0 ? d : d.slice(0, eq), args: eq < 0 ? undefined : (JSON.parse(d.slice(eq + 1)) as Record<string, number | string | boolean>) };
});
const HOLD_S = Number(arg('hold', '3'));
const TIMEOUT_S = Number(arg('timeout', '180'));
const START_WAIT_S = Number(arg('start-wait', '20'));
const MEASURE = argv.includes('--measure');
const WINDOW_S = Number(arg('window', '10'));
const REPEATS = Number(arg('repeats', '5'));
const MEASURE_AT = arg('measure-at', '');
/** The plants category's passes by the names they register under (scatter-host.ts, adapter-entities.ts). */
const PLANT_PASSES = ['large plants (stored copies)', 'ground cover', 'stamped scene models'];
const GPU_BY = arg('gpu-by', 'category,ring')
  .split(',')
  .map((x) => ({ key: x, by: x.split('+')[0]!, holding: x.split('+').slice(1).flatMap((st) => (st === 'plants' ? PLANT_PASSES : [`post stage: ${st}`])) }))
  .filter((x): x is { key: string; by: 'category' | 'ring' | 'stage'; holding: string[] } => x.by === 'category' || x.by === 'ring' || x.by === 'stage');
const MEMORY_TALLY = argv.includes('--memory-tally');
const PASS_TALLY = Number(arg('pass-tally', '0'));
const OUT = arg('out', benchDir('scene-shots', `${PROJECT}-${QUALITY}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`));

const b = benchApi({ origin: ORIGIN, token: TOKEN, project: PROJECT, clientId: 'voxel-bench-scene-shots' });
const host = () => ({ at: new Date().toISOString(), uptimeDays: Number((uptime() / 86400).toFixed(2)), load: loadavg().map((x) => Number(x.toFixed(2))) });

interface Hook {
  stats(): { worlds: Record<string, { chunks: number; levels: number[]; kitInstances: number; far: { nodes: number; bricks: number } }> };
  meter: { record(seconds: number, clock?: 'presented' | 'gpu'): Promise<number[]> };
  plants?(): unknown;
  stampedModels?(): unknown;
  adapterDiagnostics?(): Record<string, unknown> | null;
}

/** What of the adapter's diagnostics a measurement keeps: the draws of plants, cover, models and worn parts, and the culled table. */
const DRAW_DIAGNOSTICS = /scatter|cover|stamped|occlusion|instances|plants|impostor|parts/i;

/** The world's draw counts now (null: not drawn yet). */
async function counts(game: PlayGame): Promise<number[] | null> {
  const w = await game.frame.evaluate((world) => (window as unknown as { __tlVoxelPlay?: Hook }).__tlVoxelPlay?.stats().worlds[world] ?? null, WORLD).catch(() => null);
  return w === null ? null : [w.chunks, w.levels[0] ?? 0, w.levels[1] ?? 0, w.levels[2] ?? 0, w.kitInstances, w.far.nodes, w.far.bricks];
}

/** Waits until the counts hold still for HOLD_S and the simulation has no pool or far work; seconds, or null by the timeout. */
async function settle(game: PlayGame): Promise<{ settledS: number | null; counts: number[] | null; pending: number[] }> {
  const t0 = Date.now();
  let stillSince = Date.now();
  let last: number[] | null = null;
  for (;;) {
    const now = await counts(game);
    const sim = await game.sim().catch(() => null);
    const pending = [Number(sim?.['pool']?.queued ?? 0), Number(sim?.['pool']?.inFlight ?? 0), Number(sim?.['far']?.pending ?? 0), Number(sim?.['far']?.jobs ?? 0)];
    // A count may wander by a few nodes as the far field refines what is in view: 2 % or 2 is still.
    const moved = now === null || last === null || now.some((v, i) => Math.abs(v - last![i]!) > Math.max(2, 0.02 * v));
    if (moved || pending.some((x) => x !== 0)) stillSince = Date.now();
    last = now;
    const t = (Date.now() - t0) / 1000;
    if (now !== null && now[0]! + now[5]! > 0 && (Date.now() - stillSince) / 1000 >= HOLD_S) return { settledS: Number(t.toFixed(1)), counts: now, pending };
    if (t > TIMEOUT_S) return { settledS: null, counts: now, pending };
    await game.page.waitForTimeout(250);
  }
}

/** The frame at the view now: presented frame ms over the window, the profile's threads and spans, the GPU by category and by ring. */
async function measure(game: PlayGame, cdp: CDPSession): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { start: host() };
  const frames = await game.frame.evaluate((s) => (window as unknown as { __tlVoxelPlay: Hook }).__tlVoxelPlay.meter.record(s), WINDOW_S);
  const sorted = [...frames].sort((a, b2) => a - b2);
  const q = (p: number): number => Number((sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN).toFixed(2));
  out['frames'] = { n: frames.length, fps: Number((frames.length / WINDOW_S).toFixed(2)), medianMs: q(0.5), p10Ms: q(0.1), p90Ms: q(0.9), worstMs: q(1) };
  const profile = (await game.frame.evaluate(() => (window as unknown as { __tlProfiler?: { read(): unknown } }).__tlProfiler?.read() ?? null)) as ProfileReport | null;
  if (profile !== null) {
    out['profile'] = profileSummary(profile);
    out['frameDraws'] = frameDraws(profile);
    const compact = (fs: ProfileReport['threads']['page']): SpanFrame[] => fs.map((f) => [f.start, f.ms, f.spans.map((x) => [`${x.category} / ${x.name}`, x.selfMs] as const)] as const);
    out['spans'] = { page: spanMeans(compact(profile.threads.page), 25), sim: spanMeans(compact(profile.threads.sim), 15), jobs: spanMeans(compact(profile.threads.jobs), 15) };
  }
  out['plants'] = await game.frame.evaluate(() => (window as unknown as { __tlVoxelPlay?: Hook }).__tlVoxelPlay?.plants?.() ?? null).catch(() => null);
  out['stampedModels'] = await game.frame.evaluate(() => (window as unknown as { __tlVoxelPlay?: Hook }).__tlVoxelPlay?.stampedModels?.() ?? null).catch(() => null);
  out['counts'] = await counts(game);
  const diag = await game.frame.evaluate(() => (window as unknown as { __tlVoxelPlay?: Hook }).__tlVoxelPlay?.adapterDiagnostics?.() ?? null).catch(() => null);
  out['draws'] = diag === null ? null : Object.fromEntries(Object.entries(diag).filter(([k]) => DRAW_DIAGNOSTICS.test(k)));
  out['occlusion'] = occlusionFacts(diag);
  console.log(`draws ${JSON.stringify(out['frameDraws'] ?? null)}; occlusion ${JSON.stringify(out['occlusion'])}`);
  if (MEMORY_TALLY) out['memory'] = await memory(game, cdp);
  if (PASS_TALLY > 0) out['passTally'] = await passTally(game);
  for (const { key: k, by, holding } of GPU_BY) {
    const key = `${by === 'ring' ? 'gpuRings' : by === 'stage' ? 'gpuStages' : 'gpu'}${k.includes('+') ? k.slice(k.indexOf('+')) : ''}`;
    try {
      const g = await measureGpuOnPage((call, options) => game.frame.evaluate(gpuMeasureOnPage, { call, ...(options !== undefined ? { options } : {}) }), (ms) => game.page.waitForTimeout(ms), { repeats: REPEATS, by, ...(holding.length > 0 ? { holding } : {}) });
      console.log(`${key}: ${gpuMeasureSummary(g)}`);
      out[key] = g;
    } catch (e) {
      out[key] = { error: String(e).slice(0, 300) };
    }
  }
  out['end'] = host();
  return out;
}

/** PASS_TALLY frames counted pass by pass (null: the page has no tally or its timestamps never came back). */
async function passTally(game: PlayGame): Promise<unknown> {
  type Tally = { start(n: number): void; state(): PassTallyState };
  await game.frame.evaluate((n) => (window as unknown as { __tlPassTally?: Tally }).__tlPassTally?.start(n), PASS_TALLY);
  const t0 = Date.now();
  for (;;) {
    await game.page.waitForTimeout(500);
    const st = await game.frame.evaluate(() => (window as unknown as { __tlPassTally?: Tally }).__tlPassTally?.state() ?? null);
    if (st === null) return null;
    if ((!st.capturing && st.frames.length >= PASS_TALLY) || Date.now() - t0 > 60_000) {
      const s = summarizePassTally(st.frames);
      console.log(`pass tally: ${s.frames} frames, GPU ${s.gpuMs} ms (timestamps ${String(st.timestamps)}); calls ${JSON.stringify(s.calls)}; writes by size ${JSON.stringify(s.writeSizes)}`);
      for (const p of s.passes.slice(0, 25)) console.log(`  ${p.ms} ms ×${p.passes} ${p.kind} ${p.key.slice(0, 140)} draws ${p.draws} (indirect ${p.indirectDraws}) dispatches ${p.dispatches} binds ${p.bindGroupSets}; ${p.pipelines.map(([n, c]) => `${n} ${c}`).join(', ').slice(0, 200)}`);
      return s;
    }
  }
}

/** The page's memory report by entry and heap, the device's texture tally and the browser's processes and GPU memory. */
async function memory(game: PlayGame, cdp: CDPSession): Promise<Record<string, unknown>> {
  const engine = await game.frame.evaluate(() => {
    const r = (window as unknown as { __tlProfiler?: { read(): { counters?: { stats?: { textureBytes?: number; textureBudgetBytes?: number } | null; memory?: unknown } } } }).__tlProfiler?.read().counters;
    const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0;
    return { pageHeapMiB: Math.round(heap / 2 ** 20), textureBytes: r?.stats?.textureBytes ?? null, textureBudgetBytes: r?.stats?.textureBudgetBytes ?? null, report: r?.memory ?? null };
  });
  const tally = await game.frame.evaluate(() => (window as unknown as { __tlTextureTally?: () => TextureTally }).__tlTextureTally?.() ?? null).catch(() => null);
  const info = (await cdp.send('SystemInfo.getProcessInfo')) as { processInfo: Array<{ type: string; id: number }> };
  const gpuPid = info.processInfo.find((p) => p.type === 'GPU')?.id ?? null;
  return { ...engine, gpuResidentMiB: gpuPid === null ? null : gpuResidentMiB(gpuPid), processes: await processMemory(cdp), tally: tally === null ? null : { ...tally, textures: [...tally.textures].sort((a, b2) => b2.bytes - a.bytes).slice(0, 60) } };
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const report: Record<string, unknown> = { bench: 'scene-shots', project: PROJECT, scene: SCENE, world: WORLD, quality: QUALITY, viewport: VIEWPORT, debug: DEBUG, start: host(), shots: [] as unknown[], unsettled: [] as string[] };
  if (FOLDER !== null) {
    const reg = await b.api('admin/projects/register', { folder: FOLDER });
    if (reg.status !== 200 && reg.status !== 201) throw new Error(`register: ${JSON.stringify(reg.json).slice(0, 300)}`);
    // A takeover from a live owner is refused: that backend releases it first (its admin `release`). A project no
    // live backend holds needs none: the first command claims it.
    const take = await b.api(`admin/projects/${PROJECT}/takeover`, {});
    if (take.status !== 200) {
      const code = (take.json['error'] as { code?: string } | undefined)?.code;
      await b.api(`admin/projects/${PROJECT}/unregister`, {});
      if (code === 'ownership_conflict') throw new Error(`takeover: another live backend holds ${PROJECT}; release it there first`);
      console.log(`takeover: ${JSON.stringify(take.json).slice(0, 200)} (going on: the first command claims it)`);
      await b.api('admin/projects/register', { folder: FOLDER });
    }
  }
  report['revisionBefore'] = await b.revision();
  // The cameras, placed as bench data: their objects, then a timeline each naming its object.
  const placed: Array<{ name: string; id: string }> = [];
  const timelines: string[] = [];
  const takeOut = async (): Promise<void> => {
    for (const t of timelines) await b.command('deleteTimeline', { timelineId: t }).catch((e: unknown) => console.error(`timeline ${t} not deleted: ${String(e)}`));
    for (const p of placed) await b.command('deleteEntity', { entityId: p.id }).catch((e: unknown) => console.error(`camera ${p.name} not deleted: ${String(e)}`));
  };
  const browser = await launchGpuBrowser({ vsync: true });
  try {
    for (const c of CAMERAS) {
      // The create answers with the new object's id: a lookup by name would read a scene route that is not there.
      const made = await b.api('commands', commandEnvelope('createEntity', PROJECT, await b.revision(), sceneCameraEntity(SCENE, c), 'voxel-bench-scene-shots'));
      const id = made.json['createdId'];
      if (made.json['ok'] !== true || typeof id !== 'string') throw new Error(`camera ${c.name}: ${JSON.stringify(made.json).slice(0, 300)}`);
      placed.push({ name: c.name, id });
      const t = sceneCameraTimeline(c, id);
      await b.command('setTimeline', { timeline: t });
      timelines.push(t.timelineId);
    }
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    if (MEMORY_TALLY) await context.addInitScript(textureTallyScript);
    if (PASS_TALLY > 0) await context.addInitScript(passTallyScript);
    const cdp = await browser.newBrowserCDPSession();
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 200))));
    const game = await openPlay(b, page, { viewport: VIEWPORT, query: QUERY, quality: QUALITY, world: WORLD });
    const playAt = Date.now();
    for (const d of DEBUG) await game.debug(d.name, d.args);
    await page.waitForTimeout(START_WAIT_S * 1000);
    const s0 = await settle(game);
    report['startSettle'] = { ...s0, fromPlayS: Number(((Date.now() - playAt) / 1000).toFixed(1)) };
    if (s0.settledS === null) (report['unsettled'] as string[]).push('start');
    await game.screenshot(join(OUT, 'start.png'));
    console.log(`start: settled ${s0.settledS ?? 'never'} s, counts ${JSON.stringify(s0.counts)}`);
    if (MEASURE) {
      report['measure'] = await measure(game, cdp);
      console.log(`start frame: ${JSON.stringify((report['measure'] as Record<string, unknown>)['frames'])}`);
    }
    for (const c of CAMERAS) {
      await game.debug('signal', { name: sceneCameraSignal(c.name) });
      await page.waitForTimeout(1000);
      const s = await settle(game);
      if (s.settledS === null) (report['unsettled'] as string[]).push(c.name);
      await game.screenshot(join(OUT, `${c.name}.png`));
      const at = MEASURE_AT === c.name ? await measure(game, cdp) : null;
      (report['shots'] as unknown[]).push({ camera: c, ...s, ...(at !== null ? { measure: at } : {}) });
      console.log(`${c.name}: settled ${s.settledS ?? 'never'} s, counts ${JSON.stringify(s.counts)}`);
    }
    await game.stop();
    report['pageErrors'] = errors.slice(0, 20);
  } finally {
    await browser.close().catch(() => undefined);
    await takeOut();
    report['revisionAfter'] = await b.revision().catch(() => null);
    if (FOLDER !== null) {
      const rel = await b.api(`admin/projects/${PROJECT}/release`, {});
      const unreg = await b.api(`admin/projects/${PROJECT}/unregister`, {});
      report['released'] = { release: rel.status, unregister: unreg.status };
    }
    report['end'] = host();
    writeFileSync(join(OUT, 'report.json'), `${JSON.stringify(report, null, 1)}\n`);
    writeFileSync(join(OUT, 'cameras.json'), `${JSON.stringify({ project: PROJECT, scene: SCENE, world: WORLD, viewport: VIEWPORT, quality: QUALITY, cameras: CAMERAS }, null, 1)}\n`);
    console.log(`report: ${join(OUT, 'report.json')}`);
  }
}

void main().catch((e: unknown) => {
  console.error(e);
  process.exitCode = 1;
});
