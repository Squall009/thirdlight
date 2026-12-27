/**
 * The day of a town: its clock and its light, and who is where. People ask it
 * for a place and give it back; it says whose turn it is among those who are
 * together, keeps those who are indoors, and shows what is said over people's
 * heads. One object of the level carries it.
 */
import type { BehaviorContext, BehaviorMessage } from '@thirdlight/runtime';

import {
  TELL, add, between, clockFace, dayOf, dot, everySo, far, hourIn, hourOf, hoursTo, partAt, placeOf, placesOf, playersOf, putsOn, shareOf, sinceMidnight, stepOf, timeOf, way,
  withScript, type Part, type Place, type Vec3,
} from '@lib/town';

import { checks } from './check';

export const properties = {
  begins: property.number(10, { min: 0, max: 24, step: 0.25, group: 'Clock', label: 'Hour it begins' }),
  minutes: property.number(12, { min: 0, group: 'Clock', label: 'Minutes a day takes', tooltip: '0: the clock stands still.' }),
  jumps: property.string('', { group: 'Clock', label: 'Action that lets time pass', tooltip: 'An action of the project: it gets dark for a moment, and then it is the next of the hours below.' }),
  hours: property.string('7, 12, 18, 21:30', { group: 'Clock', label: 'To these hours' }),
  looks: property.string('', { group: 'Light', tooltip: 'Which environment preset the scene looks like at which hour, as "5 night, 6:30 dawn, 9 day, 18 day, 20 dusk, 22 night": it goes over from one to the next. "day" is the scene as it is.' }),
  takes_turns: property.number(6, { min: 1, group: 'People', label: 'Seconds one talks', tooltip: 'Of those who are together one talks and the others listen, by turns.' }),
};

/** Somebody at a place, and whether they are there or only on their way. */
interface Guest {
  readonly who: string;
  there: boolean;
}
interface Known extends Place {
  open: boolean;
  readonly guests: (Guest | null)[];
  /** Whose turn it is, and until when. */
  turn: string;
  until: number;
}
/** Somebody indoors: behind which door, and when they come out: at an hour (since the first midnight), or after so many seconds of the game. */
interface Indoors {
  readonly door: string;
  readonly hour: number;
  readonly second: number;
}
interface Said {
  who: string;
  until: number;
}

interface State {
  begun: boolean;
  looks: readonly Part<string>[];
  places: Map<string, Known>;
  /** How many of them were looked at (`check`). */
  checked: number;
  /** Where somebody was before: they do not go there again at once. */
  was: Map<string, string>;
  indoors: Map<string, Indoors>;
  /** When somebody last came through a door. */
  doors: Map<string, number>;
  said: Said[];
  /** When it began to get dark for a jump (null: none is on), and whether time has jumped. */
  dark: number | null;
  jumped: boolean;
}

