/**
 * A voxel world's near surfaces (chunks, mip nodes, seams) drawn together. Each is a mesh of its own, for picking,
 * decals, shadows and occlusion; drawn so, each costs the processor a render object a frame, and a city's ground is
 * over a hundred. Here their geometry stands in shared buffers (`copy-geometry-pool.ts`) and what their shader reads
 * per object in rows (`voxel-ground-rows.ts`), so all the surfaces of one program and one buffer are one draw: a
 * list of indirect draws, one a surface in view, nearest first.
 *
 * A pooled surface is hidden from the view ({@link HIDDEN_BY_POOL}) and stays what it was to everything else: rays hit
 * it, and shadow cameras draw it until the program for their shared casters is built (`voxel-ground-casters.ts`). It
 * draws on its own again while something reads it as an object of its own: a decal over it, a see-through subject
 * behind it ({@link OwnDraws}). Nothing is pooled until the pooled programs are built ({@link VoxelGroundPool.ready}),
 * nor from when the device refuses one on: the same surfaces drawn alone need less of it.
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
 * them, by a second set of arguments, and so does one that draws itself for a decal's sake. One that a see-through subject
 * stands behind is drawn whole. The world's structure grids have theirs carved with them ({@link VoxelGroundPool.grid});
 * all else of a grid's surfaces they draw themselves.
 */
