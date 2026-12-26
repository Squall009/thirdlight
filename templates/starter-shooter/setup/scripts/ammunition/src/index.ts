/** A box of ammunition: a player that comes close to it has all magazines full again. It needs a trigger on its object. */
import type { BehaviorContext, TriggerEventRecord } from '@thirdlight/runtime';

import { TELL } from '@lib/combat';

export const properties = {
  refill_sound: property.assetRef('refill'),
};

export default {
  onTriggerEnter(_state: unknown, _event: TriggerEventRecord, ctx: BehaviorContext): void {
    ctx.messages.send(TELL.refill);
    ctx.ui.set('course.note', 'Ammunition refilled');
    ctx.timers.after('note', 2.5);
    ctx.audio.play(String(ctx.properties.refill_sound), { volume: 0.7 });
  },
  step(_state: unknown, ctx: BehaviorContext): void {
    if (ctx.timers.fired('note')) ctx.ui.set('course.note', '');
  },
};
