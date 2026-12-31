/**
 * A voxel world's kit pieces drawn across its chunks: one instanced draw a
 * piece kind for every chunk drawn, instead of one a kind a chunk. A kind is
 * a mesh with its material: a mirrored or flush cut copy of a mesh is a mesh
 * of its own, and a mesh that a kit, or several, names in many slots is one
 * kind. The render CPU then follows the kinds in view, not the chunks: a town
 * of ~600 chunks drew ~1,500 piece draws a pass, and the shadow pass drew
 * them all again.
 *
 * - **Chunk runs.** Each chunk gives, per kind, its instances' matrices and
 *   data (`pieceU`: trim U offset and factor, wetness) as one run, which has
 *   its slots in the kind's draw (voxel-piece-draw.ts) for as long as the
 *   chunk is drawn: a chunk added, removed or replaced is written at the next
 *   {@link VoxelPieceBatches.flush}, and no other chunk's copies are. A chunk
 *   view flushes once at the end of a batch of chunk draws, so a swap's pieces
 *   change between the same two frames as its surfaces.
 * - **Culled by chunk.** The view is tested against the chunks' spheres (a few
 *   hundred tests, shared by every kind), not against each instance. A draw's
 *   order holds the runs of the chunks the view sees, nearest first; it is
 *   written again only when a chunk crosses the view's edge, and never between
 *   two passes of a frame (see `cull`), so every pass of a frame reads the
 *   same. A shadow map draws the runs of the chunks it sees
 *   (voxel-piece-casters.ts), any other camera every copy.
 * - **Culled on the GPU too** (WebGPU, occlusion culling's depth pyramid
 *   path): each draw is a {@link PieceDraw}, its copies placed by instance
 *   columns, which the culler tests one by one against the pyramid among
 *   the view's chunks: the order is then a list of slots. WebGL 2 has no such
 *   path (no compute, storage buffers or indirect draws): the columns hold the
 *   copies in the order themselves, the view's chunks first, then the rest,
 *   and the view's pass draws the first part.
 * - **Which camera is the view.** Those the host names ({@link
 *   VoxelPieceBatches.look}), one for each picture it draws: what any of them
 *   sees is the view's. A host that names none: the camera of the last pass
 *   drawn without an override material (a shadow pass draws with one). A
 *   view that moved is culled again before the next pass of any kind.
 * - **Placed** from one anchor cell: matrices are metres from it, so they stay
 *   small in 32 bits; the group is placed from the anchor in 64 bits
 *   (camera-relative draws), and a chunk further than
 *   {@link PIECE_ANCHOR_REACH_CELLS} from it moves the anchor (every copy
 *   written again, as rarely as the world is crossed).
 * - **Structure grids** draw in their world's batches: a grid's chunk is set
 *   with where its grid stands ({@link PiecePlace}), each copy's matrix
 *   turned by the grid's yaw and moved to its place, so a town of grids takes
 *   a draw a kind, as the world grid does, and the spheres the culling tests
 *   (by chunk and, on the GPU, by copy) are where the turned copies stand.
 */
