/**
 * Pure source-map decoding, CPU profile splitting, and profiler frame aggregation
 * shared by the walk and perf-loop benchmark CLIs.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HITCH_CATEGORIES, inclusiveMs, selfMs, type CpuSample } from './cpu-profile';
import type { ProfiledWindow } from './cpu-profile-page';

/** A source map's segments by generated line: [column, source, source line, source column, name or -1], by column. */
export interface SourceMapIndex {
  readonly lines: Array<Int32Array>;
  readonly sources: string[];
  readonly names: string[];
  /** Each source's classes: [first line, last line, name] (0-based), from its own text. */
  readonly classes: Array<Array<readonly [number, number, string]>>;
}

const B64 = new Map([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i] as const));

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** Classes of a source text: `class Name … {` (exported, default, abstract) or `X = class … {`, to the line closing it at its indent. */
export function classSpans(text: string): Array<readonly [number, number, string]> {
  const out: Array<readonly [number, number, string]> = [];
  const lines = text.split('\n');
  let open: { indent: string; from: number; name: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (open !== null) {
      if (/^\s*};?\s*$/.test(line) && line.length - line.trimStart().length === open.indent.length) {
        out.push([open.from, i, open.name]);
        open = null;
      }
      continue;
    }
    const c = /^(\s*)(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:(?:var|let|const) (\w+) = class\b|class (\w+)\b).*{\s*$/.exec(line);
    if (c !== null) open = { indent: c[1]!, from: i, name: (c[2] ?? c[3])! };
  }
  return out;
}

/** A bundle's source map read once (VLQ mappings decoded; no dependency). */
export function sourceMapIndex(file: string): SourceMapIndex {
  const m = JSON.parse(readFileSync(file, 'utf8')) as { sources: string[]; names: string[]; mappings: string; sourcesContent?: Array<string | null> };
  const lines: Int32Array[] = [];
  let src = 0;
  let sl = 0;
  let sc = 0;
  let nm = 0;
  for (const lineText of m.mappings.split(';')) {
    const segs: number[] = [];
    let col = 0;
    for (const seg of lineText.split(',')) {
      if (seg === '') continue;
      const v: number[] = [];
      let shift = 0;
      let value = 0;
      for (const ch of seg) {
        const d = B64.get(ch)!;
        value += (d & 31) << shift;
        if (d & 32) shift += 5;
        else {
          v.push(value & 1 ? -(value >> 1) : value >> 1);
          value = 0;
          shift = 0;
        }
      }
      col += v[0]!;
      if (v.length >= 4) {
        src += v[1]!;
        sl += v[2]!;
        sc += v[3]!;
        if (v.length >= 5) nm += v[4]!;
        segs.push(col, src, sl, sc, v.length >= 5 ? nm : -1);
      }
    }
    lines.push(Int32Array.from(segs));
  }
  // Without source text embedded in the map, read from the checkout the export was built from.
  const repo = process.env['TL_VOXEL_BENCH_REPO'] ?? process.cwd();
  const textOf = (i: number): string => {
    const own = m.sourcesContent?.[i];
    if (typeof own === 'string') return own;
    const onDisk = join(repo, m.sources[i]!.replace(/^(\.\.\/)+/, ''));
    return existsSync(onDisk) ? readFileSync(onDisk, 'utf8') : '';
  };
  const classes = m.sources.map((_, i) => classSpans(textOf(i)));
  return { lines, sources: m.sources, names: m.names, classes };
}

/** A generated (line, column) (0-based) in the map's terms: `file Class.name`. */
export function mappedKey(ix: SourceMapIndex, line: number, column: number, fn: string): string | null {
  const segs = ix.lines[line];
  if (segs === undefined || segs.length === 0) return null;
  let lo = 0;
  let hi = segs.length / 5 - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid * 5]! <= column) [at, lo] = [mid, mid + 1];
    else hi = mid - 1;
  }
  if (at < 0) return null;
  const source = ix.sources[segs[at * 5 + 1]!] ?? '?';
  const srcLine = segs[at * 5 + 2]!;
  const nameIx = segs[at * 5 + 4]!;
  const file = source.replace(/^.*?node_modules\//, '').replace(/^.*?packages\/([^/]+)\/src\//, '$1/');
  const spans = ix.classes[segs[at * 5 + 1]!] ?? [];
  let cls: string | null = null;
  for (const [a, b, n] of spans) if (a <= srcLine && srcLine <= b) cls = n;
  // A minified name keeps its last part; the map's name at the function's start is the source's own.
  const own = nameIx >= 0 ? ix.names[nameIx]! : null;
  const short = fn.split('.').pop() ?? fn;
  const name = own !== null && /^[A-Za-z_$][\w$]*$/.test(own) && short.length <= 3 && own.length > short.length ? own : short === '' ? '(anonymous)' : short;
  return `${file} ${cls !== null && cls !== name ? `${cls}.${name}` : name}`;
}

