/**
 * Tells the HUD what the character is doing and which keys do it. What it can do at all is the player controller's and
 * the marks' on the objects: no script is needed for climbing.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

const MOVES: Readonly<Record<string, string>> = {
  grab: 'Hanging',
  hang: 'Hanging',
  corner: 'Hanging',
  climbUp: 'Pulling up',
  jumpUp: 'Jumping up a wall',
  leap: 'Leaping',
  wall: 'Climbing',
  vault: 'Jumping over',
};
/** The actions whose keys the HUD names. */
const KEYS = ['run', 'jump', 'letGo'] as const;

export default {
  step(_state: unknown, ctx: BehaviorContext): void {
    const player = ctx.physics.characterState();
    if (player === undefined) return;
    const move = player.parkour === null ? undefined : MOVES[player.parkour.move];
    ctx.ui.set('doing', move ?? (player.grounded ? 'On foot' : 'In the air'));
    for (const action of KEYS) ctx.ui.set(action, ctx.input.glyph(action)?.label ?? '');
  },
};
