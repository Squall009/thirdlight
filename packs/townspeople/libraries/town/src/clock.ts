/**
 * The clock of the day. The script Day runs it, everybody reads it: it is two
 * counters of the game, so visual scripts and the screen can read it too, and
 * a saved game keeps it.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

/** The hour, from 0 to 24, and which day it is (0: nobody runs the clock). */
const HOUR = 'town_hour';
const DAY = 'town_day';

/** The hour now, 0 to 24 (null: there is no clock, or it has not begun). */
export const hourOf = (ctx: BehaviorContext): number | null => (ctx.game.counter(DAY) === 0 ? null : ctx.game.counter(HOUR));
/** Hours since the first day began at midnight. */
export const sinceMidnight = (ctx: BehaviorContext): number => (ctx.game.counter(DAY) - 1) * 24 + ctx.game.counter(HOUR);

/** Puts the clock on by so many hours; the first call starts it. */
export function putsOn(ctx: BehaviorContext, hours: number): void {
  if (ctx.game.counter(DAY) === 0) ctx.game.add(DAY, 1);
  const days = Math.floor((ctx.game.counter(HOUR) + hours) / 24);
  ctx.game.add(HOUR, hours - days * 24);
  if (days > 0) ctx.game.add(DAY, days);
}

/** Puts the clock back to before the first day: the Day starts it again at its hour as soon as its scene is loaded anew. */
export function startsOver(ctx: BehaviorContext): void {
  for (const counter of [HOUR, DAY]) ctx.game.add(counter, -ctx.game.counter(counter));
}

/** "8" or "8:30" in hours (null: it is neither). */
export function hourIn(words: string): number | null {
  const [, hours, minutes = '0'] = /^(\d{1,2})(?::(\d{2}))?$/.exec(words.trim()) ?? [];
  const hour = Number(hours) + Number(minutes) / 60;
  return hours !== undefined && Number(minutes) < 60 && hour <= 24 ? hour : null;
}

/** 8.5 as "8:30". */
export const clockFace = (hour: number): string => `${Math.floor(hour)}:${String(Math.floor((hour % 1) * 60)).padStart(2, '0')}`;

/** Whether an hour lies between two others; the second may be one of the next day. */
export const between = (hour: number, from: number, to: number): boolean => (from <= to ? hour >= from && hour < to : hour >= from || hour < to);
/** Hours from one hour of the day to the next time it is another. */
export const hoursTo = (from: number, to: number): number => (((to - from) % 24) + 24) % 24;