/** Bubbles that are shown at once, how long, and from how far away (metres). */
const BUBBLES = 4;
const READS = 3.2;
const HEARS = 13;
/** Seconds between two who come out of one door. */
const APART = 2;
/** What people rather do where somebody is already, and what those who are at it do without turns. */
const TOGETHER = ['talks', 'sits', 'plays'];
const TAG = 'plays';
/** What is done at one place after the other: the nearest is next, whatever they feel like. */
const IN_TURN = ['lights'];
/** Where nobody stands for long, and metres beside somebody's way within which others are in it. */
const ON_THE_MOVE = ['walks', 'home', TAG];
const BESIDE = 5;
/** Seconds it takes to get dark for a jump, stays dark, and takes to get light again. */
const [DIMS, DARK, CLEARS] = [0.35, 0.45, 0.7];

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => ({
    begun: false,
    looks: dayOf(String(it.properties.looks)).map(({ from, does: [look] }) => ({ from, does: look === 'day' ? '' : look })),
    places: new Map(), checked: 0, was: new Map(), indoors: new Map(), doors: new Map(),
    said: Array.from({ length: BUBBLES }, () => ({ who: '', until: 0 })),
    dark: null, jumped: false,
  }),

  step(s: State, ctx: BehaviorContext): void {
    if (!s.begun) begin(s, ctx);
    goesOn(s, ctx);
    jumps(s, ctx);
    for (const place of s.places.values()) if (place.turn !== '' && place.what !== TAG && timeOf(ctx) >= place.until) passes(s, ctx, place, nextOf(place));
    if (!everySo(ctx, 10)) return;
    wakes(s, ctx);
    checks(ctx, [...s.places.values()], (s.checked += 1) - 1);
    s.said.forEach((bubble, i) => bubble.who !== '' && timeOf(ctx) > bubble.until && shows(s, ctx, i, '', ''));
  },

  onMessage(s: State, e: BehaviorMessage, ctx: BehaviorContext): void {
    const value = String(e.value ?? '');
    if (e.name === TELL.wants) finds(s, ctx, e.from, value);
    else if (e.name === TELL.there || e.name === TELL.away) comes(s, ctx, e.from, e.name === TELL.there);
    else if (e.name === TELL.leaves) leaves(s, ctx, e.from);
    else if (e.name === TELL.passes) {
      const place = whereIs(s, e.from);
      if (place?.turn === e.from) passes(s, ctx, place, value);
    } else if (e.name === TELL.inside) goesIn(s, ctx, e.from, value);
    else if (e.name === TELL.opens) {
      const place = s.places.get(e.from) ?? knows(s, placeOf(ctx, e.from));
      if (place !== null) place.open = e.value === true;
    } else if (e.name === TELL.says) says(s, ctx, e.from, value);
  },
};

function begin(s: State, ctx: BehaviorContext): void {
  s.begun = true;
  // A saved game knows how late it is.
  if (hourOf(ctx) === null) putsOn(ctx, Number(ctx.properties.begins));
  for (const place of placesOf(ctx)) knows(s, place);
  for (const who of withScript(ctx, 'town-person')) ctx.entity(who)?.set('object', { active: true });
  s.said.forEach((_, i) => shows(s, ctx, i, '', ''));
  ctx.ui.show('town');
  // Everybody is put where they are at this hour: that is behind a curtain, as after a jump.
  s.dark = timeOf(ctx) - DIMS;
  s.jumped = true;
}

// ---- the clock and the light ------------------------------------------------------------------------

function goesOn(s: State, ctx: BehaviorContext): void {
  // It was put back (`startsOver`): this scene is about to be loaded again, and its Day begins then.
  if (hourOf(ctx) === null) return;
  const minutes = Number(ctx.properties.minutes);
  if (minutes > 0) putsOn(ctx, (stepOf(ctx) * 24) / (minutes * 60));
  if (!everySo(ctx, 30)) return;
  const hour = hourOf(ctx);
  ctx.ui.set('town.clock', clockFace(hour));
  const parts = partAt(s.looks, hour);
  if (parts !== null) ctx.environment.blend(parts[0].does, parts[1].does, shareOf(parts[0], parts[1], hour));
}

/** On to the next of the hours one can wait for, in the dark: everybody is where they are at that hour. */
function jumps(s: State, ctx: BehaviorContext): void {
  const now = timeOf(ctx);
  const { jumps: action, hours } = ctx.properties;
  if (s.dark === null) {
    if (action === '' || !ctx.input.pressed(String(action))) return;
    s.dark = now;
    s.jumped = false;
    s.said.forEach((_, i) => shows(s, ctx, i, '', ''));
  }
  const since = now - s.dark;
  if (since >= DIMS && !s.jumped) {
    s.jumped = true;
    const from = hourOf(ctx);
    // Not to one that is as good as now.
    const wait = Math.min(...String(hours).split(',').map((words) => hoursTo(from, hourIn(words) ?? from)).filter((long) => long > 0.1));
    if (Number.isFinite(wait)) putsOn(ctx, wait);
    for (const place of s.places.values()) {
      place.guests.length = 0;
      place.turn = '';
    }
    s.doors.clear();
    ctx.messages.send(TELL.jumps);
  }
  const dark = since < DIMS ? since / DIMS : 1 - Math.max(0, since - DIMS - DARK) / CLEARS;
  ctx.ui.set('town.dark', Math.max(0, dark));
  if (s.jumped && dark <= 0) s.dark = null;
}

