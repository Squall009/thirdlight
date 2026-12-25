/** What the project picker says of a backup: when it was made, and what a copy made from it is called. */
import { NAME_MAX } from '@thirdlight/project-model/limits';

const DAY_MS = 86_400_000;

const dayStart = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/** A time as the picker shows it: "today 2:00 PM", "yesterday …", else with its date. `locale` defaults to the browser's. */
export function when(iso: string, now: number, locale?: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  // Half a day more, for the days of 23 and 25 hours.
  const days = Math.floor((dayStart(now) - dayStart(+at) + DAY_MS / 2) / DAY_MS);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `yesterday ${time}`;
  return stamp(iso, locale);
}

const stamp = (iso: string, locale?: string): string => new Date(iso).toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/** The name of a project copied from a backup: the project's own, and which day it is of. */
export function copyName(name: string, iso: string, locale?: string): string {
  const tail = ` (backup of ${stamp(iso, locale)})`;
  return `${name.slice(0, NAME_MAX - tail.length)}${tail}`;
}
