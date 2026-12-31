/**
 * One kind of kit piece drawn for a chunk view (voxel-piece-batches.ts): a
 * plain mesh whose copies are placed by instance-matrix columns
 * (attribute-instancing.ts), so the GPU may cull them one by one against the
 * depth pyramid (occlusion-instances.ts) like any instanced draw of the scene.
 *
 * - **A copy's 16 floats** are its matrix (metres from the view's anchor),
 *   with the piece's own numbers in the matrix's fourth row, which an affine
 *   matrix leaves unused and the columns' transform never reads: the trim
 *   U's offset and factor and the cell's wetness ({@link PIECE_RIDER_FLOATS}).
 *   They travel with the copy into the culler's pools, so a culled draw reads
 *   them through its list exactly as a whole one reads its own columns.
 * - **A copy keeps its slot** for as long as its chunk is drawn, so a chunk
 *   that comes, goes or changes writes its own slots and no others. A free
 *   slot holds zeros: a copy of no size, which draws nothing.
 * - **Two ways to the GPU.** Where a culler draws the view's draw (WebGPU, the
 *   pyramid's path) the columns are the copies by slot, and what the view
 *   sees is a list of their slots, nearest chunk first: 4 bytes a copy in
 *   view is all a turning view writes ({@link PieceDraw.bySlot}). Elsewhere
 *   the columns hold the copies in the view's order, those it sees first, and
 *   are written again when that changes; the view's pass draws the leading
 *   part.
 * - **Spheres** are kept per slot beside the copies (the piece's bounds
 *   through its matrix), in the anchor's metres; the culler gets them in the
 *   world (the anchor's group moves with the floating origin).
 * - **Culled on the GPU** only as the view's draw on the pyramid path: the
 *   culler adopts the draw at its first draw and lists it each frame it was
 *   drawn (it lies below the scene's drawables, inside the chunk view).
 *   Shadow maps draw the copies near them (voxel-piece-casters.ts), any other
 *   pass every copy from the columns.
 */
import * as THREE from 'three';
import { columnsGeometry, CULLABLE_COPIES_KEY, CULLED_COPIES_ATTRIBUTE, INSTANCE_CULLER_KEY, INSTANCE_MATRIX_ATTRIBUTE, INSTANCE_MATRIX_FLOATS, installAttributeInstancing, type ColumnsGeometry, type CullableCopies, type InstanceCullerHost, type InstanceIndirect, type InstanceViewDraw, type Riders } from './attribute-instancing';
import { BEFORE_PROGRAM_KEY } from './draw-hooks';
import { sphereOutside } from './pass-casters';
import { RangeAllocator } from './range-allocator';
import { markStaticDraw } from './static-draws';
import { dropMark } from './user-marks';
import { PIECE_DATA_FLOATS, PIECE_RIDER_FLOATS } from './voxel-trim-u';

/** The copy float the culled marker views (never read through it: the marker only names the build). */
const MARKER_FLOAT = 0;

/** The radius of a free slot's sphere: no copy. */
const FREE = -1;

/** The most ranges of slots told apart while they wait to be taken; past it one range round all of them stands for them. */
const MOST_PARTS = 256;

/** Pieces carry their own numbers beside the matrix ({@link PieceDraw.put}), none of the instance sets' riders. */
const NO_RIDERS: Riders = { paintSlots: null, surfaceSlots: null, paletteBases: null, morphBases: null, rowNumbers: null, lastPlaces: null };

/** The matrix entries of an affine transform (three's column-major order; the bottom row left out). */
const AFFINE = [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14] as const;

const rayProbe = new THREE.Mesh();
const raySphere = new THREE.Sphere();
const rayMatrix = new THREE.Matrix4();

/** What a piece draw asks of the batches it draws for. */
export interface PieceDrawHost {
  /** The copies the view draws, culled for the view as it is now (`asked`: {@link CullableCopies.viewDraw}); null: not culled for one. */
  viewCount(asked?: number): number | null;
  /** Moves whenever the group the draws hang in stands elsewhere, as last asked for its copies (absent: each draw looks). */
  readonly placings?: number;
}

