/**
 * How somebody is with a player who comes by: a greeting, a word about what
 * they are doing for one who stops, a complaint for one who runs into them,
 * and a call for help when that goes on. And where they look meanwhile.
 */
import { LINES, TELL, dot, far, hourOf, playersOf, pointed, way } from '@lib/town';

import { aheadOf, eyes, eyesOf, gesture, gestures, looks, rests, says } from './body';
import type { Doing, Person } from './state';

/** Metres at which they greet, and at which they tell what they are about. */
const GREETS = 3.4;
const TELLS = 2.4;
/** They greet nobody who runs past (m/s), and tell nobody who does not stop. */
const RUNS = 3;
const STOPS = 0.4;
/** Seconds after a bump they remember it, and so many bumps they call for help. */
const REMEMBERS = 50;
const TOO_MANY = 3;
/** Metres a complaint is heard, and a call. */
const COMPLAINT = 10;
const CALL = 25;

/** They have a head for others. */
const CALM: readonly Doing[] = ['idles', 'goes', 'turns', 'does'];
export const calm = ({ s }: Person): boolean => CALM.includes(s.doing) && !s.hides;

/** The nearest player, and how far away. */
export function playerBy({ ctx, at }: Person): { readonly who: string; readonly far: number } | null {
  let best: { who: string; far: number } | null = null;
  for (const who of playersOf(ctx)) {
    const there = ctx.world.worldTransform(who);
    if (there !== undefined && (best === null || far(at, there.position) < best.far)) best = { who, far: far(at, there.position) };
  }
  return best;
}

/** Every time they think. */
export function minds(g: Person): void {
  const { s, ctx, now, me, p } = g;
  if (!calm(g)) return eyes(g, null, false);
  const by = playerBy(g);
  const knows = by !== null && by.far < GREETS ? ctx.senses.of(me, by.who) : null;
  if (knows?.seen === true) {
    const pace = Math.hypot(knows.velocity[0], knows.velocity[2]);
    if (now < s.wary && by.who === s.waryOf) wary(g, by.who);
    else if (p.greets && now > s.greets && pace < RUNS) greets(g, by.who);
    else if (now > s.tells && by.far < TELLS && pace < STOPS && dot(way(ctx.world.worldTransform(by.who).position, g.at), aheadOf(g)) < -0.3) tells(g, by.who);
  }
  complains(g);
  // Whose turn it is to talk they look at, unless it is theirs.
  const talker = s.there.length > 1 && s.there[0] !== me ? s.there[0] : null;
  eyes(g, s.doing === 'does' ? talker : null, !['works', 'sweeps', 'lights'].includes(s.act) || s.doing !== 'does');
}

function greets(g: Person, who: string): void {
  const { s, ctx, now } = g;
  // Not everybody says hello.
  const does = ctx.random.chance(0.65);
  s.greets = now + (does ? ctx.random.range(70, 140) : ctx.random.range(6, 15));
  s.tells = now + 4;
  if (!does) return;
  looks(g, who, ctx.random.range(2.5, 4));
  if (gesture(g) === 'Nothing') gestures(g, 'Greets');
  const hour = hourOf(ctx) ?? 12;
  const { morning, day, evening, night } = LINES.greets;
  says(g, hour < 5 || hour >= 22 ? night : hour < 11 ? morning : hour < 17.5 ? day : evening);
}

function tells(g: Person, who: string): void {
  const { s, ctx, now } = g;
  s.tells = now + ctx.random.range(9, 18);
  looks(g, who, 3);
  const about = LINES.about as Readonly<Record<string, readonly string[]>>;
  says(g, about[s.doing === 'does' ? s.act : s.what === 'home' ? 'home' : 'walks'] ?? about.waits);
}

function wary(g: Person, who: string): void {
  const { s, ctx, now } = g;
  looks(g, who, 1);
  if (now < s.tells) return;
  s.tells = now + ctx.random.range(8, 16);
  says(g, LINES.wary);
}

/** Whoever stands before them is in their way. */
export function asksRoom(g: Person): void {
  const { ctx, at, me } = g;
  const line = aheadOf(g);
  const isThere = (id: string): boolean => {
    const there = ctx.world.worldTransform(id)?.position;
    return id !== me && there !== undefined && far(at, there) < 1.3 && dot(line, way(at, there)) > 0.3;
  };
  const [others, players] = [ctx.world.withComponent('walker').filter(isThere), playersOf(ctx).filter(isThere)];
  if (others.length + players.length === 0) return;
  says(g, LINES.room);
  looks(g, [...players, ...others][0], 1.5);
  for (const id of others) ctx.messages.send(TELL.room, true, id);
}

// ---- run into ---------------------------------------------------------------------------------------

/** Somebody ran into them, or shoved them. */
export function bumped(g: Person, who: string): void {
  const { s, ctx, now } = g;
  // One bump is told of by both sides of it.
  if (now - s.bumpedAt < 0.4) return;
  s.bumps = playersOf(ctx).includes(who) ? (now - s.bumpedAt < REMEMBERS && s.bumpedBy === who ? s.bumps + 1 : 1) : 0;
  s.bumpedBy = who;
  s.bumpedAt = now;
  s.complains = now + ctx.random.range(0.5, 1);
}

/** Once they have caught themselves they say so; the third time they call for help. */
function complains(g: Person): void {
  const { s, ctx, now, at } = g;
  if (now < s.complains) return;
  if (!rests(g) && now < s.complains + 1.5) return;
  s.complains = Infinity;
  looks(g, s.bumpedBy, 3);
  s.greets = Math.max(s.greets, now + 40);
  if (gesture(g) === 'Nothing') gestures(g, 'Complains');
  if (s.bumps === 0) return says(g, LINES.bumped);
  const call = s.bumps >= TOO_MANY;
  says(g, call ? LINES.help : s.bumps > 1 ? LINES.again : LINES.bumped);
  ctx.senses.noise(eyesOf(g), call ? CALL : COMPLAINT, call ? 'call' : 'complaint', s.bumpedBy);
  if (!call) return;
  s.wary = now + 90;
  s.waryOf = s.bumpedBy;
  ctx.messages.send(TELL.help, pointed(at, s.bumpedBy));
}
