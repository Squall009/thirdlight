/**
 * What each picture of a split screen shows of a world's near field.
 *
 * The stream holds the ground round every view (stream-reads.ts), the level choice over it is one, and a page draws it
 * once for all its pictures. A picture that showed all of it would show the ground round players kilometres away: past
 * the reach of its lens, and as a patch of other ground in the distance that goes along with them. So each shows its
 * part: what comes within the reach of its own view, as the only view's picture does, and the far field past it.
 *
 * A part is a centre and a reach, told in the draws' batches (chunk-batch.ts) when it changes. Where the world runs a
 * part's cover (near-cover.ts) is made by the rule the page takes the part's draws by, both {@link inViewPart}: what a
 * picture leaves to its near field is what it shows of it.
 *
 * - The centre follows its view in steps, so what lies at the edge does not come and go with every pace.
 * - A world only one view ever looked at has no parts: its picture shows all there is.
 */
import type { Focus, StreamRing } from './stream-ring';

/** Cells a view moves before its part's centre follows it (8 m, as the far selection: far-eye.ts). */
export const PART_STEP_CELLS = 16;

/** What a view shows of the near field: the draws whose square of ground comes within `reach` of its centre. */
export interface ViewPart {
  /** The view's name, as the simulation gives it (`GameView.id`). */
  readonly view: string;
  /** Its centre (cells, x and z). */
  readonly at: readonly [number, number];
  /** How far it shows from there, across (cells). */
  readonly reach: number;
}

/** Whether a square of ground (its low corner and its side, cells) is in a part (null: everything is). */
export function inViewPart(part: ViewPart | null, x: number, z: number, side: number): boolean {
  if (part === null) return true;
  const dx = Math.max(0, x - part.at[0], part.at[0] - x - side);
  const dz = Math.max(0, z - part.at[1], part.at[1] - z - side);
  return dx * dx + dz * dz <= part.reach * part.reach;
}

/** Each view's part, as the views move. */
export class ViewParts {
  /** The parts now, in the views' order. */
  now: readonly ViewPart[] = [];
  /** Several views have looked at the world: each picture shows its part from then on, the last one's too. */
  private split = false;

  /** The views as an update finds them (`ring`: what is loaded round each); whether the pictures are to be told. */
  follow(views: readonly { readonly view: string; readonly at: Focus; readonly ring: StreamRing }[]): boolean {
    const was = this.now;
    this.split ||= views.length > 1;
    const now = views.map((v) => partOf(v.view, v.at, wholeReach(v.ring), was.find((p) => p.view === v.view)));
    if (now.length === was.length && now.every((p, i) => p === was[i])) return false;
    this.now = now;
    return this.split;
  }
}

/** All that is loaded round a view, wherever within a step of its part's centre it is. */
const wholeReach = (ring: StreamRing): number => ring.unloadRadius + PART_STEP_CELLS;

/** A view's part from what it was (undefined: the view is new): `was` itself while nothing changes. */
function partOf(view: string, { x, z }: Focus, reach: number, was: ViewPart | undefined): ViewPart {
  if (was === undefined || Math.hypot(x - was.at[0], z - was.at[1]) >= PART_STEP_CELLS) return { view, at: [Math.floor(x), Math.floor(z)], reach };
  return reach === was.reach ? was : { ...was, reach };
}
