/** A padded figure on a round, heavy foot: whatever hits it sets it rocking, and it comes back upright. */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, clamp, from, playerOf, stepOf, times, turn, turned, turnTo, unit, type Quat } from '@lib/combat';

export const properties = {
  give: property.number(1.6, { min: 0, tooltip: 'How far a hit throws it.' }),
  sway: property.number(4.2, { min: 0.1, tooltip: 'How fast it rocks.' }),
  calm: property.number(1.5, { min: 0, tooltip: 'How soon it stands still again.' }),
};

/** Degrees it leans away from ahead and to the side, and how fast. */
interface State { rest: Quat | null; lean: [number, number]; speed: [number, number] }
const MOST = 32;

export default {
  instantiate: (): State => ({ rest: null, lean: [0, 0], speed: [0, 0] }),
  step(s: State, ctx: BehaviorContext): void {
    if (ctx.phase === 'transform') {
      if (s.rest !== null) turnTo(ctx, times(s.rest, turn(s.lean[0], 0, s.lean[1])));
      return;
    }
    s.rest ??= ctx.world.transform(ctx.entityId).rotation;
    const { give, sway, calm } = ctx.properties as Record<string, number>;
    const hits = [...ctx.messages.received(TELL.shot).map((m) => Number(m.value) * 0.5), ...ctx.messages.received(TELL.blow).map((m) => Number(m.value))];
    if (hits.length > 0) {
      // Away from the player, in its own directions: the way it tips is a turn about the axis across that.
      const [x, y, z, w] = s.rest;
      const line = from(ctx.world.worldTransform(playerOf(ctx)).position, ctx.world.worldTransform(ctx.entityId).position);
      const way = turned([-x, -y, -z, w], unit([line[0], 0, line[2]]));
      const push = hits.reduce((a, b) => a + b, 0) * give;
      s.speed = [s.speed[0] + way[2] * push, s.speed[1] - way[0] * push];
      ctx.messages.send(TELL.scored, false);
    }
    const dt = stepOf(ctx);
    for (const i of [0, 1] as const) {
      s.speed[i] += (-sway * sway * s.lean[i] - 2 * calm * s.speed[i]) * dt;
      s.lean[i] = clamp(s.lean[i] + s.speed[i] * dt, -MOST, MOST);
    }
  },
};