/** Slots written and not taken yet: [start, end) pairs, one joined with the pair before it where they touch. */
class WrittenSlots {
  pairs: number[] = [];
  private spare: number[] = [];

  add(start: number, end: number): void {
    const { pairs } = this;
    const n = pairs.length;
    if (n > 0 && start <= pairs[n - 1]! && end >= pairs[n - 2]!) {
      pairs[n - 2] = Math.min(pairs[n - 2]!, start);
      pairs[n - 1] = Math.max(pairs[n - 1]!, end);
      return;
    }
    if (n < MOST_PARTS * 2) {
      pairs.push(start, end);
      return;
    }
    let from = start;
    let to = end;
    for (let i = 0; i < n; i += 2) {
      from = Math.min(from, pairs[i]!);
      to = Math.max(to, pairs[i + 1]!);
    }
    pairs.length = 0;
    pairs.push(from, to);
  }

  /** The pairs so far (valid until the next take); those written from here on are kept apart. */
  take(): readonly number[] {
    const taken = this.pairs;
    this.pairs = this.spare;
    this.pairs.length = 0;
    this.spare = taken;
    return taken;
  }
}

/** A geometry drawing `capacity` copies of piece mesh `source` from columns of its own (`culled`: its builds read them through a culler's list). */
export function pieceColumns(source: THREE.BufferGeometry, capacity: number, culled: boolean): ColumnsGeometry {
  const own = columnsGeometry(source, capacity, NO_RIDERS);
  // Its bounds are the sphere its owner sets.
  own.geometry.boundingBox = null;
  if (culled) markColumns(own.geometry, own.buffer);
  return own;
}

const markColumns = (g: THREE.InstancedBufferGeometry, buffer: THREE.InterleavedBuffer): void => {
  g.setAttribute(CULLED_COPIES_ATTRIBUTE, new THREE.InterleavedBufferAttribute(buffer, 1, MARKER_FLOAT));
};

/** What a culler reads of the view's draw while the columns are by slot (one object, refreshed). */
type SlotsView = { -readonly [K in keyof InstanceViewDraw]: InstanceViewDraw[K] } & { slots: { version: number; count: number } & NonNullable<InstanceViewDraw['slots']> };

export class PieceDraw implements CullableCopies {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.InstancedBufferGeometry;
  indirect: InstanceIndirect | null = null;
  /** Lies below the scene's drawables: the culler lists it while it is drawn. */
  readonly nested = true;
  /** The copies by slot, 16 floats each. */
  readonly copies: Float32Array;
  /** The slots, a range for each chunk's run. */
  private readonly slots: RangeAllocator;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  /** Each slot's sphere in the anchor's metres, and in the world as last handed to the culler. */
  private readonly local: Float32Array;
  private world: Float32Array | null = null;
  /** The columns in the view's order, where they are not by slot; where they are, the slots of the copies the view sees, in its order. */
  private ordered: Float32Array | null = null;
  private order: Uint32Array | null = null;
  private view: SlotsView | null = null;
  /** Copies put in order so far ({@link add}), and those the ordered columns hold. */
  private at = 0;
  private placed = 0;
  /** Slots written that the columns' upload, and the culler, have yet to take. */
  private readonly toUpload = new WrittenSlots();
  private readonly toCull = new WrittenSlots();
  /** Bumped when a slot's copy or sphere changes; as it was when the culler last took the slots, and when their world spheres were made. */
  private slotsVersion = 0;
  private culledAt = Number.NaN;
  private worldAt = Number.NaN;
  /** The group's matrix the world spheres were made with (its 3 × 4 affine part). */
  private readonly placedAt = new Float64Array(12);
  /** The host's placings when that was looked at. */
  private placing: number | undefined = undefined;
  /** A program of it was looked for: three may keep one from here on. */
  private asked = false;

