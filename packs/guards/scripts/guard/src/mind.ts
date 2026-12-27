/**
 * What a guard does, and what next. Each doing is a function that is called
 * every step until another one begins:
 *
 *   post → wonder → startled → open ⇄ run → hide ⇄ out
 *                                 side ↗     ↘ waits → hunt → back → post
 *
 * It learns of whom it is after (its foe) from its senses, and half a second
 * later whatever another one of its group sees. One that goes along with a
 * player (`along` in place of `post`) fights where they are: it does not go
 * looking for anybody, and leaves a fight when they have gone on.
 */
import type { NavAvoid, NavPlace, SensedOther } from '@thirdlight/runtime';

import { TELL, add, clamp, dot, feetOf, from, unit, walled, type Vec3 } from '@lib/guards';

import { EYES, KNEELING, STRIKE_AGAIN, aimsAt, fires, lowers, ready, reloads, says, swings } from './body';
import { begins, calm, type Doing, type Guard } from './state';

/** Seconds between two looks at what the others see. */
const RADIO = 0.5;
/** Nobody of the group has seen their foe for so long: they go and look. Sooner when a noise is all they know of. */
const LOST = 5;
const HEARD = 1.8;
/** Somebody so near is struck, not shot. */
const STRIKES = 1.9;
/** Nearer than this it does not wait for its turn. */
const CLOSE = 4.5;
/** Seconds it stands and fires at one who is that near, and runs on before it does so again. */
const STANDS = 1.3;
const RUNS_ON = 1.2;
/** With less than this share of its health it falls back, once. */
const WEAK = 0.38;
/** Metres somebody may move and still count as staying where they are, and how long they have to. */
const STAYS = 3;
const STAYS_FOR = 5;
/** Seconds it takes aim before the first round. */
const AIMS = 0.35;
/** Seconds without sight of its foe after which it no longer keeps the rifle up. */
const BLIND = 2.5;
/** Seconds after the last one it knew of went down in which it notices nobody: a player who starts again is not met at the gate. */
const RESTS = 4;
/** Who goes along with a player has caught up with them this much nearer than where it leaves a fight (a share). */
const CAUGHT_UP = 0.4;

const over = ({ s, now }: Guard): boolean => now >= s.until;
const lasts = ({ s, now }: Guard): number => now - s.since;

// ---- what it knows --------------------------------------------------------------------------------

/** Whom it has on its mind, as it last saw or heard them: somebody who is on their feet. */
function foeOf({ s, ctx, now }: Guard): SensedOther | null {
  const me = ctx.entityId;
  if (now < s.rests || s.late) {
    ctx.senses.forget(me);
    return null;
  }
  for (;;) {
    const foe = ctx.senses.best(me);
    if (foe === null || (ctx.health.get(foe.other)?.current ?? 1) > 0) return foe;
    ctx.senses.forget(me, foe.other);
    if (ctx.senses.best(me) !== null) continue;
    s.rests = now + RESTS;
    return null;
  }
}
/** Whether it is about to go down. */
function weak({ ctx }: Guard): boolean {
  const life = ctx.health.get(ctx.entityId);
  return life !== null && life.current < life.max * WEAK;
}
const far = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[2] - b[2]);
const eyesOf = (foe: SensedOther): Vec3 => add(foe.at, [0, foe.height > 0 ? foe.height * 0.93 : EYES, 0]);
/** What it aims at: what shows of them, or where their chest was. */
const markOf = (foe: SensedOther): Vec3 => (foe.seen ? foe.point : add(foe.at, [0, Math.max(0.4, (foe.height > 0 ? foe.height : 1.8) * 0.72), 0]));
/** It does not know of anybody for sure. */
const unsure = (doing: Doing): boolean => calm(doing) || doing === 'wonder';

