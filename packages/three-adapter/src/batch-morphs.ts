/**
 * Morph targets of characters drawn together: each member of a skinned batch with weights of its own.
 *
 * three binds a mesh's weights for that one mesh, so every head that can smile would need a draw to itself, and a crowd
 * of them a hundred. Here the weights lie in the palette pool (skin-palettes.ts) beside the bones they go with, and each
 * instance of a batch carries where its own begin (attribute-instancing.ts):
 *
 * - Only the weights that are not 0 are there, each with its target's number. A face at rest costs its vertices one
 *   read, and one that smiles as many as it has targets at work, however many it could have.
 * - As a bone's matrix, a weight is there for this frame and for the last one, so the motion vectors know a mouth that
 *   opens from one that is open.
 * - Where the targets move the vertices is a texture of the geometry: a vertex stage may read few storage buffers, and
 *   a batch culled on the GPU reads three already. A model's levels of detail draw the same vertices, and read the same
 *   texture.
 *
 * The arithmetic is three's: a vertex's place and its normal each move by what the target says times its weight, before
 * the bones carry them.
 */
import { residentBytes } from '@thirdlight/shared';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { halfOf } from './half-floats';
import { freshTexture } from './region-texture';
import { MATRIX_FLOATS, paletteHalf, SKIN_DRAW_KEY, SKIN_DRAW_NODES, type SkinDraw } from './skin-draw';
import { texelTexture } from './texel-texture-node';

const TSL: N = TSLTyped;

/** The weights of a mesh's morph targets, as three keeps them (what they are known by is the list itself). */
export type MorphWeights = readonly number[];

/** Such a list in the pool: how many of them follow (in the first float of four), then each as its target's number and its weight. */
const HEAD_FLOATS = 4;
const ENTRY_FLOATS = 2;

/** The pool matrices the weights of a mesh with `targets` morph targets may take, all of them at work. */
export function morphMatrices(targets: number): number {
  return Math.ceil((HEAD_FLOATS + targets * ENTRY_FLOATS) / MATRIX_FLOATS);
}

/** Put those of `weights` that are not 0 into the pool's `floats` at `at`; true when that changed what was there. */
export function writeMorphs(weights: MorphWeights, floats: Float32Array, at: number): boolean {
  let to = at + HEAD_FLOATS;
  let changed = false;
  for (let t = 0; t < weights.length; t += 1) {
    const w = Math.fround(weights[t]!);
    if (w === 0) continue;
    if (floats[to] !== t || floats[to + 1] !== w) {
      floats[to] = t;
      floats[to + 1] = w;
      changed = true;
    }
    to += ENTRY_FLOATS;
  }
  const n = (to - at - HEAD_FLOATS) / ENTRY_FLOATS;
  if (floats[at] !== n) {
    floats[at] = n;
    changed = true;
  }
  return changed;
}

/** Texels a line of a geometry's texture holds, and the most lines it may have (what every WebGPU device takes). */
const LINE_TEXELS = 2048;
const MOST_LINES = 8192;
const TEXEL_FLOATS = 4;

type Deltas = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

/** Where a geometry's morph targets move its vertices, as its batches read it: target by target, vertex by vertex. */
export interface MorphTable {
  readonly texture: THREE.DataTexture;
  /** Texels a target takes, and those of one vertex in it: how far its place moves, then (2) its normal. */
  readonly perTarget: number;
  readonly perVertex: number;
}

interface KeptTable extends MorphTable {
  /** What it was made from: the places' targets, then the normals'. */
  readonly from: readonly Deltas[];
  /** The geometries that draw by it (the last one gone, it goes). */
  readonly users: Set<THREE.BufferGeometry>;
}

/** The tables there are, by the first of the attributes they were made from, and by the geometry that draws by one. */
const tables = new WeakMap<Deltas, KeptTable[]>();
const tableOf = new WeakMap<THREE.BufferGeometry, KeptTable>();
/** The bytes of them all, and how they stop being counted. */
let bytes = 0;
let uncount: (() => void) | null = null;

