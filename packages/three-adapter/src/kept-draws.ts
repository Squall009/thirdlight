/**
 * Draws about which nothing changed, handed to the graphics card again as they were.
 *
 * three works every draw out anew: it looks the draw up by its object, material, target and lights, asks whether its
 * geometry, its program and its pipeline are still those it was made with, compares its place, its material and
 * whatever its program reads, and only then records it. In a town that is more than a thousand draws a picture, nine in
 * ten of which are what they were in the frame before, and being told so cost several times what recording them does.
 *
 * So a draw three had nothing to refresh for, two frames in a row, is kept: three's own record of it, with everything
 * that answer hung on. Before it is drawn again those are looked at: its material's values, its
 * geometry's buffers and its lights, each once a frame or a render for all who share them; what the refresh rules of
 * its program say theirs hang on (`observer-refresh.ts`); and what its program works out from the object other than its
 * place (`node-inputs.ts`). Alike, the draw is recorded and nothing else is done. Anything else, a change or only a
 * doubt, goes the whole way through three, and the draw is kept again once it has settled.
 *
 * An object that is elsewhere is the same draw with other numbers: what its program works out from it is worked out and
 * written, and the draw recorded as it was. Where motion is drawn it is written once more in the frame after, when the
 * place it had last is the one it has.
 *
 * A draw three refreshes every time is tried after a few such times: it may do so because the object moves all the
 * time, or for what was written into its buffers alone. A batch in the maps of the lamps, whose copies are listed anew for each,
 * never settles, and is the same draw each time but for that list. One that something else changes about every time
 * is tried more seldom.
 *
 * Its buffers have to be the same ones, those its program reads as storage too; what is written into them is sent
 * before the draw, by whichever draw comes first. The draws of a program that three compares without asking what it
 * reads (its material has no nodes) are asked what it works out from the object when something was written into their
 * vertices or another part of them is drawn: three would have worked it out again, and a batch names the places its
 * moved copies had together with their new ones.
 *
 * The first draw of a program in a render still has what all its draws share sent (the camera, the lights), kept or not.
 *
 * Not kept: what is skinned, morphed, instanced or batched by three, what runs code of its own round its draw that does
 * more than choose what is drawn (`draw-hooks.ts`), a part of a mesh with several materials, and the draws of a program
 * one of whose rules does not say what it hangs on.
 */
import * as THREE from 'three';
import { RenderObjectRefreshType } from 'three/webgpu';

import { goneSince, goneSoFar, marksGone } from './buffers-gone';
import { directDrawOf, drawDirect, type DirectDraw, type DirectRecord, type PassData } from './direct-draw';
import { drawsAsChosen, NO_AFTER_RENDER, NO_BEFORE_RENDER } from './draw-hooks';
import { casterDrawn } from './graph-share';
import { materialLookOf, materialStamp, materialStampAt, pollMark, type MaterialLook } from './material-looks';
import { MOTION_TARGET, motionFrame } from './motion-vectors';
import { collectsDraws } from './node-builds';
import { CommonInputs, inputsOfProgram, ownBindsChanged, ownBindsOf, ownInputsChanged, ownNumbersChanged, sendWritten, sentAlways, type AimedFrame, type Buffered, type HeldBuffers, type Inputs, type InputsDraw, type OwnBind } from './node-inputs';
import { buildWatchOf, hearRefreshes, type RefreshDraw, type RefreshWatch } from './observer-refresh';
import { stirred } from './object-news';
import { pageSearch } from './renderer-factory';
import { runShared, sendOwnUniforms, sendSharedUniforms, uniformsOf, type DrawUniforms } from './draw-uniforms';
import { eachWritten, environmentStamp, geometryLookOf, geometryStamp, geometryStampAt, lightsStamp, type GeometryLook } from './static-draws';

/** The page flag that has three work every draw out anew (`?keptDraws=off`: a diagnostic comparison). */
export const KEPT_DRAWS_URL_PARAM = 'keptDraws';

/** The page flag that has three record the kept draws (`?directDraws=off`: a diagnostic comparison). */
export const DIRECT_DRAWS_URL_PARAM = 'directDraws';

type Buffer = object;
export type LightsNode = Parameters<typeof lightsStamp>[0];

/** What is used of three's record of a draw. */
export interface DrawRecord extends InputsDraw {
  readonly pipeline: object;
  readonly renderer: object;
  camera: THREE.Camera;
  drawRange: { start: number; count: number };
  onDispose: (() => void) | null;
  getMonitor(): { renderId: number };
  getNodeBuilderState(): ReturnType<InputsDraw['getNodeBuilderState']>;
  readonly _geometries: InputsDraw['_geometries'] & { updateForRender(record: DrawRecord): void; updateAttribute(buffer: object, type: number): void };
  getVertexBuffers(): readonly Buffer[];
  getIndex(): Buffer | null;
  getBindings(): readonly { readonly bindings: readonly { readonly isStorageBuffer?: boolean }[] }[];
  getDrawParameters(): { readonly vertexCount: number; readonly firstVertex: number; readonly instanceCount: number } | null;
}

export interface RenderContext {
  /** What clips the whole render. */
  readonly clippingContext?: Clipping | null;
  readonly width: number;
  readonly height: number;
  readonly occlusionQueryCount?: number;
}

interface Clipping {
  readonly cacheKey: string;
}

/** three's name for the buffers of a geometry (it asks for it only where it makes one). */
const VERTEX = 1;

/** A buffer written to between two passes of a frame: the columns of copies, indirect arguments. */
interface Written {
  readonly version: number;
}

