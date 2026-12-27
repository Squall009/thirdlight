/**
 * What somebody does about a danger: they start, and then run out of its
 * sight or, too near and of little nerve, cower where they are. They tell
 * whoever sees them run, look out when it has been quiet for a while, and go
 * back to what they were doing. What only rolls at them they step out of the
 * way of.
 *
 *   startled → (cowers →) flees → hides → peeks → goes …
 */
import type { HeardEventRecord } from '@thirdlight/runtime';

import { LINES, TELL, add, ahead, dot, far, left, over as above, playersOf, pointed, way, type Vec3 } from '@lib/town';

import { eyesOf, faces, gestures, goes, holds, looks, rests, rises, says, sounds, steadies, stops } from './body';
import { goesOn, walks } from './day';
import { calls } from './help';
import { calm } from './manners';
import { begins, lasts, over, toDay, type Doing, type Person } from './state';

/** So near to a danger somebody of little nerve cowers (metres). */
const CLOSE = 5;
/** Metres one who runs is seen from, and is believed. */
const SEEN = 9;
/** Metres to a front door of their own they run home. */
const HOME = 22;
/** Nobody hides nearer to it than this. */
const NEAREST = 11;
/** Metres at which who is behind it all counts as having done it. */
const DID_IT = 6;

/** Who does this stays where they are when somebody wants to get by. */
const BUSY = ['sits', 'works', 'sweeps', 'lights'];

const AFRAID: readonly Doing[] = ['startled', 'flees', 'cowers', 'hides', 'peeks'];
const hidden = ({ s }: Person): boolean => s.doing === 'hides' || s.doing === 'cowers' || s.doing === 'peeks';

/** A noise: a danger they run from, a thing that rolls at them, or something to look at. */
export function hears(g: Person, e: HeardEventRecord): void {
  const { s, ctx, p, now } = g;
  if (e.other === g.me || s.doing === 'inside') return;
  if (String(p.fears).split(' ').includes(e.name)) return minds(g, e.at, e.other);
  if (!calm(g) || dodges(g, e)) return;
  if (now < s.looksUntil && s.looks !== null) return;
  looks(g, above(e.at, 0.8), ctx.random.range(1.5, 3));
  if (ctx.random.chance(0.12)) says(g, LINES.noise);
}

/** There is danger at a point: who is near runs, who is not looks up. */
export function minds(g: Person, at: Vec3, whose: string): void {
  const { s, ctx, p, now } = g;
  if (s.doing === 'inside' || s.doing === 'enters') return;
  // Who sees who did it keeps away from them for a while.
  const culprit = ctx.world.worldTransform(whose)?.position;
  if (culprit !== undefined && playersOf(ctx).includes(whose) && ctx.senses.of(g.me, whose)?.seen === true) {
    s.wary = now + 100;
    s.waryOf = whose;
  }
  if (p.helps) return calls(g, at, whose);
  const near = far(g.at, at);
  if (near > p.flees) {
    if (calm(g)) looks(g, above(at, 1), ctx.random.range(2, 5));
    return;
  }
  const again = AFRAID.includes(s.doing);
  s.danger = at;
  s.whose = whose;
  s.calm = now + p.quiet * ctx.random.range(0.8, 1.6);
  if (again && !(hidden(g) && near < NEAREST)) return;
  if (!again) toDay(g, TELL.away);
  s.hides = false;
  stops(g);
  ctx.walker.avoid(g.me, []);
  // Who sits is up in no time.
  rises(g, 2);
  gestures(g, 'Starts', 0.05);
  looks(g, above(at, 0.8), 3);
  begins(g, 'startled', again ? 0.1 : ctx.random.range(0.15, 0.55));
}

function startled(g: Person): void {
  const { s, ctx, at, now } = g;
  if (!over(g)) return;
  const near = far(at, s.danger);
  if (ctx.random.chance(0.35)) {
    sounds(g, String(g.p.scream), 0.55);
    ctx.messages.send(TELL.help, pointed(s.danger, s.whose));
  }
  says(g, LINES.danger);
  ctx.messages.send(TELL.danger, pointed(s.danger, s.whose));
  if (near < CLOSE && s.nerve < 0.4 && now - s.since < 1) begins(g, 'cowers', ctx.random.range(2.5, 5));
  else flees(g);
}

/** Down with the head between the arms, until it gets the better of them. */
function cowers(g: Person): void {
  holds(g, 'Cowers', 0.18);
  if (over(g)) flees(g);
}

/** Away from it at once; where to the level knows a moment later. */
function flees(g: Person): void {
  const { s, ctx, p, at } = g;
  steadies(g);
  begins(g, 'flees', 11);
  const home = p.home === null ? undefined : ctx.world.worldTransform(p.home)?.position;
  if (home !== undefined && far(at, home) < HOME && far(home, s.danger) > NEAREST && dot(way(at, home), way(at, s.danger)) < 0.4) {
    s.hides = true;
    s.what = 'home';
    toDay(g, TELL.wants, `=${p.home}`);
    return begins(g, 'asks', 1);
  }
  const out = add(at, left(way(s.danger, at), ctx.random.range(-35, 35)), 7);
  goes(g, ctx.nav.nearest(out, 4) ?? out, p.runs, 0.5);
  s.search = ctx.nav.findPlaces(at, { within: 34, count: 8, gap: 2, hiddenFrom: [above(s.danger, 1.5)], apart: [{ at: s.danger, radius: NEAREST }], avoid: [{ at: s.danger, radius: 7, cost: 6 }] });
}

