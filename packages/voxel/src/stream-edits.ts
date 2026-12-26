/**
 * A streamer's edits on their way to the derives: an edit writes its cells
 * at once (every read sees them), and what they feed is asked for here, by
 * three rules.
 *
 * - **A task's edits are asked for together**: once the task that made them
 *   is over, or at the streamer's next update if that comes first. Ten hits
 *   of one step on one wall derive its sections once, not ten times.
 * - **Work on its way is let finish.** An edit reaching a section, or a
 *   drawn coarser node, whose new result an earlier edit still waits for
 *   waits for that edit's swap. Marked stale at once, it would throw away
 *   the results on their way and hold the earlier edit back for new ones, so
 *   digging without a pause would show nothing until it stopped. This way
 *   each swap lands, and what was dug meanwhile goes together in the next.
 * - **No swap shows part of an edit.** A section's result shows every change
 *   in its reach that was written before its job was sent. So an edit
 *   sharing a section with one that waits waits too; what an update's time
 *   left unsent of an earlier edit goes out before the next one writes there;
 *   and an edit that waits goes along when a section it reaches is about to
 *   be sent for anything else (a chunk landed beside it).
 */
import type { ChunkCoord, ChunkGrid } from './coords';
import type { DirtyTracker } from './dirty-tracker';
import type { FarField } from './far-field';
import { ALL_DERIVED_PARTS, DERIVED_PART } from './record';
import type { StreamMips } from './stream-mips';
import { geometryParts, type SectionDerives, type SectionReach } from './stream-sections';
import { jobRef } from './stream-source';
import { emptyBox, growBox, type CellBox } from './stroke';
import type { VoxelOverlay } from './voxel-overlay';

/** Whether a change of `parts` feeds the coarser levels and the fine far bricks: they draw no liquid and no gas, and read both as air. */
export const feedsLevels = (parts: number): boolean => geometryParts(parts) || (parts & DERIVED_PART.shader) !== 0;

/** What the edits need of their streamer. */
export interface StreamEditsHost {
  readonly grid: ChunkGrid;
  readonly gridId: number;
  readonly tracker: DirtyTracker;
  readonly overlay: VoxelOverlay;
  readonly derives: SectionDerives | null;
  readonly mips: StreamMips | null;
  readonly far: FarField | null;
  /** An edit's cells were written: the overlay's bytes are counted again, and the next update has something to do. */
  wrote(): void;
}

/** An edit whose cells are written and whose rebuilds are not asked for yet. */
interface WaitingEdit {
  readonly chunks: readonly ChunkCoord[];
  readonly box: CellBox;
  readonly parts: number;
  readonly group: number;
}

export class StreamEdits {
  private waiting: WaitingEdit[] = [];
  /** The task's edits are asked for when it ends. */
  private asked = false;

  constructor(private readonly host: StreamEditsHost) {}

  /** Whether an edit waits to be asked for. */
  get pending(): boolean {
    return this.waiting.length > 0;
  }

  /** An edit is about to write inside `box`: what an earlier edit still has to send there goes out first, with the cells as they are. */
  before(box: CellBox): void {
    this.host.derives?.requestNear(box);
  }

  /**
   * An edit changed `chunks` in the overlay, within `box`, feeding `parts`:
   * jobs reading them are stale (they do not become dirty, the base is
   * unchanged), and what it feeds is asked for by the rules above, in the
   * group returned (0: the streamer derives nothing). Only the shader data
   * of the sections within its border of `box` when only material or wetness
   * changed (and the sections holding `box` whole when the paint moved cells
   * to another kit's pieces), else every section within R of `box`.
   */
  changed(chunks: readonly ChunkCoord[], box: CellBox, parts: number): number {
    const { derives, tracker } = this.host;
    for (const c of chunks) tracker.invalidated(jobRef(this.host, c));
    this.host.wrote();
    if (derives === null) return 0;
    const group = derives.newGroup();
    if (chunks.length === 0) {
      derives.settleGroup(group);
      return group;
    }
    this.waiting.push({ chunks, box, parts, group });
    if (!this.asked) {
      this.asked = true;
      queueMicrotask(() => {
        if (this.asked) this.send();
      });
    }
    return group;
  }