/** The profile's samples with source-mapped bundle frames named by their original sources. */
export function mappedSamples(p: ProfiledWindow['profile'], mapOf: (url: string) => SourceMapIndex | null): CpuSample[] {
  const parent = new Map<number, number>();
  const byId = new Map(p.nodes.map((n) => [n.id, n] as const));
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const stacks = new Map<number, string[]>();
  const keyOf = (id: number): string => {
    const f = byId.get(id)!.callFrame as { functionName: string; url: string; lineNumber: number; columnNumber?: number };
    if (f.url === '') return f.functionName === '' ? '(anonymous)' : f.functionName.startsWith('(') ? f.functionName : `? ${f.functionName}`;
    const ix = mapOf(f.url);
    const name = f.functionName === '' ? '(anonymous)' : f.functionName;
    if (ix === null) return `${f.url.split('/').pop() ?? f.url} ${name}`;
    return mappedKey(ix, f.lineNumber, f.columnNumber ?? 0, name) ?? `? ${name}`;
  };
  const stackOf = (id: number): string[] => {
    const known = stacks.get(id);
    if (known !== undefined) return known;
    const up = parent.get(id);
    const s = up === undefined ? [] : [...stackOf(up), keyOf(id)];
    stacks.set(id, s);
    return s;
  };
  const out: CpuSample[] = [];
  let t = p.startTime;
  for (let i = 0; i < p.samples.length; i++) {
    t += p.timeDeltas[i] ?? 0;
    const next = p.timeDeltas[i + 1];
    out.push({ t, dt: next !== undefined ? next : i > 0 ? (p.timeDeltas[i] ?? 0) : 0, stack: stackOf(p.samples[i]!) });
  }
  return out;
}

const has = (re: RegExp) => (st: readonly string[]): boolean => st.some((f) => re.test(f));

/** Categories looked for in order: bench overhead, arrivals, voxel/light/character work, passes, and fallback hitch categories. */
export const WALK_CATEGORIES: ReadonlyArray<readonly [string, (st: readonly string[]) => boolean]> = [
  ['bench reads (profiler read, diagnostics)', (st) => st[0] === '(anonymous)' || st[0] === '? readProfileSpikes' || st[0] === '? countsNow' || has(/tlBenchClockMark|PageProfile\.read$|innerSerialize|adapter-diagnostics\.ts /)(st)],
  ['frame stats read', has(/^game-host\/frame-stats\.ts /)],
  ...HITCH_CATEGORIES.slice(0, 7),
  ['voxel materials and textures streamed (page)', has(/^three-adapter\/(voxel-material-\S+|voxel-map-pool|region-texture|texture-streaming|ktx2|voxel-slot-files)\.ts /)],
  ['voxel results applied (page)', has(/^(three-adapter\/voxel-(chunk-\S+|world-draws|batch-stage|far-\S+|piece-\S+|kit-\S+|ground-\S+|relief\S*|cover|plants-draw|liquid-draw|gas-draw|fine-bricks)|game-host\/voxel-\S+)\.ts /)],
  ['light volume (page)', has(/^three-adapter\/(voxel-light-volume\S*|voxel-sun-field)\.ts /)],
  ['characters and animation', has(/^three-adapter\/(character-\S+|model-parts|model-pose|pose-clips|spring-bones|anima\S*)\.ts |AnimationMixer\.update$|Skeleton\.update$/)],
  ['shadow map pass (draws)', has(/^three-adapter\/cached-shadow\.ts /)],
  ['main passes (draws)', has(/^three-adapter\/occlusion-passes\.ts /)],
  ['culling and levels of detail', has(/^three-adapter\/(view-cull|copies-gpu|copy-rows|copy-share|occlusion-instances|lod-\S+|model-lod|instance-set-residency)\.ts /)],
  ...HITCH_CATEGORIES.slice(7),
];

