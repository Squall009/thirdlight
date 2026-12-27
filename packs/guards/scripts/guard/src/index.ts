/**
 * A guard: it walks its round, looks up when it hears a step, and fights
 * together with the others of its group. It fires from behind cover, moves on
 * when its cover is no good, goes round the side of somebody who stays where
 * they are, ducks under fire and staggers when it is hit. Its visor says what
 * it is about: green, amber (it wonders), red (it fights).
 *
 * Whom it is after its Senses say: the players, the ones with a tag, or both.
 * So the same script makes the players' enemies and somebody on their side,
 * who goes along with them (`follows`). What it knows of others comes from
 * those senses, where it can go and hide from `ctx.nav`, its legs are a
 * walker, and its life is its Health: whatever takes that hurts it. `mind`
 * decides what it does, `body` does it.
 */
import type { BehaviorContext, HeardEventRecord } from '@thirdlight/runtime';

import { Group, TELL, add, feetOf, from, hunts, playersOf, stepOf, timeOf, toward } from '@lib/guards';

import { CALM, FIGHTS, OFF, WONDERS, holds, lamp, plays, says, sounds, steps } from './body';
import { acts, listens, returns, startles } from './mind';
import { begins, calm, newState, type Guard, type State } from './state';

export const properties = {
  group: property.string('guards', { tooltip: 'Those of one group help each other. When one of them finds somebody the signal "<group>-alarm" is sent, and when all of them are down "<group>-down": a door, a script or a rule can wait for it.' }),
  wakes: property.string('', { tooltip: 'The signal that switches it on; without one it is on from the start.' }),
  follows: property.boolean(false, { label: 'Goes with a player', tooltip: 'It stays with the player who was nearest at the start instead of a place of its own, and fights where they are.' }),
  stays_within: property.number(3, { min: 1, label: 'As near as', tooltip: 'Metres from the player it goes along with.' }),
  leash: property.number(20, { min: 4, label: 'Leaves a fight', tooltip: 'Metres from the player it goes along with: further away it lets everything be and comes after them.' }),
  up_again: property.number(0, { min: 0, tooltip: 'Seconds after which one that went down gets up again with all its health. 0: it stays down.' }),
  gone_after: property.number(0, { min: 0, tooltip: 'Seconds after which one that went down is gone. 0: it goes on lying there.' }),
  rifle: property.entityRef(null, { tooltip: 'What it holds. Without one it only strikes.' }),
  muzzle: property.vec3([0, 0.03, 0.585], { tooltip: 'Where the muzzle is, from the middle of the rifle: right, up and ahead.' }),
  visor: property.entityRef(null, { tooltip: 'The lamp over its eyes.' }),
  words: property.boolean(true, { label: 'Words on the screen', tooltip: 'What it calls out is on the screen for a moment.' }),
  marks: property.boolean(true, { label: 'Marks of bullets', tooltip: 'Its bullets leave sparks, dust and holes. Off where a script of the game does that by what is hit (the message "struck").' }),

  at_once: property.number(2, { min: 1, step: 1, group: 'Fight', label: 'Fire at once', tooltip: 'How many of a group come out of cover at the same time; the others wait for their turn.' }),
  distance: property.number(11, { min: 2, group: 'Fight', tooltip: 'Metres it likes to have between itself and whom it fights.' }),
  flanks: property.boolean(true, { group: 'Fight', tooltip: 'It goes round the side of somebody who stays where they are.' }),
  run: property.number(4, { min: 0.5, max: 7, group: 'Fight', tooltip: 'Metres a second from cover to cover.' }),
  hides: property.number(1.3, { min: 0, group: 'Fight', tooltip: 'Seconds behind cover before it comes out again; longer under fire.' }),
  strike: property.number(35, { min: 0, group: 'Fight', tooltip: 'What a blow with the rifle takes from somebody who comes too near.' }),

  damage: property.number(7, { min: 0, group: 'Fire', tooltip: 'What a bullet takes; more in the head, less in an arm or a leg.' }),
  burst: property.number(4, { min: 1, step: 1, group: 'Fire', tooltip: 'Rounds in one go.' }),
  rate: property.number(560, { min: 1, group: 'Fire', label: 'Rounds a minute' }),
  pause: property.number(0.5, { min: 0, group: 'Fire', tooltip: 'Seconds between bursts.' }),
  spread: property.number(1.5, { min: 0, max: 20, group: 'Fire', tooltip: 'Degrees it may miss by; more at first, on the move, and after a hit.' }),
  magazine: property.number(24, { min: 1, step: 1, group: 'Fire', label: 'Rounds in a magazine' }),

  shot_sound: property.assetRef('guard-shot', { group: 'Sounds' }),
  swing_sound: property.assetRef('guard-swing', { group: 'Sounds' }),
  strike_sound: property.assetRef('guard-strike', { group: 'Sounds' }),
  chip_1: property.assetRef('guard-chip-1', { group: 'Sounds', tooltip: 'A bullet of its hits a wall.' }),
  chip_2: property.assetRef('guard-chip-2', { group: 'Sounds' }),
  step_1: property.assetRef('guard-step-1', { group: 'Sounds' }),
  step_2: property.assetRef('guard-step-2', { group: 'Sounds' }),
  step_3: property.assetRef('guard-step-3', { group: 'Sounds' }),
  step_4: property.assetRef('guard-step-4', { group: 'Sounds' }),
  up_sound: property.assetRef('guard-up', { group: 'Sounds', tooltip: 'It is switched on, or gets up again.' }),
  alarm_sound: property.assetRef('guard-alarm', { group: 'Sounds', tooltip: 'It has found somebody.' }),
  word_1: property.assetRef('guard-word-1', { group: 'Sounds', tooltip: 'What it says to the others.' }),
  word_2: property.assetRef('guard-word-2', { group: 'Sounds' }),
  word_3: property.assetRef('guard-word-3', { group: 'Sounds' }),
  hit_sound: property.assetRef('guard-hit', { group: 'Sounds' }),
  down_sound: property.assetRef('guard-down', { group: 'Sounds' }),
};

