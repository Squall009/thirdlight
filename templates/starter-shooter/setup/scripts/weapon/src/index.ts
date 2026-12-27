/**
 * A weapon in the player's hands: it fires, reloads, is brought to the eye,
 * strikes, and moves in the view as the player does. Everything that makes
 * one weapon another is a number on its object, so a new weapon is a copy of
 * one with another model, other numbers and a free slot.
 *
 * Its animator plays the hands' movements by name (Fire1–3, FireLast,
 * Reload, ReloadEmpty, Draw, Stow, Strike); the events in those clips say
 * when a magazine is in and when a strike lands.
 */
import type { AnimatorEventRecord, BehaviorContext } from '@thirdlight/runtime';

import { TELL, add, clamp, from, mix, scattered, seenAt, settle, shoot, sides, smooth, stepOf, strike, timeOf, toward, turn, type Vec3 } from '@lib/combat';

export const properties = {
  title: property.string('Rifle', { group: 'Weapon', tooltip: 'What the screen calls it.' }),
  slot: property.number(1, { min: 1, max: 9, step: 1, group: 'Weapon', tooltip: 'The number that takes it out.' }),
  works: property.enum('automatic', { values: ['automatic', 'single', 'blade'], group: 'Weapon', tooltip: 'Automatic fires while the trigger is held, single once a press, a blade strikes.' }),
  player: property.entityRef(null, { group: 'Weapon', tooltip: 'Who holds it.' }),
  eyes: property.entityRef(null, { group: 'Weapon', tooltip: 'The camera it is aimed with.' }),
  carried: property.entityRef(null, { group: 'Weapon', label: 'On the body', tooltip: 'The same weapon in the hand of the player\'s own body: what its shadow shows.' }),
  muzzle: property.vec3([0, 0.03, 0.585], { group: 'Weapon', tooltip: 'Where the muzzle is, from the middle of the model: right, up and ahead.' }),
  port: property.vec3([0.03, 0.04, 0.1], { group: 'Weapon', tooltip: 'Where empty cases leave it.' }),

  damage: property.number(34, { min: 0, group: 'Fire', tooltip: 'What a bullet takes from the health of what it hits.' }),
  rate: property.number(660, { min: 1, max: 6000, group: 'Fire', label: 'Rounds a minute' }),
  range: property.number(150, { min: 1, group: 'Fire', tooltip: 'Metres.' }),
  magazine: property.number(30, { min: 1, step: 1, group: 'Fire', label: 'Rounds in a magazine' }),
  spare: property.number(120, { min: 0, step: 1, group: 'Fire', label: 'Rounds carried' }),
  loud: property.number(45, { min: 0, group: 'Fire', label: 'Heard from', tooltip: 'Metres a shot carries to the ears of guards; walls take half of it.' }),

  aim_place: property.vec3([0, -0.0945, 0.24], { group: 'Aim', label: 'Place at the eye', tooltip: 'Where it is in the view while the player aims, so that the sights are in the middle.' }),
  aim_time: property.number(0.2, { min: 0.01, max: 2, group: 'Aim', tooltip: 'Seconds from the hip to the eye.' }),
  aim_view: property.number(42, { min: 5, max: 120, group: 'Aim', label: 'View while aiming', tooltip: 'Degrees; a smaller view brings things nearer.' }),
  spread_hip: property.number(1.5, { min: 0, max: 20, group: 'Aim', tooltip: 'Degrees a bullet may miss the middle by, fired from the hip.' }),
  spread_aimed: property.number(0.06, { min: 0, max: 20, group: 'Aim' }),
  spread_moving: property.number(1.6, { min: 0, max: 20, group: 'Aim', tooltip: 'What walking adds.' }),
  spread_shot: property.number(0.42, { min: 0, max: 20, group: 'Aim', tooltip: 'What each shot adds; it goes away again.' }),
  spread_most: property.number(4.5, { min: 0, max: 30, group: 'Aim' }),

  kick: property.number(0.8, { min: 0, max: 20, group: 'Recoil', tooltip: 'Degrees a shot throws the view up; it comes back.' }),
  climb: property.number(0.24, { min: 0, max: 20, group: 'Recoil', tooltip: 'Degrees of it that stay.' }),
  drift: property.number(0.3, { min: 0, max: 20, group: 'Recoil', tooltip: 'Degrees it may go to either side.' }),

  strike_damage: property.number(60, { min: 0, group: 'Strike' }),
  strike_reach: property.number(1.7, { min: 0.2, max: 10, group: 'Strike', tooltip: 'Metres.' }),

  pull: property.number(0.5, { min: 0, max: 1, group: 'Gamepad', tooltip: 'How hard its trigger is to pull on a gamepad whose triggers push back.' }),
  shake: property.number(0.5, { min: 0, max: 1, group: 'Gamepad', tooltip: 'How strongly a shot, or a strike that lands, shakes the gamepad.' }),

  draw_sound: property.assetRef('draw', { group: 'Sounds' }),
  shot_sound: property.assetRef('guard-shot', { group: 'Sounds' }),
  dry_sound: property.assetRef('guard-dry', { group: 'Sounds', tooltip: 'The trigger without a round.' }),
  out_sound: property.assetRef('guard-magazine-out', { group: 'Sounds' }),
  in_sound: property.assetRef('guard-magazine-in', { group: 'Sounds' }),
  bolt_sound: property.assetRef('bolt', { group: 'Sounds' }),
  swing_sound: property.assetRef('guard-swing', { group: 'Sounds' }),
  strike_sound: property.assetRef('guard-strike', { group: 'Sounds' }),
};

