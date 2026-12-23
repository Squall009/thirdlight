/**
 * Unified repeatable multi-route 60 Hz perf-loop harness for exported voxel worlds:
 *
 *   rebuild --manifest FILE --out DIR
 *       Bundles `js/main.js`, `js/sim-worker.js`, `js/voxel-worker.js` and `js/mesh-worker.js` (plus `.map`)
 *       from the current working tree using `@thirdlight/exporter`'s official bundler.
 *
 *   run --dir DIR [--out-dir DIR] [--routes LIST] [--quality low] [--cap 60]
 *       [--edge-skip 55] [--edge-seconds 85] [--page-flags Q] [--headed] [--gpu-measure]
 *       [--no-trace] [--no-profile] [--keep-traces] [--trace-processor PATH] [--tag T]
 *       Runs town-walk, town-turn, town-strafe, edge-walk (cold-arrival slice), and town-again
 *       with CDP Dawn/GC tracing, Perfetto SQL extraction (`webgpu-flushes.sql`, >16 ms flush
 *       and compile queries, `gc-hitches.sql`), source-mapped V8 CPU profiling split into
 *       steady-state vs hitch-only frames, JS heap & GPU memory tracking, fixed screenshots,
 *       and `summary.json` + `summary.md`.
 */
import { spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir, loadavg, uptime } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { CDPSession, Frame, Page } from '@playwright/test';

import { buildM3Bundle, buildSimWorkerBundle } from '@thirdlight/exporter';

import { launchGpuBrowser, serveStatic } from '../perf/frame-run';
import { processMemory, type ProcessMemory } from './browser-memory';
import { profiledWindow } from './cpu-profile-page';
import { frameReport, mappedSamples, sourceMapIndex, walkSplit, type SourceMapIndex, type SpanFrame } from './top-shaped-report';
import { exportDebug } from './travel-page';

const argv = process.argv.slice(2);
const sub = argv[0];

function opt(name: string, fallback: string): string {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
}

const WORLD = 'garner';
const DEFAULT_ROUTES = 'town-walk,town-turn,town-strafe,edge-walk,town-again';
const DEFAULT_SHOT_MARKS: Readonly<Record<string, readonly number[]>> = {
  'town-walk': [20, 45],
  'town-turn': [15],
  'town-strafe': [7],
  'edge-walk': [30, 75],
  'town-again': [30],
};
const TRACE_CATEGORIES = [
  'gpu',
  'webgpu',
  'gpu.dawn',
  'disabled-by-default-gpu.dawn',
  'v8.gc',
  'disabled-by-default-v8.gc',
  'v8.execute',
  'blink.user_timing',
  'viz',
  'cc',
  'disabled-by-default-devtools.timeline.frame',
  '-*',
];
function flushesOverSql(minNs: number): string {
  return `
WITH flush AS (
  SELECT s.id, s.ts, s.dur, s.thread_dur
  FROM slice s JOIN thread_track t ON t.id = s.track_id JOIN thread h USING (utid)
  WHERE h.name = 'CrGpuMain' AND s.name = 'WebGPU' AND s.dur > ${Math.round(minNs)}
), native AS (
  SELECT f.id, n.name, n.dur,
         row_number() OVER (PARTITION BY f.id ORDER BY n.dur DESC, n.depth DESC) AS cost
  FROM flush f JOIN descendant_slice(f.id) n
  WHERE n.category = 'gpu.dawn' AND n.dur > 0
)
SELECT round((f.ts - trace_start()) / 1e9, 3) AS seconds,
       round(f.dur / 1e6, 3) AS flush_ms, round(f.thread_dur / 1e6, 3) AS cpu_ms,
       round((SELECT max(d.dur) FROM slice d WHERE d.name = 'StartDrawToSwapStart'
              AND d.ts < f.ts + f.dur AND d.ts + d.dur > f.ts) / 1e6, 3) AS draw_ms,
       n.name AS longest_dawn_scope, round(n.dur / 1e6, 3) AS scope_ms
FROM flush f LEFT JOIN native n ON n.id = f.id AND n.cost = 1
ORDER BY f.dur DESC, f.ts;
`;
}
const DAWN_COMPILE_SQL = `
SELECT count(*) AS compile_count,
       round(coalesce(max(s.dur), 0) / 1e6, 3) AS max_ms,
       round(coalesce(sum(s.dur), 0) / 1e6, 3) AS total_ms
FROM slice s
WHERE s.category = 'gpu.dawn' AND s.dur > 0
  AND (s.name LIKE '%Pipeline%' OR s.name LIKE '%Shader%' OR s.name LIKE '%Compile%');
`;

interface RouteDef {
  readonly seconds: number;
}

interface HeapStats {
  readonly start: number | null;
  readonly peak: number | null;
  readonly end: number | null;
}

interface DawnFlushRow {
  readonly seconds: number;
  readonly flushMs: number;
  readonly cpuMs: number;
  readonly drawMs: number | null;
  readonly scope: string;
  readonly scopeMs: number | null;
}

interface GcPauseRow {
  readonly seconds: number;
  readonly thread: string;
  readonly name: string;
  readonly durMs: number;
  readonly cpuMs: number;
}

interface RouteTraceSummary {
  readonly webgpuWorstAndOver100: DawnFlushRow[];
  readonly flushesOver16Ms: DawnFlushRow[];
  readonly flushesOver16Count: number;
  readonly flushesOverCapCount: number;
  readonly worstFlushMs: number;
  readonly dawnCompile: { readonly count: number; readonly maxMs: number; readonly totalMs: number };
  readonly gc: {
    readonly totalCount: number;
    readonly over4MsCount: number;
    readonly totalMs: number;
    readonly maxMs: number;
    readonly mainOver4MsCount: number;
    readonly mainMaxMs: number;
    readonly mainTotalMs: number;
    readonly topPauses: GcPauseRow[];
  };
}

interface EngineGpuMiB {
  readonly farGpuMiB: number | null;
  readonly copyRowsMiB: number | null;
  readonly shadowMapsMiB: number | null;
  readonly textureMiB: number | null;
  readonly totalMiB: number | null;
}

interface SettleResult {
  readonly firstVoxelsMs: number | null;
  readonly lastChangeMs: number | null;
  readonly settledMs: number;
  readonly finalChunks: number;
  readonly finalFarNodes: number;
}

interface StartTimingsSnapshot {
  readonly epochMs: number;
  readonly stages: ReadonlyArray<{ readonly name: string; readonly startMs: number; readonly endMs: number | null; readonly note?: string }>;
  readonly firstFrameMs: number | null;
  readonly firstFrameDraws?: number | null;
  readonly afterFirstFrame?: { readonly frames: number; readonly over50: number; readonly over100: number; readonly over250: number };
  readonly counts?: Readonly<Record<string, number>>;
}

