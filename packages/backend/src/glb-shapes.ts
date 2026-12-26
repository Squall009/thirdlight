/**
 * A GLB's meshes as the mesh simplifier reads them: a primitive's triangles,
 * where its vertices stand, and what else they carry that a coarser version
 * should keep (normals, texture coordinates).
 *
 * A mesh that bones move is read in a bent pose, every joint turned its own
 * way, with the places of its vertices at rest and in a second pose among what
 * they carry. Which rows of vertices a body folds along does not show at rest
 * where it is straight there (a tail, a forearm), and a coarse version is as
 * far from the full one as it gets when it bends: judged at rest alone, a
 * straight tail would be left with no rows at all and called perfect.
 *
 * How far its morph targets move a vertex is carried as well, for the same
 * reason: closed lips are a plain surface at rest, and need all their rows to
 * open.
 */
import type { SimplifyMeshInput } from '@thirdlight/asset-pipeline';
import { composeMat4, invertMat4, isPlainObject, mat4, mulberry32, type Mat4 } from '@thirdlight/shared';

export type Json = Record<string, unknown>;
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const FLOAT = 5126;
const U8 = 5121;
const U16 = 5123;
const U32 = 5125;
/** Bytes a component takes, and what a normalized one is divided by. */
export const COMPONENT: Readonly<Record<number, { bytes: number; whole: number }>> = { [U8]: { bytes: 1, whole: 0xff }, [U16]: { bytes: 2, whole: 0xffff }, [U32]: { bytes: 4, whole: 0xffffffff }, [FLOAT]: { bytes: 4, whole: 1 } };

/**
 * How much a vertex's looks count against its place: a normal turned right round, or a texture coordinate moved across
 * the whole picture (which its seams already hold), as moving it by this share of the mesh's extent.
 */
const NORMAL_WEIGHT = 0.5;
const UV_WEIGHT = 0.25;
/** How far each joint is turned in a bent pose, about an axis of its own (neighbours by half as much again against each other). */
const BEND_RADIANS = (30 * Math.PI) / 180;

/** The lists of what morph targets do a vertex carries at most: the simplifier takes 32 numbers a vertex, and normals, texture coordinates and two poses are 11. */
const MORPH_MIXES = 7;

/** A GLB's two chunks, and the node each node hangs on. */
export interface GlbFile {
  readonly json: Json;
  readonly bin: Uint8Array;
  readonly parentOf: ReadonlyMap<number, number>;
}

export function glbFile(json: Json, bin: Uint8Array): GlbFile {
  const parentOf = new Map<number, number>();
  list(json['nodes']).forEach((n, i) => {
    if (isPlainObject(n)) for (const c of list(n['children'])) if (typeof c === 'number') parentOf.set(c, i);
  });
  return { json, bin, parentOf };
}

/** Where an accessor's first element is in the binary chunk. */
export function byteOffsetOf(view: Json, accessor: Json): number {
  return ((view['byteOffset'] as number | undefined) ?? 0) + ((accessor['byteOffset'] as number | undefined) ?? 0);
}

/** An accessor's numbers (a normalized integer as the fraction it stands for), or why they cannot be read. */
function numbersOf(file: GlbFile, index: unknown, components: number, componentTypes: readonly number[]): Float64Array | string {
  const acc = typeof index === 'number' ? list(file.json['accessors'])[index] : undefined;
  if (!isPlainObject(acc)) return 'an accessor is missing';
  if (!componentTypes.includes(acc['componentType'] as number)) return componentTypes.includes(FLOAT) ? 'its positions are not plain floats' : 'its indices are not integers';
  const { sparse } = acc;
  // Without data of its own it is zeros, but for those its sparse part gives.
  const data = acc['bufferView'] === undefined ? new Float64Array((acc['count'] as number) * components) : packed(file, acc, components);
  if (typeof data === 'string' || !isPlainObject(sparse)) return data;
  const { count } = sparse;
  const places = packed(file, { ...(isPlainObject(sparse['indices']) ? sparse['indices'] : {}), count }, 1);
  const values = packed(file, { ...(isPlainObject(sparse['values']) ? sparse['values'] : {}), count, componentType: acc['componentType'], normalized: acc['normalized'] }, components);
  if (typeof places === 'string') return places;
  if (typeof values === 'string') return values;
  places.forEach((to, i) => data.set(values.subarray(i * components, (i + 1) * components), to * components));
  return data;
}

