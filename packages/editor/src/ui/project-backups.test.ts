/** What the project picker says of a project's backups. */
import { NAME_MAX } from '@thirdlight/project-model/limits';
import { describe, expect, it } from 'vitest';

import { copyName, when } from './project-backups';

/** A time of the test machine's own zone, which is what the picker shows. */
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 11, day, hour, minute).toISOString();
const plain = (s: string): string => s.replace(/\s/g, ' ');

describe('a backup in the project picker', () => {
  it('says today and yesterday by the calendar, and the date before that', () => {
    const now = +new Date(2026, 11, 25, 0, 30);
    expect(plain(when(at(25, 0, 10), now, 'en-US'))).toBe('today 12:10 AM');
    expect(plain(when(at(24, 23, 50), now, 'en-US'))).toBe('yesterday 11:50 PM');
    expect(plain(when(at(24, 0, 5), now, 'en-US'))).toBe('yesterday 12:05 AM');
    expect(plain(when(at(23, 23, 59), now, 'en-US'))).toBe('Dec 23, 2026, 11:59 PM');
    expect(plain(when(at(25, 14), +new Date(2026, 11, 25, 15), 'en-GB'))).toBe('today 14:00');
  });

  it('names a copy after the project and the time it is of, within what a name may hold', () => {
    expect(plain(copyName('Demo', at(25, 14), 'en-US'))).toBe('Demo (backup of Dec 25, 2026, 2:00 PM)');
    const long = plain(copyName('x'.repeat(NAME_MAX), at(25, 14), 'en-US'));
    expect(long).toHaveLength(NAME_MAX);
    expect(long.endsWith('x (backup of Dec 25, 2026, 2:00 PM)')).toBe(true);
  });
});