// ---- who is where -----------------------------------------------------------------------------------

function knows(s: State, place: Place | null): Known | null {
  if (place === null) return null;
  const known: Known = { ...place, open: true, guests: [], turn: '', until: 0 };
  s.places.set(place.id, known);
  return known;
}

const thereAt = (place: Known): readonly string[] => place.guests.filter((g) => g?.there === true).map((g) => g.who);
function whereIs(s: State, who: string): Known | null {
  for (const place of s.places.values()) if (place.guests.some((g) => g?.who === who)) return place;
  return null;
}

/** The first spot of a place nobody has (−1: all are taken). */
function freeAt(place: Known): number {
  const at = place.guests.findIndex((g) => g === null);
  return at >= 0 ? at : place.guests.length < place.people ? place.guests.length : -1;
}

/** Finds somebody a place: near by, open, with room, and one where others are for those who like company. */
function finds(s: State, ctx: BehaviorContext, who: string, wants: string): void {
  leaves(s, ctx, who);
  const place = wants.startsWith('=') ? (s.places.get(wants.slice(1)) ?? knows(s, placeOf(ctx, wants.slice(1)))) : best(s, ctx, who, wants);
  const n = place === null ? -1 : freeAt(place);
  if (n < 0) return void ctx.messages.send(TELL.gets, '', who);
  place.guests[n] = { who, there: false };
  const serves = place.needs === null ? undefined : thereAt(s.places.get(place.needs))[0];
  ctx.messages.send(TELL.gets, [place.id, n, serves ?? '-', ...onTheWay(s, ctx, who, place)].join(' '), who);
}

/** The places on somebody's way to another where others stand, the first ones first. */
function onTheWay(s: State, ctx: BehaviorContext, who: string, to: Known): string[] {
  const where = (id: string): Vec3 => ctx.world.worldTransform(id)?.position ?? [0, 0, 0];
  const [from, goal] = [where(who), where(to.id)];
  const [long, along] = [far(from, goal), way(from, goal)];
  const found: { readonly id: string; readonly on: number }[] = [];
  for (const place of s.places.values()) {
    if (place === to || ON_THE_MOVE.includes(place.what) || !place.guests.some((g) => g !== null)) continue;
    const here = where(place.id);
    const on = Math.max(0, Math.min(long, dot(way(from, here), along) * far(from, here)));
    if (far(here, add(from, along, on)) < BESIDE) found.push({ id: place.id, on });
  }
  return found.sort((a, b) => a.on - b.on).slice(0, 8).map(({ id }) => id);
}

function best(s: State, ctx: BehaviorContext, who: string, what: string): Known | null {
  const at = ctx.world.worldTransform(who)?.position ?? [0, 0, 0];
  const hour = hourOf(ctx);
  let found: Known | null = null;
  let least = Infinity;
  for (const place of s.places.values()) {
    if (place.what !== what || !place.open || !between(hour, place.from, place.to) || freeAt(place) < 0) continue;
    if (place.needs !== null && thereAt(s.places.get(place.needs) ?? place).length === 0) continue;
    const here = ctx.world.worldTransform(place.id);
    if (here === undefined) continue;
    const company = TOGETHER.includes(what) && place.guests.some((g) => g !== null);
    const cost = far(at, here.position) / 5 + (IN_TURN.includes(what) ? 0 : ctx.random.range(0, 6)) - (company ? 4 : 0) + (s.was.get(who) === place.id ? 9 : 0);
    if (cost < least) [found, least] = [place, cost];
  }
  return found;
}

