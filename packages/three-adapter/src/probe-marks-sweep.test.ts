/**
 * Regions held against the probes a few groups at a time (`probe-marks-sweep.ts`): whatever comes while others wait, and
 * whichever probes stand there by then, each probe in a waiting region is heard and none outside, in one round of them.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { ProbeMarksSweep, SWEEP_GROUP, type MarkedBox } from './probe-marks-sweep';

/** Groups a step looks at, at least. */
const STEP = 32;

/** `groups` groups of probes, each round a place of its own; the last one is not full. */
function probes(r: () => number, groups: number): { positions: Float32Array; around: Float32Array } {
  const count = groups * SWEEP_GROUP - 5;
  const positions = new Float32Array(count * 3);
  const around = new Float32Array(groups * 6);
  for (let g = 0; g < groups; g += 1) {
    const at = [r() * 100, r() * 10, r() * 100];
    around.set([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity], g * 6);
    for (let i = g * SWEEP_GROUP; i < Math.min(count, (g + 1) * SWEEP_GROUP); i += 1)
      for (let a = 0; a < 3; a += 1) {
        positions[i * 3 + a] = at[a]! + r() * 6;
        const v = positions[i * 3 + a]!;
        around[g * 6 + a] = Math.min(around[g * 6 + a]!, v);
        around[g * 6 + 3 + a] = Math.max(around[g * 6 + 3 + a]!, v);
      }
  }
  return { positions, around };
}

describe('regions held against the probes a part at a time', () => {
  it('every probe in one is heard, and none outside, though more come and the probes are others meanwhile', () => {
    const r = mulberry32(17);
    const sweep = new ProbeMarksSweep();
    let now = probes(r, 300);
    sweep.follow(now.positions, now.around);
    /** Probes that must be heard before nothing waits any more, and those that may be. */
    let must = new Set<number>();
    let may = new Set<number>();
    /** Marked since the last step: they wait for certain; and all since nothing waited. */
    let fresh: (readonly MarkedBox[] | null)[] = [];
    let waiting: (readonly MarkedBox[] | null)[] = [];
    let heard = new Set<number>();
    const inside = (boxes: readonly MarkedBox[] | null): number[] => {
      const out: number[] = [];
      for (let i = 0; i < now.positions.length / 3; i += 1) if (boxes === null || boxes.some(({ min, max }) => [0, 1, 2].every((a) => now.positions[i * 3 + a]! >= min[a]! && now.positions[i * 3 + a]! <= max[a]!))) out.push(i);
      return out;
    };
    let rounds = 0;
    let steps = 0;
    for (let k = 0; k < 400; k += 1) {
      const what = r();
      if (what < 0.25) {
        const boxes = what < 0.01 ? null : Array.from({ length: 1 + Math.floor(r() * 3) }, () => {
          const at = [r() * 100, r() * 10, r() * 100];
          const size = 1 + r() * 25;
          return { min: at, max: at.map((v) => v + size) };
        });
        sweep.add(boxes);
        fresh.push(boxes);
        waiting.push(boxes);
        for (const i of inside(boxes)) {
          must.add(i);
          may.add(i);
        }
        steps = 0;
      } else if (what < 0.28) {
        now = probes(r, 20 + Math.floor(r() * 600));
        sweep.follow(now.positions, now.around);
        heard = new Set();
        must = new Set(fresh.flatMap(inside));
        may = new Set(waiting.flatMap(inside));
        steps = 0;
      } else if (sweep.waiting) {
        sweep.step((i) => void heard.add(i));
        steps += 1;
        fresh = [];
      }
      if (sweep.waiting) {
        // One round after the last of them came, wherever the sweep was.
        expect(steps).toBeLessThanOrEqual(now.around.length / 6 / STEP);
        continue;
      }
      expect([...must].filter((i) => !heard.has(i))).toEqual([]);
      expect([...heard].filter((i) => !may.has(i))).toEqual([]);
      if (waiting.length > 0) rounds += 1;
      must = new Set();
      may = new Set();
      heard = new Set();
      waiting = [];
    }
    expect(rounds).toBeGreaterThan(5);
  });

  it('what marks everything is all there is to do; dropped, or without a probe, nothing waits', () => {
    const r = mulberry32(3);
    const sweep = new ProbeMarksSweep();
    sweep.add(null);
    expect(sweep.waiting).toBe(false);
    const { positions, around } = probes(r, 200);
    sweep.follow(positions, around);
    sweep.add([]);
    expect(sweep.waiting).toBe(false);
    sweep.add([{ min: [0, 0, 0], max: [9, 9, 9] }]);
    sweep.step(() => {});
    sweep.add(null);
    const heard: number[] = [];
    while (sweep.waiting) sweep.step((i) => heard.push(i));
    expect(heard.sort((a, b) => a - b)).toEqual(Array.from({ length: positions.length / 3 }, (_, i) => i));
    sweep.add(null);
    sweep.drop();
    expect(sweep.waiting).toBe(false);
    sweep.add(null);
    sweep.follow(new Float32Array(0), new Float32Array(0));
    expect(sweep.waiting).toBe(false);
  });
});
