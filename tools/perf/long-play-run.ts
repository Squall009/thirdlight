/**
 * The long play (`node tools/perf/run.mjs long-play …`): whether what a game holds, or its frame time, creeps up over
 * hours. The test's game (long-play-game.ts) is built on the 3D starter through a private backend, exported, and
 * played lap after lap in the pinned Chromium: every lap does the same and takes back what it made. At a lap's end,
 * with the streaming at rest and the garbage collected, one sample is taken: the page's and its workers' heaps without
 * their compiled code (heap-picture.ts), DOM nodes, listeners and audio nodes, the graphics memory held and dropped
 * (gpu-ledger.ts), the renderer's geometries, textures and programs, what each of the engine's systems says it holds,
 * the browser's processes, the frames since the lap began. Which of them creep up is long-play.ts's to say; for a heap
 * the run then names the kinds of things there are more of after every lap and the calls that made them (V8's sampling
 * profiler), for the graphics memory the calls that made what is left (the ledger).
 *
 *   --laps N          laps played (default 10: two to warm up, the others compared; six is the fewest that say anything)
 *   --speed M         metres a second the character is carried (default 40): the same things done, sooner or later
 *   --dir EXPORT      play this export of the game instead of building one
 *   --every S         with --dir: any game's export, left to itself, a sample every S seconds in place of a lap
 *   --viewport WxH    default 320x180: what is kept does not depend on it, a lap's length without a GPU does
 *   --query Q         more URL parameters for the game's page (a=1&b=2)
 *   --shots PREFIX    screenshots along the first lap
 *   --snapshots DIR   the page's heap after the warm-up and at the end, for the comparison in Chrome's DevTools
 *   --gpu             draw on the host's GPU instead of SwiftShader
 *   --keep            keep the project and the export under ~/.cache/thirdlight-perf/runs/
 *
 * The report goes to ~/.cache/thirdlight-perf/reports/long-play-<time>.json (latest-long-play.json too). Exit code 1
 * when memory or a count of things kept creeps up, or the game reported an error. Times are told, with their trend.
 */
import { appendFileSync, copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CDPSession, Page } from '@playwright/test';

import { processMemory } from '../voxel-bench/browser-memory';
import { PERF_ROOT, startPerfBackend } from './backend';
import { launch } from './browser';
import { parseViewport, serveStatic } from './frame-run';
import { installGpuLedger, ledgerGrowth, readGpuLedger, type GpuLedger, type LedgerRow } from './gpu-ledger';
import { readHeapPicture, type HeapPicture } from './heap-picture';
import { installPerfInstrumentation, readSample, startRecording } from './instrument';
import { LEAST_LAPS, tellTrends, trendsOf, type LapSample, type Trend } from './long-play';
import { buildLongPlayGame, LAP_KEY, LAP_M, LAPS_COUNTER } from './long-play-game';
import { summarize } from './stats';

const PROJECT = 'long-play';
/** Laps at the start that are not compared: programs are built, caches and pools fill. */
const WARM_LAPS = 2;
/** What the streaming leaves standing at a lap's end differs by a few chunks: the laps are compared as if it did not. */
const CHUNKS = 'ground chunks';
/** A lap (or the game's start) that takes longer than this has stopped. */
const LAP_TIMEOUT_MS = 300_000;
/** The streaming is at rest once what it drew has not changed for this long; a game that never rests is sampled after `REST_AT_MOST_MS`. */
const REST_MS = 3000;
const REST_AT_MOST_MS = 30_000;
/** The makers, and the kinds of things, named for each sum that creeps up; the report lists more of the kinds. */
const MAKERS_TOLD = 5;
const KINDS_KEPT = 30;
/** What one maker's share of the page's heap may rise by over the compared laps (MiB), and how many of its callers name it. */
const MAKER_MAY_RISE_MIB = 0.1;
const MAKER_CALLS = 4;