/** The numbers a block of the binary chunk holds (`acc`: where, how many and of what type), or why they cannot be read. */
function packed({ json, bin }: GlbFile, acc: Json, components: number): Float64Array | string {
  const type = acc['componentType'] as number;
  const bv = list(json['bufferViews'])[acc['bufferView'] as number];
  if (!isPlainObject(bv) || (bv['buffer'] ?? 0) !== 0 || bv['extensions'] !== undefined) return "its data is not in the file's binary chunk";
  const { bytes: size, whole } = COMPONENT[type]!;
  const stride = typeof bv['byteStride'] === 'number' ? bv['byteStride'] : size * components;
  const start = byteOffsetOf(bv, acc);
  const count = acc['count'] as number;
  if (!Number.isInteger(count) || count < 0 || start + (count - 1) * stride + size * components > bin.byteLength) return 'an accessor runs past the binary chunk';
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const unit = acc['normalized'] === true ? 1 / whole : 1;
  const data = new Float64Array(count * components);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < components; c++) {
      const at = start + i * stride + c * size;
      data[i * components + c] = (type === FLOAT ? view.getFloat32(at, true) : size === 1 ? view.getUint8(at) : size === 2 ? view.getUint16(at, true) : view.getUint32(at, true)) * unit;
    }
  }
  return data;
}

/** A pose: what it does to what each joint of a skin carries, in the space of the meshes (column-major 4×4). */
type Pose = readonly Mat4[];

/**
 * Two bent poses of a skin (null: where its joints stand at rest cannot be read). Each joint is turned about its own
 * place and goes where the joint above it takes that place, so the body stays whole and about as large as it is.
 */
export function bentPoses(file: GlbFile, skin: unknown): readonly [Pose, Pose] | null {
  if (!isPlainObject(skin)) return null;
  const joints = list(skin['joints']) as number[];
  const binds = numbersOf(file, skin['inverseBindMatrices'], 16, [FLOAT]);
  if (typeof binds === 'string' || binds.length !== joints.length * 16) return null;
  const places = joints.map((_, j) => invertMat4(mat4(), binds.subarray(j * 16, j * 16 + 16)).subarray(12, 15));
  if (!places.every((p) => p.every(Number.isFinite))) return null;
  const slotOf = new Map(joints.map((node, j) => [node, j]));
  const bend = (seed: number): Pose => {
    const random = mulberry32(seed);
    const pose = joints.map((): Mat4 => {
      const up = random() * 2 - 1;
      const [round, out, half] = [random() * Math.PI * 2, Math.sqrt(1 - up * up), Math.sin(BEND_RADIANS / 2)];
      return composeMat4(mat4(), [0, 0, 0], [Math.cos(round) * out * half, Math.sin(round) * out * half, up * half, Math.cos(BEND_RADIANS / 2)], [1, 1, 1]);
    });
    const placed = new Set<number>();
    const place = (j: number): void => {
      if (placed.has(j)) return;
      placed.add(j);
      let above = file.parentOf.get(joints[j]!);
      for (let n = 0; above !== undefined && !slotOf.has(above) && n < file.parentOf.size; n++) above = file.parentOf.get(above);
      const at = places[j]!;
      const from = above === undefined ? undefined : slotOf.get(above);
      if (from !== undefined) place(from);
      const [to, turned] = [from === undefined ? [...at] : moved(pose[from]!, at, 0), moved(pose[j]!, at, 0)];
      for (let c = 0; c < 3; c++) pose[j]![12 + c] = to[c]! - turned[c]!;
    };
    joints.forEach((_, j) => place(j));
    return pose;
  };
  return [bend(1), bend(2)];
}

