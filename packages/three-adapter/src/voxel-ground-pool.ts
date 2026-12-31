/**
 * A voxel world's near surfaces (chunks, mip nodes, seams) drawn together. Each is a mesh of its own, for picking,
 * decals, shadows and occlusion; drawn so, each costs the processor a render object a frame, and a city's ground is
 * over a hundred. Here their geometry stands in shared buffers (`copy-geometry-pool.ts`) and what their shader reads
 * per object in rows (`voxel-ground-rows.ts`), so all the surfaces of one program and one buffer are one draw: a
 * list of indirect draws, one a surface in view, nearest first.
 *
 * A pooled surface is hidden from the view ({@link HIDDEN_BY_POOL}) and stays what it was to everything else: rays hit
 * it, and shadow cameras draw it until the program for their shared casters is built (`voxel-ground-casters.ts`). It
 * draws on its own again while something reads it as an object of its own: a see-through subject behind it, say
 * ({@link OwnDraws}). Those that decals lie on have a shared draw beside the others', which wears the decals: a pixel
 * under none pays for none. Until that one's program is built each of them draws on its own, with its own decals.
 * Nothing is pooled until the pooled programs are built ({@link VoxelGroundPool.ready}), nor from when the device
 * refuses one on: the same surfaces drawn alone need less of it.
 *
 * What was built ahead may be of no use when a draw comes (the scene's lights are others by then), and a live frame
 * leaves out a draw without its program (`first-draws.ts`). The ground is in every picture all the same: the surfaces
 * stand in for their shared draw, and that goes on drawing one that is to draw alone and was left out.
 *
 * The lists are made for the view's guarded twin (`view-cull.ts`) and hold while the cameras stay in its band: one for
 * each picture of a split screen, with what that one has in view of what it shows (`voxel-near-parts.ts`). Another
 * camera (a probe's) draws every surface.
 *
 * The near chunks' bodies may be drawn carved instead (`voxel-relief-draw.ts`): those surfaces are drawn here without
 * them, by a second set of arguments, and so does one that draws itself while its decals have no shared draw. One that a see-through subject
 * stands behind is drawn whole. The world's structure grids have theirs carved with them ({@link VoxelGroundPool.grid});
 * all else of a grid's surfaces they draw themselves.
 */
