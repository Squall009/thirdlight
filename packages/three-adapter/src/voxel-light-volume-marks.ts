import { VolumeEdits, VolumeHistory, type VolumeHistoryBrick } from './voxel-light-volume-changes';
import type { VolumeBox } from './voxel-light-volume-lamps';
import { VOLUME_BRICK_M, VOLUME_LEVELS, volumeBesideKeys, volumeMarkBoxes, type VolumeMarkable } from './voxel-light-volume-layout';
import type { VolumeSettings } from './voxel-light-volume-settings';

/** What the marks reach and write. */
export interface VolumeMarksOf<B> {
  /** The kept bricks by `volumeBrickKey`. */
  readonly bricks: ReadonlyMap<number, B>;
  readonly settings: () => VolumeSettings;
  /** A brick is to be updated until it has settled. */
  readonly stale: (b: B) => void;
  /** Settled bricks are short of their history. */
  readonly refine: () => void;
}

/**
 * What a change does to the light volume's bricks (voxel-light-volume.ts): light that changed starts those its rays
 * reach again, or leaves them half their history while it goes on changing ({@link VolumeHistory}); blocks that changed
 * start those beside them again and take from the ones farther off what they see of it ({@link VolumeEdits}).
 */
export class VolumeMarks<B extends VolumeHistoryBrick & VolumeMarkable> {
  readonly history: VolumeHistory<B>;
  private readonly edits = new VolumeEdits();
  /** Changes marked (diagnostics). */
  count = 0;

  constructor(private readonly of: VolumeMarksOf<B>, settle: number, continueFrames: number) {
    this.history = new VolumeHistory(settle, continueFrames, of.stale);
  }

  /** Bricks of each level the rays reach, in the level's own. */
  private reach(): number[] {
    const { rayReachM } = this.of.settings();
    return Array.from({ length: VOLUME_LEVELS }, (_, l) => Math.ceil(rayReachM / (VOLUME_BRICK_M * (1 << l))));
  }

  /**
   * Light changed at the level-0 bricks lo … hi of each box, at `frame`: bricks a ray from which can reach any of them
   * are stale (those near a box from nothing, the rest by the history rule), in one pass over the kept bricks, the same
   * as marking them one after another (`volumeMarkBoxes`). A coarse brick is measured in its own bricks (the box's bricks
   * of that level; near: the next brick).
   * `later`: bricks that kept history while the change continued start from nothing once it stops.
   * `outer`: the updates a brick past the boxes' near bricks takes to settle from nothing (a changed lamp's reach: the
   * bricks beyond it only saw its bounce; absent: the settle count).
   */
  light(frame: number, list: readonly VolumeBox[], how: { later?: boolean; outer?: number } = {}): void {
    if (list.length === 0) return;
    this.count += list.length;
    const continuing = this.history.change(frame);
    for (const b of volumeMarkBoxes(this.of.bricks.values(), list, this.reach(), this.history.settle)) {
      if (b.updates === 0) this.history.restart(b);
      else this.history.marked(b, continuing, how.later === true, how.outer);
    }
  }

  /** Every kept brick is stale (`full`: from nothing; else as light that changed for all of them: the sun, the sky). */
  all(frame: number, full: boolean): void {
    this.count++;
    const continuing = full ? false : this.history.change(frame);
    for (const b of this.of.bricks.values()) {
      if (full) this.history.restart(b);
      else this.history.marked(b, continuing);
    }
  }

  /**
   * The world's blocks changed in the level-0 bricks lo … hi of each box, or what they bounce did, at `now`. Those beside
   * a box start from nothing whatever comes after (their cells may have turned solid or open); what sees it from farther
   * off is told of it with the edits round it.
   */
  edited(list: readonly VolumeBox[], now: number): void {
    this.count += list.length;
    for (const [lo, hi] of list) for (const key of volumeBesideKeys(lo, hi)) {
      const b = this.of.bricks.get(key);
      if (b !== undefined) this.history.restart(b);
    }
    this.edits.add(list, now);
  }

  /**
   * Each frame: what waited for a change to end is done, and what sees the places edited from farther off is told of
   * them: it keeps the more of its history the less it sees of them and is refined on, stale only with next to none left.
   */
  frame(frame: number, now: number): void {
    const told = this.edits.take(now);
    if (told.length > 0) {
      for (const b of volumeMarkBoxes(this.of.bricks.values(), told, this.reach(), this.history.settle, this.of.settings().historyUpdates)) {
        b.target = this.history.settle;
        this.of.stale(b);
      }
    }
    // (Those not stale have history to make up all the same; and once the edits are over all of it.)
    if (told.length > 0 || this.edits.ended(now)) this.of.refine();
    this.history.frame(frame);
  }

  /** Updates a settled brick is refined to now: its whole history, or half while blocks change (the next edit takes back what goes past it). */
  get refinedTo(): number {
    const { historyUpdates } = this.of.settings();
    return this.edits.going ? historyUpdates >> 1 : historyUpdates;
  }

  /** Blocks change these seconds: the light is not refined to its end. */
  get editing(): boolean {
    return this.edits.going;
  }

  /** Nothing waits any more (the volume goes). */
  clear(): void {
    this.edits.clear();
  }
}
