/**
 * The pad a pad keyboard holds. While the keyboard is open the pad that opened it types: its buttons, sticks and
 * triggers must not also act in the game, so the frames see that pad at rest and its presses are not the frame's;
 * other pads play on. When the hold ends, a button or stick still down stays at rest until it is let go (the button
 * that closed the keyboard must not jump).
 */
import { PAD_IN_USE_AXIS } from './virtual-pad';

type PadState = { readonly buttons: readonly boolean[]; readonly axes: readonly number[] };

const atRest = (p: PadState): PadState => ({ buttons: p.buttons.map(() => false), axes: p.axes.map(() => 0) });

export function createPadHold() {
  /** The held pad's poll slot (null: none). */
  let held: number | null = null;
  /** After a hold: the slot and which of its controls wait for their release. */
  let after: { slot: number; buttons: boolean[]; axes: boolean[] } | null = null;
  return {
    /** Hold the pad at this slot (null: none is held, yet a hold is asked: nothing to do). */
    hold(slot: number | null): void {
      held = slot;
      after = null;
    },
    /** End the hold; `now` is the held pad as it is (what is down waits for its release). */
    release(now: PadState | null): void {
      if (held !== null && now !== null) after = { slot: held, buttons: now.buttons.map((b) => b), axes: now.axes.map((v) => Math.abs(v) > PAD_IN_USE_AXIS) };
      held = null;
    },
    /** The held slot (its presses are not the frame's). */
    heldSlot(): number | null {
      return held;
    },
    /** The pads as the frame sees them (called once per sample, after the poll). */
    apply<P extends PadState>(pads: readonly (P | null)[]): (PadState | null)[] {
      if (held !== null) return pads.map((p, i) => (p !== null && i === held ? atRest(p) : p));
      const a = after;
      if (a === null) return [...pads];
      const p = pads[a.slot] ?? null;
      if (p === null) {
        after = null;
        return [...pads];
      }
      a.buttons = a.buttons.map((m, i) => m && p.buttons[i] === true);
      a.axes = a.axes.map((m, i) => m && Math.abs(p.axes[i] ?? 0) > PAD_IN_USE_AXIS);
      const masked: PadState = { buttons: p.buttons.map((b, i) => b && a.buttons[i] !== true), axes: p.axes.map((v, i) => (a.axes[i] === true ? 0 : v)) };
      if (!a.buttons.some((m) => m) && !a.axes.some((m) => m)) after = null;
      return pads.map((q, i) => (i === a.slot ? masked : q));
    },
  };
}
