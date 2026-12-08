/**
 * The far gas channel's bytes and rules on made cases: the blob round-trips and refuses another version, a length off
 * its edge and palette, and a palette index past its palette; a 2 m column spans the highest gas run of each of its
 * 4 × 4 cell columns, from level-0 cells (a bank one cell deep the 2 m level would lose is kept), bottom the lowest,
 * top the highest, the density the mean over their cells, the gas holding most of the amount; a run lands in the node
 * holding its top cell, clipped at that node's bottom; a coarser level joins the 2 × 2 columns under it across both
 * child rows (bottom rounded down, top up); boxes cover each gas column once.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, localIndex } from './coords';
import { createDenseChunk } from './dense-chunk';
import { decodeFarGasChannel, emptyFarGasChannel, encodeFarGasChannel, FAR_GAS_CHANNEL_VERSION } from './far-gas';
import { FAR_GAS_BOX_FIELDS, farGasBoxes, farGasLevels, farGasParent, FarGasTops } from './far-gas-build';
import { SHAPE_FULL, VOXEL_ROLE } from './record';

const grid = chunkGrid(32);

/** A chunk's cells with `put(x, y, z)` giving each cell's [role, shape, material] (local cells), the rest air. */
function chunk(put: (x: number, y: number, z: number) => readonly [number, number, number] | null): ReturnType<typeof createDenseChunk> {
  const c = createDenseChunk(grid);
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < 32; y++) {
    const v = put(x, y, z);
    if (v === null) continue;
    const i = localIndex(grid, x, y, z);
    c.role[i] = v[0];
    c.shape[i] = v[1];
    c.material[i] = v[2];
  }
  return c;
}

const ROCK = 3;
const MIST = 9;
const SMOKE = 7;

describe('the far gas channel bytes', () => {
  it('round-trips, four bytes a column and a palette, and refuses another version, a wrong length or a palette index past it', () => {
    const c = emptyFarGasChannel(32);
    c.bottom[5] = 2;
    c.top[5] = 40;
    c.density[5] = 128;
    c.material[5] = MIST;
    c.bottom[700] = 0;
    c.top[700] = 255;
    c.density[700] = 255;
    c.material[700] = SMOKE;
    const b = encodeFarGasChannel(c);
    expect(b.length, 'version, palette length, two ids, 1,024 columns of 4 bytes').toBe(2 + 2 * 2 + 1024 * 4);
    expect(b[0]).toBe(FAR_GAS_CHANNEL_VERSION);
    expect(decodeFarGasChannel(b, 32)).toEqual(c);
    const other = b.slice();
    other[0] = FAR_GAS_CHANNEL_VERSION + 1;
    expect(() => decodeFarGasChannel(other, 32)).toThrow(/version/);
    expect(() => decodeFarGasChannel(b.subarray(0, b.length - 1), 32)).toThrow(/bytes, not/);
    expect(() => decodeFarGasChannel(b, 16)).toThrow(/bytes, not/);
    const past = b.slice();
    past[2 + 2 * 2 + 5 * 4 + 3] = 3;
    expect(() => decodeFarGasChannel(past, 32)).toThrow(/names gas 3 of a palette of 2/);
    const many = emptyFarGasChannel(32);
    for (let i = 0; i < 256; i++) many.material[i] = 100 + i;
    expect(() => encodeFarGasChannel(many)).toThrow(/more than 255/);
  });
});

