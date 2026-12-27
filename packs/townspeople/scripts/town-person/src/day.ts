/**
 * What somebody does all day, and how one thing leads to the next:
 *
 *   asks → goes → turns → does → (rises →) asks …
 *                  knocks → enters → inside → leaves → asks …
 *
 * Their day says what; the script Day says where; here they go there and do
 * it. What stands in `DOES` has more to it than a pose.
 */
import { LINES, TELL, add, dot, far, groundOf, hourOf, hoursTo, left, partAt, placeOf, placesOf, spotOf, way, type Part, type Vec3 } from '@lib/town';

import { asksRoom } from './manners';
import { aheadOf, faces, gestures, goes, holds, looks, poseOf, puts, rests, rises, says, settles, steadies } from './body';
import { begins, lasts, over, toDay, type Doing, type Person } from './state';

/** What of all they do is their day's: another part of it ends it. */
const DAILY: readonly Doing[] = ['idles', 'asks', 'goes', 'turns', 'does'];
/** Later than this for a part of their day somebody is put where they would be by now (hours). */
const LATE = 0.75;
/** Seconds after which they give up on a place they do not get to. */
const TRIES = 4;
/** Metres: so near to where they stroll to they turn to the next. */
const BY = 1.5;
/** Metres behind the door they are gone, or before the wall of a house that is solid behind it. */
const [BEHIND, BEFORE] = [0.7, 0.3];

// ---- the day ----------------------------------------------------------------------------------------

function partNow({ s, ctx }: Person): Part | null {
  const hour = hourOf(ctx);
  return hour === null ? null : (partAt(s.day, (hour - s.late + 24) % 24)?.[0] ?? null);
}
/** Hours since a part of their day began, and until the next one does. */
const into = ({ s, ctx }: Person, part: Part): number => hoursTo(part.from + s.late, hourOf(ctx));
function untilNext({ s, ctx }: Person): number {
  const next = partAt(s.day, (hourOf(ctx) - s.late + 24) % 24)?.[1];
  return next === undefined ? 24 : hoursTo(0, next.from + s.late);
}

/** Every time they think: whether it is time for something else. */
export function minds(g: Person): void {
  const { s } = g;
  if (s.hides || !DAILY.includes(s.doing)) return;
  const part = partNow(g);
  if (part === s.part) return;
  s.part = part;
  goesOn(g);
}

/** The clock runs: they are where their day has them. */
function starts(g: Person): void {
  if (hourOf(g.ctx) !== null) atOnce(g);
}
/** Where they are supposed to be by now they are at once. */
export function atOnce(g: Person): void {
  const { s } = g;
  s.part = partNow(g);
  s.hides = false;
  s.danger = null;
  s.place = null;
  chooses(g, true);
}

/** On to something else their day has for them; who sits gets up first. */
export function goesOn(g: Person): void {
  if (rises(g)) return begins(g, 'rises', 2.5);
  chooses(g, false);
}
function getsUp(g: Person): void {
  if (!over(g) && rises(g)) return;
  chooses(g, false);
}

function chooses(g: Person, put: boolean): void {
  const { s, ctx, p, now } = g;
  const does = s.part?.does ?? ['waits'];
  const others = does.filter((what) => what !== s.what);
  s.what = ctx.random.pick(others.length > 0 ? others : does);
  s.enough = does.length > 1 ? now + p.changes * ctx.random.range(0.5, 1.5) : Infinity;
  s.atOnce = put;
  asks(g);
}

function asks(g: Person): void {
  const { s, ctx, p } = g;
  steadies(g);
  const own = s.what === 'home' ? p.home : s.what === 'work' ? p.work : null;
  toDay(g, TELL.wants, own === null ? s.what : `=${own}`);
  begins(g, 'asks', 1);
}

