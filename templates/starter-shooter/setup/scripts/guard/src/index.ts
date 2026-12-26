/**
 * A guard: it walks its round, looks up when it hears a step, and fights
 * together with the others of its group. It fires from behind cover, moves on
 * when its cover is no good, goes round the side of a player who stays where
 * they are, ducks under fire and staggers when it is hit. Its visor says what
 * it is about: green, amber (it wonders), red (it fights).
 *
 * What it knows of the player comes from its `senses`, where it can go and
 * hide from `ctx.nav`, and its legs are a `walker`. `mind` decides what it
 * does, `body` does it.
 */
import type { BehaviorContext, HeardEventRecord } from '@thirdlight/runtime';

import { Group, TELL, hits, score, stepOf, timeOf, toward } from '@lib/combat';

import { AMBER, DARK, GREEN, RED, colour, holds, plays, says, sounds, steps } from './body';
import { acts, listens, startles } from './mind';
import { begins, type Guard, type State } from './state';

export const properties = {
  group: property.string('guards', { tooltip: 'Those of one group help each other. When all of them are down, the course goes on.' }),
  wakes: property.string('', { tooltip: 'The signal that switches it on; without one it is on from the start.' }),
  rifle: property.entityRef(null, { tooltip: 'What it holds.' }),
  visor: property.entityRef(null, { tooltip: 'The lamp over its eyes.' }),
  health: property.number(100, { min: 1, tooltip: 'How much damage it takes: a bullet in the head counts more than twice, one in an arm or a leg less.' }),

  at_once: property.number(2, { min: 1, step: 1, group: 'Fight', label: 'Fire at once', tooltip: 'How many of a group come out of cover at the same time; the others wait for their turn.' }),
  distance: property.number(11, { min: 2, group: 'Fight', tooltip: 'Metres it likes to have between itself and the player.' }),
  flanks: property.boolean(true, { group: 'Fight', tooltip: 'It goes round the side of a player who stays where they are.' }),
  run: property.number(4, { min: 0.5, max: 7, group: 'Fight', tooltip: 'Metres a second from cover to cover.' }),
  hides: property.number(1.3, { min: 0, group: 'Fight', tooltip: 'Seconds behind cover before it comes out again; longer under fire.' }),
  strike: property.number(35, { min: 0, group: 'Fight', tooltip: 'What a blow with the rifle takes from a player who comes too near.' }),

  damage: property.number(7, { min: 0, group: 'Fire' }),
  burst: property.number(4, { min: 1, step: 1, group: 'Fire', tooltip: 'Rounds in one go.' }),
  rate: property.number(560, { min: 1, group: 'Fire', label: 'Rounds a minute' }),
  pause: property.number(0.5, { min: 0, group: 'Fire', tooltip: 'Seconds between bursts.' }),
  spread: property.number(1.5, { min: 0, max: 20, group: 'Fire', tooltip: 'Degrees it may miss by; more at first, on the move, and after a hit.' }),
  magazine: property.number(24, { min: 1, step: 1, group: 'Fire', label: 'Rounds in a magazine' }),

  shot_sound: property.assetRef('rifle-shot', { group: 'Sounds' }),
  swing_sound: property.assetRef('swoosh', { group: 'Sounds' }),
  strike_sound: property.assetRef('strike-blunt', { group: 'Sounds' }),
  step_1: property.assetRef('step-1', { group: 'Sounds' }),
  step_2: property.assetRef('step-2', { group: 'Sounds' }),
  step_3: property.assetRef('step-3', { group: 'Sounds' }),
  step_4: property.assetRef('step-4', { group: 'Sounds' }),
  up_sound: property.assetRef('guard-up', { group: 'Sounds', tooltip: 'It is switched on.' }),
  alarm_sound: property.assetRef('guard-alarm', { group: 'Sounds', tooltip: 'It has found somebody.' }),
  word_1: property.assetRef('guard-word-1', { group: 'Sounds', tooltip: 'What it says to the others.' }),
  word_2: property.assetRef('guard-word-2', { group: 'Sounds' }),
  word_3: property.assetRef('guard-word-3', { group: 'Sounds' }),
  hit_sound: property.assetRef('guard-hit', { group: 'Sounds' }),
  down_sound: property.assetRef('guard-down', { group: 'Sounds' }),
};

/** From the middle of its body to the floor. */
const MIDDLE = 0.9;
/** A second between two starts at a hit. */
const JOLT = 0.3;