/** A second between two starts at a hit. */
const JOLT = 0.3;
/** Seconds it takes to get up. */
const RISES = 1.5;
/** Seconds in which it notices nobody once the level can be seen: a player has to see where they are first. */
const LOOKS_ROUND = 1;
/** After so many steps everything of the level is there: then it is seen whether the players can be hurt. */
const LOOKS = 30;

function guard(s: State, ctx: BehaviorContext): Guard {
  const { position } = ctx.world.worldTransform(ctx.entityId);
  s.feet ??= from(position, feetOf(ctx, ctx.entityId) ?? position);
  return { s, ctx, p: ctx.properties as Record<string, any>, now: timeOf(ctx), dt: stepOf(ctx), at: add(position, s.feet) };
}
/** Whether the players see the level: a game goes on while its picture is still being made. */
const shown = ({ scenes }: BehaviorContext): boolean => scenes === undefined || scenes.loaded().every((id) => scenes.ready(id));
const lives = ({ ctx }: Guard): boolean => (ctx.health.get(ctx.entityId)?.current ?? 1) > 0;

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => newState(new Group(String(it.properties.group)), Number(it.properties.magazine)),

  step(s: State, ctx: BehaviorContext): void {
    const g = guard(s, ctx);
    if (!s.begun) begin(g);
    if (s.group.hear(ctx)) ctx.signals.emit(`${s.group.name}-down`);
    if (ctx.stepIndex === LOOKS && [...s.group.up].sort()[0] === ctx.entityId) checks(g);
    if (s.doing === 'down') return lies(g);
    if (!lives(g)) return goesDown(g);
    if (s.doing === 'asleep') {
      if (!ctx.signals.on(g.p.wakes)) return;
      ctx.senses.visible(ctx.entityId, 1);
      returns(g);
      sounds(g, g.p.up_sound, 0.5);
    }
    if (s.rests === Infinity && shown(ctx)) s.rests = g.now + LOOKS_ROUND;
    if (wounds(g)) return;
    s.nerve = toward(s.nerve, 1, g.dt / 5);
    listens(g);
    acts(g);
    holds(g);
    steps(g);
    lamp(g, calm(s.doing) || s.doing === 'rises' ? CALM : s.doing === 'wonder' ? WONDERS : FIGHTS);
  },

  onHear(s: State, e: HeardEventRecord, ctx: BehaviorContext): void {
    if (e.entity !== ctx.entityId) return;
    // Those it is not after make noise as well. A noise nobody made may be anything.
    const theirs = e.other !== '' && hunts(ctx, ctx.entityId, e.other);
    if (theirs || e.other === '') s.heard = { at: e.at, shot: theirs && e.name !== 'step' };
  },

  /** It is back in the game: the others forgot it while it was gone. */
  onEnable(s: State, ctx: BehaviorContext): void {
    if (s.begun && s.doing !== 'down') s.group.join(ctx);
  },
};