/** A picture of a heap takes the page some seconds, a big one's many. */
const PICTURE_TIMEOUT_MS = 120_000;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const MiB = (bytes: number): number => Math.round((bytes / 1048576) * 100) / 100;
const bytesOf = (rows: readonly LedgerRow[]): number => rows.reduce((n, r) => n + r.bytes, 0);
const countOf = (rows: readonly LedgerRow[]): number => rows.reduce((n, r) => n + r.n, 0);

/** The laps the game has done (null: the page shows no game yet). */
const lapsDone = (page: Page): Promise<number | null> =>
  page.evaluate((counter) => {
    const o = (window as unknown as { __thirdlightObserve?: () => { stepIndex?: number; counters?: Record<string, number> } | null }).__thirdlightObserve?.();
    return o == null || (o.stepIndex ?? 0) === 0 ? null : (o.counters?.[counter] ?? 0);
  }, LAPS_COUNTER);

async function until(page: Page, what: string, done: () => Promise<boolean>): Promise<void> {
  const t0 = Date.now();
  while (!(await done())) {
    if (Date.now() - t0 > LAP_TIMEOUT_MS) throw new Error(`${what} did not come within ${LAP_TIMEOUT_MS / 1000} s: ${JSON.stringify(await page.evaluate(() => (window as unknown as { __thirdlightObserve?: () => unknown }).__thirdlightObserve?.() ?? null)).slice(0, 600)}`);
    await sleep(250);
  }
}

/** Until the ground's streaming has left what is drawn alone for a while. */
async function atRest(page: Page): Promise<void> {
  const t0 = Date.now();
  let last = '';
  let since = t0;
  while (Date.now() - since < REST_MS && Date.now() - t0 < REST_AT_MOST_MS) {
    const now = await page.evaluate(() => {
      const s = (window as unknown as { __tlProfiler?: { read(): { counters: { voxels?: unknown } } } }).__tlProfiler?.read();
      return JSON.stringify(s?.counters.voxels ?? null);
    });
    if (now !== last) {
      last = now;
      since = Date.now();
    }
    await sleep(500);
  }
}

/** One heap at a lap's end, or several of one name added up. */
interface Heap {
  readonly made: number;
  readonly code: number;
  readonly buffers: number;
  readonly pictures: readonly HeapPicture[];
}

/** The page's workers through its own DevTools session: a worker cannot read its heap itself. */
class WorkerHeaps {
  private readonly names = new Map<string, string>();
  private readonly waiting = new Map<number, (result: Record<string, unknown>) => void>();
  /** The parts of the pictures being taken, by the worker's session. */
  private readonly chunks = new Map<string, string[]>();
  private asked = 0;

  constructor(private readonly cdp: CDPSession) {
    cdp.on('Target.attachedToTarget', (e) => {
      if (e.targetInfo.type === 'worker') this.names.set(e.sessionId, '');
    });
    cdp.on('Target.detachedFromTarget', (e) => void this.names.delete(e.sessionId));
    cdp.on('Target.receivedMessageFromTarget', (e) => {
      const m = JSON.parse(e.message) as { id?: number; result?: Record<string, unknown>; method?: string; params?: { chunk?: string } };
      if (m.method === 'HeapProfiler.addHeapSnapshotChunk') this.chunks.get(e.sessionId)?.push(m.params!.chunk!);
      if (m.id === undefined) return;
      this.waiting.get(m.id)?.(m.result ?? {});
      this.waiting.delete(m.id);
    });
  }

  /** Before the page starts any. */
  async watch(): Promise<void> {
    await this.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  }

  get count(): number {
    return this.names.size;
  }

