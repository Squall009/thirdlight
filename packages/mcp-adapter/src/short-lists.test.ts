/** A batch command's answer keeps the first entries of a long list and its count; every other answer goes through as it is. */
import { describe, expect, it } from 'vitest';

import { LISTED_MAX, withShortLists } from './short-lists';

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `a-${i}`);

describe('short lists for agents', () => {
  it('cuts the lists of a batch change and of its report, also the lists inside them, and says how many there were', () => {
    const body = {
      ok: true,
      revision: 7,
      change: { type: 'deleteResources', removed: [{ kind: 'asset', ids: ids(5000) }], kept: [] },
      folderImport: { prepared: 5000, skipped: ids(40) },
    };
    const out = withShortLists(body) as { change: { removed: { ids: string[]; idsCount: number }[]; keptCount?: number }; folderImport: { prepared: number; skipped: string[]; skippedCount: number } };
    expect(out.change.removed[0]!.ids).toEqual(ids(LISTED_MAX));
    expect(out.change.removed[0]!.idsCount).toBe(5000);
    expect(out.change.keptCount).toBeUndefined();
    expect([out.folderImport.prepared, out.folderImport.skipped.length, out.folderImport.skippedCount]).toEqual([5000, LISTED_MAX, 40]);
    // The answer itself is left alone (the client may hold it).
    expect(body.change.removed[0]!.ids).toHaveLength(5000);
    expect(JSON.stringify(out).length).toBeLessThan(2000);
  });

  it('cuts a refusal\'s details, and leaves an edit\'s change whole however long it is', () => {
    const refused = withShortLists({ ok: false, error: { code: 'no_change', details: ids(100) } }) as { error: { details: string[]; detailsCount: number } };
    expect([refused.error.details.length, refused.error.detailsCount]).toEqual([LISTED_MAX, 100]);
    const edit = { ok: true, change: { type: 'setComponent', next: { points: ids(100) } } };
    expect(withShortLists(edit)).toEqual(edit);
  });
});
