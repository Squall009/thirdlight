/**
 * What a long play's samples say (long-play-run.ts takes one at the end of every lap): which of a game's counters creep
 * up lap after lap, as memory that is never given back does, and which only move about, or fill up once and stop.
 *
 * Every lap does the same and takes back what it made, so what is left at its end is what was left at the end of the
 * lap before, give or take what the streaming and the garbage collector were at. A counter creeps up when all of this
 * is true of the laps compared (the first ones are left out: programs are built and caches fill there):
 *
 *  - nearly every later lap stands above nearly every earlier one (Kendall's count of the pairs that rise),
 *  - its line rises over those laps by more than the counter may (the line's slope is the median of the slopes between
 *    all pairs of laps, which one odd lap does not turn),
 *  - it still rises at the end, from the middle third of the laps to the last: what is kept once rises too, and stops.
 *
 * Counts of time are read the same way and only told: performance is recorded, never a reason to fail.
 */

/** What a game held at the end of a lap, by counter; the unit is the end of a counter's name (`MiB`, `ms`, none: a count). */
export interface LapSample {
  readonly lap: number;
  readonly values: Readonly<Record<string, number>>;
}

export interface Trend {
  readonly counter: string;
  /** At the first and at the last of the compared laps. */
  readonly first: number;
  readonly last: number;
  readonly aLap: number;
  /** Creeps up, as above. */
  readonly grows: boolean;
  /** Whether growing is a fault: memory and counts of things kept; not times, nor what the browser's processes take. */
  readonly judged: boolean;
}

/** The fewest compared laps a verdict needs: a counter that only moves about rises from lap to lap six times in a row once in 720 plays. */
export const LEAST_LAPS = 6;
/** How far the rising pairs must outnumber the falling ones, in standard deviations of a counter that only moves about (one in 200 of those does). */
const SURE = 2.576;
/** From the middle third of the laps to the last one it must still rise at this share of the whole line's slope. */
const STILL_RISING = 0.5;
/** How much a counter may rise over the compared laps: memory (MiB), memory somebody keeps count of (MiB, {@link COUNTED}), and counts of things. */
export interface MayRise {
  readonly mib: number;
  readonly countedMib: number;
  readonly count: number;
}
const MAY_RISE: MayRise = { mib: 1, countedMib: 0.25, count: 2 };
/** What the engine's systems say they hold and what the graphics ledger adds up: exact, where a heap holds garbage and compiled code too. */
const COUNTED = /^(engine|gpu) /;

/** Counters told but never judged: times, compiled code (V8 makes more of it as it likes), the processes' memory (the browser gives pages back when it likes). */
const TOLD_ONLY = /( ms| code MiB|^process .*)$/;
/** Past this share of its movement that goes with the laps themselves, `beside` cannot be told from them ({@link levelled}). */
const APART = 0.5;

