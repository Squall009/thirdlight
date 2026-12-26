/**
 * The player's part of the yard: a key that takes everybody from one way of moving to the other and back, a shove for
 * whoever is in front, and what the screen says. Climbing, bumping into people and stepping aside need no script: they
 * are settings of the player controller, the marks and the character bodies.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

export const properties = {
  reach: property.number(1.3, { min: 0.5, max: 5, step: 0.1, group: 'Shove', tooltip: 'How far away who is shoved may be (m).' }),
  speed: property.number(2.4, { min: 0, max: 10, step: 0.1, group: 'Shove', tooltip: 'How fast somebody goes off who is shoved (m/s).' }),
};

/** The animator's parameter that says which of its two ways is on. */
const MATCHING = 'matching';
/** The actions whose keys the screen names. */
const KEYS = ['switch', 'run', 'jump', 'letGo', 'shove'] as const;

const ahead = ([x, y, z, w]: readonly number[]): [number, number] => [2 * (x! * z! + w! * y!), 1 - 2 * (x! * x! + y! * y!)];

/** Push who is within reach in front of the player. */
function shove(ctx: BehaviorContext): void {
  const me = ctx.world.transform(ctx.entityId, { space: 'world' });
  if (me === undefined) return;
  const [ax, az] = ahead(me.rotation);
  ctx.animator(ctx.entityId)?.trigger('shove');
  for (const id of ctx.tags.query(ctx.tags.mask('people'))) {
    const at = ctx.world.transform(id, { space: 'world' })?.position;
    if (id === ctx.entityId || at === undefined) continue;
    const [x, z] = [at[0]! - me.position[0]!, at[2]! - me.position[2]!];
    const far = Math.hypot(x, z);
    if (far > Number(ctx.properties['reach']) || Math.abs(at[1]! - me.position[1]!) > 1 || (x * ax + z * az) / Math.max(far, 0.01) < 0.6) continue;
    const push = (ctx.body.get(id)?.weight ?? 0) * Number(ctx.properties['speed']);
    ctx.body.push(id, [ax * push, 0, az * push]);
  }
}

export default {
  step(_state: unknown, ctx: BehaviorContext): void {
    if (ctx.phase !== 'intent') return;
    const own = ctx.animator(ctx.entityId);
    if (own === null) return;
    if (ctx.input.pressed('switch')) {
      const to = own.get(MATCHING) !== true;
      for (const id of ctx.tags.query(ctx.tags.mask('people'))) ctx.animator(id)?.set(MATCHING, to);
    }
    if (ctx.input.pressed('shove')) shove(ctx);
    ctx.ui.set('moving', own.get(MATCHING) === true ? 'Motion matching' : 'A state for each move');
    for (const action of KEYS) ctx.ui.set(action, ctx.input.glyph(action)?.label ?? '');
  },
};
