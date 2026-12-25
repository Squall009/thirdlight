/**
 * Bricks of probes drawn from where their light is made (the live probes, a bake's saved light), a part a frame.
 *
 * A source says which bricks there are and which of them changed. Their texels are made when they are sent and not
 * before, so what a frame has no time for costs it nothing: a fast GPU lights thousands of probes at once, whose texels
 * in every brick holding them took the page two frames' time and more, and a zone that came had all its bricks made and
 * sent in one.
 *
 * - A brick comes in once all its probes have light. Until then its place reads what it read: the coarser brick round
 *   it, or no probes.
 * - Another list of bricks (the probes placed again, the light live where it was saved) leaves those at the same places
 *   as they are, on the GPU too, until their own light is there.
 * - New ones go first, then those that changed, each in the order in which they did.
 */
import type { ProbeGridRecord } from '@thirdlight/project-model';

import type { BrickBox } from './probe-brick-cells';
import { PROBE_BRICK_SIDE } from './probe-bricks';
import { packedProbeDepth, PROBE_BRICK_HALVES, type PackedProbeTile } from './probe-pack';
import type { ProbeTileForGpu, ProbeTileStore, ProbeUploadRenderer, ResidentProbeTile } from './probe-atlas';
import type { Steps } from './steps';

/** Bricks in one write to the GPU at most, and in one step of the work. */
const BATCH = 16;
/** Bricks looked at in one step while another list is taken over, and dropped in one (each gives its places to a coarser one). */
const LOOKED_AT = 256;
const DROPPED = 32;
/** Rows of the texture a brick takes, and its depth. */
const ROWS = PROBE_BRICK_SIDE;
const DEPTH = packedProbeDepth([PROBE_BRICK_SIDE, PROBE_BRICK_SIDE, PROBE_BRICK_SIDE]);

/** A brick a source has: named by its place (level and lattice point), so the same one is found in another list. */
export interface SourceBrick extends BrickBox {
  readonly key: string;
}

/** Where bricks' light comes from. */
export interface BrickSource {
  /** The bricks there are, no two at one place: another array, another set (or order) of them. */
  readonly bricks: readonly SourceBrick[];
  /** Tiles beside them that are not bricks: put on the GPU whole, with the list. */
  readonly others?: readonly ProbeTileForGpu[];
  /** The side (m) of the coarsest there may be. */
  readonly coarsest: number;
  /** Tells the bricks (by index) whose probes changed since it was asked last, each at least once; `waiting`: there are some. */
  changed(tell: (brick: number) => void): void;
  readonly waiting: boolean;
  /** Whether brick `i` has light in all of its probes. */
  lit(i: number): boolean;
  /** Its probes' texels into `out` (`PROBE_BRICK_HALVES` of them, `slice` from one of its slices to the next) and what each probe is into `validity`; whether that changed. */
  pack(i: number, out: Uint16Array, at: number, slice: number, validity: Float32Array): boolean;
}

/** A brick kept on the store. */
interface Kept {
  readonly key: string;
  readonly grid: ProbeGridRecord;
  readonly validity: Float32Array;
  /** Its index in the source's list, and the taking over that found it there. */
  index: number;
  round: number;
  tile: ResidentProbeTile | null;
  /** What it shows is the source's (else another's, kept until this one has light). */
  own: boolean;
  /** Whether it is in a queue. */
  waits: boolean;
}

/** Things in the order in which they came. */
class Queue<T> {
  private items: T[] = [];
  private head = 0;

  get length(): number {
    return this.items.length - this.head;
  }

  push(item: T): void {
    this.items.push(item);
  }

  shift(): T | undefined {
    const item = this.items[this.head];
    if (item === undefined) return undefined;
    this.head += 1;
    if (this.head === this.items.length) {
      this.items.length = 0;
      this.head = 0;
    } else if (this.head >= 1024 && this.head * 2 >= this.items.length) {
      this.items = this.items.slice(this.head);
      this.head = 0;
    }
    return item;
  }
}

export class ProbeBrickKeeper {
  private source: BrickSource | null = null;
  private readonly by = new Map<string, Kept>();
  /** The source's bricks by index, the list they are of, and the taking over of it while it is under way. */
  private list: Kept[] = [];
  private listOf: readonly SourceBrick[] | null = null;
  private taking: Steps<void> | null = null;
  private round = 0;
  private readonly coming = new Queue<Kept>();
  private readonly changed = new Queue<Kept>();
  private readonly texels = new Uint16Array(BATCH * PROBE_BRICK_HALVES);

  /** `budget`: the most bytes the texture may take. */
  constructor(private readonly store: ProbeTileStore, private readonly budget: number) {}

  /** Bricks come from `source` from now on: those drawn stay until its own are there. */
  follow(source: BrickSource): void {
    if (source === this.source) return;
    this.source = source;
    this.listOf = null;
    for (const k of this.by.values()) k.own = false;
  }

  /** Light the source has and the store does not. */
  get behind(): boolean {
    const { source } = this;
    return source !== null && (this.taking !== null || this.listOf !== source.bricks || this.coming.length > 0 || this.changed.length > 0 || source.waiting);
  }

