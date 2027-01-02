/**
 * Draws that stay as they are, recorded once and handed to the graphics card as one.
 *
 * A kept draw (`kept-draws.ts`) skips three's work but not the way there: it is listed, handed to three, tested,
 * sorted, passed through every step round a draw, looked at and recorded, each frame, each on its own. In a town with
 * thousands of things that is most of the page's frame, for draws nothing changed about.
 *
 * So a draw that was kept for a while joins a pack: the draws of one pass that share their material, program and
 * lights. A pack's draws are recorded once, in a render bundle, and the bundle is executed. What they share is looked
 * at once a frame for all of them; of each draw only what is its own: its place, what it wears, its hooks, its part of
 * its geometry.
 *
 * A recorded draw takes its numbers (how many indices from where, how many copies) from a buffer the page writes. So
 * one that is out of view, hidden, drawn in the other pass, or drawn otherwise this once, is given no copies, and
 * nothing is recorded anew. Its uniforms, vertices and copies' columns are in buffers the recording only names: what is
 * written into them is sent as before. So one that moves stays: its new place is written, and it is as it was.
 *
 * A draw that changed in any other way leaves its pack: from that frame on it goes the way it went before there were packs,
 * and may join again once it has settled. A pack whose shared state changed is dissolved. The card refuses a whole frame
 * that names a destroyed buffer or texture: a pack that names one is recorded again without the draws that read it.
 *
 * What the card counts itself (a set of copies it culls: `geometry.indirect`) has its numbers in the card's own buffer,
 * where the page cannot give it none. Such a draw has a bundle to itself, executed in the frames that draw it. It is
 * recorded anew when its place in that buffer is another, which costs about what drawing it once does.
 *
 * What is near is recorded first: the card leaves out what lies behind something it drew, and works for nothing on what
 * is covered later. An order is as old as its recording. Once the eye went elsewhere and near things come late in a
 * pack, it is recorded again (`late-near.ts`), one pack every few frames. For the same reason what is drawn on its own
 * and is nearest, as a player's hands, goes before the recordings.
 *
 * A draw given no copies still costs whoever plays the recording back. Where many of a pack's have been out of view for a
 * while, those in view are recorded once more by themselves, and that is executed until another of the pack is seen: the
 * whole recording is still there then, so nothing has to be made in the frame that turns to it.
 *
 * Few draws are recorded a frame ({@link RECORDED_A_FRAME}); those that wait are drawn as before.
 *
 * Not packed: see-through draws (their order changes with the eye), those both passes draw or the card tests whole
 * (`occlusion-passes.ts` offers none), those whose order counts (they ask or write no depth), those of two parts,
 * with a stencil reference or a blend colour (a bundle cannot set them), and those clipped otherwise than the pass.
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three';
import { OCCLUSION_MIN_TRIANGLES } from '@thirdlight/runtime';

import { seenFrustum } from './aimed-camera';
import { NO_AFTER_RENDER, NO_BEFORE_RENDER, SET_UP_AGAIN_KEY } from './draw-hooks';
import { heldSightOf } from './held-sight';
import { comesLate, distanceTo, nearFirst, REORDER_FRAMES, REORDER_MOVED_M } from './late-near';
import { indirectOf, keptDrawsOf, isMirrored, rulesStamp, type DrawRecord, type Kept, type KeptDraws, type LightsNode, type Part, type RenderContext, type RendererParts, type Storage } from './kept-draws';
import { materialStampAt, pollMark } from './material-looks';
import { renderCallOf, syncMaterialVariant } from './material-variant';
import { ownBindsChanged, ownInputsChanged, ownNumbersChanged } from './node-inputs';
import { collectsDraws } from './node-builds';
import { motionFrame } from './motion-vectors';
import { TELLS_KEY } from './object-news';
import { isCopiesNode } from './place-nodes';
import { decalVariant, HIT_ANY, HIT_NONE, projectedDecalsOf, receivesDecals, type DecalHitBox, type ProjectedDecals } from './projected-decals';
import { pageSearch } from './renderer-factory';
import { ARGS, ARGS_BYTES, type BoundGroup, boundOf, drawnWith, type DrawnWith, executeRecorded, type GpuBuffer, type GpuObject, groupsHold, type Named, nameOnly, namesOf, nothingSet, type PassEncoder, type PassSets, recordDraw, type Recording, type RecordingBackend, sphereOf, unname, watchEnd } from './recorded-draw';
import { sendSharedUniforms } from './draw-uniforms';
import { RestingChildren, RestingDraws, type PassedBy } from './resting-draws';
import { castsForMany } from './shadow-casters';
import { geometryStampAt, type GeometryLook } from './static-draws';

/** The page flag that has every draw handed to the card on its own (`?drawPacks=off`: a diagnostic comparison). */
export const DRAW_PACKS_URL_PARAM = 'drawPacks';

/** How often a draw is handed on as it was before it joins a pack; one whose pack ended through no change of its own. */
const SETTLED_DRAWS = 10;
const SETTLED_AGAIN = 2;
/** The most draws of a pack, and the draws recorded a frame at most (but one pack always). */
export const PACK_DRAWS = 128;
export const RECORDED_A_FRAME = 256;
/** How long (frames) a pack waits for more draws before it is recorded with them, unless this many came. */
const GATHER_FRAMES = 12;
const GATHER_DRAWS = 48;
/** What stands no further from the eye goes before the recordings. */
const BEFORE_THE_EYE_M = 2;
/** So many draws of a recording, and this share of it, show nothing for so many frames before those that do are recorded by themselves. */
const IDLE_DRAWS = 4;
const IDLE_SHARE = 0.25;
const IDLE_FRAMES = 20;
/** The frames after which a draw nobody saw gives its place up. */
const FORGET_FRAMES = 1800;

/** The packs whose numbers share one buffer, and how many draws share one dirty-upload chunk. */
const PACKS_A_PAGE = 64;
const CHUNK_DRAWS = 64;
const CHUNK_WORDS = CHUNK_DRAWS * ARGS;
const PAGE_CHUNKS = (PACKS_A_PAGE * PACK_DRAWS) / CHUNK_DRAWS;

type DrawOne = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown, lightsNode: unknown, clipping: unknown, passId: unknown) => void;

interface Member {
  /** The pass and target it is recorded for. */
  readonly of: PassPacks;
  readonly k: Kept;
  readonly part: Part;
  readonly object: THREE.Mesh;
  /** What it was recorded with (`k`'s, held here: they are asked of every recorded draw in every frame). */
  readonly geometry: THREE.BufferGeometry;
  readonly receives: boolean;
  readonly before: unknown;
  readonly after: unknown;
  readonly order: number;
  readonly layers: number;
  readonly matrix: THREE.Matrix4;
  /** Where it was drawn last, 16 numbers. */
  readonly world: Float64Array;
  readonly now: ArrayLike<number>;
  /** What it wears for the scene (a decal's variant of it may be what is drawn). */
  readonly worn: THREE.Material;
  pack: Pack | null;
  slot: number;
  /** Its bind groups as they were when it was drawn last before it joined, and those of them that are not all its pack's. */
  readonly bound: readonly BoundGroup[];
  groups: readonly BoundGroup[];
  /** Its sphere in the world (x, y, z, r; null: it is not left out by it), and the geometry's it was made from. */
  readonly sphere: Float64Array | null;
  readonly local: Float64Array;
  /** Whether it may be tested whole on the card (`occlusion-whole.ts`: one of enough triangles). */
  readonly testable: boolean;
  /** What its draw is recorded with, and the buffers and textures it read then. (Asked later, three's records may name others already, which nobody watches and its bind groups do not hold.) */
  readonly set: DrawnWith;
  names: readonly Named[];
  /** The frame it is to be drawn in (another: it is not in the picture). */
  wanted: number;
  /** Which of the decals' changes ({@link DecalNews}) its answer (`k.material`) is of. */
  decalsAt: number;
  /** Where the card's own numbers of it are (null: the page writes them), and the bundle that draws it alone from there. */
  readonly args: OwnArgs | null;
  bundle: GpuObject | null;
  /** Has its object as this pass draws it (null: nothing else sets it up otherwise; {@link SET_UP_AGAIN_KEY}). */
  readonly setUp: (() => void) | null;
  /** How far the middle of its geometry is from the eye, squared (one with a bundle of its own). */
  away: number;
  /** Its numbers as they are written. */
  start: number;
  count: number;
  copies: number;
  shown: boolean;
  /** Whether it is drawn with decals blended in. */
  readonly marks: boolean;
  /** A decal that marks it, by its row ({@link HIT_NONE}, {@link HIT_ANY}). */
  by: number;
  /** Whether it is in the short recording of its pack ({@link Pack.brief}). */
  brief: boolean;
  /** Whether it may rest (`resting-draws.ts`) once it was what it was for a while, for how many frames it was, and its place among those that do. */
  readonly mayRest: boolean;
  readonly simple: boolean;
  quiet: number;
  rest: number;
  others: boolean;
}

