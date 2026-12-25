/**
 * The catalog reads what the editor needs by id: the ids asked for in one
 * task go out together, a page at a time; an id being read is not asked for
 * twice; an id that names nothing is remembered until the index changes; the
 * index version goes up for any change but an edit of scene objects; and a
 * full state reads everything again while what is held stays shown.
 */
import type { AssetSummary } from '@thirdlight/commands';
import { ASSET_QUERY_PAGE_MAX, INDEX_PAGE_MAX } from '@thirdlight/project-model/limits';
import { describe, expect, it } from 'vitest';

import { Catalog } from './catalog';
import { ContentProjection } from './content-projection';
import { PrefabProjection } from './prefab-projection';

const summary = (id: string): AssetSummary => ({ assetId: id, kind: 'model', displayName: id, currentVersion: 1, versionCount: 1, versions: [{ version: 1, sourceDigest: 'a'.repeat(64), sourceByteLength: 1 }] });

function catalogOver(known: ReadonlySet<string>): { catalog: Catalog; calls: { op: string; args: Record<string, unknown> }[]; content: ContentProjection } {
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const content = new ContentProjection();
  const catalog = new Catalog(
    async (op, args) => {
      calls.push({ op, args });
      if (op === 'queryAssets') {
        const ids = args['ids'] as string[];
        return { ok: true, assets: ids.filter((id) => known.has(id)).map(summary), missing: ids.filter((id) => !known.has(id)) };
      }
      if (op === 'queryIndex') return { ok: true, total: 1, entries: [{ kind: 'model', id: 'first', path: null, name: 'First', labels: [] }] };
      return { ok: false };
    },
    { assets: content, prefabs: new PrefabProjection(), resources: { ids: () => [], get: () => undefined, put: () => undefined, drop: () => undefined } },
  );
  return { catalog, calls, content };
}