interface StartupReport {
  readonly canvasMs: number;
  readonly firstVoxelsMs: number | null;
  readonly lastChangeMs: number | null;
  readonly settledMs: number;
  readonly navToSettledMs: number;
  readonly finalChunks: number;
  readonly finalFarNodes: number;
  readonly navTiming: { readonly responseEnd: number; readonly domInteractive: number; readonly domContentLoadedEventEnd: number; readonly loadEventEnd: number } | null;
  readonly startTimings: StartTimingsSnapshot | null;
  readonly warm: unknown;
  readonly programsAfterReady: unknown;
  readonly models: unknown;
  readonly gpuPasses: { readonly renderMs: number; readonly computeMs: number | null } | null;
  readonly renderControl: unknown;
  readonly light: unknown;
}

interface RouteResult {
  readonly route: string;
  readonly settledMs: number;
  readonly settleLastChangeMs: number | null;
  readonly sliceSkipS: number;
  readonly sliceSeconds: number;
  readonly shots: string[];
  readonly jsHeapMiB: HeapStats;
  readonly processMemory: { readonly before: ProcessMemory; readonly after: ProcessMemory };
  readonly engineGpuMiB: { readonly before: EngineGpuMiB; readonly after: EngineGpuMiB };
  readonly frames: Record<string, unknown>;
  readonly cpu: Record<string, unknown> | null;
  readonly trace: RouteTraceSummary | null;
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown> | null;
  readonly counts: unknown[];
  readonly shadowMaps: { readonly before: unknown; readonly after: unknown };
  readonly programsAfterReady: unknown;
  readonly warm: unknown;
}

const r2 = (v: number): number => Math.round(v * 100) / 100;
const say = (s: string): void => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);

function atomicWrite(path: string, bytes: Uint8Array): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, path);
}

async function rebuild(): Promise<void> {
  const repo = resolve(process.env['TL_VOXEL_BENCH_REPO'] ?? process.cwd());
  const manifestPath = opt('manifest', '');
  const outDir = resolve(opt('out', ''));
  if (manifestPath === '' || !existsSync(manifestPath)) throw new Error(`--manifest missing or not found: ${manifestPath}`);
  if (opt('out', '') === '') throw new Error('--out is required');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { modules?: Array<{ id: string }> };
  const moduleIds = (manifest.modules ?? []).map((m) => m.id);
  mkdirSync(outDir, { recursive: true });

  const t0 = Date.now();
  const mainEntry = join(repo, 'packages', 'exporter', 'src', 'export-bootstrap.ts');
  const simEntry = join(repo, 'packages', 'exporter', 'src', 'export-sim-worker.ts');
  const voxelEntry = join(repo, 'packages', 'exporter', 'src', 'export-voxel-worker.ts');
  const viewEntry = join(repo, 'packages', 'exporter', 'src', 'export-mesh-worker.ts');

  const main = await buildM3Bundle({ bootstrapEntry: mainEntry, closure: { moduleIds } });
  if (!main.ok) throw new Error(`main.js build failed: ${main.message}`);
  const sim = await buildSimWorkerBundle(simEntry, moduleIds, { name: 'js/sim-worker.js' });
  if (!sim.ok) throw new Error(`sim-worker.js build failed: ${sim.message}`);
  const voxel = await buildSimWorkerBundle(voxelEntry, undefined, { name: 'js/voxel-worker.js' });
  if (!voxel.ok) throw new Error(`voxel-worker.js build failed: ${voxel.message}`);
  const view = await buildSimWorkerBundle(viewEntry, undefined, { name: 'js/mesh-worker.js' });
  if (!view.ok) throw new Error(`mesh-worker.js build failed: ${view.message}`);

  const files: Array<readonly [string, Uint8Array]> = [
    ['main.js', main.bytes],
    ['main.js.map', main.map],
    ['sim-worker.js', sim.bytes],
    ['sim-worker.js.map', sim.map],
    ['voxel-worker.js', voxel.bytes],
    ['voxel-worker.js.map', voxel.map],
    ['mesh-worker.js', view.bytes],
    ['mesh-worker.js.map', view.map],
  ];
  for (const [name, bytes] of files) atomicWrite(join(outDir, name), bytes);
  say(`rebuilt ${files.length} files into ${outDir} in ${((Date.now() - t0) / 1000).toFixed(2)}s`);
  for (const [name, bytes] of files) say(`  ${name}: ${(bytes.length / 1024).toFixed(1)} KiB`);
}

function countsNow(): Record<string, unknown> | null {
  const g = globalThis as unknown as {
    __tlProfiler?: { read(after?: unknown): { counters: Record<string, unknown>; gpu: unknown; slices: unknown } };
    __tlVoxelPlay?: {
      gpuPasses?: () => { renderMs: number; computeMs: number | null } | null;
      adapterDiagnostics?: () => { render?: unknown; quality?: unknown } | null;
      light?: { store?: () => unknown; progress?: () => unknown; volume?: () => unknown };
    };
  };
  const p = g.__tlProfiler;
  if (p === undefined) return null;
  const r = p.read();
  const c = r.counters as {
    frameParts?: unknown;
    gpuResources?: unknown;
    instances?: unknown;
    voxels?: unknown;
    copyRows?: unknown;
    parts?: unknown;
    stats?: { drawCalls?: number; triangles?: number; textureBytes?: number } | null;
    memory?: { rows?: Array<{ id: string; bytes: number | null }> };
    queues?: unknown;
  };
  const vp = g.__tlVoxelPlay;
  const ad = vp?.adapterDiagnostics?.() ?? null;
  const renderRaw = (ad?.render ?? null) as Record<string, unknown> | null;
  const qualityRaw = (ad?.quality ?? null) as Record<string, unknown> | null;
  const renderControl = renderRaw !== null || qualityRaw !== null
    ? {
        render: renderRaw === null ? null : {
          renderScale: renderRaw['renderScale'] ?? null,
          dynamicResolution: renderRaw['dynamicResolution'] ?? null,
          ambientOcclusion: renderRaw['ambientOcclusion'] ?? null,
          upscale: renderRaw['upscale'] ?? null,
          internal: renderRaw['internal'] ?? null,
          taauHolding: renderRaw['taauHolding'] ?? null,
        },
        quality: qualityRaw === null ? null : {
          level: qualityRaw['level'] ?? null,
          tier: qualityRaw['tier'] ?? null,
          keyShadowMapSize: qualityRaw['keyShadowMapSize'] ?? null,
        },
      }
    : null;
  const light = vp?.light !== undefined
    ? { store: vp.light.store?.() ?? null, progress: vp.light.progress?.() ?? null, volume: vp.light.volume?.() ?? null }
    : null;
  return {
    frameParts: c.frameParts ?? null,
    gpu: c.gpuResources ?? null,
    instances: c.instances ?? null,
    voxels: c.voxels ?? null,
    copyRows: c.copyRows ?? null,
    parts: c.parts ?? null,
    queues: c.queues ?? null,
    draws: c.stats?.drawCalls ?? null,
    triangles: c.stats?.triangles ?? null,
    textureBytes: c.stats?.textureBytes ?? null,
    gpuPasses: vp?.gpuPasses?.() ?? null,
    renderControl,
    light,
    gpuShares: r.gpu,
    slices: r.slices,
    memory: (c.memory?.rows ?? []).map((x) => [x.id, x.bytes === null ? null : Math.round(x.bytes / 2 ** 20)]),
  };
}