/** A point of `points` (its first number at `at`) through a matrix. */
function moved(m: ArrayLike<number>, points: ArrayLike<number>, at: number): [number, number, number] {
  const x = points[at]!, y = points[at + 1]!, z = points[at + 2]!;
  return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
}

/** Where a pose puts the vertices, each carried by up to four joints by their weights (one nothing carries stays). */
function posed(positions: Float32Array, by: Float64Array, weights: Float64Array, pose: Pose): Float32Array {
  const out = new Float32Array(positions.length);
  for (let v = 0; v * 3 < positions.length; v++) {
    const sum = [0, 0, 0];
    let all = 0;
    for (let k = v * 4; k < v * 4 + 4; k++) {
      const m = pose[by[k]!];
      const w = weights[k]!;
      if (w === 0 || m === undefined) continue;
      const p = moved(m, positions, v * 3);
      for (let c = 0; c < 3; c++) sum[c]! += w * p[c]!;
      all += w;
    }
    for (let c = 0; c < 3; c++) out[v * 3 + c] = all > 0 ? sum[c]! / all : positions[v * 3 + c]!;
  }
  return out;
}

/** A primitive as the simplifier reads it. */
export interface PrimitiveShape {
  readonly mesh: SimplifyMeshInput;
  /** Where its vertices stand at rest. */
  readonly rest: Float32Array;
}

/** One primitive's readable geometry, or why it cannot be simplified (`poses`: how its skin bends; null: bones do not move it). */
export function primitiveShape(file: GlbFile, prim: unknown, poses: readonly [Pose, Pose] | null): PrimitiveShape | string {
  if (!isPlainObject(prim)) return 'a primitive is not an object';
  if (prim['mode'] !== undefined && prim['mode'] !== 4) return 'it draws lines or points';
  if (isPlainObject(prim['extensions']) && Object.keys(prim['extensions']).some((k) => /draco|compression/i.test(k))) return 'its geometry is compressed';
  const attrs = isPlainObject(prim['attributes']) ? prim['attributes'] : {};
  const acc = list(file.json['accessors'])[attrs['POSITION'] as number];
  if (!isPlainObject(acc) || acc['type'] !== 'VEC3') return 'it has no xyz positions';
  const read3 = numbersOf(file, attrs['POSITION'], 3, [FLOAT]);
  if (typeof read3 === 'string') return read3;
  const rest = new Float32Array(read3);
  const count = rest.length / 3;
  let indices: Uint32Array | null = null;
  if (prim['indices'] !== undefined) {
    const idx = numbersOf(file, prim['indices'], 1, [U8, U16, U32]);
    if (typeof idx === 'string') return idx;
    if (idx.some((i) => i >= count)) return 'an index points past its vertices';
    indices = new Uint32Array(idx);
  }
  const moves: Float64Array[] = [];
  for (const t of list(prim['targets'])) {
    // (One of normals alone moves no vertex.)
    if (!isPlainObject(t) || t['POSITION'] === undefined) continue;
    const by = numbersOf(file, t['POSITION'], 3, [FLOAT]);
    if (typeof by === 'string') return by;
    if (by.length !== rest.length) return 'a morph target is not of its vertices';
    moves.push(by);
  }
  // What else a vertex carries counts where the file has it.
  const read = (name: string, components: number, types: readonly number[]): Float64Array | null => {
    const data = numbersOf(file, attrs[name], components, types);
    return typeof data === 'string' || data.length !== count * components ? null : data;
  };
  const carried: Carried[] = [];
  const normals = read('NORMAL', 3, [FLOAT]);
  if (normals !== null) carried.push({ data: normals, size: 3, weight: NORMAL_WEIGHT });
  const uvs = read('TEXCOORD_0', 2, [FLOAT, U8, U16]);
  if (uvs !== null) carried.push({ data: uvs, size: 2, weight: UV_WEIGHT });
  const by = poses === null ? null : read('JOINTS_0', 4, [U8, U16]);
  const weights = poses === null ? null : read('WEIGHTS_0', 4, [FLOAT, U8, U16]);
  let positions: Float32Array = rest;
  let otherwise: Float32Array[] = [];
  if (poses !== null && by !== null && weights !== null) {
    const [bent, other] = poses.map((p) => posed(rest, by, weights, p));
    positions = bent!;
    otherwise = [rest, other!];
  }
  // The simplifier measures places as shares of the extent: these as well.
  const extent = Math.max(...sizeOf([positions]));
  const area = areaOf(positions, indices) / extent ** 2;
  const carry = (places: Float32Array | Float64Array, weight: Carried['weight']): void => void carried.push({ data: places.map((x) => x / extent), size: 3, weight });
  if (area > 0) for (const p of mixed(moves)) carry(p, (triangles) => weightOfMoves(area, triangles));
  if (extent > 0) for (const p of otherwise) carry(p, 1);
  return { mesh: { positions, indices, ...(carried.length > 0 ? { attributes: woven(carried, count) } : {}) }, rest };
}