/** Every step: what the others call out, what it heard, and what the level answered. */
export function listens(g: Guard): void {
  const { s, ctx, now } = g;
  const me = ctx.entityId;
  const foe = foeOf(g);
  const alarmed = ctx.messages.received(TELL.alarm).some((m) => m.value === s.group.name && m.from !== me);
  if (alarmed && unsure(s.doing)) s.told = Math.min(s.told, now + ctx.random.range(0.3, 0.9));
  // By radio: what one sees the others know a moment later.
  if (now >= s.told || (!unsure(s.doing) && (foe === null || !foe.seen) && ctx.stepIndex % Math.round(RADIO / g.dt) === 0)) {
    s.told = Infinity;
    const seen = seenByOthers(g);
    if (seen !== null) ctx.senses.tell(me, seen.other, seen.at, 1);
  }
  const answer = ctx.nav.places.find((a) => a.search === s.search);
  if (answer !== undefined) {
    s.search = -1;
    s.places = answer.places;
  }
  const { heard } = s;
  s.heard = null;
  if (foe?.seen) s.sawAt = now;
  if (heard !== null && unsure(s.doing) && now >= s.rests && !s.late) {
    if (heard.shot) startles(g, 0.4);
    else if (s.doing !== 'wonder') wonders(g, heard.at);
    else if (foe !== null) s.glance = add(heard.at, [0, 1.4, 0]);
  }
  if (foe !== null && foe.sure >= 1 && unsure(s.doing)) startles(g, s.doing === 'wonder' ? 0.22 : 0.42);
  if (foe !== null && (s.still === null || far(foe.at, s.still) > STAYS)) {
    s.still = foe.at;
    s.stillAt = now;
  }
}

function seenByOthers({ s, ctx }: Guard): SensedOther | null {
  let best: SensedOther | null = null;
  for (const id of s.group.up) {
    if (id === ctx.entityId) continue;
    const knows = ctx.senses.best(id);
    if (knows !== null && knows.sure >= 1 && knows.by !== 'told' && (best === null || knows.since < best.since)) best = knows;
  }
  return best;
}

/** It has found somebody, or was hit: a moment to take it in, and a call to the others. */
export function startles(g: Guard, seconds: number): void {
  const { s, ctx, p } = g;
  begins(g, 'startled', seconds * ctx.random.range(0.8, 1.3));
  ctx.walker.stop(ctx.entityId);
  s.group.ask(ctx, 'look', false);
  s.glance = null;
  s.outs = 0;
  if (seenByOthers(g) === null) {
    says(g, foeOf(g)?.by === 'sight' ? 'Contact!' : 'Shots!', p.alarm_sound);
    ctx.signals.emit(`${p.group}-alarm`);
  }
  ctx.messages.send(TELL.alarm, p.group);
}

function wonders(g: Guard, at: Vec3): void {
  const { s, ctx, p } = g;
  begins(g, 'wonder', p.follows ? 2.5 : 5);
  ctx.walker.stop(ctx.entityId);
  s.glance = add(at, [0, 1.4, 0]);
  if (!p.follows) s.group.ask(ctx, 'look');
  if (s.group.many('look') === 0) says(g, 'What was that?');
}

// ---- where to go ----------------------------------------------------------------------------------

/** Where the others of its group are, or are going. */
function others({ s, ctx }: Guard): { at: Vec3; radius: number }[] {
  const places = [...s.group.up].filter((id) => id !== ctx.entityId).map((id) => ctx.walker.get(id)?.to ?? feetOf(ctx, id));
  return places.filter((at) => at !== null).map((at) => ({ at, radius: 2.2 }));
}

/** The ground its foe looks at: ways go round it. */
function watched(g: Guard, foe: SensedOther): NavAvoid[] {
  const ahead = unit(from(foe.at, g.at));
  return [5, 10].map((away) => ({ at: add(foe.at, ahead, away), radius: 4, cost: 2.5 }));
}

