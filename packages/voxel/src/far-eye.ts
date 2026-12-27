/**
 * Where a far field is looked at from and what it selected from there: the
 * eyes (one, or one a picture of a split screen), the near field's load
 * cylinder round each, whether a selection is due, the selection under way
 * and its last result (the nodes wanted, and the nodes made next on the way
 * to them). The far field reads and moves this state; who sets the eyes (the
 * streaming views, a camera) is the host's.
 */
import { FarSelection, type FarDrawn, type FarSelectIndex, type FarSelected, type FarView } from './far-tree';

/** Cells an eye moves before the far selection runs again (8 m): the error a node makes changes by a few per cent over it. */
export const FAR_RESELECT_CELLS = 16;

/**
 * Where the near field draws: the cylinder round the focus it loads (cells: horizontal radius, vertical
 * half-height) and whether it draws a chunk now. A far node it draws every chunk of is hidden under it, so making
 * that node can wait; in a fast flight the near field draws little, and the far field there is all there is.
 */
export interface FarNearRing {
  readonly radius: number;
  readonly height: number;
  drawn(cx: number, cy: number, cz: number): boolean;
}

/** One eye (world cells) and the near field's load cylinder round it (null: none known); nodes wholly inside are made after the rest. */
export interface FarEyeAt {
  readonly at: readonly [number, number, number];
  readonly near: FarNearRing | null;
}

/** Whether a node's box (world cells) lies wholly inside the cylinder round an eye. */
export function insideNearRing(lo: readonly [number, number, number], hi: readonly [number, number, number], [ex, ey, ez]: readonly [number, number, number], r: Pick<FarNearRing, 'radius' | 'height'>): boolean {
  if (lo[1] < ey - r.height || hi[1] > ey + r.height) return false;
  const dx = Math.max(Math.abs(lo[0] - ex), Math.abs(hi[0] - ex));
  const dz = Math.max(Math.abs(lo[2] - ez), Math.abs(hi[2] - ez));
  return dx * dx + dz * dz <= r.radius * r.radius;
}

/** A far field's eyes and its selection's state. */
export class FarEye {
  /** Where the far field is looked at from; one at least. */
  eyes: readonly FarEyeAt[] = [{ at: [0, 0, 0], near: null }];
  /** Whether a selection is due (an eye moved far enough, a setting or the drawn set changed). */
  due = true;
  /** A selection under way (run in steps by the far field) and the ms it took so far. */
  running: { readonly steps: Generator<void, FarSelected, void>; ms: number } | null = null;
  /** The latest selection, by node key: what the far field draws once everything is made. */
  wanted = new Map<string, FarDrawn>();
  /**
   * The nodes made and put in next on the way to {@link wanted}: a wanted node whose drawn stand-in is two or more
   * levels coarser is reached one level at a time (the stand-in's children first, then theirs), so a coarse node
   * gives way within a few jobs instead of waiting for every finer node under it.
   */
  target = new Map<string, FarDrawn>();
  private readonly selection = new FarSelection();
  /** Where the eyes were when the last selection started (null: none yet). */
  private selectedAt: readonly FarEyeAt[] | null = null;

  /** Moves the eyes; true when one came or went, or moved far enough from the last selection's place that a selection is due. */
  move(eyes: readonly FarEyeAt[]): boolean {
    this.eyes = eyes;
    const was = this.selectedAt;
    if (was !== null && was.length === eyes.length && eyes.every(({ at }, i) => Math.hypot(at[0] - was[i]!.at[0], at[1] - was[i]!.at[1], at[2] - was[i]!.at[2]) < FAR_RESELECT_CELLS)) return false;
    this.due = true;
    return true;
  }

  /** The due selection is taken from the eyes where they are now (started by {@link start}, or none when the field is off). */
  take(): void {
    this.due = false;
    this.selectedAt = this.eyes;
  }

  /** Starts a selection of `index` from the eyes; the far field runs its steps. */
  start(index: FarSelectIndex, view: Omit<FarView, 'eyes'>): void {
    this.running = { steps: this.selection.steps(index, { eyes: this.eyes.map((e) => e.at), ...view }), ms: 0 };
  }
}