  /** Every worker's heap after a collection, by the workers' names (the jobs' workers share one). */
  async read(): Promise<Map<string, Heap>> {
    const sums = new Map<string, Heap>();
    for (const [session, known] of [...this.names]) {
      let name = known;
      if (name === '') {
        const said = (await this.ask(session, 'Runtime.evaluate', { expression: 'self.name' }))['result'] as { value?: string } | undefined;
        name = (said?.value ?? '').replace(/[-\s]?\d+$/, '') || 'unnamed';
        this.names.set(session, name);
      }
      await this.ask(session, 'HeapProfiler.collectGarbage');
      const used = await this.ask(session, 'Runtime.getHeapUsage');
      const chunks: string[] = [];
      this.chunks.set(session, chunks);
      await this.ask(session, 'HeapProfiler.takeHeapSnapshot', { reportProgress: false }, PICTURE_TIMEOUT_MS);
      this.chunks.delete(session);
      const picture = chunks.length === 0 ? null : readHeapPicture(chunks);
      const sum = sums.get(name) ?? { made: 0, code: 0, buffers: 0, pictures: [] };
      sums.set(name, { made: sum.made + (picture?.made ?? 0), code: sum.code + (picture?.code ?? 0), buffers: sum.buffers + Number(used['backingStorageSize'] ?? 0), pictures: picture === null ? sum.pictures : [...sum.pictures, picture] });
    }
    return sums;
  }

  /** One command to one worker (nothing when it ended meanwhile). */
  private ask(sessionId: string, method: string, params: Record<string, unknown> = {}, atMostMs = 10_000): Promise<Record<string, unknown>> {
    const id = (this.asked += 1);
    return new Promise((resolve) => {
      const late = setTimeout(() => resolve({}), atMostMs);
      this.waiting.set(id, (result) => {
        clearTimeout(late);
        resolve(result);
      });
      this.cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(() => resolve({}));
    });
  }
}

interface Sessions {
  readonly page: CDPSession;
  readonly browser: CDPSession;
  readonly workers: WorkerHeaps;
}

const metricsOf = async (cdp: CDPSession): Promise<Record<string, number>> => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));

/** The page's heap as V8 pictures it (null: too big for one); its text goes to `file` where one is given. */
async function pagePicture(cdp: CDPSession, file: string | null): Promise<HeapPicture | null> {
  const chunks: string[] = [];
  const take = (e: { chunk: string }): void => void chunks.push(e.chunk);
  cdp.on('HeapProfiler.addHeapSnapshotChunk', take);
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  cdp.off('HeapProfiler.addHeapSnapshotChunk', take);
  if (file !== null) writeFileSync(file, '');
  if (file !== null) for (const chunk of chunks) appendFileSync(file, chunk);
  return readHeapPicture(chunks);
}

/** How many of each kind of thing the heaps hold, by the heap's and the kind's name. */
function countsOf(heaps: ReadonlyMap<string, Heap>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [heap, { pictures }] of heaps) for (const p of pictures) for (const [kind, { n }] of p.kinds) counts[`${heap}: ${kind}`] = (counts[`${heap}: ${kind}`] ?? 0) + n;
  return counts;
}

interface Sample {
  /** What the game holds, by counter (see `LapSample`). */
  readonly values: Record<string, number>;
  /** How many of each kind of thing its heaps hold. */
  readonly kinds: Record<string, number>;
  /** What is behind its graphics memory. */
  readonly ledger: GpuLedger;
}

