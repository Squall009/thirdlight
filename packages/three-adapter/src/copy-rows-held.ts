/**
 * The copy sets' last listing (`copy-rows.ts` `list`), taken again as it is while it still holds: a frame asks every
 * set whether it is in the scene and wanted, and goes through the rows, their lists and their places again only when
 * an answer changed, a row draws in the other pass, or a set came, went or lost its places.
 */
import type * as THREE from 'three';

import type { CopyRow, CopyRowsSource } from './copy-rows';

/** Whether a set is in the scene, and which passes want it: none, a cached static shadow map alone, or the frame's own. */
export const Asked = { Gone: 0, Idle: 1, Static: 2, Drawn: 3 } as const;
export type Asked = (typeof Asked)[keyof typeof Asked];

function ask(src: CopyRowsSource): Asked {
  if (!src.shown()) return Asked.Gone;
  if (src.drawn?.() !== false) return Asked.Drawn;
  return src.castsStatic?.() === true ? Asked.Static : Asked.Idle;
}

interface AskedSet {
  readonly src: CopyRowsSource;
  asked: Asked;
}

export class HeldListing<S extends AskedSet> {
  /** The rows listed, from table row `at` on, and those listed for a static shadow map alone. */
  readonly rows: CopyRow[] = [];
  readonly statics: CopyRow[] = [];
  /** The sets placed for that map only (not listed: their copies written, no selection). */
  readonly staticSets: S[] = [];
  /** The last frame's listing was the one before it, row for row (their values in the table hold). */
  still = false;
  /** Listings made anew (a share's lists are listed once in each, with the first of its sets). */
  listings = 0;
  private at = -1;
  private stale = true;

  /** What the listing was made from changed: a set came or went, places were given back, a row's draw is another. */
  drop(): void {
    this.stale = true;
  }

  /** Ask every set what it wants this frame; {@link still}: the rows from table row `at` on would be the last ones. */
  look(sets: Iterable<S>, at: number, firstPass: (o: THREE.Object3D) => boolean, moved: (r: CopyRow) => boolean): boolean {
    let still = !this.stale && at === this.at;
    // Every set is asked, whatever the others said: asking is what hears that it left the scene.
    for (const set of sets) {
      const asked = ask(set.src);
      if (asked !== set.asked) still = false;
      set.asked = asked;
    }
    for (let k = 0; k < 2 && still; k += 1) {
      const list = k === 0 ? this.rows : this.statics;
      for (let i = 0; i < list.length && still; i += 1) still = firstPass(list[i]!.mesh) === list[i]!.firstPass && !moved(list[i]!);
    }
    return (this.still = still);
  }

  /** The listing is made anew, from table row `at` on. */
  begin(at: number): void {
    this.at = at;
    this.stale = false;
    this.rows.length = 0;
    this.statics.length = 0;
    this.staticSets.length = 0;
    this.listings += 1;
  }

  /** The last listing's rows again. */
  repeat(rows: unknown[], extraStaticRows: CopyRow[] | undefined): void {
    for (let i = 0; i < this.rows.length; i += 1) rows.push(this.rows[i]!);
    if (extraStaticRows !== undefined) for (const r of this.statics) if (r.staticAll) extraStaticRows.push(r);
  }
}
