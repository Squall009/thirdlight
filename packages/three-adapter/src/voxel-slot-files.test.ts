import { describe, expect, it } from 'vitest';

import { testSource } from './voxel-pool-fixture';
import type { StreamSource } from './texture-streaming';
import { openFile, readAtOnce, subsetOf } from './voxel-slot-files';

const EDGE = 512;

/** A map file whose parts are read for whoever asks alone (`own`), or are the file's in memory. */
function file(own: boolean): { source: StreamSource; read: Uint8Array[] } {
  const stored = testSource(EDGE) as StreamSource;
  const read: Uint8Array[] = [];
  const one = async (i: number): Promise<Uint8Array> => {
    const bytes = (await stored.read(i)).slice();
    read.push(bytes);
    return bytes;
  };
  return { source: { parts: stored.parts, own, read: one }, read };
}

const sizes = (read: readonly Uint8Array[]): boolean[] => read.map((b) => b.byteLength > 0);

describe('a map file read for a slot', () => {
  it('gives each part back once its levels are taken from it, where it was read for the slot alone; the head stays', async () => {
    const { source, read } = file(true);
    const f = (await openFile(source))!;
    expect(source.parts.map((p) => p.levels)).toEqual([[2, 3, 4, 5, 6, 7, 8, 9], [1], [0]]);
    const first = await subsetOf(f, 1, 1);
    const both = await subsetOf(f, 0, 1);
    const tail = await subsetOf(f, 2, 9);
    expect(sizes(read)).toEqual([true, false, false, false]);
    expect([first, both, tail].map((b) => b.length > 0)).toEqual([true, true, true]);
    const held = file(false);
    await subsetOf((await openFile(held.source))!, 0, 1);
    expect(sizes(held.read)).toEqual([true, true, true]);
  });

  it('read at once hands each part out once, and reads one that is asked for again', async () => {
    const { source, read } = file(true);
    const ahead = readAtOnce(source, EDGE);
    await Promise.resolve();
    expect(read).toHaveLength(3);
    const f = (await openFile(ahead))!;
    const [first, again] = [await subsetOf(f, 1, 1), await subsetOf(f, 1, 1)];
    expect([...again]).toEqual([...first]);
    expect(read).toHaveLength(4);
    expect(sizes(read)).toEqual([true, false, true, false]);
  });
});
