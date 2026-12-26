/** A board nailed across a way. Bullets only make holes in it; a strike breaks it, and with it the boards close by. */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, add, from, playerOf, turned, unit, type Vec3 } from '@lib/combat';

export const properties = {
  strength: property.number(30, { min: 0, tooltip: 'The weakest strike that breaks it.' }),
  length: property.number(1.36, { min: 0.1, tooltip: 'Metres.' }),
  break_sound: property.assetRef('board-breaks'),
};

interface State { halves: (string | null)[] | null; way: Vec3 }
/** How much of a strike reaches the boards beside the one it met. */
const PASSED = 0.72;

export default {
  instantiate: (): State => ({ halves: null, way: [0, 0, -1] }),
  step(s: State, ctx: BehaviorContext): void {
    const { strength, length, break_sound } = ctx.properties as { strength: number; length: number; break_sound: string };
    if (s.halves !== null) {
      // The halves are in the game one step after they were asked for: only then can they be thrown.
      s.halves.forEach((id, i) => {
        if (id !== null) ctx.body.setVelocity(id, [s.way[0] * 3 + (i === 0 ? -0.8 : 0.8), ctx.random.range(0.8, 2.2), s.way[2] * 3], [ctx.random.range(-6, 6), ctx.random.range(-3, 3), ctx.random.range(-7, 7)]);
      });
      ctx.entity(ctx.entityId).set('object', { active: false });
      return;
    }
    const blow = Math.max(0, ...ctx.messages.received(TELL.blow).map((m) => Number(m.value)));
    if (blow < strength) return;
    const { position, rotation } = ctx.world.worldTransform(ctx.entityId);
    const player = ctx.world.worldTransform(playerOf(ctx))?.position ?? add(position, [0, 0, 1]);
    const line = from(player, position);
    s.way = unit([line[0], 0, line[2]]);
    s.halves = [-1, 1].map((k) => ctx.spawn(k < 0 ? 'board-left' : 'board-right', { position: [...add(position, turned(rotation, [(k * length) / 4, 0, 0]))], rotation }));
    ctx.entity(ctx.entityId).set('object', { visible: false });
    ctx.effects.play('hit-wood', { position: [...add(position, [0, 0.1, 0])], params: { out: s.way } });
    ctx.audio.play(break_sound, { position: [...position], volume: 0.9, pitch: ctx.random.range(0.9, 1.1), refDistance: 3, maxDistance: 40, owner: 'none' });
    ctx.messages.send(TELL.scored, false);
    for (const id of ctx.physics.overlapSphere([...position], 0.55, { tags: ['wood'] })) if (id !== ctx.entityId) ctx.messages.send(TELL.blow, blow * PASSED, id);
  },
};
