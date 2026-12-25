/** The paged index list while the index changes: what it shows until its pages are read again. */
import { describe, expect, it } from 'vitest';

import { pagesMeanwhile, type IndexPages } from './useIndexList';

const pages = (key: string, read: number): IndexPages => ({ key, pages: new Map(Array.from({ length: read }, (_, i) => [i, []] as const)), loading: new Set(), total: read === 0 ? null : read });

describe('the pages shown while the index is read again', () => {
  it('are the last ones read, however many changes come before the next page does', () => {
    const read = pages('q|1', 2);
    const second = pagesMeanwhile(read, null, 'q');
    expect(second).toBe(read);
    // The index changed twice more before a page of the versions between was read.
    const third = pagesMeanwhile(pages('q|2', 0), second, 'q');
    expect(pagesMeanwhile(pages('q|3', 0), third, 'q')).toBe(read);
  });

  it('are never another query\'s', () => {
    expect(pagesMeanwhile(pages('q|1', 2), null, 'other')).toBeNull();
    expect(pagesMeanwhile(pages('q|2', 0), pages('q|1', 2), 'other')).toBeNull();
    expect(pagesMeanwhile(null, null, 'q')).toBeNull();
  });
});