type RenderObjectFn = (this: RendererParts, object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group?: unknown, lightsNode?: LightsNode, clippingContext?: Clipping | null, passId?: string | null) => void;

/** What is used of three's renderer: its managers have no public way in. */
export interface RendererParts {
  renderObject: RenderObjectFn;
  readonly info: object;
  readonly contextNode?: { readonly id: number; readonly version: number };
  readonly backend: {
    readonly isWebGPUBackend?: boolean;
    draw(record: DrawRecord, info: object): void;
    updateBinding(binding: object): void;
    /** What it keeps of a binding: the buffer that is bound, and which making of it. */
    get(binding: object): { readonly attribute?: Buffered; readonly generation?: number };
  };
  readonly _currentRenderContext?: RenderContext | null;
  readonly _currentRenderBundle?: object | null;
  readonly _pipelines?: { isReady(record: DrawRecord): boolean };
  readonly _nodes?: {
    readonly nodeFrame: { readonly renderId: number };
    getNodeFrameForRender(record: DrawRecord): AimedFrame;
    getCacheKey(scene: THREE.Scene, lightsNode: LightsNode): number;
    updateBefore(record: DrawRecord): void;
    updateForRender(record: DrawRecord): void;
    updateGroup(binding: object): boolean;
  };
  getRenderTarget(): object | null;
  getOutputRenderTarget(): object | null;
  getCanvasTarget(): object | null;
  getMRT(): { has(name: string): boolean } | null;
}

type Nodes = NonNullable<RendererParts['_nodes']>;

/** What several draws share, looked at once a render: `stamp` is another number once anything of it changed. */
interface Shared {
  renderId: number;
  stamp: number;
  readonly seen: unknown[];
}

/** The rules of one program, as far as all its draws share what they hang on. */
interface ProgramRules extends Shared {
  readonly asks: readonly (() => number)[];
}

/** What a scene's lights and surroundings have to do with a draw. */
type Surroundings = Shared;

/** A buffer programs read as storage, once for all the draws that do: what of it was sent for them last. */
export interface Storage {
  readonly buffer: Buffered;
  version: number;
  renderId: number;
}

/** One of three's records of a kept draw (a see-through one with two sides has two, its back first), and what its refresh hung on. */
export interface Part {
  readonly record: DrawRecord;
  /** `gone` once three dropped the record. */
  readonly life: { gone: boolean };
  readonly monitor: { renderId: number };
  readonly rules: ProgramRules | null;
  readonly rulesStamp: number;
  readonly own: readonly (() => boolean)[];
  /** Whether one of `own` looks at what a draw of copies does not tell of itself ({@link RefreshWatch.told}). */
  readonly untold: boolean;
  /** What its program reads (null: it cannot be compared). */
  readonly inputs: Inputs | null;
  /** What its program's draws read alike, asked every time (null: three compares such draws without asking what they read). */
  readonly common: CommonInputs | null;
  readonly commonStamp: number;
  /** Which values given alike were written for it ({@link CommonInputs.valueStamp}). */
  commonValues: number;
  readonly values: Float64Array;
  /** The textures and buffers the object's own nodes set, and those it was given. */
  readonly binds: readonly OwnBind[];
  /** The buffers it is bound to that its program reads as storage, and which making of each. */
  readonly storage: readonly Storage[];
  readonly generations: readonly number[];
  /** Its bindings that hold uniforms. */
  readonly uniforms: DrawUniforms;
  /** The draw as it is recorded again (null: three draws it; undefined: not asked yet). */
  direct: DirectDraw | null | undefined;
  /** The program's first draw of this render: what its draws share is to be sent before it. */
  first: boolean;
}

export interface Kept {
  readonly object: THREE.Object3D;
  readonly material: THREE.Material;
  readonly over: THREE.Material | null;
  readonly passId: string | null;
  /** What it wears in a shadow pass, where `material` stands in for all that cast alike (null: no shadow pass). */
  caster: THREE.Material | null;
  geometry: THREE.BufferGeometry;
  scene: THREE.Scene;
  lightsNode: LightsNode;
  /** Its own code round its draw ({@link drawsAsChosen}). */
  before: THREE.Object3D['onBeforeRender'];
  after: THREE.Object3D['onAfterRender'];
  /** It is to go through three until it is kept anew: something changed. How often it was drawn as it was before that. */
  stale: boolean;
  redrawn: number;
  /** Why it is in no recording (`draw-packs.ts`; null: nothing speaks against it, or it was not asked). Asked anew once it is kept anew. */
  unpacked: string | null;
  parts: readonly Part[];
  /** Its bones are written for every draw of it, and with them all it works out from its object. */
  readonly skinned: boolean;
  /** Where it is (16 numbers), whether that is still to be written for its draw, and the frame it was last written in for a picture with motion in it (null: what was written is of now). */
  readonly world: Float64Array;
  moved: boolean;
  movedIn: number | null;
  receives: boolean;
  side: THREE.Side;
  look: MaterialLook;
  lookStamp: number;
  buffers: GeometryLook;
  buffersStamp: number;
  /** What was written into its buffers and sent: as looked at once a frame, and as they are right before the draw. */
  writes: number;
  columns: Written | null;
  columnsVersion: number;
  indirect: Written | null;
  indirectVersion: number;
  /** The part of its geometry it drew last. */
  start: number;
  count: number;
  around: Surroundings;
  aroundStamp: number;
  clipping: Clipping | null;
  clippingKey: string;
  width: number;
  height: number;
  target: object | null;
  /** The buffers it draws from, and how many of all had been let go when they were last seen to be there (`buffers-gone.ts`). */
  drawnFrom: readonly Buffer[];
  gone: number;
  /** The object's draw in the same target with another material, or its back faces' pass. */
  next: Kept | null;
}