/** The Day has found them a place (or none). */
export function gets(g: Person, answer: string): void {
  const { s, ctx, p } = g;
  const [id, n, serves, ...others] = answer.split(' ');
  // Something happened meanwhile.
  if (s.doing !== 'asks') return void (id !== '' && toDay(g, TELL.leaves));
  s.place = id === '' ? null : placeOf(ctx, id);
  s.spot = s.place === null ? null : spotOf(ctx, s.place, Number(n));
  s.act = s.place?.what ?? s.what;
  s.serves = serves === '-' ? '' : serves;
  passesBy(g, others);
  s.there = [];
  if (s.spot === null) return finds(g);
  const put = s.atOnce;
  s.atOnce = false;
  if (!put) return walks(g);
  if (s.what === 'home') {
    s.door = id;
    puts(g, { at: within(g), ahead: left(s.spot.ahead, 180) });
    return isIn(g);
  }
  s.door = '';
  puts(g, s.spot);
  // Who strolls sets out from there.
  if (s.what === 'walks') asks(g);
  else isThere(g);
}

/** They go round those who stand together at these places. */
function passesBy({ ctx, me }: Person, places: readonly string[]): void {
  const grounds = places.flatMap((id) => groundOf(ctx, placeOf(ctx, id)) ?? []);
  ctx.walker.avoid(me, grounds.map((ground) => ({ ...ground, cost: 8 })));
}

/** Nothing free of that kind: they go for a walk, or wait. */
function finds(g: Person): void {
  const { s, now, ctx } = g;
  if (s.what === 'walks') return begins(g, 'idles', ctx.random.range(3, 7));
  s.what = 'walks';
  s.enough = now + ctx.random.range(8, 16);
  asks(g);
}
function idles(g: Person): void {
  holds(g, 'Waits');
  if (over(g)) goesOn(g);
}

// ---- there and back ---------------------------------------------------------------------------------

/** To their spot, or back to it. */
export function walks(g: Person): void {
  const { s, p, now } = g;
  steadies(g);
  [s.wasAt, s.stuck] = [null, now];
  goes(g, s.spot.at, s.hides ? p.runs : p.walks * (0.92 + 0.16 * s.nerve), s.what === 'walks' ? BY / 2 : 0.1);
  begins(g, 'goes', 120);
}

function goesThere(g: Person): void {
  const { s, ctx, now, me, at } = g;
  const near = far(at, s.spot.at);
  const status = ctx.walker.get(me)?.status;
  if (s.what === 'walks' && near < BY) return now < s.enough ? asks(g) : goesOn(g);
  if (status === 'arrived' || (status === 'blocked' && near < 0.8)) return arrives(g);
  if (s.wasAt === null || far(at, s.wasAt) > 0.35) [s.wasAt, s.stuck] = [at, now];
  if (over(g) || now - s.stuck > TRIES) return goesOn(g);
  if (now - s.stuck > 1.2 && now - s.asked > TRIES) wantsBy(g);
}

/** Somebody is in their way, or a door that has shut before them: they ran into a house, and are to come out again. */
function wantsBy(g: Person): void {
  const { s, ctx, at, now } = g;
  s.asked = now;
  const door = placesOf(ctx).find((place) => place.opens && far(at, ctx.world.worldTransform(place.id)?.position ?? [Infinity, 0, 0]) < 1.6);
  if (door === undefined) asksRoom(g);
  else ctx.messages.send(TELL.knocks, 'out', door.id);
}

function arrives(g: Person): void {
  const { s, ctx } = g;
  faces(g, add(s.spot.at, s.spot.ahead, 6));
  if (s.what !== 'home') return begins(g, 'turns', 1.2);
  s.door = s.place.id;
  ctx.messages.send(TELL.knocks, 'in', s.door);
  begins(g, 'knocks', s.place.opens ? 12 : 0.4);
}

/** They turn the way one stands there. */
function turns(g: Person): void {
  if (dot(aheadOf(g), g.s.spot.ahead) < 0.985 && !over(g)) return;
  settles(g, poseOf(g.s.act));
  isThere(g);
}
function isThere(g: Person): void {
  const { s, ctx } = g;
  toDay(g, TELL.there);
  s.did = -1;
  begins(g, 'does', ctx.random.range(5, 15));
}

// ---- behind doors -----------------------------------------------------------------------------------

