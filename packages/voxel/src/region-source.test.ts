/**
 * A region file behind a line that drops requests: what a lost request says of the chunks (nothing), against what
 * damage says (they are damaged), over a real region file in memory.
 */
import { UnreachableError } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { chunkGrid } from './coords';
import { regionFileName, writeRegion } from './region-file';
import { RegionChunkSource } from './region-source';
import { recordValue, SHAPE_FULL, VOXEL_ROLE } from './record';

const grid = chunkGrid(32);
const WORLD = new Uint8Array(16).fill(7);
const ROCK = recordValue(3, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const AT = { cx: 1, cy: 0, cz: 2 };

/** One region file holding a chunk of rock, on a line whose next requests are answered as `line` says (then all are). */
function world(line: Array<'lost' | 'garbled'> = []): { src: RegionChunkSource; asked: () => number; line: typeof line } {
  const file = writeRegion({ worldId: WORLD, gridId: 0, layout: 'stacked', grid, footprint: 512, rx: 0, ry: 0, rz: 0, compressor: 'none' }, [{ ...AT, uniform: ROCK }]);
  const name = regionFileName('stacked', 0, 0, 0);
  let asked = 0;
  const read = async (offset: number, length: number): Promise<Uint8Array> => {
    asked++;
    const how = line.shift();
    if (how === 'lost') throw new UnreachableError('no line');
    const bytes = file.slice(offset, offset + length);
    return how === 'garbled' ? bytes.fill(0) : bytes;
  };
  return { src: new RegionChunkSource({ worldId: WORLD, gridId: 0, grid, layout: 'stacked', footprint: 512, maxOpen: 4, open: (n) => (n === name ? { read } : null) }), asked: () => asked, line };
}

describe('a region file behind a line that drops requests', () => {
  it('asks once more at once, so a single lost request is not noticed', async () => {
    const w = world(['lost']);
    expect(await w.src.read([AT])).toEqual([{ ...AT, kind: 'uniform', value: ROCK }]);
    expect(w.src.retries).toBe(1);
  });

  it('says it was not reached, not that the chunks are damaged, and opens the file anew at the next read', async () => {
    const w = world(['lost', 'lost']);
    await expect(w.src.read([AT])).rejects.toBeInstanceOf(UnreachableError);
    expect(await w.src.read([AT])).toEqual([{ ...AT, kind: 'uniform', value: ROCK }]);
    // A file's table alone (what lists a grid's chunks) likewise.
    w.src.invalidate([AT]);
    w.line.push('lost');
    await expect(w.src.table(0, 0, 0)).rejects.toBeInstanceOf(UnreachableError);
    expect((await w.src.table(0, 0, 0))!.size).toBe(1);
  });

  it('still reports a damaged file as damage', async () => {
    const w = world(['garbled', 'garbled']);
    expect((await w.src.read([AT]))[0]).toMatchObject({ ...AT, kind: 'damaged' });
  });
});