async function sampleOf(page: Page, cdp: Sessions, snapshot: string | null): Promise<Sample> {
  // The browser's list of what was fetched is the test's own weight: pages keep a few hundred, this one all.
  await page.evaluate(() => performance.clearResourceTimings());
  // Twice, with a breath between: what a finalizer or a weak reference lets go comes with the second.
  for (let i = 0; i < 2; i += 1) {
    await cdp.page.send('HeapProfiler.collectGarbage');
    await sleep(300);
  }
  const used = (await cdp.page.send('Runtime.getHeapUsage')) as { usedSize: number; embedderHeapUsedSize?: number; backingStorageSize?: number };
  const metrics = await metricsOf(cdp.page);
  const ledger = await page.evaluate(readGpuLedger);
  const own = await page.evaluate(() => {
    const c = (window as unknown as { __tlProfiler?: { read(): { counters: { gpuResources?: Record<string, number> | null; voxels?: Record<string, number> | null; memory?: { rows: { id: string; resident: number | null }[] } } } } }).__tlProfiler?.read().counters;
    return { three: { ...c?.gpuResources }, chunks: c?.voxels?.['chunks'], held: (c?.memory?.rows ?? []).filter((r) => r.resident !== null && r.resident > 0).map((r) => [r.id, r.resident!] as const) };
  });
  const processes = await processMemory(cdp.browser);
  const picture = await pagePicture(cdp.page, snapshot);
  const workers = await cdp.workers.read();
  const heaps = new Map<string, Heap>([['page', { made: picture?.made ?? used.usedSize, code: picture?.code ?? 0, buffers: used.backingStorageSize ?? 0, pictures: picture === null ? [] : [picture] }], ...[...workers].map(([name, heap]) => [`worker ${name}`, heap] as const)]);
  return {
    ledger,
    kinds: countsOf(heaps),
    values: {
      ...Object.fromEntries([...heaps].flatMap(([name, h]) => [[`${name} heap MiB`, MiB(h.made)], [`${name} code MiB`, MiB(h.code)], [`${name} buffers MiB`, MiB(h.buffers)]])),
      'page browser objects MiB': MiB(used.embedderHeapUsedSize ?? 0),
      workers: cdp.workers.count,
      'DOM nodes': metrics['Nodes'] ?? 0,
      listeners: metrics['JSEventListeners'] ?? 0,
      'audio nodes': metrics['AudioHandlers'] ?? 0,
      'gpu buffers MiB': MiB(bytesOf(ledger.held.filter((r) => r.made.startsWith('buffer')))),
      'gpu buffers': countOf(ledger.held.filter((r) => r.made.startsWith('buffer'))),
      'gpu textures MiB': MiB(bytesOf(ledger.held.filter((r) => r.made.startsWith('texture')))),
      'gpu textures': countOf(ledger.held.filter((r) => r.made.startsWith('texture'))),
      'gpu dropped MiB': MiB(bytesOf(ledger.dropped)),
      'gpu dropped': countOf(ledger.dropped),
      ...Object.fromEntries(Object.entries(own.three).map(([k, v]) => [`three ${k}`, v])),
      ...(own.chunks !== undefined ? { [CHUNKS]: own.chunks } : {}),
      ...Object.fromEntries(own.held.map(([id, bytes]) => [`engine ${id} MiB`, MiB(bytes)])),
      'process page MiB': processes.rendererRssMiB,
      'process graphics MiB': processes.gpuProcessRssMiB ?? 0,
    },
  };
}

/** V8's sampling profile of what is still alive (MiB), by the calls that made it, nearest first. */
async function aliveByMaker(cdp: CDPSession): Promise<Record<string, number>> {
  type Node = { callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }; selfSize: number; children: Node[] };
  const { profile } = (await cdp.send('HeapProfiler.getSamplingProfile')) as unknown as { profile: { head: Node } };
  const bytes = new Map<string, number>();
  const walk = (node: Node, callers: readonly string[]): void => {
    const f = node.callFrame;
    const calls = [`${f.functionName || '(anonymous)'}${f.url === '' ? '' : ` ${f.url.split('/').pop()}:${f.lineNumber + 1}:${f.columnNumber + 1}`}`, ...callers].slice(0, MAKER_CALLS);
    if (node.selfSize > 0) bytes.set(calls.join(' < '), (bytes.get(calls.join(' < ')) ?? 0) + node.selfSize);
    for (const child of node.children) walk(child, calls);
  };
  walk(profile.head, []);
  return Object.fromEntries([...bytes].map(([made, n]) => [`${made} MiB`, n / 1048576]));
}

interface Lap extends LapSample {
  readonly seconds: number;
  readonly frames: number;
}

