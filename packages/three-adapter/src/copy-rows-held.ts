/**
 * The copy sets' last listing (`copy-rows.ts` `list`), taken again as it is while it still holds: a frame asks every
 * set that has news whether it is in the scene and wanted, and goes through the rows, their lists and their places again
 * only when an answer changed, a row draws in the other pass, or a set came, went or lost its places. While the listing
 * stands, only what those asked hold is looked at to be written ({@link HeldListing.due}).
 */
import type * as THREE from 'three';

import type { CopyRow, CopyRowsSource } from './copy-rows';
import { restTurns } from './view-cull';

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
  /** Its source's news when it was last asked ({@link CopyRowsSource.told}; NaN: not yet, or it tells none). */
  heard: number;
}

export class HeldListing<S extends AskedSet> {
  /** The rows listed, and those listed for a static shadow map alone. */
  readonly rows: CopyRow[] = [];
  readonly statics: CopyRow[] = [];
  /** Those of sets in the scene that no pass wants now: they keep their places in the culler's table, and draw nothing. */
  readonly resting: CopyRow[] = [];
  /** The sets placed for that map only (not listed: their copies written, no selection). */
  readonly staticSets: S[] = [];
  /** The sets asked and not written since: those with news; {@link all}: every set is to be written, whatever it said. */
  private readonly asked: S[] = [];
  private all = true;
  /** The last frame's listing was the one before it, row for row (their values in the table hold). */
  still = false;
  /** Listings made anew (a share's lists are listed once in each, with the first of its sets). */
  listings = 0;
  private stale = true;
  /** What every set's parameters were last due for ({@link dueFloats}). */
  private readonly floatsFor = { invZoom: Number.NaN, reach: Number.NaN };
  /** What the rows' passes were last asked under, and whose turn it is to be asked all the same. */
  private passes = Number.NaN;
  private turn = 0;

  /** What the listing was made from changed: a set came or went, places were given back, a row's draw is another. */
  drop(): void {
    this.stale = true;
  }

  /**
   * Ask the sets with news what they want this frame; {@link still}: the rows would be the last ones.
   * `passes` moves whenever `firstPass` may answer otherwise (absent: every row is asked every frame): while it stands
   * the rows are asked in turns (their owners {@link drop} the listing when `moved` would say so).
   */
  look(sets: Iterable<S>, firstPass: (o: THREE.Object3D) => boolean, moved: (r: CopyRow) => boolean, passes = Number.NaN): boolean {
    let still = !this.stale;
    // (A frame without a view wrote nothing.)
    if (this.asked.length > 0) this.all = true;
    this.asked.length = 0;
    // Each of them is asked, whatever the others said: asking is what hears that it left the scene.
    for (const set of sets) {
      const { told } = set.src;
      if (told !== undefined && told.news === set.heard) continue;
      set.heard = told?.news ?? Number.NaN;
      this.asked.push(set);
      const asked = ask(set.src);
      if (asked !== set.asked) still = false;
      set.asked = asked;
    }
    const turns = restTurns();
    const every = passes === this.passes ? turns : 1;
    this.passes = passes;
    this.turn = (this.turn + 1) % turns;
    const start = this.turn % every;
    if (still) {
      const { rows, statics } = this;
      for (let i = start; i < rows.length && still; i += every) {
        const r = rows[i]!;
        still = firstPass(r.mesh) === r.firstPass && !moved(r);
      }
      for (let i = start; i < statics.length && still; i += every) {
        const r = statics[i]!;
        still = firstPass(r.mesh) === r.firstPass && !moved(r);
      }
    }
    return (this.still = still);
  }

  /** Those of `sets` whose values may be others than last written: all of a new listing, else the sets asked (of `sets` or not). */
  due(sets: readonly S[]): readonly S[] {
    return this.all ? sets : this.asked;
  }

  /** Those of `sets` whose parameters may be others: all of them once the zoom or the news of how far vertices move (`reachNews`) is another, for it is the same for all. */
  dueFloats(sets: readonly S[], invZoom: number, reach: number): readonly S[] {
    const { floatsFor } = this;
    const everyone = floatsFor.invZoom !== invZoom || floatsFor.reach !== reach;
    floatsFor.invZoom = invZoom;
    floatsFor.reach = reach;
    return everyone ? sets : this.due(sets);
  }

  /** The due ones were written. */
  written(): void {
    this.asked.length = 0;
    this.all = false;
  }

  /** The listing is made anew. */
  begin(): void {
    this.stale = false;
    this.all = true;
    this.rows.length = 0;
    this.statics.length = 0;
    this.resting.length = 0;
    this.staticSets.length = 0;
    this.listings += 1;
  }

  /** The last listing's rows again. */
  repeat(rows: unknown[], extraStaticRows: CopyRow[] | undefined): void {
    const own = this.rows;
    for (let i = 0; i < own.length; i += 1) rows.push(own[i]!);
    if (extraStaticRows !== undefined) {
      const statics = this.statics;
      for (let i = 0; i < statics.length; i += 1) {
        const r = statics[i]!;
        if (r.staticAll) extraStaticRows.push(r);
      }
    }
  }
}
