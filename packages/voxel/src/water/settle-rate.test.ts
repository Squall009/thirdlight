import { describe, expect, it } from 'vitest';
import { recordValue, SHAPE_FULL, valueShape, VOXEL_ROLE } from '../record';
import { liquidValue } from './level-fill';
import { FluidSettle, SETTLE_LEVEL_SEARCH_CELLS, SETTLE_LOOKS_PER_TICK, SETTLE_SEARCH_CELLS_PER_TICK } from './settle';

const LAVA = 41;
const SLOW = 42;
const ROCK = recordValue(7, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const k = (x: number, y: number, z: number): string => `${x},${y},${z}`;

describe('the settle\'s bound in a large active set', () => {
  it('keeps moving: lava waiting on its rate moves though the bound carries it to every other tick', () => {
    // On a floor walled round, two sheets of one tick's looks each, split by a wall at z 64: lava (rate 0.05) in
    // z 0–63 and a slower liquid (0.001) in z 65–128, each a checkerboard of full cells beside cells of one step, so
    // every full cell waits on its rate. Only the full cells are woken: the active set is exactly two ticks' looks, in
    // key order the lava first, so the bound looks at the lava on odd ticks only and at the slow liquid on even ones.
    const W = 256;
    const now = new Map<string, number>();
    const full: [number, number][] = [];
    for (let x = -1; x <= W; x++) for (let z = -1; z <= 129; z++) {
      now.set(k(x, 0, z), ROCK);
      if (x < 0 || x >= W || z < 0 || z === 64 || z > 128) {
        now.set(k(x, 1, z), ROCK);
        continue;
      }
      const top = (x + z) % 2 === 0;
      now.set(k(x, 1, z), liquidValue(z < 64 ? LAVA : SLOW, top ? SHAPE_FULL : 1));
      if (top) full.push([x, z]);
    }
    const read = (x: number, y: number, z: number): number => now.get(k(x, y, z)) ?? 0;
    const s = new FluidSettle({ value: read, base: read }, 5, (m) => (m === LAVA ? 0.05 : 0.001));
    for (const [x, z] of full) s.wake(x, 1, z);
    expect(s.activeCount).toBe(2 * SETTLE_LOOKS_PER_TICK);
    for (let t = 0; t < 200; t++) {
      const w = s.tick();
      for (let i = 0; i < w.values.length; i++) now.set(k(w.cells[3 * i]!, w.cells[3 * i + 1]!, w.cells[3 * i + 2]!), w.values[i]!);
    }
    let moved = 0;
    let lava = 0;
    for (const [x, z] of full) {
      if (z >= 64) continue;
      lava++;
      if (valueShape(read(x, 1, z)) < SHAPE_FULL) moved++;
    }
    expect(lava).toBe(SETTLE_LOOKS_PER_TICK);
    // 100 looks each at a rate of 0.05: every full lava cell has had its turn to move.
    expect(moved, `lava cells that moved in 200 ticks (of ${lava})`).toBe(lava);
  });

  it('bounds the cells a tick\'s level searches read: a wide surface a step off level, every cell searching, sleeps over more ticks', () => {
    // A closed pool 64 × 64 holding water in a checkerboard of 9 and 8 steps: level within a step, so nothing moves,
    // but every cell has a neighbour a step off and searches its whole surface (past the search's bound) for a place.
    const N = 64;
    const now = new Map<string, number>();
    for (let x = -1; x <= N; x++) for (let z = -1; z <= N; z++) {
      now.set(k(x, 0, z), ROCK);
      now.set(k(x, 1, z), x < 0 || x >= N || z < 0 || z >= N ? ROCK : liquidValue(40, (x + z) % 2 === 0 ? 9 : 8));
    }
    const read = (x: number, y: number, z: number): number => now.get(k(x, y, z)) ?? 0;
    const s = new FluidSettle({ value: read, base: read }, 5, () => 1);
    s.wakeBox({ minX: 0, maxX: N - 1, minY: 1, maxY: 1, minZ: 0, maxZ: N - 1 });
    let ticks = 0;
    for (; ticks < 2000 && !s.asleep; ticks++) expect(s.tick().values.length).toBe(0);
    expect(s.asleep, `asleep after ${ticks} ticks`).toBe(true);
    expect(s.stats.moved).toBe(0);
    expect(s.stats.searched, 'every cell searched').toBeGreaterThan(N * N * SETTLE_LEVEL_SEARCH_CELLS);
    // A search reads its bound and the last cell's neighbours at most; the look that crosses the tick's bound finishes its two.
    expect(s.stats.searchedMax, 'a tick\'s looks read at most the bound and the searches of the look that crosses it').toBeLessThanOrEqual(SETTLE_SEARCH_CELLS_PER_TICK + 2 * (SETTLE_LEVEL_SEARCH_CELLS + 4));
    process.stderr.write(`${JSON.stringify({ ticks, searched: s.stats.searched, searchedMax: s.stats.searchedMax })}\n`);
  });
});
