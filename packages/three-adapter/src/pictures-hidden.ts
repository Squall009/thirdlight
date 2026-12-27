/**
 * What the simulation hides, for the pictures of one scene: what none of them shows is hidden from the scene, and what
 * is held in the view of one player is left out of the others' (left-out-view.ts).
 */
import { NOTHING_HELD, type HeldElsewhere } from './left-out-view';

/** A picture as far as what is hidden in it goes. */
export interface HidesObjects {
  readonly slot: number;
  /** What the simulation hides from its view (undefined: it hides nothing). */
  hidden(): ReadonlySet<string> | undefined;
}

/** What is hidden while the simulation hides nothing. */
export const NO_HIDDEN: ReadonlySet<string> = new Set();

export class HiddenInPictures {
  /** What no picture shows (of a single picture its own set, which the simulation hands out again while nothing changes). */
  all: ReadonlySet<string> = NO_HIDDEN;
  /** What some of them show. */
  some: readonly HeldElsewhere[] = NOTHING_HELD;
  /** The sets they were made of, how large these were (one may be changed in place), and for which pictures. */
  private of: { readonly set: ReadonlySet<string>; readonly size: number; readonly slot: number }[] = [];

  /** As the simulation has it now, for these pictures; true once anything changed. */
  read(pictures: readonly HidesObjects[]): boolean {
    const { of } = this;
    let same = of.length === pictures.length;
    pictures.forEach((q, i) => {
      const set = q.hidden() ?? NO_HIDDEN;
      const was = of[i];
      if (was !== undefined && was.set === set && was.size === set.size && was.slot === q.slot) return;
      same = false;
      of[i] = { set, size: set.size, slot: q.slot };
    });
    if (same) return false;
    of.length = pictures.length;
    const [first, ...others] = of as [(typeof of)[number], ...typeof of];
    if (others.every((o) => o.set === first.set)) {
      this.all = first.set;
      this.some = NOTHING_HELD;
      return true;
    }
    const views = new Map<string, number>();
    for (const o of of) for (const id of o.set) views.set(id, (views.get(id) ?? 0) | (1 << o.slot));
    const every = of.reduce((bits, o) => bits | (1 << o.slot), 0);
    const all = new Set<string>();
    const some: HeldElsewhere[] = [];
    for (const [id, bits] of views) {
      if (bits === every) all.add(id);
      else some.push({ id, views: bits });
    }
    this.all = all;
    this.some = some;
    return true;
  }
}