function begin(g: Guard): void {
  const { s, ctx, p, at } = g;
  const me = ctx.entityId;
  s.begun = true;
  s.beside = ctx.entity(me)?.get('senses')?.players === false;
  const { rotation } = ctx.world.worldTransform(me);
  const yaw = 2 * Math.atan2(rotation[1], rotation[3]);
  s.post = { at, ahead: [Math.sin(yaw), 0, Math.cos(yaw)] };
  s.glanceAt = g.now + ctx.random.range(1, 4);
  if (p.words) {
    ctx.ui.set('guards.word', '');
    ctx.ui.show('guards');
  }
  // As a saved game left it.
  if (!lives(g)) return goesDown(g, true);
  s.group.join(ctx);
  if (p.follows) begins(g, 'along');
  if (p.wakes === '') return;
  begins(g, 'asleep');
  ctx.patrol.setActive(me, false);
  ctx.senses.visible(me, 0);
  lamp(g, OFF);
}

/** One of a group says in the Console what keeps a first try from working. */
function checks({ ctx, p }: Guard): void {
  for (const id of playersOf(ctx)) {
    if (!hunts(ctx, ctx.entityId, id)) continue;
    const name = ctx.entity(id)?.get('object')?.name;
    const life = ctx.health.get(id);
    if (life === null) ctx.log('warn', `the guards cannot hurt "${name}": give it a Health component (+ Add component) with a Maximum of 100`);
    else if (life.max <= p.damage) ctx.log('warn', `one bullet of the guards puts "${name}" down: its Health has a Maximum of ${life.max} and a bullet takes ${p.damage}. Set the Maximum to 100, or the guards' Damage lower`);
  }
}

/** Takes what hit it since the last step; true when that was the end of it. */
function wounds(g: Guard): boolean {
  const { s, ctx, p } = g;
  const me = ctx.entityId;
  s.nerve = Math.max(0, s.nerve - ctx.messages.received(TELL.near).length * 0.14 - s.group.fell * 0.2);
  const hits = ctx.health.events().filter((e) => e.type === 'damaged' && e.entity === me);
  const [last, life] = [hits.at(-1), ctx.health.get(me)];
  if (last === undefined || life === null) return false;
  // Whoever gets behind one that knows of nothing puts it down with a single blow.
  if (calm(s.doing) && ctx.messages.received(TELL.blow).length > 0) {
    ctx.health.damage(me, life.current, last.source);
    goesDown(g);
    return true;
  }
  s.nerve = Math.max(0, s.nerve - hits.reduce((sum, e) => sum + e.amount, 0) / (0.7 * life.max));
  if (g.now - s.jolted > JOLT) {
    s.jolted = g.now;
    plays(g, 'Hit', 0.04);
    sounds(g, p.hit_sound, 0.7);
  }
  if (hunts(ctx, me, last.source)) ctx.senses.tell(me, last.source);
  if (calm(s.doing) || s.doing === 'wonder') startles(g, 0.15);
  return false;
}

/** It shuts down. `before`: it has been down since before the game was loaded. */
function goesDown(g: Guard, before = false): void {
  const { s, ctx, p } = g;
  const me = ctx.entityId;
  begins(g, 'down');
  ctx.walker.stop(me);
  // Nobody bumps into it, notices it or hits the air over it.
  ctx.body.setActive(me, false);
  ctx.senses.visible(me, 0);
  ctx.senses.forget(me);
  const legs = ctx.animator(me);
  legs?.set('down', true);
  legs?.setLookWeight(0);
  lamp(g, OFF);
  if (before) return void legs?.play('Shut down', 0, 0, 1);
  s.group.leave(ctx);
  ctx.effects.play('guard-sparks', { entityId: me, position: [0, 0.4, 0.1], params: { out: [0, 1, 0] } });
  sounds(g, p.down_sound, 0.85);
  // The others call out to it.
  if (s.group.up.size > 1) says(g, '');
}

/** On the ground, until it gets up again: by itself, or because something gave it health. Or until it is gone. */
function lies(g: Guard): void {
  const { s, ctx, p, now } = g;
  const me = ctx.entityId;
  if (p.up_again > 0 && now - s.since > p.up_again) ctx.health.heal(me, ctx.health.get(me)?.max ?? 1);
  if (!lives(g)) {
    if (p.gone_after === 0 || now - s.since <= p.gone_after) return;
    // Only a copy that a script put into the game can be taken out of it for good.
    if (me.startsWith('spawn-')) ctx.destroy(me);
    else ctx.entity(me)?.set('object', { active: false });
    return;
  }
  ctx.animator(me)?.set('down', false);
  ctx.body.setActive(me, true);
  ctx.senses.visible(me, 1);
  s.group.join(ctx);
  [s.nerve, s.rounds, s.fled, s.low, s.aims, s.cover, s.colour] = [1, p.magazine, false, false, false, null, ''];
  begins(g, 'rises', RISES);
  sounds(g, p.up_sound, 0.5);
}
