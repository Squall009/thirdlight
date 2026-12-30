/**
 * The light volume's windows (voxel-light-volume.ts): round which places its bricks are kept, and how a program finds a
 * brick's slot.
 *
 * - **A set of windows** ({@link VolumeWindows}): one of every level round one place, and two indexes of the bricks in
 *   them by their place in their window (wrapped). The first tells the slots light is read from, to lit programs and to
 *   the update's rays: a brick goes into it the frame after its first update, as its slot holds its own light then, not
 *   that of the last brick that had it. The second tells the update the slots that have a lamp list: a brick is in it
 *   as long as it has a slot.
 * - **Several players** ({@link VolumeWindowSets}): those near each other share one set round the middle between them;
 *   one who goes off gets another (picture-groups.ts). The bricks of all sets lie in the one pool: a brick that two of
 *   them hold is kept and lit once and found by both, so nobody's light starts anew when players part or meet. The pool
 *   has room for one player's bricks and some more; where there are more sets than it has room for, level 0 reaches less
 *   far in each.
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three';
import type { StorageTexture } from 'three/webgpu';

import { PerGroup, type PictureGroup } from './picture-groups';
import type { GpuBuffer } from './tracer-gpu';
import { volumeAtWindowEdge, type VolumeWindowBox } from './voxel-light-volume-following';
import { VOLUME_BRICK_CELLS, VOLUME_INDEX_ROWS, VOLUME_INDEX_WIDTH, VOLUME_LEVEL_WINDOWS, volumeCellM, volumeLevelIndexTexel } from './voxel-light-volume-layout';

/** Bricks (of every level) that windows of the layout's size keep at most at a town's views, and that size. */
const SET_BRICKS = 10_000;
const SET_ACROSS = VOLUME_LEVEL_WINDOWS[0]![0];
/** Level 0's window is never narrower than this (bricks). */
const LEAST_ACROSS = 8;

/** Metres a brick of `level` spans. */
export function brickM(level: number): number {
  return volumeCellM(level) * VOLUME_BRICK_CELLS;
}

/** A brick as the windows find it: its level, its place in bricks of that level, its slot (−1: none), and whether light is read from it. */
export interface PlacedBrick {
  readonly level: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly slot: number;
  published: boolean;
}

/** An index of a set of windows as the page keeps it: a word a brick of every level (its slot + 1, or 0), and its rows to upload. */
export class VolumeIndexRows {
  readonly words = new Uint32Array(VOLUME_INDEX_WIDTH * VOLUME_INDEX_ROWS);
  private dirty = new Set<number>();

  /** A brick's word in the index (every level's window, wrapped, stacked by rows). */
  place(level: number, bx: number, by: number, bz: number): number {
    const [x, y] = volumeLevelIndexTexel(level, bx, by, bz);
    return y * VOLUME_INDEX_WIDTH + x;
  }

  /** Brick `b` is found here from now on, by its slot. */
  put(b: PlacedBrick): void {
    this.set(this.place(b.level, b.bx, b.by, b.bz), b.slot + 1);
  }

  /** Brick `b` is not found here any more (its place may be another's by now). */
  forget(b: PlacedBrick): void {
    const i = this.place(b.level, b.bx, b.by, b.bz);
    if (this.words[i] === b.slot + 1) this.set(i, 0);
  }

  private set(i: number, word: number): void {
    if (this.words[i] === word) return;
    this.words[i] = word;
    this.dirty.add(Math.floor(i / VOLUME_INDEX_WIDTH));
  }

  /** The rows changed, handed to `write` and forgotten. */
  flush(write: (words: Uint32Array, rows: ReadonlySet<number>) => void): void {
    if (this.dirty.size === 0) return;
    write(this.words, this.dirty);
    this.dirty = emptied(this.dirty);
  }
}