/** Asks the level for a place; it answers a few steps later (`answered`). */
function asks(g: Guard, what: 'cover' | 'side' | 'corners', foe: SensedOther): void {
  const { s, ctx, at } = g;
  s.places = null;
  const [eyes, chest] = [eyesOf(foe), add(foe.at, [0, 1.2, 0])];
  const apart = [...others(g), { at: foe.at, radius: 5 }];
  if (what === 'cover') s.search = ctx.nav.findPlaces(at, { within: weak(g) || s.far ? 30 : 17, count: 10, gap: 1.5, hiddenFrom: [eyes], low: KNEELING, eyes: EYES, sees: [chest], apart, avoid: watched(g, foe) });
  else if (what === 'side') {
    // Which side is shorter to it.
    const line = unit(from(foe.at, at));
    const [left, right]: Vec3[] = [[line[2], 0, -line[0]], [-line[2], 0, line[0]]];
    const mate = others(g)[0]?.at ?? foe.at;
    const side = dot(from(foe.at, mate), left) > 0 ? right : left;
    s.search = ctx.nav.findPlaces(at, { within: 42, count: 8, gap: 2, sees: [chest], eyes: EYES, apart, side: { of: foe.at, toward: add(foe.at, side, 5), degrees: 100 }, avoid: watched(g, foe) });
  } else s.search = ctx.nav.findPlaces(foe.at, { within: 13, count: 6, gap: 3.5, hiddenFrom: [add(foe.at, [0, EYES, 0])] });
}

/** What the level answered to its question (null: not yet, or that was read already). */
function answered({ s }: Guard): readonly NavPlace[] | null {
  const { places } = s;
  s.places = null;
  return places;
}

/** The best of several places to fire from: soon there, as far from its foe as it likes, not where it was just now, and near the player it goes along with. */
function pick(g: Guard, places: readonly NavPlace[], foe: SensedOther): NavPlace | null {
  const { s, p, ctx } = g;
  const wished = weak(g) ? p.distance + 8 : p.distance;
  const leader = s.leader === null ? null : feetOf(ctx, s.leader);
  let best: { place: NavPlace; cost: number } | null = null;
  for (const place of places) {
    const again = s.cover !== null && far(s.cover.at, place.at) < 1.5 ? 9 : 0;
    const away = leader === null ? 0 : Math.max(0, far(place.at, leader) - p.leash / 2);
    const cost = place.way + 1.3 * Math.abs(far(place.at, foe.at) - wished) + again + 2 * away + ctx.random.range(0, 2.5);
    if (best === null || cost < best.cost) best = { place, cost };
  }
  return best?.place ?? null;
}

/** Whether a wall as high as the place needs stands between it and its foe: else it kneels there. */
const kneelsAt = ({ ctx }: Guard, place: NavPlace, foe: SensedOther): boolean => !walled(ctx, eyesOf(foe), add(place.at, [0, EYES, 0]));

const goes = ({ ctx }: Guard, to: Vec3, speed: number, within = 0.12): boolean => ctx.walker.go(ctx.entityId, to, speed, within);

/** After anything in a fight: it stays where it is and fires while it looks for cover. */
function regroups(g: Guard, foe: SensedOther): void {
  g.s.group.ask(g.ctx, 'side', false);
  g.s.far = false;
  asks(g, 'cover', foe);
  begins(g, 'open', 2);
}

// ---- before a fight -------------------------------------------------------------------------------

/** On its round, or where it was put. It looks to its sides now and then, and up when it glimpses something. */
function post(g: Guard): void {
  g.s.low = false;
  lowers(g);
  const foe = foeOf(g);
  if (foe !== null && foe.sure > 0.25 && foe.sure < 1) return wonders(g, foe.at);
  glances(g);
}

/** Now and then it looks to a side. */
function glances({ s, ctx, now, at }: Guard): void {
  if (now < s.glanceAt) return;
  s.glanceAt = now + ctx.random.range(1.6, 4.2);
  const { rotation } = ctx.world.worldTransform(ctx.entityId);
  const turn = 2 * Math.atan2(rotation[1], rotation[3]) + ctx.random.pick([-1, 0, 0, 1]) * ctx.random.range(0.5, 1.1);
  s.glance = add(at, [Math.sin(turn) * 9, EYES - 0.1, Math.cos(turn) * 9]);
  ctx.senses.look(ctx.entityId, s.glance);
}

