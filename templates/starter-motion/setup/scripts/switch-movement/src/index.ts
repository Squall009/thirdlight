/**
 * Goes from one way of moving to the other when the player asks for it (the `switch` input), and tells the HUD which
 * one is on. The animator does the rest: its two movement states cross over on the parameter set here.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

const MATCHING = 'matching';

export default {
  step(_state: unknown, ctx: BehaviorContext): void {
    const animator = ctx.animator(ctx.entityId);
    if (animator === null) return;
    if (ctx.input.pressed('switch')) animator.set(MATCHING, animator.get(MATCHING) !== true);
    ctx.ui.set('moving', animator.get(MATCHING) === true ? 'Motion matching' : 'Blend tree');
    ctx.ui.set('switchKey', ctx.input.glyph('switch')?.label ?? '');
  },
};
