/**
 * A cover rule's points written out as rows of the culled-instance table (`cover-rows.ts` has the rule's set there).
 *
 * A point's 16 bytes become a copy's 16 floats on the page, and the sets of a zone, tens of thousands of points, come
 * at once. So a frame writes out as many blocks of points as its slice has time for ({@link CoverRowSlice}) and the
 * rest wait for the next frames: a block that waits holds no copies meanwhile, or its chunk's points as they were
 * before they were made again. The table looks at the first {@link CoverRowWriter.used} places only, so what lies past
 * them is neither written nor sent.
 *
 * The writer knows which points each block of its places holds. When the rule's places are others (the point atlas
 * grew or was packed down), what the last ones hold is copied over block by block and nothing is written out again.
 */
import { frameArbiter } from '@thirdlight/shared';
import { CoverCopyReader, type CoverPointSet, type ScatterRule } from '@thirdlight/project-model';

import { COPY_ROW_FLOATS } from './copy-rows-rule';
import { COVER_POINT_BLOCK, type CoverPointAtlas } from './cover-points-gpu';

/** What a frame gives to writing points out. */
export interface CoverRowSlice {
  /** Whether it has time for one more block now. */
  more(): boolean;
  /** Nothing more is written now. */
  done(): void;
}

/** A frame's slice for the points of all rules of a path: the arbiter's `voxelCover`, asked for once a frame, when the first block is written. */
export class CoverFrameSlice implements CoverRowSlice {
  /** Milliseconds left of it (null: not asked for in this frame yet), and when the writing going on began. */
  private left: number | null = null;
  private began: number | null = null;

  /** A frame begins. */
  frame(): void {
    this.left = null;
  }

  more(): boolean {
    this.left ??= frameArbiter.grant('voxelCover');
    const now = performance.now();
    this.began ??= now;
    return now - this.began < this.left;
  }

  done(): void {
    if (this.began === null) return;
    const took = performance.now() - this.began;
    this.began = null;
    this.left = (this.left ?? 0) - took;
    frameArbiter.took('voxelCover', took);
  }
}

const BLOCK_FLOATS = COVER_POINT_BLOCK * COPY_ROW_FLOATS;

/** A block of copies of no size: the table's pass never keeps one. */
const NO_COPIES = new Float32Array(BLOCK_FLOATS);
for (let o = 0; o < BLOCK_FLOATS; o += COPY_ROW_FLOATS) NO_COPIES[o + 7] = NO_COPIES[o + 15] = 1;

/** Where a write goes: the table's copies, the first of the rule's places among them, and what was written ([start, end) pairs of copies). */
interface Written {
  readonly target: Float32Array;
  readonly at: number;
  readonly ranges: number[];
}

const sameChunk = (a: CoverPointSet, b: CoverPointSet): boolean => a.x0 === b.x0 && a.z0 === b.z0;

export class CoverRowWriter {
  /** Per block of the places: the set whose points it holds (null: no copies; undefined: not the rule's to know) and the first of them. */
  private sets: (CoverPointSet | null | undefined)[] = [];
  private firsts = new Int32Array(0);
  /** Blocks in use: from the first on, each holding points or no copies. */
  private blocks = 0;
  /** Blocks of points that wait to be written out. */
  waiting = 0;
  private readonly reader: CoverCopyReader;

  constructor(
    private readonly atlas: CoverPointAtlas,
    private readonly rule: Pick<ScatterRule, 'align' | 'yaw' | 'scale' | 'sink' | 'hang'>,
    private readonly slice: CoverRowSlice,
  ) {
    this.reader = new CoverCopyReader(rule);
  }

  /** Places from the first on that the table looks at. */
  get used(): number {
    return this.blocks * COVER_POINT_BLOCK;
  }