import * as THREE from 'three';
import { IndirectStorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import { CopyGeometryPools, type CopyGeometryPoolLease } from './copy-geometry-pool';
import { disposeObjectTree, disposeSharingGeometry, liveRenderers, releaseStorage } from './dispose';
import { choosesWhatIsDrawn } from './draw-hooks';
import { mayBeLeftOut, STAND_INS_KEY } from './first-draws';
import { drawnLive, programRefused } from './node-builds';
import { DECAL_LAYERS_KEY, DRAWS_SURFACES_KEY } from './projected-decals';
import { EYE, SphereSide, type CullView } from './view-cull';
import { HIDDEN_BY_ISOLATION, HIDDEN_BY_POOL, hiddenFromView, hideFromView, hidingStamp, mayBeShown, viewNumberOf, viewsLeftOut } from './view-hidden';
import { GroundCasters } from './voxel-ground-casters';
import { GROUND_ROWS } from './voxel-ground-rows';
import { PIECE_RENDER_ORDER } from './voxel-piece-batches';
import { reliefPlaceKey, reliefSurface, type OwnReason, type ReliefLines, type ReliefSurface, type VoxelReliefDraw } from './voxel-relief-draw';
import { ReliefGrid, type AskedSurface, type NearSurfaces, type SurfaceBodies } from './voxel-relief-grid';
import { VOXEL_SURFACE_KEY, type VoxelSurface, type VoxelSurfaceObject } from './voxel-surface';

/** A shared buffer's room: a few hold a world's near field, so its draws are a few. */
const CHUNK_VERTICES = 1 << 18;
const CHUNK_INDICES = 1 << 19;
/** An indexed indirect draw's arguments (index count, instances, first index, base vertex, first instance). */
const ARGS = 5;

/**
 * After every other opaque draw but the kit pieces (`PIECE_RENDER_ORDER`). One draw holds near and far surfaces, so it
 * has no place of its own in the order by distance; its shader costs more than most of what stands on the ground, so
 * it goes where the depth test leaves unshaded what the props hide.
 */
export const GROUND_RENDER_ORDER = PIECE_RENDER_ORDER / 2;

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

interface WorldBox {
  readonly min: readonly number[];
  readonly max: readonly number[];
}

function meetsAny(s: THREE.Sphere, boxes: readonly WorldBox[]): boolean {
  const { x, y, z } = s.center;
  const r = s.radius;
  for (let i = 0; i < boxes.length; i += 1) {
    const { min, max } = boxes[i]!;
    if (min[0]! <= x + r && max[0]! >= x - r && min[1]! <= y + r && max[1]! >= y - r && min[2]! <= z + r && max[2]! >= z - r) return true;
  }
  return false;
}

/** What one picture draws of a group. */
interface Seen {
  /** The surfaces drawn for it, nearest first, and those in its view that draw alone. */
  readonly inView: Member[];
  readonly alone: Member[];
  /** The byte offsets of the arguments drawn for it. */
  readonly offsets: number[];
}

interface Group {
  readonly key: string;
  readonly mesh: THREE.Mesh;
  readonly members: Set<Member>;
  readonly views: Seen[];
  /** The byte offsets of the arguments drawn for a camera that is no picture's. */
  readonly all: number[];
}

interface Member {
  readonly mesh: THREE.Mesh;
  /** Its material as pooled (a surface given another program changes group). */
  material: THREE.Material | null;
  group: Group | null;
  lease: CopyGeometryPoolLease | null;
  row: number;
  /** Why it must draw itself, as last asked ({@link OwnDraws}). */
  why: OwnReason;
  /** That, or that it is hidden for another reason, as the lists have it (null: the shared draw has it). */
  now: OwnReason | 'hidden';
  /** It came or changed since it was asked about. */
  fresh: boolean;
  readonly sphere: THREE.Sphere;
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
  private readonly pools = new CopyGeometryPools({ chunkVertices: CHUNK_VERTICES, chunkIndices: CHUNK_INDICES, spare: true });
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

  add(mesh: THREE.Mesh, bodies: SurfaceBodies | null = null): void {
    const relief = bodies === null ? null : reliefSurface(mesh, bodies, false, () => m.now);
    const m: Member = { mesh, material: null, group: null, lease: null, row: -1, why: null, now: 'hidden', fresh: true, sphere: relief?.sphere ?? new THREE.Sphere(), distance: 0, relief };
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

  /** Surfaces were shown or hidden, or left out of a picture: they are looked at and listed again. */
  listAgain(): void {
    this.relook = this.relist = true;
  }

  /** A mask was put on everything below the root: the shared draws take no decal all the same, and what the surfaces take is asked again. */
  decalLayersSet(): void {
    for (const g of this.groups.values()) g.mesh.userData[DECAL_LAYERS_KEY] = 0;
    this.asked = null;
    this.relook = this.relist = true;
  }

  /** Before a frame's draw, after what hides draws from the view was decided. */
  update(view: CullView, own: OwnDraws | null): void {
    if (!this.ready || view.camera === null) return;
    for (const g of this.groups.values()) {
      if (!programRefused(g.mesh.material as THREE.Material)) continue;
      this.ready = false;
      for (const m of this.members.values()) this.leave(m);
      this.relief?.list([], []);
      return;
    }
    // One that comes while a player walks is one among thousands: the others stay as they are.
    const came = this.changed ? this.followChanged() : NOTHING;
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
    for (const m of all || (asks && again && near!.length > 0) ? this.members.values() : came) {
      if (m.group === null) continue;
      const ask = asks && (m.fresh || (again && (near === null || meetsAny(m.sphere, near))));
      if (!all && !ask && !m.fresh) continue;
      const { mesh } = m;
      if (all || m.fresh) this.cast(m);
      m.fresh = false;
      // Hidden for another reason it is drawn by neither; one that must draw itself is the view's again.
      if (!asks) m.why = null;
      else if (ask) m.why = reasonOf(own, mesh, view);
      const { why } = m;
      hideFromView(mesh, HIDDEN_BY_POOL, why === null);
      const now = mayBeShown(mesh) ? why : 'hidden';
      if (now === m.now) continue;
      m.now = now;
      this.relist = true;
    }
    if (!this.relist && this.relief?.outdated === true) this.relist = true;
    const seen = view.guard ?? view;
    if (!this.relist && seen.stamp === this.stamp && this.drawnFor(view)) return;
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
    for (const g of this.groups.values()) this.list(g, seen, carved);
    this.relief?.list(carved, [...this.cameras]);
  }

  /** What {@link OwnDraws} says in this frame of a structure grid's surface (which draws itself whatever it is). */
  private reasonFor(s: AskedSurface): OwnReason {
    const { turn, own, view, again, near } = this.asking;
    if (s.asked === turn) return s.why;
    // As it was answered in the frame before, unless something changed near it.
    const stands = s.asked === turn - 1 && !(again && (near === null || meetsAny(s.sphere, near)));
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
    let surfaces = 0;
    let inView = 0;
    for (const g of this.groups.values()) {
      surfaces += g.all.length;
      for (const v of g.views) inView += v.offsets.length;
    }
    return { draws: this.groups.size, surfaces, inView, bytes: this.pools.stats().poolBytes };
  }

  dispose(): void {
    this.ready = false;
    if (this.scene !== null) drawnIn.get(this.scene)?.delete(this);
    for (const m of this.members.values()) this.leave(m);
    for (const list of [this.members, this.came, this.apart]) list.clear();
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
    this.pools.flushUploads(() => undefined);
    return came;
  }

  /** A member's group, row and arguments as its mesh stands now. */
  private follow(m: Member): void {
    const { mesh } = m;
    const material = mesh.material as THREE.Material;
    m.fresh = true;
    if (m.group !== null && m.material !== material) this.leave(m);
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
      m.group.members.add(m);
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

  private leave(m: Member): void {
    const g = m.group;
    if (g === null) return;
    this.casters?.leave(m);
    hideFromView(m.mesh, HIDDEN_BY_POOL, false);
    g.members.delete(m);
    m.lease?.release();
    this.surface.groundRows.give(m.row);
    m.group = null;
    m.lease = null;
    m.row = -1;
    m.now = 'hidden';
    if (m.relief !== null) {
      this.relief?.flatten(m.relief);
      m.relief.row = -1;
    }
    this.relist = true;
    if (g.members.size > 0) return;
    this.groups.delete(g.key);
    g.mesh.removeFromParent();
    disposeObjectTree(g.mesh);
    disposeSharingGeometry(g.mesh.geometry, []);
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
    const from = lease.chunk.geometry;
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
    // A surface a decal reaches draws on its own: nothing drawn here takes one.
    mesh.userData[DECAL_LAYERS_KEY] = 0;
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
    const g: Group = { key, mesh, members: new Set(), views, all };
    this.groups.set(key, g);
    return g;
  }

  /** What each picture draws of a group; the surfaces of it that are drawn carved go into `carved`, by picture. */
  private list(g: Group, view: CullView, carved: readonly ReliefSurface[][]): void {
    g.all.length = 0;
    for (const m of g.members) if (m.now === null) g.all.push(offsetOf(m));
    while (g.views.length < view.count) g.views.push({ inView: [], alone: [], offsets: [] });
    g.views.length = view.count;
    let any = g.all.length > 0;
    for (let i = 0; i < view.count; i += 1) {
      const { inView, alone, offsets } = g.views[i]!;
      const picture = 1 << viewNumberOf(view.cameraOf(i)!);
      inView.length = alone.length = 0;
      const ex = view.eyes[i * EYE]!, ey = view.eyes[i * EYE + 1]!, ez = view.eyes[i * EYE + 2]!;
      for (const m of g.members) {
        if (m.now === 'hidden' || (viewsLeftOut(m.mesh) & picture) !== 0) continue;
        const { center: c, radius } = m.sphere;
        if (view.sideOf(i, c.x, c.y, c.z, radius) === SphereSide.Outside) continue;
        m.distance = Math.hypot(c.x - ex, c.y - ey, c.z - ez) - radius;
        (m.now === null ? inView : alone).push(m);
      }
      inView.sort(nearFirst);
      offsets.length = 0;
      for (const m of inView) {
        const rest = restOf(m);
        if (rest !== null) offsets.push(rest);
      }
      for (const m of [...inView, ...alone].sort(nearFirst)) if (m.relief?.carved === true) carved[i]!.push(m.relief);
      any ||= alone.length > 0;
    }
    g.mesh.visible = any;
  }
}