  /** `bySlot`: a culler will draw the view's draw (the draws made before it have one); its first draw finds out. */
  constructor(
    private readonly source: THREE.BufferGeometry,
    material: THREE.Material,
    readonly capacity: number,
    private readonly host: PieceDrawHost,
    bySlot = false,
  ) {
    installAttributeInstancing();
    const own = pieceColumns(source, capacity, false);
    this.copies = own.drawn;
    this.buffer = own.buffer;
    this.geometry = own.geometry;
    this.slots = new RangeAllocator(capacity);
    this.slots.limit = capacity;
    this.local = new Float32Array(capacity * 4);
    for (let i = 3; i < this.local.length; i += 4) this.local[i] = FREE;
    this.columnsAs(bySlot);
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.matrixAutoUpdate = false;
    markStaticDraw(this.mesh, true);
    this.mesh.userData[CULLABLE_COPIES_KEY] = this;
    this.mesh.userData[BEFORE_PROGRAM_KEY] = (scene: THREE.Object3D) => this.meetCuller(scene);
    // A plain mesh would test its geometry once at the group's place: each copy is tested as an instanced mesh's is.
    this.mesh.raycast = (raycaster, hits) => this.raycast(raycaster, hits);
  }

  /** Whether the columns hold the copies by slot (a culler draws the view's draw), not in the view's order. */
  get bySlot(): boolean {
    return this.view !== null;
  }

  /** The copies a pass that draws them all draws (by slot: every slot up to the last in use). */
  get held(): number {
    return this.view !== null ? this.slots.usedEnd() : this.placed;
  }

  /** Bumped whenever a slot's copy changes. */
  get version(): number {
    return this.slotsVersion;
  }

  /** The first of `n` free slots in a row, in use from now on (-1: there are not so many). */
  take(n: number): number {
    return this.slots.alloc(n);
  }

  /** The `n` slots from `slot` hold no copy from now on. */
  free(slot: number, n: number): void {
    this.slots.release(slot, n);
    this.copies.fill(0, slot * INSTANCE_MATRIX_FLOATS, (slot + n) * INSTANCE_MATRIX_FLOATS);
    for (let i = slot; i < slot + n; i++) this.local[i * 4 + 3] = FREE;
    this.wrote(slot, n);
  }

  /**
   * Writes `n` copies at `slot`: their matrices (16 floats each, anchor metres), their data quads (trim U
   * offset, factor, the cell rider) into the matrices' fourth rows, and their spheres from the piece's bounds.
   */
  put(slot: number, n: number, matrices: Float32Array, data: Float32Array, spheres: Float32Array): void {
    const d = this.copies;
    d.set(matrices.subarray(0, n * INSTANCE_MATRIX_FLOATS), slot * INSTANCE_MATRIX_FLOATS);
    for (let i = 0; i < n; i++) {
      const o = (slot + i) * INSTANCE_MATRIX_FLOATS;
      for (let k = 0; k < PIECE_RIDER_FLOATS.length; k++) d[o + PIECE_RIDER_FLOATS[k]!] = data[i * PIECE_DATA_FLOATS + k]!;
    }
    this.local.set(spheres.subarray(0, n * 4), slot * 4);
    this.wrote(slot, n);
  }

  /** The `n` copies `from` holds from `there` on, at `slot` here (a draw made larger takes the copies of the one before). */
  putFrom(from: PieceDraw, there: number, slot: number, n: number): void {
    this.copies.set(from.copies.subarray(there * INSTANCE_MATRIX_FLOATS, (there + n) * INSTANCE_MATRIX_FLOATS), slot * INSTANCE_MATRIX_FLOATS);
    this.local.set(from.local.subarray(there * 4, (there + n) * 4), slot * 4);
    this.wrote(slot, n);
  }

  /** Every copy moves by `d` (metres: the anchor moved the other way). */
  shift(d: readonly number[]): void {
    const n = this.slots.usedEnd();
    for (let i = 0; i < n; i++) {
      if (this.local[i * 4 + 3] === FREE) continue;
      for (let a = 0; a < 3; a++) {
        this.copies[i * INSTANCE_MATRIX_FLOATS + 12 + a]! += d[a]!;
        this.local[i * 4 + a]! += d[a]!;
      }
    }
    if (n > 0) this.wrote(0, n);
  }