type Hand = 'away' | 'drawing' | 'ready' | 'reloading' | 'striking' | 'stowing';
interface State {
  hand: Hand;
  /** When what it is doing now is over. */
  until: number;
  rounds: number;
  spare: number;
  /** When it can fire again, and until when a press waits for that. */
  next: number;
  asked: number;
  shots: number;
  /** Until when the player's body keeps the weapon up after a shot. */
  raised: number;
  /** Degrees the last shots have opened the aim. */
  open: number;
  /** 0 at the hip, 1 at the eye. */
  aim: number;
  /** How it hangs in the view: steps walked, a lag behind the turning view, a push back, how far it is lowered or tilted up. */
  walked: number;
  lag: [number, number];
  back: number;
  low: number;
  up: number;
  yaw: number;
  pitch: number;
  /** The place and the view its object and the camera have in the editor. */
  hip: Vec3;
  view: number;
  own: number;
}

/** Seconds of the movements a player waits for; they are the clips' lengths. */
const DRAW = 0.45;
const STOW = 0.28;
/** A press this long before the weapon is ready still fires. */
const PATIENCE = 0.13;
/** Seconds the body keeps aiming after a shot from the hip. */
const RAISED = 0.7;
const FIRE_CLIPS = 3;
/** Metres a strike is heard. */
const STRIKE_HEARD = 7;

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => ({
    hand: 'away', until: 0, rounds: Number(it.properties.magazine), spare: Number(it.properties.spare), next: 0, asked: -1, shots: 0, raised: 0, open: 0, aim: 0,
    walked: 0, lag: [0, 0], back: 0, low: 0, up: 0, yaw: 0, pitch: 0, hip: null, view: 60, own: 50,
  }),

  step(s: State, ctx: BehaviorContext): void {
    const p = ctx.properties as Record<string, any>;
    const now = timeOf(ctx);
    const me = ctx.entity(ctx.entityId);
    if (s.hip === null) {
      const held = me.get('viewAttach');
      s.hip = held.position as Vec3;
      s.own = Number(held.fovY ?? 50);
      s.view = ctx.camera.get(p.eyes).fovY;
      appear(ctx, p, false);
    }
    for (const _ of ctx.messages.received(TELL.refill)) s.spare = Math.max(s.spare, p.works === 'blade' ? 0 : p.spare);
    for (const m of ctx.messages.received(TELL.take)) takeOut(s, ctx, m.value === p.slot, now);
    if (s.hand !== 'away' && s.hand !== 'ready' && now >= s.until) finish(s, ctx);
    if (s.hand === 'away') return;

    const walker = ctx.physics.characterState(p.player);
    if (walker === undefined) return;
    const speed = Math.hypot(walker.velocity.x, walker.velocity.z);
    // Whoever is down, or runs, has it lowered and cannot use it.
    const lowered = !walker.enabled || (ctx.input.held('run') && walker.stance === 'stand' && speed > 3.6);
    const wantsAim = p.works !== 'blade' && ctx.input.held('aim') && s.hand === 'ready' && !lowered;
    s.aim = toward(s.aim, wantsAim ? 1 : 0, stepOf(ctx) / p.aim_time);
    if (s.hand !== 'stowing') ctx.animator(p.player)?.set('aiming', wantsAim || now < s.raised);
    s.open = Math.max(0, s.open - stepOf(ctx) * (3 + s.open * 4));

    const spread = Math.min(p.spread_most, (mix(p.spread_hip, p.spread_aimed, smooth(s.aim)) + p.spread_moving * clamp(speed / 3, 0, 2) * mix(1, 0.35, s.aim) + s.open * mix(1, 0.45, s.aim) + (walker.grounded ? 0 : 2)) * (walker.stance === 'stand' ? 1 : walker.stance === 'crouch' ? 0.7 : 0.5));
    if (s.hand === 'ready' && walker.enabled) hands(s, ctx, p, now, lowered, spread);
    if (s.hand !== 'stowing') trigger(s, ctx, p);
    place(s, ctx, p, speed, lowered, walker.stance);
    show(s, ctx, p, spread);
  },

  onAnimatorEvent(s: State, e: AnimatorEventRecord, ctx: BehaviorContext): void {
    if (e.entityId !== ctx.entityId || s.hand === 'away') return;
    const p = ctx.properties as Record<string, any>;
    if (e.name === 'magazineOut') sound(ctx, p.out_sound, 0.7);
    if (e.name === 'magazineIn') {
      sound(ctx, p.in_sound, 0.8);
      const full = Math.min(p.magazine, s.rounds + s.spare);
      s.spare -= full - s.rounds;
      s.rounds = full;
    }
    if (e.name === 'bolt') sound(ctx, p.bolt_sound, 0.8);
    if (e.name === 'lands') land(ctx, p);
  },
};

