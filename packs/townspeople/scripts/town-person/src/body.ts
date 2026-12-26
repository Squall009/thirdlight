/**
 * How somebody does what they have in mind: how they stand and go, what their
 * arms and eyes do, and what they say.
 *
 * What one does at a place is a state of the animator: `sits` is `Sits`. Has
 * it `Sits in` and `Sits out` too, those are how one gets into it and out of
 * it. A new thing to do is a new state there, and a place for it.
 */
import { TELL, add, far, left, over, way, ahead, type Spot, type Vec3 } from '@lib/town';

import type { Person } from './state';

/** The states everybody has: on their feet and moving, and just standing. */
const ON_FOOT = 'On foot';
const STANDS = 'Stands';
/** The layers over what the legs do: both arms, and the right one alone with what it carries. */
const [ARMS, HAND] = [1, 2];
/** What they need both hands for. */
const USES = ['Sweeps', 'Lights'];
/** How high somebody's eyes are, in heights of their middle. */
const EYES = 1.8;

const animator = ({ ctx, me }: Person) => ctx.animator(me);

/** Nobody pushes them, and they stand where they belong. */
export const rests = ({ ctx, me }: Person): boolean => ctx.body.get(me)?.asleep !== false && ctx.walker.get(me)?.status !== 'walking';

/** They take on a pose and keep it: after a bump again, once they have caught themselves. */
export function holds(g: Person, pose: string, fade = 0.4): void {
  const body = animator(g);
  const now = body?.state();
  if (body === null || now === pose || now === `${pose} in` || (now === ON_FOOT && !rests(g))) return;
  if (!body.play(pose, fade) && now !== STANDS) body.play(STANDS, fade);
}

/** `sits` as `Sits`. */
export const poseOf = (what: string): string => what.charAt(0).toUpperCase() + what.slice(1);

/** They get into a pose that has a way in. */
export const settles = (g: Person, pose: string): boolean => animator(g)?.play(`${pose} in`, 0.25) ?? false;
/** They get out of theirs, if it has a way out (true: they are at it). `fast`: as many times as quick. */
export function rises(g: Person, fast = 1): boolean {
  const body = animator(g);
  const now = body?.state() ?? '';
  if (now.endsWith(' out')) return true;
  if (gesture(g) === 'Speaks') gestures(g, 'Nothing');
  if (now === ON_FOOT || !body?.play(`${now.replace(/ in$/, '')} out`, 0.12)) return false;
  body.setSpeed(fast);
  return true;
}
/** As quick as ever again. */
export const steadies = (g: Person): void => void animator(g)?.setSpeed(1);

/** What the arms do over it, once. */
export const gestures = (g: Person, name: string, fade = 0.2): boolean => animator(g)?.play(name, fade, ARMS) ?? false;
export const gesture = (g: Person): string => animator(g)?.state(ARMS) ?? '';

/** A broom or a pole in their right hand: they hold it upright while they do not use it. */
export function carries(g: Person): void {
  const body = animator(g);
  const pose = USES.includes(body?.state() ?? '') ? 'Nothing' : 'Carries';
  if (body !== null && body.state(HAND) !== pose) body.play(pose, 0.3, HAND);
}

// ---- where to -------------------------------------------------------------------------------------

export function goes({ ctx, me }: Person, to: Vec3, speed: number, within = 0.1): void {
  ctx.walker.face(me);
  ctx.walker.go(me, to, speed, within);
}
export const stops = ({ ctx, me }: Person): void => void ctx.walker.stop(me);
/** They turn to a point. */
export const faces = ({ ctx, me }: Person, at: Vec3 | null): void => void ctx.walker.face(me, at);
export const aheadOf = ({ ctx, me }: Person): Vec3 => ahead(ctx.world.worldTransform(me).rotation);

/** They stand there now, whatever is between. */
export function puts({ ctx, me, middle }: Person, spot: Spot): void {
  const half = Math.atan2(spot.ahead[0], spot.ahead[2]) / 2;
  ctx.walker.stop(me);
  ctx.walker.face(me);
  ctx.entity(me)?.set('transform', { position: over(spot.at, middle), rotation: [0, Math.sin(half), 0, Math.cos(half)] });
}

// ---- eyes and voice -------------------------------------------------------------------------------

/** Where somebody's (or something's) head is. */
export function headOf({ ctx }: Person, id: string): Vec3 | null {
  const there = ctx.world.worldTransform(id);
  return there === undefined ? null : over(there.position, 0.72 * there.scale[1]);
}

/** They look at somebody or at a point for so many seconds. */
export function looks({ s, now }: Person, at: string | Vec3, seconds: number): void {
  s.looks = at;
  s.looksUntil = now + seconds;
}

/** Their eyes go to what they look at, else to `by` (an object's id), else here and there (`about`) or where they face. */
export function eyes(g: Person, by: string | null, about: boolean): void {
  const { s, ctx, now, at, middle } = g;
  if (now > s.looksUntil) s.looks = by;
  if (s.looks === null && about) {
    if (now > s.glances) {
      s.glances = now + ctx.random.range(1.5, 6);
      // Half of the time just ahead.
      if (ctx.random.chance(0.5)) looks(g, over(add(at, left(aheadOf(g), ctx.random.range(-65, 65)), 6), middle * ctx.random.range(1.1, 1.8)), ctx.random.range(0.8, 2.2));
    }
  }
  const point = typeof s.looks === 'string' ? headOf(g, s.looks) : s.looks;
  const body = animator(g);
  // Nobody looks at what is behind them.
  const seen = point !== null && far(at, point) > 0.2 && dotAhead(g, point) > -0.2;
  body?.setLookWeight(seen ? 1 : 0);
  if (seen) body?.setLookPoint(point);
}
const dotAhead = (g: Person, point: Vec3): number => {
  const [a, b] = [aheadOf(g), way(g.at, point)];
  return a[0] * b[0] + a[2] * b[2];
};

export const eyesOf = ({ at, middle }: Person): Vec3 => over(at, middle * EYES);

/** They say one of these. */
export function says({ ctx }: Person, lines: readonly string[]): void {
  ctx.messages.send(TELL.says, ctx.random.pick(lines) ?? '');
}
export const sounds = ({ ctx, me }: Person, id: string, volume: number): void =>
  void ctx.audio.play(id, { entityId: me, volume, pitch: ctx.random.range(0.88, 1.14), refDistance: 3, maxDistance: 40 });
