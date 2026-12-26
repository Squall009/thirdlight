/**
 * The player's part of the street: a shove for whoever and whatever is in front of them, a key that lets the barrels go
 * and puts them back, one that starts the street over, and what the screen says. Being bumped into, staggering, stepping
 * aside and going back need no script: they are the settings of the Character bodies.
 */
import type { BehaviorContext, ImpactEventRecord } from '@thirdlight/runtime';

export const properties = {
  reach: property.number(1.5, { min: 0.5, max: 5, step: 0.1, group: 'Shove', tooltip: 'How far away who is shoved may be (m).' }),
  strength: property.number(300, { min: 0, max: 5000, step: 10, group: 'Shove', tooltip: 'How hard a shove is (kg m/s): with 300 an adult of 75 kg goes off at 4 m/s, and a cow hardly moves.' }),
  top_speed: property.number(4, { min: 0, max: 50, step: 0.5, group: 'Shove', tooltip: 'How fast what is light goes off at most (m/s): a hen, a crate.' }),
  barrel_speed: property.number(2.4, { min: 0, max: 20, step: 0.1, group: 'Barrels', tooltip: 'How fast the barrels set off on their platform (m/s); the ramp does the rest.' }),
};

interface State {
  /** The player has been turned down the road. */
  placed: boolean;
  /** Where the barrels lie on the platform, by id. */
  barrels: Record<string, { position: readonly [number, number, number]; rotation: readonly [number, number, number, number] }>;
  rolling: boolean;
}

/** The actions whose keys the screen names. */
const KEYS = ['run', 'shove', 'barrels', 'again'] as const;
/** The turn a barrel has at this speed when it does not slide: its speed over its radius. */
const BARREL_RADIUS = 0.36;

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
  }
}

export default {
  instantiate(): State {
    return { placed: false, barrels: {}, rolling: false };
  },
  step(state: State, ctx: BehaviorContext): void {
    if (ctx.phase !== 'intent') return;
    // The spawn says which way they look; a player who starts where they were placed looks along +Z.
    if (!state.placed) {
      state.placed = ctx.lifecycle.respawn();
      ctx.ui.set('bump', 'nobody yet');
    }
    const barrels = ctx.tags.query(ctx.tags.mask('ramp'));
    for (const id of barrels) {
      const at = state.barrels[id] === undefined ? ctx.world.transform(id, { space: 'world' }) : undefined;
      if (at !== undefined) state.barrels[id] = { position: at.position, rotation: at.rotation };
    }
    if (ctx.input.pressed('shove')) shove(ctx);
    if (ctx.input.pressed('barrels')) {
      state.rolling = !state.rolling;
      const speed = Number(ctx.properties['barrel_speed']);
      for (const id of barrels) {
        const home = state.barrels[id]!;
        if (state.rolling) ctx.body.setVelocity(id, [0, 0, speed], [speed / BARREL_RADIUS, 0, 0]);
        else ctx.body.place(id, home.position, home.rotation);
      }
    }
    if (ctx.input.pressed('again')) ctx.scenes.reload('scene-main');
    ctx.ui.set('barrelsDo', state.rolling ? 'bring the barrels back' : 'let the barrels go');
    for (const action of KEYS) ctx.ui.set(action, ctx.input.glyph(action)?.label ?? '');
  },
  onImpact(_state: State, e: ImpactEventRecord, ctx: BehaviorContext): void {
    const who = ctx.entity(e.other)?.get('object')?.['name'];
    if (typeof who === 'string') ctx.ui.set('bump', `${who}, ${e.speed.toFixed(1)} m/s`);
  },
};