describe('the far gas channel from cells', () => {
  it("a 2 m column spans its cell columns' highest runs, from level-0 cells; the gas holding most of the amount", () => {
    const tops = new FarGasTops(grid, 0, 0, 128);
    // Chunk (0, 0, 0): ground to row 3. Column 0 (cells x, z 0–3): mist rows 4–7 at density 15 over x 0, a one-cell
    // layer at row 4 density 3 over x 1 (what the 2 m level loses), smoke rows 4–5 density 15 over x 2 (less amount
    // than the mist's), and over x 3 a cellar's mist (rows 4–5) under a roof at row 10 with a higher, thinner run
    // (rows 12–13, density 5): the highest run is the column's.
    tops.add(0, 0, 0, chunk((x, y, z) => {
      if (y <= 3) return [VOXEL_ROLE.terrain, SHAPE_FULL, ROCK];
      if (z !== 0) return null;
      if (x === 0 && y <= 7) return [VOXEL_ROLE.gas, SHAPE_FULL, MIST];
      if (x === 1 && y === 4) return [VOXEL_ROLE.gas, 3, MIST];
      if (x === 2 && y <= 5) return [VOXEL_ROLE.gas, SHAPE_FULL, SMOKE];
      if (x === 3 && y <= 5) return [VOXEL_ROLE.gas, SHAPE_FULL, MIST];
      if (x === 3 && y === 10) return [VOXEL_ROLE.roof, SHAPE_FULL, ROCK];
      if (x === 3 && (y === 12 || y === 13)) return [VOXEL_ROLE.gas, 5, MIST];
      // A one-cell layer alone in column 1 (cells x 4–7).
      if (x === 5 && y === 4) return [VOXEL_ROLE.gas, 2, MIST];
      return null;
    }));
    expect(tops.runAt(3, 0), 'the highest run, over the roof').toMatchObject({ bottom: 12, top: 13, sum: 10 });
    expect(tops.runAt(1, 1)).toBeNull();
    const [c] = tops.channels(2);
    expect(c!.node).toEqual({ level: 2, nx: 0, ny: 0, nz: 0 });
    // Bottom row 4 (2 eighths a cell at 4 cells a column: 8), top row 13's top face (14 × 2 = 28).
    expect([c!.channel.bottom[0], c!.channel.top[0]]).toEqual([8, 28]);
    // Cells 4 + 1 + 2 + 2 = 9, densities 60 + 3 + 30 + 10 = 103: mean 103 / 9 of 15.
    expect(c!.channel.density[0]).toBe(Math.round((103 / 9 / SHAPE_FULL) * 255));
    expect(c!.channel.material[0], 'mist 73 against smoke 30').toBe(MIST);
    expect([c!.channel.bottom[1], c!.channel.top[1], c!.channel.density[1], c!.channel.material[1]], 'a one-cell layer kept').toEqual([8, 10, Math.round((2 / SHAPE_FULL) * 255), MIST]);
    expect(c!.channel.material.filter((m) => m !== 0).length).toBe(2);
  });

  it('a run joined across chunks read in any order; it lands in the node of its top cell, clipped at its bottom', () => {
    const tops = new FarGasTops(grid, 0, 0, 128);
    // Mist rows 120–135 over x, z 0–3: the top cell (135) in node row 1 at level 2 (128 cells), its bottom in row 0.
    // The upper chunk read first.
    tops.add(0, 4, 0, chunk((x, y, z) => (x < 4 && z < 4 && y <= 7 ? [VOXEL_ROLE.gas, 6, MIST] : null)));
    tops.add(0, 3, 0, chunk((x, y, z) => (x < 4 && z < 4 && y >= 24 ? [VOXEL_ROLE.gas, 6, MIST] : null)));
    expect(tops.runAt(0, 0)).toMatchObject({ bottom: 120, top: 135, sum: 96 });
    const [c] = tops.channels(2);
    expect(c!.node).toEqual({ level: 2, nx: 0, ny: 1, nz: 0 });
    expect([c!.channel.bottom[0], c!.channel.top[0]], 'clipped to the node bottom; top 136 − 128 = 8 cells').toEqual([0, 16]);
  });

  it('a coarser level joins the 2 × 2 columns under it across both child rows; boxes cover each column once', () => {
    const low = emptyFarGasChannel(32);
    low.bottom[0] = 3;
    low.top[0] = 9;
    low.density[0] = 100;
    low.material[0] = MIST;
    const high = emptyFarGasChannel(32);
    high.bottom[1] = 0;
    high.top[1] = 5;
    high.density[1] = 200;
    high.material[1] = SMOKE;
    const parent = farGasParent({ level: 3, nx: 0, ny: 0, nz: 0 }, 32, (n) => (n.nx === 0 && n.nz === 0 ? (n.ny === 0 ? low : n.ny === 1 ? high : null) : null));
    // In the child's eighths from the parent's bottom: 3 … 9 and 256 … 261; halved, bottom down and top up.
    expect([parent!.bottom[0], parent!.top[0]]).toEqual([1, 131]);
    // Weighed by height: (100 × 6 + 200 × 5) / 11.
    expect(parent!.density[0]).toBe(Math.round((100 * 6 + 200 * 5) / 11));
    expect(parent!.material[0], 'mist 600 against smoke 1,000').toBe(SMOKE);
    expect(parent!.material.filter((m) => m !== 0).length).toBe(1);
    const levels = farGasLevels([{ node: { level: 2, nx: 0, ny: 0, nz: 0 }, channel: low }], 32, 2, 4);
    expect(levels.map((l) => l.node.level)).toEqual([2, 3, 4]);
    expect([levels[2]!.channel.bottom[0], levels[2]!.channel.top[0]]).toEqual([0, 3]);

    const ch = emptyFarGasChannel(32);
    for (let z = 2; z < 9; z++) for (let x = 3; x < 20; x++) {
      const i = z * 32 + x;
      ch.material[i] = x < 10 ? MIST : SMOKE;
      ch.bottom[i] = 4;
      ch.top[i] = z < 5 ? 40 : 41;
      ch.density[i] = 90;
    }
    const r = farGasBoxes(ch);
    const seen = new Uint8Array(1024);
    for (let i = 0; i < r.length; i += FAR_GAS_BOX_FIELDS) {
      for (let z = r[i + 1]!; z < r[i + 3]!; z++) for (let x = r[i]!; x < r[i + 2]!; x++) {
        seen[z * 32 + x]!++;
        const j = z * 32 + x;
        expect([ch.bottom[j], ch.top[j], ch.density[j], ch.material[j]]).toEqual([r[i + 4], r[i + 5], r[i + 6], r[i + 7]]);
      }
    }
    expect([...seen].every((n, i) => n === (ch.material[i] !== 0 ? 1 : 0))).toBe(true);
    expect(r.length / FAR_GAS_BOX_FIELDS).toBe(4);
  });

  it('a chunk column is closed once each of its cell columns found its highest run with a cell under it read: rows below add nothing', () => {
    const tops = new FarGasTops(grid, 0, 0, 64);
    // Chunk column (0, 0): every cell column holds mist at rows 40-45 (chunk row 1) over rock; (1, 0) holds none.
    const fog = chunk((_x, y) => (y >= 8 && y <= 13 ? [VOXEL_ROLE.gas, 6, MIST] : null));
    tops.add(0, 1, 0, fog);
    tops.add(1, 1, 0, chunk(() => null));
    expect(tops.closed(0, 0, 32), 'the run starts at row 40, read to row 32').toBe(true);
    expect(tops.closed(1, 0, 32), 'no gas: read to the bottom').toBe(false);
    // A run reaching the bottom of what was read is not closed: the cells under it may be its.
    const low = new FarGasTops(grid, 0, 0, 32);
    low.add(0, 1, 0, chunk((_x, y) => (y <= 3 ? [VOXEL_ROLE.gas, 6, MIST] : null)));
    expect(low.closed(0, 0, 32)).toBe(false);
    low.add(0, 0, 0, chunk((_x, y) => (y >= 30 ? [VOXEL_ROLE.gas, 4, MIST] : [VOXEL_ROLE.terrain, SHAPE_FULL, ROCK])));
    expect(low.closed(0, 0, 0)).toBe(true);
    expect(low.runAt(5, 5)).toMatchObject({ bottom: 30, top: 35 });
  });
});