/** A draw to be kept, with a place for everything asked of it in every frame (fields added later lie apart from it, a look into memory each). */
function newKept(d: Pick<Kept, 'object' | 'material' | 'over' | 'passId'>): Kept {
  const { object, material, over, passId } = d;
  const later = null as never;
  return {
    object, material, over, passId, caster: null, geometry: later, scene: later, lightsNode: null, before: later, after: later, stale: false, redrawn: 0, unpacked: null, parts: [],
    skinned: (object as { isSkinnedMesh?: boolean }).isSkinnedMesh === true, world: new Float64Array(16), moved: false, movedIn: null, receives: false, side: material.side, look: later, lookStamp: 0, buffers: later, buffersStamp: 0, writes: Number.NaN,
    columns: null, columnsVersion: 0, indirect: null, indirectVersion: 0, start: 0, count: 0, around: later, aroundStamp: 0, clipping: null, clippingKey: '', width: 0, height: 0,
    target: null, drawnFrom: [], gone: 0, next: null,
  };
}

/** What a draw going through three was told: the records it was drawn by and whether each was refreshed fully. */
interface Heard {
  readonly records: DrawRecord[];
  full: boolean;
}

/** The full refreshes of a record since keeping its draw was last tried, and how many it takes to try. */
interface Refreshed {
  times: number;
  wait: number;
}

/**
 * The full refreshes after which keeping a draw is tried, and the most it takes once that was in vain. A try costs less
 * than one draw through three. A draw that is new, or changed once, as every draw does that comes into view on a walk, is
 * kept with that very refresh. While a level comes in nearly all draws change again and again: with a long wait they
 * went through three for minutes after they had settled.
 */
const REFRESHES_BEFORE_TRY = 1;
const REFRESHES_BEFORE_TRY_MOST = 4;

const { FULL } = RenderObjectRefreshType;

/** Whether `o` is drawn from its geometry alone, with nothing done round its draw but choosing what of it is drawn. */
function plainlyDrawn(o: THREE.Object3D): boolean {
  const m = o as THREE.Mesh & { isSkinnedMesh?: boolean; isInstancedMesh?: boolean; isBatchedMesh?: boolean };
  return m.isMesh === true && m.isInstancedMesh !== true && m.isBatchedMesh !== true && !((m.morphTargetInfluences?.length ?? 0) > 0) && drawsAsChosen(o);
}

/** Whether the picture being drawn holds the motion of what is in it. */
const drawsMotion = (r: RendererParts): boolean => r.getMRT()?.has(MOTION_TARGET) === true;

/** Whether `o` is not where it was (`world`, 16 numbers). */
export function isElsewhere(o: THREE.Object3D, world: ArrayLike<number>): boolean {
  const e = o.matrixWorld.elements;
  return (
    world[12] !== e[12] || world[13] !== e[13] || world[14] !== e[14] ||
    world[0] !== e[0] || world[1] !== e[1] || world[2] !== e[2] || world[3] !== e[3] ||
    world[4] !== e[4] || world[5] !== e[5] || world[6] !== e[6] || world[7] !== e[7] ||
    world[8] !== e[8] || world[9] !== e[9] || world[10] !== e[10] || world[11] !== e[11] ||
    world[15] !== e[15]
  );
}

/** Whether a place mirrors what stands there. */
export function isMirrored(e: ArrayLike<number>): boolean {
  return e[0]! * (e[5]! * e[10]! - e[6]! * e[9]!) - e[1]! * (e[4]! * e[10]! - e[6]! * e[8]!) + e[2]! * (e[4]! * e[9]! - e[5]! * e[8]!) < 0;
}

/** The columns its copies are placed by, which each pass may write anew (null: it has none). */
function columnsOf(g: THREE.BufferGeometry): Written | null {
  if ((g as { isInstancedBufferGeometry?: boolean }).isInstancedBufferGeometry !== true) return null;
  for (const name in g.attributes) {
    const { data } = g.attributes[name] as { data?: Written & { readonly isInstancedInterleavedBuffer?: boolean } };
    if (data?.isInstancedInterleavedBuffer === true) return data;
  }
  return null;
}

export const indirectOf = (g: THREE.BufferGeometry): Written | null => (g as { indirect?: Written | null }).indirect ?? null;

const targetOf = (r: RendererParts): object | null => r.getRenderTarget() ?? r.getOutputRenderTarget() ?? r.getCanvasTarget();

interface TargetLike {
  readonly isRenderTarget?: boolean;
  readonly textures: readonly THREE.Texture[];
  readonly depthTexture: THREE.Texture | null;
}

const sameKind = (a: THREE.Texture | null, b: THREE.Texture | null): boolean => a === b || (a !== null && b !== null && a.format === b.format && a.type === b.type && a.colorSpace === b.colorSpace);

/**
 * Whether what is drawn in `b` is drawn as in `a`, in one context of three's at one size: two of one kind take turns
 * (the lamps' two shadow atlases, the halves of a blur), and three has one record of a draw for both.
 */
function takesTurns(a: object | null, b: object | null): boolean {
  const [s, t] = [a as TargetLike | null, b as TargetLike | null];
  if (s?.isRenderTarget !== true || t?.isRenderTarget !== true || s.textures.length !== t.textures.length || !sameKind(s.depthTexture, t.depthTexture)) return false;
  // (Several are written by name.)
  for (let i = 0; i < s.textures.length; i += 1) if (!sameKind(s.textures[i]!, t.textures[i]!) || (i > 0 && s.textures[i]!.name !== t.textures[i]!.name)) return false;
  return s.textures.length < 2 || s.textures[0]!.name === t.textures[0]!.name;
}

