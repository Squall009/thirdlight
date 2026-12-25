/**
 * The probes' records over one placement after another (`probe-records.ts`): each probe that stays has what was
 * written of it last, also while the copy was made, and a new one nothing, whatever the memory held before.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { ProbeRecords } from './probe-records';

const SIZE = 3;

describe("the probes' records as the probes are placed again", () => {
  it('those that stay keep what was written last, also during the copy; new ones start with nothing', () => {
    const r = mulberry32(29);
    const records = new ProbeRecords(SIZE);
    /** Which probe is where, and what was written of it last. */
    let names: number[] = [];
    const light = new Map<number, number>();
    let named = 0;
    let given = 0;
    const write = (i: number): void => {
      given += 1;
      records.now.fill(given, i * SIZE, (i + 1) * SIZE);
      records.wrote(i);
      light.set(names[i]!, given);
    };
    const memories = new Set<ArrayBufferLike>();
    let steps = 0;
    for (let k = 0; k < 14; k += 1) {
      // Some leave and others come, one by one and whole stretches of them; now and then most are gone.
      const next: number[] = [];
      const was: number[] = [];
      const come = (n: number): void => {
        for (; n > 0; n -= 1) {
          next.push((named += 1));
          was.push(-1);
        }
      };
      const change = k % 5 === 4 ? 0.02 : 0.003;
      if (k === 0) come(40_000);
      for (let i = 0; i < names.length; i += 1) {
        const what = r();
        if (what < change) i += Math.floor(r() * 300);
        else if (what < change * 1.5) come(Math.floor(r() * 200));
        else {
          next.push(names[i]!);
          was.push(i);
        }
      }
      if (k % 5 === 0) come(20_000);
      const became = new Int32Array(names.length).fill(-1);
      was.forEach((o, i) => {
        if (o >= 0) became[o] = i;
      });
      const copy = records.carry(Int32Array.from(was));
      let carried = copy.next();
      for (; carried.done !== true; carried = copy.next()) {
        steps += 1;
        for (let n = 0; n < 20 && names.length > 0; n += 1) write(Math.floor(r() * names.length));
      }
      records.put(carried.value, became);
      names = next;
      memories.add(records.now.buffer);
      expect(records.now.length).toBe(names.length * SIZE);
      const wrong = names.filter((name, i) => [0, 1, 2].some((c) => records.now[i * SIZE + c] !== (light.get(name) ?? 0)));
      expect(wrong).toEqual([]);
      // The runs name each that stays once.
      const { runs } = carried.value;
      const kept: [number, number][] = [];
      for (let at = 0; at < runs.length; at += 3) for (let n = 0; n < runs[at + 2]!; n += 1) kept.push([runs[at]! + n, runs[at + 1]! + n]);
      expect(kept).toEqual(was.flatMap((o, i) => (o >= 0 ? [[i, o]] : [])));
      // Written between two placements.
      for (let n = 0; n < 5000; n += 1) write(Math.floor(r() * names.length));
    }
    expect(steps).toBeGreaterThan(40);
    // Two that take turns, and larger ones as more probes came.
    expect(memories.size).toBeLessThan(10);
  });

  it('a copy given up leaves the records as they are, and the next one has room of its own', () => {
    const records = new ProbeRecords(SIZE);
    const all = (n: number): Int32Array => Int32Array.from({ length: n }, (_, i) => i);
    const place = (was: Int32Array, became: Int32Array): void => {
      const copy = records.carry(was);
      let c = copy.next();
      while (c.done !== true) c = copy.next();
      records.put(c.value, became);
    };
    place(new Int32Array(20_000).fill(-1), new Int32Array(0));
    records.now.forEach((_, i) => (records.now[i] = i));
    place(all(20_000), all(20_000));
    const given = records.carry(all(20_000));
    given.next();
    place(all(20_000), all(20_000));
    records.now.fill(7);
    // The one given up goes on all the same.
    while (given.next().done !== true);
    expect(records.now.every((v) => v === 7)).toBe(true);
    place(new Int32Array(0), new Int32Array(20_000).fill(-1));
    expect(records.now.length).toBe(0);
  });
});