/** A geometry's targets as a table holds them; null where a batch does not morph it: absolute ones, or colours. */
function targetsOf(geometry: THREE.BufferGeometry): { readonly places: readonly Deltas[]; readonly normals: readonly Deltas[]; readonly count: number } | null {
  const { position: places = [], normal: normals = [], color: colours = [] } = geometry.morphAttributes as Partial<Record<string, Deltas[]>>;
  const count = Math.max(places.length, normals.length);
  if (count === 0 || colours.length > 0 || !geometry.morphTargetsRelative) return null;
  return { places, normals, count };
}

const linesOf = (texels: number): number => Math.ceil(texels / LINE_TEXELS);
const texelsOf = (geometry: THREE.BufferGeometry, targets: { readonly normals: readonly Deltas[]; readonly count: number }): { perVertex: number; perTarget: number } => {
  const perVertex = targets.normals.length > 0 ? 2 : 1;
  return { perVertex, perTarget: geometry.getAttribute('position').count * perVertex };
};

/** Whether a batch can morph `geometry` (relative targets of places and normals, not more than a texture holds). */
export function morphsInBatch(geometry: THREE.BufferGeometry): boolean {
  if (tableOf.has(geometry)) return true;
  const targets = targetsOf(geometry);
  return targets !== null && linesOf(texelsOf(geometry, targets).perTarget * targets.count) <= MOST_LINES;
}

function tableTexture(data: Uint16Array, width: number, lines: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, width, lines, THREE.RGBAFormat, THREE.HalfFloatType);
  t.name = 'morph targets';
  return freshTexture(t);
}

/** The table `geometry`'s batches read (null: {@link morphsInBatch} says no): made once for all that draw its vertices. */
export function morphTableOf(geometry: THREE.BufferGeometry): MorphTable | null {
  const known = tableOf.get(geometry);
  if (known !== undefined) return known;
  const targets = targetsOf(geometry);
  if (targets === null || !morphsInBatch(geometry)) return null;
  const from = [...targets.places, ...targets.normals];
  let alike = tables.get(from[0]!);
  if (alike === undefined) tables.set(from[0]!, (alike = []));
  let table = alike.find((t) => t.from.length === from.length && from.every((a, i) => t.from[i] === a));
  if (table === undefined) {
    const { perVertex, perTarget } = texelsOf(geometry, targets);
    const lines = linesOf(perTarget * targets.count);
    const data = new Uint16Array(lines * LINE_TEXELS * TEXEL_FLOATS);
    targets.places.forEach((a, t) => putDeltas(a, data, t * perTarget, perVertex));
    targets.normals.forEach((a, t) => putDeltas(a, data, t * perTarget + 1, perVertex));
    table = { texture: tableTexture(data, LINE_TEXELS, lines), perTarget, perVertex, from, users: new Set() };
    alike.push(table);
    count(data.byteLength);
  }
  const made = table;
  made.users.add(geometry);
  tableOf.set(geometry, made);
  const gone = (): void => {
    geometry.removeEventListener('dispose', gone);
    tableOf.delete(geometry);
    made.users.delete(geometry);
    if (made.users.size > 0) return;
    alike.splice(alike.indexOf(made), 1);
    made.texture.dispose();
    count(-(made.texture.image.data as Uint16Array).byteLength);
  };
  geometry.addEventListener('dispose', gone);
  return made;
}

function count(more: number): void {
  bytes += more;
  if (bytes > 0) uncount ??= residentBytes.register('sceneObjects', () => bytes);
  else {
    uncount?.();
    uncount = null;
  }
}

const float = new Float32Array(1);
const bits = new Uint32Array(float.buffer);

/** A target's movement of each vertex into `data`, from its texel `first` on, a vertex every `step`. */
function putDeltas(a: Deltas, data: Uint16Array, first: number, step: number): void {
  for (let v = 0; v < a.count; v += 1) {
    const o = (first + v * step) * TEXEL_FLOATS;
    for (let c = 0; c < 3; c += 1) {
      float[0] = a.getComponent(v, c);
      // (Most of a face's targets leave most of its vertices where they are.)
      if (float[0] !== 0) data[o + c] = halfOf(float[0], bits[0]!);
    }
  }
}