interface PlayOptions {
  readonly laps: number;
  /** Seconds in place of a lap (null: the test's own game, which counts its laps). */
  readonly every: number | null;
  readonly viewport: { width: number; height: number };
  readonly query: string;
  readonly gpu: boolean;
  readonly shots: string | null;
  readonly snapshots: string | null;
}

interface Played {
  readonly laps: Lap[];
  /** After each lap, how many of each kind of thing the heaps hold. */
  readonly kinds: LapSample[];
  /** After each lap from the end of the warm-up on, what is alive of what the page made since, by its makers. */
  readonly alive: LapSample[];
  /** What graphics memory was held and dropped at the end of the warm-up and at the end. */
  readonly ledgers: { readonly warm: GpuLedger | null; readonly last: GpuLedger };
  readonly errors: string[];
}

async function play(dir: string, o: PlayOptions, log: (s: string) => void): Promise<Played> {
  const site = await serveStatic(dir);
  const browser = await launch('webgpu', o.gpu);
  const errors: string[] = [];
  try {
    const context = await browser.newContext({ viewport: o.viewport });
    await context.addInitScript(installPerfInstrumentation);
    await context.addInitScript(installGpuLedger);
    const page = await context.newPage();
    // A picture of the heap stops the page for seconds: the frame that waited for it is the test's doing.
    let pictured = false;
    const fault = (s: string): void => {
      errors.push(s.slice(0, 600));
      log(`error in the page: ${s.slice(0, 300)}`);
    };
    page.on('console', (m) => {
      if (m.type() === 'error') fault(m.text());
      else if (m.type() === 'warning' && !(pictured && /a frame took|no frame for/.test(m.text()))) log(`the page warns: ${m.text().slice(0, 300)}`);
    });
    page.on('pageerror', (e) => fault(e.message));
    page.on('crash', () => fault('the page crashed'));
    const pageCdp = await context.newCDPSession(page);
    const cdp: Sessions = { page: pageCdp, browser: await browser.newBrowserCDPSession(), workers: new WorkerHeaps(pageCdp) };
    await pageCdp.send('HeapProfiler.enable');
    await pageCdp.send('Performance.enable');
    await cdp.workers.watch();
    await page.goto(`${site.url}?renderer=webgpu${o.query === '' ? '' : `&${o.query}`}`);
    const drew = (): Promise<boolean> => page.evaluate(() => ((window as unknown as { __tlPerf?: { firstDrawAt: number | null } }).__tlPerf?.firstDrawAt ?? null) !== null);
    await until(page, 'the game', async () => (await drew()) && (o.every !== null || (await lapsDone(page)) !== null));
    // The keys go to the page with the focus; the browser plays sound only after a press.
    await page.locator('canvas').first().click();
    await atRest(page);

    const laps: Lap[] = [];
    const kinds: LapSample[] = [];
    const alive: LapSample[] = [];
    let warm: GpuLedger | null = null;
    let last: GpuLedger = { held: [], dropped: [] };
    for (let lap = 1; lap <= o.laps; lap += 1) {
      await page.evaluate(startRecording);
      const t0 = Date.now();
      const busy0 = (await metricsOf(pageCdp))['TaskDuration'] ?? 0;
      if (o.every !== null) await sleep(o.every * 1000);
      else {
        const done = (await lapsDone(page)) ?? 0;
        await page.keyboard.press(LAP_KEY, { delay: 120 });
        for (let shot = 1; o.shots !== null && lap === 1 && shot <= 5; shot += 1) {
          await sleep(4000);
          await page.screenshot({ path: `${o.shots}-${shot}.jpg`, type: 'jpeg', quality: 80 });
        }
        await until(page, `the end of lap ${lap}`, async () => ((await lapsDone(page)) ?? 0) > done);
      }
      const seconds = (Date.now() - t0) / 1000;
      const { frames } = await page.evaluate(readSample, true);
      const busyMs = ((await metricsOf(pageCdp))['TaskDuration']! - busy0) * 1000;
      if (o.every === null) await atRest(page);
      pictured = true;
      const sample = await sampleOf(page, cdp, o.snapshots !== null && (lap === WARM_LAPS || lap === o.laps) ? join(o.snapshots, `lap-${lap}.heapsnapshot`) : null);
      const f = summarize(frames);
      const values: Record<string, number> = { ...sample.values, 'frame p50 ms': f.p50, 'frame p95 ms': f.p95, 'page work a frame ms': Math.round((busyMs / Math.max(1, f.n)) * 100) / 100 };
      laps.push({ lap, seconds, frames: f.n, values });
      kinds.push({ lap, values: { ...sample.kinds, [CHUNKS]: values[CHUNKS] ?? 0 } });
      last = sample.ledger;
      if (lap === WARM_LAPS) {
        warm = sample.ledger;
        await pageCdp.send('HeapProfiler.startSampling', { samplingInterval: 16_384 });
      } else if (lap > WARM_LAPS) alive.push({ lap, values: await aliveByMaker(pageCdp) });
      log(`lap ${lap} of ${o.laps}: ${seconds.toFixed(0)} s, ${f.n} frames (p50 ${f.p50} ms, p95 ${f.p95} ms); page ${values['page heap MiB']} + ${values['page buffers MiB']} MiB, graphics ${values['gpu buffers MiB']} + ${values['gpu textures MiB']} MiB, ${values['gpu dropped MiB']} MiB dropped`);
      await sleep(500);
      pictured = false;
    }
    return { laps, kinds, alive, ledgers: { warm, last }, errors };
  } finally {
    await browser.close();
    await site.close();
  }
}

