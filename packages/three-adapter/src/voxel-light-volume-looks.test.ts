/** The bricks' colour and glow words as the light volume writes them: each as its cells one by one have it, and as few writes as their slots allow. */
import { describe, expect, it } from 'vitest';

import { VolumeColourCache, volumeCellColour, type VolumeChunkGrid } from './voxel-light-volume-colours';
import { VOLUME_BRICK_VOLUME, VOLUME_BRICKS_PER_ROW, VOLUME_CHUNK_EDGE, VOLUME_GRID_SIDE, volumeRowRuns, volumeStripBoxes } from './voxel-light-volume-layout';
import { VolumeLookWatch, type VolumeLookBrick } from './voxel-light-volume-looks';
import type { VoxelMaterialLook } from './voxel-surface';

const GLOWS = 9;
const look = (m: number): VoxelMaterialLook => (m === GLOWS ? { colour: 0xffffff, pattern: 0, glow: [2, 1, 0] } : { colour: 0x203040 * m + 0x112233, pattern: 0 });

/** A chunk's grid of holes and materials 1 … 5, the same for the same seed. */
function speckled(seed: number): Uint16Array {
  let s = seed;
  const next = (): number => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  return Uint16Array.from({ length: VOLUME_GRID_SIDE ** 3 }, () => (next() < 0.6 ? 0 : 1 + Math.floor(next() * 5)));
}

/** What was written to each slot, and how many writes that took. */
function written(): { readonly albedo: Map<number, number[]>; readonly glow: Map<number, number[]>; writes: number; writeAlbedo(slot: number, words: Uint32Array): void; writeGlow(slot: number, words: Uint32Array): void } {
  const albedo = new Map<number, number[]>();
  const glow = new Map<number, number[]>();
  return {
    albedo,
    glow,
    writes: 0,
    writeAlbedo(slot, words) {
      this.writes++;
      for (let o = 0; o < words.length; o += VOLUME_BRICK_VOLUME) albedo.set(slot + o / VOLUME_BRICK_VOLUME, [...words.subarray(o, o + VOLUME_BRICK_VOLUME)]);
    },
    writeGlow(slot, words) {
      glow.set(slot, [...words]);
    },
  };
}

describe('the light volume\'s colours of bricks', () => {
  it('are those of their cells, in every chunk and on both sides of its borders', () => {
    const grids = new Map<string, VolumeChunkGrid>([['0,0,0', speckled(1)], ['-1,-1,-1', speckled(2)], ['1,0,0', 3]]);
    const bricks: VolumeLookBrick[] = [[0, 0, 0], [7, 7, 7], [3, 0, 5], [-1, -1, -1], [-8, -8, -8], [-5, -2, -7], [8, 0, 0], [20, 0, 0]].map(([bx, by, bz], i) => ({ bx: bx!, by: by!, bz: bz!, slot: 100 - 2 * i }));
    const watch = new VolumeLookWatch(grids);
    watch.changed(look, null, []);
    const gpu = written();
    watch.write(bricks, grids, look, null, gpu, 24);
    const colours = new VolumeColourCache(look, null);
    for (const { bx, by, bz, slot } of bricks) {
      const c = [bx, by, bz].map((b) => Math.floor((b * 4) / VOLUME_CHUNK_EDGE));
      const g = grids.get(c.join());
      const cells = Array.from({ length: VOLUME_BRICK_VOLUME }, (_, i) => (g instanceof Uint16Array ? volumeCellColour(g, c, bx * 4 + (i & 3), by * 4 + ((i >> 2) & 3), bz * 4 + (i >> 4), colours) : 0));
      expect(gpu.albedo.get(slot), `brick ${bx}, ${by}, ${bz}`).toEqual(cells);
    }
    expect(gpu.albedo.get(100)!.filter((w) => w !== 0).length).toBeGreaterThan(20);
    expect(gpu.glow.size).toBe(0);
  });

  it('go up in one write for slots side by side, in whatever order the bricks came; one waiting for a slot in none', () => {
    const grids = new Map<string, VolumeChunkGrid>([['0,0,0', speckled(3)]]);
    const gpu = written();
    const slots = [12, 3, 5, -1, 4, 13, 40];
    new VolumeLookWatch(grids).write(slots.map((slot, i) => ({ bx: i, by: 1, bz: 2, slot })), grids, look, null, gpu, 24);
    expect([...gpu.albedo.keys()]).toEqual([3, 4, 5, 12, 13, 40]);
    expect(gpu.writes).toBe(3);
  });

  it('come with a glow where a cell lies beside one that glows, and take it from a slot whose next brick has none', () => {
    const grid = new Uint16Array(VOLUME_GRID_SIDE ** 3);
    grid[(6 * VOLUME_GRID_SIDE + 6) * VOLUME_GRID_SIDE + 6] = GLOWS;
    const grids = new Map<string, VolumeChunkGrid>([['0,0,0', grid]]);
    const watch = new VolumeLookWatch(grids);
    watch.changed(look, null, []);
    const gpu = written();
    // Cell (5, 5, 5) of the chunk glows: the six cells round it take its glow, all of them in its own brick.
    watch.write([{ bx: 1, by: 1, bz: 1, slot: 7 }, { bx: 3, by: 1, bz: 1, slot: 8 }], grids, look, null, gpu, 24);
    expect([...gpu.glow.keys()]).toEqual([7]);
    expect(gpu.glow.get(7)!.filter((w) => w !== 0)).toHaveLength(6);
    expect(watch.glowing).toBe(true);
    watch.write([{ bx: 3, by: 1, bz: 1, slot: 7 }], grids, look, null, gpu, 24);
    expect(gpu.glow.get(7)!.every((w) => w === 0)).toBe(true);
    expect(watch.glowing).toBe(false);
  });
});

describe('the boxes of a strip a slot', () => {
  it('hold every slot once, in order, with whole rows as one', () => {
    const row = VOLUME_BRICKS_PER_ROW;
    for (const [slot, count, boxes] of [[0, 1, 1], [3, 5, 1], [0, row, 1], [0, 3 * row, 1], [row - 2, 4, 2], [5, 4 * row, 3], [2 * row, 2 * row + 3, 2]] as const) {
      const held = volumeStripBoxes(slot, count);
      expect(held).toHaveLength(boxes);
      const slots = held.flatMap(({ from, slots: n, x, y, width, height }) => {
        expect(n * VOLUME_BRICK_VOLUME).toBe(width * height);
        return Array.from({ length: n }, (_, i) => {
          const across = width / VOLUME_BRICK_VOLUME;
          expect(slot + from + i).toBe((y + Math.floor(i / across)) * row + x / VOLUME_BRICK_VOLUME + (i % across));
          return slot + from + i;
        });
      });
      expect(slots).toEqual(Array.from({ length: count }, (_, i) => slot + i));
    }
  });
});

describe('changed rows of the index', () => {
  it('are runs of neighbours, whatever order they come in', () => {
    expect(volumeRowRuns(new Set([7, 3, 4, 12, 5, 11]))).toEqual([[3, 3], [7, 1], [11, 2]]);
    expect(volumeRowRuns([])).toEqual([]);
  });
});