  /**
   * Bring the rule's places, from copy `at` of `target` on, up to the atlas's points as far as the frame has time.
   * `anew`: they hold nothing of the rule yet; `before`: the copy its last places begin at, still as this left them
   * (absent: they are gone). Returns what was written as [start, end) pairs of copies past `at`.
   */
  write(target: Float32Array, at: number, anew: boolean, before?: number): readonly number[] {
    const { atlas } = this;
    const out: Written = { target, at, ranges: [] };
    if (anew) this.move(out, before);
    const end = atlas.usedEnd;
    let inUse = Math.min(this.blocks, end);
    let time = true;
    this.waiting = 0;
    for (let b = 0; b < end; b += 1) {
      const set = atlas.owners[b]?.set ?? null;
      const first = set === null ? 0 : atlas.firsts[b]!;
      const right = this.sets[b] === set && this.firsts[b] === first;
      // Past a block not in use yet nothing is: written once that one is.
      if (b > inUse) {
        if (!right && set !== null) this.waiting += 1;
        continue;
      }
      if (!right) {
        if (set === null) this.clear(out, b);
        else if ((time &&= this.slice.more())) this.points(out, b, set, first);
        else {
          this.waiting += 1;
          if (b === inUse) continue;
          // Its chunk's points as they were stay until then; another chunk's do not.
          const was = this.sets[b];
          if (was !== null && was !== undefined && !sameChunk(was, set)) this.clear(out, b);
        }
      }
      if (b === inUse) inUse += 1;
    }
    this.slice.done();
    this.blocks = inUse;
    return out.ranges;
  }

  /** The places are others: the points the last ones hold (from copy `before` of the target on) and the atlas still wants, copied to their blocks. */
  private move(out: Written, before: number | undefined): void {
    const { atlas } = this;
    const { sets, firsts, blocks } = this;
    this.sets = new Array<undefined>(atlas.capacity).fill(undefined);
    this.firsts = new Int32Array(atlas.capacity);
    this.blocks = 0;
    if (before === undefined) return;
    /** Per set, the block that holds each block of its points. */
    const held = new Map<CoverPointSet, number[]>();
    for (let b = 0; b < blocks; b += 1) {
      const set = sets[b];
      if (set === null || set === undefined) continue;
      const list = held.get(set) ?? [];
      list[firsts[b]! / COVER_POINT_BLOCK] = b;
      held.set(set, list);
    }
    const end = atlas.usedEnd;
    for (let b = 0; b < end; b += 1) {
      const set = atlas.owners[b]?.set ?? null;
      const first = atlas.firsts[b]!;
      const from = set === null ? undefined : held.get(set)?.[first / COVER_POINT_BLOCK];
      if (from === undefined) continue;
      const src = before * COPY_ROW_FLOATS + from * BLOCK_FLOATS;
      out.target.copyWithin(out.at * COPY_ROW_FLOATS + b * BLOCK_FLOATS, src, src + BLOCK_FLOATS);
      this.hold(out, b, set, first);
      this.blocks = b + 1;
    }
    for (let b = 0; b < this.blocks; b += 1) if (this.sets[b] === undefined) this.clear(out, b);
  }

  /** Block `b` holds `set`'s points from `first` on (null: no copies): written. */
  private hold(out: Written, b: number, set: CoverPointSet | null, first: number): void {
    this.sets[b] = set;
    this.firsts[b] = first;
    const start = b * COVER_POINT_BLOCK;
    const { ranges } = out;
    if (ranges.length > 0 && ranges[ranges.length - 1] === start) ranges[ranges.length - 1] = start + COVER_POINT_BLOCK;
    else ranges.push(start, start + COVER_POINT_BLOCK);
  }

  private clear(out: Written, b: number): void {
    out.target.set(NO_COPIES, out.at * COPY_ROW_FLOATS + b * BLOCK_FLOATS);
    this.hold(out, b, null, 0);
  }

  /**
   * The points of `set` from `first` on as copies: each its place less the rule's sink, its threshold as the rank, its
   * turn, its size thrice and no paint, its largest scale.
   */
  private points(out: Written, b: number, set: CoverPointSet, first: number): void {
    const { target } = out;
    const { reader: r } = this;
    const sink = this.rule.sink ?? 0;
    const n = Math.min(COVER_POINT_BLOCK, set.count - first);
    let o = out.at * COPY_ROW_FLOATS + b * BLOCK_FLOATS;
    for (let k = 0; k < n; k += 1, o += COPY_ROW_FLOATS) {
      r.read(set, first + k);
      target[o] = r.x;
      target[o + 1] = r.y - sink;
      target[o + 2] = r.z;
      target[o + 3] = r.threshold;
      target[o + 4] = r.rx;
      target[o + 5] = r.ry;
      target[o + 6] = r.rz;
      target[o + 7] = r.rw;
      target[o + 8] = r.scale;
      target[o + 9] = r.scale;
      target[o + 10] = r.scale;
      target[o + 11] = 0;
      target[o + 12] = r.scale;
      target[o + 13] = 0;
      target[o + 14] = 0;
      target[o + 15] = 1;
    }
    if (n < COVER_POINT_BLOCK) target.set(NO_COPIES.subarray(n * COPY_ROW_FLOATS), o);
    this.hold(out, b, set, first);
  }
}