/** The places of a draw's numbers in a buffer the card writes. */
interface OwnArgs {
  readonly of: object;
  readonly data: Record<string, unknown>;
  readonly buffer: GpuBuffer;
  offsets: readonly number[];
}

type OwnCounted = THREE.BufferGeometry & { indirectOffset: number | readonly number[] };

/** Whether `g` reads its numbers from the places `offsets`. */
function readsFrom(g: THREE.BufferGeometry, offsets: readonly number[]): boolean {
  const at = (g as OwnCounted).indirectOffset;
  if (typeof at === 'number') return offsets.length === 1 && offsets[0] === at;
  if (at.length !== offsets.length) return false;
  for (let i = 0; i < at.length; i += 1) if (at[i] !== offsets[i]) return false;
  return true;
}

const offsetsOf = (g: THREE.BufferGeometry): readonly number[] => {
  const at = (g as OwnCounted).indirectOffset;
  return typeof at === 'number' ? [at] : [...at];
};

/** A recorded object carries its record: it is asked for at every walk of the scene. */
type Recorded = THREE.Object3D & { tlRecorded?: Member | null };

/** Whether a pass of some view has a recording of `o`. */
export function isRecorded(o: THREE.Object3D): boolean {
  return ((o as Recorded).tlRecorded ?? null) !== null;
}

/** Draws that share all but what is their own. */
interface Pack extends Recording {
  /** Of one of its draws: what they share is asked through it. */
  part: Part;
  k: Kept;
  readonly worn: THREE.Material;
  /** Its draws' render order: what hides most is drawn first. */
  readonly order: number;
  /** Its draws are counted by the card: each has its own bundle ({@link Member.bundle}), and the pack none. */
  readonly own: boolean;
  readonly storage: Storage[];
  /** The bind groups all its draws name, and whether they were as recorded when the pack was asked in the frame `wanted`. */
  shared: readonly BoundGroup[];
  sharedHolds: boolean;
  readonly members: (Member | null)[];
  /** Those that come with the next recording. */
  readonly waiting: Member[];
  waitsSince: number;
  bundle: GpuObject | null;
  /** The places the bundle draws. */
  recorded: number;
  /** A bundle of only those that were in view when it was made (null: none), how many those are, and whether it draws all that is in view now. */
  brief: GpuObject | null;
  briefly: number;
  enough: boolean;
  /** For how many frames many of the draws it executes showed nothing. */
  idle: number;
  gone: number;
  page: Page;
  /** Its first place in the page. */
  at: number;
  wanted: number;
  /** The frame it was last asked in. */
  asked: number;
  readonly want: Member[];
  /** Its draws in view that rest, and the indices they draw. */
  resting: number;
  restingIndices: number;
  hadAwake: boolean;
  /** Those of them that said others of their copies are drawn, until how many is written. */
  readonly others: Member[];
  dissolved: boolean;
  /** Last decal variant key checked against this pack's active `k.material` (`-1`: uncached). */
  decalId: number;
  decalUses: number;
  /** Where the eye was when its draws were last put in order, near ones first. */
  readonly orderedFrom: THREE.Vector3;
}

/** A buffer of draws' numbers. */
interface Page {
  readonly buffer: GpuBuffer;
  readonly numbers: Uint32Array;
  readonly dirty: Uint8Array;
  readonly free: number[];
  from: number;
  to: number;
}

/** What was drawn out of recordings, and what was recorded, since the last read (diagnostics, tests). */
export interface PackCounts {
  drawn: number;
  packs: number;
  recorded: number;
  recordings: number;
  left: number;
  dissolved: number;
}

const newCounts = (): PackCounts => ({ drawn: 0, packs: 0, recorded: 0, recordings: 0, left: 0, dissolved: 0 });

/** Whether `m` is where it was when it was drawn last. */
function placed(m: Member): boolean {
  const { now, world } = m;
  return (
    world[12] === now[12] && world[13] === now[13] && world[14] === now[14] &&
    world[0] === now[0] && world[1] === now[1] && world[2] === now[2] && world[3] === now[3] &&
    world[4] === now[4] && world[5] === now[5] && world[6] === now[6] && world[7] === now[7] &&
    world[8] === now[8] && world[9] === now[9] && world[10] === now[10] && world[11] === now[11] &&
    world[15] === now[15]
  );
}

/**
 * Whether nothing of the draw `k` changes without a word but its place, its geometry and its few own values. A draw of
 * copies that tells of them ({@link TELLS_KEY}) may ask for its own numbers too: all its members have those in common, or
 * they change with its copies.
 */
function mayRest(k: Kept, part: Part): boolean {
  const { inputs } = part;
  if (k.after !== NO_AFTER_RENDER || k.skinned || part.untold) return false;
  if (k.object.userData[TELLS_KEY] === true) return inputs === null || inputs.own.every(isCopiesNode);
  return part.own.length === 0 && k.before === NO_BEFORE_RENDER && k.columns === null && !castsForMany(k.object) && (inputs === null || (inputs.own.length === 0 && (part.common === null || inputs.ownFloats === 0)));
}

/** Whether one of `decals` lies on `m`. */
function decalsHit(m: Member, decals: ProjectedDecals | null): boolean {
  return decals !== null && receivesDecals(m.worn) && decals.hits(m.object);
}

/** Whether `m` still is what the decals leave of its material: one with marks, or one without. Which of them marks it is kept. */
function marksHold(m: Member, decals: ProjectedDecals | null): boolean {
  const hit = decalsHit(m, decals);
  m.by = hit ? decals!.hitBy(m.object) : HIT_NONE;
  return hit === m.marks;
}

/** The sphere of `m` in the world, from its geometry's and its place of now. */
function boundAgain({ sphere, local, k, matrix }: Member): void {
  const of = k.geometry.boundingSphere;
  if (sphere === null || of === null) return;
  const { center } = of;
  local[0] = center.x;
  local[1] = center.y;
  local[2] = center.z;
  local[3] = of.radius;
  _sphere.copy(of).applyMatrix4(matrix);
  sphere[0] = _sphere.center.x;
  sphere[1] = _sphere.center.y;
  sphere[2] = _sphere.center.z;
  sphere[3] = _sphere.radius;
}

/**
 * What became of a scene's decals from one frame to the next: a draw no box came to or left is not asked again. Nor is one
 * that has none where a box only went, or one that has marks for as long as one it is known to have stays: it is what it
 * was. (Joined draws reach across a level, so every bullet's mark comes to hundreds of them.)
 */
class DecalNews {
  decals: ProjectedDecals | null = null;
  /** Counts the frames that found them changed; and as it was the frame before. */
  revision = 0;
  before = 0;
  private last = -1;
  private all = false;
  private readonly came = new THREE.Box3();
  private readonly went = new THREE.Box3();
  /** The decals (their rows) that went or moved. */
  private gone = new Set<number>();

  read(decals: ProjectedDecals | null): void {
    this.before = this.revision;
    const known = decals === this.decals;
    if (decals === null || (known && decals.revision === this.last)) {
      if (!known) this.last = -1;
      this.decals = decals;
      return;
    }
    this.came.makeEmpty();
    this.went.makeEmpty();
    this.gone = emptied(this.gone);
    this.all = !known || this.last < 0 || !decals.changesSince(this.last, (b) => join(this.came, b), (b, row) => (this.gone.add(row), join(this.went, b)));
    this.decals = decals;
    this.last = decals.revision;
    this.revision += 1;
  }

  /** Whether a draw in a sphere (the four numbers of `s` from `at` on) that is marked by the decal `by` ({@link HIT_NONE}: by none) may be marked where it was not, or the other way round, as far as is known. */
  reach(by: number, s: Float64Array, at = 0): boolean {
    if (this.all) return true;
    if (by >= 0) return this.gone.has(by);
    const { min, max } = by === HIT_ANY ? this.went : this.came;
    const x = s[at]!, y = s[at + 1]!, z = s[at + 2]!, r = s[at + 3]!;
    return x + r >= min.x && x - r <= max.x && y + r >= min.y && y - r <= max.y && z + r >= min.z && z - r <= max.z;
  }
}

