#!/usr/bin/env node
/**
 * The phase run's performance report: frame rate, frame time, GPU time and
 * memory from one headroom bench run (tools/voxel-bench/headroom-cli.ts, low
 * tier, at its cap), written beside the previous phase run's numbers.
 *
 *   node tools/perf-report.mjs <headroom.json> <reports dir> [label]
 *   node tools/perf-report.mjs --latest <reports dir>    the newest kept report beside the one before it (the picture set's copy)
 *
 * Prints the report (Markdown) and keeps this run's numbers in the reports
 * folder as `<time>-<label>.json`; the previous numbers are the newest file
 * already there. The numbers are a baseline, never a verdict: this host is a
 * shared box whose load moves them, so nothing here passes or fails, and the
 * exit code is 0 whenever a report could be written.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

/**
 * The GPU categories a result reads, in the engine's order: the bench writes the one list (project-model
 * `GPU_PASS_CATEGORIES`) into its JSON; a result from before it did gives the categories its rounds measured.
 */
export function categoriesOf(h) {
  if (Array.isArray(h.gpuCategories) && h.gpuCategories.every((c) => typeof c === 'string')) return h.gpuCategories;
  const seen = [];
  for (const r of Array.isArray(h.rounds) ? h.rounds : []) for (const x of r?.gpu?.categories ?? []) if (typeof x?.category === 'string' && !seen.includes(x.category)) seen.push(x.category);
  return seen;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round2 = (x) => Math.round(x * 100) / 100;

/** The median of numbers (null: none). */
export function median(values) {
  const v = values.filter((x) => num(x) !== null).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = v.length >> 1;
  return round2(v.length % 2 === 1 ? v[mid] : (v[mid - 1] + v[mid]) / 2);
}

/**
 * One reading over the rounds: the median of the rounds' values with their lowest and highest, or, from one round,
 * the measurement's own spread (`own`: the interquartile range of its repeats). Null when no round has a value.
 */
export function overRounds(values, own = null) {
  const v = values.filter((x) => num(x) !== null);
  const ms = median(v);
  if (ms === null) return null;
  if (v.length === 1) return { ms, rounds: 1, min: ms, max: ms, ownSpread: num(own) };
  return { ms, rounds: v.length, min: Math.min(...v), max: Math.max(...v), ownSpread: null };
}

/** The numbers the report shows, from a headroom result (null where the run did not produce one). */
export function perfNumbers(h) {
  const rounds = Array.isArray(h.rounds) ? h.rounds : [];
  const categories = categoriesOf(h);
  const round = rounds[0];
  const noLoad = round?.noLoad;
  // A round whose measurement found no frame (no point past the cap: its windows held no frames) read nothing, not zeros.
  const gpus = rounds.map((r) => r?.gpu ?? null).filter((g) => g !== null && num(g.frameMs) !== null);
  const cat = (g, c) => g.categories?.find((x) => x.category === c);
  /** Each category over the rounds; below resolution when most rounds that read it found it so (the routine's own verdict). */
  const gpuCats = Object.fromEntries(
    categories.map((c) => {
      const readings = gpus.map((g) => cat(g, c)).filter((x) => x !== undefined && num(x.medianMs) !== null);
      const r = overRounds(readings.map((x) => x.medianMs), readings.length === 1 ? readings[0].spreadMs : null);
      const below = readings.filter((x) => x.belowResolution === true).length * 2 > readings.length;
      return [c, r === null ? null : { ...r, belowResolution: below }];
    }),
  );
  const frame = overRounds(gpus.map((g) => g.frameMs));
  // A negative reading (a hide that cost more than what it hid) is no reading of the category, so it is not summed.
  const readable = categories.map((c) => gpuCats[c]).filter((r) => r !== null && !r.belowResolution && r.ms >= 0);
  return {
    quality: h.quality ?? null,
    categories,
    viewport: h.viewport ? `${h.viewport.width}x${h.viewport.height}` : null,
    capFps: num(h.cap?.fps),
    fps: num(noLoad?.meanMs) !== null && noLoad.meanMs > 0 ? Number((1000 / noLoad.meanMs).toFixed(1)) : null,
    missed: num(noLoad?.missed),
    frames: num(noLoad?.frames),
    frameP50Ms: num(noLoad?.p50),
    frameP95Ms: num(noLoad?.p95),
    rounds: rounds.length,
    gpuRounds: gpus.length,
    gpuFrameMs: frame?.ms ?? null,
    gpuFrame: frame,
    gpuMs: Object.fromEntries(categories.map((c) => [c, gpuCats[c]?.ms ?? null])),
    gpu: gpuCats,
    /** The readable categories' medians summed (what of the GPU frame the registered passes account for). */
    gpuSumMs: readable.length === 0 ? null : round2(readable.reduce((a, r) => a + r.ms, 0)),
    resolution: overRounds(gpus.map((g) => g.resolutionMs)),
    pageHeapMiB: num(h.memory?.pageHeapMiB),
    gpuMiB: num(h.memory?.gpuMiB),
    fillS: num(h.fillS),
    load: Array.isArray(h.start?.load) ? h.start.load : null,
    error: typeof h.error === 'string' ? h.error : null,
  };
}

const show = (v, unit = '') => (v === null || v === undefined ? '—' : `${v}${unit}`);
/** A pass's GPU ms: the measurement's difference can come out below zero for a pass it cannot isolate. */
const showMs = (v) => (typeof v === 'number' && v < 0 ? `not readable (${v} ms)` : show(v, ' ms'));
/** A reading with its spread: over rounds the lowest and highest, from one round its repeats' spread; a kept report from before rounds has the bare number. */
function showReading(r, bare) {
  if (r === null || r === undefined) return showMs(bare);
  const spread = r.rounds > 1 ? `${r.min}–${r.max}, ${r.rounds} rounds` : r.ownSpread !== null && r.ownSpread !== undefined ? `spread ${r.ownSpread}` : null;
  const inner = [`${r.ms} ms`, spread].filter((x) => x !== null).join(', ');
  if (r.ms < 0) return `not readable (${inner})`;
  if (r.belowResolution === true) return `below resolution (${inner})`;
  return `${r.ms} ms${spread !== null ? ` (${spread})` : ''}`;
}

/**
 * Categories whose readings count the same pass: the gas's march is a post stage and fog's pass too, so where gas
 * draws a run's `post` and `fog` both hold it, and their sum counts it twice.
 */
const OVERLAPS = { post: ' (holds the gas\'s march, also in fog)', fog: ' (its march also inside post)' };

/** The report's Markdown: this run beside the previous one (or a dash where there is none). */
export function perfReport(now, prev, meta = {}) {
  // A kept report from before the list was written holds its categories only as the keys of its readings.
  const names = (r) => r?.categories ?? Object.keys(r?.gpuMs ?? {});
  const categories = [...names(now), ...names(prev).filter((c) => !names(now).includes(c))];
  const rows = [
    ['frame rate (no load)', show(now.fps, ' fps'), show(prev?.fps, ' fps')],
    ['frames missed / drawn', `${show(now.missed)} / ${show(now.frames)}`, prev ? `${show(prev.missed)} / ${show(prev.frames)}` : '—'],
    ['frame time p50 / p95', `${show(now.frameP50Ms)} / ${show(now.frameP95Ms)} ms`, prev ? `${show(prev.frameP50Ms)} / ${show(prev.frameP95Ms)} ms` : '—'],
    ['GPU frame (the ballast line\'s intercept)', showReading(now.gpuFrame, now.gpuFrameMs), showReading(prev?.gpuFrame, prev?.gpuFrameMs)],
    ['GPU categories\' sum (readable ones)', show(now.gpuSumMs, ' ms'), show(prev?.gpuSumMs, ' ms')],
    ...categories.map((c) => [`GPU ${c}${OVERLAPS[c] ?? ''}`, showReading(now.gpu?.[c], now.gpuMs?.[c]), showReading(prev?.gpu?.[c], prev?.gpuMs?.[c])]),
    ['GPU resolution (the control\'s noise)', showReading(now.resolution, null), showReading(prev?.resolution, null)],
    ['page heap', show(now.pageHeapMiB, ' MiB'), show(prev?.pageHeapMiB, ' MiB')],
    ['GPU memory', show(now.gpuMiB, ' MiB'), show(prev?.gpuMiB, ' MiB')],
    ['world fill', show(now.fillS, ' s'), show(prev?.fillS, ' s')],
  ];
  return [
    `# Performance report${meta.label ? ` (${meta.label})` : ''}`,
    '',
    `The headroom bench on the 8 km world's town, ${show(now.quality)} tier, ${show(now.viewport)}, at its ${show(now.capFps)} fps cap, WebGPU.`,
    'Recorded as a baseline, never a gate: this host is shared, and its load moves these numbers.',
    `GPU readings: ${now.gpuRounds > 1 ? `the median over ${now.gpuRounds} rounds, with the lowest and highest round` : 'one round, with its repeats\' spread (interquartile range)'}${now.rounds > now.gpuRounds ? ` (${now.rounds - now.gpuRounds} of ${now.rounds} rounds gave no GPU reading)` : ''}; the frame rate and frame times are the first round's.`,
    `Host load at the start: ${now.load ? now.load.join(' ') : '—'}${prev ? `; previous run: ${prev.load ? prev.load.join(' ') : '—'} (${meta.previous ?? 'earlier'})` : ''}.`,
    ...(now.error ? ['', `The bench reported an error: ${now.error}`] : []),
    '',
    `| | this run | previous${meta.previous ? ` (${meta.previous})` : ''} |`,
    '|---|---|---|',
    ...rows.map((r) => `| ${r.join(' | ')} |`),
    '',
  ].join('\n');
}

/** The newest report kept in `dir` beside the one kept before it, as Markdown; null when none is kept. Writes nothing. */
export function latestReport(dir) {
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : [];
  const last = names.at(-1);
  if (last === undefined) return null;
  const prev = names.at(-2);
  const read = (n) => JSON.parse(readFileSync(join(dir, n), 'utf8'));
  return perfReport(read(last), prev === undefined ? null : read(prev), { label: last.replace(/\.json$/, ''), previous: prev?.replace(/\.json$/, '') });
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--latest') {
    const md = latestReport(process.argv[3] ?? '');
    if (md === null) {
      console.error(`no performance report kept in ${process.argv[3]}`);
      process.exit(3);
    }
    process.stdout.write(md);
    process.exit(0);
  }
  const [input, dir, label = 'phase'] = process.argv.slice(2);
  if (input === undefined || dir === undefined) {
    console.error('usage: node tools/perf-report.mjs <headroom.json> <reports dir> [label]');
    process.exit(2);
  }
  const now = perfNumbers(JSON.parse(readFileSync(input, 'utf8')));
  mkdirSync(dir, { recursive: true });
  const earlier = readdirSync(dir).filter((n) => n.endsWith('.json')).sort();
  const last = earlier.at(-1);
  const prev = last === undefined ? null : JSON.parse(readFileSync(join(dir, last), 'utf8'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  writeFileSync(join(dir, `${stamp}-${label}.json`), `${JSON.stringify(now, null, 1)}\n`);
  process.stdout.write(perfReport(now, prev, { label, previous: last?.replace(/\.json$/, '') }));
}
