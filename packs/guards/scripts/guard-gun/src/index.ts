/**
 * A gun for the player, to try the guards with in any game: it goes into the
 * hand of the player it is under in the Hierarchy, or of the nearest one,
 * fires where the pointer or the view points, and is heard. It also takes
 * care of the player: wounds heal after a while, and who has no health left
 * starts again. A game with weapons and rules of its own does without it.
 *
 * `aim` finds where a shot goes, `life` looks after the player, and this
 * file does the rest.
 */
import type { BehaviorContext, BehaviorPlayer } from '@thirdlight/runtime';

import { add, feetOf, marks, ownerOf, playersOf, scattered, shoot, stepOf, timeOf, turn, turned } from '@lib/guards';

import { aims, centred, type Aim } from './aim';
import { friend, newState, plays, sounds, type Gun, type State } from './gun';
import { dark, lives } from './life';

export const properties = {
  player: property.entityRef(null, { tooltip: 'Whose gun it is: a character with a Character controller. Empty: the one it is under in the Hierarchy, or the nearest one at the start.' }),
  bone: property.string('hand_R', { tooltip: 'The bone of their model that holds it.' }),
  held_at: property.vec3([0, 0, 0], { label: 'Place in the hand', tooltip: 'Metres from that bone, along the bone\'s own axes.' }),
  held_turn: property.vec3([0, 0, 0], { label: 'Turn in the hand', tooltip: 'Degrees.' }),
  muzzle: property.vec3([0, 0.03, 0.585], { tooltip: 'Where the muzzle is, from the middle of the gun: right, up and ahead.' }),

  damage: property.number(25, { min: 0, group: 'Fire', tooltip: 'What a bullet takes; twice as much in the head, less in an arm or a leg.' }),
  rate: property.number(600, { min: 1, max: 6000, group: 'Fire', label: 'Rounds a minute' }),
  magazine: property.number(30, { min: 1, step: 1, group: 'Fire', label: 'Rounds in a magazine' }),
  spread: property.number(0.8, { min: 0, max: 20, group: 'Fire', tooltip: 'Degrees a bullet may miss by; more on the move.' }),
  range: property.number(120, { min: 1, group: 'Fire', tooltip: 'Metres.' }),
  helps: property.number(12, { min: 0, max: 90, group: 'Fire', label: 'Help with aiming', tooltip: 'With a gamepad: degrees to a side within which a shot goes at somebody anyway.' }),
  marks: property.boolean(true, { group: 'Fire', label: 'Marks of bullets', tooltip: 'Its bullets leave sparks, dust and holes.' }),
  shot_heard: property.number(45, { min: 0, group: 'Heard from', label: 'A shot', tooltip: 'Metres it carries to the ears of others; walls take half of it.' }),
  step_heard: property.number(6, { min: 0, group: 'Heard from', label: 'A step', tooltip: 'Metres: three times as far running, a quarter crouched.' }),

  heals: property.number(20, { min: 0, group: 'The player', tooltip: 'Health a second they get back, four seconds after their last wound. 0: none.' }),
  starts_again: property.boolean(true, { group: 'The player', tooltip: 'Without any health left they go back to the start with all of it. Off where the game has a rule of its own for that.' }),
  screen: property.boolean(true, { group: 'The player', label: 'On the screen', tooltip: 'Their health and the rounds in the gun.' }),

  shot_sound: property.assetRef('guard-shot', { group: 'Sounds' }),
  dry_sound: property.assetRef('guard-dry', { group: 'Sounds', tooltip: 'The trigger without a round.' }),
  out_sound: property.assetRef('guard-magazine-out', { group: 'Sounds' }),
  in_sound: property.assetRef('guard-magazine-in', { group: 'Sounds' }),
  hurt_sound: property.assetRef('guard-hurt', { group: 'Sounds', tooltip: 'The player is hit.' }),
  chip_1: property.assetRef('guard-chip-1', { group: 'Sounds', tooltip: 'A bullet hits a wall.' }),
  chip_2: property.assetRef('guard-chip-2', { group: 'Sounds' }),
};

/** Seconds it takes to load it, and when in that time the magazine is out and in. */
const LOADS = 2.1;
const [OUT, IN] = [0.42, 1.55];
/** Seconds the player keeps it up after a shot. */
const RAISED = 1.2;
/** Metres from one step to the next. */
const STRIDE = 1.45;
/** After so many steps everything of the level is there. */
const LOOKS = 30;

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => newState(Number(it.properties.magazine)),

  step(s: State, ctx: BehaviorContext): void {
    const p = ctx.properties as Record<string, any>;
    const player = holder(s, ctx, p);
    if (player === null) return;
    const gun: Gun = { s, ctx, p, player, who: player.entityId, now: timeOf(ctx), dt: stepOf(ctx) };
    const me = ctx.physics.characterState(gun.who);
    if (me === undefined) return;
    if (lives(gun)) {
      loads(gun);
      fires(gun);
      steps(gun, Math.hypot(me.velocity.x, me.velocity.z), me.stance !== 'stand');
    }
    ctx.animator(s.body)?.set('aiming', gun.now < s.raised);
    if (p.screen) shows(gun);
  },
};

