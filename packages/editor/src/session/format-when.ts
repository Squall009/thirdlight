/** Times as the editor shows them: in the browser's own zone and language (`locale` defaults to it). */

const DAY_MS = 86_400_000;

const dayStart = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/** How many days ago by the calendar (half a day more, for the days of 23 and 25 hours). */
const daysAgo = (at: Date, now: number): number => Math.floor((dayStart(now) - dayStart(+at) + DAY_MS / 2) / DAY_MS);

/** "today 2:00 PM", "yesterday …", else with its date. */
export function when(iso: string, now: number, locale?: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const days = daysAgo(at, now);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `yesterday ${time}`;
  return stamp(iso, locale);
}

/** Where there is little room: "today", "Dec 25", or "Dec 2025" when it was another year. */
export function whenShort(iso: string, now: number, locale?: string): string {
  const at = new Date(iso);
  if (daysAgo(at, now) === 0) return 'today';
  return at.toLocaleDateString(locale, at.getFullYear() === new Date(now).getFullYear() ? { day: 'numeric', month: 'short' } : { month: 'short', year: 'numeric' });
}

/** The date and the time. */
export const stamp = (iso: string, locale?: string): string => new Date(iso).toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