const join = (into: THREE.Box3, { min, max }: DecalHitBox): THREE.Box3 => into.union(_box.set(_min.fromArray(min), _max.fromArray(max)));

const _box = new THREE.Box3();
const _min = new THREE.Vector3();
const _max = new THREE.Vector3();
const _sphere = new THREE.Sphere();
const PLANES = 6;

/** So many frames a draw was what it was before it rests. */
const RESTS_AFTER = 16;

/** The packs of one pass of one render target. */
class PassPacks {
  /** Those nothing happens to. */
  readonly rests: RestingDraws<Pack, Kept['buffers'], Member>;
  private frame = 0;
  private drawnIn = -1;
  readonly members = new Map<THREE.Object3D, Member>();
  readonly packs = new Set<Pack>();
  private readonly byLook = new WeakMap<object, Pack[]>();
  private readonly pages: Page[] = [];
  /** Objects that were in a pack. */
  private readonly known = new WeakSet<THREE.Object3D>();
  private lightsNode: LightsNode = null;
  private scene: THREE.Scene | null = null;
  private target: object | null = null;
  private width = 0;
  private height = 0;
  /** Where the pass is seen from. */
  private readonly eye = new THREE.Vector3();
  /** Draws with a bundle of their own, while a frame puts them in order. */
  private readonly apart: Member[] = [];
  private readonly wantedPacks: Pack[] = [];
  private readonly late: Member[] = [];
  private readonly drawnPacks: Pack[] = [];
  private readonly bundles: GpuObject[] = [];

  private reordered = 0;
  private lookMark = 0;
  private readonly checkRestsOn = (m: Member): boolean => this.restsOn(m);
  private readonly writeRest = (m: Member, shown: boolean): void => this.write(m.pack!, m, shown, m.copies);
  private readonly stampGeometry = (look: GeometryLook): number => (look.renderId !== this.lookMark ? geometryStampAt(look, this.lookMark) : look.stamp);

  constructor(
    readonly context: RenderContext,
    private readonly r: RendererParts,
    private readonly kept: KeptDraws,
    private readonly counts: PackCounts,
    children: RestingChildren,
  ) {
    this.rests = new RestingDraws<Pack, Kept['buffers'], Member>(
      children,
      (m, seen) => this.woken(m, seen),
      (m) => {
        boundAgain(m);
        if (!m.others) m.pack!.others.push(m);
      },
      (m) => {
        boundAgain(m);
        m.decalsAt = -1;
        return marksHold(m, this.scene === null ? null : projectedDecalsOf(this.scene));
      },
    );
  }

  private get backend(): RecordingBackend {
    return this.r.backend as unknown as RecordingBackend;
  }

  begin(frame: number): void {
    this.frame = frame;
    this.wantedPacks.length = 0;
    // (What is woken from here on was not seen yet in this frame.)
    this.rests.nextFrame();
    // What ended since the last frame takes those that read it out of their recordings: the others stay, and rest.
    for (const p of [...this.packs]) {
      if (p.ended.size > 0) this.repair(p);
      else if (p.renewed && p.recorded > 0) this.encode(p);
      else p.renewed = false;
    }
    this.rests.begin(this.checkRestsOn);
  }

  /** `m` rests no more (`seen`: it is in the picture at hand, and was passed by): it is looked at as those that do not. */
  private woken(m: Member, seen: boolean): void {
    m.quiet = 0;
    m.decalsAt = -1;
    m.wanted = seen ? this.frame : this.frame - 1;
    if (m.pack !== null) m.pack.hadAwake = true;
    if (seen && this.drawnIn !== this.frame && m.pack !== null) this.wantOf(m.pack).push(m);
  }

  private wantOf(pack: Pack): Member[] {
    if (pack.wanted !== this.frame) {
      pack.wanted = this.frame;
      pack.want.length = 0;
      this.wantedPacks.push(pack);
    }
    return pack.want;
  }

  /** The walk is done: what rests is drawn as far as it is in view of `planes`. Returns how many. */
  gather(planes: Float64Array): number {
    const { rests } = this;
    const n = rests.gather(planes, this.writeRest);
    for (const p of rests.touched) this.wantOf(p);
    rests.settle();
    return n;
  }

  /** What tells nothing of `m`, which rests, is as it was. */
  private restsOn(m: Member): boolean {
    const { object, geometry, local } = m;
    const { center, radius } = geometry.boundingSphere!;
    return object.visible && object.children.length === 0 && !object.matrixAutoUpdate && !object.matrixWorldAutoUpdate && object.frustumCulled && object.layers.mask === m.layers && this.same(m) && placed(m) && groupsHold(m.groups) && !m.k.stale && (m.others || m.k.columns === null || m.k.columnsVersion === m.k.columns.version) && local[3] === radius && local[0] === center.x && local[1] === center.y && local[2] === center.z;
  }

  /** Whether `m`, which the pass would draw, is as it was recorded: it is not to be listed (`seen`: it is in view, and drawn). */
  take(m: Member, frame: number, news: DecalNews, seen: boolean): boolean {
    const { pack } = m;
    if (pack === null) return false;
    if (pack.asked !== frame) {
      pack.asked = frame;
      const sh = pack.shared;
      pack.sharedHolds = sh.length === 0 ? true : sh.length === 1 ? sh[0]!.data.group === sh[0]!.group : groupsHold(sh);
    }
    const { object } = m;
    if (pack.dissolved || !pack.sharedHolds || object.material !== m.worn || object.geometry !== m.geometry || object.receiveShadow !== m.receives || object.renderOrder !== m.order || object.onBeforeRender !== m.before || object.onAfterRender !== m.after || object.matrixWorld !== m.matrix || (seen && !this.marked(m, news))) {
      this.leave(m);
      return false;
    }
    if (!seen) return true;
    m.wanted = frame;
    if (pack.wanted === frame) pack.want.push(m);
    else this.wantOf(pack).push(m);
    if (m.quiet >= RESTS_AFTER) this.rests.offer(m);
    return true;
  }

  /** `m` is elsewhere: it is recorded as before, and where it is now is written before it is drawn (false: its faces turn round, which another pipeline draws). */
  follow(m: Member): boolean {
    if (isMirrored(m.world) !== isMirrored(m.now)) {
      this.leave(m);
      return false;
    }
    m.world.set(m.now);
    this.kept.follow(m.k);
    boundAgain(m);
    m.decalsAt = -1;
    return true;
  }

  /** What is its own of a draw and may change with nothing told of it (the rest: {@link ready}, of those in view). */
  private same(m: Member): boolean {
    const { object } = m;
    if (object.material !== m.worn || object.geometry !== m.geometry || object.receiveShadow !== m.receives || object.renderOrder !== m.order || object.onBeforeRender !== m.before || object.onAfterRender !== m.after || object.matrixWorld !== m.matrix) return false;
    return true;
  }

  /** Whether `m`, in view, still is what the decals of now leave of its material. */
  private marked(m: Member, news: DecalNews): boolean {
    const { decals } = news;
    if (decals === null) return m.k.material === m.worn;
    if (m.decalsAt === news.revision) return true;
    if ((m.decalsAt !== news.before || m.sphere === null || news.reach(m.by, m.sphere)) && !marksHold(m, decals)) return false;
    m.decalsAt = news.revision;
    return true;
  }

  private forget(m: Member): void {
    this.members.delete(m.object);
    const o = m.object as Recorded;
    if (o.tlRecorded === m) o.tlRecorded = null;
  }

  /** `m` is drawn as before from now on. */
  private leave(m: Member): void {
    this.rests.wake(m);
    this.forget(m);
    const { pack } = m;
    if (pack === null) return;
    this.counts.left += 1;
    m.pack = null;
    pack.members[m.slot] = null;
    pack.gone += 1;
    this.write(pack, m, false);
    if (pack.gone === pack.recorded && pack.waiting.length === 0) this.dissolve(pack);
  }

