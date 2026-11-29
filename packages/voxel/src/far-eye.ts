/**
 * Where a far field is looked at from and what it selected from there: the
 * eye, the near field's load cylinder round it, whether a selection is due,
 * the selection under way and its last result (the nodes wanted, and the
 * nodes made next on the way to them). The far field reads and moves this
 * state; who sets the eye (the streaming focus, a camera) is the host's.
 */
import { FarSelection, type FarDrawn, type FarSelectIndex, type FarSelected, type FarView } from './far-tree';

/** Cells the eye moves before the far selection runs again (8 m): the error a node makes changes by a few per cent over it. */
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

/** A far field's eye and its selection's state. */
export class FarEye {
  /** Where the far field is looked at from (world cells). */
  eye: [number, number, number] = [0, 0, 0];
  /** The near field's load cylinder (null: none known); nodes wholly inside it are made after the rest. */
  near: FarNearRing | null = null;
  /** Whether a selection is due (the eye moved far enough, a setting or the drawn set changed). */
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
  /** Where the eye was when the last selection started (null: none yet). */
  private selectedAt: [number, number, number] | null = null;

  /** Moves the eye; true when it moved far enough from the last selection's place that a selection is due. */
  move(x: number, y: number, z: number, near: FarNearRing | null): boolean {
    this.eye = [x, y, z];
    this.near = near;
    const at = this.selectedAt;
    if (at !== null && Math.hypot(x - at[0], y - at[1], z - at[2]) < FAR_RESELECT_CELLS) return false;
    this.due = true;
    return true;
  }

  /** The due selection is taken from the eye where it is now (started by {@link start}, or none when the field is off). */
  take(): void {
    this.due = false;
    this.selectedAt = [...this.eye];
  }

  /** Starts a selection of `index` from the eye; the far field runs its steps. */
  start(index: FarSelectIndex, view: Omit<FarView, 'eye'>): void {
    this.running = { steps: this.selection.steps(index, { eye: this.eye, ...view }), ms: 0 };
  }
}