/** Metres past their spot before the door, towards it: where they are gone, and where they are. */
const deep = ({ s }: Person): number => s.place.before + (s.room ? BEHIND : -BEFORE);
const past = ({ s, at }: Person): number => dot(way(s.spot.at, at), s.spot.ahead) * far(s.spot.at, at);
/** Where one stands behind the door, and where one gets to who comes out: beside whoever waits before it. */
const within = (g: Person): Vec3 => add(g.s.spot.at, g.s.spot.ahead, deep(g));
const outside = ({ s }: Person): Vec3 => add(s.spot.at, left(s.spot.ahead, s.nerve < 0.5 ? 90 : -90), 0.8);

/** The door is open; `room`: there is some behind it, else they are gone on the doorstep and come from there. */
export function opened(g: Person, room: boolean): void {
  const { s } = g;
  s.room = room;
  if (s.doing === 'knocks') {
    goes(g, within(g), 1.2, room ? 0.2 : 0.02);
    begins(g, 'enters', room ? 3.5 : 1);
  } else if (s.doing === 'leaves') {
    if (past(g) > deep(g) + 0.1) puts(g, { at: within(g), ahead: left(s.spot.ahead, 180) });
    goes(g, outside(g), 1.2, 0.3);
  }
}
function knocks(g: Person): void {
  // Nobody opened, or it is only a place.
  if (over(g)) opened(g, true);
}
function enters(g: Person): void {
  const { s, at } = g;
  // On a doorstep it is as near to the wall as they get.
  const isThere = s.room ? past(g) > deep(g) - (over(g) ? 0.5 : 0.3) : past(g) > deep(g) - 0.1 || (over(g) && far(at, s.spot.at) < 0.7);
  if (isThere) isIn(g);
  // Somebody came the other way.
  else if (over(g)) walks(g);
}
/** They stay in until their day has something else for them, or for so many seconds. */
function isIn(g: Person, seconds = g.s.hides ? g.p.quiet * g.ctx.random.range(1.2, 2) : 0): void {
  const { s, ctx } = g;
  ctx.messages.send(TELL.through, true, s.door);
  toDay(g, TELL.inside, `${seconds > 0 ? `+${seconds.toFixed(1)}` : untilNext(g).toFixed(3)} ${s.door}`);
  begins(g, 'inside');
}

/** They are in the game again. */
export function wakes(g: Person): void {
  const { s, ctx } = g;
  if (s.doing !== 'inside') return begins(g, 'starts');
  s.part = partNow(g);
  if (!s.hides && s.part !== null && into(g, s.part) > LATE) return atOnce(g);
  s.hides = false;
  s.danger = null;
  ctx.messages.send(TELL.knocks, 'out', s.door);
  begins(g, 'leaves', 6);
}
function leaves(g: Person): void {
  const { s, ctx } = g;
  if (past(g) > 0.25) {
    if (!over(g)) return;
    // Something is in the way: back in, and out again later.
    if (past(g) > s.place.before - 0.3) {
      s.hides = true;
      return isIn(g, 5);
    }
  }
  ctx.messages.send(TELL.through, true, s.door);
  s.door = '';
  chooses(g, false);
}

// ---- what they do there -----------------------------------------------------------------------------

/** It is somebody else's turn, or somebody came or went. */
export function hearsTurn(g: Person, there: readonly string[]): void {
  const { s, ctx, me, now } = g;
  if (s.there[0] !== there[0]) s.turned = now;
  s.there = there;
  if (s.act === 'talks' && s.doing === 'does' && there.length > 1 && there[0] === me && ctx.random.chance(0.4)) says(g, LINES.chats);
}
const mine = ({ s, me }: Person): boolean => s.there[0] === me;

/** They stand together and talk: whoever has the turn to the others, one after the other. */
function talks(g: Person): void {
  const { s, ctx, me } = g;
  if (s.there.length < 2) return holds(g, 'Waits');
  holds(g, mine(g) ? 'Talks' : 'Listens', 0.5);
  if (mine(g) && g.now > s.looksUntil) looks(g, ctx.random.pick(s.there.filter((who) => who !== me)), ctx.random.range(1.2, 3));
}
/** On a bench: whoever has the turn talks with the arms. */
function sits(g: Person): void {
  holds(g, 'Sits');
  gestures(g, g.s.there.length > 1 && mine(g) ? 'Speaks' : 'Nothing', 0.4);
}

