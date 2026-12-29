import type { WalkBlockView } from '@thirdlight/voxel';
import type { VolumeBox } from './voxel-light-volume-lamps';
import { VOLUME_BLOCK_BRICKS, volumeBlockBrick, volumeChangedBricks } from './voxel-light-volume-layout';

/**
 * What draw batches ask of the light volume, waiting for its frame slice: a
 * batch shows many chunks and walk blocks at once (a flight's start takes
 * out a whole ring), and finding what changed in each (a grid's cells, a
 * block's bricks) and marking what that reaches is work in proportion to the
 * batch. At the batch only what cannot wait is done (the block's cells as
 * they were, copied before the walk's table changes); the comparison and the
 * marks run in the volume's slice of later frames, so a large batch is
 * spread over frames. Until then the volume is not settled.
 *
 * A thing changed again before it was looked at keeps its first "before":
 * the comparison then finds everything that changed since the volume last
 * saw it.
 */
export class VolumePendingChanges<V> {
  private readonly pending = new Map<string, V>();

  /** `key` changed from `before` (kept if it is already waiting: the older state is what the volume last saw). */
  add(key: string, before: V): void {
    if (!this.pending.has(key)) this.pending.set(key, before);
  }

  get size(): number {
    return this.pending.size;
  }

  has(key: string): boolean {
    return this.pending.has(key);
  }

  /** Changes taken in order while `more()` says so (one at least): each handed to `take` and forgotten. */
  drain(more: () => boolean, take: (key: string, before: V) => void): number {
    let n = 0;
    for (const [key, before] of this.pending) {
      if (n > 0 && !more()) break;
      this.pending.delete(key);
      take(key, before);
      n++;
    }
    return n;
  }

  /** A key no longer of interest (its chunk went). */
  delete(key: string): void {
    this.pending.delete(key);
  }

  clear(): void {
    this.pending.clear();
  }
}

/**
 * A brick as a change's marks read and write it: its updates toward settling, its rays' place in their sequence, and the
 * updates it takes from nothing to count as settled.
 */
export interface VolumeHistoryBrick {
  updates: number;
  samples: number;
  target: number;
}

/**
 * What a change of light does to a brick's history (the volume's sun, sky, lamps and edits): a brick it reaches starts
 * again from nothing, its rays from the start of their sequence, so once settled it holds what a volume started with
 * the light as it is now holds (nothing of a light that went). While changes keep coming (one within `continueFrames`
 * of the last: a blend of looks, a moving lamp, a brush stroke) a brick keeps half its history instead, so the light
 * follows smoothly, and starts from nothing once the changes have stopped for as long.
 *
 * A brick may be given fewer updates to settle from nothing (`target`): one past a changed lamp's reach only saw the
 * lamp's bounce, and its first update replaces what it held (nothing of the old bounce is left), so it needs fewer
 * updates than a brick the lamp lit to count as settled; the refining goes on converging it after.
 */
export class VolumeHistory<B extends VolumeHistoryBrick> {
  private lastChange = -Infinity;
  /** Bricks to start from nothing once the changes stop, with the updates each then takes to settle. */
  private readonly later = new Map<B, number>();

  constructor(
    /** Updates a brick takes from nothing to settle. */
    readonly settle: number,
    private readonly continueFrames: number,
    /** A brick marked: it is stale (to be updated). */
    private readonly stale: (b: B) => void,
  ) {}

  /** A change at `frame`: whether it continues the one before. */
  change(frame: number): boolean {
    const continuing = frame - this.lastChange <= this.continueFrames;
    this.lastChange = frame;
    return continuing;
  }

  /** A brick from nothing (`target`: the updates it takes to settle; absent: the settle count). */
  restart(b: B, target = this.settle): void {
    b.updates = 0;
    b.samples = 0;
    b.target = Math.max(1, Math.min(target, this.settle));
    this.later.delete(b);
    this.stale(b);
  }

  /**
   * A brick a change reaches (`continuing`: what {@link change} said). `later`: once changes stop it starts from nothing
   * (a light's change); false for the world's own changes (blocks arriving as the world streams in, a brush stroke),
   * where the bricks beside each change start from nothing anyway and starting the rest again would double the work
   * of every arrival.
   */
  marked(b: B, continuing: boolean, later = true, target = this.settle): void {
    if (!continuing) {
      this.restart(b, target);
      return;
    }
    b.updates = Math.min(b.updates, this.settle >> 1);
    b.target = this.settle;
    // A brick waiting already keeps the larger of its two targets (the nearer change's).
    if (later) this.later.set(b, Math.max(target, this.later.get(b) ?? 0));
    this.stale(b);
  }

