/**
 * The tracer's object sections: generated architecture (boxes with their
 * real thickness and flat triangles, from the same generator that makes
 * their colliders) and imported static models (distance-field brick sets
 * placed by instances). Each section is a uniform grid over its items'
 * world boxes, walked cell by cell; a cell lists the items that overlap it.
 *
 * Layouts (word offsets):
 *
 * - grid record (`GRID_WORDS`): 0–2 origin, 3 cell size (m), 4–6 cells per
 *   axis, 7 the cells' list starts (cells + 1 words), 8 the lists, 9 the
 *   items, 10 the item count, 11 the item stride;
 * - an architecture item (`ARCH_ITEM_WORDS`): 0 its shape (`ARCH_BOX`: then
 *   1–12 world → unit-box map; `ARCH_TRIANGLE`: 1–9 its corners), 13 its
 *   light layers;
 * - a model instance (`INSTANCE_WORDS`): 0–11 world → model root map, 12
 *   its brick set's record, 13–18 its world box (min xyz, max xyz): a ray
 *   that misses the box skips the map and the set's words; 19 its light
 *   layers (a shadow ray of a light whose caster mask shares none passes it);
 * - a brick set's record (`SET_WORDS`): 0–2 the field's first sample, 3
 *   voxel, 4 band, 5–7 bricks per axis, 8 the brick table (an i32 per
 *   brick: sample block, or OUTSIDE / INSIDE), 9 the set's first sample
 *   block in the brick atlas, 10 the set's index.
 *
 * The sample blocks (9³ bytes each) live in a brick atlas, a 3D texture of
 * blocks side by side (`brickAtlasOrigin`): the GPU reads a distance with
 * one filtered texture sample instead of eight word loads.
 */
import { DISTANCE_BRICK_CELLS, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, LIGHT_LAYERS_ALL, type DistanceBrickSet } from '@thirdlight/project-model';

import { runSteps, type Steps } from './steps';
import { Words, invertAffine, putAffine, worldToLocalOf, type Affine } from './tracer-words';

export const GRID_WORDS = 12;
/** Where a grid's record says where its items are. */
export const GRID_ITEMS_WORD = 9;
export const ARCH_ITEM_WORDS = 14;
export const ARCH_BOX = 0;
export const ARCH_TRIANGLE = 1;
export const INSTANCE_WORDS = 20;
/** Where an instance's words hold its light layers. */
export const INSTANCE_LAYERS_WORD = 19;
export const SET_WORDS = 12;
/** Sample blocks along each side of the brick atlas at most (a 3D texture's default size limit is 2048 texels). */
export const ATLAS_AXIS_BLOCKS = Math.floor(2048 / DISTANCE_BRICK_SIDE);

/** Every placed set's sample blocks, side by side in a 3D texture (r8unorm; `size` texels per axis). */
export interface BrickAtlas {
  readonly data: Uint8Array;
  readonly size: readonly [number, number, number];
  /** Blocks along x and y (z grows as needed). */
  readonly blocksPerAxis: number;
}

/** The atlas texel at which sample block `g` starts. */
export function brickAtlasOrigin(g: number, blocksPerAxis: number): [number, number, number] {
  const S = DISTANCE_BRICK_SIDE;
  return [(g % blocksPerAxis) * S, (Math.floor(g / blocksPerAxis) % blocksPerAxis) * S, Math.floor(g / (blocksPerAxis * blocksPerAxis)) * S];
}
/** Grid cells per item at most, on average (a cell lists a few items). */
const CELLS_PER_ITEM = 2;
/** Cells per grid axis at most. */
const GRID_AXIS_MAX = 256;
/** Boxes a step of a grid takes. */
const GRID_STEP_BOXES = 512;

type V3 = [number, number, number];

/** A box of generated architecture: its centre, half extents and rotation (quaternion xyzw), in world space. */
export interface TraceBox {
  center: readonly number[];
  half: readonly number[];
  rotation: readonly number[];
}

/** Generated architecture as the tracer takes it. */
export interface TraceArchitecture {
  boxes: readonly TraceBox[];
  /** Flat pieces (floors, roofs) as world triangles, nine floats each. */
  triangles: Float32Array;
  /** Each item's light layers, boxes then triangles (absent: every layer). */
  layers?: readonly number[];
}