function categoryOf(stack: readonly string[]): string {
  return WALK_CATEGORIES.find(([, test]) => test(stack))?.[0] ?? 'other page work';
}

export function splitSamples(samples: readonly CpuSample[], from: number, to: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of samples) {
    if (s.t < from || s.t > to) continue;
    const cat = categoryOf(s.stack);
    out[cat] = (out[cat] ?? 0) + s.dt / 1000;
  }
  for (const k of Object.keys(out)) out[k] = r2(out[k]!);
  return out;
}

const ENGINE_FRAME_RE = /^(three|three-adapter|game-host|runtime|voxel)\//;

function accumulateInclusive(map: Map<string, number>, stack: readonly string[], dtMs: number): void {
  const seen = new Set<string>();
  for (const k of stack) {
    if (seen.has(k) || !ENGINE_FRAME_RE.test(k)) continue;
    seen.add(k);
    map.set(k, (map.get(k) ?? 0) + dtMs);
  }
}

function topEntries(map: Map<string, number>, divisor: number, limit: number): Array<readonly [string, number]> {
  const d = Math.max(1, divisor);
  return [...map].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([k, v]) => [k, r2(v / d)] as const);
}

/**
 * Partition animation frames into steady (`dt <= boundMs`) and hitch (`dt > boundMs`),
 * returning both legacy window totals and steady `ms/f` vs hitch-only breakdowns.
 */
export function walkSplit(w: ProfiledWindow, boundMs: number): Record<string, unknown> {
  if (w.offsetUs === null || w.frames.length < 2) return { error: 'no clock mark or frames' };
  const from = w.frames[0]! * 1000 + w.offsetUs;
  const to = w.frames[w.frames.length - 1]! * 1000 + w.offsetUs;
  const all = splitSamples(w.samples, from, to);
  const seconds = Math.max(1e-6, (to - from) / 1e6);

  const steadyCat = new Map<string, number>();
  const steadyIncl = new Map<string, number>();
  const steadySelf = new Map<string, number>();
  let steadyFrames = 0;

  const hitchCat = new Map<string, number>();
  const hitchIncl = new Map<string, number>();
  const hitchSelf = new Map<string, number>();
  const long: Array<{ at: number; ms: number; split: Record<string, number>; top: Array<readonly [string, number]> }> = [];

  // Two-pointer scan over chronologically ordered samples across frame intervals.
  let si = 0;
  while (si < w.samples.length && w.samples[si]!.t < from) si += 1;

  for (let i = 1; i < w.frames.length; i++) {
    const ms = w.frames[i]! - w.frames[i - 1]!;
    const a = w.frames[i - 1]! * 1000 + w.offsetUs;
    const b = w.frames[i]! * 1000 + w.offsetUs;
    const isHitch = ms > boundMs;
    const endCheck = i === w.frames.length - 1 ? (t: number) => t <= b : (t: number) => t < b;
    while (si < w.samples.length && w.samples[si]!.t < a) si += 1;
    const startIdx = si;
    while (si < w.samples.length && endCheck(w.samples[si]!.t)) si += 1;

    const frameCat = isHitch ? hitchCat : steadyCat;
    const frameIncl = isHitch ? hitchIncl : steadyIncl;
    const frameSelf = isHitch ? hitchSelf : steadySelf;
    const localCat = isHitch ? new Map<string, number>() : null;
    const localSelf = isHitch ? new Map<string, number>() : null;

    if (!isHitch) steadyFrames += 1;
    for (let j = startIdx; j < si; j++) {
      const s = w.samples[j]!;
      const dtMs = s.dt / 1000;
      const cat = categoryOf(s.stack);
      frameCat.set(cat, (frameCat.get(cat) ?? 0) + dtMs);
      accumulateInclusive(frameIncl, s.stack, dtMs);
      const leaf = s.stack[s.stack.length - 1] ?? '(root)';
      frameSelf.set(leaf, (frameSelf.get(leaf) ?? 0) + dtMs);
      if (localCat !== null && localSelf !== null) {
        localCat.set(cat, (localCat.get(cat) ?? 0) + dtMs);
        localSelf.set(leaf, (localSelf.get(leaf) ?? 0) + dtMs);
      }
    }

    if (localCat !== null && localSelf !== null) {
      const sp: Record<string, number> = {};
      for (const [k, v] of localCat) sp[k] = r2(v);
      long.push({ at: Math.round(w.frames[i - 1]! - w.frames[0]!), ms: r2(ms), split: sp, top: topEntries(localSelf, 1, 6) });
    }
  }

  const perSecond = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, r2(v / seconds)]));
  const inclusive = [...inclusiveMs(w.samples, from, to)].filter(([k]) => ENGINE_FRAME_RE.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 50).map(([k, v]) => [k, r2(v / seconds)] as const);
  const longTotal: Record<string, number> = {};
  for (const [k, v] of hitchCat) longTotal[k] = r2(v);
  const steadyMsPerFrame = Object.fromEntries([...steadyCat].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, r2(v / Math.max(1, steadyFrames))]));
  const worstMs = long.reduce((m, h) => Math.max(m, h.ms), 0);
  const worst20 = [...long].sort((a, b) => b.ms - a.ms).slice(0, 20);

  return {
    seconds: r2(seconds),
    animationFrames: w.frames.length - 1,
    msPerSecond: perSecond,
    inclusiveTop: inclusive,
    over: long.length,
    worstMs,
    longTotal,
    long: long.slice(0, 60),
    selfTop: selfMs(w.samples, from, to, 40).map(([k, v]) => [k, r2(v / seconds)] as const),
    steadyFrames,
    steadyMsPerFrame,
    steadyInclusiveTop: topEntries(steadyIncl, steadyFrames, 40),
    steadySelfTop: topEntries(steadySelf, steadyFrames, 30),
    hitchOnly: {
      count: long.length,
      worstMs,
      totalByCategory: longTotal,
      inclusiveTop: topEntries(hitchIncl, 1, 25),
      selfTop: topEntries(hitchSelf, 1, 25),
      worst20,
    },
  };
}