/** What the page made since the warm-up and more of which is alive after every lap, by the calls that made it, the most first. */
function heapMakers(alive: readonly LapSample[]): Trend[] {
  // A maker a lap has nothing of made nothing that is left: its line starts at none.
  const makers = [...new Set(alive.flatMap((s) => Object.keys(s.values)))];
  const laps = alive.map((s) => ({ lap: s.lap, values: Object.fromEntries(makers.map((m) => [m, s.values[m] ?? 0])) }));
  return trendsOf(laps, WARM_LAPS, { mib: MAKER_MAY_RISE_MIB, countedMib: MAKER_MAY_RISE_MIB, count: Number.POSITIVE_INFINITY })
    .filter((t) => t.grows)
    .sort((x, y) => y.aLap - x.aLap);
}

/** The kinds of things a heap holds more of after every lap, by how many more, the most first. */
function risingKinds(kinds: readonly LapSample[], laps: number): Trend[] {
  const names = [...new Set(kinds.flatMap((s) => Object.keys(s.values)))];
  const rows = kinds.map((s) => ({ lap: s.lap, values: Object.fromEntries(names.map((k) => [k, s.values[k] ?? 0])) }));
  // One more a lap is a thing never let go.
  return trendsOf(rows, WARM_LAPS, { mib: 0, countedMib: 0, count: laps - WARM_LAPS - 1 }, CHUNKS)
    .filter((t) => t.grows && t.counter !== CHUNKS)
    .sort((x, y) => y.aLap - x.aLap);
}

/** What creeps up, the most first: of a heap the kinds there are more of after every lap (and, of the page's, their makers), of the graphics memory what was made since the warm-up. */
function tellMakers(trends: readonly Trend[], kinds: readonly Trend[], heap: readonly Trend[], { ledgers: { warm, last } }: Played): string[] {
  if (warm === null) return [];
  const creeps = (sum: string): boolean => trends.some((t) => t.grows && t.judged && t.counter.startsWith(sum));
  const more = trends.filter((t) => t.grows && t.judged && t.counter.endsWith(' heap MiB')).flatMap((t) => {
    const of = `${t.counter.slice(0, -' heap MiB'.length)}: `;
    return kinds.filter((k) => k.counter.startsWith(of)).slice(0, MAKERS_TOLD).map((k) => `  ${Math.round(k.aLap * 10) / 10} more a lap in the heap of the ${k.counter} (now ${k.last})`);
  });
  const rising = heap.slice(0, MAKERS_TOLD).map((t) => `  alive in the page's heap, ${Math.round(t.aLap * 1000) / 1000} MiB more a lap: ${t.counter.replace(/ MiB$/, '')}`);
  const told = (which: 'held' | 'dropped', kind: string): string[] => ledgerGrowth(warm[which], last[which]).filter((r) => r.made.startsWith(kind)).slice(0, MAKERS_TOLD).map((r) => `  ${which} since the warm-up, ${MiB(r.bytes)} MiB in ${r.n}: ${r.made}`);
  return [...more, ...(creeps('page heap') ? rising : []), ...(creeps('gpu buffers') ? told('held', 'buffer') : []), ...(creeps('gpu textures') ? told('held', 'texture') : []), ...(creeps('gpu dropped') ? told('dropped', '') : [])];
}