const sound = (ctx: BehaviorContext, id: string, volume: number, pitch = 1): number => ctx.audio.play(id, { volume, pitch: pitch * ctx.random.range(0.97, 1.03) });

/** Seen in the view and on the player's body, or not. */
function appear(ctx: BehaviorContext, p: Record<string, any>, visible: boolean): void {
  ctx.entity(ctx.entityId).set('object', { visible });
  if (p.carried !== null) ctx.entity(p.carried)?.set('object', { visible });
}

/** What the player's body does with its hands, unless it needs them to lie on. */
function bodyPlays(ctx: BehaviorContext, p: Record<string, any>, movement: string): void {
  if (ctx.physics.characterState(p.player)?.stance !== 'prone') ctx.animator(p.player)?.play(movement, 0.1, 1);
}

/** Out into the hands, or away. */
function takeOut(s: State, ctx: BehaviorContext, mine: boolean, now: number): void {
  if (mine && (s.hand === 'away' || s.hand === 'stowing')) {
    s.hand = 'drawing';
    s.until = now + DRAW;
    s.aim = 0;
    appear(ctx, ctx.properties, true);
    ctx.animator(String(ctx.properties.player))?.set('short', ctx.properties.works !== 'automatic');
    ctx.animator(ctx.entityId).play('Draw', 0);
    sound(ctx, String(ctx.properties.draw_sound), 0.5);
  } else if (!mine && s.hand !== 'away' && s.hand !== 'stowing') {
    s.hand = 'stowing';
    s.until = now + STOW;
    ctx.animator(ctx.entityId).play('Stow', 0.05);
  }
}

/** The end of a movement: it is ready again, or out of the hands. */
function finish(s: State, ctx: BehaviorContext): void {
  if (s.hand === 'stowing') {
    s.hand = 'away';
    appear(ctx, ctx.properties, false);
    return;
  }
  s.hand = 'ready';
  ctx.animator(ctx.entityId).play(rest(s, ctx), 0.04);
}
const rest = (s: State, ctx: BehaviorContext): string => (s.rounds === 0 && ctx.properties.works !== 'blade' ? 'Empty' : 'Idle');

/** What the player does with it now. */
function hands(s: State, ctx: BehaviorContext, p: Record<string, any>, now: number, lowered: boolean, spread: number): void {
  const blade = p.works === 'blade';
  if (ctx.input.pressed('strike') || (blade && ctx.input.pressed('fire'))) {
    s.hand = 'striking';
    s.shots += 1;
    const back = blade && s.shots % 2 === 0;
    s.until = now + (blade ? 0.42 : p.works === 'single' ? 0.5 : 0.6);
    ctx.animator(ctx.entityId).play(back ? 'StrikeBack' : 'Strike', 0.03);
    bodyPlays(ctx, p, p.works === 'automatic' ? 'Strike' : 'Stab');
    sound(ctx, p.swing_sound, 0.6, back ? 1.12 : 1);
    return;
  }
  if (blade) return;
  if (ctx.input.pressed('reload') && s.rounds < p.magazine && s.spare > 0) return reload(s, ctx, now);
  if (ctx.input.pressed('fire')) s.asked = now;
  const wants = p.works === 'automatic' ? ctx.input.held('fire') : now - s.asked < PATIENCE;
  if (!wants || lowered || now < s.next) return;
  s.asked = -1;
  if (s.rounds === 0) {
    sound(ctx, p.dry_sound, 0.6);
    s.next = now + 0.3;
    if (s.spare > 0) reload(s, ctx, now + 0.1);
    return;
  }
  // The pause between two rounds counts from when the last one was due, so the rate holds whatever the step.
  const pause = 60 / p.rate;
  s.next = (now - s.next < pause ? s.next : now) + pause;
  fire(s, ctx, p, spread);
}

