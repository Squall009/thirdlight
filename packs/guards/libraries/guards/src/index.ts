/**
 * What guards and guns share, for any script of a project: how a bullet
 * flies and a strike lands (`shots`), what they can meet (`bodies`), who of a
 * group does what (`group`), the words they send each other (`words`), and
 * arithmetic (`vectors`).
 */
import type { BehaviorContext } from '@thirdlight/runtime';

export * from './bodies';
export * from './group';
export * from './shots';
export * from './vectors';
export * from './words';

/** How long a step of the game is, in seconds. */
export const stepOf = (ctx: BehaviorContext): number => 1 / (ctx.settings.fixed_step_hz ?? 120);
/** Seconds since the game began. */
export const timeOf = (ctx: BehaviorContext): number => ctx.stepIndex * stepOf(ctx);