  /** Every draw of `pack` goes its own way again. */
  private dissolve(pack: Pack): void {
    this.counts.dissolved += 1;
    pack.dissolved = true;
    pack.bundle = pack.brief = null;
    for (const m of [...pack.members, ...pack.waiting]) {
      if (m === null) continue;
      this.rests.wake(m);
      m.pack = null;
      this.forget(m);
    }
    unname(pack);
    pack.members.length = pack.waiting.length = 0;
    pack.page.free.push(pack.at);
    this.packs.delete(pack);
    const alike = this.byLook.get(pack.k.look)!;
    alike.splice(alike.indexOf(pack), 1);
  }

  /** Something `pack` names was destroyed: it is recorded again without the draws that read it, or dissolved. */
  private repair(pack: Pack): void {
    const ended = (m: Member): boolean => m.names.some((n) => pack.ended.has(n));
    for (const m of pack.waiting.filter(ended)) {
      m.pack = null;
      this.forget(m);
      pack.waiting.splice(pack.waiting.indexOf(m), 1);
    }
    for (const m of [...pack.members]) if (m !== null && ended(m)) this.leave(m);
    if (!pack.dissolved) this.encode(pack);
  }

  dispose(): void {
    for (const p of [...this.packs]) this.dissolve(p);
    this.rests.dispose();
    for (const p of this.pages) p.buffer.destroy();
    this.pages.length = 0;
    this.wantedPacks.length = 0;
    this.late.length = 0;
    this.drawnPacks.length = 0;
    this.bundles.length = 0;
  }

  /** The numbers of `m` in the page: its part of the geometry (`shown`), or no copies. */
  private write(pack: Pack, m: Member, shown: boolean, copies = 1): void {
    const { page } = pack;
    const drawAt = pack.at + m.slot;
    const at = drawAt * ARGS;
    page.numbers[at] = m.count;
    page.numbers[at + 1] = shown ? copies : 0;
    page.numbers[at + 2] = m.start;
    m.shown = shown;
    if (shown) {
      m.copies = copies;
      if (m.rest < 0) pack.hadAwake = true;
    }
    this.rests.wrote(m, shown);
    page.dirty[drawAt >>> 6] = 1;
    if (at < page.from) page.from = at;
    if (at + ARGS > page.to) page.to = at + ARGS;
  }

  /**
   * In the render, at its first draw: what the taken draws share is looked at and sent, their numbers are written and
   * the bundles executed. What turned out not to be as it was is drawn by `one`.
   */
  draw(frame: number, scene: THREE.Scene, camera: THREE.Camera, lightsNode: LightsNode, one: DrawOne): void {
    const { r, backend } = this;
    const clipping = this.context.clippingContext ?? null;
    const { renderId } = r._nodes!.nodeFrame;
    const target = r.getRenderTarget() ?? r.getOutputRenderTarget() ?? r.getCanvasTarget();
    // (The first time there is nothing recorded for anything else.)
    const here = this.scene === null || (scene === this.scene && lightsNode === this.lightsNode && target === this.target && this.context.width === this.width && this.context.height === this.height);
    if (this.scene === null) Object.assign(this, { scene, lightsNode, target, width: this.context.width, height: this.context.height });
    if (!here) {
      Object.assign(this, { scene, lightsNode, target, width: this.context.width, height: this.context.height });
    }
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    const { wantedPacks, late, drawnPacks, bundles } = this;
    late.length = 0;
    drawnPacks.length = 0;
    bundles.length = 0;
    try {
      const decals = projectedDecalsOf(scene);
      const mark = pollMark(r, renderId);
      const call = renderCallOf(r);
      let drawn = 0;
      /** Of those, the ones the card counts (three's own numbers leave them out). */
      let counted = 0;
      let indices = 0;
      let needsSort = false;
      let prevOrder = Number.NEGATIVE_INFINITY;
      const mFrame = motionFrame();
      this.lookMark = mark;
      this.rests.lookAtGeometries(this.stampGeometry);
      for (let pi = 0; pi < wantedPacks.length; pi += 1) {
        const pack = wantedPacks[pi]!;
        if (pack.wanted !== frame || pack.dissolved) continue;
        if (pack.resting > 0) {
          let sharedOk = true;
          if (pack.ended.size > 0 || !here || pack.dissolved) sharedOk = false;
          else {
            if (pack.asked !== frame) {
              pack.asked = frame;
              const sh = pack.shared;
              pack.sharedHolds = sh.length === 0 ? true : sh.length === 1 ? sh[0]!.data.group === sh[0]!.group : groupsHold(sh);
            }
            sharedOk = pack.sharedHolds;
          }
          if (!sharedOk) this.rests.wakeOf(pack);
        }
        if (pack.ended.size > 0 && here) {
          const taken = [...pack.want];
          this.repair(pack);
          late.push(...taken.filter((m) => m.pack !== pack));
          pack.want.splice(0, pack.want.length, ...taken.filter((m) => m.pack === pack));
          if (pack.dissolved) continue;
        }
        if (!here || pack.dissolved || (!pack.own && pack.bundle === null) || (clipping !== null && clipping.cacheKey !== pack.k.clippingKey) || !this.holds(pack, camera, renderId, mark, call, decals)) {
          this.rests.wakeOf(pack);
          late.push(...pack.want);
          this.dissolve(pack);
          continue;
        }
        if (pack.others.length > 0) this.recount(pack, scene, camera, renderId, mark, mFrame);
        let any = pack.resting > 0;
        drawn += pack.resting;
        indices += pack.restingIndices;
        const { want } = pack;
        for (let i = 0; i < want.length; i += 1) {
          const m = want[i]!;
          if (!this.ready(m, scene, camera, renderId, mark, mFrame)) {
            // What its program reads of its own says once that it changed: asked again, the draw would be kept with what
            // it was given before, a texture that is gone among it.
            m.k.stale = true;
            late.push(m);
            this.leave(m);
            continue;
          }
          if (!m.shown) continue;
          any = true;
          drawn += 1;
          if (m.args !== null) counted += 1;
          else indices += m.count;
        }
        if (pack.dissolved || pack.ended.size > 0) {
          // (Its last draw left it, or what one of them sent ended something it names.)
          this.rests.wakeOf(pack);
          late.push(...want.filter((m) => m.pack === pack));
          if (this.packs.has(pack)) this.dissolve(pack);
          continue;
        }
        if (!any) continue;
        if (!pack.own) this.settleShown(pack, frame);
        const storage = pack.storage;
        if (storage.length > 0) {
          const attrs = pack.part.record._geometries.attributes;
          for (let i = 0; i < storage.length; i += 1) this.kept.sendStored(storage[i]!, attrs, renderId);
        }
        if (pack.order < prevOrder) needsSort = true;
        prevOrder = pack.order;
        drawnPacks.push(pack);
      }
      this.send();
      this.drawnIn = frame;
      // (One sent on the way may have ended what another names.)
      if (needsSort) drawnPacks.sort((a, b) => a.order - b.order);
      for (let i = 0; i < drawnPacks.length; i += 1) {
        const p = drawnPacks[i]!;
        if (p.dissolved || p.ended.size > 0 || (!p.own && p.bundle === null)) {
          this.drawnIn = -1;
          this.rests.wakeOf(p);
          this.drawnIn = frame;
          late.push(...p.want.filter((m) => m.pack === p));
          this.dissolve(p);
        } else if (!p.own) bundles.push(p.enough ? p.brief! : p.bundle!);
        else {
          const want = p.want;
          for (let j = 0; j < want.length; j += 1) {
            const m = want[j]!;
            if (m.pack === p && m.shown && m.bundle !== null) this.apart.push(m);
          }
        }
        // Those with a bundle each go near first, whichever pack they are of, after the others of their order.
        if (this.apart.length > 0 && drawnPacks[i + 1]?.order !== p.order) this.nearApart(bundles);
      }
      if (bundles.length > 0) {
        executeRecorded(backend, this.context, bundles);
        const info = r.info as { render: { drawCalls: number; triangles: number } };
        info.render.drawCalls += drawn - counted;
        info.render.triangles += indices / 3;
        this.counts.drawn += drawn;
        this.counts.packs += bundles.length;
      }
      for (let i = 0; i < late.length; i += 1) {
        const m = late[i]!;
        m.setUp?.();
        one(m.object, scene, camera, m.object.geometry, m.object.material as THREE.Material, null, lightsNode, clipping, m.k.passId ?? undefined);
      }
    } finally {
      wantedPacks.length = 0;
      late.length = 0;
      drawnPacks.length = 0;
      bundles.length = 0;
    }
  }

