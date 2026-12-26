/**
 * Somebody's day in words: `7:30 work, 12 sits | talks, 13 work, 21 home`.
 * From each hour on they do what stands there; of several they do now one, now
 * another.
 */
import { hourIn, hoursTo } from './clock';

export interface Part<T = readonly string[]> {
  readonly from: number;
  readonly does: T;
}

/** A day's parts by the hour (what cannot be read is left out). */
export function dayOf(words: string): Part[] {
  return words
    .split(',')
    .map((part) => /^(\S+)\s+(.+)$/.exec(part.trim()))
    .flatMap((read): Part[] => {
      const from = hourIn(read?.[1] ?? '');
      return from === null ? [] : [{ from, does: read[2].split('|').map((what) => what.trim()) }];
    })
    .sort((a, b) => a.from - b.from);
}

/** The part of the day an hour lies in, and the one after it. Before the first one it is still the last of the day before. */
export function partAt<T>(day: readonly Part<T>[], hour: number): readonly [now: Part<T>, next: Part<T>] | null {
  if (day.length === 0) return null;
  const at = day.filter((part) => part.from <= hour).length - 1;
  return [day.at(at)!, day[(at + 1) % day.length]!];
}

/** How much of the way from one part to the next is behind us, from 0 to 1. */
export function shareOf(now: Part<unknown>, next: Part<unknown>, hour: number): number {
  const long = hoursTo(now.from, next.from);
  return long === 0 ? 0 : hoursTo(now.from, hour) / long;
}
