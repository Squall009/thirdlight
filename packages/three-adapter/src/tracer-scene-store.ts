/**
 * The traced scene on a page, kept while its models come and go: a model that stays costs nothing, one that comes
 * writes its own words, and only the grid that lists the models is made whole, a part of the models at a time.
 *
 * What a ray reads is one scene at every moment. Models that come are written where nothing is listed yet, those that
 * go keep their words and samples until a grid without them is written, and a grid lists only models whose samples the
 * GPU holds. Their samples are most of a town's bytes and go up while there is time for them; until all did, the scene
 * is not {@link TraceSceneStore.whole}, and whoever lights by it waits or marks again what joins later. A grid begun is
 * made to its end whatever comes or goes meanwhile (something may in every frame): the next one has it.
 *
 * Block layers, terrains and architecture are fed by no scene kind any more: their header words stay zero.
 *
 * Pure (no three.js); the words go to a {@link WordSink}, the samples to a texture ({@link GrowingBrickAtlas}).
 */
import { DISTANCE_BRICK_SAMPLES, type DistanceBrickSet } from '@thirdlight/project-model';

import { BlockTable, RecordBlock, type WordSink } from './block-table';
import type { GrowingBrickAtlas } from './tracer-brick-atlas';
import type { Steps } from './steps';
import { GRID_ITEMS_WORD, INSTANCE_LAYERS_WORD, INSTANCE_WORDS, SET_WORDS, brickSetWords, gridSteps, putInstance } from './tracer-objects';
import { HEADER, SCENE_HEADER_WORDS } from './tracer-scene';
import type { Affine } from './tracer-words';

/** Models the records have room for at first. */
const FIRST_MODELS = 256;
/** Bytes of samples copied into a larger texture a frame. */
const ATLAS_COPY_BYTES = 4 * 1024 * 1024;
/** Models looked at in one step while a grid is made. */
const STEP_MODELS = 512;

/** A placed model as it is traced: its place, its distance field and its world box. */
export interface TracedTile {
  readonly worldToLocal: Affine;
  readonly set: DistanceBrickSet;
  readonly min: readonly number[];
  readonly max: readonly number[];
}

/** Hears the world box of a model. */
type BoxListener = (min: readonly number[], max: readonly number[]) => void;

/** A set the scene holds: its record, its blocks in the atlas and how many of them are written. */
interface HeldSet {
  readonly set: DistanceBrickSet;
  readonly at: number;
  readonly words: number;
  readonly first: number;
  readonly blocks: number;
  written: number;
  uses: number;
}

interface HeldModel {
  readonly index: number;
  readonly set: HeldSet;
  layers: number;
  /** The last sync that named it. */
  seen: number;
  /** Whether the grid lists it. */
  listed: boolean;
}

export class TraceSceneStore<T extends TracedTile> {
  private readonly table: BlockTable;
  private readonly records: RecordBlock;
  private readonly sets = new Map<DistanceBrickSet, HeldSet>();
  private readonly models = new Map<T, HeldModel>();
  /** Gone since the grid was written: it lists them still, so what they hold is let go with the next one. */
  private gone: HeldModel[] = [];
  private readonly free: number[] = [];
  private next = 0;
  private setsMade = 0;
  /** Sets whose samples are not all written. */
  private readonly arriving = new Set<HeldSet>();
  private grid: { readonly at: number; readonly words: number } | null = null;
  /** The grid lists what is gone, or not yet all there is. */
  private behind = false;
  /** The next grid, while it is made (null: none is), and whether a model came or went since it was begun. */
  private making: Steps<readonly T[]> | null = null;
  private changed = false;
  private syncs = 0;
  /** Models the last sync left out: the device binds no table, or holds no texture, as large as they need. */
  refused = 0;

  constructor(words: WordSink, private readonly atlas: GrowingBrickAtlas, limit = Number.POSITIVE_INFINITY) {
    this.table = new BlockTable(words, SCENE_HEADER_WORDS);
    this.table.limit = limit;
    this.records = new RecordBlock(this.table, INSTANCE_WORDS, FIRST_MODELS);
    this.table.write(0, new Uint32Array(SCENE_HEADER_WORDS));
  }

  /** A model's index, which a hit on it names (undefined: it is not traced). */
  indexOf(tile: T): number | undefined {
    return this.models.get(tile)?.index;
  }

  /** Whether a ray finds the models of the last sync, all of them and no other. */
  get whole(): boolean {
    return !this.behind;
  }

  /** The scene's models are `tiles` now, each one's light layers `layersOf`'s. A model that changed is another tile. */
  sync(tiles: Iterable<T>, layersOf: (tile: T) => number): void {
    this.syncs += 1;
    this.refused = 0;
    let moved = false;
    for (const tile of tiles) {
      const layers = layersOf(tile);
      const had = this.models.get(tile);
      if (had === undefined) {
        moved = this.add(tile, layers) || moved;
        continue;
      }
      had.seen = this.syncs;
      if (had.layers === layers) continue;
      had.layers = layers;
      this.records.u[had.index * INSTANCE_WORDS + INSTANCE_LAYERS_WORD] = layers;
      this.records.touch(had.index);
    }
    for (const [tile, m] of this.models) {
      if (m.seen === this.syncs) continue;
      this.models.delete(tile);
      this.gone.push(m);
      this.behind = this.changed = true;
    }
    this.records.flush();
    // The grid says where the records are.
    if (moved && this.grid !== null) this.table.write(this.grid.at + GRID_ITEMS_WORD, Uint32Array.of(this.records.at));
  }