/** Bring what `s` was seen with up to `value` at `at`. */
function see(s: Shared, at: number, value: unknown): void {
  if (s.seen[at] === value) return;
  s.seen[at] = value;
  s.stamp += 1;
}

const newShared = (): Shared => ({ renderId: Number.NaN, stamp: 0, seen: [] });

export function rulesStamp(p: ProgramRules, renderId: number): number {
  if (p.renderId === renderId) return p.stamp;
  p.renderId = renderId;
  for (let i = 0; i < p.asks.length; i += 1) see(p, i, p.asks[i]!());
  return p.stamp;
}

/** How many draws were kept and how many went through three since the last read (diagnostics, tests). */
export interface KeptDrawCounts {
  kept: number;
  asked: number;
}

/** A renderer's kept draws. */
export class KeptDraws {
  /** The draw handed on as it was last (null: the last one went through three); whoever asks sets it null before. */
  last: Kept | null = null;
  readonly counts: KeptDrawCounts = { kept: 0, asked: 0 };
  /** The kept draws of each object, by the render context they are drawn in. */
  private readonly contexts = new WeakMap<RenderContext, WeakMap<THREE.Object3D, Kept>>();
  private context: RenderContext | null = null;
  private inContext = new WeakMap<THREE.Object3D, Kept>();
  private readonly programs = new WeakMap<object, ProgramRules>();
  private readonly commons = new WeakMap<object, WeakMap<THREE.Material, CommonInputs>>();
  private readonly storages = new WeakMap<Buffered, Storage>();
  private readonly lights = new WeakMap<object, Surroundings>();
  private readonly shadowed = new WeakMap<THREE.Scene, Surroundings>();
  private readonly lifetimes = new WeakMap<DrawRecord, Part['life']>();
  /** When a record was first left as it was since its last full refresh. */
  private readonly quietSince = new WeakMap<DrawRecord, number>();
  private readonly refreshed = new WeakMap<DrawRecord, Refreshed>();
  private hearing: Heard | null = null;
  private passOf: RenderContext | null = null;
  private passIn = Number.NaN;
  private pass: PassData = {};
  /** Kept draws are recorded without three (false: a diagnostic comparison, `?directDraws=off`). */
  direct = new URLSearchParams(pageSearch()).get(DIRECT_DRAWS_URL_PARAM) !== 'off';

  constructor(private readonly base: RenderObjectFn) {}

  heard(record: DrawRecord, refresh: number): void {
    const h = this.hearing;
    if (h === null) return;
    h.records.push(record);
    if (refresh === FULL) {
      h.full = true;
      this.quietSince.delete(record);
    }
  }

  draw(r: RendererParts, object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown, lightsNode: LightsNode, clipping: Clipping | null, passId: string | null): void {
    const context = r._currentRenderContext ?? null;
    if (context === null || (group ?? null) !== null || (r._currentRenderBundle ?? null) !== null || (camera as { isArrayCamera?: boolean }).isArrayCamera === true || collectsDraws(r)) {
      // (Within another draw, one that is not kept is none of that one's records.)
      const around = this.hearing;
      this.hearing = null;
      try {
        this.base.call(r, object, scene, camera, geometry, material, group, lightsNode, clipping, passId);
      } finally {
        this.hearing = around;
      }
      return;
    }
    if (context !== this.context) {
      this.context = context;
      let of = this.contexts.get(context);
      if (of === undefined) this.contexts.set(context, (of = new WeakMap()));
      this.inContext = of;
    }
    const over = (material as { allowOverride?: boolean }).allowOverride === true ? scene.overrideMaterial : null;
    const first = this.inContext.get(object) ?? null;
    let k = first;
    while (k !== null && (k.material !== material || k.over !== over || k.passId !== passId)) k = k.next;
    let chosen: THREE.Object3D['onBeforeRender'] | null = null;
    if (k !== null && !k.stale) {
      if (k.before !== NO_BEFORE_RENDER && k.before === object.onBeforeRender) {
        chosen = k.before;
        object.onBeforeRender(r as never, scene, camera, geometry, material, group as never);
      }
      if (k.geometry === geometry && k.scene === scene && k.lightsNode === lightsNode && this.holds(k, r, camera, context, clipping)) {
        this.redraw(k, r, camera);
        if (k.after !== NO_AFTER_RENDER) object.onAfterRender(r as never, scene, camera, geometry, material, group as never);
        return;
      }
      k.stale = true;
      this.lasted(k.parts[0]!.record, k.redrawn);
    }
    const around = this.hearing;
    const h: Heard = { records: [], full: false };
    this.hearing = h;
    // (Its own code ran above: once a draw.)
    if (chosen !== null) object.onBeforeRender = NO_BEFORE_RENDER;
    try {
      this.base.call(r, object, scene, camera, geometry, material, group, lightsNode, clipping, passId);
    } finally {
      if (chosen !== null) object.onBeforeRender = chosen;
      this.hearing = around;
    }
    this.counts.asked += 1;
    const { records, full } = h;
    if (records.length === 0 || !(full ? this.triedNow(records[0]!) : this.settled(records, r))) return;
    const kept = this.keep(k, records, r, full, { object, scene, camera, geometry, material, over, lightsNode, clipping, passId, context });
    if (kept === null && full) this.lasted(records[0]!, 0);
    if (kept === null || k !== null) return;
    kept.next = first;
    // (The render's own context: a pass drawn within this draw had others.)
    this.contexts.get(context)!.set(object, kept);
  }

