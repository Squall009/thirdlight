/**
 * What each picture of a split screen draws of a world's near field.
 *
 * The stream holds the ground round every view (stream-reads.ts), and the level choice over it is one. A picture that
 * drew all of it would hold, and draw, the ground round players kilometres away, as often as there are pictures. So
 * each draws its part: what comes within the reach of its own view, as the only view's picture does, and the far
 * field past it. Two players far apart cost the pictures' memory no more than two standing together.
 *
 * A part is a centre and a reach, told in the draws' batches (chunk-batch.ts) when it changes. Where the world runs a
 * part's cover (near-cover.ts) is made by the rule the page takes the part's draws by (drawn-worlds.ts), both
 * {@link inViewPart}: what a picture leaves to its near field is what it draws.
 *
 * - The centre follows its view in steps, so what lies at the edge does not come and go with every pace.
 * - The part of a view that jumped (its player was put elsewhere, or its picture is the next player's) starts small and
 *   grows from its centre outwards, a ring an update: what the other pictures draw there already comes into this one
 *   over several batches, the nearest first.
 * - A world only one view ever looked at has no parts: its picture draws all there is.
 */
import type { Focus, StreamRing } from './stream-ring';

/** Cells a view moves before its part's centre follows it (8 m, as the far selection: far-eye.ts). */
export const PART_STEP_CELLS = 16;
/** Cells a part grows an update until it has its whole reach again. */
export const PART_GROWS_CELLS = 32;
/** The share of its reach a view is past its part's centre when it did not get there step by step. */
const PART_JUMP_SHARE = 1 / 4;

/** What a view draws of the near field: the draws whose square of ground comes within `reach` of its centre. */
export interface ViewPart {
  /** The view's name, as the simulation gives it (`GameView.id`). */
  readonly view: string;
  /** Its centre (cells, x and z). */
  readonly at: readonly [number, number];
  /** How far it draws from there, across (cells). */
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
  /** A part has not its whole reach yet: the next update tells more of it. */
  growing = false;
  /** Several views have looked at the world: each picture draws its part from then on, the last one's too. */
  private split = false;

  /** The views as an update finds them (`ring`: what is loaded round each); whether the pictures are to be told. */
  follow(views: readonly { readonly view: string; readonly at: Focus; readonly ring: StreamRing }[]): boolean {
    const was = this.now;
    this.split ||= views.length > 1;
    const now = views.map((v) => partOf(v.view, v.at, wholeReach(v.ring), was.find((p) => p.view === v.view), this.split));
    this.growing = views.some((v, i) => now[i]!.reach < wholeReach(v.ring));
    if (now.length === was.length && now.every((p, i) => p === was[i])) return false;
    this.now = now;
    return this.split;
  }
}

/** All that is loaded round a view, wherever within a step of its part's centre it is. */
const wholeReach = (ring: StreamRing): number => ring.unloadRadius + PART_STEP_CELLS;

/** A view's part from what it was (undefined: the view is new): `was` itself while nothing changes. `grows`: after a jump, from its centre outwards. */
function partOf(view: string, { x, z }: Focus, whole: number, was: ViewPart | undefined, grows: boolean): ViewPart {
  const here = (reach: number): ViewPart => ({ view, at: [Math.floor(x), Math.floor(z)], reach });
  if (was === undefined) return here(whole);
  const moved = Math.hypot(x - was.at[0], z - was.at[1]);
  if (moved > whole * PART_JUMP_SHARE) return here(grows ? Math.min(whole, PART_GROWS_CELLS) : whole);
  const reach = grows ? Math.min(whole, was.reach + PART_GROWS_CELLS) : whole;
  if (moved >= PART_STEP_CELLS) return here(reach);
  return reach === was.reach ? was : { ...was, reach };
}
