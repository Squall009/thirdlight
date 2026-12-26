/**
 * Per-draw table for stored copies' rows (WebGPU): one storage entry per row
 * for its life, a shared range space mapping every `instance_index` place to
 * its owning row, and one static indirect argument set per row (kept beside
 * the table so a set placed for the static shadow map alone has arguments even
 * with no row in the frame's table), written twice: over the row's own
 * geometry, and over its geometry pool's buffers for its merged group.
 *
 * Both lookup paths (`first-instance` and `per-row`) read the exact same
 * per-draw table buffer. Every field is written where and when the value it
 * mirrors changes, never inside a draw hook.
 */
import * as THREE from 'three';
import { grownArray, grownCapacity } from '@thirdlight/shared';
import { IndirectStorageBufferAttribute, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import { releaseStorage } from './dispose';
import { type CopyMergedPath } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { sendStorage } from './storage-growth';

/** Sentinel stored in `rangeToRow` for places owned by no live row. */
export const NO_COPY_ROW = 0xffffffff;

/** `u32` words per row entry in the per-draw table buffer (128 bytes; words 26, 27 and 31 reserved). */
export const COPY_DRAW_STRIDE = 32;
/** Field offsets (in `u32` / `f32` words) inside one per-draw table entry. */
export const DRAW_LIST_BASE = 0;
export const DRAW_CAP = 1;
export const DRAW_COPIES_FIRST = 2;
export const DRAW_STATE = 3;
export const DRAW_OUTPUT = 4;
export const DRAW_LEVEL = 5;
export const DRAW_RANGE_START = 6;
export const DRAW_FLAGS = 7;
export const DRAW_BEND = 8;
export const DRAW_SHRINK_REACH = 9;
export const DRAW_LOCAL = 10;
export const DRAW_COLOR_R = 28;
export const DRAW_COLOR_G = 29;
export const DRAW_COLOR_B = 30;

/** Entry flag bits stored at {@link DRAW_FLAGS}. */
export const DRAW_FLAG_PLACED = 1;
export const DRAW_FLAG_STATIC_PLACED = 2;
export const DRAW_FLAG_NON_INDEXED = 4;

/**
 * `u32` words of static indirect arguments per row: a set of five (WebGPU indirect draw layout) as the row's own mesh
 * draws it, then, from {@link STATIC_ARGS_POOLED}, one as its merged group does.
 */
export const STATIC_ARGS_STRIDE = 10;
export const STATIC_ARGS_POOLED = 5;

/** Initial capacities (grown by doubling as rows and ranges arrive). */
const FIRST_DRAW_ROWS = 64;
const FIRST_RANGE_PLACES = 1024;
/** Placeholder word count for `rangeToRow` when running the `per-row` path (never read by shaders). */
const UNUSED_RANGE_PLACES = 4;
/** Values apart that two writes of a frame may lie and still be uploaded as one range. */
const SPAN_JOIN = 16;
/** Ranges a frame uploads one by one at most (more: one range over them all). */
const SPANS_MAX = 64;

const IDENTITY_ELEMENTS = new THREE.Matrix4().elements;

/**
 * Ranges of a buffer written since the last upload, uploaded as such (writes
 * close together join one range).
 */
export class WrittenSpans {
  private readonly spans: number[] = [];
  /** Values written since counted. */
  count = 0;

  mark(at: number, n = 1): void {
    this.count += n;
    const k = this.spans.length;
    if (k > 0 && at >= this.spans[k - 2]! && at <= this.spans[k - 1]! + SPAN_JOIN) {
      this.spans[k - 1] = Math.max(this.spans[k - 1]!, at + n);
      return;
    }
    this.spans.push(at, at + n);
  }

  /** The ranges handed to `attr` for its next upload; false: nothing was written. */
  flush(attr: StorageBufferAttribute): boolean {
    const s = this.spans;
    if (s.length === 0) return false;
    if (s.length / 2 > SPANS_MAX) {
      let lo = Number.POSITIVE_INFINITY;
      let hi = 0;
      for (let i = 0; i < s.length; i += 2) {
        lo = Math.min(lo, s[i]!);
        hi = Math.max(hi, s[i + 1]!);
      }
      attr.addUpdateRange(lo, hi - lo);
    } else for (let i = 0; i < s.length; i += 2) attr.addUpdateRange(s[i]!, s[i + 1]! - s[i]!);
    attr.needsUpdate = true;
    s.length = 0;
    return true;
  }

  clear(): void {
    this.spans.length = 0;
  }
}

/** Fail loudly if an indirect argument set tries to draw more instances than its row owns. */
export function assertArgInstanceCount(instanceCount: number, cap: number, label = 'copy row'): void {
  const n = instanceCount >>> 0;
  const limit = Math.max(0, cap >>> 0);
  if (n > limit) {
    throw new Error(`${label} indirect argument instanceCount (${n}) exceeds row cap (${limit})`);
  }
}

/** Check every argument set of `rowIndex` in an argument buffer against `cap`. */
export function assertArgsWithinCap(args: Uint32Array, rowIndex: number, stride: number, cap: number, label = 'copy row'): void {
  const base = rowIndex * stride;
  for (let offset = 0; offset + 5 <= stride; offset += 5) {
    assertArgInstanceCount(args[base + offset + 1] ?? 0, cap, `${label}[${offset / 5}]`);
  }
}

/** Values written to one row's per-draw table entry and static indirect arguments. */
export interface CopyDrawWrite {
  readonly listBase: number;
  readonly cap: number;
  readonly copiesFirst: number;
  readonly state: number;
  readonly output: number;
  /** Level drawn + 1 (0: none / no fade). */
  readonly level: number;
  readonly local: ArrayLike<number>;
  readonly bend: number;
  readonly shrinkReach: number;
  /** What a copy draws of the row's own geometry: its first index (or, without an index, vertex) and how many. */
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly indexed: boolean;
  /** The same first index or vertex in its geometry pool's buffers, and its base vertex there (0 in no pool). */
  readonly pooledFirst: number;
  readonly pooledBaseVertex: number;
  readonly placed: boolean;
  readonly staticAll: boolean;
  /** Optional linear RGB tint applied in the colour pass (defaults to `[1, 1, 1]`). */
  readonly color?: readonly [number, number, number];
}

/** Decoded snapshot of one per-draw table entry. */
export interface CopyDrawEntry {
  readonly listBase: number;
  readonly cap: number;
  readonly copiesFirst: number;
  readonly state: number;
  readonly output: number;
  readonly level: number;
  readonly rangeStart: number;
  readonly flags: number;
  readonly bend: number;
  readonly shrinkReach: number;
  readonly local: Float32Array;
  readonly color: readonly [number, number, number];
}

/** Decoded snapshot of one row's static indirect arguments. */
export interface StaticIndirectArgs {
  readonly count: number;
  readonly instanceCount: number;
  readonly first: number;
  readonly baseVertex: number;
  readonly firstInstance: number;
}

interface RowRange {
  start: number;
  cap: number;
}

/**
 * Owns the per-draw storage table, the `rangeToRow` lookup buffer, and each
 * row's static indirect argument set.
 */
export class CopyDrawTable {
  private drawsAttr: StorageBufferAttribute;
  private drawsU32: Uint32Array;
  private drawsF32: Float32Array;
  private rangeAttr: StorageBufferAttribute;
  private rangeU32: Uint32Array;
  private staticAttr: IndirectStorageBufferAttribute;
  private staticU32: Uint32Array;
  private readonly rangeAlloc = new RangeAllocator(FIRST_RANGE_PLACES);
  private readonly ranges: Array<RowRange | null> = [];
  private readonly freeRows: number[] = [];
  private readonly drawSpans = new WrittenSpans();
  private readonly rangeSpans = new WrittenSpans();
  private readonly staticSpans = new WrittenSpans();
  private readonly retired: StorageBufferAttribute[] = [];
  private rowCap = FIRST_DRAW_ROWS;
  private highWater = 0;
  /** Bumped whenever the draws buffer is grown and replaced. */
  version = 0;
  /** Bumped whenever the rangeToRow buffer is grown and replaced. */
  rangeVersion = 0;
  /** Bumped whenever the staticArgs buffer is grown and replaced. */
  staticVersion = 0;

  constructor(
    private readonly renderer: WebGPURenderer,
    readonly mergedPath: CopyMergedPath = 'first-instance',
  ) {
    this.drawsU32 = new Uint32Array(this.rowCap * COPY_DRAW_STRIDE);
    this.drawsF32 = new Float32Array(this.drawsU32.buffer);
    this.drawsAttr = new StorageBufferAttribute(this.drawsU32, 1);
    this.drawsAttr.name = 'tl-copy-draws';

    this.rangeU32 = new Uint32Array(mergedPath === 'first-instance' ? this.rangeAlloc.size : UNUSED_RANGE_PLACES);
    this.rangeU32.fill(NO_COPY_ROW);
    this.rangeAttr = new StorageBufferAttribute(this.rangeU32, 1);
    this.rangeAttr.name = 'tl-copy-range-to-row';

    this.staticU32 = new Uint32Array(this.rowCap * STATIC_ARGS_STRIDE);
    this.staticAttr = new IndirectStorageBufferAttribute(this.staticU32, 1);
    this.staticAttr.name = 'tl-copy-static-args';
  }

  get draws(): StorageBufferAttribute {
    return this.drawsAttr;
  }

  get rangeToRow(): StorageBufferAttribute {
    return this.rangeAttr;
  }

  get staticArgs(): IndirectStorageBufferAttribute {
    return this.staticAttr;
  }

  get capacity(): number {
    return this.rowCap;
  }

  get liveRows(): number {
    return this.highWater - this.freeRows.length;
  }

  /** Byte offset inside {@link staticArgs} of the arguments row `index`'s own mesh is drawn by. */
  staticArgsOffset(index: number): number {
    return index * STATIC_ARGS_STRIDE * 4;
  }

  /** Allocate a stable row index (reusing freed indices before growing). */
  allocRow(): number {
    const reused = this.freeRows.pop();
    const index = reused !== undefined ? reused : this.highWater++;
    if (index >= this.rowCap) this.growRows(index + 1);
    this.ranges[index] = null;
    this.clearRowRaw(index);
    return index;
  }

  /** Release a row index, its range in `rangeToRow`, its table entry and its static args. */
  freeRow(index: number): void {
    if (index < 0 || index >= this.highWater) return;
    this.releaseRange(index);
    this.clearRowRaw(index);
    this.freeRows.push(index);
  }

  /**
   * Update a row's table entry, its range allocation (allocating or freeing in
   * `rangeToRow` as placement or `cap` changes), and its static indirect args.
   * Returns the row's active `rangeStart` (0 when it holds no range).
   */
  writeRow(index: number, w: CopyDrawWrite): number {
    const cap = Math.max(0, w.cap >>> 0);
    const wantRange = this.mergedPath === 'first-instance' && w.placed && cap > 0;
    const rangeStart = wantRange ? this.ensureRange(index, cap) : this.releaseRange(index);
    const flags =
      (w.placed ? DRAW_FLAG_PLACED : 0) |
      (w.placed && w.staticAll && cap > 0 ? DRAW_FLAG_STATIC_PLACED : 0) |
      (w.indexed ? 0 : DRAW_FLAG_NON_INDEXED);

    const o = index * COPY_DRAW_STRIDE;
    const u = this.drawsU32;
    const f = this.drawsF32;
    const spans = this.drawSpans;
    let v: number;

    v = Math.max(0, w.listBase) >>> 0;
    if (u[o + DRAW_LIST_BASE] !== v) { u[o + DRAW_LIST_BASE] = v; spans.mark(o + DRAW_LIST_BASE); }
    v = cap >>> 0;
    if (u[o + DRAW_CAP] !== v) { u[o + DRAW_CAP] = v; spans.mark(o + DRAW_CAP); }
    v = Math.max(0, w.copiesFirst) >>> 0;
    if (u[o + DRAW_COPIES_FIRST] !== v) { u[o + DRAW_COPIES_FIRST] = v; spans.mark(o + DRAW_COPIES_FIRST); }
    v = Math.max(0, w.state) >>> 0;
    if (u[o + DRAW_STATE] !== v) { u[o + DRAW_STATE] = v; spans.mark(o + DRAW_STATE); }
    v = Math.max(0, w.output) >>> 0;
    if (u[o + DRAW_OUTPUT] !== v) { u[o + DRAW_OUTPUT] = v; spans.mark(o + DRAW_OUTPUT); }
    v = Math.max(0, w.level) >>> 0;
    if (u[o + DRAW_LEVEL] !== v) { u[o + DRAW_LEVEL] = v; spans.mark(o + DRAW_LEVEL); }
    v = rangeStart >>> 0;
    if (u[o + DRAW_RANGE_START] !== v) { u[o + DRAW_RANGE_START] = v; spans.mark(o + DRAW_RANGE_START); }
    v = flags >>> 0;
    if (u[o + DRAW_FLAGS] !== v) { u[o + DRAW_FLAGS] = v; spans.mark(o + DRAW_FLAGS); }
    v = Math.fround(w.bend);
    if (f[o + DRAW_BEND] !== v) { f[o + DRAW_BEND] = v; spans.mark(o + DRAW_BEND); }
    v = Math.fround(w.shrinkReach);
    if (f[o + DRAW_SHRINK_REACH] !== v) { f[o + DRAW_SHRINK_REACH] = v; spans.mark(o + DRAW_SHRINK_REACH); }
    const loc = w.local.length >= 16 ? w.local : IDENTITY_ELEMENTS;
    for (let i = 0; i < 16; i += 1) {
      v = Math.fround(loc[i]!);
      if (f[o + DRAW_LOCAL + i] !== v) { f[o + DRAW_LOCAL + i] = v; spans.mark(o + DRAW_LOCAL + i); }
    }
    v = Math.fround(w.color?.[0] ?? 1);
    if (f[o + DRAW_COLOR_R] !== v) { f[o + DRAW_COLOR_R] = v; spans.mark(o + DRAW_COLOR_R); }
    v = Math.fround(w.color?.[1] ?? 1);
    if (f[o + DRAW_COLOR_G] !== v) { f[o + DRAW_COLOR_G] = v; spans.mark(o + DRAW_COLOR_G); }
    v = Math.fround(w.color?.[2] ?? 1);
    if (f[o + DRAW_COLOR_B] !== v) { f[o + DRAW_COLOR_B] = v; spans.mark(o + DRAW_COLOR_B); }

    this.writeStaticArgs(index, w, w.placed && w.staticAll ? cap : 0, this.mergedPath === 'first-instance' ? rangeStart : 0);
    return rangeStart;
  }

  /** Update only a row's linear RGB tint in the per-draw table. */
  writeRowColor(index: number, r: number, g: number, b: number): void {
    if (index < 0 || index >= this.rowCap) return;
    const o = index * COPY_DRAW_STRIDE;
    const f = this.drawsF32;
    const spans = this.drawSpans;
    const fr = Math.fround(r);
    const fg = Math.fround(g);
    const fb = Math.fround(b);
    if (f[o + DRAW_COLOR_R] !== fr) { f[o + DRAW_COLOR_R] = fr; spans.mark(o + DRAW_COLOR_R); }
    if (f[o + DRAW_COLOR_G] !== fg) { f[o + DRAW_COLOR_G] = fg; spans.mark(o + DRAW_COLOR_G); }
    if (f[o + DRAW_COLOR_B] !== fb) { f[o + DRAW_COLOR_B] = fb; spans.mark(o + DRAW_COLOR_B); }
  }

  /** Write a row's two static indirect argument sets, asserting `instanceCount <= w.cap`. */
  writeStaticArgs(
    index: number,
    w: Pick<CopyDrawWrite, 'cap' | 'firstIndex' | 'indexCount' | 'indexed' | 'pooledFirst' | 'pooledBaseVertex'>,
    instanceCount: number,
    firstInstance: number,
  ): void {
    assertArgInstanceCount(instanceCount, w.cap, `static copy row ${index}`);
    const s = index * STATIC_ARGS_STRIDE;
    this.writeStaticSet(s, w.indexCount, instanceCount, w.firstIndex, 0, firstInstance, w.indexed);
    this.writeStaticSet(s + STATIC_ARGS_POOLED, w.indexCount, instanceCount, w.pooledFirst, w.pooledBaseVertex, firstInstance, w.indexed);
  }

  /** One static argument set from word `s` (without an index there is no base vertex: the first instance stands in its place). */
  private writeStaticSet(s: number, count: number, instanceCount: number, first: number, baseVertex: number, firstInstance: number, indexed: boolean): void {
    const a = this.staticU32;
    const spans = this.staticSpans;
    const v0 = Math.max(0, count) >>> 0;
    const v1 = Math.max(0, instanceCount) >>> 0;
    const v2 = Math.max(0, first) >>> 0;
    const v3 = (indexed ? Math.max(0, baseVertex) : Math.max(0, firstInstance)) >>> 0;
    const v4 = (indexed ? Math.max(0, firstInstance) : 0) >>> 0;
    if (a[s] !== v0) { a[s] = v0; spans.mark(s); }
    if (a[s + 1] !== v1) { a[s + 1] = v1; spans.mark(s + 1); }
    if (a[s + 2] !== v2) { a[s + 2] = v2; spans.mark(s + 2); }
    if (a[s + 3] !== v3) { a[s + 3] = v3; spans.mark(s + 3); }
    if (a[s + 4] !== v4) { a[s + 4] = v4; spans.mark(s + 4); }
  }

  /** Read back a row's table entry (plain snapshot). */
  readRow(index: number): CopyDrawEntry {
    const o = index * COPY_DRAW_STRIDE;
    const u = this.drawsU32;
    const f = this.drawsF32;
    const local = new Float32Array(16);
    for (let i = 0; i < 16; i += 1) local[i] = f[o + DRAW_LOCAL + i]!;
    return {
      listBase: u[o + DRAW_LIST_BASE]!,
      cap: u[o + DRAW_CAP]!,
      copiesFirst: u[o + DRAW_COPIES_FIRST]!,
      state: u[o + DRAW_STATE]!,
      output: u[o + DRAW_OUTPUT]!,
      level: u[o + DRAW_LEVEL]!,
      rangeStart: u[o + DRAW_RANGE_START]!,
      flags: u[o + DRAW_FLAGS]!,
      bend: f[o + DRAW_BEND]!,
      shrinkReach: f[o + DRAW_SHRINK_REACH]!,
      local,
      color: [f[o + DRAW_COLOR_R]!, f[o + DRAW_COLOR_G]!, f[o + DRAW_COLOR_B]!],
    };
  }

  /** Read back the static indirect arguments a row's own mesh is drawn by, or (`pooled`) its merged group. */
  readStaticArgs(index: number, pooled = false): StaticIndirectArgs {
    const s = index * STATIC_ARGS_STRIDE + (pooled ? STATIC_ARGS_POOLED : 0);
    const a = this.staticU32;
    const nonIndexed = (this.drawsU32[index * COPY_DRAW_STRIDE + DRAW_FLAGS]! & DRAW_FLAG_NON_INDEXED) !== 0;
    return {
      count: a[s]!,
      instanceCount: a[s + 1]!,
      first: a[s + 2]!,
      baseVertex: nonIndexed ? 0 : a[s + 3]!,
      firstInstance: nonIndexed ? a[s + 3]! : a[s + 4]!,
    };
  }

  /** The row index owning `place` in `rangeToRow` (`NO_COPY_ROW` when free or out of range). */
  rowAtPlace(place: number): number {
    if (place < 0 || place >= this.rangeU32.length) return NO_COPY_ROW;
    return this.rangeU32[place]!;
  }

  /** Active range held by row `index`, or null when unplaced. */
  rangeOf(index: number): RowRange | null {
    return this.ranges[index] ?? null;
  }

  /**
   * Send what was written since to the three GPU buffers. No compute pass reads them, only the rows' draws, and those
   * are not refreshed for a row that came, went or moved: a scene of plain, still objects would go on drawing by the
   * entries the row's slot held before (another set's copies, or none).
   */
  flush(): void {
    if (this.drawSpans.flush(this.drawsAttr)) sendStorage(this.renderer, this.drawsAttr);
    if (this.rangeSpans.flush(this.rangeAttr)) sendStorage(this.renderer, this.rangeAttr);
    if (this.staticSpans.flush(this.staticAttr)) sendStorage(this.renderer, this.staticAttr);
  }

  /** GPU bytes allocated by the per-draw table, range-to-row lookup and static args. */
  bytes(): number {
    return (this.drawsU32.length + this.rangeU32.length + this.staticU32.length) * 4;
  }

  /** Free storage buffers replaced during an earlier pass once that frame's GPU work has been submitted. */
  retireOldBuffers(): void {
    if (this.retired.length === 0) return;
    releaseStorage(this.renderer, this.retired);
    this.retired.length = 0;
  }

  dispose(): void {
    this.retireOldBuffers();
    releaseStorage(this.renderer, [this.drawsAttr, this.rangeAttr, this.staticAttr]);
    this.drawSpans.clear();
    this.rangeSpans.clear();
    this.staticSpans.clear();
  }

  private ensureRange(index: number, cap: number): number {
    const current = this.ranges[index] ?? null;
    if (current !== null && current.cap === cap) return current.start;
    if (current !== null) this.releaseRange(index);
    const before = this.rangeAlloc.size;
    const start = this.rangeAlloc.alloc(cap);
    if (this.rangeAlloc.size !== before) this.growRangeBuffer(this.rangeAlloc.size);
    this.rangeU32.fill(index, start, start + cap);
    this.rangeSpans.mark(start, cap);
    this.ranges[index] = { start, cap };
    return start;
  }

  private releaseRange(index: number): number {
    const current = this.ranges[index] ?? null;
    if (current === null) return 0;
    this.rangeU32.fill(NO_COPY_ROW, current.start, current.start + current.cap);
    this.rangeSpans.mark(current.start, current.cap);
    this.rangeAlloc.release(current.start, current.cap);
    this.ranges[index] = null;
    return 0;
  }

  private clearRowRaw(index: number): void {
    const o = index * COPY_DRAW_STRIDE;
    this.drawsU32.fill(0, o, o + COPY_DRAW_STRIDE);
    this.drawsF32[o + DRAW_BEND] = 1;
    for (let i = 0; i < 16; i += 1) this.drawsF32[o + DRAW_LOCAL + i] = IDENTITY_ELEMENTS[i]!;
    this.drawsF32[o + DRAW_COLOR_R] = 1;
    this.drawsF32[o + DRAW_COLOR_G] = 1;
    this.drawsF32[o + DRAW_COLOR_B] = 1;
    this.drawSpans.mark(o, COPY_DRAW_STRIDE);

    const s = index * STATIC_ARGS_STRIDE;
    this.staticU32.fill(0, s, s + STATIC_ARGS_STRIDE);
    this.staticSpans.mark(s, STATIC_ARGS_STRIDE);
  }

  private growRows(need: number): void {
    const nextCap = grownCapacity(this.rowCap, need, FIRST_DRAW_ROWS);
    const nextDraws = grownArray(this.drawsU32 as Uint32Array<ArrayBuffer>, nextCap * COPY_DRAW_STRIDE);
    const nextStatic = grownArray(this.staticU32 as Uint32Array<ArrayBuffer>, nextCap * STATIC_ARGS_STRIDE);
    this.retired.push(this.drawsAttr, this.staticAttr);
    this.rowCap = nextCap;
    this.drawsU32 = nextDraws;
    this.drawsF32 = new Float32Array(nextDraws.buffer);
    this.drawsAttr = new StorageBufferAttribute(this.drawsU32, 1);
    this.drawsAttr.name = 'tl-copy-draws';
    this.staticU32 = nextStatic;
    this.staticAttr = new IndirectStorageBufferAttribute(this.staticU32, 1);
    this.staticAttr.name = 'tl-copy-static-args';
    this.drawSpans.clear();
    this.staticSpans.clear();
    this.version += 1;
    this.staticVersion += 1;
  }

  private growRangeBuffer(nextSize: number): void {
    const prev = this.rangeU32.length;
    const next = grownArray(this.rangeU32 as Uint32Array<ArrayBuffer>, nextSize);
    next.fill(NO_COPY_ROW, prev);
    this.retired.push(this.rangeAttr);
    this.rangeU32 = next;
    this.rangeAttr = new StorageBufferAttribute(this.rangeU32, 1);
    this.rangeAttr.name = 'tl-copy-range-to-row';
    this.rangeSpans.clear();
    this.rangeVersion += 1;
  }
}
