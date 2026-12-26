/**
 * A steel figure on a hinge. A hit knocks it over; it stays down, or gets up
 * again after a while. It may lie in wait until the player comes near.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, hits, playerOf, score, stepOf, times, timeOf, turn, turnTo, type Quat } from '@lib/combat';

export const properties = {
  group: property.string('range', { tooltip: 'When all of a group are down, the course opens the way on.' }),
  wake: property.number(0, { min: 0, tooltip: 'It lies flat until the player is this near (metres). 0: it stands from the start.' }),
  again: property.number(0, { min: 0, tooltip: 'Seconds until it gets up again. 0: it stays down.' }),
  fall_sound: property.assetRef('target-falls', { group: 'Sounds' }),
  rise_sound: property.assetRef('target-rises', { group: 'Sounds' }),
};

interface State {
  /** Degrees it leans back: 0 upright, 88 on the ground; and how fast that changes. */
  lean: number;
  speed: number;
  up: boolean;
  /** Knocked over for good, or not yet awake. */
  asleep: boolean;
  downAt: number;
  rest: Quat | null;
}
const FLAT = 88;
/** What pulls it over once it leans (degrees per second, each second). */
const FALL = 620;
const RISE = 260;

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => {
    const waits = Number(it.properties.wake) > 0;
    return { lean: waits ? FLAT : 0, speed: 0, up: !waits, asleep: waits, downAt: 0, rest: null };
  },

  step(s: State, ctx: BehaviorContext): void {
    const { group, wake, again, fall_sound, rise_sound } = ctx.properties as { group: string; wake: number; again: number; fall_sound: string; rise_sound: string };
    if (ctx.phase === 'transform') {
      if (s.rest !== null) turnTo(ctx, times(s.rest, turn(-s.lean, 0, 0)));
      return;
    }
    if (s.rest === null) {
      s.rest = ctx.world.transform(ctx.entityId).rotation;
      if (again === 0) ctx.messages.send(TELL.there, group);
    }
    const [now, dt] = [timeOf(ctx), stepOf(ctx)];
    const { bullets, shot, blow } = hits(ctx);
    // Whoever skips this part of the course leaves it lying down.
    if (again === 0 && ctx.signals.on(`${group}-down`)) {
      s.asleep = false;
      if (s.up) s.speed = 170;
      s.up = false;
    }
    if (s.up && shot + blow > 0 && s.lean < 20) {
      s.up = false;
      s.speed = 170;
      s.downAt = now;
      score(ctx, true, bullets);
      if (again === 0) ctx.messages.send(TELL.down, group);
    } else if (!s.up && s.lean === FLAT && (s.asleep ? near(ctx, wake) : again > 0 && now - s.downAt > again)) {
      s.up = true;
      s.asleep = false;
      noise(ctx, rise_sound, 0.6);
    }
    if (s.up) s.lean = Math.max(0, s.lean - RISE * dt);
    else if (s.lean < FLAT || s.speed !== 0) {
      s.speed += FALL * dt;
      s.lean += s.speed * dt;
      if (s.lean >= FLAT) {
        s.lean = FLAT;
        if (s.speed > 120) noise(ctx, fall_sound, Math.min(1, s.speed / 340));
        // It bounces a little, once or twice.
        s.speed = s.speed > 90 ? -s.speed * 0.22 : 0;
      }
    }
  },
};

const near = (ctx: BehaviorContext, metres: number): boolean => {
  const player = playerOf(ctx);
  const [a, b] = [ctx.world.worldTransform(ctx.entityId)?.position, player === undefined ? undefined : ctx.world.worldTransform(player)?.position];
  return a !== undefined && b !== undefined && Math.hypot(a[0] - b[0], a[2] - b[2]) < metres;
};
const noise = (ctx: BehaviorContext, id: string, volume: number): number => ctx.audio.play(id, { entityId: ctx.entityId, volume, pitch: ctx.random.range(0.92, 1.08), refDistance: 4, maxDistance: 60 });