/** One placed brick set: the model's world → root map and the set (sets shared by instances are stored once). */
export interface TraceModelInstance {
  worldToLocal: Affine;
  set: DistanceBrickSet;
  /** Its object's light layers (absent: every layer). */
  layers?: number;
}

/**
 * A uniform grid over the first `n` of `boxes` (six numbers each: min xyz, max xyz) as words: its record, its cells'
 * list starts and the lists. `place` says where so many go (-1: nowhere: null). A listed box is named by its place, or
 * by `names`; the items it stands for are `itemWords` words each, one after another from `items` on (null: right
 * behind these words).
 */
export function gridWords(place: (words: number) => number, boxes: ArrayLike<number>, n: number, items: number | null, itemWords: number, names: ArrayLike<number> | null = null): { readonly at: number; readonly words: Uint32Array } | null {
  return runSteps(gridSteps(place, boxes, n, items, itemWords, names));
}

/** `gridWords` in steps; `boxes` and `names` stay as they are until its end. */
export function* gridSteps(place: (words: number) => number, boxes: ArrayLike<number>, n: number, items: number | null, itemWords: number, names: ArrayLike<number> | null = null): Steps<{ readonly at: number; readonly words: Uint32Array } | null> {
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n * 6; i += 6) {
    for (let k = 0; k < 3; k += 1) {
      if (boxes[i + k]! < lo[k]!) lo[k] = boxes[i + k]!;
      if (boxes[i + k + 3]! > hi[k]!) hi[k] = boxes[i + k + 3]!;
    }
  }
  const ext: V3 = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const largest = Math.max(ext[0], ext[1], ext[2], 1e-3);
  const volume = Math.max(ext[0], 1e-3) * Math.max(ext[1], 1e-3) * Math.max(ext[2], 1e-3);
  const cs = Math.max(Math.cbrt(volume / (n * CELLS_PER_ITEM)), largest / GRID_AXIS_MAX);
  const dims = ext.map((e) => Math.max(1, Math.ceil(e / cs))) as V3;
  const [dx, dy] = dims;
  const cells = dx * dy * dims[2];
  // The cells each box lies in: their first and last along each axis.
  const range = new Int32Array(n * 6);
  const counts = new Uint32Array(cells + 1);
  for (let i = 0; i < n * 6; i += 6) {
    if (i % (GRID_STEP_BOXES * 6) === 0) yield;
    for (let k = 0; k < 3; k += 1) {
      range[i + k] = Math.max(0, Math.floor((boxes[i + k]! - lo[k]!) / cs));
      range[i + k + 3] = Math.min(dims[k]! - 1, Math.floor((boxes[i + k + 3]! - lo[k]!) / cs));
    }
    for (let z = range[i + 2]!; z <= range[i + 5]!; z += 1) for (let y = range[i + 1]!; y <= range[i + 4]!; y += 1) for (let x = range[i]!; x <= range[i + 3]!; x += 1) counts[(z * dy + y) * dx + x + 1]! += 1;
  }
  yield;
  for (let c = 0; c < cells; c += 1) counts[c + 1]! += counts[c]!;
  const u = new Uint32Array(GRID_WORDS + cells + 1 + counts[cells]!);
  const at = place(u.length);
  if (at < 0) return null;
  const starts = at + GRID_WORDS;
  const list = starts + cells + 1;
  const f = new Float32Array(u.buffer);
  for (let k = 0; k < 3; k += 1) {
    f[k] = lo[k]!;
    u[4 + k] = dims[k]!;
  }
  f[3] = cs;
  u[7] = starts;
  u[8] = list;
  u[GRID_ITEMS_WORD] = items ?? at + u.length;
  u[10] = n;
  u[11] = itemWords;
  u.set(counts, GRID_WORDS);
  const to = list - at;
  for (let i = 0; i < n; i += 1) {
    if (i % GRID_STEP_BOXES === 0) yield;
    const r = i * 6;
    const name = names === null ? i : names[i]!;
    for (let z = range[r + 2]!; z <= range[r + 5]!; z += 1) for (let y = range[r + 1]!; y <= range[r + 4]!; y += 1) for (let x = range[r]!; x <= range[r + 3]!; x += 1) {
      const c = (z * dy + y) * dx + x;
      u[to + counts[c]!] = name;
      counts[c]! += 1;
    }
  }
  return { at, words: u };
}