/** With a player: near them, on their heels when they go on, and on a knee when they crouch. */
function along(g: Guard): void {
  const { s, ctx, p, at } = g;
  const me = ctx.entityId;
  lowers(g);
  if (s.leader === null || ctx.entity(s.leader) === null) s.leader = ctx.players.nearest(at)?.entityId ?? null;
  const leader = s.leader === null ? null : feetOf(ctx, s.leader);
  if (leader === null) return;
  const them = ctx.physics.characterState(s.leader);
  const pace = them === undefined ? 0 : Math.hypot(them.velocity.x, them.velocity.z);
  const [away, status] = [far(at, leader), ctx.walker.get(me)?.status];
  const near = away < p.leash * CAUGHT_UP;
  // Where it cannot follow them it looks after itself.
  s.late = status !== 'blocked' && (away > p.leash || (s.late && !near));
  s.low = near && them !== undefined && them.stance !== 'stand';
  // As fast as they go, and faster the more it has fallen behind.
  if (away > p.stays_within + (pace > 0.3 ? 0 : 0.8) || status === 'walking') goes(g, leader, clamp(pace + (away - p.stays_within) * 0.9, 1.2, Math.max(p.run, pace)), p.stays_within);
  const foe = foeOf(g);
  if (foe !== null && foe.sure > 0.25 && foe.sure < 1) return wonders(g, foe.at);
  glances(g);
}

/** It turns to what it heard; one of the group goes to see what it was. */
function wonder(g: Guard): void {
  const { s, ctx, at } = g;
  const me = ctx.entityId;
  const spot = s.glance;
  if (spot === null) return returns(g);
  ctx.walker.face(me, spot);
  ctx.senses.look(me, spot);
  if (over(g)) {
    s.group.ask(ctx, 'look', false);
    ctx.senses.forget(me);
    return returns(g);
  }
  if (lasts(g) < 1.2 || !s.group.turn(ctx, 'look', 1)) return;
  // Near enough to see the spot is near enough.
  if (far(at, spot) > 2.5) {
    goes(g, add(spot, [0, -1.4, 0]), 1.9, 1.5);
    s.until = g.now + 3.5;
  }
}

function startled(g: Guard): void {
  const foe = foeOf(g);
  if (foe !== null) {
    g.ctx.walker.face(g.ctx.entityId, foe.at);
    if (foe.seen) aimsAt(g, markOf(foe));
  }
  if (!over(g)) return;
  if (foe === null) return ends(g);
  regroups(g, foe);
}

// ---- the fight ------------------------------------------------------------------------------------

/** What goes before everything in a fight: somebody close by is struck; it ends when nobody is there any more, or when the player it goes along with has gone on. True: it does something else now. */
function interrupted(g: Guard, foe: SensedOther | null): foe is null {
  const { s, ctx, p, now, at } = g;
  const leader = s.leader === null ? null : feetOf(ctx, s.leader);
  s.late = leader !== null && far(at, leader) > p.leash;
  if (foe === null || s.late) {
    ctx.senses.forget(ctx.entityId);
    ends(g);
    return true;
  }
  if (foe.seen && far(at, foe.at) < STRIKES && now > s.struck + STRIKE_AGAIN && ready(g)) {
    s.low = false;
    aimsAt(g, markOf(foe));
    swings(g, foe.other);
  }
  return false;
}

/** It gives up: nobody there. */
function ends(g: Guard): void {
  const { s, ctx } = g;
  for (const what of ['fire', 'side', 'hunt', 'look']) s.group.ask(ctx, what, false);
  s.low = false;
  s.cover = null;
  lowers(g);
  ctx.walker.face(ctx.entityId);
  ctx.senses.look(ctx.entityId);
  returns(g);
}

