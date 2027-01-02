/**
 * The voxel material pool's write queue: the decoded levels waiting to be
 * written into their slots, and the order and amount a frame writes. Kept
 * apart from the pool (voxel-material-pool.ts), which decides what is loaded
 * where; this decides how the loads' bytes land on frames.
 *
 * One queue across the pool's arrays, ordered by class then need: every
 * level of {@link VOXEL_TAIL_EDGE} texels or less (a set's tail) before any
 * larger level of any set, so the whole world draws at once, blurred, before
 * any set sharpens; then the quarter albedo slots' larger levels (every
 * texture's base) before any level of a full slot; within a class the nearest first, by the place of the use
 * the residency ranked the texture by, round the eye (a focus queue, its
 * rings re-placed as the eye moves). A slot's levels are queued smallest
 * first and keep that order (the same place, then the order added), so a
 * slot's levels from its limit down stay whole.
 *
 * A frame writes up to its bytes, a level in row bands (whole block rows) when
 * the level is larger than what is left of the frame: at least one band a
 * frame, so a 16 MiB level is spread over frames instead of landing on one.
 * A level begun is finished before another is taken. A level whose slot is
 * past its array waits for the array's grow; a tail waiting so holds every
 * larger level back with it. The slot's detail limit
 * moves only with the level's last band (the pool's), so nothing samples a
 * half-written level.
 *
 * The bytes pushed are the queue's: once written, or dropped, they are given
 * back at once. A slot's levels are 22 MiB that nobody reads again, and a
 * walk through a town brings hundreds of slots.
 */
import { FocusQueue, giveBack } from '@thirdlight/shared';
import type { VoxelArrayId } from './voxel-surface-sets';

/** Texels a side of the largest level counted as a set's tail (written for every set before any larger level). */
export const VOXEL_TAIL_EDGE = 128;
/** Metres a ring of the need order spans (writes within one ring go nearest first). */
const NEED_RING_METRES = 16;
/**
 * Where the larger levels lie on the queue's class axis: past any distance a ring of the tail reaches; the quarter
 * class's first (every texture's base), then the full class's.
 */
const QUARTER_CLASS_AT = 1e7;
const LARGER_CLASS_AT = 2e7;

/** A level waiting to be written into a slot of a map. */
export interface MaterialWrite {
  /** The pool array it lands in: a map's full slots, or the albedo's quarter ones. */
  readonly map: VoxelArrayId;
  readonly key: number;
  readonly slot: number;
  /** The load it belongs to (a write of a load let go is dropped). */
  readonly ask: number;
  readonly level: number;
  /** The level's edge (texels): its class. */
  readonly edge: number;
  /** The level's block rows and the bytes of one (the data is the rows in order, whole blocks; the queue's from here on). */
  readonly rows: number;
  readonly rowBytes: number;
  readonly data: Uint8Array;
  /** Where its texture's nearest use lies (metres): its need. */
  readonly place: readonly number[];
}

/** What writing a band did: its bytes, or why nothing was written (its load let go; its slot not in the array yet). */
export type BandResult = number | 'stale' | 'blocked';

export class MaterialWrites {
  private readonly queue = new FocusQueue<MaterialWrite>((w) => [w.place[0] ?? 0, w.place[1] ?? 0, w.place[2] ?? 0, w.edge <= VOXEL_TAIL_EDGE ? 0 : w.map === 'quarter' ? QUARTER_CLASS_AT : LARGER_CLASS_AT], NEED_RING_METRES);
  /** The level being written in bands, and its next row. */
  private current: { readonly w: MaterialWrite; row: number } | null = null;
  /** How many of the waiting writes read from each piece of memory: levels decoded together may lie in one. */
  private readonly readers = new Map<ArrayBufferLike, number>();
  /** Bands written since the queue was made (a whole level in one frame is one band). */
  bands = 0;
  private queuedBytes = 0;

  constructor() {
    this.queue.setFocus([0, 0, 0, 0]);
  }