function comes(s: State, ctx: BehaviorContext, who: string, there: boolean): void {
  const place = whereIs(s, who);
  const guest = place?.guests.find((g) => g?.who === who);
  if (guest == null || guest.there === there) return;
  const next = nextOf(place);
  guest.there = there;
  // The first one there has the turn; who goes hands it on.
  passes(s, ctx, place, place.turn === '' || place.turn === who ? (there ? who : next) : place.turn);
}

function leaves(s: State, ctx: BehaviorContext, who: string): void {
  comes(s, ctx, who, false);
  const place = whereIs(s, who);
  if (place === null) return;
  s.was.set(who, place.id);
  place.guests[place.guests.findIndex((g) => g?.who === who)] = null;
}

/** Who is next at a place: the one after whoever has the turn. */
function nextOf(place: Known): string {
  const there = thereAt(place);
  return there[(there.indexOf(place.turn) + 1) % there.length] ?? '';
}

function passes(s: State, ctx: BehaviorContext, place: Known, to: string): void {
  const there = thereAt(place);
  place.turn = there.includes(to) ? to : (there[0] ?? '');
  place.until = timeOf(ctx) + Number(ctx.properties.takes_turns) * ctx.random.range(0.6, 1.5);
  const all = [place.turn, ...there.filter((who) => who !== place.turn)].join(' ');
  for (const who of there) ctx.messages.send(TELL.turn, all, who);
}

// ---- indoors ---------------------------------------------------------------------------------------

/** Behind a door somebody is out of the game until they come out again. */
function goesIn(s: State, ctx: BehaviorContext, who: string, words: string): void {
  const [until, door] = words.split(' ');
  const hides = until.startsWith('+');
  s.indoors.set(who, { door, hour: hides ? 0 : sinceMidnight(ctx) + hoursTo(hourOf(ctx), Number(until)), second: hides ? timeOf(ctx) + Number(until) : 0 });
  leaves(s, ctx, who);
  ctx.entity(who)?.set('object', { active: false });
  tells(s, ctx, door);
}

function wakes(s: State, ctx: BehaviorContext): void {
  const [now, hours] = [timeOf(ctx), sinceMidnight(ctx)];
  for (const [who, { door, hour, second }] of s.indoors) {
    if (second > now || hour > hours || now < (s.doors.get(door) ?? -APART) + APART) continue;
    // Whoever the dark put somewhere does not come out of a door.
    if (s.dark === null) s.doors.set(door, now);
    s.indoors.delete(who);
    ctx.entity(who)?.set('object', { active: true });
    tells(s, ctx, door);
  }
}

/** A door knows how many are behind it. */
const tells = (s: State, ctx: BehaviorContext, door: string): void => void (door !== '' && ctx.messages.send(TELL.within, [...s.indoors.values()].filter((i) => i.door === door).length, door));

// ---- what is said ----------------------------------------------------------------------------------

/** What somebody says near a player stands over their head for a while. */
function says(s: State, ctx: BehaviorContext, who: string, words: string): void {
  const at = ctx.world.worldTransform(who)?.position;
  if (s.dark !== null || at === undefined || !playersOf(ctx).some((id) => far(ctx.world.worldTransform(id)?.position ?? [Infinity, 0, 0], at) < HEARS)) return;
  const own = s.said.findIndex((bubble) => bubble.who === who);
  const i = own >= 0 ? own : s.said.findIndex((bubble) => bubble.who === '');
  if (i >= 0) shows(s, ctx, i, who, words);
}

function shows(s: State, ctx: BehaviorContext, i: number, who: string, words: string): void {
  s.said[i] = { who, until: timeOf(ctx) + READS };
  ctx.ui.set(`town.says${i + 1}`, { who, words, shown: who !== '' });
}