/** A level's window that went to another place: the corner and size it had (the corner NaN: it held nothing). */
export interface WindowMove<B extends PlacedBrick> {
  readonly set: VolumeWindows<B>;
  readonly level: number;
  readonly was: readonly number[];
  readonly wasDims: readonly number[];
}

/** Whether all of the `n`³ bricks from (x, y, z) on were in the window before it moved. */
export function heldBefore({ was, wasDims }: Pick<WindowMove<PlacedBrick>, 'was' | 'wasDims'>, x: number, y: number, z: number, n: number): boolean {
  return x >= was[0]! && x + n <= was[0]! + wasDims[0]! && y >= was[1]! && y + n <= was[1]! + wasDims[1]! && z >= was[2]! && z + n <= was[2]! + wasDims[2]!;
}

/** Where a set's index lies on the GPU: the slots light is read from, and those with a lamp list. */
export interface VolumeIndexes {
  readonly indexTex: StorageTexture;
  readonly lampIndex: GpuBuffer;
}

/** The windows of every level round one place. */
export class VolumeWindows<B extends PlacedBrick> {
  /** Each level's corner brick (NaN: the window holds nothing) and its size (across, up, along: half as tall as wide), in its bricks. */
  readonly origins = VOLUME_LEVEL_WINDOWS.map(() => [NaN, NaN, NaN]);
  readonly dims = VOLUME_LEVEL_WINDOWS.map(([w, h, d]) => [w, h, d]);
  readonly index = new VolumeIndexRows();
  readonly lampSlots = new VolumeIndexRows();
  /** The bindings the update runs with in these windows, and what they were made of (the update keeps them here). */
  bound: { readonly of: readonly unknown[]; readonly group: unknown } | null = null;
  private readonly boxes: readonly VolumeWindowBox[] = this.origins.map((origin, level) => ({ origin, dims: this.dims[level]! }));

  constructor(
    /** Tells sets apart (0: the first picture's). */
    readonly number: number,
    readonly gpu: VolumeIndexes,
  ) {}

  /** Whether a brick lies in its level's window. */
  holds(level: number, bx: number, by: number, bz: number): boolean {
    const o = this.origins[level]!;
    const d = this.dims[level]!;
    return bx >= o[0]! && by >= o[1]! && bz >= o[2]! && bx < o[0]! + d[0]! && by < o[1]! + d[1]! && bz < o[2]! + d[2]!;
  }

  /** Whether a brick lies in the edge rows of its level's window: those a step of the window takes in. */
  atEdge(b: B): boolean {
    return this.holds(b.level, b.bx, b.by, b.bz) && volumeAtWindowEdge(b, this.boxes[b.level]!);
  }

  /** The box (metres, low and high corner) that all of its windows cover. */
  box(): [number[], number[]] {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    this.origins.forEach((o, level) => {
      const m = brickM(level);
      for (let a = 0; a < 3; a += 1) {
        lo[a] = Math.min(lo[a]!, o[a]! * m);
        hi[a] = Math.max(hi[a]!, (o[a]! + this.dims[level]![a]!) * m);
      }
    });
    return [lo, hi];
  }

  /** Brick `b` is found in these windows, where it lies in them: by its slot, and by its light once it holds its own. */
  put(b: B): void {
    if (b.slot < 0 || !this.holds(b.level, b.bx, b.by, b.bz)) return;
    this.lampSlots.put(b);
    if (b.published) this.index.put(b);
  }

  forget(b: B): void {
    this.lampSlots.forget(b);
    this.index.forget(b);
  }

  /** Every level's window onto `at` (metres), level 0's `across` bricks wide: those that moved. `ground`: the top of what is solid under a point (null: none known). */
  follow(at: readonly number[], across: number, ground: (x: number, z: number) => number | null, moves: WindowMove<B>[]): void {
    const g = ground(at[0]!, at[2]!);
    for (let level = 0; level < this.origins.length; level += 1) this.followLevel(level, at, level === 0 ? across : this.dims[level]![0]!, g, moves);
  }

