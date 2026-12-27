/**
 * The rules of the course: whose coin it was, whom the lift waits for, how long it took, and when everybody is there.
 *
 * The coins and the plates hang under this script's object: so it hears who took a coin (`ctx.events`), and in an
 * online game the server decides all of it, for everybody (the object's Online sharing).
 */
import type { BehaviorContext } from '@thirdlight/runtime';

export const properties = {
  start: property.entityRef(null, { tooltip: 'Where everybody starts, and starts again.' }),
  lift: property.entityRef(null, { tooltip: 'What takes everybody up.' }),
  goal: property.entityRef(null, { tooltip: 'Where everybody has to be in the end.' }),
};

type Player = BehaviorContext['players']['list'][number];

/** The lift and the goal are this far from their middle to each side (m). */
const HALF = 2;
/** The first plate starts the clock. */
const BEGINS = 'yellow';

interface State {
  /** The coins everybody has, by the player's number. */
  coins: Record<number, number>;
  /** The step in which it began, or -1. */
  began: number;
  /** On the way; everybody is there; or once more, and they are on their way back to the start. */
  now: 'going' | 'there' | 'back';
}

const fresh = (now: State['now']): State => ({ coins: {}, began: -1, now });

export default {
  instantiate: () => fresh('going'),

  step(s: State, ctx: BehaviorContext): void {
    const { start, lift, goal } = ctx.properties as Record<string, string>;
    const everybody = ctx.players.list.filter((p) => p.entityId !== null);
    if (everybody.length === 0) return;
    const place = (id: string): readonly [number, number, number] => ctx.world.worldTransform(id)!.position;
    const isAt = (id: string) => (p: Player): boolean => {
      const [there, here] = [place(id), place(p.entityId!)];
      return [0, 1, 2].every((i) => Math.abs(here[i]! - there[i]!) < HALF);
    };

    for (const e of ctx.events ?? []) {
      if (!('type' in e) || e.type !== 'collected') continue;
      const who = ctx.players.of(e.by)?.slot ?? 0;
      s.coins[who] = (s.coins[who] ?? 0) + 1;
    }
    for (const p of everybody) p.ui.set('me.coins', s.coins[p.slot] ?? 0);
    ctx.ui.set('team.coins', ctx.game.counter('coins'));

    // The lift goes up with everybody who is still below, and comes back for whoever was left there.
    const below = everybody.filter((p) => place(p.entityId!)[1] < place(goal!)[1]);
    const aboard = below.filter(isAt(lift!));
    if (below.length > 0 && aboard.length === below.length) ctx.signals.emit('lift');
    else if (below.length > 0 && aboard.length === 0) ctx.signals.emit('lift-down');
    ctx.ui.set('team.lift', aboard.length === below.length ? '' : aboard.length === 0 ? 'The lift waits for everybody' : `${aboard.length} of ${below.length} aboard`);

    if (s.began < 0 && ctx.signals.on(BEGINS)) s.began = ctx.stepIndex;
    if (s.now === 'back' && !everybody.some(isAt(goal!))) s.now = 'going';
    if (s.now === 'going') {
      const seconds = s.began < 0 ? 0 : Math.floor((ctx.stepIndex - s.began) / (ctx.settings.fixed_step_hz ?? 120));
      ctx.ui.set('team.time', `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
      if (everybody.every(isAt(goal!))) {
        s.now = 'there';
        ctx.signals.emit('done');
        ctx.ui.show('done');
      }
    }

    if (ctx.ui.event('again') !== null) {
      for (const id of ctx.world.withComponent('collectible')) ctx.collectible.restore(id);
      ctx.game.add('coins', -ctx.game.counter('coins'));
      ctx.signals.emit('lift-down');
      const [x, y, z] = place(start!);
      everybody.forEach((p, i) => ctx.character.place([x + 1.2 * i, y, z], 180, p.entityId!));
      ctx.ui.hide('done');
      // (In an online game the others' machines put them there, a moment later.)
      Object.assign(s, fresh('back'));
    }
  },
};
