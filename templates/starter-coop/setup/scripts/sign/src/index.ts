/**
 * A sign in the air: its text hangs at this object for whoever is near, and only in their picture. Of several signs
 * near by, the nearest one is read. To add one, put an empty object where the text should hang, give it this script and
 * type the text in the Inspector. The HUD draws it (`me.sign`).
 */
import type { BehaviorContext } from '@thirdlight/runtime';

export const properties = {
  text: property.string('', { tooltip: 'What it says. {action:jump} shows the button for an action.' }),
  reach: property.number(4, { min: 0.5, max: 50, tooltip: 'How near one has to be to read it (m).' }),
};

interface Sign { at: string; text: string }

export default {
  step(_state: unknown, ctx: BehaviorContext): void {
    const { text, reach } = ctx.properties as { text: string; reach: number };
    const here = ctx.entityId;
    for (const player of ctx.players.local) {
      const reader = player.entityId === null ? undefined : ctx.world.worldTransform(player.entityId)?.position;
      const from = (sign: string): number => {
        const at = ctx.world.worldTransform(sign)?.position;
        return reader === undefined || at === undefined ? Infinity : Math.hypot(at[0] - reader[0], at[1] - reader[1], at[2] - reader[2]);
      };
      const read = player.ui.get('me.sign') as Sign | null;
      if (read?.at === here) {
        if (from(here) >= reach) player.ui.set('me.sign', null);
      } else if (from(here) < reach && (read === null || from(here) < from(read.at))) player.ui.set('me.sign', { at: here, text });
    }
  },
};
