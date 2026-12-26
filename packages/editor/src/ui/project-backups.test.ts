/** What a project copied from a backup is called. */
import { NAME_MAX } from '@thirdlight/project-model/limits';
import { describe, expect, it } from 'vitest';

import { copyName } from './project-backups';

/** A time of the test machine's own zone, which is what the picker shows. */
const at = (day: number, hour: number): string => new Date(2026, 11, day, hour).toISOString();
const plain = (s: string): string => s.replace(/\s/g, ' ');

describe('a backup in the project picker', () => {
  it('names a copy after the project and the time it is of, within what a name may hold', () => {
    expect(plain(copyName('Demo', at(25, 14), 'en-US'))).toBe('Demo (backup of Dec 25, 2026, 2:00 PM)');
    const long = plain(copyName('x'.repeat(NAME_MAX), at(25, 14), 'en-US'));
    expect(long).toHaveLength(NAME_MAX);
    expect(long.endsWith('x (backup of Dec 25, 2026, 2:00 PM)')).toBe(true);
  });
});