import * as THREE from 'three';
import { VOXEL_SIZE_M, type FloatingOrigin } from '@thirdlight/voxel';
import { INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import { disposeObjectTree } from './dispose';
import { choosesWhatIsDrawn } from './draw-hooks';
import { applyObjectDecalLayers } from './projected-decals';
import { planesOf } from './pass-casters';
import { lampPatchesOn } from './shadow-patch';
import { PieceCasters, type CasterRun } from './voxel-piece-casters';
import { PieceDraw, VOXEL_KIT_PIECE_KEY, type PieceDrawHost } from './voxel-piece-draw';
import { TRIM_RUN_ATTRIBUTE } from './voxel-trim-u';
import { CullView, maxScaleOf, SphereSide } from './view-cull';
import { SeenSpheres, SPHERE_NUMBERS } from './view-slack';
import { setCasterBoundsTest, STATIC_CASTER_KEY, type CasterRegionTest } from './shadow-casters';
import { markOwnMatrices } from './scene-matrices';
import { SEE_THROUGH_ROOM_DRAW_KEY } from './see-through';

/** `mesh.userData[PIECE_SOURCE_KEY]`: the piece mesh a draw draws (its own geometry shares that one's attributes). */
export const PIECE_SOURCE_KEY = 'voxelPieceSource';

/** How far (level-0 cells, on any axis) a chunk may lie from the anchor before the anchor moves to it: 1 km. */
export const PIECE_ANCHOR_REACH_CELLS = 2048;

/** Metres a chunk's sphere is grown by for the pieces reaching past its cells (a flush cut, a stagger, an eave). */
const PIECE_REACH_M = 1;

/** The fewest instances a draw makes room for. Room comes in powers of two, and a draw shrinks below a quarter of its room. */
const MIN_CAPACITY = 64;

/** Room is made for this much more than a draw holds: runs come and go in ranges, and some of what is free lies in pieces too short for the next. */
const ROOM_SPARE = 9 / 8;

/**
 * The draws' render order: after the world's surfaces (order 0). A draw holds a kind's pieces of every chunk in
 * view, near and far, so drawn among the surfaces by its nearest chunk it shades far pieces before the nearer
 * walls that hide them; drawn after every surface, the depth test leaves the hidden ones unshaded. Pieces hide
 * little themselves (rails, frames, eaves), so the surfaces lose nothing by going first.
 */
export const PIECE_RENDER_ORDER = 1;

/** One kind of piece: what its draw draws with. */
export interface PieceKind {
  /** Equal for runs that share a draw (the same geometry and material). */
  readonly key: string;
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
}

/** One chunk's instances of one kind: `n` matrices (16 floats each, metres from the chunk's corner) and `n` data quads. */
export interface PieceRun {
  readonly kind: PieceKind;
  readonly n: number;
  readonly matrices: Float32Array;
  readonly data: Float32Array;
}

/** Where a structure grid stands: its cell (0, 0, 0)'s corner in world metres and its yaw about +y (radians). */
export interface PiecePlace {
  readonly position: readonly [number, number, number];
  readonly yawRad: number;
}

interface Chunk {
  readonly runs: Run[];
  /** Where its sphere stands among those the view is asked of. */
  readonly place: number;
  /** The view sees it, as last culled. */
  inView: boolean;
  /** How far ahead of the view its centre was when an order was last written (metres). */
  depth: number;
  /** Its sphere's centre (metres from the anchor) and radius. */
  readonly centre: [number, number, number];
  readonly radius: number;
}

/** A chunk's copies of one kind: `n` slots of the kind's draw from `slot` on (-1: none yet, `given` is written at the next flush). */
interface Run extends CasterRun {
  readonly batch: Batch;
  readonly chunk: Chunk;
  readonly n: number;
  slot: number;
  /** What it holds, matrices in metres from the anchor (null: in its slots). */
  given: PieceRun | null;
}

interface Batch {
  readonly kind: PieceKind;
  readonly runs: Set<Run>;
  /** Those of them given since the last flush. */
  readonly came: Set<Run>;
  /** Slots of runs taken away since the last flush (start, length, …). */
  readonly gone: number[];
  /** Instances as of the last flush, and of them those of the chunks the view sees. */
  total: number;
  inView: number;
  draw: PieceDraw | null;
  casters: PieceCasters | null;
  /** Its runs changed since the last flush. */
  changed: boolean;
  /** Its order is to be written again. */
  unordered: boolean;
  /** Round its chunks' spheres (metres from the anchor), and those of some that have gone. */
  readonly bounds: THREE.Box3;
  /** The runs gone since the bounds were found that reached a side of them: without these they may be less. */
  loose: number;
  /** Its runs in the chunks the last shadow pass takes. */
  readonly near: Run[];
}

/** The kinds with a chunk that can reach into a sphere, and what they were found for: the sphere and the root's world matrix, as of which flush. */
interface Reach {
  readonly of: Float64Array;
  flushes: number;
  readonly kinds: Set<Batch>;
}
const REACH_NUMBERS = 4 + 16;

/** Bounds are found anew once a run in so many has gone that may have held them where they are: a kind has hundreds, and a chunk that comes or goes has dozens of kinds. */
const LOOSE_SHARE = 1 / 8;

function addTo(bounds: THREE.Box3, { centre: [x, y, z], radius: r }: Chunk): void {
  const { min, max } = bounds;
  min.set(Math.min(min.x, x - r), Math.min(min.y, y - r), Math.min(min.z, z - r));
  max.set(Math.max(max.x, x + r), Math.max(max.y, y + r), Math.max(max.z, z + r));
}

function reachesSide({ min, max }: THREE.Box3, { centre: [x, y, z], radius: r }: Chunk): boolean {
  return x - r <= min.x || y - r <= min.y || z - r <= min.z || x + r >= max.x || y + r >= max.y || z + r >= max.z;
}

const NO_RUNS: readonly Run[] = [];
/** Six planes, 4 numbers each. */
const PLANE_NUMBERS = 24;

/** `planes` (world, 4 numbers each) as they lie in what `m` places (turned and moved, not scaled), into `out`. */
function planesWithin(planes: Float64Array, m: ArrayLike<number>, out: Float64Array): Float64Array {
  for (let p = 0; p < planes.length; p += 4) {
    const x = planes[p]!, y = planes[p + 1]!, z = planes[p + 2]!;
    for (let a = 0; a < 3; a++) out[p + a] = x * m[a * 4]! + y * m[a * 4 + 1]! + z * m[a * 4 + 2]!;
    out[p + 3] = x * m[12]! + y * m[13]! + z * m[14]! + planes[p + 3]!;
  }
  return out;
}

const point = new THREE.Vector3();
const sphere = new THREE.Sphere();
const nearestFirst = (p: Chunk, q: Chunk): number => p.depth - q.depth;

export interface VoxelPieceBatchesOptions {
  readonly origin: FloatingOrigin;
  readonly shadows: boolean;
  /**
   * The draws cast into the cached static shadow maps: their copies stand still between chunk changes, which the
   * chunk view reports where they happen (a reorder for the view draws the same copies into a shadow camera).
   */
  readonly staticCasters?: boolean;
}

/** What a batch's draw asks of the group it hangs in. */
class PieceHost implements PieceDrawHost {
  constructor(
    private readonly asked: { readonly placings: number },
    readonly viewCount: PieceDrawHost['viewCount'],
  ) {}

  get placings(): number {
    return this.asked.placings;
  }
}

/** Every kit piece of one chunk view, drawn per kind across its chunks. */
export class VoxelPieceBatches {
  /** The draws' group (placed at the anchor, relative to the floating origin). */
  readonly root = new THREE.Group();
  private readonly chunks = new Map<object, Chunk>();
  private readonly batches = new Map<string, Batch>();
  private readonly origin: FloatingOrigin;
  private readonly shadows: boolean;
  private readonly staticCasters: boolean;
  private anchor: [number, number, number];
  /** The view, and the cameras it is culled for (whether the host named them). */
  private readonly view = new CullView();
  private viewCameras: readonly THREE.Camera[] = [];
  private named = false;
  /** The chunks the view sees, nearest first, when an order was last written. */
  private readonly seen: Chunk[] = [];
  /** The chunks' spheres in the world, each asked of the view again only once it may see it otherwise; whose each is, and where the group stood. */
  private readonly spheres = new SeenSpheres();
  private readonly sphereOf: (Chunk | null)[] = [];
  private readonly stood = new Float64Array(16);
  /** The shadow pass whose runs the batches hold as near: its camera, what more it asked of them, and the flush they were found after. */
  private readonly caster = new CullView();
  private casterMeets: CasterRegionTest | null = null;
  private casterAt = -1;
  /** Whether it is of a lamp's view, and what its camera then sees between, in metres from the anchor. */
  private casterIsLamp = false;
  private casterPlanes: Float64Array = new Float64Array(PLANE_NUMBERS);
  private readonly nearKinds: Batch[] = [];
  /** The spheres asked for ({@link kindsIn}), the question last answered and its answer. */
  private readonly reaches = new WeakMap<THREE.Sphere, Reach>();
  private reachAsks: CasterRegionTest | null = null;
  private reachKinds: ReadonlySet<Batch> = new Set();
  /** The kinds in a region that is no sphere, as last asked. */
  private readonly askedKinds = new Set<Batch>();
  /** Flushes that changed something. */
  private flushes = 0;
  /** A culler draws the view's draws (as the last draw that met a scene found): new ones are made for it. */
  private bySlot = false;
  private decalLayers: number | undefined = undefined;
  /** The asking the kinds' copies were last asked in, whether they were culled for the view in it, and where the group stood. */
  private readonly asked = { at: undefined as number | undefined, culled: false, placings: 0, place: new Float64Array(16).fill(Number.NaN) };
  /** Times the chunks were tested against the view, and times that changed an order, since made (diagnostics). */
  culls = 0;
  reorders = 0;

  constructor(opts: VoxelPieceBatchesOptions) {
    this.origin = opts.origin;
    this.shadows = opts.shadows;
    this.staticCasters = opts.staticCasters === true && opts.shadows;
    const o = opts.origin.origin;
    this.anchor = [o.x, o.y, o.z];
    this.root.name = 'voxel-pieces';
    this.root.matrixAutoUpdate = false;
    markOwnMatrices(this.root);
    this.place();
  }

  /** Draws (kinds with instances). */
  get draws(): number {
    let n = 0;
    for (const b of this.batches.values()) if (b.total > 0) n++;
    return n;
  }

  /** Instances drawn, and of them those the view drew last (its chunks'). */
  get instances(): number {
    let n = 0;
    for (const b of this.batches.values()) n += b.total;
    return n;
  }

  get instancesInView(): number {
    let n = 0;
    for (const b of this.batches.values()) n += b.inView;
    return n;
  }

  /** The kinds with a draw made (its programs built at its first draw). */
  *drawnKinds(): Generator<PieceKind> {
    for (const b of this.batches.values()) if (b.draw !== null) yield b.kind;
  }

  /** Draws the view sees some of. */
  get drawsInView(): number {
    let n = 0;
    for (const b of this.batches.values()) if (b.inView > 0) n++;
    return n;
  }

  /** Every draw is in decal layers `mask` from now on (undefined: every layer). */
  setDecalLayers(mask: number | undefined): void {
    this.decalLayers = mask;
    applyObjectDecalLayers(this.root, mask);
  }

  /**
   * Replaces chunk `id`'s pieces (its corner `cell` in level-0 cells, `sizeM` metres a side) with `runs`, whose
   * matrices are metres from that corner (none: it draws no piece). A structure grid's chunk names where its grid
   * stands (`place`; `cell` is then the grid's cell): its copies are turned by the yaw and moved to the place.
   * Written at the next {@link flush}.
   */
  set(id: object, cell: readonly [number, number, number], sizeM: number, runs: readonly PieceRun[], place?: PiecePlace): void {
    this.remove(id);
    if (runs.length === 0) return;
    const half = sizeM / 2;
    const c = place === undefined ? 1 : Math.cos(place.yawRad);
    const sn = place === undefined ? 0 : Math.sin(place.yawRad);
    // A grid point (metres) in the world: turned about +y (+x toward −z for a positive yaw, as three turns) and moved.
    const toWorld = (x: number, y: number, z: number): [number, number, number] => (place === undefined ? [x, y, z] : [c * x + sn * z + place.position[0], y + place.position[1], -sn * x + c * z + place.position[2]]);
    const corner = toWorld(cell[0] * VOXEL_SIZE_M, cell[1] * VOXEL_SIZE_M, cell[2] * VOXEL_SIZE_M);
    const near = corner.map((v) => Math.floor(v / VOXEL_SIZE_M));
    if (near.some((v, a) => Math.abs(v - this.anchor[a]!) > PIECE_ANCHOR_REACH_CELLS)) this.moveAnchor(near);
    const at = corner.map((v, a) => v - this.anchor[a]! * VOXEL_SIZE_M) as [number, number, number];
    for (const r of runs) {
      const m = r.matrices;
      for (let i = 0; i < r.n; i++) {
        const o = i * INSTANCE_MATRIX_FLOATS;
        // Each column (the three axes and the place in the chunk) turned; then the chunk's corner added.
        if (place !== undefined) {
          for (let col = 0; col < 4; col++) {
            const k = o + col * 4;
            const x = m[k]!;
            const z = m[k + 2]!;
            m[k] = c * x + sn * z;
            m[k + 2] = -sn * x + c * z;
          }
        }
        for (let a = 0; a < 3; a++) m[o + 12 + a]! += at[a]!;
      }
    }
    const mid = toWorld((cell[0] * VOXEL_SIZE_M) + half, cell[1] * VOXEL_SIZE_M + half, cell[2] * VOXEL_SIZE_M + half).map((v, a) => v - this.anchor[a]! * VOXEL_SIZE_M) as [number, number, number];
    const chunk: Chunk = { runs: [], place: this.spheres.take(), inView: false, depth: 0, centre: mid, radius: half * Math.sqrt(3) + PIECE_REACH_M };
    this.sphereOf[chunk.place] = chunk;
    this.putSphere(chunk);
    chunk.inView = this.seesNow(chunk);
    this.chunks.set(id, chunk);
    for (const given of runs) {
      const batch = this.batchOf(given.kind);
      const run: Run = { batch, chunk, n: given.n, slot: -1, given };
      chunk.runs.push(run);
      batch.runs.add(run);
      batch.came.add(run);
      batch.changed = true;
    }
  }

  /** Stops drawing chunk `id`'s pieces (at the next {@link flush}). */
  remove(id: object): void {
    const c = this.chunks.get(id);
    if (c === undefined) return;
    this.chunks.delete(id);
    this.spheres.give(c.place);
    this.sphereOf[c.place] = null;
    for (const r of c.runs) {
      const { batch } = r;
      batch.runs.delete(r);
      batch.changed = true;
      if (batch.came.delete(r)) continue;
      batch.gone.push(r.slot, r.n);
      if (reachesSide(batch.bounds, c)) batch.loose += 1;
    }
  }

  /** Instances chunk `id` draws (0: none). */
  countOf(id: object): number {
    let n = 0;
    for (const r of this.chunks.get(id)?.runs ?? []) n += r.n;
    return n;
  }

  /** Writes what changed of the chunks: each run that came into slots of its draw (made, or made larger, where it has none left), those that went freed. */
  flush(): void {
    let any = false;
    for (const b of this.batches.values()) {
      if (!b.changed) continue;
      b.changed = false;
      any = true;
      this.settle(b);
    }
    if (!any) return;
    this.flushes++;
    this.writeOrders();
  }

  /** After a floating-origin re-base: the group placed again (the matrices are the anchor's). */
  rebase(): void {
    this.place();
  }

  dispose(): void {
    for (const b of this.batches.values()) this.drop(b);
    this.batches.clear();
    this.chunks.clear();
    this.spheres.clear();
    this.seen.length = this.sphereOf.length = this.nearKinds.length = 0;
    this.reachAsks = null;
    this.reachKinds = new Set();
  }

  private place(): void {
    const o = this.origin.origin;
    this.root.position.set((this.anchor[0] - o.x) * VOXEL_SIZE_M, (this.anchor[1] - o.y) * VOXEL_SIZE_M, (this.anchor[2] - o.z) * VOXEL_SIZE_M);
    this.root.updateMatrix();
    this.root.updateMatrixWorld(true);
  }

  /** The anchor moves to `cell`: every chunk's matrices and sphere move with it. */
  private moveAnchor(cell: readonly number[]): void {
    const d = [0, 1, 2].map((a) => (this.anchor[a]! - cell[a]!) * VOXEL_SIZE_M);
    this.anchor = [cell[0]!, cell[1]!, cell[2]!];
    for (const c of this.chunks.values()) {
      for (let a = 0; a < 3; a++) c.centre[a]! += d[a]!;
      for (const r of c.runs) if (r.given !== null) for (let i = 0; i < r.n; i++) for (let a = 0; a < 3; a++) r.given.matrices[i * INSTANCE_MATRIX_FLOATS + 12 + a]! += d[a]!;
    }
    for (const b of this.batches.values()) {
      b.draw?.shift(d);
      b.loose = Number.POSITIVE_INFINITY;
      b.changed = true;
    }
    this.place();
  }

  private batchOf(kind: PieceKind): Batch {
    let b = this.batches.get(kind.key);
    if (b === undefined) this.batches.set(kind.key, (b = { kind, runs: new Set(), came: new Set(), gone: [], total: 0, inView: 0, draw: null, casters: null, changed: true, unordered: true, bounds: new THREE.Box3(), loose: 0, near: [] }));
    return b;
  }

  /** A kind's changes since the last flush, in its draw. */
  private settle(b: Batch): void {
    for (let i = 0; i < b.gone.length; i += 2) {
      b.draw?.free(b.gone[i]!, b.gone[i + 1]!);
      b.total -= b.gone[i + 1]!;
    }
    b.gone.length = 0;
    for (const r of b.came) b.total += r.n;
    const tighten = b.loose > b.runs.size * LOOSE_SHARE;
    if (tighten) {
      b.loose = 0;
      b.bounds.makeEmpty();
    }
    for (const r of tighten ? b.runs : b.came) addTo(b.bounds, r.chunk);
    if (b.total === 0) {
      this.drop(b);
      this.batches.delete(b.kind.key);
      return;
    }
    b.unordered = true;
    const room = b.draw?.capacity ?? 0;
    const fits = b.total <= room && (b.total >= room / 4 || room <= MIN_CAPACITY);
    if (fits) for (const r of b.came) if (!this.put(b.draw!, r)) break;
    // No range left for a run: a draw with more room, every run in it one after another.
    if (b.came.size > 0) this.make(b);
  }

  /** The run given is written into slots of `draw`; false: it has no range of so many. */
  private put(draw: PieceDraw, r: Run): boolean {
    const slot = draw.take(r.n);
    if (slot < 0) return false;
    const { matrices, data } = r.given!;
    draw.put(slot, r.n, matrices, data, pieceSpheres(r.given!));
    r.slot = slot;
    r.given = null;
    r.batch.came.delete(r);
    return true;
  }

  /** A draw with room for all of the kind's runs, which are put in it one after another (the old one dropped). */
  private make(b: Batch): void {
    const was = b.draw;
    const capacity = Math.max(MIN_CAPACITY, 2 ** Math.ceil(Math.log2(b.total * ROOM_SPARE)));
    const draw = new PieceDraw(b.kind.geometry, b.kind.material, capacity, this.hostOf(b), was?.bySlot ?? this.bySlot);
    for (const r of b.runs) {
      if (r.given !== null) {
        this.put(draw, r);
        continue;
      }
      const slot = draw.take(r.n);
      draw.putFrom(was!, r.slot, slot, r.n);
      r.slot = slot;
    }
    this.drop(b);
    b.draw = draw;
    const mesh = draw.mesh;
    mesh.name = `voxel-pieces ${b.kind.key}`;
    mesh.castShadow = mesh.receiveShadow = this.shadows;
    if (this.shadows) b.casters = new PieceCasters(draw, b.kind.geometry, (camera, meets) => this.runsNear(b, camera, meets));
    if (this.staticCasters) {
      mesh.userData[STATIC_CASTER_KEY] = true;
      setCasterBoundsTest(mesh, (meets, out, region) => {
        if (region !== undefined) return this.kindsIn(region, meets).has(b);
        for (const r of b.runs) if (meets(this.worldSphere(r.chunk, out))) return true;
        return false;
      });
    }
    mesh.renderOrder = PIECE_RENDER_ORDER;
    mesh.userData[VOXEL_KIT_PIECE_KEY] = true;
    // Pieces dress the voxels round a room as its walls and roof: they thin and cut with them.
    mesh.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
    // What it draws: the kind's own mesh (the draw's geometry shares its attributes) and whether that is a trim run's.
    mesh.userData[PIECE_SOURCE_KEY] = b.kind.geometry;
    if (b.kind.geometry.getAttribute(TRIM_RUN_ATTRIBUTE) !== undefined) mesh.userData['voxelTrimGeometry'] = true;
    mesh.onBeforeRender = choosesWhatIsDrawn((_r, scene, camera) => {
      if (draw.meet(scene)) {
        this.bySlot = draw.bySlot;
        b.unordered = true;
        this.writeOrders();
      }
      const seen = this.seenBy(scene, camera);
      draw.beforeDraw(seen ? b.inView : null, seen && scene.overrideMaterial === null);
    });
    mesh.onAfterRender = choosesWhatIsDrawn(() => draw.afterDraw());
    if (this.decalLayers !== undefined) applyObjectDecalLayers(mesh, this.decalLayers);
    this.root.add(mesh);
    mesh.updateMatrixWorld(true);
  }

  private drop(b: Batch): void {
    b.casters?.dispose();
    b.casters = null;
    if (b.draw === null) return;
    setCasterBoundsTest(b.draw.mesh, null);
    this.root.remove(b.draw.mesh);
    // Its render objects hold on the kind's shared material until the mesh itself is disposed.
    disposeObjectTree(b.draw.mesh);
    b.draw.dispose();
    b.draw = null;
  }

  /**
   * The copies the view's passes draw, culled for its cameras as they are now (the GPU culler asks once a frame,
   * before any pass: a view that moved is culled here, as its first pass would); null: no view yet. In one asking
   * (`asked`) the view and where the group stands are looked at once for all the kinds.
   */
  private viewCountOf(b: Batch, asked: number | undefined): number | null {
    if (this.viewCameras.length === 0) return null;
    if (asked === undefined || asked !== this.asked.at) {
      this.asked.at = asked;
      this.lookPlace();
      this.cull();
      this.asked.culled = this.viewCameras.every((c) => this.view.is(c));
    }
    return this.asked.culled ? b.inView : null;
  }

  private hostOf(b: Batch): PieceDrawHost {
    return new PieceHost(this.asked, (at) => this.viewCountOf(b, at));
  }

  /** Whether the group stands where it did (what it hangs in may have moved). */
  private lookPlace(): void {
    this.root.updateWorldMatrix(true, false);
    const w = this.root.matrixWorld.elements;
    const { place } = this.asked;
    let same = true;
    for (let i = 0; i < 16 && same; i += 1) same = place[i] === w[i];
    if (same) return;
    place.set(w);
    this.asked.placings += 1;
  }

  /** The frames from here on are drawn through these cameras, one a picture. */
  look(cameras: readonly THREE.Camera[]): void {
    this.named = true;
    if (cameras.length === this.viewCameras.length && cameras.every((c, i) => c === this.viewCameras[i])) return;
    this.viewCameras = [...cameras];
  }

  /**
   * Writes the order of every draw that is to be: the runs of the chunks the view sees, nearest first (each pixel
   * shaded once where pieces overlap); where the columns are in that order themselves, then the others as they come.
   */
  private writeOrders(): void {
    let any = false;
    for (const b of this.batches.values()) {
      if (!b.unordered || b.draw === null) continue;
      any = true;
      b.inView = 0;
      b.draw.begin();
    }
    if (!any) return;
    const { seen } = this;
    seen.length = 0;
    for (const c of this.chunks.values()) {
      if (!c.inView) continue;
      const { x, y, z } = this.worldSphere(c, sphere).center;
      c.depth = this.view.depth(x, y, z);
      seen.push(c);
    }
    seen.sort(nearestFirst);
    for (const c of seen) {
      for (const r of c.runs) {
        const b = r.batch;
        if (!b.unordered || r.slot < 0) continue;
        if (b.inView === 0) this.boundsFrom(b, c);
        b.draw!.add(r.slot, r.n);
        b.inView += r.n;
      }
    }
    for (const b of this.batches.values()) {
      if (!b.unordered || b.draw === null) continue;
      b.unordered = false;
      if (b.inView === 0) this.boundsFrom(b, null);
      if (!b.draw.bySlot) for (const r of b.runs) if (!r.chunk.inView && r.slot >= 0) b.draw.add(r.slot, r.n);
      b.draw.end();
    }
  }

  /**
   * The bounds three culls a whole draw by in every pass: round its chunks' spheres. three sorts the piece draws
   * among themselves (after the surfaces) by their spheres' centres: at the nearest chunk in view, the kinds nearest
   * the camera go first (the whole ring's centre would order them at random); grown to keep every chunk inside.
   */
  private boundsFrom(b: Batch, nearest: Chunk | null): void {
    const bounds = b.draw!.geometry.boundingSphere!;
    b.bounds.getBoundingSphere(bounds);
    if (nearest === null) return;
    point.set(nearest.centre[0], nearest.centre[1], nearest.centre[2]);
    bounds.radius += point.distanceTo(bounds.center);
    bounds.center.copy(point);
  }

  /** A chunk's sphere in the world, written to `out`. */
  private worldSphere(c: Chunk, out: THREE.Sphere): THREE.Sphere {
    const w = this.root.matrixWorld.elements;
    const [x, y, z] = c.centre;
    out.center.set(x * w[0]! + y * w[4]! + z * w[8]! + w[12]!, x * w[1]! + y * w[5]! + z * w[9]! + w[13]!, x * w[2]! + y * w[6]! + z * w[10]! + w[14]!);
    out.radius = c.radius;
    return out;
  }

  /** Whether the view, as it was last culled for, sees a chunk. */
  private seesNow(c: Chunk): boolean {
    if (this.view.camera === null) return false;
    const { center: at, radius } = this.worldSphere(c, sphere);
    const sees = this.view.side(at.x, at.y, at.z, radius) !== SphereSide.Outside;
    this.spheres.seen[c.place] = sees ? 1 : 0;
    return sees;
  }

  private putSphere(c: Chunk): void {
    const { center: at, radius } = this.worldSphere(c, sphere);
    this.spheres.put(c.place, at.x, at.y, at.z, radius);
  }

  /** The chunks' spheres, where the group stands now. */
  private placeSpheres(): void {
    const w = this.root.matrixWorld.elements;
    const { stood } = this;
    let same = true;
    for (let i = 0; i < 16 && same; i += 1) same = stood[i] === w[i];
    if (same) return;
    stood.set(w);
    for (const c of this.chunks.values()) this.putSphere(c);
  }

  /**
   * What the view sees of the chunks as its cameras are now, and the order of the draws holding a chunk that came
   * into view or left it. Runs before a pass draws when the view moved: its matrices change only between frames, so
   * no pass of this frame drew yet (what is written after a pass of the same frame drew it would change that pass's
   * draw too, on a backend that uploads before the frame's commands run).
   */
  private cull(): void {
    if (this.viewCameras.length === 0 || !this.view.set(this.viewCameras)) return;
    this.culls++;
    this.placeSpheres();
    let changed = false;
    this.spheres.look(this.view, (i) => {
      const c = this.sphereOf[i]!;
      c.inView = !c.inView;
      changed = true;
      for (const r of c.runs) r.batch.unordered = true;
    });
    if (!changed) return;
    this.reorders++;
    this.writeOrders();
  }

  /** Whether the pass of `camera` sees what the view does (else it draws every copy). */
  private seenBy(scene: THREE.Scene, camera: THREE.Camera): boolean {
    if (scene.overrideMaterial === null && !this.named && camera !== this.viewCameras[0]) {
      // A new view: everything this pass, culled for it from the next pass on.
      this.viewCameras = [camera];
      this.view.clear();
      return false;
    }
    this.cull();
    return this.view.is(camera);
  }

  /**
   * The kinds with a chunk that can reach into `region`, found for all the kinds at once. The lamps ask it of every
   * kind, each lamp for the sphere it lights, frame after frame, and neither they nor the chunks move: that is kept, and
   * found again when the sphere, the runs or the place of the world are others. `region` null: a region that is no
   * sphere, found for each question. `asks`: a function of the one question at hand.
   */
  private kindsIn(region: THREE.Sphere | null, asks: CasterRegionTest): ReadonlySet<Batch> {
    if (this.reachAsks === asks) return this.reachKinds;
    this.reachAsks = asks;
    if (region === null) {
      const kinds = this.askedKinds;
      kinds.clear();
      for (const chunk of this.chunks.values()) if (asks(this.worldSphere(chunk, sphere))) for (const r of chunk.runs) kinds.add(r.batch);
      this.reachKinds = kinds;
      return kinds;
    }
    let reach = this.reaches.get(region);
    if (reach === undefined) this.reaches.set(region, (reach = { of: new Float64Array(REACH_NUMBERS), flushes: -1, kinds: new Set() }));
    const { of, kinds } = reach;
    const { center: c, radius } = region;
    const place = this.root.matrixWorld.elements;
    let same = reach.flushes === this.flushes && of[0] === c.x && of[1] === c.y && of[2] === c.z && of[3] === radius;
    for (let i = 4; i < REACH_NUMBERS && same; i += 1) same = of[i] === place[i - 4];
    if (!same) {
      of[0] = c.x;
      of[1] = c.y;
      of[2] = c.z;
      of[3] = radius;
      for (let i = 4; i < REACH_NUMBERS; i += 1) of[i] = place[i - 4]!;
      reach.flushes = this.flushes;
      kinds.clear();
      this.placeSpheres();
      const { at } = this.spheres;
      for (const chunk of this.chunks.values()) {
        const o = chunk.place * SPHERE_NUMBERS;
        const reaches = radius + at[o + 3]!;
        if ((at[o]! - c.x) ** 2 + (at[o + 1]! - c.y) ** 2 + (at[o + 2]! - c.z) ** 2 <= reaches * reaches) for (const r of chunk.runs) kinds.add(r.batch);
      }
    }
    this.reachKinds = kinds;
    return kinds;
  }

  /**
   * A kind's runs in the chunks a shadow pass takes: found for every kind at once, when the first of them asks. A lamp's
   * view (a perspective's) is told of none where it sees no copy of them: it is far smaller than a chunk, and each kind
   * it is handed is a draw. (Of one it sees it takes all runs: the next view's are the same then, and need no writing.)
   */
  private runsNear(b: Batch, camera: THREE.Camera, meets: CasterRegionTest | null): readonly Run[] {
    const moved = this.caster.set(camera);
    if (moved || this.casterMeets !== meets || this.casterAt !== this.flushes) {
      this.casterMeets = meets;
      this.casterAt = this.flushes;
      for (const k of this.nearKinds) k.near.length = 0;
      this.nearKinds.length = 0;
      for (const c of this.chunks.values()) {
        const at = this.worldSphere(c, sphere);
        if (this.caster.side(at.center.x, at.center.y, at.center.z, at.radius) === SphereSide.Outside) continue;
        if (meets !== null && !meets(at)) continue;
        for (const r of c.runs) {
          if (r.slot < 0) continue;
          if (r.batch.near.length === 0) this.nearKinds.push(r.batch);
          r.batch.near.push(r);
        }
      }
      this.casterIsLamp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true && lampPatchesOn();
      if (this.casterIsLamp) this.casterPlanes = planesWithin(planesOf(camera), this.root.matrixWorld.elements, this.casterPlanes);
    }
    if (this.casterIsLamp && b.near.length > 0 && !b.draw!.sees(b.near, this.casterPlanes)) return NO_RUNS;
    return b.near;
  }
}

/** A run's copies' spheres (centre xyz in the run's metres, radius): the piece's bounds through each matrix. */
function pieceSpheres(r: PieceRun): Float32Array {
  const g = r.kind.geometry;
  if (g.boundingSphere === null) g.computeBoundingSphere();
  const { center: c, radius } = g.boundingSphere!;
  const out = new Float32Array(r.n * 4);
  const m = r.matrices;
  for (let i = 0; i < r.n; i++) {
    const o = i * INSTANCE_MATRIX_FLOATS;
    for (let a = 0; a < 3; a++) out[i * 4 + a] = m[o + a]! * c.x + m[o + 4 + a]! * c.y + m[o + 8 + a]! * c.z + m[o + 12 + a]!;
    out[i * 4 + 3] = radius * maxScaleOf(m, o);
  }
  return out;
}