  /** Whether `records` were left as they are in an earlier frame too: what a change leaves for the frame after it is done by then. */
  private settled(records: readonly DrawRecord[], r: RendererParts): boolean {
    const now = pollMark(r, r._nodes!.nodeFrame.renderId);
    let settled = true;
    for (const record of records) {
      const since = this.quietSince.get(record);
      if (since === undefined) this.quietSince.set(record, now);
      if (since === undefined || since === now) settled = false;
    }
    return settled;
  }

  /** Whether to keep a draw three just refreshed fully, as it did the last few times: all that it hangs on is as it was sent with it. */
  private triedNow(record: DrawRecord): boolean {
    let of = this.refreshed.get(record);
    if (of === undefined) this.refreshed.set(record, (of = { times: 0, wait: REFRESHES_BEFORE_TRY }));
    of.times += 1;
    if (of.times < of.wait) return false;
    of.times = 0;
    return true;
  }

  /** Its draw, once kept, was drawn `times` times as it was. */
  private lasted(record: DrawRecord, times: number): void {
    const of = this.refreshed.get(record);
    if (of === undefined) return;
    of.times = 0;
    of.wait = times > of.wait ? REFRESHES_BEFORE_TRY : Math.min(2 * of.wait, REFRESHES_BEFORE_TRY_MOST);
  }

  /** Whether everything `k`'s last answer hung on is as it was. */
  private holds(k: Kept, r: RendererParts, camera: THREE.Camera, context: RenderContext, clipping: Clipping | null): boolean {
    const { object, material, look, buffers, around, parts } = k;
    if (k.receives !== object.receiveShadow || k.side !== material.side || object.onBeforeRender !== k.before || object.onAfterRender !== k.after || k.caster !== casterDrawn()) return false;
    if (k.clipping !== clipping || (clipping !== null && clipping.cacheKey !== k.clippingKey)) return false;
    if (k.width !== context.width || k.height !== context.height) return false;
    const target = targetOf(r);
    if (k.target !== target) {
      if (!takesTurns(k.target, target)) return false;
      k.target = target;
    }
    const moved = isElsewhere(object, k.world);
    // (Its faces turn round: another pipeline.)
    if (moved && isMirrored(k.world) !== isMirrored(object.matrixWorld.elements)) return false;
    const nodes = r._nodes!;
    const { renderId } = nodes.nodeFrame;
    const at = pollMark(r, renderId);
    if (look.renderId !== at) materialStampAt(look, at);
    if (look.stamp !== k.lookStamp) return false;
    if (buffers.renderId !== at) geometryStampAt(buffers, at);
    if (buffers.buffers !== k.buffersStamp) return false;
    if (around.renderId !== renderId) this.aroundStamp(around, r, k.scene, k.over === null ? k.lightsNode : null, renderId);
    if (around.stamp !== k.aroundStamp) return false;
    const gone = goneSoFar();
    if (k.gone !== gone && !this.hasAll(k)) {
      if (!this.madeAnew(k)) return false;
      k.gone = gone;
    }
    let other: boolean | null = null;
    if (parts.length === 1) {
      const p0 = parts[0]!;
      const needed = p0.common !== null ? false : (other = this.drawsOther(k));
      if (!this.partHolds(k, p0, needed, nodes, camera, renderId, at)) return false;
    } else {
      for (let i = 0; i < parts.length; i += 1) {
        const p = parts[i]!;
        const needed = p.common !== null ? false : (other ??= this.drawsOther(k));
        if (!this.partHolds(k, p, needed, nodes, camera, renderId, at)) return false;
      }
    }
    if (moved) this.follow(k);
    return true;
  }

  /** The object of `k` is elsewhere: that is written before its next draw ({@link place}). */
  follow(k: Kept): void {
    k.world.set(k.object.matrixWorld.elements);
    k.moved = true;
  }

  /** Whether what the program of `k` works out from its object's place is to be written for a draw of now. */
  placeDue(k: Kept): boolean {
    return k.moved || k.skinned || (k.movedIn !== null && k.movedIn !== motionFrame());
  }

  /** What the program of `k` works out from its object, its place too, is worked out and written. */
  place(k: Kept, r: RendererParts, camera: THREE.Camera): void {
    const nodes = r._nodes!;
    k.movedIn = k.moved && drawsMotion(r) ? motionFrame() : null;
    k.moved = false;
    for (let i = 0; i < k.parts.length; i += 1) {
      const { record, inputs, uniforms } = k.parts[i]!;
      record.camera = camera;
      const updateNodes: readonly object[] = inputs?.places ?? record.getNodeBuilderState().updateNodes;
      const frame = this.aim(nodes, record, k.material);
      for (let n = 0; n < updateNodes.length; n += 1) frame.updateNode(updateNodes[n]!);
      sendOwnUniforms(uniforms, r);
    }
  }

  /** Whether every buffer `k` is drawn from or bound to is the one it was. */
  hasAll(k: Kept): boolean {
    const gone = goneSoFar();
    if (k.gone === gone) return true;
    if (this.lostOne(k)) return false;
    k.gone = gone;
    return true;
  }

  /** Whether a buffer `k` is drawn from or bound to was let go since it was last looked for. */
  private lostOne(k: Kept): boolean {
    for (let i = 0; i < k.drawnFrom.length; i += 1) if (goneSince(k.drawnFrom[i]!, k.gone)) return true;
    for (let i = 0; i < k.parts.length; i += 1) {
      const { storage } = k.parts[i]!;
      for (let j = 0; j < storage.length; j += 1) if (goneSince(storage[j]!.buffer, k.gone)) return true;
    }
    return false;
  }