/**
 * What the gamepad's trigger does under the finger: it gives way where the
 * shot breaks (`fire` counts as pressed from half way on), hammers while an
 * automatic fires, and is slack without a round. Asked for at every step:
 * the engine tells the gamepad only what is new.
 */
function trigger(s: State, ctx: BehaviorContext, p: Record<string, any>): void {
  if (p.works === 'blade' || p.pull === 0 || s.rounds === 0) ctx.input.clearTrigger('right');
  else if (p.works === 'automatic' && s.hand === 'ready' && ctx.input.held('fire')) ctx.input.setTriggerVibration('right', 0.3, p.pull, p.rate / 60);
  else ctx.input.setTriggerClick('right', 0.3, 0.5, p.pull);
}

function reload(s: State, ctx: BehaviorContext, now: number): void {
  const empty = s.rounds === 0;
  s.hand = 'reloading';
  s.until = now + (ctx.properties.works === 'single' ? (empty ? 1.75 : 1.55) : empty ? 2.35 : 1.9);
  ctx.animator(ctx.entityId).play(empty ? 'ReloadEmpty' : 'Reload', 0.06);
  bodyPlays(ctx, ctx.properties, 'Reload');
}

/** One round: from the eye through the middle of the view, as far off it as the aim is open. */
function fire(s: State, ctx: BehaviorContext, p: Record<string, any>, spread: number): void {
  s.rounds -= 1;
  s.shots += 1;
  s.raised = timeOf(ctx) + RAISED;
  ctx.animator(ctx.entityId).play(s.rounds === 0 ? 'FireLast' : `Fire${1 + (s.shots % FIRE_CLIPS)}`, 0);
  sound(ctx, p.shot_sound, 0.85);
  const held = ctx.entity(ctx.entityId).get('viewAttach').position as Vec3;
  const view = ctx.camera.get(p.eyes);
  const out = seenAt(ctx, add(held, p.muzzle), s.own, view.fovY);
  const { origin, direction } = ctx.camera.screenToRay(0.5, 0.5);
  // A hand's breadth behind the muzzle, which may all but touch a wall: that would burn out in its light.
  ctx.effects.play('muzzle-light', { position: add(out, direction, -0.2) });
  const { right, up } = sides(direction);
  const throwOut = add(add(add([0, 0, 0], right, ctx.random.range(2.4, 3.2)), up, ctx.random.range(0.8, 1.4)), direction, ctx.random.range(0.5, 1.1));
  const port = seenAt(ctx, add(held, p.port), s.own, view.fovY);
  const feet = ctx.physics.characterState(p.player).position.y - 0.9;
  ctx.effects.play('case', { position: port, params: { velocity: throwOut, floor: [0, feet + 0.006 - port[1], 0] } });
  const hit = shoot(ctx, { origin, way: scattered(direction, spread, ctx.random), damage: p.damage, range: p.range, muzzle: out, by: p.player });
  // (A target counts the bullets it felt itself.)
  if (hit?.hurt) ctx.messages.send(TELL.counted, 1);
  ctx.senses.noise(origin, p.loud, 'shot', p.player);
  ctx.messages.send(TELL.fired);
  const steady = mix(1, 0.62, s.aim);
  const side = ctx.random.range(-1, 1) * p.drift * steady;
  ctx.camera.kick(p.kick * steady, side, 0.2, side * 0.6);
  ctx.camera.set(p.eyes, { pitch: view.pitch - p.climb * steady, yaw: view.yaw - side * 0.3 });
  ctx.input.rumble(p.shake, p.shake * 0.6, 0.07);
  s.open += p.spread_shot;
  s.back = 1;
}

/** Where a strike lands. */
function land(ctx: BehaviorContext, p: Record<string, any>): void {
  const { origin, direction } = ctx.camera.screenToRay(0.5, 0.5);
  if (strike(ctx, origin, direction, p.strike_reach, p.strike_damage, p.player) === null) return;
  sound(ctx, p.strike_sound, 0.8);
  ctx.senses.noise(origin, STRIKE_HEARD, 'strike', p.player);
  ctx.camera.kick(-0.6, 0.5, 0.18);
  ctx.input.rumble(p.shake, p.shake * 0.3, 0.12);
}

