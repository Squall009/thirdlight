/**
 * The copy sets' last listing (`copy-rows.ts` `list`), taken again as it is while it still holds: a frame asks every
 * set whether it is in the scene and wanted, and goes through the rows, their lists and their places again only when
 * an answer changed, a row draws in the other pass, or a set came, went or lost its places.
 */
import type * as THREE from 'three';

import type { CopyRow, CopyRowsSource } from './copy-rows';
import { VIEW_REST_TURNS } from './view-cull';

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
  /** The rows listed, and those listed for a static shadow map alone. */
  readonly rows: CopyRow[] = [];
  readonly statics: CopyRow[] = [];
  /** Those of sets in the scene that no pass wants now: they keep their places in the culler's table, and draw nothing. */
  readonly resting: CopyRow[] = [];
  /** The sets placed for that map only (not listed: their copies written, no selection). */
  readonly staticSets: S[] = [];
  /** The last frame's listing was the one before it, row for row (their values in the table hold). */
  still = false;
  /** Listings made anew (a share's lists are listed once in each, with the first of its sets). */
  listings = 0;
  private stale = true;
  /** What the rows' passes were last asked under, and whose turn it is to be asked all the same. */
  private passes = Number.NaN;
  private turn = 0;

  /** What the listing was made from changed: a set came or went, places were given back, a row's draw is another. */
  drop(): void {
    this.stale = true;
  }

  /**
   * Ask every set what it wants this frame; {@link still}: the rows would be the last ones.
   * `passes` moves whenever `firstPass` may answer otherwise (absent: every row is asked every frame): while it stands
   * the rows are asked in turns (their owners {@link drop} the listing when `moved` would say so).
   */
  look(sets: Iterable<S>, firstPass: (o: THREE.Object3D) => boolean, moved: (r: CopyRow) => boolean, passes = Number.NaN): boolean {
    let still = !this.stale;
    // Every set is asked, whatever the others said: asking is what hears that it left the scene.
    for (const set of sets) {
      const asked = ask(set.src);
      if (asked !== set.asked) still = false;
      set.asked = asked;
    }
    const every = passes === this.passes ? VIEW_REST_TURNS : 1;
    this.passes = passes;
    this.turn = (this.turn + 1) % VIEW_REST_TURNS;
    for (let k = 0; k < 2 && still; k += 1) {
      const list = k === 0 ? this.rows : this.statics;
      for (let i = this.turn % every; i < list.length && still; i += every) still = firstPass(list[i]!.mesh) === list[i]!.firstPass && !moved(list[i]!);
    }
    return (this.still = still);
  }

  /** The listing is made anew. */
  begin(): void {
    this.stale = false;
    this.rows.length = 0;
    this.statics.length = 0;
    this.resting.length = 0;
    this.staticSets.length = 0;
    this.listings += 1;
  }

  /** The last listing's rows again. */
  repeat(rows: unknown[], extraStaticRows: CopyRow[] | undefined): void {
    for (let i = 0; i < this.rows.length; i += 1) rows.push(this.rows[i]!);
    if (extraStaticRows !== undefined) for (const r of this.statics) if (r.staticAll) extraStaticRows.push(r);
  }
}