/**
 * How much what moves a vertex must count for a level of so many triangles to be as far off by it as by its place, on
 * a surface of `area` (a share of its extent squared). The simplifier adds up what a value is off by over the triangles
 * a vertex stands for, where it takes the mean for places: a vertex of the level stands for two triangles of it, and
 * each of the full mesh's counts at three corners.
 */
function weightOfMoves(area: number, triangles: number): number {
  return Math.sqrt(triangles / (2 * 3 * area));
}

/** The area of a triangle list (null: the vertices in order). */
function areaOf(positions: Float32Array, indices: Uint32Array | null): number {
  const corners = indices?.length ?? positions.length / 3;
  const at = (corner: number, axis: number): number => positions[(indices?.[corner] ?? corner) * 3 + axis]!;
  const side = (from: number, to: number): [number, number, number] => [at(to, 0) - at(from, 0), at(to, 1) - at(from, 1), at(to, 2) - at(from, 2)];
  let area = 0;
  for (let t = 0; t + 2 < corners; t += 3) {
    const [ux, uy, uz] = side(t, t + 1);
    const [vx, vy, vz] = side(t, t + 2);
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return area;
}

/**
 * What morph targets do to the vertices, in at most {@link MORPH_MIXES} lists: a few targets as they are; of more, each is
 * in every mix, forwards or backwards by chance, so that what a coarser mesh is off by in the mixes together is on
 * average what it is off by in all the targets together.
 */
function mixed(moves: readonly Float64Array[]): Float64Array[] {
  if (moves.length <= MORPH_MIXES) return [...moves];
  const random = mulberry32(1);
  const mixes = Array.from({ length: MORPH_MIXES }, () => new Float64Array(moves[0]!.length));
  for (const by of moves) for (const mix of mixes) {
    const share = (random() < 0.5 ? -1 : 1) / Math.sqrt(MORPH_MIXES);
    for (let i = 0; i < mix.length; i++) mix[i]! += by[i]! * share;
  }
  return mixes;
}

/** Something every vertex carries: its numbers, how many a vertex, and how much each counts. */
interface Carried {
  readonly data: ArrayLike<number>;
  readonly size: number;
  readonly weight: number | ((triangles: number) => number);
}

/** All that the vertices carry in one array, vertex by vertex. */
function woven(carried: readonly Carried[], count: number): NonNullable<SimplifyMeshInput['attributes']> {
  const stride = carried.reduce((n, r) => n + r.size, 0);
  const data = new Float32Array(count * stride);
  let at = 0;
  for (const r of carried) {
    for (let v = 0; v < count; v++) for (let c = 0; c < r.size; c++) data[v * stride + at + c] = r.data[v * r.size + c]!;
    at += r.size;
  }
  return { data, stride, weights: (triangles) => carried.flatMap(({ size, weight }) => new Array<number>(size).fill(typeof weight === 'number' ? weight : weight(triangles))) };
}

/** The size of the box round some positions, along each axis. */
export function sizeOf(lists: readonly Float32Array[]): [number, number, number] {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of lists) for (let i = 0; i < p.length; i++) {
    min[i % 3] = Math.min(min[i % 3]!, p[i]!);
    max[i % 3] = Math.max(max[i % 3]!, p[i]!);
  }
  return [max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!];
}