/** Where it is in the view: between the hip and the eye, swinging with the steps, late after the turning view, out of the way of walls. */
function place(s: State, ctx: BehaviorContext, p: Record<string, any>, speed: number, lowered: boolean, stance: string): void {
  const dt = stepOf(ctx);
  const eyes = ctx.camera.get(p.eyes);
  const { origin, direction } = ctx.camera.screenToRay(0.5, 0.5);
  const near = ctx.physics.raycast(origin, direction, 0.85, { exclude: [p.player] });
  s.low = settle(s.low, lowered && s.hand !== 'reloading' ? 1 : 0, 0.09, dt);
  s.up = settle(s.up, near !== null && !lowered ? clamp((0.85 - near.distance) / 0.4, 0, 1) : 0, 0.08, dt);
  s.back = settle(s.back, 0, 0.055, dt);
  // The view turned by so much since the last step; the weapon comes after it.
  const [byYaw, byPitch] = [((eyes.yaw - s.yaw + 540) % 360) - 180, eyes.pitch - s.pitch];
  [s.yaw, s.pitch] = [eyes.yaw, eyes.pitch];
  s.lag = [clamp(settle(s.lag[0], 0, 0.09, dt) + byYaw * 0.22, -5, 5), clamp(settle(s.lag[1], 0, 0.09, dt) + byPitch * 0.22, -5, 5)];
  s.walked += speed * dt;
  const t = smooth(s.aim);
  const pace = clamp(speed / 3, 0, 1.6) * mix(1, 0.1, t) * (stance === 'stand' ? 1 : 0.7);
  const swing = (s.walked / 1.45) * Math.PI;
  const breath = Math.sin(timeOf(ctx) * 1.5) * mix(1, 0.25, t);
  const at = add(add(s.hip, from(s.hip, p.aim_place), t), [
    Math.sin(swing) * 0.0075 * pace + s.lag[0] * 0.0016 * mix(1, 0.3, t) - s.low * 0.05,
    -Math.abs(Math.cos(swing)) * 0.0085 * pace + breath * 0.0014 + s.lag[1] * 0.0014 * mix(1, 0.3, t) - s.low * 0.035 - s.up * 0.06,
    -s.back * mix(0.026, 0.014, t) - s.up * 0.07,
  ]);
  const calm = mix(1, 0.22, t);
  ctx.entity(ctx.entityId).set('viewAttach', {
    position: at,
    rotation: turn(s.low * 13 - s.up * 34 - s.back * mix(2.4, 0.5, t) - s.lag[1] * 0.75 * calm + breath * 0.25 * calm, s.low * 34 - s.lag[0] * 0.75 * calm, -s.low * 10 + Math.sin(swing) * 1.1 * pace - s.lag[0] * 0.8 * calm),
  });
  const fovY = mix(s.view, p.aim_view, t);
  if (Math.abs(fovY - eyes.fovY) > 0.001) ctx.camera.set(p.eyes, { fovY });
}

/** The reticle and the numbers on the screen. */
function show(s: State, ctx: BehaviorContext, p: Record<string, any>, spread: number): void {
  const blade = p.works === 'blade';
  const view = ctx.camera.get(p.eyes).fovY;
  // The screen's document is 720 high: so many of its pixels are as wide as the aim is open.
  const gap = (360 * Math.tan((spread * Math.PI) / 180)) / Math.tan((view * Math.PI) / 360);
  put(ctx, 'aim.gap', Math.round((blade ? 0 : 4 + gap) * 2) / 2);
  put(ctx, 'aim.less', -Math.round((blade ? 0 : 4 + gap) * 2) / 2);
  put(ctx, 'aim.dot', s.aim < 0.3);
  put(ctx, 'aim.shown', blade || s.hand === 'stowing' ? 0 : Math.round((1 - s.low) * (1 - smooth(clamp(s.aim * 1.6, 0, 1))) * 20) / 20);
  put(ctx, 'weapon.title', p.title);
  put(ctx, 'weapon.rounds', blade ? '' : String(s.rounds));
  put(ctx, 'weapon.spare', blade ? '' : `/ ${s.spare}`);
  put(ctx, 'weapon.low', !blade && s.rounds <= p.magazine * 0.25);
  put(ctx, 'weapon.hint', blade ? '' : s.hand === 'reloading' ? 'Reloading' : s.rounds === 0 && s.spare === 0 ? 'No ammunition' : s.rounds <= p.magazine * 0.25 && s.spare > 0 ? `${ctx.input.glyphLabel('reload')}: reload` : '');
}
/** Tells the screen only what is new to it. */
function put(ctx: BehaviorContext, path: string, value: unknown): void {
  if (ctx.ui.get(path) !== value) ctx.ui.set(path, value);
}