async function cdpJsHeapMiB(cdpPage: CDPSession): Promise<number | null> {
  const res = (await cdpPage.send('Performance.getMetrics').catch(() => null)) as { metrics?: Array<{ name: string; value: number }> } | null;
  const bytes = res?.metrics?.find((m) => m.name === 'JSHeapUsedSize')?.value;
  return typeof bytes === 'number' && Number.isFinite(bytes) ? r2(bytes / 2 ** 20) : null;
}

function startFrameCollector(): boolean {
  type Frame = { start: number; ms: number; spans: Array<{ name: string; category: string; selfMs: number; ms: number }> };
  type ReadResult = { seq: unknown; threads: Record<'page' | 'sim' | 'jobs', Frame[]> };
  type Hook = { readFrames?: (after?: unknown) => ReadResult; read: (after?: unknown) => ReadResult };
  const g = globalThis as unknown as {
    __tlProfiler?: Hook;
    __tlLoopCollector?: {
      page: unknown[];
      sim: unknown[];
      jobs: unknown[];
      cursor: unknown;
      timer: ReturnType<typeof setInterval>;
      drain: () => void;
    };
  };
  const hook = g.__tlProfiler;
  if (hook === undefined) return false;
  const readFn = hook.readFrames ?? hook.read;
  const init = readFn();
  const state = {
    page: [] as unknown[],
    sim: [] as unknown[],
    jobs: [] as unknown[],
    cursor: init.seq,
    timer: undefined as unknown as ReturnType<typeof setInterval>,
    drain: (): void => {
      const r = readFn(state.cursor);
      state.cursor = r.seq;
      const push = (dst: unknown[], frames: Frame[]): void => {
        for (let i = 0; i < frames.length; i++) {
          const f = frames[i]!;
          let submit = 0;
          const spans: Array<[string, number]> = [];
          for (let j = 0; j < f.spans.length; j++) {
            const s = f.spans[j]!;
            if (s.name === 'draw submit') submit += s.ms;
            spans.push([`${s.category} / ${s.name}`, Math.round(s.selfMs * 1000) / 1000]);
          }
          dst.push([f.start, Math.round(f.ms * 1000) / 1000, spans, Math.round(submit * 1000) / 1000]);
        }
      };
      push(state.page, r.threads.page);
      push(state.sim, r.threads.sim);
      push(state.jobs, r.threads.jobs);
    },
  };
  state.timer = setInterval(state.drain, 1500);
  g.__tlLoopCollector = state;
  return true;
}

function stopFrameCollectorJson(): string {
  const g = globalThis as unknown as {
    __tlLoopCollector?: {
      page: unknown[];
      sim: unknown[];
      jobs: unknown[];
      timer: ReturnType<typeof setInterval>;
      drain: () => void;
    };
  };
  const state = g.__tlLoopCollector;
  if (state === undefined) return '{"page":[],"sim":[],"jobs":[]}';
  clearInterval(state.timer);
  state.drain();
  const out = JSON.stringify({ page: state.page, sim: state.sim, jobs: state.jobs });
  delete g.__tlLoopCollector;
  return out;
}

function shadowMapsNow(): unknown {
  const d = (globalThis as { __tlVoxelPlay?: { adapterDiagnostics(): { shadowMaps?: object; lod?: { instances?: { sets?: { casters?: unknown } } } } | null } }).__tlVoxelPlay?.adapterDiagnostics();
  return d?.shadowMaps === undefined ? null : { ...d.shadowMaps, setCasters: d.lod?.instances?.sets?.casters ?? null };
}

async function settle(f: () => Promise<Frame>, limitMs: number): Promise<SettleResult> {
  const t0 = Date.now();
  let key = '';
  let since = Date.now();
  let firstVoxelsMs: number | null = null;
  let finalChunks = 0;
  let finalFarNodes = 0;
  while (Date.now() - t0 < limitMs) {
    const snap = await (await f()).evaluate((w) => {
      const s = (globalThis as unknown as { __tlVoxelPlay?: { stats(): { worlds: Record<string, { chunks: number; far: { nodes: number } }> } } }).__tlVoxelPlay?.stats().worlds[w];
      return s === undefined ? null : { chunks: s.chunks, farNodes: s.far.nodes };
    }, WORLD).catch(() => null);
    const k = snap === null ? '' : `${snap.chunks}/${snap.farNodes}`;
    if (snap !== null) {
      finalChunks = snap.chunks;
      finalFarNodes = snap.farNodes;
      if (firstVoxelsMs === null && (snap.chunks > 0 || snap.farNodes > 0)) firstVoxelsMs = Date.now() - t0;
    }
    if (k !== key || k === '') [key, since] = [k, Date.now()];
    else if (Date.now() - since > 4000) {
      return { firstVoxelsMs, lastChangeMs: since - t0, settledMs: Date.now() - t0, finalChunks, finalFarNodes };
    }
    await new Promise((ok) => setTimeout(ok, 250));
  }
  return { firstVoxelsMs, lastChangeMs: key === '' ? null : since - t0, settledMs: -1, finalChunks, finalFarNodes };
}

function parseCsvRows(text: string): Array<Record<string, string>> {
  const lines = text.trim().split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length < 2) return [];
  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const header = splitLine(lines[0]!);
  return lines.slice(1).map((line) => {
    const cols = splitLine(line);
    const row: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) row[header[i]!] = cols[i] ?? '';
    return row;
  });
}

