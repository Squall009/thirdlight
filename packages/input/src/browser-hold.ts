/**
 * The pads that pad keyboards hold. While such a keyboard is open the pad that opened it types: its buttons, sticks and
 * triggers must not also act in the game, so the frames see that pad at rest and its presses are not the frame's;
 * other pads play on, or type on a keyboard of their own (each player at a machine may have one open). When a hold ends,
 * a button or stick still down stays at rest until it is let go (the button that closed the keyboard must not jump).
 */
import { PAD_IN_USE_AXIS } from './virtual-pad';

type PadState = { readonly buttons: readonly boolean[]; readonly axes: readonly number[] };

const atRest = (p: PadState): PadState => ({ buttons: p.buttons.map(() => false), axes: p.axes.map(() => 0) });

export function createPadHold() {
  /** The held pads, by their poll slot. */
  const held = new Set<number>();
  /** Whose keyboard types with which pad (undefined: one that is everybody's); two may share a pad. */
  const typing = new Map<number | undefined, number>();
  /** After a hold: which of a pad's controls wait for their release. */
  const after = new Map<number, { buttons: boolean[]; axes: boolean[] }>();

  /** A pad whose hold ended, without what it has not let go of since. */
  const freed = (slot: number, p: PadState): PadState => {
    const a = after.get(slot);
    if (a === undefined) return p;
    a.buttons = a.buttons.map((m, i) => m && p.buttons[i] === true);
    a.axes = a.axes.map((m, i) => m && Math.abs(p.axes[i] ?? 0) > PAD_IN_USE_AXIS);
    if (!a.buttons.includes(true) && !a.axes.includes(true)) after.delete(slot);
    return { buttons: p.buttons.map((b, i) => b && a.buttons[i] !== true), axes: p.axes.map((v, i) => (a.axes[i] === true ? 0 : v)) };
  };

  return {
    /** A player's keyboard opened: hold the pad at this slot for it (null: they have none). */
    hold(slot: number | null, player?: number): void {
      if (slot === null) return;
      typing.set(player, slot);
      held.add(slot);
      after.delete(slot);
    },
    /** A player's keyboard closed: end its pad's hold; `pads` are the pads as they are (what is down waits for its release). */
    release(pads: readonly (PadState | null)[], player?: number): void {
      const slot = typing.get(player);
      typing.delete(player);
      if (slot === undefined || [...typing.values()].includes(slot)) return;
      held.delete(slot);
      const now = pads[slot] ?? null;
      if (now !== null) after.set(slot, { buttons: [...now.buttons], axes: now.axes.map((v) => Math.abs(v) > PAD_IN_USE_AXIS) });
    },
    /** The pad is held (its presses are not the frame's). */
    holds: (slot: number): boolean => held.has(slot),
    /** The pads as the frame sees them (called once per sample, after the poll). */
    apply<P extends PadState>(pads: readonly (P | null)[]): (PadState | null)[] {
      for (const slot of [...after.keys()]) if ((pads[slot] ?? null) === null) after.delete(slot);
      return pads.map((p, i) => (p === null ? null : held.has(i) ? atRest(p) : freed(i, p)));
    },
  };
}