/** The grid over `boxes` at the end of `w` with its items' words behind it (the header slot gets their count and its record). */
function packGrid(w: Words, slot: number, boxes: readonly number[][], itemWords: number, writeItem: (at: number, i: number) => void): void {
  const n = boxes.length;
  w.setU(slot, n);
  if (n === 0) {
    w.setU(slot + 1, 0);
    return;
  }
  const { at, words } = gridWords((length) => w.alloc(length), boxes.flat(), n, null, itemWords)!;
  w.setU(slot + 1, at);
  w.views(at, words.length).u.set(words);
  const items = w.alloc(n * itemWords);
  for (let i = 0; i < n; i += 1) writeItem(items + i * itemWords, i);
}

/** A set's words for `at`, its sample blocks from `firstBlock` on in the atlas: its record, then its brick table. */
export function brickSetWords(at: number, s: DistanceBrickSet, firstBlock: number, index: number): Uint32Array {
  const u = new Uint32Array(SET_WORDS + s.bricks.length);
  const f = new Float32Array(u.buffer);
  for (let k = 0; k < 3; k += 1) {
    f[k] = s.min[k]!;
    u[5 + k] = s.dims[k]!;
  }
  f[3] = s.voxel;
  f[4] = s.band;
  u[8] = at + SET_WORDS;
  u[9] = firstBlock;
  u[10] = index;
  u.set(s.bricks, SET_WORDS);
  return u;
}

/** An instance's words at `i` of `u` (`f`: the same as floats): `set`, its set's record, and its world box. */
export function putInstance(u: Uint32Array, f: Float32Array, i: number, worldToLocal: Affine, set: number, min: readonly number[], max: readonly number[], layers: number): void {
  for (let k = 0; k < 12; k += 1) f[i + k] = worldToLocal[k] ?? 0;
  u[i + 12] = set;
  for (let k = 0; k < 3; k += 1) {
    f[i + 13 + k] = min[k]!;
    f[i + 16 + k] = max[k]!;
  }
  u[i + INSTANCE_LAYERS_WORD] = layers;
}

/** The world box of a local box [lo, hi] through a local → world map. */
function worldBox(toWorld: readonly number[], lo: readonly number[], hi: readonly number[]): number[] {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c += 1) {
    const p = [c & 1 ? hi[0]! : lo[0]!, c & 2 ? hi[1]! : lo[1]!, c & 4 ? hi[2]! : lo[2]!];
    for (let r = 0; r < 3; r += 1) {
      const v = toWorld[r * 4]! * p[0]! + toWorld[r * 4 + 1]! * p[1]! + toWorld[r * 4 + 2]! * p[2]! + toWorld[r * 4 + 3]!;
      out[r] = Math.min(out[r]!, v);
      out[r + 3] = Math.max(out[r + 3]!, v);
    }
  }
  return out;
}

/** The architecture section (the header slot gets the item count and the grid record). */
export function packArchitecture(w: Words, slot: number, arch: TraceArchitecture | undefined): void {
  const boxes = arch?.boxes ?? [];
  const tris = arch?.triangles ?? new Float32Array(0);
  const nt = Math.floor(tris.length / 9);
  const maps = boxes.map((b) => worldToLocalOf(b.center, b.rotation, b.half));
  const bounds = [
    ...maps.map((m) => worldBox(invertAffine(m), [-1, -1, -1], [1, 1, 1])),
    ...Array.from({ length: nt }, (_, i) => {
      const t = tris.subarray(i * 9, i * 9 + 9);
      return [Math.min(t[0]!, t[3]!, t[6]!), Math.min(t[1]!, t[4]!, t[7]!), Math.min(t[2]!, t[5]!, t[8]!), Math.max(t[0]!, t[3]!, t[6]!), Math.max(t[1]!, t[4]!, t[7]!), Math.max(t[2]!, t[5]!, t[8]!)];
    }),
  ];
  packGrid(w, slot, bounds, ARCH_ITEM_WORDS, (at, i) => {
    w.setU(at + 13, arch?.layers?.[i] ?? LIGHT_LAYERS_ALL);
    if (i < maps.length) {
      w.setU(at, ARCH_BOX);
      putAffine(w, at + 1, maps[i]!);
    } else {
      w.setU(at, ARCH_TRIANGLE);
      const t = tris.subarray((i - maps.length) * 9, (i - maps.length) * 9 + 9);
      for (let k = 0; k < 9; k += 1) w.setF(at + 1 + k, t[k]!);
    }
  });
}

