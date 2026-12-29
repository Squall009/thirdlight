/**
 * Voxel surfaces as three's geometries: the surface buffers' packed vertices (`@thirdlight/voxel` derived-mesh.ts) as
 * float attributes, positions in metres from the object's corner, one buffer after another.
 *
 * A chunk's is a {@link SectionedSurface} where its draw says what each of its sections brought: each section's ground
 * and each one's base have a place of their own in it. What an edit changed of a section is written there and the rest
 * stays, in the geometry and in the shared buffers it was copied to (voxel-ground-pool.ts). The places are as large as
 * what came for them, for few of a world's thousands of chunks are ever touched. A surface that outgrows its place takes
 * the chunk to a geometry with room in the places that changed, so what settles there next fits.
 */
import * as THREE from 'three';
import { POSITION_STEPS_PER_CELL, SECTION_COUNTS, unpackSurface, VOXEL_SIZE_M, type SectionSurface, type SurfaceArrays, type SurfaceBuffer } from '@thirdlight/voxel';

import type { GeometryPart } from './copy-geometry-pool';
import { VOXEL_CRACK_ATTRIBUTE } from './voxel-surface-damage';
import { VOXEL_OWNER_ATTRIBUTE } from './voxel-surface';

/** A surface buffer to place: metres a position step, and the metres added to every position. */
export interface PlacedSurface {
  readonly buf: SurfaceBuffer;
  readonly stepMetres: number;
  readonly offset: readonly [number, number, number];
}

type IndexArray = Uint16Array | Uint32Array;

const metresAStep = (cellMetres: number): number => cellMetres / POSITION_STEPS_PER_CELL;
/** Positions count from one cell below the object's corner. */
const cornerOffset = (cellMetres: number): [number, number, number] => [-cellMetres, -cellMetres, -cellMetres];
/** Bounds ({@link unpackSurface}'s) that hold nothing. */
const noBounds = (): number[] => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
const boxOf = (b: readonly number[]): THREE.Box3 => new THREE.Box3(new THREE.Vector3(b[0], b[1], b[2]), new THREE.Vector3(b[3], b[4], b[5]));

/**
 * Surface buffers as one float geometry (null when they hold no triangle):
 * the buffers' vertices one after another, indices offset to match. A
 * vertex's owner offset ({@link VOXEL_OWNER_ATTRIBUTE}) stays in its
 * buffer's cells: an owned face is drawn by an object of its own level
 * (a seam's finer pieces carry none).
 * `cellMetres`: the buffers' cells (a coarser level's for a mip node);
 * positions count from one cell below the object's corner.
 */
export function voxelSurfaceGeometry(bufs: readonly SurfaceBuffer[], cellMetres = VOXEL_SIZE_M): THREE.BufferGeometry | null {
  const offset = cornerOffset(cellMetres);
  return placedGeometry(bufs.map((buf) => ({ buf, stepMetres: metresAStep(cellMetres), offset })));
}

/** The buffers' vertices placed. */
export function placedGeometry(parts: readonly PlacedSurface[]): THREE.BufferGeometry | null {
  let n = 0;
  let indexCount = 0;
  for (const { buf } of parts) {
    if (buf.indices.length === 0) continue;
    n += buf.vertexCount;
    indexCount += buf.indices.length;
  }
  if (n === 0 || indexCount === 0) return null;
  const arrays = surfaceArrays(n);
  const index = indexArray(n, indexCount);
  const bounds = noBounds();
  let v0 = 0;
  let i0 = 0;
  for (const { buf: b, stepMetres, offset } of parts) {
    if (b.indices.length === 0) continue;
    unpackSurface(b, stepMetres, offset, arrays, v0, bounds);
    copyIndices(b.indices, index, i0, v0);
    v0 += b.vertexCount;
    i0 += b.indices.length;
  }
  const box = boxOf(bounds);
  // The sphere about the middle of the box, as three has a geometry's.
  const middle = box.getCenter(new THREE.Vector3());
  return geometryOf(arrays, index, box, new THREE.Sphere(middle, farthest(middle, arrays.positions)));
}

const surfaceArrays = (vertices: number): SurfaceArrays => ({ positions: new Float32Array(vertices * 3), normals: new Float32Array(vertices * 3), cracks: new Float32Array(vertices), owners: new Int8Array(vertices * 4) });
const indexArray = (vertices: number, indices: number): IndexArray => (vertices < 65536 ? new Uint16Array(indices) : new Uint32Array(indices));

