/**
 * What the scripts of this game share. Most of it is the library of the
 * Guards pack: how a bullet flies and a strike lands, what they can meet,
 * the messages that say so, and arithmetic. This adds what the course and
 * the player's weapons have between them.
 */
import { TELL as SHARED, add, between, from, length, playersOf, sides, unit, type Body, type Quat, type Vec3 } from '@lib/guards';
import type { BehaviorContext } from '@thirdlight/runtime';

export * from '@lib/guards';

/** The messages between the scripts: those of the guards (`TELL` there says what each carries), and the course's own. */
export const TELL = {
  ...SHARED,
  /** To everyone: a shot or a strike did something to what is there to be hit (true: it finished it). */
  scored: 'scored',
  /** To everyone: so many bullets did something. */
  counted: 'counted',
  /** To everyone: the player fired a round. */
  fired: 'fired',
  /** To the weapons: the one of this number comes out, the others go away. */
  take: 'take',
  /** To the weapons: ammunition for all. */
  refill: 'refill',
} as const;

/** Who plays. */
export const playerOf = (ctx: BehaviorContext): string | undefined => playersOf(ctx)[0];

// ---- being hit --------------------------------------------------------------------------------

/** What hit this object since the last step: how many bullets, and the damage of them and of strikes. */
export function hits(ctx: BehaviorContext): { readonly bullets: number; readonly shot: number; readonly blow: number } {
  const [shots, blows] = [ctx.messages.received(TELL.shot), ctx.messages.received(TELL.blow)];
  const sum = (list: readonly { value?: unknown }[]): number => list.reduce((n, m) => n + Number(m.value), 0);
  return { bullets: shots.length, shot: sum(shots), blow: sum(blows) };
}

/** Says that a hit did something (`down`: it finished it), for the mark in the view and the count of the course. Whoever has Health needs no such word. */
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

/** How much of the player's body can be seen from `eye` (0 nothing, 1 all of it), and the best place to aim at. `past`: what does not stand in the way. */
export function look(ctx: BehaviorContext, eye: Vec3, body: Body, past: readonly string[] = []): { readonly share: number; readonly at: Vec3 } {
  const [head, torso, legs] = body;
  const points = [between(torso.a, torso.b, 0.3), torso.b, head.a, torso.a, between(legs.a, legs.b, 0.7)];
  const open = points.filter((p) => {
    const line = from(eye, p);
    const far = length(line);
    return far < 0.1 || ctx.physics.raycast(eye, unit(line), far - 0.05, { exclude: past }) === null;
  });
  return { share: open.length / points.length, at: open[0] ?? head.a };
}