/** The models section: each distinct brick set once, then the instances in their grid; the sets' samples go to the atlas. */
export function packModelInstances(w: Words, slot: number, instances: readonly TraceModelInstance[]): BrickAtlas {
  const setAt = new Map<DistanceBrickSet, number>();
  let blocks = 0;
  for (const { set } of instances) {
    if (setAt.has(set)) continue;
    const words = brickSetWords(w.end, set, blocks, setAt.size);
    const at = w.alloc(words.length);
    w.views(at, words.length).u.set(words);
    setAt.set(set, at);
    blocks += set.samples.length / DISTANCE_BRICK_SAMPLES;
  }
  const bounds = instances.map((inst) => {
    const s = inst.set;
    const size = s.voxel * DISTANCE_BRICK_CELLS;
    return worldBox(invertAffine(inst.worldToLocal), s.min, [s.min[0]! + s.dims[0]! * size, s.min[1]! + s.dims[1]! * size, s.min[2]! + s.dims[2]! * size]);
  });
  packGrid(w, slot, bounds, INSTANCE_WORDS, (at, i) => {
    const { worldToLocal, set, layers } = instances[i]!;
    const { u, f } = w.views(at, INSTANCE_WORDS);
    putInstance(u, f, 0, worldToLocal, setAt.get(set)!, bounds[i]!.slice(0, 3), bounds[i]!.slice(3), layers ?? LIGHT_LAYERS_ALL);
  });
  return packBrickAtlas([...setAt.keys()], blocks);
}

/**
 * Sample blocks of a set side by side along x, as a texture's texels take them (`width` texels a row, `side` rows a
 * slice): `count` of `samples`' from the `from`th on, the first at texel (`x`, `y`, `z`).
 */
export function putSampleBlocks(data: Uint8Array, width: number, side: number, [x0, y0, z0]: readonly [number, number, number], samples: Uint8Array, from: number, count: number): void {
  const S = DISTANCE_BRICK_SIDE;
  let at = from * DISTANCE_BRICK_SAMPLES;
  for (let b = 0; b < count; b += 1) {
    // Byte by byte: a row is nine of them, and a view made to copy each costs many times the copy.
    for (let z = 0; z < S; z += 1) {
      for (let y = 0; y < S; y += 1) {
        const to = ((z0 + z) * side + y0 + y) * width + x0 + b * S;
        for (let x = 0; x < S; x += 1) data[to + x] = samples[at++]!;
      }
    }
  }
}

/** The sets' sample blocks in atlas order (a set's blocks follow each other). */
function packBrickAtlas(sets: readonly DistanceBrickSet[], blocks: number): BrickAtlas {
  const S = DISTANCE_BRICK_SIDE;
  const A = Math.max(1, Math.min(ATLAS_AXIS_BLOCKS, Math.ceil(Math.sqrt(blocks))));
  const size: [number, number, number] = [Math.min(blocks, A) * S || 1, Math.min(Math.ceil(blocks / A), A) * S || 1, Math.ceil(blocks / (A * A)) * S || 1];
  const data = new Uint8Array(size[0] * size[1] * size[2]);
  let g = 0;
  for (const s of sets) for (let b = 0; b < s.samples.length / DISTANCE_BRICK_SAMPLES; b += 1, g += 1) putSampleBlocks(data, size[0], size[1], brickAtlasOrigin(g, A), s.samples, b, 1);
  return { data, size, blocksPerAxis: A };
}
