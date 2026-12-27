/**
 * Level 0 held back at speed. While a view of the streamer's moves faster than
 * {@link STREAM_DETAIL_SPEED} no streaming level-0 derive goes out for it (and
 * those waiting in the pool are cancelled): what is built is left behind
 * within a second. The levels drawn leave level 0 out round it until the speed
 * has stayed under it for the ring's widening delay (`held`), but derives
 * resume as soon as the view is slow again (`fast` cleared), nearest it first,
 * so a stopped view's ground does not wait for the delay. While one view of
 * several is fast, level 0 goes on round the others alone. Bodies keep their
 * ground at speed through the collision-only derives round them
 * (stream-collision.ts); an edit's rebuilds always go.
 */
import type { Focus } from './stream-ring';

export class StreamDetail {
  /** Near only (fine far bricks past the detail ring): where level 0 may be drawn; null: everywhere. */
  private reach: ((cx: number, cy: number, cz: number) => boolean) | null = null;

  constructor(
    private readonly plan: { readonly views: readonly { readonly at: Focus; readonly detailHeld: boolean; readonly detailFast: boolean }[] },
    /** Whether a chunk column lies where level 0 is drawn round a view (stream-lod.ts `level0Round`). */
    private readonly round: (at: Focus, cx: number, cz: number) => boolean,
  ) {}

  /** Near only (`reach`: where level 0 may be drawn, round the views and foci), or every ring drawn (null). */
  setReach(reach: ((cx: number, cy: number, cz: number) => boolean) | null): void {
    this.reach = reach;
  }

  /** Whether only the level-0 ring is drawn (fine far bricks past it). */
  get nearOnly(): boolean {
    return this.reach !== null;
  }

  /** Whether the levels drawn leave level 0 out for the speed of every view now (set at once, cleared after the delay). */
  get held(): boolean {
    for (const v of this.plan.views) if (!v.detailHeld) return false;
    return true;
  }

  /** Whether level 0 may be drawn at a chunk (near only: within the detail ring's reach of a view or focus; else everywhere). */
  inReach(cx: number, cy: number, cz: number): boolean {
    return this.reach === null || this.reach(cx, cy, cz);
  }

  /** Whether every view is faster than {@link STREAM_DETAIL_SPEED} now. */
  get fast(): boolean {
    for (const v of this.plan.views) if (!v.detailFast) return false;
    return true;
  }

  /** Whether a view is faster than {@link STREAM_DETAIL_SPEED} now. */
  get someFast(): boolean {
    for (const v of this.plan.views) if (v.detailFast) return true;
    return false;
  }

  /** Whether the view at a place in their order is ({@link fast}). */
  fastAt(view: number): boolean {
    return this.plan.views[view]?.detailFast === true;
  }

  /**
   * Whether streaming level-0 derives go out now (for a chunk, when given): not while every view is fast, while one is
   * only round those that are not, and near only not past where level 0 may be drawn (nothing else reads a level-0
   * derive there: a body's ground has its own path).
   */
  deriveNow(cx?: number, cy?: number, cz?: number): boolean {
    if (this.fast) return false;
    if (cx === undefined) return true;
    return (!this.someFast || this.roundSlow(cx, cz!)) && (this.reach === null || this.reach(cx, cy!, cz!));
  }

  private roundSlow(cx: number, cz: number): boolean {
    for (const v of this.plan.views) if (!v.detailFast && this.round(v.at, cx, cz)) return true;
    return false;
  }
}