/** At a counter: they pick something, pay, and are off. */
function shops(g: Person): void {
  const { s, ctx } = g;
  holds(g, 'Shops');
  if (g.now > s.looksUntil && s.serves !== '' && ctx.random.chance(0.05)) looks(g, s.serves, 1.5);
  if (!over(g)) return;
  if (s.did < 0) {
    s.did = g.now;
    if (s.serves !== '') ctx.messages.send(TELL.serves, true, s.serves);
  } else if (g.now - s.did > 3) goesOn(g);
}
/** They have something in their hands for a customer, who takes it. */
export function serves(g: Person, who: string): void {
  if (g.s.doing !== 'does') return;
  looks(g, who, 3);
  gestures(g, 'Hands over');
  says(g, LINES.sells);
  g.ctx.messages.send(TELL.served, true, who);
}
export function served(g: Person): void {
  if (g.s.doing !== 'does') return;
  looks(g, g.s.serves, 2);
  gestures(g, 'Hands over');
  says(g, LINES.buys);
}

/** A lamp: they reach up, it burns, and on to the next one. */
function lights(g: Person): void {
  const { s, ctx } = g;
  holds(g, 'Lights');
  if (s.did < 0 && lasts(g) > 1) {
    s.did = g.now;
    ctx.messages.send(TELL.done, true, s.place.id);
  }
  if (lasts(g) > 1.9) asks(g);
}
/** The broom goes a while here and then somewhere else. */
function sweeps(g: Person): void {
  holds(g, 'Sweeps');
  if (over(g)) asks(g);
}

/** Tag: whoever has the turn runs after the others, the others run away, all of them round the place. */
function plays(g: Person): void {
  const { s, ctx, p, at, now, me } = g;
  const [it] = s.there;
  const others = s.there.filter((who) => who !== me && ctx.world.worldTransform(who) !== undefined);
  if (others.length === 0) return holds(g, 'Waits');
  const where = (who: string): Vec3 => ctx.world.worldTransform(who).position;
  if (it !== me) {
    looks(g, it, 0.5);
    if (far(at, where(it)) < 3.2) goes(g, awayFrom(g, where(it)), p.runs * 0.9, 0.3);
    else if (rests(g)) faces(g, where(it));
    return;
  }
  const prey = others.reduce((a, b) => (far(at, where(a)) < far(at, where(b)) ? a : b));
  looks(g, prey, 0.5);
  // A moment to turn round, then after them.
  if (now - s.turned < 1.4) return holds(g, 'Waits', 0.2);
  if (far(at, where(prey)) > 0.85) return goes(g, where(prey), p.runs, 0.5);
  gestures(g, 'Hands over', 0.1);
  says(g, LINES.tag);
  toDay(g, TELL.passes, prey);
}
/** Of eight ways the one that leads furthest from somebody, and not out of the round they play in. */
function awayFrom({ s, ctx, at }: Person, it: Vec3): Vec3 {
  const middle = ctx.world.worldTransform(s.place.id).position;
  const wide = Math.max(3, s.place.gap * 2.5);
  const worth = (to: Vec3): number => Math.min(4, far(to, it)) + dot(way(it, at), way(at, to)) - 2 * Math.max(0, far(to, middle) - wide);
  return [0, 45, 90, 135, 180, 225, 270, 315].map((turn) => add(at, left([0, 0, 1], turn), 2.2)).reduce((a, b) => (worth(b) > worth(a) ? b : a));
}

const DOES: Readonly<Record<string, (g: Person) => void>> = { talks, sits, shops, lights, sweeps, plays };

function does(g: Person): void {
  const { s, now } = g;
  const act = DOES[s.act];
  if (act !== undefined) act(g);
  else holds(g, poseOf(s.act));
  if (s.doing !== 'does') return;
  // Something carried them off for good.
  if (s.act !== 'plays' && far(g.at, s.spot.at) > 1.2 && rests(g)) return walks(g);
  if (now > s.enough) goesOn(g);
}

export const DAYS: Readonly<Partial<Record<Doing, (g: Person) => void>>> = { starts, asks: (g) => over(g) && begins(g, 'idles', 5), goes: goesThere, turns, does, rises: getsUp, idles, knocks, enters, leaves, inside: () => {} };
