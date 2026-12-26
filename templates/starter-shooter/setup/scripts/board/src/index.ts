/** A board nailed across a way. Bullets only make holes in it; a strike breaks it, and with it the boards close by. */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, add, cross, from, playerOf, turned, unit, type Quat, type Vec3 } from '@lib/combat';

export const properties = {
  strength: property.number(30, { min: 0, tooltip: 'The weakest strike that breaks it.' }),
  length: property.number(1.36, { min: 0.1, tooltip: 'Metres.' }),
  break_sound: property.assetRef('board-breaks'),
};

/** Once it is struck: its halves, how it hung, and which way the strike went. */
interface State { broken: { readonly halves: readonly (string | null)[]; readonly rotation: Quat; readonly way: Vec3 } | null }
/** How much of a strike reaches the boards beside the one it met. */
const PASSED = 0.72;
/** How fast the strike drives a half ahead (m/s). */
const DRIVEN = 3;

export default {
  instantiate: (): State => ({ broken: null }),
  step(s: State, ctx: BehaviorContext): void {
    const { strength, length, break_sound } = ctx.properties as { strength: number; length: number; break_sound: string };
    const blow = Math.max(0, ...ctx.messages.received(TELL.blow).map((m) => Number(m.value)));
    if (s.broken !== null || blow < strength) return;
    const { position, rotation } = ctx.world.worldTransform(ctx.entityId);
    const player = ctx.world.worldTransform(playerOf(ctx))?.position ?? add(position, [0, 0, 1]);
    const line = from(player, position);
    const way = unit([line[0], 0, line[2]]);
    s.broken = { halves: [-1, 1].map((k) => ctx.spawn(k < 0 ? 'board-left' : 'board-right', { position: [...add(position, turned(rotation, [(k * length) / 4, 0, 0]))], rotation })), rotation, way };
    ctx.entity(ctx.entityId).set('object', { active: false });
    ctx.effects.play('hit-wood', { position: [...add(position, [0, 0.1, 0])], params: { out: way } });
    ctx.audio.play(break_sound, { position: [...position], volume: 0.9, pitch: ctx.random.range(0.9, 1.1), refDistance: 3, maxDistance: 40, owner: 'none' });
    ctx.messages.send(TELL.scored, false);
    for (const id of ctx.physics.overlapSphere([...position], 0.55, { tags: ['wood'] })) if (id !== ctx.entityId) ctx.messages.send(TELL.blow, blow * PASSED, id);
  },
  /**
   * The step after: its halves are in the game now and it is out of their way, so they can be thrown. The strike
   * drives the broken ends ahead while the nails still hold the others: each half swings like a door and goes through
   * the opening, where one thrown straight on would catch on the wall beside it.
   */
  onDisable(s: State, ctx: BehaviorContext): void {
    if (s.broken === null) return;
    const { halves, rotation, way } = s.broken;
    const arm = Number(ctx.properties.length) / 4;
    halves.forEach((id, i) => {
      if (id === null) return;
      const end = turned(rotation, [i === 0 ? 1 : -1, 0, 0]);
      const speed = DRIVEN * ctx.random.range(0.8, 1.2);
      ctx.body.setVelocity(id, add(add([0, ctx.random.range(0.6, 1.8), 0], way, speed), end, 0.5), add(add([0, 0, 0], cross(end, way), speed / arm), end, ctx.random.range(-6, 6)));
    });
  },
};
