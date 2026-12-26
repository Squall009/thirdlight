/** Which counters of a long play creep up, and which only move about, fill up once, or are none of the test's business. */
import { describe, expect, it } from 'vitest';

import { LEAST_LAPS, tellTrends, trendsOf, type LapSample } from './long-play';

const WARM = 2;
/** Laps 1 to `values.length`, with one counter. */
const play = (counter: string, values: readonly number[]): LapSample[] => values.map((v, i) => ({ lap: i + 1, values: { [counter]: v } }));
/** Whether `counter` creeps up over laps with these values after two laps of warming up. */
const grows = (counter: string, values: readonly number[]): boolean => trendsOf(play(counter, [0, 0, ...values]), WARM)[0]!.grows;

describe('the trends of a long play', () => {
  it('memory kept lap after lap creeps up, by its median rise a lap; one odd lap hides nothing and makes nothing', () => {
    const kept = play('page heap MiB', [20, 30, 40, 41.5, 43, 44.4, 60, 47.5, 49, 50.5]);
    const [t] = trendsOf(kept, WARM);
    expect([t!.grows, t!.judged, t!.first, t!.last]).toEqual([true, true, 40, 50.5]);
    expect(t!.aLap).toBeCloseTo(1.5, 1);
    expect(grows('page heap MiB', [40, 40.1, 39.9, 40, 60, 40.1, 40, 39.9])).toBe(false);
  });

  it('a counter that moves about, or fills up and stops, holds its level', () => {
    expect(grows('three geometries', [88, 84, 110, 92, 103, 85, 97, 90])).toBe(false);
    expect(grows('gpu buffers MiB', [180, 205, 217, 223, 226, 227.5, 227.6, 227.7])).toBe(false);
    // Freed by the collector every third lap.
    expect(grows('page buffers MiB', [100, 140, 180, 101, 141, 181, 100, 140, 180])).toBe(false);
  });

  it('a rise too small to matter holds; one thing more every lap does not', () => {
    expect(grows('page heap MiB', [40, 40.05, 40.1, 40.15, 40.2, 40.25, 40.3, 40.35])).toBe(false);
    expect(grows('listeners', [65, 65, 65, 65, 66, 66, 66, 66])).toBe(false);
    expect(grows('listeners', [65, 66, 67, 68, 69, 70])).toBe(true);
  });

  it('what a system counts itself may rise by less than a heap, which holds garbage and compiled code too', () => {
    const slow = [1.1, 1.17, 1.24, 1.31, 1.38, 1.45, 1.52, 1.59];
    expect(grows('engine walkGraph MiB', slow)).toBe(true);
    expect(grows('page heap MiB', slow)).toBe(false);
  });

  it('what follows the ground\'s chunks is compared as if as many stood each lap: a slow rise behind them is seen, their own movement is none', () => {
    const chunks = [169, 158, 151, 160, 154, 168, 149, 156, 170, 155];
    const laps = (kept: number): LapSample[] => chunks.map((n, i) => ({ lap: i + 1, values: { 'ground chunks': n, 'worker simulation heap MiB': 10 + 0.2 * n + kept * i } }));
    const heap = (kept: number, beside: string | null): boolean => trendsOf(laps(kept), WARM, undefined, beside).find((t) => t.counter.startsWith('worker'))!.grows;
    expect(heap(0.2, null)).toBe(false);
    expect(heap(0.2, 'ground chunks')).toBe(true);
    expect(heap(0, 'ground chunks')).toBe(false);
    // Chunks that themselves grow lap by lap explain nothing away.
    const both = Array.from({ length: 10 }, (_, i): LapSample => ({ lap: i + 1, values: { 'ground chunks': 100 + 10 * i, 'worker simulation heap MiB': 30 + 2 * i } }));
    expect(trendsOf(both, WARM, undefined, 'ground chunks').map((t) => t.grows)).toEqual([true, true]);
  });

  it('times and the processes\' memory are told, never judged, and what creeps up comes first', () => {
    const laps = Array.from({ length: 10 }, (_, i): LapSample => ({ lap: i + 1, values: { 'DOM nodes': 47, 'frame p95 ms': 20 + i, 'process page MiB': 500 + 10 * i, 'audio nodes': 9 + i } }));
    const trends = trendsOf(laps, WARM);
    expect(trends.map((t) => [t.counter, t.grows, t.judged])).toEqual([
      ['audio nodes', true, true],
      ['frame p95 ms', true, false],
      ['process page MiB', true, false],
      ['DOM nodes', false, true],
    ]);
    expect(tellTrends(trends, 36)).toEqual([
      'creeps up: audio nodes: 11 -> 18, 1 a lap, 100 an hour of play',
      'rises (told only): frame p95: 22 -> 29 ms, 1 ms a lap, 100 ms an hour of play',
      'rises (told only): process page: 520 -> 590 MiB, 10 MiB a lap, 1000 MiB an hour of play',
      '1 of 2 counters of memory and things kept hold their level',
    ]);
  });

  it('too few laps say nothing, and a counter only some laps have is read from those', () => {
    expect(trendsOf(play('listeners', [1, 2, 3, 4, 5, 6, 7]), WARM)).toEqual([]);
    const late = play('listeners', [1, 2, 3, 4, 5, 6, 7, 8, 9]).map((s) => (s.lap === 4 ? { lap: 4, values: {} } : s));
    expect(late.filter((s) => s.lap > WARM && 'listeners' in s.values)).toHaveLength(LEAST_LAPS);
    expect(trendsOf(late, WARM)[0]!.aLap).toBe(1);
  });
});
