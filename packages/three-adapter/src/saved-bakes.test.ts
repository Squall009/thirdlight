/** The scenes' bakes as they are read: real files, each asked for once, and which are kept when their scenes are left. */
import { describe, expect, it } from 'vitest';

import { settled } from './compute-device-fixture';
import { SavedBakes, type SceneBakes } from './saved-bakes';
import { SURFACE_PAGE_HALVES } from './saved-pages';
import { RING_HALVES, SURFACE_BAKE_FILE_WIDTH, encodeSavedSurface, savedSurfaceFiles, savedSurfaceFromFiles, type SavedSurfaceLight } from './surface-bake-file';

/** A bake of one page, every texel `value`, in its files (`more`: what else it holds). */
const filesOf = (value: number, more: Partial<SavedSurfaceLight> = {}): Promise<Uint8Array[]> =>
  savedSurfaceFiles(encodeSavedSurface({ level: 0, pages: 1, texels: new Uint16Array(SURFACE_PAGE_HALVES).fill(value), tiles: [], probes: [], ...more }));

/** The bytes of such a bake: its page and its header's row. */
const BAKE_BYTES = SURFACE_PAGE_HALVES * 2 + SURFACE_BAKE_FILE_WIDTH * 8;

/** Scenes of a page each, `asked` naming every file asked for; one the disk has no file of fails. `kept`: how many are kept once left. */
async function scenes(names: string, kept?: number) {
  const disk = new Map(await Promise.all([...names].map(async (n, i) => [n, await filesOf(i + 1)] as const)));
  const asked: string[] = [];
  /** Scenes whose files take until these are done. */
  const slow = new Map<string, Promise<void>>();
  let told = 0;
  const bakes: Record<string, { surface: { files: string[]; createdAt: string } }> = {};
  for (const [n, files] of disk) bakes[n] = { surface: { files: files.map((_, i) => `${n}${i}`), createdAt: 'then' } };
  const loadBytes = async (id: string): Promise<Uint8Array> => {
    asked.push(id);
    await slow.get(id[0]!);
    const file = disk.get(id[0]!)?.[Number(id.slice(1))];
    if (file === undefined) throw new Error(`no file ${id}`);
    return file;
  };
  const readBake = async (files: readonly string[]) => savedSurfaceFromFiles(await Promise.all(files.map(loadBytes)));
  const saved = new SavedBakes(readBake, () => (told += 1), kept === undefined ? undefined : kept * BAKE_BYTES);
  saved.setBakes(bakes);
  return {
    saved,
    bakes,
    disk,
    slow,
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

  it('count as all their files hold, not their pages alone', async () => {
    const s = await scenes('ab', 1);
    s.disk.set('a', await filesOf(1, { rings: [{ terrain: 'hills', first: 0, centres: [[0, 0]], texels: new Uint16Array(RING_HALVES) }] }));
    for (const id of 'aba') await s.read(id);
    expect(s.asked).toEqual(['a0', 'b0', 'a0']);
  });

  it('are not asked for again where their scene is left and entered again while they are being read', async () => {
    const s = await scenes('ab', 0);
    let come = (): void => undefined;
    s.slow.set('a', new Promise((done) => (come = done)));
    s.saved.follow(['a']);
    s.saved.read();
    await s.read('b');
    s.saved.follow([]);
    s.saved.follow(['a']);
    expect([s.saved.read().ready, s.saved.loading]).toEqual([[], true]);
    come();
    for (let i = 0; i < 200 && s.saved.loading; i += 1) await settled();
    expect(s.saved.read().ready.map(([id]) => id)).toEqual(['a']);
    expect(s.asked).toEqual(['a0', 'b0']);
  });

  it('of scenes that are being prepared are read ahead, change nothing until those come, and are there then', async () => {
    // Nothing is kept of scenes left.
    const s = await scenes('ab', 0);
    await s.read('a');
    const [now, told] = [s.saved.read(), s.told()];
    const ahead = s.saved.prepare('b');
    expect(s.saved.loading).toBe(false);
    await ahead.ready;
    expect([s.saved.news, s.told()]).toEqual([false, told]);
    expect(s.saved.read()).toBe(now);
    // The scenes that are followed change meanwhile.
    s.saved.follow([]);
    s.saved.follow(['b']);
    ahead.release();
    expect(s.saved.loading).toBe(false);
    expect(s.saved.read().ready.map(([, bake]) => bake.texels[0])).toEqual([2]);
    expect(s.asked).toEqual(['a0', 'b0']);
    // One that is let go before its scene came goes with the next change.
    expect(await s.read('a')).toEqual([1]);
    const unused = s.saved.prepare('b');
    await unused.ready;
    unused.release();
    s.saved.follow(['a']);
    expect(await s.read('a', 'b')).toEqual([1, 2]);
    expect(s.asked).toEqual(['a0', 'b0', 'a0', 'b0', 'b0']);
  });

  it('are read once where a scene is prepared and followed at the same time, and never hold a preparation up for good', async () => {
    const s = await scenes('abc');
    s.disk.delete('c');
    // Followed first, prepared first.
    s.saved.follow(['a']);
    s.saved.read();
    await s.saved.prepare('a').ready;
    expect(s.saved.read().ready.map(([id]) => id)).toEqual(['a']);
    const b = s.saved.prepare('b');
    s.saved.follow(['a', 'b']);
    expect([s.saved.loading, s.saved.read().ready.length]).toEqual([true, 1]);
    const told = s.told();
    await b.ready;
    expect([s.saved.loading, s.saved.news, s.told() - told, s.saved.read().ready.length]).toEqual([false, true, 1, 2]);
    expect(s.asked).toEqual(['a0', 'b0']);
    // One without a file says why once its scene is followed; one without a bake, and a page that reads none.
    await s.saved.prepare('c').ready;
    s.saved.follow(['c']);
    expect(s.saved.read().error).toMatch(/no file c0/);
    expect(s.asked).toEqual(['a0', 'b0', 'c0']);
    await s.saved.prepare('none').ready;
    const reads = new SavedBakes(undefined, () => undefined);
    reads.setBakes(s.bakes);
    await reads.prepare('a').ready;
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