import * as THREE from 'three';
import { IndirectStorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import { CopyGeometryPools, type CopyGeometryChunk, type CopyGeometryPoolLease, type GeometryPart } from './copy-geometry-pool';
import { disposeObjectTree, disposeSharingGeometry, liveRenderers, releaseStorage } from './dispose';
import { choosesWhatIsDrawn } from './draw-hooks';
import { mayBeLeftOut, STAND_INS_KEY } from './first-draws';
import { decalProgramsOf } from './decal-programs';
import { standAside } from './flat-scene';
import { drawnLive, programRefused } from './node-builds';
import { DECAL_LAYERS_KEY, DECALS_REACH_KEY, DRAWS_SURFACES_KEY } from './projected-decals';
import { meetsAny, SphereList, type Listed, type WorldBox } from './sphere-list';
import type { CullView } from './view-cull';
import { HIDDEN_BY_ISOLATION, HIDDEN_BY_POOL, hiddenFromView, hideFromView, hidingStamp, mayBeShown, viewNumberOf, viewsLeftOut } from './view-hidden';
import { GroundCasters } from './voxel-ground-casters';
import { GROUND_DEPTH_REACH, GroundDepth } from './voxel-ground-depth';
import { GROUND_ROWS } from './voxel-ground-rows';
import { PIECE_RENDER_ORDER } from './voxel-piece-batches';
import { reliefPlaceKey, reliefSurface, type OwnReason, type ReliefLines, type ReliefSurface, type VoxelReliefDraw } from './voxel-relief-draw';
import { ReliefGrid, type AskedSurface, type NearSurfaces, type SurfaceBodies } from './voxel-relief-grid';
import { VOXEL_SURFACE_KEY, type VoxelSurface, type VoxelSurfaceObject } from './voxel-surface';

/**
 * A shared buffer's room, and how many times that a later one may have: a few hold a world's near field, so its draws
 * are a few. (Surfaces take about three and a half indices a vertex.)
 */
const CHUNK_VERTICES = 1 << 18;
const CHUNK_INDICES = CHUNK_VERTICES * 3.5;
const CHUNK_GROWS = 4;
/** An indexed indirect draw's arguments (index count, instances, first index, base vertex, first instance). */
const ARGS = 5;

/**
 * After every other opaque draw but the kit pieces (`PIECE_RENDER_ORDER`). One draw holds near and far surfaces, so it
 * has no place of its own in the order by distance; its shader costs more than most of what stands on the ground, so
 * it goes where the depth test leaves unshaded what the props hide.
 */
export const GROUND_RENDER_ORDER = PIECE_RENDER_ORDER / 2;

/**
 * How far past its own distance (metres) a shared draw's place lies ahead of the eye: it stays ahead while the eye moves
 * on, until the lists are made again.
 */
const PLACE_AHEAD = 16;

/** Which draws must be drawn as objects of their own this frame. */
export interface OwnDraws {
  /** Whether any may (false: none is asked). */
  any(): boolean;
  of(o: THREE.Object3D, camera: THREE.Camera): OwnReason;
  /** Changes whenever `of` may answer otherwise for an object that stayed as it was (null: it may every frame). */
  stamp(): number | null;
  /** The world boxes outside which `of` answers as it did at `stamp` (null: it may answer otherwise anywhere). */
  changedSince(stamp: number): readonly WorldBox[] | null;
}

const changedNear = ({ center, radius }: THREE.Sphere, boxes: readonly WorldBox[]): boolean => meetsAny(center.x, center.y, center.z, radius, boxes);

/** What one picture draws of a group. */
interface Seen {
  /** The surfaces drawn for it, nearest first, and those in its view that draw alone. */
  readonly inView: Member[];
  readonly alone: Member[];
  /** The byte offsets of the arguments drawn for it, those of the surfaces near enough for the depth drawn first (`voxel-ground-depth.ts`) before the others: how many. */
  readonly offsets: number[];
  near: number;
}

/** One draw of many surfaces. */
interface SharedDraw {
  readonly mesh: THREE.Mesh;
  readonly views: Seen[];
  /** The byte offsets of the arguments drawn for a camera that is no picture's. */
  readonly all: number[];
}

/** The surfaces of one program and one buffer. */
interface Group {
  readonly key: string;
  readonly buffer: CopyGeometryChunk;
  readonly members: SphereList<Member>;
  /** Draws those no decal lies on. */
  readonly plain: SharedDraw;
  /** Draws those that decals lie on, with these (null: there was none yet), and whether its program is there: until then it draws nothing. */
  marked: SharedDraw | null;
  marks: boolean;
}

const drawsOf = (g: Group): readonly SharedDraw[] => (g.marked === null ? [g.plain] : [g.plain, g.marked]);

interface Member extends Listed {
  readonly mesh: THREE.Mesh;
  /** Its material as pooled (a surface given another program changes group). */
  material: THREE.Material | null;
  group: Group | null;
  lease: CopyGeometryPoolLease | null;
  row: number;
  /** Why it is none of the plain ones, as last asked ({@link OwnDraws}). */
  why: OwnReason;
  /** That, or that it is hidden for another reason, as the lists have it. */
  now: OwnReason | 'hidden';
  /** A shared draw has it, as they have it (else it draws itself, unless it is hidden). */
  shared: boolean;
  /** It came or changed since it was asked about. */
  fresh: boolean;
  distance: number;
  /** A level-0 chunk's surface with bodies, which may be drawn carved (null: another's). */
  readonly relief: ReliefSurface | null;
}

/** The pools of the voxel worlds a scene draws (its frame brings them up to date). */
const drawnIn = new WeakMap<THREE.Object3D, Set<VoxelGroundPool>>();

const NONE: ReadonlySet<VoxelGroundPool> = new Set();
const NOTHING: readonly Member[] = [];

export function groundPoolsOf(scene: THREE.Object3D): ReadonlySet<VoxelGroundPool> {
  return drawnIn.get(scene) ?? NONE;
}

type IndirectGeometry = THREE.BufferGeometry & { indirect: IndirectStorageBufferAttribute | null; indirectOffset: number | number[] };

const _place = new THREE.Vector3();
const nearFirst = (a: Member, b: Member): number => a.distance - b.distance;
/** Where a surface's arguments stand (bytes), and those that draw what is not carved of it (null: all of it is). */
const offsetOf = (m: Member): number => m.row * ARGS * Uint32Array.BYTES_PER_ELEMENT;
function restOf(m: Member): number | null {
  if (m.relief?.carved !== true) return offsetOf(m);
  return m.lease!.indexCount > m.relief.part!.bodyIndices ? offsetOf(m) + GROUND_ROWS * ARGS * Uint32Array.BYTES_PER_ELEMENT : null;
}

/**
 * `view` with those of `alone` this live frame of `scene` left out: the shared draw comes after theirs. (Where it comes
 * first, in a frame drawn in two halves, one drawn now lies over what is drawn of it here.) What `relief` carves of them
 * is drawn flat here too where that draw may be left out as well.
 */
function withLeftOut(view: number[], alone: readonly Member[], scene: THREE.Object3D, relief: VoxelReliefDraw | null): number[] {
  const whole = relief === null || relief.mayBeMissing(scene);
  let out = view;
  for (let i = 0; i < alone.length; i += 1) {
    const m = alone[i]!;
    const at = whole ? offsetOf(m) : restOf(m);
    if (at === null || !mayBeLeftOut(scene, m.mesh)) continue;
    if (out === view) out = [...view];
    out.push(at);
  }
  return out;
}

/** Why `mesh` must be an object of its own in any picture (then it is one in all of them). */
function reasonOf(own: OwnDraws, mesh: THREE.Mesh, view: CullView): OwnReason {
  let why: OwnReason = null;
  for (let i = 0; i < view.count && why !== 'whole'; i += 1) why = own.of(mesh, view.cameraOf(i)!) ?? why;
  return why;
}

export class VoxelGroundPool implements NearSurfaces {
  /** The pooled programs are built and the device draws them: surfaces are pooled from the next frame on. */
  ready = false;
  private readonly pools = new CopyGeometryPools({ chunkVertices: CHUNK_VERTICES, chunkIndices: CHUNK_INDICES, grows: CHUNK_GROWS, spare: true });
  private readonly args = new IndirectStorageBufferAttribute(new Uint32Array(2 * GROUND_ROWS * ARGS), 1);
  private readonly members = new Map<THREE.Mesh, Member>();
  /** The chunks' surfaces with bodies, by place, those of the world's structure grids, and what carves them (null: nothing does). */
  private readonly bodied = new Map<number, ReliefSurface>();
  private readonly grids = new Set<ReliefGrid>();
  private relief: VoxelReliefDraw | null = null;
  /** What {@link OwnDraws} is asked by in this frame: whose turn it is, whether an answer may have changed, and where (null: anywhere). */
  private asking: { readonly turn: number; readonly own: OwnDraws | null; readonly view: CullView | null; readonly again: boolean; readonly near: readonly WorldBox[] | null } = { turn: 0, own: null, view: null, again: true, near: null };
  private readonly groups = new Map<string, Group>();
  /** What the pooled ones cast through (null: each casts by its own mesh). */
  private casters: GroundCasters | null = null;
  /** Their depth, drawn before all else (null: it is not, its program is not built). */
  private depth: GroundDepth | null = null;
  /** A surface came, went or changed: those that came or changed are followed. */
  private changed = false;
  /** Those that did, and those without a place in the shared draws (tried again whenever a surface comes or goes, which may leave one). */
  private readonly came = new Set<Member>();
  private readonly apart = new Set<Member>();
  /** What {@link OwnDraws.stamp} said when the members were last asked about (null: ask). */
  private asked: number | null = null;
  /** What was hidden ({@link hidingStamp}) when the members were last looked at. */
  private hidings = -1;
  /** Whether any of them is shown may be another answer than it was; the lists are to be made again. */
  private relook = false;
  private relist = false;
  /** The cameras the lists were made for, a picture each. */
  private readonly cameras: THREE.Camera[] = [];
  private stamp = -1;
  private scene: THREE.Object3D | null = null;

  constructor(
    /** What the surfaces hang below (their places are within it). */
    private readonly root: THREE.Object3D,
    private readonly surface: VoxelSurface,
    /** Whether their depth is to go before all else of a picture, once its program is built ({@link depthFirst}). */
    readonly depthWanted = true,
  ) {}

  /** `scene`'s frames bring it up to date from now on (until it is disposed). */
  drawIn(scene: THREE.Object3D): void {
    let s = drawnIn.get(scene);
    if (s === undefined) drawnIn.set(scene, (s = new Set()));
    s.add(this);
    this.scene = scene;
  }

  /** The program of what they cast together is built: pooled surfaces do from the next frame on. `isStatic`: the static shadow maps hold them. */
  castTogether(isStatic: boolean): void {
    this.casters ??= new GroundCasters(this.root, this.args, isStatic);
    this.relook = true;
  }

  /** The program of their depth alone is built: the near ones' is drawn before all else of a picture from the next frame on. */
  depthFirst(): void {
    this.depth ??= new GroundDepth(this.root, this.surface.groundDepth, this.args, (camera) => this.cameras.indexOf(camera));
    this.relist = true;
  }

  add(mesh: THREE.Mesh, bodies: SurfaceBodies | null = null): void {
    const relief = bodies === null ? null : reliefSurface(mesh, bodies, false, () => m.now, () => m.now === 'marks' && !m.shared);
    const m: Member = { mesh, material: null, group: null, lease: null, row: -1, why: null, now: 'hidden', shared: false, fresh: true, sphere: relief?.sphere ?? new THREE.Sphere(), listedAt: -1, distance: 0, relief };
    if (relief !== null) this.bodied.set(reliefPlaceKey(...relief.at), relief);
    this.members.set(mesh, m);
    this.came.add(m);
    this.changed = true;
  }

  /** Who is told of the near surfaces of a structure grid in this world, which hang below `root`: they are carved with the world's own. */
  grid(root: THREE.Object3D): ReliefGrid {
    const g = new ReliefGrid(root, {
      reasonFor: (s) => this.reasonFor(s),
      listAgain: () => {
        if (this.relief?.asked === true) this.relist = true;
      },
      drop: (s) => this.relief?.drop(s),
      gone: () => this.grids.delete(g),
    });
    this.grids.add(g);
    return g;
  }

  /** `relief` carves the near surfaces' bodies from now on. */
  carveWith(relief: VoxelReliefDraw): void {
    this.relief = relief;
    this.relist = true;
  }

  /** What is carved, or how, changed: the lists are made again. */
  recarve(): void {
    this.relist = true;
  }

  /** After {@link update}: the carved surfaces' faces are split for this frame (`pictures`: what each of the view's cameras draws, in turn). */
  carve(renderer: WebGPURenderer, view: CullView, pictures: readonly ReliefLines[]): void {
    if (this.relief !== null && this.relief.frame(renderer, view, pictures)) this.relist = true;
  }

  /**
   * Whether what is to be carved shows only in a frame after this one, so that a view drawing on demand draws on: it is
   * still being built, or it is drawn for the first time, with the flat bodies over it (it might have been left out).
   */
  get coming(): boolean {
    const { relief, scene } = this;
    if (!this.ready || relief === null) return false;
    return this.relist || relief.starting || (relief.mesh.visible && scene !== null && relief.mayBeMissing(scene));
  }

  remove(mesh: THREE.Mesh): void {
    const m = this.members.get(mesh);
    if (m === undefined) return;
    this.members.delete(mesh);
    this.came.delete(m);
    this.leave(m);
    this.apart.delete(m);
    if (m.relief !== null) {
      this.relief?.drop(m.relief);
      const key = reliefPlaceKey(...m.relief.at);
      if (this.bodied.get(key) === m.relief) this.bodied.delete(key);
    }
    this.changed = true;
  }

  touch(mesh?: THREE.Mesh): void {
    if (mesh === undefined) for (const m of this.members.values()) this.came.add(m);
    else {
      const m = this.members.get(mesh);
      if (m === undefined) return;
      this.came.add(m);
    }
    this.changed = true;
  }

  /** What was written goes to where the surface lies in the shared buffers; who draws it there, and by what, stays. (One without a place is copied as it is when it takes one.) */
  wrote(mesh: THREE.Mesh, parts: readonly GeometryPart[]): void {
    const lease = this.members.get(mesh)?.lease;
    if (lease == null || lease.placement.geometry !== mesh.geometry) return;
    this.pools.rewrite(lease, parts);
  }

  /** Surfaces were shown or hidden, or left out of a picture: they are looked at and listed again. */
  listAgain(): void {
    this.relook = this.relist = true;
  }

  /** A mask was put on everything below the root: the plain shared draws take no decal all the same, and what the surfaces take is asked again. */
  decalLayersSet(): void {
    for (const g of this.groups.values()) g.plain.mesh.userData[DECAL_LAYERS_KEY] = 0;
    this.asked = null;
    this.relook = this.relist = true;
  }

  /** Before a frame's draw by `renderer`, after what hides draws from the view was decided. */
  update(view: CullView, own: OwnDraws | null, renderer: unknown): void {
    if (!this.ready || view.camera === null) return;
    for (const g of this.groups.values()) {
      if (programRefused(g.plain.mesh.material as THREE.Material)) {
        this.ready = false;
        for (const m of this.members.values()) this.leave(m);
        this.depth?.follow([]);
        this.relief?.list([], []);
        return;
      }
      const marks = g.marked !== null && this.drawsMarks(g.marked.mesh);
      if (marks === g.marks) continue;
      g.marks = marks;
      this.relook = this.relist = true;
    }
    // One that comes while a player walks is one among thousands: the others stay as they are.
    const came = this.changed ? this.followChanged() : NOTHING;
    this.pools.sendBy(renderer);
    const asks = own !== null && own.any();
    const stamp = asks ? own.stamp() : null;
    const again = stamp === null || stamp !== this.asked;
    // Decals move in most frames, most surfaces lie nowhere near them: those keep their answer.
    const near = again && stamp !== null && this.asked !== null ? own!.changedSince(this.asked) : null;
    const hidings = hidingStamp();
    // In most frames nothing any of them goes by is another than in the last one.
    const all = this.relook || hidings !== this.hidings || asks !== (this.asking.own !== null) || (asks && again && near === null);
    this.relook = false;
    this.asked = stamp;
    this.hidings = hidings;
    this.asking = { turn: this.asking.turn + 1, own: asks ? own : null, view, again, near };
    for (const m of all ? this.members.values() : came) this.settle(m, all, m.fresh || (again && (near === null || changedNear(m.sphere, near))));
    if (!all && near !== null && near.length > 0) for (const g of this.groups.values()) g.members.near(near, (m) => this.settle(m, false, true));
    if (!this.relist && this.relief?.outdated === true) this.relist = true;
    const seen = view.guard ?? view;
    const { relist } = this;
    if (!relist && seen.stamp === this.stamp && this.drawnFor(view)) return;
    this.relist = false;
    this.stamp = seen.stamp;
    this.cameras.length = 0;
    for (let i = 0; i < view.count; i += 1) this.cameras.push(view.cameraOf(i)!);
    const carved = this.cameras.map((): ReliefSurface[] => []);
    if (this.relief !== null) {
      const grids = this.relief.asked ? [...this.grids] : [];
      for (const g of grids) g.settle();
      this.relief.choose([{ root: this.root, surfaces: this.bodied }, ...grids], seen);
      for (const g of grids) g.list(seen, carved);
    }
    for (const g of this.groups.values()) this.list(g, seen, carved, relist);
    this.depth?.follow([...this.groups.values()].map((g) => [g.buffer, drawsOf(g)]));
    this.relief?.list(carved, [...this.cameras]);
  }

  /** Who draws `m`: the shared draw, itself or nothing. `ask`: why it may draw itself is asked anew; `all`: so are all of them. */
  private settle(m: Member, all: boolean, ask: boolean): void {
    if (m.group === null) return;
    const { own, view } = this.asking;
    const { mesh } = m;
    if (all || m.fresh) this.cast(m);
    m.fresh = false;
    // Hidden for another reason it is drawn by neither; one that must draw itself is the view's again.
    if (own === null) m.why = null;
    else if (ask) m.why = reasonOf(own, mesh, view!);
    const { why } = m;
    const shared = why === null || (why === 'marks' && this.marksOf(m.group, mesh));
    hideFromView(mesh, HIDDEN_BY_POOL, shared);
    this.setAside(m, shared);
    const now = mayBeShown(mesh) ? why : 'hidden';
    if (now === m.now && shared === m.shared) return;
    m.now = now;
    m.shared = shared;
    this.relist = true;
  }

  /** What {@link OwnDraws} says in this frame of a structure grid's surface (which draws itself whatever it is). */
  private reasonFor(s: AskedSurface): OwnReason {
    const { turn, own, view, again, near } = this.asking;
    if (s.asked === turn) return s.why;
    // As it was answered in the frame before, unless something changed near it.
    const stands = s.asked === turn - 1 && !(again && (near === null || changedNear(s.sphere, near)));
    s.asked = turn;
    if (own === null) s.why = null;
    else if (!stands) s.why = reasonOf(own, s.mesh, view!);
    return s.why;
  }

  /** Whether the lists are those of the view's cameras. */
  private drawnFor(view: CullView): boolean {
    if (view.count !== this.cameras.length) return false;
    for (let i = 0; i < view.count; i += 1) if (view.cameraOf(i) !== this.cameras[i]) return false;
    return true;
  }

  /** The draws made now, the surfaces in them and in view, and the shared buffers' bytes (diagnostics). */
  stats(): { readonly draws: number; readonly surfaces: number; readonly inView: number; readonly bytes: number } {
    const draws = [...this.groups.values()].flatMap(drawsOf);
    let surfaces = 0;
    let inView = 0;
    for (const d of draws) {
      surfaces += d.all.length;
      for (const v of d.views) inView += v.offsets.length;
    }
    return { draws: draws.length, surfaces, inView, bytes: this.pools.stats().poolBytes };
  }

  dispose(): void {
    this.ready = false;
    if (this.scene !== null) drawnIn.get(this.scene)?.delete(this);
    for (const m of this.members.values()) this.leave(m);
    for (const list of [this.members, this.came, this.apart]) list.clear();
    this.depth?.dispose();
    this.pools.dispose();
    // three frees a geometry's own buffers with it, never the arguments it draws by.
    for (const r of liveRenderers()) releaseStorage(r, [this.args]);
  }

  /** Follow those that came or changed, and those that had no place: they are returned. */
  private followChanged(): readonly Member[] {
    this.changed = false;
    for (const m of this.apart) this.came.add(m);
    const came = [...this.came];
    this.came.clear();
    for (const m of came) this.follow(m);
    return came;
  }

  /** A member's group, row and arguments as its mesh stands now. */
  private follow(m: Member): void {
    const { mesh } = m;
    const material = mesh.material as THREE.Material;
    m.fresh = true;
    if (m.group !== null && (m.material !== material || m.lease!.placement.geometry !== mesh.geometry)) this.leave(m);
    if (m.group === null) {
      const pooled = this.surface.pooledFor(material);
      const g = mesh.geometry;
      this.apart.add(m);
      if (pooled === null || g.index === null) return;
      const row = this.surface.groundRows.take();
      if (row < 0) return;
      this.apart.delete(m);
      const lease = this.pools.acquire(g);
      m.material = material;
      m.row = row;
      m.lease = lease;
      m.group = this.groupOf(pooled, lease, mesh);
      this.writeArgs(row, lease, lease.indexCount);
      const bodies = m.relief?.part?.bodyIndices ?? 0;
      if (bodies > 0) this.writeArgs(GROUND_ROWS + row, lease, lease.indexCount - bodies, row);
    }
    // A chunk's mesh lies in its group, which holds the place; a seam's holds its own.
    _place.copy(mesh.position);
    if (mesh.parent !== null && mesh.parent !== this.root) _place.add(mesh.parent.position);
    this.surface.groundRows.write(m.row, mesh.userData[VOXEL_SURFACE_KEY] as VoxelSurfaceObject, _place);
    if (m.relief !== null) {
      m.relief.row = m.row;
      m.relief.place.copy(_place);
    }
    const g = mesh.geometry;
    if (g.boundingSphere === null) g.computeBoundingSphere();
    m.sphere.copy(g.boundingSphere!).applyMatrix4(mesh.matrixWorld);
    m.group.members.put(m);
    this.relist = true;
  }

  /** A pooled one casts with the others while it casts at all. */
  private cast(m: Member): void {
    const { casters } = this;
    if (casters === null) return;
    const { mesh } = m;
    const casts = mesh.visible && (mesh.parent?.visible ?? false) && !hiddenFromView(mesh, HIDDEN_BY_ISOLATION);
    if (!casts) casters.leave(m);
    else if (m.fresh || !casters.has(m)) casters.cast(m, m.lease!.chunk, this.surface.groundCaster, offsetOf(m));
  }

  /**
   * One that shared draws draw and cast is in no render itself, nor is the group it alone hangs in: a city's thousand
   * and more are not gone through for every render's list ({@link standAside}).
   */
  private setAside({ mesh }: Member, shared: boolean): void {
    const group = mesh.parent === null || mesh.parent === this.root ? mesh : mesh.parent;
    if (shared && !mesh.castShadow) standAside(group.children.length === 1 ? group : mesh, true);
    else for (const o of [mesh, group]) standAside(o, false);
  }

  private leave(m: Member): void {
    const g = m.group;
    if (g === null) return;
    this.casters?.leave(m);
    hideFromView(m.mesh, HIDDEN_BY_POOL, false);
    this.setAside(m, false);
    g.members.drop(m);
    m.lease?.release();
    this.surface.groundRows.give(m.row);
    m.group = null;
    m.lease = null;
    m.row = -1;
    m.now = 'hidden';
    m.shared = false;
    if (m.relief !== null) {
      this.relief?.flatten(m.relief);
      m.relief.row = -1;
    }
    this.relist = true;
    if (g.members.all.length > 0) return;
    this.groups.delete(g.key);
    for (const { mesh } of drawsOf(g)) {
      mesh.removeFromParent();
      disposeObjectTree(mesh);
      disposeSharingGeometry(mesh.geometry, []);
    }
  }

  /** The arguments at `at` (a row, or as far past the rows): `lease`'s first `count` indices, drawn by row `row`. */
  private writeArgs(at: number, lease: CopyGeometryPoolLease, count: number, row = at): void {
    (this.args.array as Uint32Array).set([count, 1, lease.firstIndex, lease.baseVertex, row], at * ARGS);
    this.args.addUpdateRange(at * ARGS, ARGS);
    this.args.needsUpdate = true;
  }

  private groupOf(material: THREE.Material, lease: CopyGeometryPoolLease, like: THREE.Mesh): Group {
    const key = `${material.uuid}|${lease.chunk.id}`;
    const known = this.groups.get(key);
    if (known !== undefined) return known;
    const g: Group = { key, buffer: lease.chunk, members: new SphereList(), plain: this.sharedDraw(lease.chunk.geometry, material, like), marked: null, marks: false };
    // Those that decals lie on have a draw of their own: nothing drawn here takes one.
    g.plain.mesh.userData[DECAL_LAYERS_KEY] = 0;
    this.groups.set(key, g);
    return g;
  }

  /** Whether a draw is there for the surfaces of `g` that decals lie on, `like` one of them. The first one has it made; it is there once its program is. */
  private marksOf(g: Group, like: THREE.Mesh): boolean {
    if (g.marked === null) {
      const { mesh } = g.plain;
      g.marked = this.sharedDraw(mesh.geometry, mesh.material as THREE.Material, like);
      g.marked.mesh.name = 'voxel ground marked';
      // Each of its surfaces was asked for itself, and all of them are in the same layers.
      g.marked.mesh.userData[DECALS_REACH_KEY] = true;
      const layers = like.userData[DECAL_LAYERS_KEY] as number | undefined;
      if (layers !== undefined) g.marked.mesh.userData[DECAL_LAYERS_KEY] = layers;
      this.relist = true;
    }
    return g.marks;
  }

  /** Whether `mesh` draws its decals: a live frame leaves them out while their program is being built, and asks for it so. */
  private drawsMarks(mesh: THREE.Mesh): boolean {
    const with_ = this.scene === null ? null : (decalProgramsOf(this.scene)?.shownWith(mesh) ?? null);
    return with_ !== null && !programRefused(with_);
  }

  /** A draw of surfaces that lie in `from`'s buffers. */
  private sharedDraw(from: THREE.BufferGeometry, material: THREE.Material, like: THREE.Mesh): SharedDraw {
    const geometry = new THREE.BufferGeometry() as IndirectGeometry;
    for (const [name, a] of Object.entries(from.attributes)) geometry.setAttribute(name, a);
    geometry.setIndex(from.index);
    geometry.boundingSphere = new THREE.Sphere();
    geometry.indirect = this.args;
    const views: Seen[] = [];
    const all: number[] = [];
    geometry.indirectOffset = all;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'voxel ground';
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = like.receiveShadow;
    mesh.renderOrder = GROUND_RENDER_ORDER;
    mesh.userData[DRAWS_SURFACES_KEY] = true;
    mesh.userData[STAND_INS_KEY] = () => new Set(views.flatMap((v) => v.inView.map((m) => m.mesh)));
    // Picking runs against the surfaces themselves.
    mesh.raycast = () => undefined;
    mesh.onBeforeRender = choosesWhatIsDrawn((renderer, scene, camera) => {
      const seen = views[this.cameras.indexOf(camera)];
      if (seen === undefined) geometry.indirectOffset = all;
      else geometry.indirectOffset = seen.alone.length > 0 && drawnLive(renderer, scene, camera) ? withLeftOut(seen.offsets, seen.alone, scene, this.relief) : seen.offsets;
    });
    this.root.add(mesh);
    mesh.updateMatrixWorld(true);
    return { mesh, views, all };
  }

  /**
   * Where a shared draw sorts among the draws beside it (by its sphere's centre, as every draw does): as far ahead of
   * the eye as its surfaces in view are, each counting by how much of the picture it may fill. Each draw holds near and
   * far surfaces; drawn in the order they were made, the far ones of one would be coloured before the near ones of the
   * next cover them.
   */
  private place({ mesh }: SharedDraw, inView: readonly Member[], camera: THREE.Camera): void {
    let share = 0;
    let sum = 0;
    for (let i = 0; i < inView.length; i += 1) {
      const { distance, sphere } = inView[i]!;
      const away = Math.max(1, distance + sphere.radius);
      const fills = (sphere.radius / away) ** 2;
      share += fills;
      sum += fills * away;
    }
    if (share === 0) return;
    const { center } = mesh.geometry.boundingSphere!;
    center.set(0, 0, -(PLACE_AHEAD + sum / share)).applyMatrix4(camera.matrixWorld);
    mesh.worldToLocal(center);
  }

  /** What each picture draws of a group; the surfaces of it that are drawn carved go into `carved`, by picture. `relist`: what it has changed, not the view alone. */
  private list(g: Group, view: CullView, carved: readonly ReliefSurface[][], relist: boolean): void {
    const { plain, marked } = g;
    const draws = drawsOf(g);
    for (const d of draws) {
      while (d.views.length < view.count) d.views.push({ inView: [], alone: [], offsets: [], near: 0 });
      d.views.length = view.count;
      for (const v of d.views) v.inView.length = v.alone.length = v.offsets.length = 0;
      if (relist) d.all.length = 0;
    }
    /** The shared draw that has `m`. */
    const drawOf = (m: Member): SharedDraw => (m.now === null ? plain : marked!);
    if (relist) for (const m of g.members.all) if (m.shared && m.now !== 'hidden') drawOf(m).all.push(offsetOf(m));
    let alone = false;
    for (let i = 0; i < view.count; i += 1) {
      const picture = 1 << viewNumberOf(view.cameraOf(i)!);
      g.members.inView(view, i, (m, away) => {
        if (m.now === 'hidden' || (viewsLeftOut(m.mesh) & picture) !== 0) return;
        m.distance = away;
        // (What stands in for one whose own program is missing is the plain draw.)
        if (m.shared) drawOf(m).views[i]!.inView.push(m);
        else plain.views[i]!.alone.push(m);
      });
      const seen = plain.views[i]!.alone.slice();
      alone ||= seen.length > 0;
      for (const d of draws) {
        const v = d.views[i]!;
        const { inView, offsets } = v;
        inView.sort(nearFirst);
        v.near = 0;
        for (const m of inView) {
          const rest = restOf(m);
          if (rest !== null) offsets.push(rest);
          if (m.distance < GROUND_DEPTH_REACH) v.near = offsets.length;
          seen.push(m);
        }
        // (One place for all the pictures: the first one's.)
        if (i === 0) this.place(d, inView, view.cameraOf(0)!);
      }
      for (const m of seen.sort(nearFirst)) if (m.relief?.carved === true) carved[i]!.push(m.relief);
    }
    plain.mesh.visible = plain.all.length > 0 || alone;
    // (Drawn without a surface until its program is there: so it is asked for.)
    if (marked !== null) marked.mesh.visible = marked.all.length > 0 || !g.marks;
  }
}