  /** Asks for every edit that need not wait; returns the main-thread ms it took. */
  send(): number {
    this.asked = false;
    if (this.waiting.length === 0) return 0;
    const t0 = performance.now();
    const held = this.sharing((r) => r.busy);
    const go = this.waiting.filter((_, i) => !held.has(i));
    if (go.length > 0) {
      this.waiting = this.waiting.filter((_, i) => held.has(i));
      for (const e of go) this.mark(e);
      this.ask(go.map((e) => e.group));
    }
    return performance.now() - t0;
  }

  /** Sections are about to be sent: an edit that waits and reaches one of them goes with it, for its job reads the edit's cells too. */
  follow(): void {
    if (this.waiting.length === 0) return;
    const due = this.sharing((r) => r.due);
    if (due.size === 0) return;
    const go = this.waiting.filter((_, i) => due.has(i));
    this.waiting = this.waiting.filter((_, i) => !due.has(i));
    for (const e of go) this.mark(e);
  }

  /** Rebuilds, in `group`, what lies round the cells a resident chunk overrides (bounded by them, as for an edit): the overlay is cleared, or a save went in. */
  overrides(c: ChunkCoord, group: number): void {
    const { overlay, tracker, grid: g } = this.host;
    const o = overlay.chunkOverrides(c.cx, c.cy, c.cz);
    if (o === null) return;
    tracker.invalidated(jobRef(this.host, c));
    const s = g.shift;
    const box = emptyBox();
    for (let k = 0; k < o.count; k++) {
      const i = o.cells[k]!;
      growBox(box, (c.cx << s) | (i >>> (s << 1)), (c.cy << s) | (i & g.mask), (c.cz << s) | ((i >>> s) & g.mask));
    }
    this.mark({ chunks: [c], box, parts: ALL_DERIVED_PARTS, group });
  }

  /** Sends the edit jobs now wanted, the drawn nodes' rebuilds with them; a group with nothing to derive swaps. */
  ask(groups: readonly number[]): void {
    const { derives, mips } = this.host;
    if (derives === null) return;
    derives.request(0, true);
    // The drawn nodes an edit changed swap with it: their rebuilds go out now, in the edit lane.
    mips?.advanceEdits();
    for (const g of groups) derives.settleGroup(g);
  }

  /** What an edit feeds is stale, in its group. */
  private mark(e: WaitingEdit): void {
    const { derives, mips, far } = this.host;
    derives?.invalidate(e.box, 'edit', e.parts, e.group);
    if (!feedsLevels(e.parts)) return;
    mips?.changed(e.chunks, e.box, e.group);
    far?.fineNodes.changed(e.chunks, true);
  }

  /** The waiting edits (by place) `picked` says so of, and every other that shares a section with one of those. */
  private sharing(picked: (r: SectionReach) => boolean): ReadonlySet<number> {
    const reach = this.waiting.map((e) => this.reach(e));
    const out = new Set<number>();
    reach.forEach((r, i) => picked(r) && out.add(i));
    if (out.size === 0 || out.size === reach.length) return out;
    const bySection = new Map<number, number[]>();
    reach.forEach((r, i) => {
      for (const k of r.sections) {
        const list = bySection.get(k);
        if (list === undefined) bySection.set(k, [i]);
        else list.push(i);
      }
    });
    // A set hands out what is added to it while it is walked: each edit found brings those it shares a section with.
    for (const i of out) {
      for (const k of reach[i]!.sections) {
        for (const j of bySection.get(k) ?? []) out.add(j);
        bySection.delete(k);
      }
    }
    return out;
  }

  /** The sections an edit reaches; busy too when a drawn node it reaches waits for an earlier one. */
  private reach(e: WaitingEdit): SectionReach {
    const { derives, mips } = this.host;
    const r = derives!.reach(e.box, e.parts);
    return !r.busy && feedsLevels(e.parts) && mips?.awaits(e.box) === true ? { ...r, busy: true } : r;
  }
}