/** Bound where a draw's members have no morph targets (never read). */
const NO_TARGETS = tableTexture(new Uint16Array(TEXEL_FLOATS), 1, 1);
const texels: N = texelTexture(NO_TARGETS);
const drawnTable = (object: THREE.Object3D | undefined): MorphTable | null => (object?.userData[SKIN_DRAW_KEY] as SkinDraw | undefined)?.morphs ?? null;
/** The drawn batch's texels a target, and on the way the texture its build binds; and its texels a vertex. */
const perTarget: N = TSL.uniform(0, 'uint').onObjectUpdate(({ object }: { object?: THREE.Object3D }) => {
  const table = drawnTable(object);
  texels.value = table?.texture ?? NO_TARGETS;
  return table?.perTarget ?? 0;
});
const perVertex: N = TSL.uniform(1, 'uint').onObjectUpdate(({ object }: { object?: THREE.Object3D }) => drawnTable(object)?.perVertex ?? 1);

/**
 * Vertex stage of a skinned batch, in a `Fn`: `position` and `normal` (null: not asked for) of this vertex moved by the
 * morph targets of its instance, whose weights begin at matrix `base` (a `uint` node) of the pool's half for this frame
 * (`previous`: last frame's).
 */
export function morphed(base: N, previous: boolean, position: N, normal: N | null): { readonly position: N; readonly normal: N | null } {
  const { palettes } = SKIN_DRAW_NODES;
  // Variables of their own: a varying three writes where it is first named would be written in every turn of the loop.
  const place = TSL.vec3(position).toVar();
  const up = normal === null ? null : TSL.vec3(normal).toVar();
  const head = paletteHalf(SKIN_DRAW_NODES, previous).add(base).mul(4).toVar();
  const working = TSL.uint(palettes.element(head).x).toVar();
  TSL.Loop({ start: TSL.uint(0), end: working, type: 'uint', condition: '<' }, ({ i }: { i: N }) => {
    const two = palettes.element(head.add(1).add(i.shiftRight(1))).toVar();
    const entry = i.bitAnd(1).equal(0).select(two.xy, two.zw).toVar();
    const at = TSL.uint(entry.x).mul(perTarget).add(TSL.vertexIndex.mul(perVertex)).toVar();
    const moves = (texel: N): N => texels.load(TSL.ivec2(texel.mod(LINE_TEXELS), texel.div(LINE_TEXELS))).xyz.mul(entry.y);
    place.addAssign(moves(at));
    if (up === null) return;
    TSL.If(perVertex.greaterThan(1), () => {
      up.addAssign(moves(at.add(1)));
    });
  });
  return { position: place, normal: up };
}

/**
 * The shader's arithmetic in JS (the proof of the port): vertex `v` at `position` (and its `normal`) moved by the
 * weights at matrix `base` of the pool's `floats` (the frame value `frame`), as `table` says.
 */
export function morphedFromPool(floats: Float32Array, frame: number, base: number, table: MorphTable, v: number, previous: boolean, position: THREE.Vector3, normal?: THREE.Vector3): void {
  const half = frame & 1;
  const head = ((previous ? 1 - half : half) * (frame >>> 1) + base) * MATRIX_FLOATS;
  const data = table.texture.image.data as Uint16Array;
  for (let i = 0; i < floats[head]!; i += 1) {
    const entry = head + HEAD_FLOATS + i * ENTRY_FLOATS;
    const at = (floats[entry]! * table.perTarget + v * table.perVertex) * TEXEL_FLOATS;
    const move = (out: THREE.Vector3, o: number): void => void out.addScaledVector(new THREE.Vector3(...[0, 1, 2].map((c) => THREE.DataUtils.fromHalfFloat(data[o + c]!))), floats[entry + 1]!);
    move(position, at);
    if (normal !== undefined && table.perVertex > 1) move(normal, at + TEXEL_FLOATS);
  }
}
