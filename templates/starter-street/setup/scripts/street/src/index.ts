/**
 * The player's part of the street: a shove for whoever and whatever is in front of them, a firecracker to throw, a key
 * that lets the barrels go and puts them back, one that starts the street over, and what the screen says. What people
 * make of it is theirs (the script Townsperson): they are told who shoved them, and hear a bang and barrels that roll.
 * Being bumped into, staggering, stepping aside and going back need no script: they are the settings of the Character
 * bodies.
 */
import type { BehaviorContext, ImpactEventRecord } from '@thirdlight/runtime';

import { TELL, startsOver } from '@lib/town';

export const properties = {
  reach: property.number(1.5, { min: 0.5, max: 5, step: 0.1, group: 'Shove', tooltip: 'How far away who is shoved may be (m).' }),
  strength: property.number(300, { min: 0, max: 5000, step: 10, group: 'Shove', tooltip: 'How hard a shove is (kg m/s): with 300 an adult of 75 kg goes off at 4 m/s, and a cow hardly moves.' }),
  top_speed: property.number(4, { min: 0, max: 50, step: 0.5, group: 'Shove', tooltip: 'How fast what is light goes off at most (m/s): a hen, a crate.' }),
  firecracker: property.entityRef(null, { group: 'Firecracker', tooltip: 'What is thrown: an object with a Physics body.' }),
  throws: property.number(8, { min: 0, max: 30, step: 0.5, group: 'Firecracker', tooltip: 'How fast it leaves the hand (m/s).' }),
  fuse: property.number(1.4, { min: 0, max: 10, step: 0.1, group: 'Firecracker', tooltip: 'Seconds until it goes off.' }),
  blast: property.number(2.6, { min: 0, max: 20, step: 0.1, group: 'Firecracker', tooltip: 'How far it throws over who and what is near (m).' }),
  bang: property.assetRef('bang', { group: 'Firecracker', tooltip: 'The sound of it.' }),
  barrel_speed: property.number(2.4, { min: 0, max: 20, step: 0.1, group: 'Barrels', tooltip: 'How fast the barrels set off on their platform (m/s); the ramp does the rest.' }),
};

interface State {
  /** The player has been turned down the road. */
  placed: boolean;
  /** Where the barrels lie on the platform, by id. */
  barrels: Record<string, { position: readonly [number, number, number]; rotation: readonly [number, number, number, number] }>;
  rolling: boolean;
  /** Seconds until the firecracker goes off (0: it is put away), and whether it has left the hand. */
  fuse: number;
  flies: boolean;
}

/** The actions whose keys the screen names. */
const KEYS = ['run', 'shove', 'throw', 'time', 'barrels', 'again'] as const;
/** Metres a bang is heard, and a barrel that rolls; the barrel is heard so many times a second, from this speed on (m/s). */
const [BANG, RUMBLE] = [45, 7];
const [OFTEN, ROLLS] = [5, 1.5];
/** The turn a barrel has at this speed when it does not slide: its speed over its radius. */
const BARREL_RADIUS = 0.36;

const secondsOf = (ctx: BehaviorContext): number => 1 / (ctx.settings['fixed_step_hz'] ?? 120);
const ahead = ([x, y, z, w]: readonly number[]): [number, number] => [2 * (x! * z! + w! * y!), 1 - 2 * (x! * x! + y! * y!)];

/** Push who and what is within reach in front. The heavy get all of it; the light no more than sends them off as fast as the hands go. */
function shove(ctx: BehaviorContext): void {
  const me = ctx.world.transform(ctx.entityId, { space: 'world' });
  if (me === undefined) return;
  const [ax, az] = ahead(me.rotation);
  const [reach, strength, top] = ['reach', 'strength', 'top_speed'].map((name) => Number(ctx.properties[name]));
  ctx.animator(ctx.entityId)?.trigger('shove');
  for (const id of ctx.tags.query(ctx.tags.mask('movable'))) {
    const at = ctx.world.transform(id, { space: 'world' })?.position;
    if (at === undefined) continue;
    const [x, z] = [at[0]! - me.position[0]!, at[2]! - me.position[2]!];
    const far = Math.hypot(x, z);
    if (far > reach || Math.abs(at[1]! - me.position[1]!) > 1.5 || (x * ax + z * az) / Math.max(far, 0.01) < 0.6) continue;
    const push = Math.min(strength, (ctx.body.get(id)?.weight ?? 0) * top);
    // Things leave the ground a little, so that they do not scrape along it; people and animals stay on their feet.
    const up = ctx.animator(id) === null ? 0.15 * push : 0;
    ctx.body.push(id, [ax * push, up, az * push]);
    ctx.messages.send(TELL.hurts, ctx.entityId, id);
  }
}