  private followLevel(level: number, at: readonly number[], across: number, ground: number | null, moves: WindowMove<B>[]): void {
    const m = brickM(level);
    const origin = this.origins[level]!;
    const dims = this.dims[level]!;
    const H = across >> 1;
    const ox = Math.round(at[0]! / m) - (across >> 1);
    const oz = Math.round(at[2]! / m) - (across >> 1);
    // Up: centred on the eye, lowered to keep the ground under a high eye in the window (the eye stays in it).
    const ey = Math.floor(at[1]! / m);
    let oy = ey - (H >> 1);
    const margin = level === 0 ? 2 : 1;
    if (ground !== null) {
      const gb = Math.floor(ground / m);
      if (gb - margin < oy) oy = Math.max(gb - margin, ey - H + margin);
    }
    // Up and down by whole steps past a margin, so an eye bobbing in place does not move it.
    if (across === dims[0] && Number.isFinite(origin[1]!) && Math.abs(oy - origin[1]!) <= margin) oy = origin[1]!;
    if (ox === origin[0] && oy === origin[1] && oz === origin[2] && across === dims[0]) return;
    moves.push({ set: this, level, was: [...origin], wasDims: [...dims] });
    origin[0] = ox;
    origin[1] = oy;
    origin[2] = oz;
    dims[0] = dims[2] = across;
    dims[1] = H;
  }

  /** It is round nobody any more: its windows hold nothing. */
  close(moves: WindowMove<B>[]): void {
    this.origins.forEach((origin, level) => {
      if (Number.isNaN(origin[0]!)) return;
      moves.push({ set: this, level, was: [...origin], wasDims: [...this.dims[level]!] });
      origin.fill(NaN);
    });
  }
}

const NO_MOVES: readonly never[] = [];

/** The sets of windows round the players of a frame's pictures. */
export class VolumeWindowSets<B extends PlacedBrick> {
  readonly sets: PerGroup<VolumeWindows<B>>;
  /** Those that some picture has, the first picture's first. */
  readonly used: VolumeWindows<B>[];
  /** Where the pictures are seen from (metres) and the way each looks (unit): three numbers a picture, the first's first. */
  readonly eyes: number[] = [];
  readonly forwards: number[] = [];
  /** Bricks updated for the first time, whose light is read from the next {@link publish} on. */
  private fresh = new Set<B>();
  /** Stands where the first picture is seen from. */
  private readonly first = new THREE.Camera();
  private readonly view = new THREE.Vector3();
  private readonly at = [0, 0, 0];

  constructor(
    first: VolumeWindows<B>,
    private readonly o: {
      /** Another set, its indexes on the GPU. */
      make(): VolumeWindows<B>;
      drop(set: VolumeWindows<B>): void;
      /** Slots of the pool. */
      readonly slots: number;
      /** The tier's width of level 0's window (bricks). */
      readonly across: number;
      ground(x: number, z: number): number | null;
    },
  ) {
    this.sets = new PerGroup(first, () => o.make(), (set) => o.drop(set));
    this.used = [first];
  }

  /**
   * The windows onto the players: the first picture is seen from `eye` looking along `forward`, further ones by the
   * cameras of `further`. The windows that moved, once all of them did: what lies in none of them now is to be dropped,
   * what came into one to be found in it.
   */
  follow(eye: readonly number[], forward: readonly number[], further: readonly THREE.Camera[]): readonly WindowMove<B>[] {
    this.see(eye, forward, further);
    this.first.position.set(eye[0]!, eye[1]!, eye[2]!);
    this.first.updateMatrixWorld();
    // (A window is half as tall as it is wide: a metre of height counts for two.)
    this.sets.follow([this.first, ...further], (SET_ACROSS / 2) * brickM(0), 2, () => undefined);
    const idle: VolumeWindows<B>[] = [];
    const places: PictureGroup[] = [];
    this.used.length = 0;
    this.sets.each(
      (set, group) => {
        this.used.push(set);
        places.push(group);
      },
      (set) => idle.push(set),
    );
    const across = this.across();
    const moves: WindowMove<B>[] = [];
    places.forEach(({ middle }, n) => this.used[n]!.follow(middle.toArray(this.at), across, this.o.ground, moves));
    for (const set of idle) set.close(moves);
    return moves.length === 0 ? NO_MOVES : moves;
  }