  /** Each frame: bricks that kept history through continuing changes start from nothing once the changes stopped. */
  frame(frame: number): void {
    if (this.later.size === 0 || frame - this.lastChange <= this.continueFrames) return;
    for (const [b, target] of [...this.later]) this.restart(b, target);
  }

  /** A brick gone (out of the window). */
  forget(b: B): void {
    this.later.delete(b);
  }

  /** Bricks waiting to start again once the changes stop. */
  get waiting(): number {
    return this.later.size;
  }
}

/**
 * What a walk block's change at block (bx, by, bz) does to the light volume: its bricks whose cells changed (the block
 * and those beside it are looked at again: their bricks kept or dropped), and the box of them (level-0 bricks, lo … hi)
 * from which what a ray can reach starts again: only for a block the volume had and still has (an edit, a stamp). A
 * block arriving where none was held or leaving (the world streaming in or out; a near node split into level-0 chunks
 * and merged again each time a moving eye crosses the ring's step) is the same world at another resolution: its own
 * bricks start from nothing or go, and the light round it, lit against the coarser blocks the rays read where level 0
 * is not held, stays and is refined on. Marking round each such step kept bricks stale under an orbiting eye
 * whenever a node flipped faster than the update drained them, so the volume never counted as settled.
 */
export function volumeWalkChange(before: WalkBlockView | null, after: WalkBlockView | null, block: readonly number[], arrivals = false): { changed: number[]; box: [number[], number[]] | null } {
  const changed = volumeChangedBricks(before, after);
  if (changed.length === 0 || (!arrivals && (before === null || after === null))) return { changed, box: null };
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const bi of changed) {
    const l = volumeBlockBrick(bi);
    for (let a = 0; a < 3; a++) {
      const v = block[a]! * VOLUME_BLOCK_BRICKS + l[a]!;
      if (v < lo[a]!) lo[a] = v;
      if (v > hi[a]!) hi[a] = v;
    }
  }
  return { changed, box: [lo, hi] };
}

/** Places where blocks changed are told of to what sees them from farther off this often (ms), a shot's worth at a time. */
const EDITS_TOLD_MS = 1000;
/** Level-0 bricks of one place that are more than a shot's: a blast, a wall gone. What sees it from farther off is told at once. */
const EDIT_LARGE_BRICKS = 12;
/** So long after an edit (ms) the next is likely: a wall that is shot at, a brush stroke. */
const EDITS_LAST_MS = 2000;

/** Bricks in a box (its ends inclusive). */
const boxBricks = ([lo, hi]: VolumeBox): number => (hi[0]! - lo[0]! + 1) * (hi[1]! - lo[1]! + 1) * (hi[2]! - lo[2]! + 1);

/**
 * The world's edits, as the light volume tells its bricks of them. Those beside an edit start from nothing as it comes.
 * What is farther off sees little of it, keeps the more of its light, and is refined on from there: every brick within
 * the rays' reach. A wall that is shot at changes ten times a second, and told of each hit they were never done: the
 * graphics card worked on the light of a whole street for as long as a fight went on. So they are told of small edits
 * together, once a second and each place once; and until some seconds after the last edit they are refined to half their
 * history only, as the next one takes the rest.
 */
export class VolumeEdits {
  private readonly places = new Map<string, VolumeBox>();
  /** One of the places changed by more than a shot. */
  private large = false;
  private toldAt = -Infinity;
  private lastAt = -Infinity;
  /** Blocks change these seconds. */
  going = false;

  /** Blocks changed in the level-0 bricks of `boxes` (lo … hi inclusive each). */
  add(boxes: readonly VolumeBox[], now: number): void {
    if (boxes.length === 0) return;
    for (const box of boxes) {
      this.places.set(box.join(), box);
      this.large ||= boxBricks(box) >= EDIT_LARGE_BRICKS;
    }
    this.lastAt = now;
    this.going = true;
  }

  /** The places to tell of now (none: nothing changed, or little and too soon after the last). */
  take(now: number): readonly VolumeBox[] {
    if (this.places.size === 0 || (!this.large && now - this.toldAt < EDITS_TOLD_MS)) return [];
    const told = [...this.places.values()];
    this.clear();
    this.toldAt = now;
    return told;
  }

  /** Whether they ended since this was last asked (once each time they did). */
  ended(now: number): boolean {
    if (!this.going || now - this.lastAt < EDITS_LAST_MS) return false;
    this.going = false;
    return true;
  }

  /** Nothing is told of the places that are not told of yet. */
  clear(): void {
    this.places.clear();
    this.large = false;
  }
}
