/**
 * The import cache under the folder watch, on real files: only the cache
 * directories a converted asset's bytes are in are watched, and an entry is
 * trusted no longer than its directory's watch saw nothing happen there.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { WatchedAssets } from './watched-assets';

const open: Array<() => void> = [];
afterEach(() => {
  while (open.length > 0) open.pop()!();
});

const LIST: readonly unknown[] = [{ id: 'a' }, { id: 'b' }];
const keyOf = (r: unknown) => ({ assetId: (r as { id: string }).id, file: `${(r as { id: string }).id}.png`, digest: 'original' });

async function setUp(cacheFolders: number) {
  const root = mkdtempSync(join(tmpdir(), 'tl-wa-'));
  const cache = join(root, 'cache', 'imported');
  const entry = (id: string) => join(cache, `digest-${id}`, 'encoder-1', `${id}.bin`);
  const put = (id: string) => {
    mkdirSync(dirname(entry(id)), { recursive: true });
    writeFileSync(entry(id), id);
  };
  for (const id of ['a', 'b']) {
    writeFileSync(join(root, `${id}.png`), id);
    put(id);
  }
  for (let i = 0; i < cacheFolders; i += 1) mkdirSync(join(cache, `digest-${i}`, 'bricks-1'), { recursive: true });
  const w = new WatchedAssets({ roots: [root], skip: (d) => d === cache, mode: 'directories' });
  open.push(() => {
    w.close();
    rmSync(root, { recursive: true, force: true });
  });
  expect(await w.watch.ready).toBe(true);
  const visit = (id: string) => w.noteVisit(id, `${id}.png`, { digest: 'original', size: 1 }, { logical: join(root, `${id}.png`), real: join(root, `${id}.png`), imported: entry(id) });
  const fullCheck = () => {
    w.beginFull();
    visit('a');
    visit('b');
    w.endFull(LIST);
  };
  const toVisit = () => {
    const p = w.pending(LIST, keyOf);
    return p.all ? 'all' : [...p.assetIds].sort();
  };
  return { w, entry, put, visit, fullCheck, toVisit };
}

describe('the import cache under the watch', () => {
  it('watches the directories that hold converted assets, however many others the cache has', async () => {
    const { w, fullCheck } = await setUp(200);
    // The game folder and its cache folder.
    expect(w.stats().watches).toBe(2);
    fullCheck();
    expect(w.stats()).toMatchObject({ watches: 4, trusted: true });
    fullCheck();
    expect(w.stats().watches).toBe(4);
  });

  it('an entry written or removed is trusted no more, its asset is visited again, the others stay trusted', async () => {
    const { w, entry, put, visit, fullCheck, toVisit } = await setUp(0);
    fullCheck();
    for (const id of ['a', 'b']) w.noteImported(id, 'made', entry(id));
    expect([w.trustedImported('a', 'made'), w.trustedImported('b', 'made')]).toEqual([entry('a'), entry('b')]);
    expect(toVisit()).toEqual([]);

    writeFileSync(entry('a'), 'other bytes');
    await expect.poll(() => w.trustedImported('a', 'made')).toBeNull();
    expect(toVisit()).toEqual(['a']);
    expect(w.trustedImported('b', 'made')).toBe(entry('b'));
    visit('a');
    w.noteImported('a', 'made', entry('a'));
    expect(w.trustedImported('a', 'made')).toBe(entry('a'));

    // Its whole folder goes: visited until it is back, and then watched again (the old watch died with the folder).
    rmSync(dirname(dirname(entry('a'))), { recursive: true });
    await expect.poll(() => w.trustedImported('a', 'made')).toBeNull();
    visit('a');
    expect(toVisit()).toEqual(['a']);
    put('a');
    visit('a');
    expect(toVisit()).toEqual([]);
    w.noteImported('a', 'made', entry('a'));
    expect(w.trustedImported('a', 'made')).toBe(entry('a'));
    writeFileSync(entry('a'), 'changed again');
    await expect.poll(() => w.trustedImported('a', 'made')).toBeNull();
    expect(w.stats().lastLoss).toBeNull();
  });

  it('an entry found before its directory was watched is trusted from the next look on', async () => {
    const { w, entry, fullCheck } = await setUp(0);
    fullCheck();
    w.watch.unwatchDir(dirname(entry('a')));
    w.noteImported('a', 'made', entry('a'));
    expect(w.trustedImported('a', 'made')).toBeNull();
    w.noteImported('a', 'made', entry('a'));
    expect(w.trustedImported('a', 'made')).toBe(entry('a'));
  });
});