  /** Whether a copy in one of `runs` lies between `planes` (anchor metres, as `pass-casters.ts` has them), by its sphere. */
  sees(runs: readonly { readonly slot: number; readonly n: number }[], planes: Float64Array): boolean {
    const { local } = this;
    for (let k = 0; k < runs.length; k++) {
      const { slot, n } = runs[k]!;
      for (let o = slot * 4, end = (slot + n) * 4; o < end; o += 4) if (!sphereOutside(planes, local[o]!, local[o + 1]!, local[o + 2]!, local[o + 3]!)) return true;
    }
    return false;
  }

  private wrote(slot: number, n: number): void {
    this.slotsVersion++;
    if (this.view === null) return;
    this.toUpload.add(slot, slot + n);
    this.toCull.add(slot, slot + n);
  }

  /** The columns hold the copies by slot from now on, or in the view's order: the order is to be written again ({@link begin}). */
  private columnsAs(bySlot: boolean): void {
    const { buffer, capacity, copies } = this;
    // A copy's place changes: whatever was written before goes with the whole buffer.
    this.toUpload.take();
    this.toCull.take();
    this.culledAt = this.worldAt = Number.NaN;
    buffer.clearUpdateRanges();
    if (!bySlot) {
      this.order = this.world = this.view = null;
      this.ordered = new Float32Array(capacity * INSTANCE_MATRIX_FLOATS);
      (buffer as { array: THREE.TypedArray }).array = this.ordered;
      return;
    }
    this.ordered = null;
    (buffer as { array: THREE.TypedArray }).array = copies;
    this.order = new Uint32Array(capacity);
    this.world = new Float32Array(capacity * 4);
    const write = (target: Float32Array, at: number, start = 0, end = this.slots.usedEnd()): void => target.set(copies.subarray(start * INSTANCE_MATRIX_FLOATS, end * INSTANCE_MATRIX_FLOATS), (at + start) * INSTANCE_MATRIX_FLOATS);
    this.view = { version: 0, count: 0, whole: 0, drawn: copies, order: this.order, spheres: this.world, slots: { version: 0, count: 0, write: (target, at) => write(target, at), parts: { since: (version) => this.changedSince(version), write } } };
    if (this.slots.usedEnd() > 0) this.toUpload.add(0, this.slots.usedEnd());
  }

  /** The slots changed since they were at `version` (null: that is not when they were last asked for, all of them may have). */
  private changedSince(version: number): readonly number[] | null {
    const known = version === this.culledAt;
    const pairs = this.toCull.take();
    this.culledAt = this.slotsVersion;
    return known ? pairs : null;
  }

  /** The view's order is written from here on: {@link add} for each run it sees, nearest first, then {@link end}. */
  begin(): void {
    this.at = 0;
  }

  /** Next in the order: the `n` copies from `slot` on. */
  add(slot: number, n: number): void {
    const { at, order } = this;
    if (order === null) this.ordered!.set(this.copies.subarray(slot * INSTANCE_MATRIX_FLOATS, (slot + n) * INSTANCE_MATRIX_FLOATS), at * INSTANCE_MATRIX_FLOATS);
    else for (let i = 0; i < n; i++) order[at + i] = slot + i;
    this.at = at + n;
  }

  /** The order is written: it, or the columns in it, go to the GPU at the next draw. */
  end(): void {
    const { buffer, view } = this;
    if (view !== null) view.version++;
    else {
      this.placed = this.at;
      buffer.clearUpdateRanges();
      buffer.addUpdateRange(0, this.at * INSTANCE_MATRIX_FLOATS);
      buffer.needsUpdate = true;
    }
    this.geometry.instanceCount = this.held;
  }

  /** The slots written since a pass last drew it go to the GPU with this draw. */
  private uploadSlots(): void {
    const { buffer } = this;
    const pairs = this.toUpload.take();
    for (let i = 0; i < pairs.length; i += 2) buffer.addUpdateRange(pairs[i]! * INSTANCE_MATRIX_FLOATS, (pairs[i + 1]! - pairs[i]!) * INSTANCE_MATRIX_FLOATS);
    buffer.needsUpdate = true;
  }