export type SpanFrame = readonly [start: number, ms: number, spans: ReadonlyArray<readonly [string, number]>, drawSubmitMs?: number];

/** Aggregate page, simulation, and job frames read from the runtime profiler. */
export function frameReport(page: SpanFrame[], sim: SpanFrame[], jobs: SpanFrame[], capMs: number, boundOffsetMs = 10): Record<string, unknown> {
  const bound = capMs + boundOffsetMs;
  const sorted = [...page].sort((a, b) => a[0] - b[0]);
  const intervals: number[] = [];
  for (let i = 1; i < sorted.length; i++) intervals.push(sorted[i]![0] - sorted[i - 1]![0]);
  const sortedIntervals = [...intervals].sort((x, y) => x - y);
  const sortedOwn = sorted.map((f) => f[1]).sort((x, y) => x - y);
  const qSorted = (a: readonly number[], p: number): number => (a.length === 0 ? 0 : a[Math.min(a.length - 1, Math.floor(p * a.length))]!);
  const own = sorted.map((f) => f[1]);
  const mean = (a: readonly number[]): number => (a.length === 0 ? 0 : a.reduce((n, v) => n + v, 0) / a.length);
  const bySpan = (frames: readonly SpanFrame[]): Array<[string, number]> => {
    const m = new Map<string, number>();
    for (const f of frames) for (const [k, v] of f[2]) m.set(k, (m.get(k) ?? 0) + v);
    return [...m].map(([k, v]) => [k, r2(v / Math.max(1, sorted.length))] as [string, number]).sort((a, b) => b[1] - a[1]).slice(0, 25);
  };
  const byCat = (frames: readonly SpanFrame[]): Record<string, number> => {
    const m: Record<string, number> = {};
    for (const f of frames) for (const [k, v] of f[2]) {
      const c = k.split(' / ')[0]!;
      m[c] = (m[c] ?? 0) + v;
    }
    return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r2(v / Math.max(1, sorted.length))]).sort((a, b) => (b[1] as number) - (a[1] as number)));
  };
  const origin = sorted[0]?.[0] ?? 0;
  const withGaps = sorted.map((f, i) => ({ f, gap: i + 1 < sorted.length ? sorted[i + 1]![0] - f[0] : 0 }));
  const longFrames = withGaps
    .filter((x) => x.f[1] > bound || x.gap > bound)
    .map((x) => ({ at: r2(x.f[0] - origin), ownMs: r2(x.f[1]), gapMs: r2(x.gap), spans: [...x.f[2]].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => [k, r2(v)]) }));
  const worst20 = [...withGaps]
    .sort((a, b) => Math.max(b.gap, b.f[1]) - Math.max(a.gap, a.f[1]))
    .slice(0, 20)
    .map((x) => ({ at: r2(x.f[0] - origin), ownMs: r2(x.f[1]), gapMs: r2(x.gap), spans: [...x.f[2]].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => [k, r2(v)]) }));
  const steadyOwn = own.filter((v) => v <= bound);
  const drewStatic = sorted.filter((f) => f[2].some(([k]) => k.endsWith('key light static shadow map')));
  const staticOwn = drewStatic.map((f) => f[1]);
  const staticMs = drewStatic.map((f) => f[2].filter(([k]) => k.endsWith('key light static shadow map')).reduce((n, [, v]) => n + v, 0));
  const longOwnSum = own.filter((v) => v > bound).reduce((n, v) => n + v, 0);
  const gapsOver = intervals.filter((v) => v > bound);
  const capOverFrames = own.filter((v) => v > capMs).length;
  const staticCapOver = staticOwn.filter((v) => v > capMs).length;
  return {
    pageFrames: sorted.length,
    seconds: r2(sorted.length < 2 ? 0 : (sorted[sorted.length - 1]![0] - sorted[0]![0]) / 1000),
    boundMs: r2(bound),
    interval: {
      mean: r2(mean(intervals)),
      p50: r2(qSorted(sortedIntervals, 0.5)),
      p90: r2(qSorted(sortedIntervals, 0.9)),
      p95: r2(qSorted(sortedIntervals, 0.95)),
      p99: r2(qSorted(sortedIntervals, 0.99)),
      max: r2(Math.max(0, ...intervals)),
    },
    intervalsOver: gapsOver.length,
    intervalsByRefreshes: [1, 2, 3, 4].map((k) => intervals.filter((v) => Math.min(4, Math.max(1, Math.round(v / (1000 / 60)))) === k).length),
    lateOverHalfRefresh: intervals.filter((v) => v > capMs + 1000 / 60 / 2).length,
    oneAfterTwo: intervals.filter((v, i) => i > 0 && Math.round(v / (1000 / 60)) === 1 && Math.round(intervals[i - 1]! / (1000 / 60)) === 2).length,
    timeLostMs: r2(gapsOver.reduce((n, v) => n + (v - capMs), 0)),
    pageOwn: {
      mean: r2(mean(own)),
      steadyMean: r2(mean(steadyOwn)),
      p50: r2(qSorted(sortedOwn, 0.5)),
      p90: r2(qSorted(sortedOwn, 0.9)),
      p95: r2(qSorted(sortedOwn, 0.95)),
      max: r2(Math.max(0, ...own)),
      framesOver: own.filter((v) => v > bound).length,
      overSumMs: r2(longOwnSum),
    },
    capOver: { frames: capOverFrames, staticFrames: staticCapOver, otherFrames: capOverFrames - staticCapOver },
    staticMap: { frames: drewStatic.length, ownMean: r2(mean(staticOwn)), mapMean: r2(mean(staticMs)), mapMax: r2(Math.max(0, ...staticMs)) },
    drawSubmitMs: r2(mean(sorted.map((f) => f[3] ?? 0))),
    pageByCategory: byCat(sorted),
    pageSpans: bySpan(sorted),
    pageSpanStats: (() => {
      const m = new Map<string, { n: number; sum: number; max: number }>();
      for (const f of sorted) {
        const per = new Map<string, number>();
        for (const [k, v] of f[2]) per.set(k, (per.get(k) ?? 0) + v);
        for (const [k, v] of per) {
          const e = m.get(k) ?? { n: 0, sum: 0, max: 0 };
          e.n++;
          e.sum += v;
          e.max = Math.max(e.max, v);
          m.set(k, e);
        }
      }
      return [...m].sort((a, b) => b[1].sum - a[1].sum).slice(0, 30).map(([k, e]) => [k, e.n, r2(e.sum / e.n), r2(e.max)]);
    })(),
    simOwnMean: r2(mean(sim.map((f) => f[1]))),
    simMax: r2(Math.max(0, ...sim.map((f) => f[1]))),
    simByCategory: byCat(sim),
    jobsMsPerPageFrame: r2(jobs.reduce((n, f) => n + f[1], 0) / Math.max(1, sorted.length)),
    jobsSpans: bySpan(jobs).slice(0, 10),
    longFrames: longFrames.slice(0, 80),
    worst20,
  };
}
