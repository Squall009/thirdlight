/**
 * The sea past the far nodes on made masks: a world's region files name the region columns covered; the gap
 * rectangles cover exactly the sea columns of the region columns no file covers (their area the gaps' sea columns,
 * none over a covered region column, none over land), and carry the sea's level and fluid; a batch carries the sea
 * once with the far change that finds it, again only when it changed, and a world with no sea sends none.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid } from './coords';
import { ChunkDrawBatcher, type ChunkDrawBatch, type ChunkDrawFeed } from './chunk-batch';
import type { FarEvent } from './far-field';
import { seaMaskAt, type SeaMask } from './far-liquid';
import { farSeaSource, farSeaWire, type FarSeaSource } from './far-sea';
import { regionFileName } from './region-file';

const grid = chunkGrid(32);
/** 512-cell regions: 128 mask columns a side. */
const PER = 128;

/** A mask over 3 × 2 region columns from (−1, 0), sea everywhere but a `land` square in each region column. */
function mask(land: (x: number, z: number) => boolean): SeaMask {
  const width = 3 * PER;
  const depth = 2 * PER;
  const bits = new Uint8Array(Math.ceil((width * depth) / 8));
  for (let k = 0; k < depth; k++) for (let i = 0; i < width; i++) {
    if (land(i - PER, k)) continue;
    const b = k * width + i;
    bits[b >> 3]! |= 1 << (b & 7);
  }
  return { revision: 1, x0: -PER, z0: 0, width, depth, bits };
}

/** Land: a 10 × 6 island in the middle of each region column. */
const island = (x: number, z: number): boolean => {
  const i = ((x % PER) + PER) % PER;
  const k = z % PER;
  return i >= 60 && i < 70 && k >= 40 && k < 46;
};

describe('the sea past the far nodes', () => {
  it('fills the sea columns of the region columns no file covers, and nothing else', () => {
    // Files over region columns (−1, 0), (1, 0) and (0, 1): (0, 0), (−1, 1) and (1, 1) are gaps.
    const names = [regionFileName('stacked', -1, 0, 0), regionFileName('stacked', 1, -1, 0), regionFileName('stacked', 0, 0, 1), 'not-a-region.bin'];
    const m = mask(island);
    const s = farSeaSource(grid, 'stacked', 512, names, { level: 3.5, material: 7 }, m);
    expect([...s.regions].sort()).toEqual(['-1,0', '0,1', '1,0']);
    expect(s.regionCells).toBe(512);
    const w = farSeaWire(s);
    expect([w.material, w.levelM, ...w.box]).toEqual([7, 3.5, -PER, 0, 3 * PER, 2 * PER]);
    const seen = new Map<string, number>();
    let area = 0;
    for (let r = 0; r < w.gaps.length; r += 4) {
      for (let k = w.gaps[r + 1]!; k < w.gaps[r + 3]!; k++) for (let i = w.gaps[r]!; i < w.gaps[r + 2]!; i++) {
        const x = i - PER;
        const key = `${x},${k}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
        area++;
        expect(seaMaskAt(m, x, k), `column ${key} is sea`).toBe(true);
        expect(s.regions.has(`${Math.floor(x / PER)},${Math.floor(k / PER)}`), `column ${key} is in a gap`).toBe(false);
      }
    }
    expect([...seen.values()].every((n) => n === 1), 'each column once').toBe(true);
    // Three gap region columns, each all sea but its island.
    expect(area).toBe(3 * (PER * PER - 60));
    // Rows merge: about one rectangle per side of each island, not one a row.
    expect(w.gaps.length / 4).toBeLessThanOrEqual(3 * 4);
  });

  it('a world whose files cover its whole box leaves no gap', () => {
    const names: string[] = [];
    for (let rx = -1; rx <= 1; rx++) for (let rz = 0; rz <= 1; rz++) names.push(regionFileName('column', rx, 0, rz));
    expect(farSeaWire(farSeaSource(grid, 'column', 512, names, { level: 0, material: 7 }, mask(island))).gaps.length).toBe(0);
  });

  it('a batch carries the sea with the far change that finds it, again only when it changed; no sea, none', () => {
    const batches: ChunkDrawBatch[] = [];
    const listeners: Array<(e: FarEvent) => void> = [];
    let sea: FarSeaSource | null = null;
    const feed = { grid, on: () => undefined, far: { on: (l: (e: FarEvent) => void) => listeners.push(l), gpuBytes: 0, sea: () => sea } } as unknown as ChunkDrawFeed;
    const b = new ChunkDrawBatcher('w', feed, 32, (batch) => batches.push(batch), { schedule: (flush) => flush() });
    const far = (seq: number): void => {
      for (const l of listeners) l({ type: 'far', seq, added: [{ level: 4, nx: 0, ny: 0, nz: 0 }], removed: [] });
    };
    far(1);
    expect(batches.at(-1)!.far!.sea, 'no sea: nothing about it').toBeUndefined();
    sea = farSeaSource(grid, 'column', 512, [regionFileName('column', 0, 0, 0)], { level: 2, material: 9 }, mask(island));
    far(2);
    expect(batches.at(-1)!.far!.sea?.material).toBe(9);
    far(3);
    expect(batches.at(-1)!.far!.sea, 'unchanged: not sent again').toBeUndefined();
    sea = null;
    far(4);
    expect(batches.at(-1)!.far!.sea, 'gone: null').toBeNull();
    b.close();
  });
});
