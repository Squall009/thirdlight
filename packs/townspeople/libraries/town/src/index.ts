/**
 * What the scripts of a town share: its clock (`clock`), people's days
 * (`plan`), the places in it (`places`), what they send each other (`words`)
 * and say (`lines.json`), and arithmetic (`vectors`).
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import LINES from './lines.json';

export * from './clock';
export * from './places';
export * from './plan';
export * from './vectors';
export * from './words';
export { LINES };

/** How long a step of the game is, in seconds. */
export const stepOf = (ctx: BehaviorContext): number => 1 / (ctx.settings.fixed_step_hz ?? 120);
/** Seconds since the game began. */
export const timeOf = (ctx: BehaviorContext): number => ctx.stepIndex * stepOf(ctx);
/** Whether this is one of the steps in which something is done that is done so many times a second. */
export const everySo = (ctx: BehaviorContext, times: number): boolean => ctx.stepIndex % Math.max(1, Math.round((ctx.settings.fixed_step_hz ?? 120) / times)) === 0;

/** The characters people play. */
export const playersOf = (ctx: BehaviorContext): readonly string[] => ctx.world.withComponent('controller');
/** The objects with a script. */
export const withScript = (ctx: BehaviorContext, id: string): readonly string[] =>
  ctx.world.withComponent('behavior').filter((of) => (ctx.entity(of)?.get('behavior') as { behaviorId?: string } | null)?.behaviorId === id);
