/**
 * The light volume's glow grids beside a glowing liquid: each is a full copy of a chunk's shader grid with the
 * liquid's cells written in, and the page's bytes (`VolumeLiquidGlow.bytes`, in the volume's `pageBytes` and so the
 * memory table's `voxelStream` row) count every copy made beside the runs, and drop it when it is forgotten; a chunk
 * no glowing liquid reaches reads its own grid (no copy, no bytes).
 */
import { MEDIUM_RUN_BYTES, type LiquidPart } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import { VOLUME_GRID_SIDE } from './voxel-light-volume-layout';
import { VolumeLiquidGlow } from './voxel-light-volume-liquid';

const LAVA = 7;
const WATER = 5;
const GRID_BYTES = VOLUME_GRID_SIDE ** 3 * 2;

/** A liquid part of runs (x, z, rows y0 … y1 − 1, material), as the derive's liquid part carries them. */
function part(runs: ReadonlyArray<readonly [number, number, number, number, number]>): LiquidPart {
  const b = new Uint8Array(runs.length * MEDIUM_RUN_BYTES);
  runs.forEach(([x, z, y0, y1, m], k) => b.set([x, z, y0, y1, m & 0xff, m >> 8, 15, 0], k * MEDIUM_RUN_BYTES));
  return { runCount: runs.length, runs: b } as unknown as LiquidPart;
}

describe('the light volume\'s glow grids', () => {
  it('count each copy made beside a glowing liquid in the page\'s bytes, and none for a chunk no glow reaches', () => {
    const own = new Uint16Array(VOLUME_GRID_SIDE ** 3).fill(0);
    const glow = new VolumeLiquidGlow(new Map([['0,0,0', own]]), (m) => m === LAVA);
    // Lava at the chunk's +x side (its neighbour reads it in its border) and water in the middle.
    glow.set(0, 0, 0, part([[31, 4, 0, 2, LAVA], [8, 8, 0, 3, WATER]]));
    const runs = 2 * MEDIUM_RUN_BYTES;
    expect(glow.bytes).toBe(runs);
    const g = glow.get('0,0,0');
    expect(g).toBeInstanceOf(Uint16Array);
    expect(g).not.toBe(own);
    expect(glow.bytes, 'the chunk\'s copy').toBe(runs + GRID_BYTES);
    // The +x neighbour reads the lava in its border: a copy of its (all open) grid; the −x one is not reached.
    expect(glow.get('1,0,0')).toBeInstanceOf(Uint16Array);
    expect(glow.get('-1,0,0')).toBeUndefined();
    expect(glow.bytes, 'two copies').toBe(runs + 2 * GRID_BYTES);
    // Forgotten (the grid changed): the copies go, made again on the next ask.
    glow.forgetAll();
    expect(glow.bytes).toBe(runs);
    // Water alone glows nothing: the chunk reads its own grid, no copy.
    const still = new VolumeLiquidGlow(new Map([['0,0,0', own]]), (m) => m === LAVA);
    still.set(0, 0, 0, part([[8, 8, 0, 3, WATER]]));
    expect(still.get('0,0,0')).toBe(own);
    expect(still.bytes).toBe(MEDIUM_RUN_BYTES);
  });
});