  /** Whether all of them are there again: what is held of them is taken up anew. */
  private madeAnew({ drawnFrom, parts }: Kept): boolean {
    const { attributes } = parts[0]!.record._geometries;
    for (let i = 0; i < drawnFrom.length; i += 1) if (!attributes.has(drawnFrom[i] as never)) return false;
    for (let i = 0; i < parts.length; i += 1) {
      if (!this.boundStill(parts[i]!, attributes)) return false;
      parts[i]!.direct = undefined;
    }
    return true;
  }

  /** Whether every buffer `p` is bound to is there, and not one made anew in its place. */
  private boundStill(p: Part, attributes: HeldBuffers): boolean {
    for (let i = 0; i < p.storage.length; i += 1) {
      const { buffer } = p.storage[i]!;
      if (!attributes.has(buffer) || attributes.get(buffer).generation !== p.generations[i]) return false;
    }
    return true;
  }

  /** Whether its buffers were written since its last draw, or another part of them is to be drawn. */
  private drawsOther(k: Kept): boolean {
    const { drawRange } = k.geometry;
    return k.writes !== k.buffers.writes || k.columnsVersion !== (k.columns?.version ?? 0) || k.start !== drawRange.start || k.count !== drawRange.count;
  }

  private partHolds(k: Kept, p: Part, other: boolean, nodes: Nodes, camera: THREE.Camera, renderId: number, at: number): boolean {
    const { record, inputs } = p;
    if (p.life.gone) return false;
    record.camera = camera;
    if (p.monitor.renderId !== renderId) {
      // The program's first draw of the render: what is worked out once for all its draws comes before they are asked.
      nodes.updateBefore(record);
      this.updateShared(nodes, p);
      p.first = true;
    }
    const rules = p.rules;
    if (rules !== null) {
      if (rules.renderId !== renderId) rulesStamp(rules, renderId);
      if (rules.stamp !== p.rulesStamp) return false;
    }
    const { common } = p;
    if (common !== null || other) {
      if (inputs === null) return false;
      // (A skinned draw's own values are written with its bones, for every draw of it: only what it binds is asked for.)
      // Another value of its own is written as its place is: nothing it is drawn with hangs on one, but for what its nodes bind.
      if (!k.skinned && inputs.ownNumbers.length > 0 && ownNumbersChanged(inputs, p.values, k.object)) k.moved = true;
      const own = inputs.own.length > 0 && (!k.skinned || p.binds.length > 0);
      const c = common !== null ? common.check(renderId, at, p.commonStamp, p.commonValues) : -1;
      if (c >= 0) {
        if (c === 0) {
          if (common!.currentStamp !== p.commonStamp) return false;
          p.commonValues = common!.valueStamp;
          k.moved = true;
          k.redrawn = 0;
        }
        if (own) {
          const frame = this.aim(nodes, record, k.material);
          if (ownInputsChanged(inputs, p.values, frame) && !k.skinned) k.moved = true;
          if (ownBindsChanged(p.binds)) return false;
        }
      } else {
        const frame = own || common?.due(renderId, at) === true ? this.aim(nodes, record, k.material) : null;
        if (common !== null) {
          if (common.stamp(record, frame, renderId, at) !== p.commonStamp) return false;
          if (common.valueStamp !== p.commonValues) {
            p.commonValues = common.valueStamp;
            k.moved = true;
            // (It is no draw that stays as it is, to be recorded with others.)
            k.redrawn = 0;
          }
        }
        if (own) {
          if (ownInputsChanged(inputs, p.values, frame!) && !k.skinned) k.moved = true;
          if (ownBindsChanged(p.binds)) return false;
        }
      }
    }
    const own = p.own;
    if (own.length > 0) for (let i = 0; i < own.length; i += 1) if (!own[i]!()) return false;
    return true;
  }

  /**
   * What all draws of a program share is worked out for this render. (three works out what the drawn object alone hangs
   * on with it, which is some twenty nodes of a lit program: a draw that stays as it is has that, or is asked for it.)
   */
  updateShared(nodes: Nodes, { record, inputs }: Part): void {
    if (inputs === null) {
      nodes.updateForRender(record);
      return;
    }
    const frame = nodes.getNodeFrameForRender(record);
    runShared(inputs.shared, frame);
  }

  /** three's frame aimed at a draw, with the material the object wears (a shadow pass's own material is lent its values draw by draw). */
  aim(nodes: Nodes, record: DrawRecord, material: THREE.Material): AimedFrame {
    const frame = nodes.getNodeFrameForRender(record);
    frame.material = material;
    return frame;
  }

  /** What was written into its buffers since its last draw is sent. */
  send(k: Kept): void {
    const indirect = indirectOf(k.geometry);
    const { columns } = k;
    const asBefore = k.indirect === indirect && k.indirectVersion === (indirect?.version ?? 0);
    const placed = k.columnsVersion === (columns?.version ?? 0);
    if (k.writes === k.buffers.writes && placed && asBefore) return;
    if (asBefore) {
      // (three looks up each buffer of the draw, of which one was written as a rule: the columns of its copies.)
      const { _geometries } = k.parts[0]!.record;
      const { attributes } = _geometries;
      if (!placed) _geometries.updateAttribute(columns!, VERTEX);
      if (k.writes !== k.buffers.writes) {
        eachWritten(k.buffers, k.writes, (b) => {
          if (b !== columns && attributes.has(b as never)) _geometries.updateAttribute(b, VERTEX);
        });
      }
    } else for (let i = 0; i < k.parts.length; i += 1) k.parts[i]!.record._geometries.updateForRender(k.parts[i]!.record);
    this.sent(k);
  }

