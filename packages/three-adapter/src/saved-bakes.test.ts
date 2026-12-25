/** The scenes' bakes as they are read: real files, each asked for once, and which are kept when their scenes are left. */
import { describe, expect, it } from 'vitest';

import { settled } from './compute-device-fixture';
import { SavedBakes, type SceneBakes } from './saved-bakes';
import { SURFACE_PAGE_HALVES } from './saved-pages';
import { SURFACE_BAKE_FILE_WIDTH, encodeSavedSurface, savedSurfaceFiles } from './surface-bake-file';

/** A bake of one page, every texel `value`, in its files. */
const filesOf = (value: number): Promise<Uint8Array[]> =>
  savedSurfaceFiles(encodeSavedSurface({ level: 0, pages: 1, texels: new Uint16Array(SURFACE_PAGE_HALVES).fill(value), tiles: [], probes: [] }));

/** The bytes of such a bake: its page and its header's row. */
const BAKE_BYTES = SURFACE_PAGE_HALVES * 2 + SURFACE_BAKE_FILE_WIDTH * 8;

/** Scenes of a page each, `asked` naming every file asked for; one the disk has no file of fails. `kept`: how many are kept once left. */
async function scenes(names: string, kept?: number) {
  const disk = new Map(await Promise.all([...names].map(async (n, i) => [n, await filesOf(i + 1)] as const)));
  const asked: string[] = [];
  let told = 0;
  const bakes: Record<string, { surface: { files: string[]; createdAt: string } }> = {};
  for (const [n, files] of disk) bakes[n] = { surface: { files: files.map((_, i) => `${n}${i}`), createdAt: 'then' } };
  const loadBytes = (id: string): Promise<Uint8Array> => {
    asked.push(id);
    const file = disk.get(id[0]!)?.[Number(id.slice(1))];
    return file === undefined ? Promise.reject(new Error(`no file ${id}`)) : Promise.resolve(file);
  };
  const saved = new SavedBakes(loadBytes, () => (told += 1), kept === undefined ? undefined : kept * BAKE_BYTES);
  saved.setBakes(bakes);
  return {
    saved,
    bakes,
    disk,
    asked,
    told: () => told,
    /** Follow these scenes and wait until their bakes are read. */
    async read(...ids: string[]): Promise<number[]> {
      saved.follow(ids);
      saved.read();
      for (let i = 0; i < 200 && saved.loading; i += 1) await settled();
      return saved.read().ready.map(([, s]) => s.texels[0]!);
    },
  };
}

describe('the scenes\' bakes', () => {
  it('are read once each, in the scenes\' order, and the same for as long as they are kept', async () => {
    const s = await scenes('ab');
    s.saved.follow(['b', 'none', 'a']);
    expect([s.saved.wanted, s.saved.loading, s.saved.news]).toEqual([true, true, true]);
    expect(s.saved.read().ready).toEqual([]);
    expect(s.saved.news).toBe(false);
    for (let i = 0; i < 200 && s.saved.loading; i += 1) await settled();
    expect([s.saved.loading, s.saved.news, s.told()]).toEqual([false, true, 2]);
    const both = s.saved.read();
    expect(both.ready.map(([id, bake]) => [id, bake.texels[0]])).toEqual([['b', 2], ['a', 1]]);
    // Nothing new: the same answer, not one made again.
    expect(s.saved.read()).toBe(both);
    expect(await s.read('a')).toEqual([1]);
    expect(s.saved.read().key).not.toBe(both.key);
    expect(await s.read('b', 'none', 'a')).toEqual([2, 1]);
    const again = s.saved.read();
    expect(again.key).toBe(both.key);
    expect(again.ready.map(([, bake]) => bake)).toEqual(both.ready.map(([, bake]) => bake));
    expect(again.ready[0]![1]).toBe(both.ready[0]![1]);
    expect(s.asked.sort()).toEqual(['a0', 'b0']);
  });

  it('are kept after their scenes were left as far as there is room, the longest left going first', async () => {
    const s = await scenes('abcd', 2);
    for (const id of 'abc') await s.read(id);
    // Entered again: it is the last left then, however long ago it was read first.
    await s.read('a');
    await s.read('d');
    await s.read('c');
    await s.read('a');
    expect(s.asked).toEqual(['a0', 'b0', 'c0', 'd0']);
    expect(await s.read('b')).toEqual([2]);
    expect(s.asked.slice(4)).toEqual(['b0']);
    // Those that are followed are no part of what is kept, however many they are.
    expect(await s.read('a', 'b', 'c', 'd')).toEqual([1, 2, 3, 4]);
    const { length } = s.asked;
    await s.read('a', 'b', 'c', 'd');
    expect(s.asked.length).toBe(length);
  });

  it('that cannot be read say why, leave the others theirs, and are asked for again only when their scene is entered again', async () => {
    const s = await scenes('ab');
    const files = s.disk.get('a')!;
    s.disk.delete('a');
    expect(await s.read('a', 'b')).toEqual([2]);
    expect(s.saved.read().error).toMatch(/no file a0/);
    expect([s.saved.loading, s.told()]).toEqual([false, 2]);
    for (let i = 0; i < 5; i += 1) await s.read('a', 'b');
    expect(s.asked.filter((f) => f === 'a0').length).toBe(1);
    s.disk.set('a', files);
    await s.read('b');
    expect(s.saved.read().error).toBeUndefined();
    expect(await s.read('b', 'a')).toEqual([2, 1]);
    // A file that is no bake's.
    s.disk.set('c', [new Uint8Array(64)]);
    s.bakes['c'] = { surface: { files: ['c0'], createdAt: 'then' } };
    expect(await s.read('c', 'b')).toEqual([2]);
    expect(s.saved.read().error).toBeTruthy();
    // A page that reads no files at all.
    const none = new SavedBakes(undefined, () => undefined);
    none.setBakes(s.bakes);
    none.follow(['a']);
    expect(none.read()).toMatchObject({ ready: [], error: expect.stringMatching(/reads no/) as string });
    expect(none.loading).toBe(false);
  });

  it('made again are read again', async () => {
    const s = await scenes('a');
    await s.read('a');
    const { key } = s.saved.read();
    s.disk.set('a', await filesOf(7));
    s.saved.setBakes({ a: { surface: { files: ['a0'], createdAt: 'now' } } } satisfies SceneBakes);
    expect(await s.read('a')).toEqual([7]);
    expect(s.saved.read().key).not.toBe(key);
    s.saved.setBakes(null);
    expect([s.saved.wanted, s.saved.read().ready.length, s.saved.loading]).toEqual([false, 0, false]);
  });
});
