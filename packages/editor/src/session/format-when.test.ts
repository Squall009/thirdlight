import { describe, expect, it } from 'vitest';

import { when, whenShort } from './format-when';

/** A time of the test machine's own zone, which is what the editor shows. */
const at = (day: number, hour: number, minute = 0, year = 2026): string => new Date(year, 11, day, hour, minute).toISOString();
const plain = (s: string): string => s.replace(/\s/g, ' ');

describe('a time in the editor', () => {
  it('says today and yesterday by the calendar, and the date before that', () => {
    const now = +new Date(2026, 11, 25, 0, 30);
    expect(plain(when(at(25, 0, 10), now, 'en-US'))).toBe('today 12:10 AM');
    expect(plain(when(at(24, 23, 50), now, 'en-US'))).toBe('yesterday 11:50 PM');
    expect(plain(when(at(24, 0, 5), now, 'en-US'))).toBe('yesterday 12:05 AM');
    expect(plain(when(at(23, 23, 59), now, 'en-US'))).toBe('Dec 23, 2026, 11:59 PM');
    expect(plain(when(at(25, 14), +new Date(2026, 11, 25, 15), 'en-GB'))).toBe('today 14:00');
  });

  it('is a day where there is little room, and a month once it was another year', () => {
    const now = +new Date(2026, 11, 25, 0, 30);
    expect(whenShort(at(25, 0, 10), now, 'en-US')).toBe('today');
    expect(plain(whenShort(at(24, 23, 50), now, 'en-US'))).toBe('Dec 24');
    expect(plain(whenShort(at(24, 23, 50, 2025), now, 'en-US'))).toBe('Dec 2025');
  });
});