/** The player it belongs to; it goes into their hand when they are found. Null: there is none. */
function holder(s: State, ctx: BehaviorContext, p: Record<string, any>): BehaviorPlayer | null {
  const me = ctx.entityId;
  const its = s.who !== null ? ctx.players.of(s.who) : (ctx.players.of(p.player ?? me) ?? ctx.players.nearest(ctx.world.worldTransform(me).position));
  if (its === null || its.entityId === null || !playersOf(ctx).includes(its.entityId)) {
    if (ctx.stepIndex === LOOKS) ctx.log('warn', 'the gun belongs to nobody: there is no object with a Character controller that a player plays');
    s.who = null;
    return null;
  }
  if (s.who === its.entityId) return its;
  s.who = s.body = its.entityId;
  const holds = (id: string): boolean => ctx.sockets.nodePose(id, p.bone) !== null;
  const body = holds(s.who) ? s.who : ctx.world.withComponent('model').find((id) => ownerOf(ctx, id, 'controller') === s.who && holds(id));
  if (body !== undefined) {
    s.body = body;
    ctx.sockets.attach(me, body, p.bone, p.held_at, turn(p.held_turn[0], p.held_turn[1], p.held_turn[2]));
  } else ctx.log('warn', `the model of "${ctx.entity(s.who)?.get('object')?.name}" has no bone "${p.bone}" to hold the gun with: set the gun's Bone to the name of its hand`);
  if (p.screen) its.ui.show('guard-gun');
  return its;
}

/** Puts another magazine in, when it is empty or somebody asks for it. */
function loads(gun: Gun): void {
  const { s, p, player, now, dt } = gun;
  if (s.loads === 0) {
    if (player.input.pressed('reload') && s.rounds < p.magazine) load(gun);
    return;
  }
  const since = now - (s.loads - LOADS);
  if (since >= OUT && since < OUT + dt) sounds(gun, p.out_sound, 0.7);
  if (since >= IN && since < IN + dt) sounds(gun, p.in_sound, 0.8);
  if (now < s.loads) return;
  s.loads = 0;
  s.rounds = p.magazine;
}
function load(gun: Gun): void {
  gun.s.loads = gun.now + LOADS;
  plays(gun, 'Reload');
}

/** Fires while the trigger is held. */
function fires(gun: Gun): void {
  const { s, ctx, p, player: { input }, who, now } = gun;
  // A click on a button of the screen is not for the gun.
  const wants = input.held('fire') && (input.usingGamepad() || input.pointer()?.overUi !== true);
  if (!wants && now >= s.raised) return;
  const aim = aims(gun);
  faces(gun, aim);
  if (!wants || s.loads > 0) return;
  s.raised = now + RAISED;
  if (now < s.next) return;
  if (s.rounds === 0) {
    sounds(gun, p.dry_sound, 0.6);
    s.next = now + 0.3;
    return load(gun);
  }
  // The pause between two rounds counts from when the last one was due, so the rate holds whatever the step.
  const pause = 60 / p.rate;
  s.next = (now - s.next < pause ? s.next : now) + pause;
  s.rounds -= 1;
  const { position, rotation } = ctx.world.worldTransform(ctx.entityId);
  const muzzle = add(position, turned(rotation, p.muzzle));
  const { velocity: { x, z } } = ctx.physics.characterState(who)!;
  plays(gun, 'Fire');
  sounds(gun, p.shot_sound, 0.8);
  ctx.effects.play('guard-flash', { position: [...muzzle], params: { out: [...aim.way] } });
  const hit = shoot(ctx, { origin: aim.from, way: scattered(aim.way, p.spread + Math.hypot(x, z) * 0.3, ctx.random), damage: p.damage, range: p.range, muzzle, by: who, spares: (id) => friend(ctx, id) });
  if (hit !== null && p.marks) marks(ctx, hit, p[ctx.random.chance(0.5) ? 'chip_1' : 'chip_2']);
  ctx.senses.noise([...aim.from], p.shot_heard, 'shot', who);
  gun.player.camera.kick(0.22, ctx.random.range(-0.1, 0.1), 0.16);
}

/** The player turns to what they fire at; on the move they face the way they go. */
function faces({ ctx, s, who }: Gun, { from: at, way, eyes }: Aim): void {
  const body = ctx.animator(s.body);
  body?.setLookPoint(add(at, way, 20));
  if (!eyes) ctx.character.turn((Math.atan2(way[0], way[2]) * 180) / Math.PI, who);
}

/** Others hear the player's steps. */
function steps({ s, ctx, p, who, dt }: Gun, speed: number, low: boolean): void {
  s.walked += speed * dt;
  const runs = speed > 3.2;
  if (s.walked < STRIDE * (runs ? 1.35 : 1) || p.step_heard === 0) return;
  s.walked = 0;
  const feet = feetOf(ctx, who);
  if (feet !== null) ctx.senses.noise([...feet], p.step_heard * (low ? 0.25 : runs ? 3 : 1), 'step', who);
}

/** Tells the screen only what is new to it. */
function shows(gun: Gun): void {
  const { s, ctx, p, player: { input, ui }, who, now } = gun;
  const put = (path: string, value: string | number | boolean): void => {
    if (s.told.get(path) !== value) ui.set(`gun.${path}`, value);
    s.told.set(path, value);
  };
  const share = (v: number): number => Math.round(v * 50) / 50;
  const key = input.glyphLabel('reload');
  const life = ctx.health.get(who);
  const left = life === null ? 1 : life.current / life.max;
  put('health', share(left));
  put('hurt', share(Math.min(1, s.pain + (1 - left) * 0.45)));
  put('dark', share(dark(gun)));
  put('dot', centred(gun));
  put('rounds', String(s.rounds));
  put('hint', s.loads > now ? 'Reloading' : s.rounds > p.magazine * 0.25 ? '' : key === '' ? 'Reload' : `${key}: reload`);
}