  /**
   * Once a frame while not {@link whole}: what came is written, some of it and more while there is time (`more`), and
   * once the GPU holds all of it a grid is made, a part at a time too; `part`: one is made now of what there is. `joined`
   * hears the box of each model that a grid which came in lists and the one before did not.
   */
  step(more: () => boolean, joined?: BoxListener, part = false): void {
    this.atlas.frame(ATLAS_COPY_BYTES);
    let due = true;
    for (const s of this.arriving) {
      while (s.written < s.blocks && (due || more())) {
        due = false;
        const n = this.atlas.write(s.first + s.written, s.set.samples, s.written, s.blocks - s.written);
        if (n === 0) break;
        s.written += n;
      }
      if (s.written < s.blocks) break;
      this.arriving.delete(s);
    }
    if (this.making === null) {
      if (!this.behind || (!part && (this.arriving.size > 0 || !this.every((m) => this.holds(m.set))))) return;
      this.making = this.gridOf();
    }
    // A step at least: samples may come in every frame.
    do {
      const r = this.making.next();
      if (r.done !== true) continue;
      this.making = null;
      for (const t of r.value) joined?.(t.min, t.max);
      return;
    } while (more());
  }

  /** A grid with every model whose samples the GPU holds, and no other, takes the place of the one there is. Returns the models that one did not list. */
  private *gridOf(): Steps<readonly T[]> {
    // What goes from here on is let go with the next one: this one may list it.
    const { gone } = this;
    this.gone = [];
    this.changed = false;
    const all = this.models.size;
    const names = new Uint32Array(all);
    const boxes = new Float64Array(all * 6);
    const fresh: { readonly tile: T; readonly model: HeldModel }[] = [];
    let n = 0;
    let looked = 0;
    for (const [tile, m] of this.models) {
      // As many as there were: those that came since are the next one's.
      if (looked === all) break;
      looked += 1;
      if (looked % STEP_MODELS === 0) yield;
      if (!this.holds(m.set)) continue;
      names[n] = m.index;
      for (let k = 0; k < 3; k += 1) {
        boxes[n * 6 + k] = tile.min[k]!;
        boxes[n * 6 + 3 + k] = tile.max[k]!;
      }
      n += 1;
      if (!m.listed) fresh.push({ tile, model: m });
    }
    const grid = n === 0 ? null : yield* gridSteps((words) => this.table.alloc(words), boxes, n, this.records.at, INSTANCE_WORDS, names);
    if (grid !== null) {
      // The records may have moved meanwhile.
      grid.words[GRID_ITEMS_WORD] = this.records.at;
      this.table.write(grid.at, grid.words);
    }
    this.table.write(HEADER.bricks, Uint32Array.of(grid === null ? 0 : n, grid?.at ?? 0));
    if (this.grid !== null) this.table.release(this.grid.at, this.grid.words);
    this.grid = grid === null ? null : { at: grid.at, words: grid.words.length };
    if (grid === null) this.refused += n;
    for (const { model } of fresh) model.listed = true;
    // Nothing names them any more.
    for (const m of gone) {
      this.free.push(m.index);
      this.drop(m.set);
    }
    this.behind = this.changed || n < all;
    return fresh.map(({ tile }) => tile);
  }

  /** A model that came: written, listed by the next grid. True: the records lie elsewhere now. */
  private add(tile: T, layers: number): boolean {
    const set = this.setOf(tile.set);
    const index = this.free.pop() ?? this.next++;
    const moved = this.records.reserve(index + 1);
    if (set === null || index >= this.records.capacity) {
      this.refused += 1;
      this.free.push(index);
      if (set !== null) this.drop(set);
      return moved;
    }
    this.models.set(tile, { index, set, layers, seen: this.syncs, listed: false });
    putInstance(this.records.u, this.records.f, index * INSTANCE_WORDS, tile.worldToLocal, set.at, tile.min, tile.max, layers);
    this.records.touch(index);
    this.behind = this.changed = true;
    return moved;
  }

  /** The set's place, taken with its first model (null: no room). */
  private setOf(set: DistanceBrickSet): HeldSet | null {
    const had = this.sets.get(set);
    if (had !== undefined) {
      had.uses += 1;
      return had;
    }
    const blocks = set.samples.length / DISTANCE_BRICK_SAMPLES;
    const words = SET_WORDS + set.bricks.length;
    const first = blocks === 0 ? 0 : this.atlas.alloc(blocks);
    if (first < 0) return null;
    const at = this.table.alloc(words);
    if (at < 0) {
      if (blocks > 0) this.atlas.release(first, blocks);
      return null;
    }
    this.table.write(at, brickSetWords(at, set, first, this.setsMade++));
    const held: HeldSet = { set, at, words, first, blocks, written: 0, uses: 1 };
    this.sets.set(set, held);
    if (blocks > 0) this.arriving.add(held);
    return held;
  }

  private drop(s: HeldSet): void {
    s.uses -= 1;
    if (s.uses > 0) return;
    this.sets.delete(s.set);
    this.arriving.delete(s);
    this.table.release(s.at, s.words);
    if (s.blocks > 0) this.atlas.release(s.first, s.blocks);
  }

  /** Whether the GPU holds all samples of a set where it reads them. */
  private holds(s: HeldSet): boolean {
    return s.written === s.blocks && (s.blocks === 0 || this.atlas.holds(s.first, s.blocks));
  }

  private every(test: (m: HeldModel) => boolean): boolean {
    for (const m of this.models.values()) if (!test(m)) return false;
    return true;
  }
}