/** `src` into `out` from index `at` on, `by` added to each. */
function copyIndices(src: IndexArray, out: IndexArray, at: number, by: number): void {
  if (by === 0) out.set(src, at);
  else for (let k = 0; k < src.length; k++) out[at + k] = src[k]! + by;
}

function geometryOf(a: SurfaceArrays, index: IndexArray, box: THREE.Box3, sphere: THREE.Sphere): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(a.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(a.normals, 3));
  geo.setAttribute(VOXEL_CRACK_ATTRIBUTE, new THREE.BufferAttribute(a.cracks, 1));
  // snorm8x4 (four bytes a vertex): quarter cells and the owned flag, read back whole by the shader.
  geo.setAttribute(VOXEL_OWNER_ATTRIBUTE, new THREE.BufferAttribute(a.owners, 4, true));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.boundingBox = box;
  geo.boundingSphere = sphere;
  return geo;
}

/** How far the farthest of the points `pos` is from `from`. */
function farthest({ x, y, z }: THREE.Vector3, pos: Float32Array): number {
  let most = 0;
  for (let i = 0; i < pos.length; i += 3) {
    const dx = pos[i]! - x;
    const dy = pos[i + 1]! - y;
    const dz = pos[i + 2]! - z;
    most = Math.max(most, dx * dx + dy * dy + dz * dz);
  }
  return Math.sqrt(most);
}

/** Where a section's ground, or its base, lies in its chunk's geometry: room for so much from there on, and so many indices of it that draw. */
interface Place {
  readonly vertex: number;
  readonly vertexRoom: number;
  readonly index: number;
  readonly indexRoom: number;
  drawn: number;
}

/** A place made for a surface that changed holds half as much again, and so many triangles and vertices more. */
const ROOM_MORE = 256;
const vertexRoomFor = (n: number): number => n + (n >> 1) + ROOM_MORE;
const indexRoomFor = (n: number): number => vertexRoomFor(n / 3) * 3;

/** So many written parts of a buffer wait to be sent before they are made one, which is all of it: what is only ever drawn from shared buffers never sends its own. */
const PARTS_WAIT = 16;

/** `count` numbers of `a` from `from` on were written. */
function tellWritten(a: THREE.BufferAttribute, from: number, count: number): void {
  if (count === 0) return;
  if (a.updateRanges.length < PARTS_WAIT) a.addUpdateRange(from, count);
  else {
    a.clearUpdateRanges();
    a.addUpdateRange(0, a.array.length);
  }
  a.needsUpdate = true;
}

/** A chunk's surfaces in one geometry, each section's ground and base in a place of its own. */
export class SectionedSurface {
  /** The grounds' places by section id, then the bases'. */
  private places: readonly Place[];
  private readonly step: number;
  private readonly offset: readonly [number, number, number];

  /** `geometry`: made of the chunk's ground and base ({@link voxelSurfaceGeometry}); `sections`: what each section brought to them (chunk-join.ts `JoinedDraw.sections`). */
  constructor(
    public geometry: THREE.BufferGeometry,
    sections: Uint32Array,
    cellMetres = VOXEL_SIZE_M,
  ) {
    this.step = metresAStep(cellMetres);
    this.offset = cornerOffset(cellMetres);
    const places: Place[] = [];
    let vertex = 0;
    let index = 0;
    for (let kind = 0; kind < SECTION_COUNTS; kind += 2) {
      // A buffer without a triangle brought no vertex either.
      let any = false;
      for (let s = kind; s < sections.length && !any; s += SECTION_COUNTS) any = sections[s + 1]! > 0;
      for (let s = kind; s < sections.length; s += SECTION_COUNTS) {
        const vertexRoom = any ? sections[s]! : 0;
        const indexRoom = sections[s + 1]!;
        places.push({ vertex, vertexRoom, index, indexRoom, drawn: indexRoom });
        vertex += vertexRoom;
        index += indexRoom;
      }
    }
    this.places = places;
  }