const guard = (s: State, ctx: BehaviorContext): Guard => {
  const [x, y, z] = ctx.world.worldTransform(ctx.entityId).position;
  return { s, ctx, p: ctx.properties as Record<string, any>, now: timeOf(ctx), dt: stepOf(ctx), at: [x, y - MIDDLE, z] };
};

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => ({
    begun: false, group: new Group(String(it.properties.group)), health: Number(it.properties.health), nerve: 1, rounds: Number(it.properties.magazine), doing: 'post', since: 0, until: Infinity, post: null,
    cover: null, outs: 0, bare: 0, search: -1, places: null, far: false, sawAt: -10, rests: 0, corners: [], still: null, stillAt: 0, fled: false,
    low: false, aims: false, aimedAt: 0, mark: null, glance: null, glanceAt: 0, next: 0, left: 0, bursts: 0, reloads: 0, struck: -10, jolted: -10, walked: 0, colour: '',
    told: Infinity, heard: null, said: '', saidAt: 0,
  }),

  step(s: State, ctx: BehaviorContext): void {
    const g = guard(s, ctx);
    if (!s.begun) begin(g);
    s.group.hear(ctx);
    if (s.doing === 'down') return;
    if (s.doing === 'asleep') {
      if (!ctx.signals.on(g.p.wakes)) return;
      begins(g, 'post');
      ctx.patrol.setActive(ctx.entityId, true);
      sounds(g, g.p.up_sound, 0.5);
    }
    if (wounds(g)) return;
    s.nerve = toward(s.nerve, 1, g.dt / 5);
    listens(g);
    acts(g);
    holds(g);
    steps(g);
    colour(g, now(g));
  },

  onHear(s: State, e: HeardEventRecord, ctx: BehaviorContext): void {
    if (e.entity === ctx.entityId) s.heard = { at: e.at, shot: e.name !== 'step' };
  },
};

const now = ({ s }: Guard): string => (s.doing === 'post' || s.doing === 'back' ? GREEN : s.doing === 'wonder' ? AMBER : RED);

function begin(g: Guard): void {
  const { s, ctx, p, at } = g;
  s.begun = true;
  s.group.join(ctx);
  const { rotation } = ctx.world.worldTransform(ctx.entityId);
  const yaw = 2 * Math.atan2(rotation[1], rotation[3]);
  s.post = { at, ahead: [Math.sin(yaw), 0, Math.cos(yaw)] };
  s.glanceAt = g.now + ctx.random.range(1, 4);
  if (p.wakes === '') return;
  begins(g, 'asleep');
  ctx.patrol.setActive(ctx.entityId, false);
  colour(g, DARK);
}

/** Takes what hit it; true when that was the end of it. */
function wounds(g: Guard): boolean {
  const { s, ctx, p } = g;
  s.nerve = Math.max(0, s.nerve - ctx.messages.received(TELL.near).length * 0.14 - s.group.fell * 0.2);
  const { bullets, shot, blow } = hits(ctx);
  if (shot + blow === 0) return false;
  const calm = s.doing === 'post' || s.doing === 'back';
  // Whoever gets behind one that knows of nothing puts it down with a single blow.
  s.health -= calm && blow > 0 ? s.health : shot + blow;
  s.nerve = Math.max(0, s.nerve - (shot + blow) / 70);
  score(ctx, s.health <= 0, bullets);
  if (s.health <= 0) {
    shutsDown(g);
    return true;
  }
  if (g.now - s.jolted > JOLT) {
    s.jolted = g.now;
    plays(g, 'Hit', 0.04);
    sounds(g, p.hit_sound, 0.7);
  }
  if (calm || s.doing === 'wonder') startles(g, 0.15);
  return false;
}

function shutsDown(g: Guard): void {
  const { s, ctx, p } = g;
  begins(g, 'down');
  s.group.ask(ctx, 'fire', false);
  ctx.messages.send(TELL.down, p.group);
  ctx.walker.stop(ctx.entityId);
  const legs = ctx.animator(ctx.entityId);
  legs?.set('down', true);
  legs?.setLookWeight(0);
  ctx.effects.play('hit-metal', { entityId: ctx.entityId, position: [0, 0.4, 0.1], params: { out: [0, 1, 0] } });
  sounds(g, p.down_sound, 0.85);
  colour(g, DARK);
  // The others call out to it.
  if (s.group.up.size > 1) says(g, '');
}
