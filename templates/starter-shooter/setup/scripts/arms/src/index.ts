/**
 * Which weapon the player has in hand: the number keys, the wheel, the
 * gamepad's button or a swipe over its touchpad choose it, and the weapons
 * (their `slot`) do the rest.
 * Shows a mark in the middle of the view when a shot or a strike counts:
 * when it took health from somebody, or a target says so.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, playerOf, stepOf } from '@lib/combat';

export const properties = {
  first: property.number(1, { min: 1, max: 9, step: 1, tooltip: 'The slot in hand at the start.' }),
  slots: property.number(3, { min: 1, max: 9, step: 1, tooltip: 'How many weapons there are to choose from.' }),
  mark_sound: property.assetRef('mark', { tooltip: 'Heard with the mark of a hit; deeper when it was the last one needed.' }),
};

/** `mark` and `down`: how clearly the two marks of a hit are seen, 1 to 0. */
interface State { slot: number; mark: number; down: number }
/** Seconds a mark takes to go. */
const SEEN = 0.28;

export default {
  instantiate: (): State => ({ slot: 0, mark: 0, down: 0 }),
  step(s: State, ctx: BehaviorContext): void {
    const { first, slots, mark_sound } = ctx.properties as { first: number; slots: number; mark_sound: string };
    let wanted = s.slot === 0 ? first : s.slot;
    for (let n = 1; n <= slots; n += 1) if (ctx.input.pressed(`weapon${n}`)) wanted = n;
    const turned = Math.sign(ctx.input.value('wheel')) + Number(ctx.input.pressed('nextWeapon')) - Number(ctx.input.pressed('previousWeapon'));
    if (turned !== 0) wanted = ((wanted - 1 + turned + slots) % slots) + 1;
    if (wanted !== s.slot) {
      s.slot = wanted;
      ctx.messages.send(TELL.take, wanted);
    }
    const fade = stepOf(ctx) / SEEN;
    [s.mark, s.down] = [Math.max(0, s.mark - fade), Math.max(0, s.down - fade)];
    const mine = ctx.health.events().filter((e) => e.source === playerOf(ctx) && e.source !== e.entity);
    const wounds = mine.filter((e) => e.type === 'damaged').map((e) => mine.some((d) => d.type === 'died' && d.entity === e.entity));
    for (const down of [...wounds, ...ctx.messages.received(TELL.scored).map((m) => m.value === true)]) {
      s[down ? 'down' : 'mark'] = 1.4;
      ctx.audio.play(mark_sound, { volume: down ? 0.5 : 0.3, pitch: down ? 0.75 : 1 });
    }
    ctx.ui.set('aim.mark', shown(s.mark));
    ctx.ui.set('aim.down', shown(s.down));
  },
};

const shown = (v: number): number => Math.round(Math.min(1, v) * 20) / 20;
