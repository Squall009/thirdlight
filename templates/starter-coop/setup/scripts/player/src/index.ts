/**
 * What everybody's character does besides walking and jumping: it wears its player's color, comes back to where it last
 * stood when it falls, and lets its player leave.
 *
 * It is written as for one player and works for all of them: on each character `ctx.input` is that player's input,
 * `ctx.ui` their part of the screen and `ctx.character` their character.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

/** The players' colors, by their numbers. */
const COLORS = ['#ff7a66', '#6cb0ff', '#6edb7a', '#d19bff'];
/** Somebody this low has fallen (m). */
const FALLEN = -3;

interface State {
  dressed: boolean;
  /** Where they stood on something that stays where it is: at the last look, and at the one before. */
  stood: readonly (readonly [number, number, number])[];
}

export default {
  instantiate: (): State => ({ dressed: false, stood: [] }),

  step(s: State, ctx: BehaviorContext): void {
    const me = ctx.players.of(ctx.entityId);
    const body = ctx.physics.characterState(ctx.entityId);
    if (me === null || body === undefined) return;

    if (!s.dressed) {
      s.dressed = true;
      const color = COLORS[(me.slot - 1) % COLORS.length]!;
      ctx.look.set(ctx.entityId, { tint: color });
      ctx.ui.set('me.name', `[color=${color}]${me.name !== '' ? me.name : `Player ${me.slot}`}[/color]`);
      ctx.ui.set('me.number', `[color=${color}]${me.slot}[/color]`);
    }

    // Twice a second: the look before the last one is not at the very edge they fell from.
    const { x, y, z } = body.position;
    const ground = body.groundEntityId === null ? null : ctx.entity(body.groundEntityId);
    if (ctx.stepIndex % 60 === 0 && ground !== null && ground.get('mover') === null) s.stood = [[x, y, z] as const, ...s.stood].slice(0, 2);
    const back = s.stood.at(-1);
    if (y < FALLEN && back !== undefined) ctx.character.place(back);

    // The first player at a machine stays; whoever came later may go, and come back with Start.
    if (ctx.input.pressed('leave') && ctx.players.local[0]?.slot !== me.slot) ctx.players.leave(me.slot);
  },
};