  /** Those of `pack` nobody asked for in this frame are given no copies; then it is known which of its recordings does. */
  private settleShown(pack: Pack, frame: number): void {
    const { members, brief, recorded } = pack;
    if (brief === null && !pack.hadAwake && pack.want.length === 0) {
      pack.enough = false;
      const idle = recorded - pack.resting;
      pack.idle = !pack.own && idle >= IDLE_DRAWS && idle >= IDLE_SHARE * recorded ? pack.idle + 1 : 0;
      return;
    }
    let shown = 0;
    let missed = 0;
    let anyAwake = false;
    for (let i = 0; i < recorded; i += 1) {
      const m = members[i];
      if (m === null || m === undefined || !m.shown) continue;
      if (m.wanted !== frame && m.rest < 0) this.write(pack, m, false);
      else {
        shown += 1;
        if (m.rest < 0) anyAwake = true;
        if (brief !== null && !m.brief) missed += 1;
      }
    }
    pack.hadAwake = anyAwake;
    pack.enough = brief !== null && missed === 0;
    const played = pack.enough ? pack.briefly : recorded;
    const idle = played - shown;
    pack.idle = !pack.own && idle >= IDLE_DRAWS && idle >= IDLE_SHARE * played ? pack.idle + 1 : 0;
  }

  /** How many copies the view draws of those of `pack` that rest and said so is asked and written, of each once it is in view. (One that is not as it was besides is woken, and looked at with those that do not rest.) */
  private recount(pack: Pack, scene: THREE.Scene, camera: THREE.Camera, renderId: number, mark: number, mFrame: number): void {
    const { others } = pack;
    let left = 0;
    for (let i = 0; i < others.length; i += 1) {
      const m = others[i]!;
      if (!m.others || m.pack !== pack) continue;
      if (!this.rests.sees(m)) others[left++] = m;
      else if (this.ready(m, scene, camera, renderId, mark, mFrame)) m.others = false;
      else this.rests.wake(m);
    }
    others.length = left;
  }

  /** The bundles of the draws in {@link apart} go to `bundles`, near ones first. */
  private nearApart(bundles: GpuObject[]): void {
    const { apart, eye } = this;
    for (let i = 0; i < apart.length; i += 1) {
      const m = apart[i]!;
      const c = m.k.geometry.boundingSphere?.center;
      if (c === undefined) {
        m.away = Number.POSITIVE_INFINITY;
      } else {
        const e = m.matrix.elements;
        const dx = e[0]! * c.x + e[4]! * c.y + e[8]! * c.z + e[12]! - eye.x;
        const dy = e[1]! * c.x + e[5]! * c.y + e[9]! * c.z + e[13]! - eye.y;
        const dz = e[2]! * c.x + e[6]! * c.y + e[10]! * c.z + e[14]! - eye.z;
        m.away = dx * dx + dy * dy + dz * dz;
      }
    }
    // (Infinity less itself is no number.)
    apart.sort((a, b) => (a.away === b.away ? 0 : a.away < b.away ? -1 : 1));
    for (let i = 0; i < apart.length; i += 1) bundles.push(apart[i]!.bundle!);
    apart.length = 0;
  }

  /** What the draws of `pack` share is as it was, and sent for this render. */
  private holds(pack: Pack, camera: THREE.Camera, renderId: number, mark: number, call: number, decals: ProjectedDecals | null): boolean {
    const { r, kept } = this;
    if (pack.part.life.gone) {
      const other = pack.members.find((m) => m !== null && !m.part.life.gone && !m.k.stale);
      if (other === undefined || other === null) return false;
      pack.part = other.part;
      pack.k = other.k;
      pack.decalId = -1;
    }
    const { k, part } = pack;
    const { record } = part;
    const nodes = r._nodes!;
    if (k.material.side !== k.side) return false;
    record.camera = camera;
    const first = part.monitor.renderId !== renderId;
    if (first) {
      nodes.updateBefore(record as never);
      kept.updateShared(nodes as never, part);
    }
    // (The variant is given its material's values.)
    if (k.material !== pack.worn) {
      if (decals === null) return false;
      if (pack.decalId === decals.id && pack.decalUses === decals.uses) {
        syncMaterialVariant(k.material, call);
      } else if (decalVariant(pack.worn, decals, call) === k.material) {
        pack.decalId = decals.id;
        pack.decalUses = decals.uses;
      } else {
        return false;
      }
    }
    if (k.look.renderId !== mark) materialStampAt(k.look, mark);
    if (k.look.stamp !== k.lookStamp) return false;
    const { around } = k;
    if (around.renderId !== renderId) kept.aroundStamp(around, r, k.scene, k.lightsNode, renderId);
    if (around.stamp !== k.aroundStamp) return false;
    const { rules } = part;
    if (rules !== null) {
      if (rules.renderId !== renderId) rulesStamp(rules, renderId);
      if (rules.stamp !== part.rulesStamp) return false;
    }
    const { common } = part;
    // (Each of them has its own copy of the values as well: one that changes is written draw by draw.)
    if (common !== null) {
      const c = common.check(renderId, mark, part.commonStamp, part.commonValues);
      if (c === 0) return false;
      if (c < 0 && (common.stamp(record, common.due(renderId, mark) ? kept.aim(nodes, record, k.material) : null, renderId, mark) !== part.commonStamp || common.valueStamp !== part.commonValues)) {
        return false;
      }
    }
    // What it did may have ended something the bundle names.
    if (pack.dissolved || pack.ended.size > 0) return false;
    if (first) {
      sendSharedUniforms(part.uniforms, r);
      part.monitor.renderId = renderId;
    }
    return true;
  }

  /** What is `m`'s own is chosen, looked at and written for this render. */
  private ready(m: Member, scene: THREE.Scene, camera: THREE.Camera, renderId: number, mark: number, mFrame: number): boolean {
    const { k, part } = m;
    const { r, kept } = this;
    const g = m.groups;
    if (k.stale || part.life.gone || (g.length > 0 && (g.length === 1 ? g[0]!.data.group !== g[0]!.group : !groupsHold(g)))) return false;
    if (m.simple) {
      const { geometry, buffers } = k;
      if (buffers.renderId !== mark) geometryStampAt(buffers, mark);
      if (buffers.buffers !== k.buffersStamp || indirectOf(geometry) !== null) return false;
      const written = k.writes !== buffers.writes;
      if (written) kept.send(k);
      if (k.moved || k.skinned || (k.movedIn !== null && k.movedIn !== mFrame)) {
        kept.place(k, r, camera);
        m.quiet = 0;
      } else if (m.mayRest) m.quiet += 1;
      const { drawRange } = geometry;
      if (!m.shown || written || k.start !== drawRange.start || k.count !== drawRange.count) {
        k.start = drawRange.start;
        k.count = drawRange.count;
        part.record.drawRange = drawRange;
        const p = part.record.getDrawParameters();
        const copies = p === null ? 0 : p.instanceCount;
        const count = p?.vertexCount ?? 0;
        const start = p?.firstVertex ?? 0;
        m.copies = copies;
        const at = (m.pack!.at + m.slot) * ARGS;
        const { numbers } = m.pack!.page;
        if (numbers[at] !== count || numbers[at + 2] !== start || numbers[at + 1] !== copies) {
          m.count = count;
          m.start = start;
          this.write(m.pack!, m, copies > 0, copies);
        }
        m.shown = copies > 0 && count > 0;
      }
      return true;
    }
    const { object } = m;
    m.setUp?.();
    const { geometry, buffers } = k;
    const hooked = k.before !== NO_BEFORE_RENDER;
    if (hooked) object.onBeforeRender(r as never, scene, camera, geometry, m.worn, null as never);
    if (buffers.renderId !== mark) geometryStampAt(buffers, mark);
    const indirect = indirectOf(geometry);
    if (buffers.buffers !== k.buffersStamp || indirect !== (m.args?.of ?? null)) return false;
    const { inputs } = part;
    const written = k.writes !== buffers.writes || (indirect !== null && k.indirectVersion !== indirect.version) || (k.columns !== null && k.columnsVersion !== k.columns.version);
    if (written) kept.send(k);
    if (inputs !== null && (part.common !== null || written)) {
      if (inputs.ownNumbers.length > 0 && ownNumbersChanged(inputs, part.values, object)) k.moved = true;
      if (inputs.own.length > 0) {
        const frame = kept.aim(r._nodes!, part.record, k.material);
        frame.object = object;
        if (ownInputsChanged(inputs, part.values, frame)) k.moved = true;
        if (part.binds.length > 0 && ownBindsChanged(part.binds)) return false;
      }
    }
    const partOwn = part.own;
    if (partOwn.length > 0) for (let i = 0; i < partOwn.length; i += 1) if (!partOwn[i]!()) return false;
    if (k.moved || k.skinned || (k.movedIn !== null && k.movedIn !== mFrame)) {
      kept.place(k, r, camera);
      m.quiet = 0;
    } else if (m.mayRest) m.quiet += 1;
    const args = m.args;
    if (args !== null) {
      if (args.data['buffer'] !== args.buffer) return false;
      const at = (geometry as OwnCounted).indirectOffset;
      if (!(typeof at === 'number' ? args.offsets.length === 1 && args.offsets[0] === at : readsFrom(geometry, args.offsets))) {
        args.offsets = offsetsOf(geometry);
        m.bundle = this.alone(m, m.pack!);
      }
      m.shown = true;
      if (k.after !== NO_AFTER_RENDER) object.onAfterRender(r as never, scene, camera, geometry, m.worn, null as never);
      return true;
    }
    const { drawRange } = geometry;
    const copiesChanged = k.columns !== null && (geometry as THREE.InstancedBufferGeometry).instanceCount !== m.copies;
    if (copiesChanged || !m.shown || written || k.start !== drawRange.start || k.count !== drawRange.count || (hooked && k.columns === null)) {
      k.start = drawRange.start;
      k.count = drawRange.count;
      part.record.drawRange = drawRange;
      const p = part.record.getDrawParameters();
      const copies = p === null ? 0 : p.instanceCount;
      const count = p?.vertexCount ?? 0;
      const start = p?.firstVertex ?? 0;
      // (None of them, where all it has are out of view: it may rest with that.)
      m.copies = copies;
      const at = (m.pack!.at + m.slot) * ARGS;
      const { numbers } = m.pack!.page;
      if (numbers[at] !== count || numbers[at + 2] !== start || numbers[at + 1] !== copies) {
        m.count = count;
        m.start = start;
        this.write(m.pack!, m, copies > 0, copies);
      }
      m.shown = copies > 0 && count > 0;
    }
    if (k.after !== NO_AFTER_RENDER) object.onAfterRender(r as never, scene, camera, geometry, m.worn, null as never);
    return true;
  }