/** Out of the hand and ahead; a while later it goes off where it is by then. */
function firecracker(state: State, ctx: BehaviorContext): void {
  const { firecracker: id, throws, fuse, blast, bang } = ctx.properties as { firecracker: string | null; throws: number; fuse: number; blast: number; bang: string | null };
  if (id === null) return;
  if (state.fuse <= 0) {
    if (!ctx.input.pressed('throw')) return;
    ctx.entity(id)?.set('object', { active: true });
    [state.fuse, state.flies] = [fuse, false];
    return;
  }
  const me = ctx.world.transform(ctx.entityId, { space: 'world' });
  if (!state.flies && me !== undefined) {
    // What is switched on can be moved from the next step on.
    const [ax, az] = ahead(me.rotation);
    state.flies = ctx.body.place(id, [me.position[0]! + ax * 0.5, me.position[1]! + 0.6, me.position[2]! + az * 0.5], [0, 0, 0, 1]);
    if (state.flies) ctx.body.setVelocity(id, [ax * throws * 0.85, throws * 0.42, az * throws * 0.85], [9, 4, 2]);
    return;
  }
  state.fuse -= secondsOf(ctx);
  const at = ctx.world.transform(id, { space: 'world' })?.position;
  if (state.fuse > 0 || at === undefined) return;
  ctx.effects.play('firecracker', { position: at });
  if (bang !== null) ctx.audio.play(bang, { position: at, volume: 1, refDistance: 7, maxDistance: 90 });
  ctx.senses.noise(at, BANG, 'bang', ctx.entityId);
  for (const other of ctx.tags.query(ctx.tags.mask('movable'))) {
    const there = ctx.world.transform(other, { space: 'world' })?.position;
    if (there === undefined) continue;
    const [x, z] = [there[0]! - at[0]!, there[2]! - at[2]!];
    const far = Math.max(0.2, Math.hypot(x, z));
    if (far > blast) continue;
    const push = (1 - far / blast) * Math.min(260, (ctx.body.get(other)?.weight ?? 0) * 5);
    ctx.body.push(other, [(x / far) * push, ctx.animator(other) === null ? 0.5 * push : 0, (z / far) * push]);
  }
  ctx.entity(id)?.set('object', { active: false });
}

/** Barrels that roll are heard by those they come at. */
function rumble(ctx: BehaviorContext, barrels: readonly string[]): void {
  if (ctx.stepIndex % Math.max(1, Math.round(1 / secondsOf(ctx) / OFTEN)) !== 0) return;
  for (const id of barrels) {
    const [x, , z] = ctx.body.get(id)?.velocity ?? [0, 0, 0];
    const at = ctx.world.transform(id, { space: 'world' })?.position;
    if (at !== undefined && Math.hypot(x!, z!) > ROLLS) ctx.senses.noise(at, RUMBLE, 'rolling', id);
  }
}

export default {
  instantiate(): State {
    return { placed: false, barrels: {}, rolling: false, fuse: 0, flies: false };
  },
  step(state: State, ctx: BehaviorContext): void {
    if (ctx.phase !== 'intent') return;
    // The spawn says which way they look; a player who starts where they were placed looks along +Z.
    if (!state.placed) {
      state.placed = ctx.lifecycle.respawn();
      ctx.ui.set('bump', 'nobody yet');
      const { firecracker: id } = ctx.properties;
      if (typeof id === 'string') ctx.entity(id)?.set('object', { active: false });
    }
    const barrels = ctx.tags.query(ctx.tags.mask('ramp'));
    for (const id of barrels) {
      const at = state.barrels[id] === undefined ? ctx.world.transform(id, { space: 'world' }) : undefined;
      if (at !== undefined) state.barrels[id] = { position: at.position, rotation: at.rotation };
    }
    if (ctx.input.pressed('shove')) shove(ctx);
    firecracker(state, ctx);
    rumble(ctx, barrels);
    if (ctx.input.pressed('barrels')) {
      state.rolling = !state.rolling;
      const speed = Number(ctx.properties['barrel_speed']);
      for (const id of barrels) {
        const home = state.barrels[id]!;
        if (state.rolling) ctx.body.setVelocity(id, [0, 0, speed], [speed / BARREL_RADIUS, 0, 0]);
        else ctx.body.place(id, home.position, home.rotation);
      }
    }
    if (ctx.input.pressed('again')) {
      // The day too: a scene that is loaded again goes on at the hour it is.
      startsOver(ctx);
      ctx.scenes.reload('scene-main');
    }
    ctx.ui.set('barrelsDo', state.rolling ? 'bring the barrels back' : 'let the barrels go');
    for (const action of KEYS) ctx.ui.set(action, ctx.input.glyph(action)?.label ?? '');
  },
  onImpact(_state: State, e: ImpactEventRecord, ctx: BehaviorContext): void {
    // The firecracker's are told here too, as it is one of this script's objects.
    if (e.entity !== ctx.entityId) return;
    const who = ctx.entity(e.other)?.get('object')?.['name'];
    if (typeof who === 'string') ctx.ui.set('bump', `${who}, ${e.speed.toFixed(1)} m/s`);
  },
};