function numOrNull(v: string | undefined): number | null {
  if (v === undefined || v === '' || v === '[NULL]' || v === 'null') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseFlushRows(rows: Array<Record<string, string>>): DawnFlushRow[] {
  return rows.map((r) => ({
    seconds: numOrNull(r['seconds']) ?? 0,
    flushMs: numOrNull(r['flush_ms']) ?? 0,
    cpuMs: numOrNull(r['cpu_ms']) ?? 0,
    drawMs: numOrNull(r['draw_ms']),
    scope: r['longest_dawn_scope'] === '[NULL]' ? '' : (r['longest_dawn_scope'] ?? ''),
    scopeMs: numOrNull(r['scope_ms']),
  }));
}

function resolveTraceProcessor(): string {
  const explicit = opt('trace-processor', '');
  if (explicit !== '') return explicit;
  const local = join(homedir(), '.local', 'bin', 'trace_processor');
  if (existsSync(local)) return local;
  return 'trace_processor';
}

function runSqlFileOrText(tp: string, traceFile: string, sqlArg: { file?: string; sql?: string }): Array<Record<string, string>> {
  const args = ['--quiet', '--no-ftrace-raw', 'query', '--no-agent', '--format', 'csv'];
  if (sqlArg.file !== undefined) args.push('-f', sqlArg.file, traceFile);
  else args.push(traceFile, sqlArg.sql ?? '');
  const res = spawnSync(tp, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error(`trace_processor failed (${res.status}): ${(res.stderr || res.stdout).slice(0, 500)}`);
  }
  return parseCsvRows(res.stdout);
}

function analyzeTrace(tp: string, repo: string, traceFile: string, capMs: number): RouteTraceSummary {
  const webgpuRows = parseFlushRows(runSqlFileOrText(tp, traceFile, { file: join(repo, 'tools', 'perf', 'webgpu-flushes.sql') }));
  const over16Rows = parseFlushRows(runSqlFileOrText(tp, traceFile, { sql: flushesOverSql(16_000_000) }));
  const overCapRows = capMs > 16 ? parseFlushRows(runSqlFileOrText(tp, traceFile, { sql: flushesOverSql(capMs * 1_000_000) })) : over16Rows;
  const compileRows = runSqlFileOrText(tp, traceFile, { sql: DAWN_COMPILE_SQL });
  const gcRows = runSqlFileOrText(tp, traceFile, { file: join(repo, 'tools', 'perf', 'gc-hitches.sql') });
  const c0 = compileRows[0];
  const g0 = gcRows[0];
  return {
    webgpuWorstAndOver100: webgpuRows,
    flushesOver16Ms: over16Rows.slice(0, 25),
    flushesOver16Count: over16Rows.length,
    flushesOverCapCount: overCapRows.length,
    worstFlushMs: webgpuRows[0]?.flushMs ?? over16Rows[0]?.flushMs ?? 0,
    dawnCompile: {
      count: numOrNull(c0?.['compile_count']) ?? 0,
      maxMs: numOrNull(c0?.['max_ms']) ?? 0,
      totalMs: numOrNull(c0?.['total_ms']) ?? 0,
    },
    gc: {
      totalCount: numOrNull(g0?.['total_count']) ?? 0,
      over4MsCount: numOrNull(g0?.['over_4ms_count']) ?? 0,
      totalMs: numOrNull(g0?.['total_ms']) ?? 0,
      maxMs: numOrNull(g0?.['max_ms']) ?? 0,
      mainOver4MsCount: numOrNull(g0?.['main_over_4ms_count']) ?? 0,
      mainMaxMs: numOrNull(g0?.['main_max_ms']) ?? 0,
      mainTotalMs: numOrNull(g0?.['main_total_ms']) ?? 0,
      topPauses: gcRows.slice(0, 20).map((r) => ({
        seconds: numOrNull(r['seconds']) ?? 0,
        thread: r['thread_name'] ?? '',
        name: r['gc_name'] ?? '',
        durMs: numOrNull(r['dur_ms']) ?? 0,
        cpuMs: numOrNull(r['cpu_ms']) ?? 0,
      })),
    },
  };
}

async function stopTraceToFile(cdpBrowser: CDPSession, outFile: string): Promise<void> {
  let streamHandle: string | null = null;
  let resolveDone: (() => void) | null = null;
  const done = new Promise<void>((ok) => { resolveDone = ok; });
  const onComplete = (ev: { stream?: string }): void => {
    streamHandle = ev.stream ?? null;
    resolveDone?.();
  };
  cdpBrowser.on('Tracing.tracingComplete', onComplete as never);
  await cdpBrowser.send('Tracing.end');
  await done;
  cdpBrowser.off('Tracing.tracingComplete', onComplete as never);
  if (streamHandle === null) throw new Error('Tracing.tracingComplete returned no stream handle');
  const fd = openSync(outFile, 'w');
  try {
    for (;;) {
      const chunk = (await cdpBrowser.send('IO.read', { handle: streamHandle, size: 4 * 1024 * 1024 })) as { data: string; eof: boolean; base64Encoded?: boolean };
      if (chunk.data.length > 0) writeSync(fd, chunk.base64Encoded === true ? Buffer.from(chunk.data, 'base64') : Buffer.from(chunk.data, 'utf8'));
      if (chunk.eof) break;
    }
  } finally {
    closeSync(fd);
    await cdpBrowser.send('IO.close', { handle: streamHandle }).catch(() => undefined);
  }
}

async function takeShot(pg: Page, shotsDir: string, name: string): Promise<string> {
  mkdirSync(shotsDir, { recursive: true });
  const file = join(shotsDir, `${name}.png`);
  await pg.screenshot({ path: file });
  return file;
}

async function runRoute(o: {
  pg: Page;
  cdpBrowser: CDPSession;
  cdpPage: CDPSession;
  name: string;
  route: RouteDef;
  capMs: number;
  edgeSkipS: number;
  edgeSeconds: number;
  shotsDir: string;
  outDir: string;
  trace: boolean;
  keepTraces: boolean;
  profile: boolean;
  midShots: boolean;
  tp: string;
  repo: string;
  mapOf: (url: string) => SourceMapIndex | null;
}): Promise<RouteResult> {
  const { pg, cdpBrowser, cdpPage, name, route, capMs } = o;
  const f = pg.mainFrame();
  await exportDebug(pg, `go-${name}`);
  const routeSettle = await settle(() => Promise.resolve(f), 90_000);
  await new Promise((ok) => setTimeout(ok, 2000));

  const sliceSkipS = name === 'edge-walk' ? Math.max(0, o.edgeSkipS) : 0;
  const sliceSeconds = name === 'edge-walk' ? Math.min(route.seconds - sliceSkipS, o.edgeSeconds) : route.seconds;
  if (sliceSeconds <= 0) throw new Error(`invalid sliceSeconds for ${name}: route=${route.seconds}, skip=${sliceSkipS}`);

  // Start walking before tracing so debug-console DOM toggles stay outside the measured window.
  await exportDebug(pg, name);
  if (sliceSkipS > 0) {
    say(`  ${name}: advancing ${sliceSkipS}s before cold-arrival capture`);
    await new Promise((ok) => setTimeout(ok, sliceSkipS * 1000));
  }

  const shots: string[] = [];
  shots.push(await takeShot(pg, o.shotsDir, `${name}-start`));
  const before = await f.evaluate(countsNow).catch(() => null);
  const shadowBefore = await f.evaluate(shadowMapsNow).catch(() => null);
  const memBefore = await processMemory(cdpBrowser);
  const heapStart = await cdpJsHeapMiB(cdpPage);
  let heapPeak: number | null = heapStart;
  let heapEnd: number | null = heapStart;
  const updateHeap = (v: number | null): void => {
    if (v === null) return;
    heapEnd = v;
    heapPeak = heapPeak === null ? v : Math.max(heapPeak, v);
  };

  if (o.trace) {
    await cdpBrowser.send('Tracing.start', {
      transferMode: 'ReturnAsStream',
      traceConfig: { recordMode: 'recordUntilFull', includedCategories: TRACE_CATEGORIES },
    });
    // Let Chromium's one-time tracing startup settle before recording frames and CPU samples.
    await new Promise((ok) => setTimeout(ok, 500));
  }

  await f.evaluate(startFrameCollector);
  const counts: unknown[] = [];
  const marks = o.midShots ? (DEFAULT_SHOT_MARKS[name] ?? []).filter((s) => s > 0 && s < sliceSeconds) : [];
  const during = async (): Promise<void> => {
    const midShots = Promise.all(
      marks.map((sec) => new Promise((ok) => setTimeout(ok, sec * 1000)).then(async () => {
        shots.push(await takeShot(pg, o.shotsDir, `${name}-${sec}s`));
      })),
    );
    const end = Date.now() + sliceSeconds * 1000;
    while (Date.now() < end) {
      await new Promise((ok) => setTimeout(ok, Math.min(2000, Math.max(50, end - Date.now()))));
      updateHeap(await cdpJsHeapMiB(cdpPage));
    }
    await midShots;
  };

  let cpu: Record<string, unknown> | null = null;
  if (o.profile) {
    const raw = await profiledWindow(cdpPage, f, 250, during);
    const w = { ...raw, samples: mappedSamples(raw.profile, o.mapOf) };
    cpu = walkSplit(w, capMs + 6);
  } else {
    await during();
  }

  const collected = JSON.parse(await f.evaluate(stopFrameCollectorJson)) as {
    page: SpanFrame[];
    sim: SpanFrame[];
    jobs: SpanFrame[];
  };

  let traceSummary: RouteTraceSummary | null = null;
  if (o.trace) {
    const traceFile = join(o.outDir, `trace-${name}.json`);
    await stopTraceToFile(cdpBrowser, traceFile);
    traceSummary = analyzeTrace(o.tp, o.repo, traceFile, capMs);
    if (!o.keepTraces && existsSync(traceFile)) unlinkSync(traceFile);
  }

  shots.push(await takeShot(pg, o.shotsDir, `${name}-end`));
  const after = await f.evaluate(countsNow).catch(() => null);
  const shadowAfter = await f.evaluate(shadowMapsNow).catch(() => null);
  const memAfter = await processMemory(cdpBrowser);
  updateHeap(await cdpJsHeapMiB(cdpPage));
  const programsAfterReady = await f.evaluate(() => (globalThis as { __tlVoxelPlay?: { adapterDiagnostics(): { programsAfterReady?: unknown } | null } }).__tlVoxelPlay?.adapterDiagnostics()?.programsAfterReady ?? null).catch(() => null);
  const warm = await f.evaluate(() => {
    const a = (globalThis as { __tlVoxelPlay?: { adapterDiagnostics(): { warm?: unknown; precompile?: unknown } | null } }).__tlVoxelPlay?.adapterDiagnostics();
    return a === undefined || a === null ? null : { ...(a.warm ?? {}), precompile: a.precompile ?? null };
  }).catch(() => null);

  return {
    route: name,
    settledMs: routeSettle.settledMs,
    settleLastChangeMs: routeSettle.lastChangeMs,
    sliceSkipS,
    sliceSeconds,
    shots: shots.map((p) => basename(p)),
    jsHeapMiB: { start: heapStart, peak: heapPeak, end: heapEnd },
    processMemory: { before: memBefore, after: memAfter },
    engineGpuMiB: { before: engineGpuOf(before, shadowBefore), after: engineGpuOf(after, shadowAfter) },
    frames: frameReport(collected.page, collected.sim, collected.jobs, capMs, 6),
    cpu,
    trace: traceSummary,
    before,
    after,
    counts,
    shadowMaps: { before: shadowBefore, after: shadowAfter },
    programsAfterReady,
    warm,
  };
}

function engineGpuOf(counts: Record<string, unknown> | null, shadowMaps: unknown): EngineGpuMiB {
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const farBytes = num((counts?.['voxels'] as { farGpuBytes?: unknown } | null | undefined)?.farGpuBytes);
  const cr = counts?.['copyRows'] as { bytes?: unknown; poolBytes?: unknown } | null | undefined;
  const copyBytes = num(cr?.bytes) !== null || num(cr?.poolBytes) !== null ? (num(cr?.bytes) ?? 0) + (num(cr?.poolBytes) ?? 0) : null;
  const shadowBytes = num((shadowMaps as { bytes?: unknown } | null | undefined)?.bytes);
  const textureBytes = num(counts?.['textureBytes']);
  const parts = [farBytes, copyBytes, shadowBytes, textureBytes].filter((x): x is number => x !== null);
  const toMiB = (b: number | null): number | null => (b === null ? null : r2(b / 2 ** 20));
  return {
    farGpuMiB: toMiB(farBytes),
    copyRowsMiB: toMiB(copyBytes),
    shadowMapsMiB: toMiB(shadowBytes),
    textureMiB: toMiB(textureBytes),
    totalMiB: parts.length > 0 ? toMiB(parts.reduce((a, b) => a + b, 0)) : null,
  };
}

function totalGpuMs(counts: Record<string, unknown> | null): number | null {
  const gp = counts?.['gpuPasses'] as { renderMs?: unknown; computeMs?: unknown } | null | undefined;
  if (gp == null || typeof gp.renderMs !== 'number' || !Number.isFinite(gp.renderMs)) return null;
  const c = typeof gp.computeMs === 'number' && Number.isFinite(gp.computeMs) ? gp.computeMs : 0;
  return r2(gp.renderMs + c);
}

function scaleOf(counts: Record<string, unknown> | null): number | null {
  const rc = counts?.['renderControl'] as { render?: { renderScale?: unknown } | null } | null | undefined;
  const v = rc?.render?.renderScale;
  return typeof v === 'number' && Number.isFinite(v) ? r2(v) : null;
}

async function runGpuMeasure(pg: Page): Promise<unknown> {
  const f = pg.mainFrame();
  say('running in-page GPU pass breakdown (--gpu-measure, repeats=3)');
  const started = await f.evaluate(() => {
    const p = (globalThis as unknown as { __tlProfiler?: { gpu?: { start(o?: { repeats?: number }): unknown } } }).__tlProfiler;
    if (p?.gpu === undefined) return { state: 'unavailable', reason: 'no __tlProfiler.gpu hook on page' };
    return p.gpu.start({ repeats: 3 });
  }).catch((e) => ({ state: 'unavailable', reason: String(e) }));
  const initState = (started as { state?: string }).state;
  if (initState === 'unavailable' || initState === 'failed' || initState === 'done') return started;
  const deadline = Date.now() + 240_000;
  let lastDoing = '';
  while (Date.now() < deadline) {
    await new Promise((ok) => setTimeout(ok, 1000));
    const st = await f.evaluate(() => {
      const p = (globalThis as unknown as { __tlProfiler?: { gpu?: { state(): unknown } } }).__tlProfiler;
      return p?.gpu?.state() ?? { state: 'unavailable', reason: 'hook vanished' };
    }).catch((e) => ({ state: 'failed', error: String(e) }));
    const s = st as { state?: string; step?: number; steps?: number; doing?: string };
    if (s.state === 'done' || s.state === 'failed' || s.state === 'unavailable') return st;
    if (s.doing && s.doing !== lastDoing) {
      lastDoing = s.doing;
      say(`  gpu-measure ${s.step ?? '?'}/${s.steps ?? '?'}: ${s.doing}`);
    }
  }
  await f.evaluate(() => (globalThis as unknown as { __tlProfiler?: { gpu?: { cancel(): void } } }).__tlProfiler?.gpu?.cancel()).catch(() => undefined);
  return { state: 'failed', error: 'timed out after 240s' };
}

function formatSummaryMarkdown(summary: {
  tag: string;
  at: string;
  quality: string;
  capHz: number;
  capMs: number;
  boundMs: number;
  headed: boolean;
  pageFlags: string;
  renderer: string | null;
  adapter: unknown;
  errors: string[];
  startup: StartupReport | null;
  gpuMeasure: unknown;
  routes: RouteResult[];
}): string {
  const lines: string[] = [];
  lines.push(`# perf-loop summary — \`${summary.tag}\``);
  lines.push('');
  lines.push(`- At: ${summary.at}`);
  lines.push(`- Mode: \`${summary.headed ? 'headed (xvfb)' : 'headless'}\`, quality \`${summary.quality}\`, cap \`${summary.capHz} Hz\` (\`${summary.capMs.toFixed(2)} ms\`, hitch bound \`${summary.boundMs.toFixed(2)} ms\`), flags \`${summary.pageFlags || '(none)'}\``);
  lines.push(`- Renderer: \`${summary.renderer ?? 'unknown'}\``);
  lines.push(`- Adapter: \`${JSON.stringify(summary.adapter)}\``);
  lines.push(`- Errors: **${summary.errors.length}**`);
  lines.push('');

  if (summary.startup !== null) {
    const st = summary.startup;
    const t = st.startTimings;
    const gp = st.gpuPasses;
    const gSum = gp === null ? 'n/a' : `${r2(gp.renderMs + (gp.computeMs ?? 0))} ms (render ${r2(gp.renderMs)}, compute ${r2(gp.computeMs ?? 0)})`;
    const rc = st.renderControl as { render?: { renderScale?: number; dynamicResolution?: boolean; internal?: unknown } | null; quality?: { level?: string; tier?: string } | null } | null;
    const warm = st.warm as { setsShown?: { count?: number; meanMs?: number; maxMs?: number }; precompile?: { runs?: number; groups?: number; shadowMs?: number; lastMs?: number } } | null;
    lines.push('## Scene initialization');
    lines.push(`- canvasMs: **${st.canvasMs}** | firstFrameMs: **${t?.firstFrameMs ?? 'n/a'}** (draws: ${t?.firstFrameDraws ?? 'n/a'}) | firstVoxelsMs: **${st.firstVoxelsMs ?? 'n/a'}** | lastChangeMs: **${st.lastChangeMs ?? 'n/a'}** | settledMs: **${st.settledMs}** (navToSettledMs: ${st.navToSettledMs}, chunks=${st.finalChunks}, farNodes=${st.finalFarNodes})`);
    if (st.navTiming !== null) {
      lines.push(`- navTiming: responseEnd=${st.navTiming.responseEnd}ms, domInteractive=${st.navTiming.domInteractive}ms, domContentLoaded=${st.navTiming.domContentLoadedEventEnd}ms, loadEventEnd=${st.navTiming.loadEventEnd}ms`);
    }
    if (t?.afterFirstFrame !== undefined) {
      const af = t.afterFirstFrame;
      lines.push(`- afterFirstFrame (10s): frames=${af.frames}, over50=${af.over50}, over100=${af.over100}, over250=${af.over250}`);
    }
    if (t?.counts && Object.keys(t.counts).length > 0) {
      lines.push(`- counts: ${Object.entries(t.counts).map(([k, v]) => `${k}=${v}`).join(', ')}`);
    }
    if (t !== null) {
      for (const s of t.stages) {
        const dur = s.endMs === null ? 'open' : `${r2(s.endMs - s.startMs)} ms`;
        lines.push(`  - \`${s.name}\`: ${s.startMs} → ${s.endMs ?? '...'} (${dur})${s.note ? ` [${s.note}]` : ''}`);
      }
    }
    lines.push(`- setsShown: count=${warm?.setsShown?.count ?? 'n/a'}, mean=${warm?.setsShown?.meanMs ?? 'n/a'} ms, max=${warm?.setsShown?.maxMs ?? 'n/a'} ms | precompile: runs=${warm?.precompile?.runs ?? 'n/a'}, groups=${warm?.precompile?.groups ?? 'n/a'}, shadowMs=${warm?.precompile?.shadowMs ?? 'n/a'} ms`);
    lines.push(`- renderControl: level=${rc?.quality?.level ?? 'n/a'}, tier=${rc?.quality?.tier ?? 'n/a'}, scale=${rc?.render?.renderScale ?? 'n/a'}, dynRes=${rc?.render?.dynamicResolution ?? 'n/a'} | gpuPasses: ${gSum}`);
    lines.push('');
  }

  if (summary.gpuMeasure !== null) {
    const gm = summary.gpuMeasure as { state?: string; reason?: string; error?: string; result?: { frameMs?: number | null; noise?: { medianMs: number; spreadMs: number }; resolutionMs?: number; ballast?: { n: number; frameMs: number; msPerUnit: number | null }; categories?: Array<{ category: string; ms: number | null; medianMs: number; spreadMs: number; belowResolution: boolean; lowerBound: boolean }> } };
    lines.push('## GPU pass breakdown');
    if (gm.state === 'done' && gm.result !== undefined) {
      const r = gm.result;
      lines.push(`- frameMs (intercept): **${r.frameMs ?? 'n/a'}** ms | ballast: n=${r.ballast?.n ?? 'n/a'}, frame=${r.ballast?.frameMs ?? 'n/a'} ms | noise: med=${r.noise?.medianMs ?? 'n/a'} ms, spread=${r.noise?.spreadMs ?? 'n/a'} ms | resolution: ${r.resolutionMs ?? 'n/a'} ms`);
      for (const c of r.categories ?? []) {
        const val = c.belowResolution ? `below resolution (med ${c.medianMs}, spread ${c.spreadMs})` : `${c.lowerBound ? '>=' : ''}${c.ms} ms (spread ${c.spreadMs})`;
        lines.push(`  - \`${c.category}\`: ${val}`);
      }
    } else {
      lines.push(`- state: \`${gm.state ?? 'unknown'}\` (${gm.reason ?? gm.error ?? ''})`);
    }
    lines.push('');
  }

  lines.push('| Route | p50 | p90 | p95 | p99 | Max | Over | capOver (stat/oth) | ownMean | staticMs | gpuMs | scale | Flush>16/>cap (max) | MainGC>4 (max/tot) | Heap s/p/e MiB | gpuMiB b→a |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---|---|---|---:|');
  for (const r of summary.routes) {
    const f = r.frames as {
      interval: { p50: number; p90: number; p95: number; p99: number; max: number };
      intervalsOver: number;
      capOver: { frames: number; staticFrames: number; otherFrames: number };
      pageOwn: { mean: number };
      staticMap: { frames: number; mapMean: number };
    };
    const gpuMs = totalGpuMs(r.after) ?? totalGpuMs(r.before);
    const scale = scaleOf(r.after) ?? scaleOf(r.before);
    const fl = r.trace ? `${r.trace.flushesOver16Count}/${r.trace.flushesOverCapCount} (${r.trace.worstFlushMs.toFixed(1)})` : 'n/a';
    const gc = r.trace ? `${r.trace.gc.mainOver4MsCount} (${r.trace.gc.mainMaxMs.toFixed(1)}/${r.trace.gc.mainTotalMs.toFixed(1)})` : 'n/a';
    const h = `${r.jsHeapMiB.start ?? '-'}/${r.jsHeapMiB.peak ?? '-'}/${r.jsHeapMiB.end ?? '-'}`;
    const gm = `${r.processMemory.before.gpuMiB ?? '-'}→${r.processMemory.after.gpuMiB ?? '-'}`;
    lines.push(`| ${r.route} | ${f.interval.p50} | ${f.interval.p90} | ${f.interval.p95} | ${f.interval.p99} | ${f.interval.max} | ${f.intervalsOver} | ${f.capOver.frames} (${f.capOver.staticFrames}/${f.capOver.otherFrames}) | ${f.pageOwn.mean} | ${f.staticMap.mapMean} (${f.staticMap.frames}) | ${gpuMs ?? '-'} | ${scale ?? '-'} | ${fl} | ${gc} | ${h} | ${gm} |`);
  }
  lines.push('');

  const worstAll = summary.routes
    .flatMap((r) => ((r.frames['worst20'] as Array<{ at: number; ownMs: number; gapMs: number; spans: Array<[string, number]> }> | undefined) ?? []).map((w) => ({ route: r.route, ...w })))
    .sort((a, b) => Math.max(b.gapMs, b.ownMs) - Math.max(a.gapMs, a.ownMs))
    .slice(0, 20);
  lines.push('## Worst 20 frames across all routes');
  for (const w of worstAll) {
    const sp = w.spans.slice(0, 4).map(([k, v]) => `${k}=${v}`).join(', ');
    lines.push(`- ${w.route} @ ${w.at} ms: gap=${w.gapMs} ms own=${w.ownMs} ms (${sp})`);
  }
  lines.push('');

  for (const r of summary.routes) {
    if (r.cpu === null) continue;
    const steady = (r.cpu['steadyInclusiveTop'] as Array<[string, number]> | undefined) ?? [];
    const hitch = (r.cpu['hitchOnly'] as { count: number; totalByCategory: Record<string, number>; selfTop: Array<[string, number]> } | undefined);
    const eg = r.engineGpuMiB;
    lines.push(`## Route \`${r.route}\` (engine GPU MiB: ${eg.before.totalMiB ?? '-'} → ${eg.after.totalMiB ?? '-'} [far ${eg.after.farGpuMiB ?? '-'}, copy ${eg.after.copyRowsMiB ?? '-'}, shadow ${eg.after.shadowMapsMiB ?? '-'}, tex ${eg.after.textureMiB ?? '-'}])`);
    lines.push('- Steady top inclusive (`ms/f`): ' + steady.slice(0, 10).map(([k, v]) => `\`${k}\` ${v}`).join('; '));
    if (hitch !== undefined) {
      lines.push(`- Hitch-only (${hitch.count} frames): ` + hitch.selfTop.slice(0, 8).map(([k, v]) => `\`${k}\` ${v}`).join('; '));
    }
    if (r.trace && r.trace.flushesOver16Ms.length > 0) {
      lines.push('- Dawn flushes >16 ms: ' + r.trace.flushesOver16Ms.slice(0, 5).map((x) => `${x.flushMs}ms@${x.seconds}s(${x.scope}:${x.scopeMs ?? '-'})`).join('; '));
    }
    lines.push('');
  }
  if (summary.errors.length > 0) {
    lines.push('## Errors');
    for (const e of summary.errors) lines.push(`- ${e}`);
  }
  return `${lines.join('\n')}\n`;
}

async function runSuite(): Promise<void> {
  const repo = resolve(process.env['TL_VOXEL_BENCH_REPO'] ?? process.cwd());
  const dir = resolve(opt('dir', ''));
  if (opt('dir', '') === '' || !existsSync(join(dir, 'manifest.json'))) throw new Error(`--dir missing or lacks manifest.json: ${dir}`);
  const quality = opt('quality', 'low');
  const capHz = Number(opt('cap', '60'));
  if (!Number.isFinite(capHz) || capHz <= 0) throw new Error(`invalid --cap: ${opt('cap', '')}`);
  const capMs = 1000 / capHz;
  const tag = opt('tag', new Date().toISOString().slice(0, 16).replace(/[:T]/g, ''));
  const outDir = resolve(opt('out-dir', join(homedir(), 'perf-loop', 'runs', tag)));
  const shotsDir = join(outDir, 'shots');
  mkdirSync(outDir, { recursive: true });
  mkdirSync(shotsDir, { recursive: true });

  const defaultRoutesPath = join(homedir(), 'perf-loop', 'routes.json');
  const fallbackRoutesPath = join(homedir(), '.cache', 'thirdlight-voxel-bench', 'perf-hitches', 'routes.json');
  const routesFile = opt('routes-file', existsSync(defaultRoutesPath) ? defaultRoutesPath : fallbackRoutesPath);
  const { routes: routeDefs } = JSON.parse(readFileSync(routesFile, 'utf8')) as { routes: Record<string, RouteDef> };
  const routeNames = opt('routes', DEFAULT_ROUTES).split(',').map((s) => s.trim()).filter((s) => s !== '');
  const rawFlags = opt('page-flags', '');
  const pageFlags = !/(?:^|&)frameRateCap=/.test(rawFlags) ? [rawFlags, `frameRateCap=${capHz}`].filter((x) => x !== '').join('&') : rawFlags;
  const headed = argv.includes('--headed');
  const doGpuMeasure = argv.includes('--gpu-measure');
  const trace = !argv.includes('--no-trace');
  const keepTraces = argv.includes('--keep-traces');
  const profile = !argv.includes('--no-profile');
  const midShots = argv.includes('--mid-shots');
  const edgeSkipS = Number(opt('edge-skip', '55'));
  const edgeSeconds = Number(opt('edge-seconds', '85'));
  const tp = resolveTraceProcessor();
  if (trace && tp.includes('/') && !existsSync(tp)) throw new Error(`trace_processor not found at ${tp}`);

  const maps = new Map<string, SourceMapIndex | null>();
  const mapOf = (url: string): SourceMapIndex | null => {
    const rel = /\/(js\/[\w.-]+\.js)(\?|$)/.exec(url)?.[1];
    if (rel === undefined) return null;
    if (!maps.has(rel)) maps.set(rel, existsSync(join(dir, `${rel}.map`)) ? sourceMapIndex(join(dir, `${rel}.map`)) : null);
    return maps.get(rel) ?? null;
  };

  const browser = await launchGpuBrowser({ vsync: true, headed });
  const site = await serveStatic(dir);
  const errors: string[] = [];
  const results: RouteResult[] = [];
  let renderer: string | null = null;
  let adapter: unknown = null;
  let startup: StartupReport | null = null;
  let gpuMeasure: unknown = null;
  let fatal: string | undefined;

  try {
    const cdpBrowser = await browser.newBrowserCDPSession();
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const pg = await context.newPage();
    pg.on('pageerror', (e) => void (errors.length < 50 && errors.push(`pageerror ${(e.stack ?? e.message).slice(0, 700)}`)));
    pg.on('console', (m) => void (m.type() === 'error' && errors.length < 50 && errors.push(`console ${m.location().url.slice(-60)}:${m.location().lineNumber}:${m.location().columnNumber} ${m.text().slice(0, 400)}`)));

    const tNav = Date.now();
    await pg.goto(`${site.url}?renderer=webgpu&quality=${quality}${pageFlags === '' ? '' : `&${pageFlags}`}`);
    await pg.locator('canvas#game').waitFor({ timeout: 60_000 });
    const canvasMs = Date.now() - tNav;
    const initSettle = await settle(() => Promise.resolve(pg.mainFrame()), 240_000);
    const navToSettledMs = Date.now() - tNav;
    const initCounts = await pg.mainFrame().evaluate(countsNow).catch(() => null);
    const initSnap = await pg.mainFrame().evaluate(() => {
      const w = globalThis as unknown as {
        __tlStartTimings?: () => StartTimingsSnapshot;
        __tlVoxelPlay?: { adapterDiagnostics(): { warm?: unknown; precompile?: unknown; programsAfterReady?: unknown; models?: unknown } | null };
      };
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      const ad = w.__tlVoxelPlay?.adapterDiagnostics() ?? null;
      return {
        navTiming: nav === undefined ? null : {
          responseEnd: Math.round(nav.responseEnd),
          domInteractive: Math.round(nav.domInteractive),
          domContentLoadedEventEnd: Math.round(nav.domContentLoadedEventEnd),
          loadEventEnd: Math.round(nav.loadEventEnd),
        },
        startTimings: w.__tlStartTimings?.() ?? null,
        warm: ad === null ? null : { ...(ad.warm ?? {}), precompile: ad.precompile ?? null },
        programsAfterReady: ad?.programsAfterReady ?? null,
        models: ad?.models ?? null,
      };
    }).catch(() => null);
    startup = {
      canvasMs,
      firstVoxelsMs: initSettle.firstVoxelsMs,
      lastChangeMs: initSettle.lastChangeMs,
      settledMs: initSettle.settledMs,
      navToSettledMs,
      finalChunks: initSettle.finalChunks,
      finalFarNodes: initSettle.finalFarNodes,
      navTiming: initSnap?.navTiming ?? null,
      startTimings: initSnap?.startTimings ?? null,
      warm: initSnap?.warm ?? null,
      programsAfterReady: initSnap?.programsAfterReady ?? null,
      models: initSnap?.models ?? null,
      gpuPasses: (initCounts?.['gpuPasses'] as StartupReport['gpuPasses']) ?? null,
      renderControl: initCounts?.['renderControl'] ?? null,
      light: initCounts?.['light'] ?? null,
    };
    say(`startup: canvas=${canvasMs}ms firstFrame=${startup.startTimings?.firstFrameMs ?? 'n/a'}ms firstVoxels=${initSettle.firstVoxelsMs ?? 'n/a'}ms lastChange=${initSettle.lastChangeMs ?? 'n/a'}ms settled=${initSettle.settledMs}ms navToSettled=${navToSettledMs}ms`);
    renderer = await pg.evaluate(() => {
      const c = document.querySelector('canvas');
      return c === null ? null : `${c.getAttribute('data-tl-renderer')}/${c.getAttribute('data-tl-renderer-state')}`;
    }).catch(() => null);
    adapter = await pg.evaluate(async () => {
      const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<{ info?: Record<string, unknown>; isFallbackAdapter?: boolean } | null> } }).gpu;
      if (gpu === undefined) return { error: 'no navigator.gpu' };
      const a = await gpu.requestAdapter();
      if (a === null) return { error: 'null adapter' };
      return { info: a.info ?? null, isFallbackAdapter: a.isFallbackAdapter ?? false };
    }).catch((e) => ({ error: String(e) }));
    const cdpPage = await context.newCDPSession(pg);
    await cdpPage.send('Performance.enable');

    if (doGpuMeasure) {
      await exportDebug(pg, 'go-town-walk');
      await settle(() => Promise.resolve(pg.mainFrame()), 90_000);
      await new Promise((ok) => setTimeout(ok, 2000));
      gpuMeasure = await runGpuMeasure(pg);
      await new Promise((ok) => setTimeout(ok, 2000));
    }

    for (const name of routeNames) {
      const def = routeDefs[name];
      if (def === undefined) throw new Error(`unknown route: ${name}`);
      say(`route ${name}`);
      const res = await runRoute({
        pg,
        cdpBrowser,
        cdpPage,
        name,
        route: def,
        capMs,
        edgeSkipS,
        edgeSeconds,
        shotsDir,
        outDir,
        trace,
        keepTraces,
        profile,
        midShots,
        tp,
        repo,
        mapOf,
      });
      results.push(res);
      const fr = res.frames as { interval: { p50: number; p99: number; max: number }; intervalsOver: number; pageOwn: { mean: number } };
      say(`  ${name}: p50=${fr.interval.p50} p99=${fr.interval.p99} max=${fr.interval.max} over=${fr.intervalsOver} ownMean=${fr.pageOwn.mean} flushes>16=${res.trace?.flushesOver16Count ?? 'n/a'} mainGc>4=${res.trace?.gc.mainOver4MsCount ?? 'n/a'} heap=${res.jsHeapMiB.start ?? '-'}/${res.jsHeapMiB.peak ?? '-'}/${res.jsHeapMiB.end ?? '-'}`);
    }
  } catch (e) {
    fatal = String(e instanceof Error ? (e.stack ?? e.message) : e).slice(0, 1500);
    console.error(fatal);
  } finally {
    await browser.close().catch(() => undefined);
    await site.close();
  }

  const summary = {
    bench: 'perf-loop',
    tag,
    at: new Date().toISOString(),
    uptimeDays: Number((uptime() / 86400).toFixed(2)),
    load: loadavg().map((x) => Number(x.toFixed(2))),
    dir,
    quality,
    capHz,
    capMs: r2(capMs),
    boundMs: r2(capMs + 6),
    headed,
    pageFlags,
    renderer,
    adapter,
    errors,
    startup,
    gpuMeasure,
    ...(fatal !== undefined ? { error: fatal } : {}),
    routes: results,
  };
  const jsonPath = join(outDir, 'summary.json');
  const mdPath = join(outDir, 'summary.md');
  writeFileSync(jsonPath, `${JSON.stringify(summary, null, 1)}\n`);
  const md = formatSummaryMarkdown(summary);
  writeFileSync(mdPath, md);
  process.stdout.write(`\n${md}`);
  say(`perf-loop wrote ${jsonPath} and ${mdPath}`);
  // Clean up any leftover temp trace on error only when not keeping traces.
  if (!keepTraces && fatal !== undefined) {
    for (const name of routeNames) rmSync(join(outDir, `trace-${name}.json`), { force: true });
  }
  process.exit(fatal === undefined ? 0 : 1);
}

if (sub === 'rebuild') {
  await rebuild();
} else if (sub === 'run') {
  await runSuite();
} else {
  console.error('usage: run.mjs perf-loop rebuild|run [options] (see perf-loop-cli.ts)');
  process.exit(2);
}