  private send(): void {
    const { queue } = this.backend.device;
    for (let pi = 0; pi < this.pages.length; pi += 1) {
      const p = this.pages[pi]!;
      if (p.to <= p.from) continue;
      const { dirty, numbers, buffer, from, to } = p;
      const c0 = Math.floor(from / CHUNK_WORDS);
      const c1 = Math.floor((to - 1) / CHUNK_WORDS);
      let c = c0;
      while (c <= c1) {
        if (dirty[c] === 0) {
          c += 1;
          continue;
        }
        const startChunk = c;
        let endChunk = c + 1;
        while (endChunk <= c1) {
          if (dirty[endChunk] !== 0) {
            endChunk += 1;
          } else if (endChunk + 1 <= c1 && dirty[endChunk + 1] !== 0) {
            endChunk += 2;
          } else {
            break;
          }
        }
        const w0 = Math.max(from, startChunk * CHUNK_WORDS);
        const w1 = Math.min(to, endChunk * CHUNK_WORDS);
        queue.writeBuffer(buffer, w0 * 4, numbers, w0, w1 - w0);
        c = endChunk;
      }
      dirty.fill(0, c0, c1 + 1);
      p.from = Number.POSITIVE_INFINITY;
      p.to = 0;
    }
  }

  /** `k` was just drawn as it was, for `object` in `worn`: it joins a pack once it has settled. */
  offer(k: Kept, object: THREE.Mesh, worn: THREE.Material, frame: number): void {
    if (k.unpacked !== null || k.redrawn < (this.known.has(object) ? SETTLED_AGAIN : SETTLED_DRAWS) || this.members.has(object)) return;
    const decals = projectedDecalsOf(k.scene);
    const why = this.refusal(k, object, worn, decals);
    if (why !== null) {
      k.unpacked = why;
      return;
    }
    const part = k.parts[0]!;
    const { drawRange } = k.geometry;
    const bounds = sphereOf(object);
    const sphere = bounds === null ? null : _sphere.copy(bounds).applyMatrix4(object.matrixWorld);
    const { index } = k.geometry;
    const vertices = index === null ? (k.geometry.getAttribute('position')?.count ?? 0) : index.count;
    const indirect = indirectOf(k.geometry);
    const indirectData = indirect === null ? null : this.backend.get(indirect);
    const args = indirect === null ? null : { of: indirect, data: indirectData!, buffer: indirectData!['buffer'] as GpuBuffer, offsets: offsetsOf(k.geometry) };
    const set = drawnWith(this.backend, part.record);
    const names = namesOf(this.backend, part.record, set);
    // (three takes a texture that is disposed out of what a draw is bound to: its bind groups still hold it.)
    if (names === null) return;
    if (args !== null) names.push(args.buffer);
    const setUp = (object.userData[SET_UP_AGAIN_KEY] as (() => void) | undefined) ?? null;
    const inputs = part.inputs;
    const simple =
      setUp === null &&
      k.before === NO_BEFORE_RENDER &&
      k.after === NO_AFTER_RENDER &&
      args === null &&
      k.columns === null &&
      part.own.length === 0 &&
      (inputs === null || (inputs.ownNumbers.length === 0 && inputs.own.length === 0));
    // (Its indices are none until its first turn counts them, as the page's numbers have it: a range may be endless.)
    const m: Member = {
      args, bundle: null, setUp,
      of: this, sphere: sphere === null ? null : Float64Array.of(sphere.center.x, sphere.center.y, sphere.center.z, sphere.radius), testable: vertices / 3 >= OCCLUSION_MIN_TRIANGLES,
      local: bounds === null ? new Float64Array(4) : Float64Array.of(bounds.center.x, bounds.center.y, bounds.center.z, bounds.radius),
      geometry: k.geometry, receives: k.receives, before: k.before, after: k.after, order: object.renderOrder, matrix: object.matrixWorld, world: Float64Array.from(k.world), now: object.matrixWorld.elements,
      k, part, object, worn, pack: null, slot: -1, bound: boundOf(this.backend, part.record), groups: [], set, names, wanted: -1, decalsAt: -1, away: 0, start: drawRange.start, count: 0, copies: 1, shown: false, brief: false, marks: k.material !== worn, by: k.material !== worn ? HIT_ANY : HIT_NONE,
      layers: object.layers.mask, mayRest: mayRest(k, part) && args === null && sphere !== null && vertices / 3 < OCCLUSION_MIN_TRIANGLES, simple, quiet: 0, rest: -1, others: false,
    };
    this.members.set(object, m);
    this.known.add(object);
    const pack = this.packFor(m);
    if (pack.waiting.length === 0) pack.waitsSince = frame;
    pack.waiting.push(m);
    for (const n of m.names) watchEnd(n, pack);
  }

  /** Why the draw `k` is in no pack (null: it may be). */
  private refusal(k: Kept, object: THREE.Mesh, worn: THREE.Material, decals: ProjectedDecals | null): string | null {
    const { material } = k;
    if (k.object !== object || object.material !== worn) return 'another draw';
    if (k.parts.length !== 1 || k.over !== null || k.caster !== null) return 'parts';
    if (k.clipping !== (this.context.clippingContext ?? null)) return 'clipping';
    if (material.stencilWrite || material.blending === THREE.CustomBlending) return 'pass state';
    // (What is seen of such a draw depends on what was drawn before it.)
    if (!material.depthTest || !material.depthWrite || material.depthFunc !== THREE.LessEqualDepth) return 'order';
    if (heldSightOf(object) !== undefined) return 'held';
    const hit = decals !== null && receivesDecals(worn) && decals.hits(object);
    // (Until its decals' program is there it is drawn without them.)
    if (hit !== (material !== worn)) return hit ? 'waits for decals' : 'variant';
    return null;
  }

