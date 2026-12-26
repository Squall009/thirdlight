/**
 * What the scripts of this game share: the words they send each other
 * (`words`), how a bullet flies and a strike lands (`shots`), what they can
 * meet (`bodies`), who of a group does what (`group`), and arithmetic
 * (`vectors`).
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { add, sides, type Quat, type Vec3 } from './vectors';
import { TELL } from './words';

export * from './bodies';
export * from './group';
export * from './shots';
export * from './vectors';
export * from './words';

/** How long a step of the game is, in seconds. */
export const stepOf = (ctx: BehaviorContext): number => 1 / (ctx.settings.fixed_step_hz ?? 120);
/** Seconds since the game began. */
export const timeOf = (ctx: BehaviorContext): number => ctx.stepIndex * stepOf(ctx);

// ---- being hit --------------------------------------------------------------------------------

/** What hit this object since the last step: how many bullets, and the damage of them and of strikes. */
export function hits(ctx: BehaviorContext): { readonly bullets: number; readonly shot: number; readonly blow: number } {
  const [shots, blows] = [ctx.messages.received(TELL.shot), ctx.messages.received(TELL.blow)];
  const sum = (list: readonly { value?: unknown }[]): number => list.reduce((n, m) => n + Number(m.value), 0);
  return { bullets: shots.length, shot: sum(shots), blow: sum(blows) };
}

/** Says that a hit did something (`down`: it finished it), for the mark in the view and the count of the course. */
export function score(ctx: BehaviorContext, down: boolean, bullets: number): void {
  ctx.messages.send(TELL.scored, down);
  if (bullets > 0) ctx.messages.send(TELL.counted, bullets);
}

// ---- places and turns -------------------------------------------------------------------------

/** Where a point of something held in the view is seen in the world: it is drawn with a field of view of its own. */
export function seenAt(ctx: BehaviorContext, place: Vec3, own: number, view: number): Vec3 {
  const eye = ctx.camera.screenToRay(0.5, 0.5);
  const { right, up } = sides(eye.direction);
  const k = Math.tan((view * Math.PI) / 360) / Math.tan((own * Math.PI) / 360);
  return add(add(add(eye.origin, right, place[0] * k), up, place[1] * k), eye.direction, place[2]);
}

/** Turns a script's own object to `rotation` where it is (what it collides with turns along); only in the transform phase. */
export const turnTo = (ctx: BehaviorContext, rotation: Quat): boolean => ctx.emit({ kind: 'pose', entityId: ctx.entityId, quaternion: rotation });