/** Back to the player it goes along with, to its round, or to where it stood. */
export function returns(g: Guard): void {
  begins(g, g.p.follows ? 'along' : g.ctx.patrol.setActive(g.ctx.entityId, true) ? 'post' : 'back');
}

/** Degrees its fire is wide at first, on its feet, and after a fright. */
const wild = (g: Guard): number => clamp(2.6 - 2.2 * (g.now - g.s.aimedAt - AIMS), 0, 2.6) + (g.ctx.walker.get(g.ctx.entityId)?.speed ?? 0) * 0.7 + (1 - g.s.nerve) * 2;

/** Out of cover: it fires from where it is until it knows a place to go to. */
function open(g: Guard): void {
  const { s, ctx, at } = g;
  const foe = foeOf(g);
  if (interrupted(g, foe)) return;
  const near = far(at, foe.at);
  // Who does not see them leaves the turn to those who do.
  s.group.ask(ctx, 'fire', foe.seen);
  const blind = g.now - s.sawAt > BLIND;
  if (blind) {
    lowers(g);
    s.glance = markOf(foe);
  } else aimsAt(g, markOf(foe));
  // On one knee it is a smaller mark.
  s.low = !blind && lasts(g) > 0.5 && near > CLOSE && ctx.walker.get(ctx.entityId)?.status !== 'walking';
  if (foe.seen && g.now - s.aimedAt > AIMS && (near < CLOSE || s.group.turn(ctx, 'fire', g.p.at_once))) fires(g, wild(g) + 0.4);
  // Somebody right before it is fired at before it turns away.
  if (foe.seen && near < CLOSE && lasts(g) < STANDS) return;
  const places = answered(g);
  if (places !== null) {
    const place = pick(g, places, foe);
    if (place !== null) {
      s.cover = { at: place.at, look: place.look ?? place.at, low: kneelsAt(g, place, foe) };
      s.outs = 0;
      return runs(g);
    }
    // Nowhere to hide near by: it asks for places further away.
    if (!s.far) {
      s.far = true;
      asks(g, 'cover', foe);
    }
  }
  // They are out of its sight: it comes nearer, two of the group all the way.
  if (!foe.seen && s.far && !g.p.follows) {
    s.group.ask(ctx, 'hunt');
    const within = s.group.turn(ctx, 'hunt', 2) ? CLOSE : g.p.distance;
    if (near > within) goes(g, foe.at, 2.4, within);
  }
  if (!over(g)) return;
  if (foe.since > (foe.by === 'hearing' ? HEARD : LOST)) return loses(g);
  asks(g, 'cover', foe);
  begins(g, 'open', 2);
}

function runs(g: Guard): void {
  const { s, ctx, p } = g;
  s.group.ask(ctx, 'fire', false);
  s.group.ask(ctx, 'hunt', false);
  s.low = false;
  goes(g, s.cover!.at, p.run);
  begins(g, 'run', 9);
}

/** From cover to cover: a few steps with the rifle up and the eyes on its foe, a longer way as fast as it can. */
function run(g: Guard): void {
  const { s, ctx } = g;
  const foe = foeOf(g);
  if (interrupted(g, foe)) return;
  const going = ctx.walker.get(ctx.entityId);
  const short = (going?.left ?? 0) < 2.6;
  if (short && foe.seen) aimsAt(g, markOf(foe));
  else {
    lowers(g);
    ctx.walker.face(ctx.entityId);
    s.glance = markOf(foe);
  }
  if (going?.status === 'arrived') return hides(g);
  // Somebody in its way close by, or no way there.
  if (going?.status === 'blocked' || over(g) || (foe.seen && far(g.at, foe.at) < CLOSE && lasts(g) > RUNS_ON)) return regroups(g, foe);
}

function hides(g: Guard): void {
  const { s, ctx, p } = g;
  s.bare = 0;
  s.bursts = 0;
  if (weak(g)) s.fled = true;
  goes(g, s.cover!.at, 1.6);
  begins(g, 'hide', p.hides * ctx.random.range(0.7, 1.3) * (1 + (1 - s.nerve) * 1.4) + (weak(g) ? 1.2 : 0));
}