  /** The pack `m` belongs to, with room for it. */
  private packFor(m: Member): Pack {
    const { k, part } = m;
    let alike = this.byLook.get(k.look);
    if (alike === undefined) this.byLook.set(k.look, (alike = []));
    for (const p of alike) {
      const a = p.part;
      if (p.members.length - p.gone + p.waiting.length < PACK_DRAWS && p.worn === m.worn && p.own === (m.args !== null) && p.order === m.object.renderOrder && p.k.clippingKey === k.clippingKey && p.k.lookStamp === k.lookStamp && p.k.side === k.side && p.k.around === k.around && p.k.aroundStamp === k.aroundStamp && a.monitor === part.monitor && a.rules === part.rules && a.rulesStamp === part.rulesStamp && a.common === part.common && a.commonStamp === part.commonStamp && a.commonValues === part.commonValues) return p;
    }
    let page = this.pages.find((p) => p.free.length > 0);
    if (page === undefined) {
      const bytes = PACKS_A_PAGE * PACK_DRAWS * ARGS_BYTES;
      // (GPUBufferUsage.COPY_DST | INDIRECT)
      page = { buffer: this.backend.device.createBuffer({ label: 'draw packs', size: bytes, usage: 0x8 | 0x100 }), numbers: new Uint32Array(bytes / 4), dirty: new Uint8Array(PAGE_CHUNKS), free: Array.from({ length: PACKS_A_PAGE }, (_, i) => i * PACK_DRAWS), from: Number.POSITIVE_INFINITY, to: 0 };
      this.pages.push(page);
    }
    const pack: Pack = { part, k, worn: m.worn, order: m.object.renderOrder, own: m.args !== null, storage: [], members: [], waiting: [], waitsSince: 0, bundle: null, recorded: 0, brief: null, briefly: 0, enough: false, idle: 0, gone: 0, page, at: page.free.pop()!, wanted: -1, asked: -1, shared: [], sharedHolds: true, want: [], resting: 0, restingIndices: 0, hadAwake: true, others: [], dissolved: false, decalId: -1, decalUses: -1, orderedFrom: new THREE.Vector3(), names: new Set(), ended: new Set(), renewed: false };
    alike.push(pack);
    this.packs.add(pack);
    return pack;
  }

  /** After the pass: packs with enough waiting for them are recorded with them, the rest of the frame's allowance long. */
  record(frame: number): void {
    let left = RECORDED_A_FRAME;
    for (const pack of [...this.packs]) {
      if (pack.ended.size > 0) {
        this.repair(pack);
        if (pack.dissolved) continue;
      }
      const waits = pack.waiting.length;
      if (waits === 0 || (waits < GATHER_DRAWS && frame - pack.waitsSince < GATHER_FRAMES)) continue;
      const n = waits + pack.members.length - pack.gone;
      if (left < RECORDED_A_FRAME && n > left) continue;
      left -= n;
      this.encode(pack);
      if (left <= 0) return;
    }
    if (left < RECORDED_A_FRAME) return;
    if (frame - this.reordered >= REORDER_FRAMES) this.reorder(frame);
    if (this.reordered !== frame) this.shorten(frame);
  }

  /** One pack many of whose draws have shown nothing for a while has those that do recorded by themselves. */
  private shorten(frame: number): void {
    for (const pack of this.packs) {
      if (pack.idle < IDLE_FRAMES || pack.wanted !== frame || pack.bundle === null || pack.renewed || pack.ended.size > 0) continue;
      const e = this.backend.pipelineUtils.createBundleEncoder(this.context, 'draw pack, those in view');
      const sets = nothingSet();
      pack.briefly = 0;
      for (const m of pack.members) {
        if (m === null) continue;
        m.brief = m.shown;
        if (!m.brief) continue;
        this.encodeDraw(e, sets, m, pack);
        pack.briefly += 1;
      }
      pack.brief = e.finish();
      pack.idle = 0;
      this.counts.recordings += 1;
      this.counts.recorded += pack.briefly;
      return;
    }
  }

  /** One pack in which near things come after far ones by now is recorded in the order they are in. */
  private reorder(frame: number): void {
    const { eye } = this;
    for (const pack of this.packs) {
      const { orderedFrom: from } = pack;
      if (pack.own || pack.wanted !== frame || pack.want.length + pack.resting < 2 || pack.waiting.length > 0) continue;
      if (eye.distanceToSquared(from) < REORDER_MOVED_M ** 2) continue;
      if (!comesLate(pack.members, eye, frame)) {
        from.copy(eye);
        continue;
      }
      this.reordered = frame;
      this.encode(pack);
      return;
    }
  }

  /** Record `pack` with those that wait for it. */
  private encode(pack: Pack): void {
    const { backend } = this;
    const { renewed } = pack;
    pack.renewed = false;
    const now = [...pack.members.filter((m) => m !== null), ...pack.waiting].filter((m) => !m.k.stale && !m.part.life.gone && groupsHold(m.bound));
    for (const m of [...pack.members, ...pack.waiting]) {
      if (m === null) continue;
      m.pack = null;
      this.forget(m);
    }
    for (const m of pack.members) if (m !== null && m.rest >= 0 && !now.includes(m)) this.rests.wake(m);
    pack.members.length = pack.waiting.length = 0;
    nameOnly(pack, now);
    pack.gone = pack.recorded = pack.idle = 0;
    pack.hadAwake = true;
    pack.brief = null;
    pack.enough = false;
    if (now.length === 0) {
      this.dissolve(pack);
      return;
    }
    const e = pack.own ? null : backend.pipelineUtils.createBundleEncoder(this.context, 'draw pack');
    const sets = nothingSet();
    const stored = new Set<Storage>();
    nearFirst(now, this.eye);
    pack.orderedFrom.copy(this.eye);
    for (const m of now) {
      m.slot = pack.members.length;
      m.pack = pack;
      if (e === null) m.bundle = (renewed ? null : m.bundle) ?? this.alone(m, pack);
      else this.encodeDraw(e, sets, m, pack);
      m.shown = m.brief = false;
      pack.members.push(m);
      this.members.set(m.object, m);
      (m.object as Recorded).tlRecorded = m;
      this.write(pack, m, false);
      for (const s of m.part.storage) stored.add(s);
    }
    const all = now[0]!.bound.filter(({ data, group }, i) => now.every((m) => m.bound[i]?.data === data && m.bound[i]!.group === group));
    for (const m of now) m.groups = m.bound.filter(({ data }) => !all.some((g) => g.data === data));
    pack.shared = all;
    (pack.storage as Storage[]).splice(0, pack.storage.length, ...stored);
    pack.bundle = e === null ? null : e.finish();
    pack.recorded = pack.members.length;
    this.counts.recordings += 1;
    this.counts.recorded += pack.recorded;
  }

  /** The bundle of a draw the card counts. */
  private alone(m: Member, pack: Pack): GpuObject {
    const e = this.backend.pipelineUtils.createBundleEncoder(this.context, 'draw');
    this.encodeDraw(e, nothingSet(), m, pack);
    return e.finish();
  }

  /** One draw, from the numbers of its place. */
  private encodeDraw(e: PassEncoder, sets: PassSets, m: Member, pack: Pack): void {
    recordDraw(e, sets, m.set, m.bound, m.args?.buffer ?? pack.page.buffer, m.args?.offsets ?? [(pack.at + m.slot) * ARGS_BYTES]);
  }

  /** Draws nobody saw for long give their places up. */
  sweep(frame: number): void {
    for (const m of [...this.members.values()]) if (m.pack !== null && m.rest < 0 && m.wanted >= 0 && frame - m.wanted > FORGET_FRAMES) this.leave(m);
  }
}

/** A renderer's packs of one of the view's passes. */
export class DrawPacks {
  readonly counts = newCounts();
  private readonly of = new Map<RenderContext, PassPacks>();
  private now: PassPacks | null = null;
  private frame = 0;
  private taken = 0;
  private readonly view = new THREE.Frustum();
  private readonly planes = new Float64Array(PLANES * 4);
  private elsewhere: ((o: THREE.Object3D) => boolean) | null = null;
  /** The draw in view that was listed all the same this frame: the recordings are drawn when its turn comes. (three draws those of a lower order first, and near ones first: one of the usual order lets a player's hands go before it.) */
  private listed: THREE.Object3D | null = null;
  private due = false;
  private camera: THREE.Camera | null = null;
  private readonly news = new DecalNews();
  private decals: ProjectedDecals | null = null;
  private viewMask = 0;
  private readonly kept: KeptDraws | null;

  private constructor(
    private readonly r: RendererParts,
    private readonly children: RestingChildren,
  ) {
    this.kept = keptDrawsOf(r);
  }

