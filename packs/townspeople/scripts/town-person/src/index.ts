/**
 * Somebody who lives in a town. Their day is a line of text, `7:30 work, 12
 * sits | talks, 13 work, 21 home`: at each of these hours they go to a place
 * where one does that and do it (`day`). They greet players who come by, say
 * what they are about, mind being run into (`manners`), run from a danger and
 * come back when it is over (`fear`), or go and see to it (`help`).
 *
 * The object needs a Walker, a Character body and Senses, and an animator with
 * the states `body` plays; the script Day, once in the level, runs the clock
 * and hands out the places.
 */
import type { BehaviorContext, BehaviorMessage, HeardEventRecord, ImpactEventRecord } from '@thirdlight/runtime';

import { TELL, dayOf, over as above, pointIn, timeOf } from '@lib/town';

import { carries } from './body';
import { DAYS, atOnce, gets, hearsTurn, minds, opened, served, serves, wakes } from './day';
import { FEARS, hears, hidesAt, letsBy, told } from './fear';
import { HELPS, calls } from './help';
import { bumped, minds as manners, playerBy } from './manners';
import type { Person, State } from './state';

export const properties = {
  day: property.string('7 talks | walks, 12 sits | talks, 14 walks | talks | sits, 21 home', { group: 'Day', tooltip: 'What they do from which hour on, by commas; of several things (|) now one, now another. A word is what one does at a place (talks, sits, waits, shops, looks, sweeps, plays, lights…), "work" and "home" are the places named below, "walks" is a stroll.' }),
  home: property.entityRef(null, { group: 'Day', tooltip: 'Their front door. Without one they go to any.' }),
  work: property.entityRef(null, { group: 'Day', tooltip: 'The place they work at.' }),
  changes: property.number(45, { min: 5, group: 'Day', label: 'Something else after', tooltip: 'About how many seconds they do one of several things.' }),
  punctual: property.number(0.3, { min: 0, max: 3, step: 0.1, group: 'Day', label: 'Early or late by', tooltip: 'At most so many hours, the same every day.' }),

  walks: property.number(1.35, { min: 0.3, max: 7, step: 0.05, group: 'Body', label: 'Walks at', tooltip: 'Metres a second.' }),
  runs: property.number(4, { min: 0.3, max: 7, step: 0.1, group: 'Body', label: 'Runs at', tooltip: 'Metres a second.' }),
  soles: property.number(0.91, { min: 0, step: 0.01, group: 'Body', label: 'Origin over its soles', tooltip: 'How far the object\'s origin is from the floor they stand on, before it is scaled (metres).' }),

  carries: property.boolean(false, { group: 'Body', label: 'Has something long in hand', tooltip: 'A broom, a pole: an object of its own that rides their right hand (Socket). They hold it upright on the way and use it where they sweep or light lamps.' }),

  greets: property.boolean(true, { group: 'Manners', tooltip: 'They greet players who come near.' }),
  helps: property.boolean(false, { group: 'Manners', tooltip: 'They come when somebody calls for help, and see to a danger instead of running from it: a guard.' }),

  fears: property.string('bang shot scream', { group: 'Fear', tooltip: 'The noises they run from, as your scripts name them (ctx.senses.noise), by spaces.' }),
  flees: property.number(15, { min: 0, group: 'Fear', label: 'Runs from within', tooltip: 'Metres; from further away they only look.' }),
  quiet: property.number(9, { min: 0, group: 'Fear', label: 'Hides for', tooltip: 'About how many seconds it has to be quiet until they come out.' }),
  scream: property.assetRef('town-scream', { group: 'Fear' }),
};

/** Metres from a player within which they think ten times a second; the others do twice. */
const NEAR = 24;
const [OFTEN, SELDOM] = [10, 2];

const person = (s: State, ctx: BehaviorContext): Person => {
  const { position, scale } = ctx.world.worldTransform(ctx.entityId);
  const middle = Number(ctx.properties.soles) * scale[1];
  return { s, ctx, p: ctx.properties as Record<string, any>, me: ctx.entityId, now: timeOf(ctx), at: above(position, -middle), middle };
};

/** What they do about what they are told. */
const HEARS: Readonly<Record<string, (g: Person, e: BehaviorMessage) => void>> = {
  [TELL.gets]: (g, e) => {
    g.s.town = e.from;
    gets(g, String(e.value ?? ''));
  },
  [TELL.turn]: (g, e) => hearsTurn(g, String(e.value).split(' ')),
  [TELL.opened]: (g, e) => opened(g, e.value === true),
  [TELL.serves]: (g, e) => serves(g, e.from),
  [TELL.served]: served,
  [TELL.jumps]: atOnce,
  [TELL.room]: (g, e) => letsBy(g, e.from),
  [TELL.hurts]: (g, e) => bumped(g, String(e.value)),
  [TELL.danger]: (g, e) => e.from !== g.me && told(g, pointIn(e.value).at, pointIn(e.value).who, e.from),
  [TELL.help]: (g, e) => g.p.helps && calls(g, pointIn(e.value).at, pointIn(e.value).who),
};

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => ({
    doing: 'starts', since: 0, until: Infinity, every: 1, turn: 0, town: '',
    day: dayOf(String(it.properties.day)), late: 0, part: null, what: '', act: '', place: null, spot: null, serves: '', there: [], turned: 0, enough: Infinity, atOnce: false, hides: false, wasAt: null, stuck: 0, asked: -100, did: -1, door: '', room: true,
    looks: null, looksUntil: 0, glances: 0, greets: 0, tells: 0, bumps: 0, bumpedBy: '', bumpedAt: -10, complains: Infinity, wary: 0, waryOf: '',
    nerve: 0.5, danger: null, whose: '', calm: 0, search: -1, trouble: null, pushes: false,
  }),

  onEnable(s: State, ctx: BehaviorContext): void {
    const g = person(s, ctx);
    if (s.doing === 'starts') {
      s.late = Number(ctx.properties.punctual) * ctx.random.range(-1, 1);
      s.nerve = ctx.random.next();
      s.turn = Math.floor(ctx.random.range(0, 1000));
      s.greets = g.now + ctx.random.range(0, 3);
    }
    wakes(g);
  },

  step(s: State, ctx: BehaviorContext): void {
    if (s.search >= 0) {
      const answer = ctx.nav.places.find((a) => a.search === s.search);
      if (answer !== undefined) hidesAt(person(s, ctx), answer.places);
    }
    if (ctx.stepIndex % s.every !== s.turn % s.every) return;
    const g = person(s, ctx);
    const often = (playerBy(g)?.far ?? Infinity) < NEAR || FEARS[s.doing] !== undefined || HELPS[s.doing] !== undefined;
    s.every = Math.round((ctx.settings.fixed_step_hz ?? 120) / (often ? OFTEN : SELDOM));
    minds(g);
    (DAYS[s.doing] ?? FEARS[s.doing] ?? HELPS[s.doing])(g);
    manners(g);
    if (g.p.carries) carries(g);
  },

  onMessage(s: State, e: BehaviorMessage, ctx: BehaviorContext): void {
    HEARS[e.name]?.(person(s, ctx), e);
  },

  onHear(s: State, e: HeardEventRecord, ctx: BehaviorContext): void {
    hears(person(s, ctx), e);
  },
  onImpact(s: State, e: ImpactEventRecord, ctx: BehaviorContext): void {
    if (e.entity === ctx.entityId) bumped(person(s, ctx), e.other);
  },
};