/** Behind cover: it reloads, waits for its turn, and sees to it that the cover is one. */
function hide(g: Guard): void {
  const { s, ctx, p, dt, now } = g;
  const foe = foeOf(g);
  if (interrupted(g, foe)) return;
  const cover = s.cover!;
  s.low = cover.low;
  ctx.walker.face(ctx.entityId, eyesOf(foe));
  s.glance = markOf(foe);
  if (lasts(g) > 0.25) lowers(g);
  if (s.rounds < p.magazine * 0.45) {
    if (ready(g) && ctx.random.chance(0.4)) says(g, 'Reloading!');
    reloads(g);
  }
  // Whoever it sees from its hiding place sees it too.
  s.bare = foe.seen ? s.bare + dt : Math.max(0, s.bare - dt);
  if (s.bare > (far(g.at, foe.at) < CLOSE ? 0.1 : 0.35) && ready(g)) return regroups(g, foe);
  if (!over(g) || !ready(g)) return;
  if (foe.since > LOST) return loses(g);
  if (goesRound(g, foe)) return;
  s.group.ask(ctx, 'fire');
  if (!s.group.turn(ctx, 'fire', p.at_once)) return;
  s.low = false;
  s.aimedAt = now;
  if (far(cover.at, cover.look) > 0.2) goes(g, cover.look, 1.6, 0.06);
  begins(g, 'out', 3.4);
}

/** Up or a step aside, a burst or two, and back. */
function out(g: Guard): void {
  const { s, ctx } = g;
  const foe = foeOf(g);
  if (interrupted(g, foe)) return;
  s.low = false;
  aimsAt(g, markOf(foe));
  // Whom it does not see any more it keeps under fire for a while: that holds them where they are.
  const there = ctx.walker.get(ctx.entityId)?.status !== 'walking';
  if (there && g.now - s.aimedAt > AIMS && (foe.seen || (foe.since < 2.5 && s.bursts < 1))) fires(g, wild(g));
  if (!over(g) && s.nerve > 0.3 && s.bursts < 2 && (foe.seen || lasts(g) < 1.8)) return;
  s.group.ask(ctx, 'fire', false);
  s.outs += 1;
  // Not twice from the same place, more or less.
  if (s.outs >= 3 || (s.outs >= 2 && ctx.random.chance(0.5)) || (weak(g) && !s.fled)) return regroups(g, foe);
  hides(g);
}

/** Somebody who stays where they are is come at from the side, by one of the group at a time. */
function goesRound(g: Guard, foe: SensedOther): boolean {
  const { s, ctx, p, now } = g;
  if (!p.flanks || s.group.up.size < 2 || s.nerve < 0.55 || weak(g) || now - s.stillAt < STAYS_FOR) return false;
  s.group.ask(ctx, 'side');
  if (!s.group.turn(ctx, 'side', 1)) return false;
  asks(g, 'side', foe);
  begins(g, 'side', 14);
  return true;
}

function side(g: Guard): void {
  const { s, ctx, p, at } = g;
  const foe = foeOf(g);
  if (interrupted(g, foe)) return;
  const places = answered(g);
  if (places !== null) {
    const place = pick(g, places, foe);
    if (place === null) return regroups(g, foe);
    says(g, 'Going round the side!');
    s.low = false;
    s.cover = null;
    ctx.walker.avoid(ctx.entityId, watched(g, foe));
    goes(g, place.look ?? place.at, p.run, 0.3);
  }
  if (s.search !== -1) return over(g) ? regroups(g, foe) : undefined;
  const status = ctx.walker.get(ctx.entityId)?.status;
  const near = far(at, foe.at);
  if (foe.seen && (near < 8 || status === 'arrived')) {
    // There it is, from the side: it fires at once.
    aimsAt(g, markOf(foe));
    if (near < 6) ctx.walker.stop(ctx.entityId);
    if (g.now - s.aimedAt > AIMS) fires(g, wild(g));
  } else {
    lowers(g);
    ctx.walker.face(ctx.entityId, status === 'arrived' ? foe.at : null);
    s.glance = eyesOf(foe);
    // Nobody is where it thought: a moment to be sure.
    if (status === 'arrived') s.until = Math.min(s.until, g.now + 1.5);
  }
  if (!over(g) && s.bursts < 3 && status !== 'blocked') return;
  ctx.walker.avoid(ctx.entityId, []);
  s.stillAt = g.now;
  regroups(g, foe);
}