const median = (values: readonly number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length === 0 ? 0 : s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/** The median slope between all pairs of laps, and how sure the rise is (standard deviations of the pairs' count; ties counted as neither). */
function lineOf(laps: readonly number[], values: readonly number[]): { slope: number; sure: number } {
  const slopes: number[] = [];
  let pairs = 0;
  for (let i = 0; i < values.length; i += 1) {
    for (let j = i + 1; j < values.length; j += 1) {
      const d = values[j]! - values[i]!;
      slopes.push(d / (laps[j]! - laps[i]!));
      pairs += Math.sign(d);
    }
  }
  const n = values.length;
  const ties = new Map<number, number>();
  for (const v of values) ties.set(v, (ties.get(v) ?? 0) + 1);
  let variance = n * (n - 1) * (2 * n + 5);
  for (const t of ties.values()) variance -= t * (t - 1) * (2 * t + 5);
  return { slope: median(slopes), sure: variance > 0 && pairs > 0 ? (pairs - 1) / Math.sqrt(variance / 18) : 0 };
}

/**
 * A counter's values as if `beside` had stood at its mean at every lap's end (the least squares of the counter by both
 * the lap and `beside`): the streaming leaves a few chunks more or fewer each time, and what they hold would hide a
 * slow rise behind it. As they are where `beside` does not move, or moves with the laps.
 */
function levelled(laps: readonly number[], beside: readonly number[], values: readonly number[]): number[] {
  const mean = (of: readonly number[]): number => of.reduce((a, b) => a + b, 0) / of.length;
  const [ml, mb, mv] = [mean(laps), mean(beside), mean(values)];
  const sum = (of: (i: number) => number): number => values.reduce((n, _, i) => n + of(i), 0);
  const ll = sum((i) => (laps[i]! - ml) ** 2);
  const bb = sum((i) => (beside[i]! - mb) ** 2);
  const lb = sum((i) => (laps[i]! - ml) * (beside[i]! - mb));
  if (bb === 0 || (lb * lb) / (ll * bb) > APART) return [...values];
  const lv = sum((i) => (laps[i]! - ml) * (values[i]! - mv));
  const bv = sum((i) => (beside[i]! - mb) * (values[i]! - mv));
  const each = (bv * ll - lv * lb) / (ll * bb - lb * lb);
  return values.map((v, i) => v - each * (beside[i]! - mb));
}

/**
 * Each counter's trend over the laps after the first `warmLaps`, the ones that creep up first; empty with fewer than
 * `LEAST_LAPS` of them. `beside`: a counter that moves from lap to lap for its own reasons and others follow
 * ({@link levelled}); itself it is read as it is.
 */
export function trendsOf(samples: readonly LapSample[], warmLaps: number, may: MayRise = MAY_RISE, beside: string | null = null): Trend[] {
  const compared = samples.filter((s) => s.lap > warmLaps);
  if (compared.length < LEAST_LAPS) return [];
  const counters = [...new Set(compared.flatMap((s) => Object.keys(s.values)))];
  const out: Trend[] = [];
  for (const counter of counters) {
    const rows = compared.filter((s) => Number.isFinite(s.values[counter]));
    if (rows.length < LEAST_LAPS) continue;
    const laps = rows.map((s) => s.lap);
    const values = rows.map((s) => s.values[counter]!);
    const follows = beside !== null && counter !== beside && rows.every((s) => Number.isFinite(s.values[beside]));
    const level = follows ? levelled(laps, rows.map((s) => s.values[beside]!), values) : values;
    const line = lineOf(laps, level);
    const third = Math.ceil(rows.length / 3);
    const atEnd = (of: readonly number[]): number => median(of.slice(-third)) - median(of.slice(-2 * third, -third));
    const rise = line.slope * (laps[laps.length - 1]! - laps[0]!);
    const mayRise = !counter.endsWith(' MiB') ? may.count : COUNTED.test(counter) ? may.countedMib : may.mib;
    out.push({
      counter,
      first: values[0]!,
      last: values[values.length - 1]!,
      aLap: line.slope,
      grows: line.sure >= SURE && rise >= mayRise && atEnd(level) >= atEnd(laps) * line.slope * STILL_RISING,
      judged: !TOLD_ONLY.test(counter),
    });
  }
  return out.sort((a, b) => Number(b.grows) - Number(a.grows) || Number(b.judged) - Number(a.judged));
}

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** The trends in lines a person reads: what creeps up (by how much a lap, and in an hour of laps of `lapS` seconds), then the rest in one line. */
export function tellTrends(trends: readonly Trend[], lapS: number): string[] {
  const unitOf = (counter: string): readonly [string, string] => {
    const m = / (MiB|ms)$/.exec(counter);
    return m === null ? [counter, ''] : [counter.slice(0, m.index), ` ${m[1]}`];
  };
  const line = (t: Trend): string => {
    const [name, unit] = unitOf(t.counter);
    return `${name}: ${r2(t.first)} -> ${r2(t.last)}${unit}, ${r2(t.aLap)}${unit} a lap, ${r2((t.aLap * 3600) / lapS)}${unit} an hour of play`;
  };
  const faults = trends.filter((t) => t.grows && t.judged);
  const told = trends.filter((t) => t.grows && !t.judged);
  return [
    ...faults.map((t) => `creeps up: ${line(t)}`),
    ...told.map((t) => `rises (told only): ${line(t)}`),
    `${trends.filter((t) => t.judged).length - faults.length} of ${trends.filter((t) => t.judged).length} counters of memory and things kept hold their level`,
  ];
}
