/**
 * A plate glows while somebody stands on it, or on another one of its color. What it opens is not this script's work:
 * the plate's trigger sends one signal in every step while somebody is on it and another when the last one leaves, and
 * the gate or bridge of its color starts on the first and returns on the second.
 *
 * Somebody who plays alone has nobody to stand on it for them: then a plate stays down once they have stepped on it.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

export const properties = {
  glow: property.string('#ffffff', { tooltip: 'The color it glows in (#rrggbb).' }),
};

interface State { down: boolean }

export default {
  instantiate: (): State => ({ down: false }),

  step(s: State, ctx: BehaviorContext): void {
    const { signal, exitSignal } = ctx.entity(ctx.entityId)!.get('trigger') as { signal: string; exitSignal: string };
    const down = ctx.signals.on(signal);
    if (down && ctx.players.count === 1) ctx.signals.emit(signal);
    if (down === s.down) return;
    s.down = down;
    if (down) ctx.look.set(ctx.entityId, { emissive: ctx.properties['glow'] as string, emissiveIntensity: 1.5 });
    else {
      ctx.look.clear(ctx.entityId);
      ctx.signals.emit(exitSignal);
    }
  },
};