  /**
   * Draws `surfaces` in place of what their sections had. The parts of {@link geometry} that were written, or null: it is
   * another geometry now, and the one before is its owner's to let go of. Bounds only grow.
   */
  put(surfaces: readonly SectionSurface[]): GeometryPart[] | null {
    const half = this.places.length / 2;
    const changed = new Map<number, SurfaceBuffer>();
    for (const { id, ground, base } of surfaces) {
      if (ground !== undefined) changed.set(id, ground);
      if (base !== undefined) changed.set(half + id, base);
    }
    let fits = true;
    for (const [k, b] of changed) fits &&= b.indices.length === 0 || (b.vertexCount <= this.places[k]!.vertexRoom && b.indices.length <= this.places[k]!.indexRoom);
    if (!fits) this.grow(changed);
    const { geometry } = this;
    const of = (name: string): THREE.BufferAttribute => geometry.getAttribute(name) as THREE.BufferAttribute;
    const positions = of('position');
    const normals = of('normal');
    const cracks = of(VOXEL_CRACK_ATTRIBUTE);
    const owners = of(VOXEL_OWNER_ATTRIBUTE);
    const { index } = geometry;
    const arrays: SurfaceArrays = { positions: positions.array as Float32Array, normals: normals.array as Float32Array, cracks: cracks.array as Float32Array, owners: owners.array as Int8Array };
    const bounds = noBounds();
    const parts: GeometryPart[] = [];
    for (const [k, b] of changed) {
      const p = this.places[k]!;
      const drawn = b.indices.length;
      const vertices = drawn === 0 ? 0 : b.vertexCount;
      if (vertices > 0) {
        // (Unpacked, a vertex without an owner leaves what stood there.)
        arrays.owners.fill(0, p.vertex * 4, (p.vertex + vertices) * 4);
        unpackSurface(b, this.step, this.offset, arrays, p.vertex, bounds);
        copyIndices(b.indices, index!.array as IndexArray, p.index, p.vertex);
      }
      // What is left of the ones before draws nothing: every corner is one vertex.
      (index!.array as IndexArray).fill(p.vertex, p.index + drawn, p.index + p.drawn);
      parts.push({ vertex: p.vertex, vertices, index: p.index, indices: Math.max(drawn, p.drawn) });
      p.drawn = drawn;
    }
    this.hold(bounds, parts);
    if (!fits) return null;
    for (const p of parts) {
      for (const a of [positions, normals, cracks, owners]) tellWritten(a, p.vertex * a.itemSize, p.vertices * a.itemSize);
      tellWritten(index!, p.index, p.indices);
    }
    return parts;
  }

  /** Another geometry with room for `changed` in their places; the others' surfaces are in it as they were. */
  private grow(changed: ReadonlyMap<number, SurfaceBuffer>): void {
    const was = this.geometry;
    const from = this.places;
    let vertex = 0;
    let index = 0;
    const places = from.map((p, k): Place => {
      const b = changed.get(k);
      const vertexRoom = b === undefined ? p.vertexRoom : Math.max(p.vertexRoom, vertexRoomFor(b.vertexCount));
      const indexRoom = b === undefined ? p.indexRoom : Math.max(p.indexRoom, indexRoomFor(b.indices.length));
      const place = { vertex, vertexRoom, index, indexRoom, drawn: b === undefined ? p.drawn : 0 };
      vertex += vertexRoom;
      index += indexRoom;
      return place;
    });
    const arrays = surfaceArrays(vertex);
    const indices = indexArray(vertex, index);
    const old = (name: string): THREE.TypedArray => (was.getAttribute(name) as THREE.BufferAttribute).array;
    const columns = [['position', arrays.positions, 3], ['normal', arrays.normals, 3], [VOXEL_CRACK_ATTRIBUTE, arrays.cracks, 1], [VOXEL_OWNER_ATTRIBUTE, arrays.owners, 4]] as const;
    places.forEach((p, k) => {
      const q = from[k]!;
      // (The rest of a place, and all of one that is written next, draws nothing.)
      indices.fill(p.vertex, p.index + p.drawn, p.index + p.indexRoom);
      if (p.drawn === 0) return;
      for (const [name, to, n] of columns) to.set(old(name).subarray(q.vertex * n, (q.vertex + q.vertexRoom) * n), p.vertex * n);
      copyIndices((was.index!.array as IndexArray).subarray(q.index, q.index + q.drawn), indices, p.index, p.vertex - q.vertex);
    });
    this.places = places;
    this.geometry = geometryOf(arrays, indices, was.boundingBox!, was.boundingSphere!);
  }

  /** {@link geometry}'s bounds hold the vertices of `parts` too, which lie within `bounds`: ones that grew are other objects, for who keeps what it made of them. */
  private hold(bounds: readonly number[], parts: readonly GeometryPart[]): void {
    const { geometry } = this;
    const added = boxOf(bounds);
    if (added.isEmpty()) return;
    const box = geometry.boundingBox!;
    if (!box.containsBox(added)) geometry.boundingBox = box.clone().union(added);
    const { center, radius } = geometry.boundingSphere!;
    const positions = (geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
    let far = 0;
    for (const p of parts) far = Math.max(far, farthest(center, positions.subarray(p.vertex * 3, (p.vertex + p.vertices) * 3)));
    if (far > radius) geometry.boundingSphere = new THREE.Sphere(center.clone(), far);
  }
}