  /** The packs for `renderer` (null: it keeps no draws, or none are wanted), those that rest among the `children` that do for any of its passes. */
  static for(renderer: object, children = new RestingChildren()): DrawPacks | null {
    const r = renderer as RendererParts;
    if (r.backend?.isWebGPUBackend !== true || keptDrawsOf(r) === null || new URLSearchParams(pageSearch()).get(DRAW_PACKS_URL_PARAM) === 'off') return null;
    return new DrawPacks(r, children);
  }

  /** A pass of `scene` is about to be listed; `elsewhere`: whether a draw the card may count, or of enough triangles to be tested whole, is not this pass's alone this once. */
  begin(scene: THREE.Object3D, camera: THREE.Camera, elsewhere: ((o: THREE.Object3D) => boolean) | null = null): void {
    this.elsewhere = elsewhere;
    this.frame += 1;
    this.taken = 0;
    this.listed = null;
    this.camera = camera;
    this.due = !collectsDraws(this.r) && (camera as THREE.ArrayCamera).isArrayCamera !== true;
    const { revision } = this.news;
    this.news.read(projectedDecalsOf(scene));
    const now = this.now;
    if (now !== null) {
      now.begin(this.frame);
      if (now.rests.size > 0 && camera.layers.mask !== this.viewMask) now.rests.wakeAll();
      else if (this.news.revision !== revision || this.news.decals !== this.decals) now.rests.wakeWithin((by, s, at) => this.news.decals === null || this.news.reach(by, s, at), (m) => !marksHold(m, this.news.decals));
    }
    this.viewMask = camera.layers.mask;
    this.decals = this.news.decals;
    if (!this.due) return;
    seenFrustum(camera, this.view);
    const srcPlanes = this.view.planes;
    const dstPlanes = this.planes;
    for (let i = 0; i < PLANES; i += 1) {
      const { normal, constant } = srcPlanes[i]!;
      const k = i * 4;
      dstPlanes[k] = normal.x;
      dstPlanes[k + 1] = normal.y;
      dstPlanes[k + 2] = normal.z;
      dstPlanes[k + 3] = constant;

    }
  }

  /** Whether the pass's draw of `o`, which is shown, comes out of a recording or lies outside the view: it is not to be listed. (One in view is listed in any case: the recordings are drawn at a draw of the pass.) */
  take(o: THREE.Object3D): boolean {
    const m = (o as Recorded).tlRecorded;
    if (m === undefined || m === null || !this.due || m.of !== this.now) return false;
    if (m.rest >= 0) this.now.rests.wake(m);
    if ((m.testable || m.args !== null) && this.elsewhere?.(o) === true) return false;
    if (!placed(m) && !this.now.follow(m)) return false;
    const seen = this.sees(m);
    if (seen && (this.listed === null || (this.listed.renderOrder < 0 && o.renderOrder >= 0))) {
      this.listed = o;
      return false;
    }
    if (!this.now.take(m, this.frame, this.news, seen)) return false;
    if (seen) this.taken += 1;
    return true;
  }

  /** The same of `o`, which no walk finds as it is handed on in place of others: whether it comes out of a recording (asked once all are listed). */
  takeBeside(o: THREE.Object3D): boolean {
    const m = (o as Recorded).tlRecorded;
    if (m === undefined || m === null || !this.due || m.of !== this.now || this.listed === null) return false;
    if ((!placed(m) && !this.now.follow(m)) || !this.now.take(m, this.frame, this.news, true)) return false;
    this.taken += 1;
    return true;
  }

  /** What the walk need not look at (null: it looks at everything). */
  passedBy(): PassedBy | null {
    return this.due && this.now !== null ? this.children : null;
  }

  /** The walk is done: what rests is drawn as far as it is in view. One of those is `listed`, if no other of the pass's draws was (the recordings are drawn at one of them). */
  walked(listed: THREE.Object3D[]): void {
    if (!this.due || this.now === null) return;
    this.taken += this.now.gather(this.planes);
    if (this.listed !== null) return;
    const one = this.now.rests.wakeOne();
    if (one === null) return;
    this.taken -= 1;
    listed.push((this.listed = one.object));
  }

  /** Whether `m`, if it is where it was recorded, is in view, as three tests it. */
  private sees(m: Member): boolean {
    const { sphere } = m;
    if (sphere === null || !m.object.frustumCulled) return true;
    const { local } = m;
    const { center, radius } = m.k.geometry.boundingSphere!;
    if (local[3] !== radius || local[0] !== center.x || local[1] !== center.y || local[2] !== center.z) boundAgain(m);
    const p = this.planes;
    const x = sphere[0]!;
    const y = sphere[1]!;
    const z = sphere[2]!;
    const r = -sphere[3]!;
    if (
      p[0]! * x + p[1]! * y + p[2]! * z + p[3]! < r ||
      p[4]! * x + p[5]! * y + p[6]! * z + p[7]! < r ||
      p[8]! * x + p[9]! * y + p[10]! * z + p[11]! < r ||
      p[12]! * x + p[13]! * y + p[14]! * z + p[15]! < r ||
      p[16]! * x + p[17]! * y + p[18]! * z + p[19]! < r ||
      p[20]! * x + p[21]! * y + p[22]! * z + p[23]! < r
    ) return false;
    return true;
  }

  /** Before each draw of the pass (`material`): before the listed one the recordings are drawn, or before one that goes ahead of it and is farther than a player's hands (`here`: this pass draws it). */
  first(object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, material: THREE.Material, lightsNode: LightsNode, one: DrawOne, here = true): void {
    // (The background covers all that was drawn before it: it asks no depth.)
    if (!this.due || !material.depthTest) return;
    const context = this.r._currentRenderContext ?? null;
    // (Of another target's recordings none is drawn: what is drawn from now on is that one's to record.)
    if (this.taken > 0 && object !== this.listed && !material.transparent && this.now?.context === context && (!here || this.leadsIn(object, camera))) return;
    this.due = false;
    if (context === null) return;
    const was = this.now;
    if (was !== null && was.context !== context) {
      // Another target than the last frame's: its draws are drawn as before.
      was.rests.wakeAll();
      const objects = [...was.members.values()].filter((m) => m.wanted === this.frame);
      for (const m of objects) {
        m.setUp?.();
        one(m.object, scene, camera, m.object.geometry, m.object.material as THREE.Material, null, lightsNode, context.clippingContext ?? null, m.k.passId ?? undefined);
      }
      this.taken = 0;
    }
    if (was?.context !== context) {
      let now = this.of.get(context);
      if (now === undefined) {
        // (A target of another size is another context: the one before is not drawn again.)
        for (const p of this.of.values()) p.dispose();
        this.of.clear();
        this.of.set(context, (now = new PassPacks(context, this.r, this.kept!, this.counts, this.children)));
      }
      this.now = now;
    }
    if (this.taken > 0) this.now!.draw(this.frame, scene, camera, lightsNode, one);
  }

  /** Whether `o`, which three has go before the listed draw, tells nothing of how far three is: nearer things may still come. */
  private leadsIn(o: THREE.Object3D, camera: THREE.Camera): boolean {
    if (o.renderOrder > this.listed!.renderOrder) return false;
    // (Copies stand anywhere, whatever the place of their draw is.)
    return o.renderOrder < 0 || (o as THREE.Mesh<THREE.InstancedBufferGeometry>).geometry.isInstancedBufferGeometry === true || distanceTo(o, camera) < BEFORE_THE_EYE_M;
  }

  /** Before a draw of the pass goes to three, and after: one handed on as it was may join a pack. */
  drawing(): void {
    this.kept!.last = null;
  }

  drew(object: THREE.Object3D, worn: THREE.Material): void {
    const k = this.kept!.last;
    if (k === null || k.unpacked !== null || this.now === null || this.camera === null) return;
    this.now.offer(k, object as THREE.Mesh, worn, this.frame);
  }

  /** The pass was drawn. */
  end(): void {
    this.camera = null;
    if (this.now === null) return;
    this.now.record(this.frame);
    if (this.frame % 600 === 0) this.now.sweep(this.frame);
  }

  /** What was counted since the last read. */
  takeCounts(): PackCounts {
    const c = { ...this.counts };
    Object.assign(this.counts, newCounts());
    return c;
  }

  dispose(): void {
    for (const p of this.of.values()) p.dispose();
    this.of.clear();
    this.now = null;
  }
}