  /** A frame's part of the work, while there is time (`more`); at least one step of it. */
  send(renderer: ProbeUploadRenderer, more: () => boolean): void {
    const { source } = this;
    if (source === null) return;
    if (this.listOf !== source.bricks) {
      this.listOf = source.bricks;
      this.taking = this.takeOver(source, renderer);
    }
    let due = true;
    while (this.taking !== null && (due || more())) {
      due = false;
      if (this.taking.next().done === true) this.taking = null;
    }
    // The source's indices are the list's: known once it is taken over.
    if (this.taking === null) {
      source.changed((i) => this.queue(this.list[i]!));
      while ((this.coming.length > 0 || this.changed.length > 0) && (due || more())) {
        due = false;
        this.sendBatch(source, renderer);
      }
    }
    this.store.flush(renderer);
  }

  private queue(k: Kept): void {
    if (k.waits) return;
    k.waits = true;
    (k.tile === null ? this.coming : this.changed).push(k);
  }

  /** The source's list takes the place of the one before: what is at the same place stays, the rest goes. */
  private *takeOver(source: BrickSource, renderer: ProbeUploadRenderer): Steps<void> {
    const { store, by } = this;
    const { bricks } = source;
    const round = ++this.round;
    const list: Kept[] = [];
    const { others = [] } = source;
    // What was put there by another way (the bakes' tiles) goes at once: a place takes those before any brick.
    const { restarted } = store.sync(others, new Set([...by.keys(), ...others.map((t) => t.key)]), renderer, this.budget, { columnWidth: PROBE_BRICK_SIDE, depth: DEPTH });
    if (restarted) for (const k of by.values()) k.tile = null;
    store.open(PROBE_BRICK_SIDE, DEPTH);
    store.setCoarsest(source.coarsest);
    let missing = 0;
    for (let i = 0; i < bricks.length; i += 1) {
      if (i % LOOKED_AT === LOOKED_AT - 1) yield;
      const b = bricks[i]!;
      let k = by.get(b.key);
      if (k === undefined) {
        const grid = { min: [...b.min], max: [...b.max], resolution: [PROBE_BRICK_SIDE, PROBE_BRICK_SIDE, PROBE_BRICK_SIDE], asset: '' } as unknown as ProbeGridRecord;
        k = { key: b.key, grid, validity: new Float32Array(PROBE_BRICK_SIDE ** 3), index: i, round, tile: null, own: true, waits: false };
        by.set(b.key, k);
      }
      k.index = i;
      k.round = round;
      list.push(k);
      if (k.tile === null) missing += 1;
      // What is not drawn yet may have its light (all its probes stood here before): looked at once.
      if (k.tile === null || !k.own) this.queue(k);
    }
    yield;
    let looked = 0;
    let dropped = 0;
    for (const [key, k] of by) {
      if (++looked % LOOKED_AT === 0) yield;
      if (k.round === round) continue;
      by.delete(key);
      if (k.tile === null) continue;
      store.drop(k.tile);
      if (++dropped % DROPPED === 0) yield;
    }
    this.list = list;
    // One growth of the texture for all that are to come, not one at each doubling.
    if (list.length > 0) store.reserve(missing, ROWS, renderer, this.budget);
    else if (store.count === 0) store.close();
  }

  /** The next bricks waiting, as few writes as their places allow. */
  private sendBatch(source: BrickSource, renderer: ProbeUploadRenderer): void {
    const { store, round } = this;
    const batch: Kept[] = [];
    for (let looked = 0; batch.length < BATCH && looked < LOOKED_AT; looked += 1) {
      const k = this.coming.shift() ?? this.changed.shift();
      if (k === undefined) break;
      k.waits = false;
      if (k.round !== round) continue;
      // Not lit yet: its next probe that is brings it here again.
      if ((k.tile === null || !k.own) && !source.lit(k.index)) continue;
      k.tile ??= store.place({ key: k.key, sceneId: '', grid: k.grid, validity: k.validity, brick: true, packed: { nx: PROBE_BRICK_SIDE, ny: ROWS, depth: DEPTH } }, renderer, this.budget);
      if (k.tile === null) continue;
      k.own = true;
      batch.push(k);
    }
    batch.sort((a, b) => a.tile!.at.x - b.tile!.at.x || a.tile!.at.y - b.tile!.at.y);
    for (let from = 0; from < batch.length; ) {
      const { x, y } = batch[from]!.tile!.at;
      let to = from + 1;
      while (to < batch.length && batch[to]!.tile!.at.x === x && batch[to]!.tile!.at.y === y + (to - from) * ROWS) to += 1;
      const n = to - from;
      const slice = PROBE_BRICK_SIDE * ROWS * 4 * n;
      const data = n === BATCH ? this.texels : this.texels.subarray(0, n * PROBE_BRICK_HALVES);
      for (let k = 0; k < n; k += 1) {
        const b = batch[from + k]!;
        if (source.pack(b.index, data, k * PROBE_BRICK_SIDE * ROWS * 4, slice, b.validity)) store.validityVersion += 1;
      }
      const run: PackedProbeTile = { data, nx: PROBE_BRICK_SIDE, ny: ROWS * n, depth: DEPTH };
      store.write(renderer, { x, y }, run);
      from = to;
    }
  }
}