  /** Total bytes of decoded level data currently waiting in the queue (including any in-progress level). */
  get bytes(): number {
    return this.queuedBytes;
  }

  /** Writes waiting, every map (a level begun counted). */
  get size(): number {
    return this.queue.size + (this.current === null ? 0 : 1);
  }

  /** The eye (metres): the need order's focus. */
  focus(eye: readonly number[]): void {
    this.queue.setFocus([eye[0] ?? 0, eye[1] ?? 0, eye[2] ?? 0, 0]);
  }

  push(w: MaterialWrite): void {
    this.queue.add(w);
    this.queuedBytes += w.data.byteLength;
    const { buffer } = w.data;
    this.readers.set(buffer, (this.readers.get(buffer) ?? 0) + 1);
  }

  /** `w` waits no more. */
  private ended(w: MaterialWrite): void {
    this.queuedBytes -= w.data.byteLength;
    const { buffer } = w.data;
    const left = (this.readers.get(buffer) ?? 0) - 1;
    if (left > 0) {
      this.readers.set(buffer, left);
      return;
    }
    this.readers.delete(buffer);
    giveBack(buffer);
  }

  /** A slot let go: its waiting writes dropped. */
  dropSlot(map: VoxelArrayId, slot: number): void {
    this.drop((w) => w.map === map && w.slot === slot);
  }

  /** Every write of a map dropped (its array made again or let go). */
  clear(map: VoxelArrayId): void {
    this.drop((w) => w.map === map);
  }

  private drop(match: (w: MaterialWrite) => boolean): void {
    for (const w of [...this.queue.items()]) {
      if (!match(w)) continue;
      this.queue.delete(w);
      this.ended(w);
    }
    if (this.current === null || !match(this.current.w)) return;
    this.ended(this.current.w);
    this.current = null;
  }

  /**
   * Queued levels written within the frame's bytes, in bands, at least one band: `write(w, row, rows)` writes rows
   * `row..row + rows − 1` of `w` and returns their bytes, or why nothing was written (a blocked write waits for a
   * later frame at its place in the order). The bytes written.
   */
  drain(budget: number, write: (w: MaterialWrite, row: number, rows: number) => BandResult): number {
    let spent = 0;
    const blocked: MaterialWrite[] = [];
    // The slot's other levels wait with a deferred write, smallest first, so they keep their order when they come back.
    const defer = (w: MaterialWrite): void => {
      const same = [w, ...[...this.queue.items()].filter((o) => o.map === w.map && o.slot === w.slot)];
      for (const o of same) this.queue.delete(o);
      blocked.push(...same.sort((a, b) => b.level - a.level));
    };
    let tailsWait = false;
    while (spent === 0 || spent < budget) {
      let c = this.current;
      if (c === null) {
        const w = this.queue.take();
        if (w === undefined) break;
        // A tail blocked (its slot waits for a grow) holds every larger level back: the queue holds no tail past here.
        if (tailsWait && w.edge > VOXEL_TAIL_EDGE) {
          defer(w);
          break;
        }
        c = { w, row: 0 };
      }
      const room = Math.floor((budget - spent) / c.w.rowBytes);
      const rows = Math.min(c.w.rows - c.row, spent === 0 ? Math.max(1, room) : room);
      // Nothing more fits this frame: the level (begun or not) is the first written next frame.
      if (rows <= 0) {
        this.current = c;
        break;
      }
      const r = write(c.w, c.row, rows);
      this.current = null;
      if (r === 'blocked') {
        // A level begun keeps its rows (its slot was in the array then): it is the first tried next frame.
        if (c.row > 0) {
          this.current = c;
          break;
        }
        if (c.w.edge <= VOXEL_TAIL_EDGE) tailsWait = true;
        defer(c.w);
        continue;
      }
      if (r === 'stale') {
        this.ended(c.w);
        continue;
      }
      spent += r;
      this.bands++;
      c.row += rows;
      if (c.row < c.w.rows) this.current = c;
      else this.ended(c.w);
    }
    for (const w of blocked) this.queue.add(w);
    return spent;
  }
}