  private sent(k: Kept): void {
    k.writes = k.buffers.writes;
    k.columnsVersion = k.columns?.version ?? 0;
    k.indirect = indirectOf(k.geometry);
    k.indirectVersion = k.indirect?.version ?? 0;
  }

  /** What was written into the buffers its program reads is sent (three sends that only with a draw it refreshes). */
  private sendStorage(p: Part, renderId: number): void {
    for (let i = 0; i < p.storage.length; i += 1) this.sendStored(p.storage[i]!, p.record._geometries.attributes, renderId);
  }

  sendStored(s: Storage, attributes: HeldBuffers, renderId: number): void {
    const { buffer } = s;
    if (s.version === buffer.version && (s.renderId === renderId || !sentAlways(buffer))) return;
    s.version = buffer.version;
    s.renderId = renderId;
    sendWritten(attributes, buffer);
  }

  /** three's record of the pass being drawn. */
  private passData(context: RenderContext, renderId: number, r: RendererParts): PassData {
    if (context !== this.passOf || renderId !== this.passIn) {
      this.passOf = context;
      this.passIn = renderId;
      this.pass = r.backend.get(context) as PassData;
    }
    return this.pass;
  }

  private redraw(k: Kept, r: RendererParts, camera: THREE.Camera): void {
    this.counts.kept += 1;
    k.redrawn += 1;
    this.last = k;
    this.send(k);
    if (this.placeDue(k)) this.place(k, r, camera);
    const { drawRange } = k.geometry;
    const { renderId } = r._nodes!.nodeFrame;
    k.start = drawRange.start;
    k.count = drawRange.count;
    const context = r._currentRenderContext!;
    for (let i = 0; i < k.parts.length; i += 1) {
      const p = k.parts[i]!;
      p.record.drawRange = drawRange;
      if (p.first) {
        p.first = false;
        sendSharedUniforms(p.uniforms, r);
        p.monitor.renderId = renderId;
      }
      this.sendStorage(p, renderId);
      if (p.direct === undefined) p.direct = directDrawOf(p.record as unknown as DirectRecord, r.backend as never);
      if (p.direct === null || !this.direct || (context.occlusionQueryCount ?? 0) > 0 || !drawDirect(p.direct, this.passData(context, renderId, r), r.backend as never, r.info as never, context)) r.backend.draw(p.record, r.info);
    }
  }

  /** Keep a draw three just left as it was or refreshed (`full`; `k`: its record from before, brought up to date); null: it is not one to keep. */
  private keep(k: Kept | null, records: readonly DrawRecord[], r: RendererParts, full: boolean, d: { object: THREE.Object3D; scene: THREE.Scene; camera: THREE.Camera; geometry: THREE.BufferGeometry; material: THREE.Material; over: THREE.Material | null; lightsNode: LightsNode; clipping: Clipping | null; passId: string | null; context: RenderContext }): Kept | null {
    if (!plainlyDrawn(d.object) || !records.every((record) => r._pipelines!.isReady(record))) return null;
    const nodes = r._nodes!;
    const { renderId } = nodes.nodeFrame;
    const parts: Part[] = [];
    for (const record of records) {
      const part = this.partOf(record, r, d.material, renderId, pollMark(r, renderId));
      if (part === null) return null;
      parts.push(part);
    }
    marksGone(records[0]!._geometries.attributes);
    const look = materialLookOf(d.material);
    const buffers = geometryLookOf(d.geometry);
    const around = this.surroundingsOf(d.scene, d.over === null ? d.lightsNode : null);
    const kept: Kept = k ?? newKept(d);
    kept.world.set(d.object.matrixWorld.elements);
    geometryStamp(buffers, r, renderId);
    Object.assign(kept, {
      caster: casterDrawn(),
      geometry: d.geometry,
      scene: d.scene,
      lightsNode: d.lightsNode,
      before: d.object.onBeforeRender,
      after: d.object.onAfterRender,
      stale: false,
      moved: false,
      movedIn: full && drawsMotion(r) ? motionFrame() : null,
      redrawn: 0,
      unpacked: null,
      parts,
      receives: d.object.receiveShadow,
      side: d.material.side,
      look,
      lookStamp: materialStamp(look, r, renderId),
      buffers,
      buffersStamp: buffers.buffers,
      columns: columnsOf(d.geometry),
      around,
      aroundStamp: this.aroundStamp(around, r, d.scene, d.over === null ? d.lightsNode : null, renderId),
      clipping: d.clipping,
      clippingKey: d.clipping?.cacheKey ?? '',
      width: d.context.width,
      height: d.context.height,
      target: targetOf(r),
      drawnFrom: records.flatMap((record) => [...record.getVertexBuffers(), ...(record.getIndex() === null ? [] : [record.getIndex()!])]),
      gone: goneSoFar(),
    });
    // (three sent what the draw read in this very draw or before it; what it does not say it did is sent once more.)
    kept.writes = Number.NaN;
    return kept;
  }