  /**
   * A pass of `scene` is about to draw it: true when how its copies reach the GPU changed (a culler took it, or let
   * go of it), and its order is to be written again before it is drawn.
   */
  meet(scene: THREE.Object3D): boolean {
    this.meetCuller(scene);
    const bySlot = this.indirect !== null;
    if (bySlot === this.bySlot) return false;
    this.columnsAs(bySlot);
    return true;
  }

  /**
   * A culler on the GPU takes the draw before a program is looked for, where it is there already (its build reads
   * copies by list); one that comes later takes it at its next draw (its program built once again). It lies below the
   * scene's drawables, so the culler never finds it there.
   */
  private meetCuller(scene: THREE.Object3D): void {
    if (this.indirect === null) (scene.userData[INSTANCE_CULLER_KEY] as InstanceCullerHost | undefined)?.adopt(this);
    this.asked = true;
  }

  /** Right before a pass draws it: the first `n` copies of the order (`view`: the view's pass, the culler's to draw) or, `n` null, all of them. */
  beforeDraw(n: number | null, view: boolean): void {
    const g = this.geometry;
    if (this.toUpload.pairs.length > 0) this.uploadSlots();
    g.instanceCount = n ?? this.held;
    this.indirect?.draw(g, view);
    // By slot the columns are in no order: what is not drawn by a list is drawn whole.
    if (this.view !== null && (g as { indirect?: unknown }).indirect === null) g.instanceCount = this.held;
  }

  /** Outside a pass the draw holds all of its copies (what a reader of the count expects). */
  afterDraw(): void {
    this.geometry.instanceCount = this.held;
  }

  viewDraw(asked?: number): InstanceViewDraw | null {
    const n = this.host.viewCount(asked);
    const { view } = this;
    if (n === null || view === null) return null;
    this.placeSpheres();
    view.count = n;
    view.whole = this.held;
    view.slots.version = this.slotsVersion;
    view.slots.count = view.whole;
    return view;
  }

  /** The spheres in the world, of the slots written since they were last made (of all, when the anchor's group moved: with the floating origin). */
  private placeSpheres(): void {
    const { placings } = this.host;
    if (placings !== undefined && placings === this.placing && this.worldAt === this.slotsVersion) return;
    this.placing = placings;
    this.mesh.updateWorldMatrix(true, false);
    const w = this.mesh.matrixWorld.elements;
    let moved = false;
    for (let i = 0; i < 12; i++) {
      const e = w[AFFINE[i]!]!;
      if (e !== this.placedAt[i]) {
        this.placedAt[i] = e;
        moved = true;
      }
    }
    if (moved || Number.isNaN(this.worldAt)) {
      this.slotsVersion++;
      this.culledAt = Number.NaN;
      this.toWorld(0, this.slots.usedEnd());
    } else if (this.worldAt !== this.slotsVersion) for (let i = 0; i < this.toCull.pairs.length; i += 2) this.toWorld(this.toCull.pairs[i]!, this.toCull.pairs[i + 1]!);
    this.worldAt = this.slotsVersion;
  }

  private toWorld(start: number, end: number): void {
    const w = this.mesh.matrixWorld.elements;
    const s = this.local;
    const out = this.world!;
    // Moved, never scaled: the radius stands.
    for (let p = start; p < end; p++) {
      const o = p * 4;
      const x = s[o]!;
      const y = s[o + 1]!;
      const z = s[o + 2]!;
      out[o] = x * w[0]! + y * w[4]! + z * w[8]! + w[12]!;
      out[o + 1] = x * w[1]! + y * w[5]! + z * w[9]! + w[13]!;
      out[o + 2] = x * w[2]! + y * w[6]! + z * w[10]! + w[14]!;
      out[o + 3] = s[o + 3]!;
    }
  }