export async function runLongPlayCli(argv: readonly string[]): Promise<void> {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const number = (name: string, dflt: number): number => {
    const v = Number(get(name) ?? dflt);
    if (!(v > 0)) throw new Error(`--${name}: a number above 0, not ${get(name)}`);
    return v;
  };
  const log = (s: string): void => console.log(`long-play: ${s}`);
  const given = get('dir');
  const every = get('every') === undefined ? null : number('every', 60);
  if (every !== null && given === undefined) throw new Error('--every: names the time between the samples of a game given with --dir');
  const speed = number('speed', 40);
  const snapshots = get('snapshots') ?? null;
  if (snapshots !== null) mkdirSync(snapshots, { recursive: true });
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const runDir = join(PERF_ROOT, 'runs', `long-play-${stamp}`);
  const reports = join(PERF_ROOT, 'reports');
  mkdirSync(reports, { recursive: true });

  let dir = given;
  if (dir === undefined) {
    mkdirSync(runDir, { recursive: true });
    const be = await startPerfBackend(join(runDir, 'data'), join(runDir, 'exports'));
    try {
      const t0 = Date.now();
      await buildLongPlayGame(be, PROJECT, speed);
      const res = await be.post(`/api/v1/admin/projects/${PROJECT}/export`, {});
      if (res.status !== 200) throw new Error(`export failed: ${JSON.stringify(res.json).slice(0, 400)}`);
      dir = join(be.exportRoot, String(res.json['outputDir']));
      log(`built and exported in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    } finally {
      await be.stop();
    }
  }
  const laps = number('laps', WARM_LAPS + LEAST_LAPS + 2);
  const played = await play(dir, { laps, every, viewport: parseViewport(get('viewport'), { width: 320, height: 180 }), query: get('query') ?? '', gpu: argv.includes('--gpu'), shots: get('shots') ?? null, snapshots }, log);

  const trends = trendsOf(played.laps, WARM_LAPS, undefined, CHUNKS);
  const kinds = risingKinds(played.kinds, laps);
  const heap = heapMakers(played.alive);
  const lines = trends.length === 0 ? [`${laps} laps say nothing about a trend: it takes ${WARM_LAPS + LEAST_LAPS}`] : [...tellTrends(trends, every ?? LAP_M / speed), ...tellMakers(trends, kinds, heap, played)];
  for (const line of lines) log(line);
  if (trends.some((t) => t.grows && t.judged) || played.errors.length > 0) process.exitCode = 1;
  const out = join(reports, `long-play-${stamp}.json`);
  writeFileSync(out, JSON.stringify({ reportVersion: 1, startedAt, laps: played.laps, trends, risingKinds: kinds.slice(0, KINDS_KEPT), heapMakers: heap.slice(0, KINDS_KEPT), lines, errors: played.errors }, null, 1));
  copyFileSync(out, join(reports, 'latest-long-play.json'));
  log(`report ${out}${argv.includes('--keep') ? `, run folder ${runDir}` : ''}`);
  if (!argv.includes('--keep')) rmSync(runDir, { recursive: true, force: true });
}