/** The level has answered: to one of the places that hide them, near by but not near to it. */
export function hidesAt(g: Person, places: readonly { readonly at: Vec3; readonly way: number }[]): void {
  const { s, ctx, p } = g;
  s.search = -1;
  if (s.doing !== 'flees' || places.length === 0) return;
  const cost = new Map(places.map((place) => [place, place.way - 0.7 * Math.min(25, far(place.at, s.danger)) + ctx.random.range(0, 6)]));
  goes(g, places.reduce((a, b) => (cost.get(b) < cost.get(a) ? b : a)).at, p.runs, 0.3);
}

function runs(g: Person): void {
  const { s, ctx, me } = g;
  const status = ctx.walker.get(me)?.status;
  if (status === 'walking' && !over(g)) return;
  if (s.search >= 0 && lasts(g) < 3) return;
  // Not far enough yet.
  if (far(g.at, s.danger) < NEAREST && !over(g)) return flees(g);
  faces(g, s.danger);
  begins(g, 'hides');
}

/** Crouched or against the wall, with an eye on where it was. */
function hides(g: Person): void {
  const { s, ctx, now } = g;
  holds(g, s.nerve < 0.65 ? 'Cowers' : 'Waits');
  looks(g, above(s.danger, 1), 1);
  if (now < s.calm) return;
  begins(g, 'peeks', ctx.random.range(1.2, 3));
}
function peeks(g: Person): void {
  const { s, ctx } = g;
  holds(g, 'Waits');
  looks(g, above(s.danger, 1), 0.5);
  if (!over(g)) return;
  if (ctx.random.chance(0.5)) says(g, LINES.quiet);
  returns(g);
}

/** Back to what they were at; their spot is still theirs. */
export function returns(g: Person): void {
  g.s.danger = null;
  if (g.s.place !== null && g.s.act !== 'home') walks(g);
  else goesOn(g);
}

/** Somebody else runs from something. */
export function told(g: Person, at: Vec3, whose: string, from: string): void {
  const { s, ctx, p } = g;
  if (!calm(g) || s.danger !== null || p.helps) return;
  const runner = ctx.world.worldTransform(from)?.position;
  if (runner !== undefined && far(g.at, runner) < SEEN && far(g.at, at) < p.flees * 1.3) minds(g, at, whose);
}

// ---- out of the way ---------------------------------------------------------------------------------

/** What made the noise comes at them, and is about to run into them: a step to the side (true). */
function dodges(g: Person, e: HeardEventRecord): boolean {
  const { s, ctx, at, p } = g;
  const [vx, , vz] = ctx.body.get(e.other)?.velocity ?? [0, 0, 0];
  const speed = Math.hypot(vx, vz);
  if (speed < 1.5) return false;
  const line: Vec3 = [vx / speed, 0, vz / speed];
  const to: Vec3 = [at[0] - e.at[0], 0, at[2] - e.at[2]];
  const beside = to[0] * line[2] - to[2] * line[0];
  const ahead = dot(to, line);
  if (ahead < 0.3 || Math.abs(beside) > 0.95 || ahead / speed > 1.5) return false;
  // Not everybody is quick enough.
  if (s.nerve < 0.25) return false;
  rises(g, 2);
  gestures(g, 'Starts', 0.05);
  looks(g, e.other, 1.5);
  if (ctx.random.chance(0.4)) says(g, LINES.aside);
  makesWay(g, e.at, line, p.runs);
  return true;
}
/** Out of the way of somebody or something that is there and comes along `line`: to the side they are on already. */
function makesWay(g: Person, from: Vec3, line: Vec3, speed: number): void {
  const { s, at } = g;
  const beside = (at[0] - from[0]) * line[2] - (at[2] - from[2]) * line[0];
  if (s.doing !== 'goes') toDay(g, TELL.away);
  goes(g, add(at, left(line, beside > 0 ? 90 : -90), 1.35 - Math.abs(beside)), speed, 0.15);
  faces(g, from);
  begins(g, 'aside', 1.8);
}
/** Somebody asks to be let through: who only stands there steps aside. */
export function letsBy(g: Person, who: string): void {
  const { s, ctx, p } = g;
  const there = ctx.world.worldTransform(who);
  if (there === undefined || !calm(g) || s.doing === 'goes' || BUSY.includes(s.act)) return;
  looks(g, who, 1.5);
  makesWay(g, there.position, ahead(there.rotation), p.walks);
}
function aside(g: Person): void {
  if (over(g) && (rests(g) || lasts(g) > 3)) returns(g);
}

export const FEARS: Readonly<Partial<Record<Doing, (g: Person) => void>>> = { startled, cowers, flees: runs, hides, peeks, aside };