// ---- after it -------------------------------------------------------------------------------------

/** Nobody of the group has seen them for a while. */
function loses(g: Guard): void {
  const { s, ctx, p } = g;
  if (p.follows) {
    ctx.senses.forget(ctx.entityId);
    return ends(g);
  }
  s.group.ask(ctx, 'fire', false);
  s.group.ask(ctx, 'side', false);
  s.group.ask(ctx, 'hunt');
  s.low = false;
  begins(g, 'waits', 24);
}

/** It keeps the rifle on where they were, and comes nearer, until it is its turn to go and look. */
function waits(g: Guard): void {
  const { s, ctx, p } = g;
  const foe = foeOf(g);
  if (interrupted(g, foe)) return;
  aimsAt(g, markOf(foe));
  if (foe.seen || (foe.by !== 'hearing' && foe.since < LOST / 2)) {
    s.group.ask(ctx, 'hunt', false);
    return regroups(g, foe);
  }
  if (over(g)) return ends(g);
  if (far(g.at, foe.at) > p.distance) goes(g, foe.at, 2.1, p.distance);
  if (!s.group.turn(ctx, 'hunt', 2)) return;
  says(g, 'Moving up!');
  s.corners = [foe.at];
  asks(g, 'corners', foe);
  begins(g, 'hunt', 26);
}

/** To where they were last, and then to where one could hide near there. */
function hunt(g: Guard): void {
  const { s, ctx, at, now } = g;
  const foe = foeOf(g);
  if (interrupted(g, foe)) return;
  if (foe.since < 0.4 && foe.by !== 'hearing') {
    s.group.ask(ctx, 'hunt', false);
    return regroups(g, foe);
  }
  // Heard again: there.
  if (foe.since < 0.4) s.corners[0] = foe.at;
  const places = answered(g);
  if (places !== null) s.corners.push(...places.map((x) => x.at));
  const [next] = s.corners;
  if (over(g) || (next === undefined && s.search === -1)) {
    says(g, 'Nobody here.');
    ctx.senses.forget(ctx.entityId);
    return ends(g);
  }
  if (next === undefined) return;
  aimsAt(g, add(next, [0, 1.2, 0]));
  if (far(at, next) > 1.6 && ctx.walker.get(ctx.entityId)?.status !== 'blocked') {
    goes(g, next, 2.1, 1.4);
    s.glanceAt = now + ctx.random.range(0.7, 1.2);
  } else if (now > s.glanceAt) s.corners.shift();
}

/** To where it stood at first, and it turns the way it faced. */
function back(g: Guard): void {
  const { s, ctx, at } = g;
  s.low = false;
  const foe = foeOf(g);
  if (foe !== null && foe.sure > 0.25 && foe.sure < 1) return wonders(g, foe.at);
  const { at: stood, ahead } = s.post!;
  if (far(at, stood) > 0.4) return void goes(g, stood, 1.5, 0.3);
  ctx.walker.face(ctx.entityId, add(stood, ahead, 5));
  begins(g, 'post');
}

const DOES: Readonly<Record<Doing, (g: Guard) => void>> = {
  asleep: () => {}, down: () => {}, rises: (g) => (over(g) ? returns(g) : undefined),
  post, along, wonder, startled, open, run, hide, out, side, waits, hunt, back,
};
export const acts = (g: Guard): void => DOES[g.s.doing](g);