/** A catalog over a project whose answers (what it had when it was asked) wait until they are let go, in any order. */
function heldBack(names: ReadonlyMap<string, string>): { catalog: Catalog; content: ContentProjection; waiting: { ids: string[]; answer(): void }[] } {
  const content = new ContentProjection();
  const waiting: { ids: string[]; answer(): void }[] = [];
  const catalog = new Catalog(
    (_op, args) =>
      new Promise((resolve) => {
        const ids = args['ids'] as string[];
        const reply = { ok: true, assets: ids.filter((id) => names.has(id)).map((id) => ({ ...summary(id), displayName: names.get(id)! })), missing: ids.filter((id) => !names.has(id)) };
        waiting.push({ ids, answer: () => resolve(reply) });
      }),
    { assets: content, prefabs: new PrefabProjection(), resources: { ids: () => [], get: () => undefined, put: () => undefined, drop: () => undefined } },
  );
  return { catalog, content, waiting };
}
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('the catalog', () => {
  it('reads the ids asked for in one task together, a page at a time, each once', async () => {
    const ids = Array.from({ length: ASSET_QUERY_PAGE_MAX + 10 }, (_, i) => `a${i}`);
    const { catalog, calls, content } = catalogOver(new Set(ids));
    let arrivals = 0;
    catalog.subscribe(() => (arrivals += 1));
    const first = catalog.ensureAssets(ids.slice(0, 100));
    const second = catalog.ensureAssets(ids.slice(50));
    await Promise.all([first, second]);
    expect(calls.map((c) => (c.args['ids'] as string[]).length)).toEqual([ASSET_QUERY_PAGE_MAX, 10]);
    expect(content.has('a0') && content.has(`a${ASSET_QUERY_PAGE_MAX + 9}`)).toBe(true);
    expect(arrivals).toBe(1);
    // Held already: nothing is read again.
    await catalog.ensureAssets(['a1', 'a2']);
    expect(calls).toHaveLength(2);
  });

  it('remembers an id that names nothing until the index changes', async () => {
    const { catalog, calls } = catalogOver(new Set());
    await catalog.ensureAssets(['gone']);
    expect(catalog.assetAbsent('gone')).toBe(true);
    await catalog.ensureAssets(['gone']);
    expect(calls).toHaveLength(1);
    // An edit of scene objects leaves the index as it was; a content change does not.
    const v = catalog.version;
    catalog.changed('setTransform');
    expect(catalog.version).toBe(v);
    catalog.changed('publishAsset');
    expect(catalog.version).toBe(v + 1);
    expect(catalog.assetAbsent('gone')).toBe(false);
  });

  it('says where an entry is in the order of a query, page after page, and null for one the query does not have', async () => {
    const entries = Array.from({ length: INDEX_PAGE_MAX * 2 + 5 }, (_, i) => ({ kind: i % 2 === 0 ? 'material' : 'texture', id: `e${Math.floor(i / 2)}`, path: null, name: `E ${i}`, labels: [] }));
    const asked: Record<string, unknown>[] = [];
    const catalog = new Catalog(
      async (_op, args) => {
        asked.push(args);
        const offset = (args['offset'] as number | undefined) ?? 0;
        return { ok: true, total: entries.length, entries: entries.slice(offset, offset + (args['limit'] as number)) };
      },
      { assets: new ContentProjection(), prefabs: new PrefabProjection(), resources: { ids: () => [], get: () => undefined, put: () => undefined, drop: () => undefined } },
    );
    const at = INDEX_PAGE_MAX * 2 + 3;
    // Two entries share the id; the kind tells them apart.
    expect(await catalog.placeOf({ folder: 'a' }, 'texture', `e${Math.floor(at / 2)}`)).toBe(at);
    expect(asked.map((a) => [a['folder'], a['offset'] ?? 0])).toEqual([['a', 0], ['a', INDEX_PAGE_MAX], ['a', INDEX_PAGE_MAX * 2]]);
    expect(await catalog.placeOf({ folder: 'a' }, 'material', 'nothing')).toBeNull();
    expect(asked).toHaveLength(6);
  });

  it('reads everything again after a full state, and shows each record as it was until then', async () => {
    const names = new Map([['kept', 'Kept'], ['renamed', 'Before'], ['deleted', 'Deleted']]);
    const { catalog, content, waiting } = heldBack(names);
    const shown = (): (string | undefined)[] => ['kept', 'renamed', 'deleted'].map((id) => content.getAsset(id)?.displayName);
    void catalog.ensureAssets(names.keys());
    await settled();
    waiting.shift()!.answer();
    await settled();
    const kept = content.getAsset('kept');
    // Changed while this editor was cut off.
    names.set('renamed', 'After');
    names.delete('deleted');
    catalog.readAgain();
    // What needs a record as it is now waits for it; what shows it goes on showing it.
    const fresh = catalog.ensureAssets(['renamed']);
    await settled();
    expect(waiting.map((w) => w.ids)).toEqual([['kept', 'renamed', 'deleted']]);
    expect(shown()).toEqual(['Kept', 'Before', 'Deleted']);
    waiting.shift()!.answer();
    await fresh;
    expect(shown()).toEqual(['Kept', 'After', undefined]);
    expect(catalog.assetAbsent('deleted')).toBe(true);
    // The unchanged one is the same object: nothing made from it is made again.
    expect(content.getAsset('kept')).toBe(kept);
  });

  it('an answer asked for before a full state never takes the place of one asked for after it', async () => {
    const names = new Map([['a', 'Before'], ['b', 'Before']]);
    const { catalog, content, waiting } = heldBack(names);
    const first = Promise.all([catalog.ensureAssets(['a']), settled().then(() => catalog.ensureAssets(['b']))]);
    await settled();
    await settled();
    names.set('a', 'After').set('b', 'After');
    catalog.readAgain();
    await settled();
    expect(waiting.map((w) => w.ids)).toEqual([['a'], ['b'], ['a', 'b']]);
    // The old answer for `a` comes first: better than nothing until the new one is here.
    waiting[0]!.answer();
    await settled();
    expect(content.getAsset('a')?.displayName).toBe('Before');
    waiting[2]!.answer();
    await settled();
    waiting[1]!.answer();
    await first;
    expect([content.getAsset('a')?.displayName, content.getAsset('b')?.displayName]).toEqual(['After', 'After']);
  });

  it('answers the first entry of some kinds once it has read it', async () => {
    const { catalog } = catalogOver(new Set());
    expect(catalog.firstOf(['model'])).toBeUndefined();
    await new Promise((r) => setTimeout(r, 0));
    expect(catalog.firstOf(['model'])).toBe('first');
  });
});