  private see(eye: readonly number[], forward: readonly number[], further: readonly THREE.Camera[]): void {
    this.eyes.length = this.forwards.length = 0;
    this.eyes.push(...eye);
    this.forwards.push(...forward);
    for (const camera of further) {
      const m = camera.matrixWorld.elements;
      this.eyes.push(m[12]!, m[13]!, m[14]!);
      this.forwards.push(...this.view.set(-m[8]!, -m[9]!, -m[10]!).normalize().toArray());
    }
  }

  /** How wide level 0's window is (bricks), so that the bricks of all sets have room in the pool. */
  private across(): number {
    const room = SET_ACROSS * Math.sqrt(this.o.slots / (this.used.length * SET_BRICKS));
    return Math.min(this.o.across, Math.max(LEAST_ACROSS, 2 * Math.floor(room / 2)));
  }

  /** What each set of windows covers (metres). */
  boxes(): ReturnType<VolumeWindows<B>['box']>[] {
    return this.used.map((set) => set.box());
  }

  /** Whether a brick lies in its level's window of any set. */
  hold(level: number, bx: number, by: number, bz: number): boolean {
    for (const set of this.used) if (set.holds(level, bx, by, bz)) return true;
    return false;
  }

  /** The sets whose level-0 window level-0 bricks at `v` along axis `a` may lie in: a bit a set. */
  heldAlong(a: number, v: number): number {
    let bits = 0;
    for (let n = 0; n < this.used.length; n += 1) {
      const { origins, dims } = this.used[n]!;
      if (v >= origins[0]![a]! && v < origins[0]![a]! + dims[0]![a]!) bits |= 1 << n;
    }
    return bits;
  }

  /** Brick `b` took a slot, or came into the windows of a set. */
  put(b: B): void {
    for (const set of this.used) set.put(b);
  }

  /** Brick `b` is gone (its slot still its own). */
  forget(b: B): void {
    this.fresh.delete(b);
    if (b.slot < 0) return;
    for (const set of this.sets.all) set.forget(b);
  }

  /** A brick's first update was dispatched: light is read from it from the next frame on. */
  firstUpdate(b: B): void {
    if (!b.published) this.fresh.add(b);
  }

  /** Light is read from the bricks updated for the first time since the last call. */
  publish(): void {
    for (const b of this.fresh) {
      if (b.slot < 0 || b.published) continue;
      b.published = true;
      this.put(b);
    }
    this.fresh = emptied(this.fresh);
  }

  /** The place in {@link used} of the set in whose windows brick `b` is updated. */
  setOf(b: B): number {
    for (let n = 0; n < this.used.length; n += 1) if (this.used[n]!.holds(b.level, b.bx, b.by, b.bz)) return n;
    return 0;
  }

  /** Whether a brick lies in the edge rows of a window ({@link VolumeWindows.atEdge}). */
  readonly atEdge = (b: B): boolean => this.used.some((set) => set.atEdge(b));

  /** Bytes the indexes take on the page, and those of the further sets on the GPU (the first's are the pool's own). */
  get pageBytes(): number {
    return this.sets.all.length * 2 * INDEX_BYTES;
  }

  get furtherGpuBytes(): number {
    return (this.sets.all.length - 1) * 2 * INDEX_BYTES;
  }
}

const INDEX_BYTES = VOLUME_INDEX_WIDTH * VOLUME_INDEX_ROWS * 4;
