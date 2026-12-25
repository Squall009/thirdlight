import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { BlockTable, PageWords } from './block-table';
import { BrickCells, coarsestSide, type BrickBox } from './probe-brick-cells';
import { brickMapAt, brickSide, buildBrickMap, NO_BRICK, onBrickLattice } from './probe-bricks';
import { shaderBrickAt } from './probe-tables-fixture';

const SPACING = 2;
const TOP = coarsestSide(SPACING);

interface Brick extends BrickBox {
  readonly row: number;
  readonly side: number;
}

/** A page table counting what is written into it. */
class CountedWords extends PageWords {
  written = 0;
  override write(at: number, from: Uint32Array, start: number, count: number): void {
    this.written += count;
    super.write(at, from, start, count);
  }
}

/** The map beside the bricks it was given, and what the shader reads of it. */
class Kept {
  readonly page = new CountedWords(16);
  readonly cells = new BrickCells(new BlockTable(this.page, 0), TOP);
  readonly bricks = new Map<string, Brick>();

  put(level: number, at: readonly number[], row: number): void {
    const side = brickSide(SPACING, level);
    const min = at.map((v) => v * side);
    const b = { min, max: min.map((v) => v + side), row, side };
    this.bricks.set(`${level}:${at.join()}`, b);
    this.cells.put(b, row);
  }

  take(key: string): void {
    this.cells.take(this.bricks.get(key)!);
    this.bricks.delete(key);
  }

  /** The row the shader finds at `p`. */
  shown(p: readonly number[]): number {
    return shaderBrickAt(new Float32Array(this.page.words.buffer), this.cells.grid, p);
  }

  /** The row of the finest brick holding `p`, by looking at every one. */
  finest(p: readonly number[]): number {
    let best: Brick | null = null;
    for (const b of this.bricks.values()) if ([0, 1, 2].every((a) => p[a]! >= b.min[a]! && p[a]! < b.max[a]!) && (best === null || b.side < best.side)) best = b;
    return best?.row ?? NO_BRICK;
  }
}

describe('the bricks\' map kept up as bricks come and go', () => {
  it('reads at every place what a map made of all of them at once says, whatever the order they came and went in', () => {
    const r = mulberry32(21);
    const k = new Kept();
    let row = 0;
    const free: number[] = [];
    for (let round = 0; round < 60; round += 1) {
      for (let n = 0; n < 12; n += 1) {
        const level = Math.floor(r() * 3);
        const span = [14, 5, 2][level]!;
        const at = [0, 1, 2].map(() => Math.floor((r() - 0.5) * span));
        const key = `${level}:${at.join()}`;
        if (k.bricks.has(key)) {
          free.push(k.bricks.get(key)!.row);
          k.take(key);
        } else k.put(level, at, free.pop() ?? row++);
      }
      // Now and then most of them go: whole cells empty, and the grid spans fewer.
      if (round % 15 === 14) for (const key of [...k.bricks.keys()]) if (r() < 0.9) (free.push(k.bricks.get(key)!.row), k.take(key));
      k.cells.flush();
      const cubes = [...k.bricks.values()];
      const { grid } = k.cells;
      const whole = buildBrickMap(cubes.map((b) => ({ min: b.min, side: b.side, id: b.row })));
      for (let i = 0; i < 300; i += 1) {
        const p = [0, 1, 2].map(() => (r() - 0.5) * 110);
        const hi = grid.origin.map((o, a) => o + grid.dims[a]! * TOP - 1e-3);
        const held = p.map((v, a) => Math.min(hi[a]!, Math.max(grid.origin[a]!, v)));
        const want = cubes.length === 0 ? NO_BRICK : k.finest(held);
        expect(k.shown(p)).toBe(want);
        // The map of the live probes' own look-ups spans the same places where a coarsest brick is there.
        if (whole.top === TOP && cubes.length > 0) expect(brickMapAt(whole, held)).toBe(want);
      }
    }
  });

  it('writes the places a brick changes, not the map', () => {
    const k = new Kept();
    let row = 0;
    for (let x = -4; x < 4; x += 1) for (let z = -4; z < 4; z += 1) k.put(2, [x, 0, z], row++);
    for (let x = 0; x < 60; x += 1) for (let z = 0; z < 60; z += 1) k.put(0, [x - 30, 0, z - 30], row++);
    k.cells.flush();
    const whole = k.page.written;
    expect(whole).toBeGreaterThan(150_000);
    k.page.written = 0;
    k.take('0:3,0,3');
    k.put(0, [4, 1, 4], row++);
    k.cells.flush();
    // The two places (within one cell's table: from the first to the last that changed), no more.
    expect(k.page.written).toBeLessThan(400);
    k.page.written = 0;
    k.cells.flush();
    expect(k.page.written).toBe(0);
  });

  it('gives back what it took: bricks coming and going for long take no more room', () => {
    const r = mulberry32(4);
    const k = new Kept();
    const turn = (): void => {
      for (let n = 0; n < 40; n += 1) k.put(n % 3, [Math.floor((r() - 0.5) * [54, 18, 6][n % 3]!), 0, n], n);
      k.cells.flush();
      for (const key of [...k.bricks.keys()]) k.take(key);
      k.cells.flush();
    };
    for (let i = 0; i < 20; i += 1) turn();
    const room = k.page.words.length;
    for (let i = 0; i < 200; i += 1) turn();
    expect(k.page.words.length).toBe(room);
    expect(k.cells.grid.dims).toEqual([0, 0, 0]);
    expect(k.shown([1, 1, 1])).toBe(NO_BRICK);
  });

  it('a cube is a brick\'s where it stands on a level\'s lattice', () => {
    const at = (min: number[], side: number): boolean => onBrickLattice(min, min.map((v) => v + side), SPACING);
    expect([at([6, 0, -12], 6), at([-18, 36, 0], 18), at([54, 0, 0], 54)]).toEqual([true, true, true]);
    expect([at([1, 0, 0], 6), at([6, 0, 0], 18), at([0, 0, 0], 12), at([0, 0, 0], 3)]).toEqual([false, false, false, false]);
    expect(onBrickLattice([0, 0, 0], [6, 6, 5], SPACING)).toBe(false);
  });
});