  /** Each copy tested by its sphere, then its triangles (the matrix without the riders), hits named by slot. */
  private raycast(raycaster: THREE.Raycaster, hits: THREE.Intersection[]): void {
    const probe = rayProbe;
    probe.geometry = this.source;
    probe.material = this.mesh.material;
    const world = this.mesh.matrixWorld;
    const found: THREE.Intersection[] = [];
    for (let p = 0, n = this.slots.usedEnd(); p < n; p++) {
      const o = p * 4;
      if (this.local[o + 3] === FREE) continue;
      raySphere.center.set(this.local[o]!, this.local[o + 1]!, this.local[o + 2]!).applyMatrix4(world);
      raySphere.radius = this.local[o + 3]!;
      if (!raycaster.ray.intersectsSphere(raySphere)) continue;
      const e = rayMatrix.fromArray(this.copies, p * INSTANCE_MATRIX_FLOATS).elements;
      e[3] = e[7] = e[11] = 0;
      e[15] = 1;
      probe.matrixWorld.multiplyMatrices(world, rayMatrix);
      found.length = 0;
      probe.raycast(raycaster, found);
      for (const h of found) {
        h.instanceId = p;
        h.object = this.mesh;
        hits.push(h);
      }
    }
  }

  markCulled(on: boolean): void {
    const g = this.geometry;
    if ((g.getAttribute(CULLED_COPIES_ATTRIBUTE) !== undefined) === on) return;
    if (on) markColumns(g, this.buffer);
    else {
      g.deleteAttribute(CULLED_COPIES_ATTRIBUTE);
      (g as THREE.InstancedBufferGeometry & { indirect: unknown }).indirect = null;
    }
    // three keeps a render object's program until its material's version changes.
    if (this.asked) for (const m of Array.isArray(this.mesh.material) ? this.mesh.material : [this.mesh.material]) m.needsUpdate = true;
  }

  /** The draw is gone: the culler lets go, its own buffers are freed (the piece's shared attributes are not). */
  dispose(): void {
    this.indirect?.release();
    this.indirect = null;
    if (this.mesh.userData[CULLABLE_COPIES_KEY] === this) dropMark(this.mesh.userData, CULLABLE_COPIES_KEY);
    dropMark(this.mesh.userData, BEFORE_PROGRAM_KEY);
    const g = this.geometry;
    const { attributes, index } = g;
    g.attributes = Object.fromEntries(Object.entries(attributes).filter(([name]) => name.startsWith(INSTANCE_MATRIX_ATTRIBUTE) || name === CULLED_COPIES_ATTRIBUTE));
    g.index = null;
    g.dispose();
    // A program that is still being built ahead for this draw reads what the geometry has: with nothing in it that would
    // be one nobody draws with, instead of the one its successor waits for.
    g.attributes = attributes;
    g.index = index;
  }
}

/** `mesh.userData[VOXEL_KIT_PIECE_KEY] === true`: a kit-piece draw. */
export const VOXEL_KIT_PIECE_KEY = 'voxelKitPiece';

/** Whether `o` is a kit-piece draw (a chunk view's, one a piece kind). */
export const isPieceDraw = (o: THREE.Object3D): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true && o.userData[VOXEL_KIT_PIECE_KEY] === true;

/** The copies a piece draw draws now (outside a pass: all it holds). */
export const pieceDrawCopies = (mesh: THREE.Mesh): number => (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount;

/** The buffer the GPU reads a piece draw's copies from: 16 floats a copy (its matrix columns, the riders in them). */
export const pieceDrawColumns = (mesh: THREE.Mesh): THREE.InstancedInterleavedBuffer => (mesh.geometry.getAttribute(`${INSTANCE_MATRIX_ATTRIBUTE}0`) as THREE.InterleavedBufferAttribute).data as THREE.InstancedInterleavedBuffer;

/** Copy `i`'s matrix as the columns' transform applies it (its fourth row carries the piece's data, never read as a row). */
export function pieceCopyMatrix(mesh: THREE.Mesh, i: number, m: THREE.Matrix4): THREE.Matrix4 {
  const e = m.fromArray(pieceDrawColumns(mesh).array as Float32Array, i * INSTANCE_MATRIX_FLOATS).elements;
  e[3] = e[7] = e[11] = 0;
  e[15] = 1;
  return m;
}

/** Copy `i`'s data as its riders carry it: trim U offset, factor, wetness. */
export const pieceCopyData = (mesh: THREE.Mesh, i: number): number[] => PIECE_RIDER_FLOATS.map((f) => (pieceDrawColumns(mesh).array as Float32Array)[i * INSTANCE_MATRIX_FLOATS + f]!);