  private partOf(record: DrawRecord, r: RendererParts, material: THREE.Material, renderId: number, at: number): Part | null {
    const monitor = record.getMonitor();
    const build = buildWatchOf(monitor);
    const state = record.getNodeBuilderState();
    if (build === null || state.updateAfterNodes.length > 0) return null;
    const inputs = inputsOfProgram(state);
    const skinned = (record.object as { isSkinnedMesh?: boolean }).isSkinnedMesh === true;
    if (inputs === null ? build.byInputs || skinned : skinned !== inputs.bones) return null;
    const rules = this.rulesOf(monitor, build.rules);
    const common = build.byInputs || skinned ? this.commonOf(monitor, casterDrawn() ?? material, inputs!) : null;
    const values = new Float64Array(inputs?.ownFloats ?? 0);
    const frame = this.aim(r._nodes!, record, material);
    const binds = inputs === null ? [] : ownBindsOf(inputs, frame);
    if (inputs !== null) {
      ownInputsChanged(inputs, values, frame);
      ownNumbersChanged(inputs, values, record.object);
    }
    common?.leave(binds);
    // (What is bound, not what the program's nodes hold: those another draw may have set since.)
    const bound = record.getBindings().flatMap(({ bindings }) => bindings.flatMap((b) => (b.isStorageBuffer === true ? [r.backend.get(b)] : [])));
    if (bound.some((b) => b.attribute === undefined)) return null;
    return {
      record,
      life: this.lifeOf(record),
      monitor,
      rules,
      rulesStamp: rules === null ? 0 : rulesStamp(rules, renderId),
      own: build.rules.flatMap((rule) => (rule.own === undefined ? [] : [rule.own(record)])),
      untold: build.rules.some((rule) => rule.own !== undefined && rule.told !== true),
      inputs,
      common,
      commonStamp: common?.stamp(record, frame, renderId, at) ?? 0,
      commonValues: common?.valueStamp ?? 0,
      values,
      binds,
      storage: bound.map((b) => this.storageOf(b.attribute!)),
      uniforms: uniformsOf(record.getBindings()),
      generations: bound.map((b) => b.generation ?? Number.NaN),
      direct: undefined,
      first: false,
    };
  }

  private storageOf(buffer: Buffered): Storage {
    let s = this.storages.get(buffer);
    if (s === undefined) this.storages.set(buffer, (s = { buffer, version: Number.NaN, renderId: Number.NaN }));
    return s;
  }

  private rulesOf(monitor: object, rules: readonly RefreshWatch[]): ProgramRules | null {
    let p = this.programs.get(monitor);
    if (p === undefined) this.programs.set(monitor, (p = { ...newShared(), asks: rules.flatMap((rule) => (rule.shared === undefined ? [] : [() => rule.shared!()])) }));
    return p.asks.length === 0 ? null : p;
  }

  private commonOf(monitor: object, material: THREE.Material, inputs: Inputs): CommonInputs {
    let of = this.commons.get(monitor);
    if (of === undefined) this.commons.set(monitor, (of = new WeakMap()));
    let common = of.get(material);
    if (common === undefined) of.set(material, (common = new CommonInputs(inputs)));
    return common;
  }

  /** The record's life: ended when three drops it (its material, its object or its lights were disposed). */
  private lifeOf(record: DrawRecord): Part['life'] {
    const known = this.lifetimes.get(record);
    if (known !== undefined) return known;
    const life = { gone: false };
    const { onDispose } = record;
    record.onDispose = () => {
      life.gone = true;
      stirred(record.object);
      onDispose?.call(record);
    };
    this.lifetimes.set(record, life);
    return life;
  }

  /** `lightsNode`: null in a pass drawn with its own material, whose programs read no light. */
  private surroundingsOf(scene: THREE.Scene, lightsNode: LightsNode): Surroundings {
    let s = lightsNode === null ? this.shadowed.get(scene) : this.lights.get(lightsNode);
    if (s === undefined) {
      s = newShared();
      if (lightsNode === null) this.shadowed.set(scene, s);
      else this.lights.set(lightsNode, s);
    }
    return s;
  }

  aroundStamp(s: Surroundings, r: RendererParts, scene: THREE.Scene, lightsNode: LightsNode, renderId: number): number {
    if (s.renderId === renderId) return s.stamp;
    s.renderId = renderId;
    see(s, 0, scene);
    see(s, 1, environmentStamp(scene, renderId));
    see(s, 2, r.contextNode?.id);
    see(s, 3, r.contextNode?.version);
    if (lightsNode === null) return s.stamp;
    see(s, 4, lightsStamp(lightsNode, renderId));
    // The programs' key for a scene and its lights: with another one every draw's program is asked for anew.
    see(s, 5, r._nodes!.getCacheKey(scene, lightsNode));
    return s.stamp;
  }
}

const kept = new WeakMap<object, KeptDraws>();

/** `renderer`'s kept draws (null: it keeps none). */
export function keptDrawsOf(renderer: object): KeptDraws | null {
  return kept.get(renderer) ?? null;
}

/** The counts of `renderer`'s kept draws since they were last taken (null: it keeps none). */
export function takeKeptDrawCounts(renderer: object): KeptDrawCounts | null {
  const k = kept.get(renderer);
  if (k === undefined) return null;
  const counts = { ...k.counts };
  k.counts.kept = 0;
  k.counts.asked = 0;
  return counts;
}

/**
 * Have `renderer` keep its draws (see the module's header). Installed before every other step of a draw, so what is
 * kept is the draw as it is really made: the material, lights and object the steps round it chose.
 */
export function installKeptDraws(renderer: { renderObject: unknown }): void {
  if (new URLSearchParams(pageSearch()).get(KEPT_DRAWS_URL_PARAM) === 'off') return;
  const r = renderer as RendererParts;
  const k = new KeptDraws(r.renderObject);
  kept.set(r, k);
  hearRefreshes((record: RefreshDraw, refresh) => kept.get((record as DrawRecord).renderer)?.heard(record as DrawRecord, refresh));
  const { renderObject: base } = r;
  r.renderObject = function renderObjectKept(this: RendererParts, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) {
    if (this.backend.isWebGPUBackend !== true) {
      base.call(this, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      return;
    }
    k.draw(this, object, scene, camera, geometry, material, group, lightsNode ?? null, clippingContext ?? null, passId ?? null);
  };
}
