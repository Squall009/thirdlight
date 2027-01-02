/**
 * A shadow map's casters that are drawn as they were, past three.
 *
 * What moves is drawn into its maps anew in every frame: into the sun's, and into a few views of lamps. From one
 * drawing to the next other copies of a batch are in a map and they stand elsewhere, but how each caster is drawn
 * stays: its program, its buffers, its textures. Handing each to three, and the few copies of each to the card in a
 * buffer of its own, took several times as long as finding out which copies those are.
 *
 * So a caster three drew as it was is known here from then on. What the map takes of it is found (`pass-casters.ts`),
 * and it is drawn by what three drew it with. The copies a map takes of all its batches are written one behind the
 * other into one buffer that all of them read, each from its own first copy on: one buffer is sent for all.
 *
 * What casters share (their program, the map's camera, the material that stands in for theirs) is looked at once a
 * drawing for all of them; of each what it wears, what its program reads of that and of itself, its geometry and whether
 * three still draws it by the record it is known by. One that is not what it was goes to three as before, and is
 * known again once it has settled.
 *
 * Two make use of it: recordings, for a map that takes the same casters in every drawing (`caster-packs.ts`, the sun's
 * map of what moves), and draws made one after the other (`casters-at-once.ts`), for one that takes others each time (a
 * lamp's view after another lamp's).
 *
 * Not known are casters whose program counts its copies where those begin at another number, those drawn through a buffer
 * of the card's, skinned meshes, and what has its own code round its draw.
 */
import * as THREE from 'three';

import { INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import { NO_AFTER_RENDER, NO_BEFORE_RENDER } from './draw-hooks';
import { sendSharedUniforms } from './draw-uniforms';
import { leaveCaster } from './graph-share';
import { indirectOf, isElsewhere, isMirrored, rulesStamp, type Kept, type KeptDraws, type Part, type RenderContext, type RendererParts } from './kept-draws';
import { materialStampAt, pollMark } from './material-looks';
import { collectsDraws } from './node-builds';
import { ownBindsChanged, ownInputsChanged, ownNumbersChanged } from './node-inputs';
import { NOT_CHOSEN, passCastersOf, planesOf, sphereOutside, type CastersOfPass, type CastersTaken, type PickedCopies } from './pass-casters';
import type { CastOtherwise } from './pass-draw-list';
import { boundOf, drawnWith, groupsHold, sphereOf, type BoundGroup, type DrawnWith, type GpuBuffer, type RecordingBackend } from './recorded-draw';
import { isStaticCaster, type CasterRegionTest } from './shadow-casters';
import { shadowSourceOf, standsFor } from './shadow-source';
import { geometryStampAt } from './static-draws';

/** The page flag that has every caster handed to three on its own (`?casterPacks=off`: a diagnostic comparison). */
export const CASTER_PACKS_URL_PARAM = 'casterPacks';

/** The copies there is room for at first. */
const FIRST_ROOM = 512;

/** What casters wear, asked once a drawing for all who wear it: whether the source it was drawn by is still its own. */
interface Worn {
  readonly material: THREE.Material;
  readonly source: THREE.Material;
  frame: number;
  holds: boolean;
}

/** A caster three drew, and what with. */
export interface KnownCaster {
  readonly of: CasterDraws<AlikeCasters>;
  /** What three is handed for it, what of it the maps draw, and the copies those pick (null: it is one object, drawn whole). */
  readonly object: THREE.Mesh;
  readonly cast: CastersOfPass | null;
  readonly copies: PickedCopies | null;
  readonly k: Kept;
  readonly part: Part;
  readonly wears: Worn;
  among: AlikeCasters | null;
  /** Its bind groups when it was known, and those of them it is asked for by itself. */
  readonly bound: readonly BoundGroup[];
  groups: readonly BoundGroup[];
  readonly set: DrawnWith;
  /** Which of its vertex buffers holds its copies: it reads those all share in its place (-1: it has none). */
  readonly column: number;
  /** Its program counts its copies: they are to begin at number 0. */
  readonly counts: boolean;
  /** The range of its geometry its numbers are of; those: how many indices (or vertices) from where. */
  start: number;
  count: number;
  length: number;
  first: number;
  /** The drawing it has copies in, how many, and the first of them. */
  wanted: number;
  n: number;
  from: number;
}

/** Casters that share all but what is their own. */
export interface AlikeCasters {
  /** Of one of them: what they share is asked through it. */
  part: Part;
  k: Kept;
  /** The drawing some are wanted in, and those. */
  wanted: number;
  readonly want: KnownCaster[];
  dissolved: boolean;
}

/** What was drawn past three since the last read, what went back to it, and what was recorded (diagnostics, tests). */
export interface CasterCounts {
  drawn: number;
  left: number;
  dissolved: number;
  recordings: number;
  recorded: number;
}

/** Hears that a kept map holds `o` once it is drawn: what of it stands, where it is not static as a whole. */
export type CastHeld = (o: THREE.Object3D, isStatic: boolean) => void;

interface CastMemberCarrier extends THREE.Object3D {
  _tlCaster0?: KnownCaster | null;
  _tlCaster1?: KnownCaster | null;
}

const newCounts = (): CasterCounts => ({ drawn: 0, left: 0, dissolved: 0, recordings: 0, recorded: 0 });

/** Whether the draw `k` shares with those of `p` all that casters drawn together do. */
export function alike(p: AlikeCasters, k: Kept, part: Part): boolean {
  const { k: other, part: a } = p;
  return other.look === k.look && other.clippingKey === k.clippingKey && other.lookStamp === k.lookStamp && other.side === k.side && other.around === k.around && other.aroundStamp === k.aroundStamp && a.monitor === part.monitor && a.rules === part.rules && a.rulesStamp === part.rulesStamp;
}

/** Whether `m` is still drawn by the record it is known by. */
export const isAsKnown = ({ k, part }: KnownCaster): boolean => !k.stale && k.parts[0] === part && !part.life.gone;

/** Whether the program of `part` asks which of its copies it draws. */
const countsCopies = ({ record }: Part): boolean => record.getNodeBuilderState().vertexShader?.includes('instance_index') === true;

/** A shadow map's casters that are drawn as they were; `P`: what is kept of those that are alike. */
export abstract class CasterDraws<P extends AlikeCasters> implements CastOtherwise {
  readonly counts = newCounts();
  protected readonly members = new Map<THREE.Object3D, KnownCaster>();
  protected readonly packs = new Set<P>();
  private readonly worn = new WeakMap<THREE.Material, Worn>();
  /** The copies of the drawing at hand (`next` of them), and how many there was no room for. */
  private copies = new Float32Array(FIRST_ROOM * INSTANCE_MATRIX_FLOATS);
  protected copiesBuffer: GpuBuffer;
  private outgrown: GpuBuffer | null = null;
  private next = 0;
  private lacked = 0;
  /** Which drawing this is. */
  protected frame = 0;
  private takes = false;
  private camera: THREE.Camera | null = null;
  private cameraMask = 0;
  private casters: CastersTaken | null = null;
  private meets: CasterRegionTest | null = null;
  private under: THREE.Object3D | null = null;
  private holds: CastHeld | null = null;
  private readonly planes = new Float64Array(6 * 4);
  /** What they are drawn in. */
  protected context: RenderContext | null = null;
  private scene: THREE.Scene | null = null;
  private width = 0;
  private height = 0;
  private readonly lateScratch: KnownCaster[] = [];
  private readonly activePacks: P[] = [];
  private readonly leftPacks: P[] = [];

  /** Whether the copies of a caster whose program counts them begin at number 0 in what this draws. */
  protected readonly beginsAtNone: boolean = false;

  protected constructor(
    protected readonly r: RendererParts,
    protected readonly kept: KeptDraws,
  ) {
    this.copiesBuffer = this.roomFor(this.copies);
  }

  protected get backend(): RecordingBackend {
    return this.r.backend as unknown as RecordingBackend;
  }

  private roomFor(copies: Float32Array): GpuBuffer {
    // (GPUBufferUsage.COPY_DST | VERTEX)
    return this.backend.device.createBuffer({ label: 'casters', size: copies.byteLength, usage: 0x8 | 0x20 });
  }

  /**
   * The map is about to be drawn by `camera` (its matrices are up to date), of each caster what `casters` takes of it and
   * `meets` accepts, over `under`; `holds` is told what the map holds from then on. False: this drawing is three's alone.
   */
  begin(camera: THREE.Camera, casters: CastersTaken, meets: CasterRegionTest | null, under: THREE.Object3D, holds: CastHeld | null = null): boolean {
    if (collectsDraws(this.r)) return false;
    this.outgrown?.destroy();
    this.outgrown = null;
    this.frame += 1;
    this.next = this.lacked = 0;
    this.takes = false;
    this.camera = camera;
    this.cameraMask = camera.layers.mask;
    this.casters = casters;
    this.meets = meets;
    this.under = under;
    this.holds = holds;
    this.planes.set(planesOf(camera));
    this.renew();
    return true;
  }

  /** Whether `o`, a caster of the map, is drawn past three, or the map takes nothing of it. */
  take(o: THREE.Object3D): boolean {
    const carrier = o as CastMemberCarrier;
    const c0 = carrier._tlCaster0;
    let m: KnownCaster | undefined;
    if (c0 !== undefined && c0 !== null && c0.of === (this as unknown as CasterDraws<AlikeCasters>)) m = c0;
    else {
      const c1 = carrier._tlCaster1;
      if (c1 !== undefined && c1 !== null && c1.of === (this as unknown as CasterDraws<AlikeCasters>)) m = c1;
      else m = this.members.get(o);
    }
    if (m === undefined || m.among === null) return false;
    const frame = this.frame;
    const { copies, wears, k, part, groups } = m;
    if (
      passCastersOf(o) !== m.cast ||
      m.object.material !== wears.material ||
      !(wears.frame === frame ? wears.holds : this.wornStill(wears)) ||
      k.stale ||
      k.parts[0] !== part ||
      part.life.gone ||
      (groups.length > 0 && (groups.length === 1 ? groups[0]!.data.group !== groups[0]!.group : !groupsHold(groups))) ||
      (copies === null && (m.object.geometry !== k.geometry || m.object.onBeforeRender !== k.before || m.object.onAfterRender !== k.after))
    ) {
      this.leave(m);
      return false;
    }
    if ((o.layers.mask & this.cameraMask) === 0) return false;
    const casters = this.casters!;
    this.takes = true;
    if (casters.allows !== null && !casters.allows(o)) return true;
    const isStatic = isStaticCaster(o);
    const takes = casters.of(o, isStatic, m.cast);
    if (takes === 'nothing') return true;
    if (copies === null) {
      if (!this.sees(m.object)) return true;
      m.n = 1;
      m.from = 0;
    } else {
      const n = copies.choose(this.camera!, this.planes, this.meets, takes, casters.known);
      if (n === NOT_CHOSEN) return false;
      if (n === 0) {
        // (Taken as a whole, and none of it lies here: the map is not without it.)
        if (takes === null) this.holds?.(o, isStatic);
        return true;
      }
      if ((this.next + n) * INSTANCE_MATRIX_FLOATS > this.copies.length) {
        this.lacked += n;
        return false;
      }
      copies.copyTo(this.copies, this.next);
      m.from = this.next;
      m.n = n;
      this.next += n;
    }
    this.holds?.(o, isStatic);
    m.wanted = frame;
    const { among } = m;
    if (among.wanted !== frame) {
      among.wanted = frame;
      among.want.length = 0;
    }
    among.want.push(m);
    return true;
  }

  /** What these are drawn over is a draw of the pass: they go after it. */
  listed(): THREE.Object3D | null {
    return this.takes ? this.under : null;
  }

  private wornStill(w: Worn): boolean {
    if (w.frame !== this.frame) {
      w.frame = this.frame;
      w.holds = w.material.visible && shadowSourceOf(w.material, this.r) === w.source;
    }
    return w.holds;
  }

  /** Whether the map's camera sees some of `o`, as three asks before it draws one. */
  private sees(o: THREE.Mesh): boolean {
    const bounds = sphereOf(o);
    if (bounds === null) return true;
    const e = o.matrixWorld.elements;
    const { x: cx, y: cy, z: cz } = bounds.center;
    const wx = e[0]! * cx + e[4]! * cy + e[8]! * cz + e[12]!;
    const wy = e[1]! * cx + e[5]! * cy + e[9]! * cz + e[13]!;
    const wz = e[2]! * cx + e[6]! * cy + e[10]! * cz + e[14]!;
    const s0 = e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!;
    const s1 = e[4]! * e[4]! + e[5]! * e[5]! + e[6]! * e[6]!;
    const s2 = e[8]! * e[8]! + e[9]! * e[9]! + e[10]! * e[10]!;
    const maxSq = s0 > s1 ? (s0 > s2 ? s0 : s2) : s1 > s2 ? s1 : s2;
    return !sphereOutside(this.planes, wx, wy, wz, bounds.radius * Math.sqrt(maxSq));
  }

  /**
   * In the render, before its first caster: what the taken casters share is looked at and sent, their copies are
   * written and they are drawn. What turned out not to be as it was is drawn by `one`. Returns how many were drawn past
   * three.
   */
  draw(scene: THREE.Scene, camera: THREE.Camera, one: (o: THREE.Object3D) => void): number {
    const context = this.r._currentRenderContext ?? null;
    const late = this.lateScratch;
    late.length = 0;
    try {
      if (context !== this.context || scene !== this.scene || context?.width !== this.width || context.height !== this.height) {
        for (const p of this.packs) {
          if (p.wanted === this.frame) {
            const want = p.want;
            for (let i = 0; i < want.length; i += 1) late.push(want[i]!);
          }
          this.dissolve(p);
        }
        this.context = context;
        this.scene = scene;
        this.width = context?.width ?? 0;
        this.height = context?.height ?? 0;
      }
      const drawn = context === null ? 0 : this.execute(context, camera, late);
      for (let i = 0; i < late.length; i += 1) one(late[i]!.object);
      return drawn;
    } finally {
      late.length = 0;
    }
  }

  private execute(context: RenderContext, camera: THREE.Camera, late: KnownCaster[]): number {
    const { r, frame } = this;
    const { renderId } = r._nodes!.nodeFrame;
    const mark = pollMark(r, renderId);
    const packs = this.activePacks;
    const left = this.leftPacks;
    packs.length = 0;
    left.length = 0;
    try {
      const clippingKey = (context.clippingContext ?? null)?.cacheKey;
      for (const pack of this.packs) {
        if (pack.wanted !== frame) continue;
        const want = pack.want;
        if (clippingKey === pack.k.clippingKey && this.sharedHolds(pack, camera, renderId, mark)) {
          for (let i = 0; i < want.length; i += 1) {
            const m = want[i]!;
            if (this.isReady(m, camera, renderId, mark)) continue;
            late.push(m);
            this.leave(m);
          }
          packs.push(pack);
        } else {
          for (let i = 0; i < want.length; i += 1) late.push(want[i]!);
          this.dissolve(pack);
        }
      }
      for (let i = 0; i < packs.length; i += 1) {
        const pack = packs[i]!;
        if (this.stands(pack)) {
          left.push(pack);
          continue;
        }
        const want = pack.want;
        for (let j = 0; j < want.length; j += 1) {
          const m = want[j]!;
          if (m.among === pack) late.push(m);
        }
        this.dissolve(pack);
      }
      if (left.length === 0) return 0;
      if (this.next > 0) this.backend.device.queue.writeBuffer(this.copiesBuffer, 0, this.copies, 0, this.next * INSTANCE_MATRIX_FLOATS);
      const { render } = r.info as { render: { drawCalls: number; triangles: number } };
      let drawn = 0;
      for (let i = 0; i < left.length; i += 1) {
        const want = left[i]!.want;
        for (let j = 0; j < want.length; j += 1) {
          const m = want[j]!;
          if (m.among !== left[i]) continue;
          drawn += 1;
          render.triangles += (m.length / 3) * m.n;
        }
      }
      render.drawCalls += drawn;
      this.counts.drawn += drawn;
      this.play(left, context);
      return drawn;
    } finally {
      packs.length = 0;
      left.length = 0;
    }
  }

  /** What the casters of `pack` share is as it was, and sent for this render. */
  private sharedHolds(pack: P, camera: THREE.Camera, renderId: number, mark: number): boolean {
    const { r, kept } = this;
    if (pack.k.stale || pack.k.parts[0] !== pack.part || pack.part.life.gone) {
      const other = pack.want.find(isAsKnown);
      if (other === undefined) return false;
      pack.part = other.part;
      pack.k = other.k;
    }
    const { k, part } = pack;
    const { record } = part;
    const nodes = r._nodes!;
    if (k.material.side !== k.side) return false;
    record.camera = camera;
    const first = part.monitor.renderId !== renderId;
    const before = standsFor(k.material, k.caster!);
    try {
      if (first) {
        nodes.updateBefore(record);
        kept.updateShared(nodes, part);
      }
      if (k.look.renderId !== mark) materialStampAt(k.look, mark);
      if (k.look.stamp !== k.lookStamp) return false;
      const { around } = k;
      if (around.renderId !== renderId) kept.aroundStamp(around, r, k.scene, null, renderId);
      if (around.stamp !== k.aroundStamp) return false;
      const { rules } = part;
      if (rules !== null) {
        if (rules.renderId !== renderId) rulesStamp(rules, renderId);
        if (rules.stamp !== part.rulesStamp) return false;
      }
    } finally {
      leaveCaster(before);
    }
    if (first) {
      sendSharedUniforms(part.uniforms, r);
      part.monitor.renderId = renderId;
    }
    return true;
  }

  /** {@link ready}, asked as for the caster it is. */
  private isReady(m: KnownCaster, camera: THREE.Camera, renderId: number, mark: number): boolean {
    const before = standsFor(m.wears.source, m.wears.material);
    try {
      return this.ready(m, camera, renderId, mark);
    } finally {
      leaveCaster(before);
    }
  }

  /**
   * Whether `m` is drawn by what it was: what its program reads of its material and of itself, the buffers of its geometry.
   * What was written into those is sent, and so are its values, where it stands among them; its numbers are of the
   * range it draws now.
   */
  protected ready(m: KnownCaster, camera: THREE.Camera, renderId: number, mark: number): boolean {
    const { k, part, copies } = m;
    const { r, kept } = this;
    const { own, inputs, common, record } = part;
    for (let i = 0; i < own.length; i += 1) if (!own[i]!()) return false;
    if (k.buffers.renderId !== mark) geometryStampAt(k.buffers, mark);
    if (k.buffers.buffers !== k.buffersStamp) return false;
    const written = k.writes !== k.buffers.writes;
    if (written) kept.send(k);
    if (isElsewhere(k.object, k.world)) {
      // (Its faces turn round: another pipeline.)
      if (isMirrored(k.world) !== isMirrored(k.object.matrixWorld.elements)) return false;
      kept.follow(k);
    }
    if (common !== null || written) {
      if (inputs!.ownNumbers.length > 0 && ownNumbersChanged(inputs!, part.values, k.object)) k.moved = true;
      const ownLen = inputs!.own.length;
      if (common !== null && common.isCurrent(renderId, mark)) {
        if (common.currentStamp !== part.commonStamp) return false;
        if (common.valueStamp !== part.commonValues) {
          part.commonValues = common.valueStamp;
          k.moved = true;
        }
        if (ownLen > 0) {
          const frame = kept.aim(r._nodes!, record, k.material);
          if (ownInputsChanged(inputs!, part.values, frame)) k.moved = true;
          if (ownBindsChanged(part.binds)) return false;
        }
      } else {
        const frame = ownLen > 0 || common?.due(renderId, mark) === true ? kept.aim(r._nodes!, record, k.material) : null;
        if (common !== null) {
          if (common.stamp(record, frame, renderId, mark) !== part.commonStamp) return false;
          if (common.valueStamp !== part.commonValues) {
            part.commonValues = common.valueStamp;
            k.moved = true;
          }
        }
        if (ownLen > 0) {
          if (ownInputsChanged(inputs!, part.values, frame!)) k.moved = true;
          if (ownBindsChanged(part.binds)) return false;
        }
      }
    }
    if (kept.placeDue(k)) kept.place(k, r, camera);
    for (let i = 0; i < part.storage.length; i += 1) kept.sendStored(part.storage[i]!, record._geometries.attributes, renderId);
    const { drawRange } = k.geometry;
    return (m.start === drawRange.start && m.count === drawRange.count) || this.measure(m);
  }

  /** The numbers of the range `m` draws of its geometry (false: nothing, or as many copies as three says). */
  private measure(m: KnownCaster): boolean {
    const { geometry } = m.k;
    const { drawRange } = geometry;
    m.start = drawRange.start;
    m.count = drawRange.count;
    const { record } = m.part;
    record.drawRange = drawRange;
    if (m.copies !== null) (geometry as THREE.InstancedBufferGeometry).instanceCount = Math.max(1, m.n);
    const p = record.getDrawParameters();
    m.length = p?.vertexCount ?? 0;
    m.first = p?.firstVertex ?? 0;
    return m.length > 0 && (m.copies !== null || p!.instanceCount === 1);
  }

  /** Before a caster of the map goes to three, and after: one drawn as it was may be known from then on. */
  drawing(): void {
    this.kept.last = null;
  }

  private cacheMember(o: THREE.Object3D, m: KnownCaster): void {
    const carrier = o as CastMemberCarrier;
    const owner = this as unknown as CasterDraws<AlikeCasters>;
    if (carrier._tlCaster0 === undefined || carrier._tlCaster0 === null || carrier._tlCaster0.of === owner) carrier._tlCaster0 = m;
    else if (carrier._tlCaster1 === undefined || carrier._tlCaster1 === null || carrier._tlCaster1.of === owner) carrier._tlCaster1 = m;
  }

  private uncacheMember(o: THREE.Object3D, m: KnownCaster): void {
    const carrier = o as CastMemberCarrier;
    if (carrier._tlCaster0 === m) carrier._tlCaster0 = null;
    else if (carrier._tlCaster1 === m) carrier._tlCaster1 = null;
  }

  drew(o: THREE.Object3D): void {
    const k = this.kept.last;
    if (k === null || k.unpacked !== null || this.members.has(o) || !this.isSettled(k, o)) return;
    const cast = passCastersOf(o);
    const why = this.refusal(k, o as THREE.Mesh, cast);
    if (why !== null) {
      k.unpacked = why;
      return;
    }
    const part = k.parts[0]!;
    const { backend } = this;
    const material = k.caster!;
    let wears = this.worn.get(material);
    if (wears === undefined || wears.source !== k.material) this.worn.set(material, (wears = { material, source: k.material, frame: -1, holds: false }));
    const bound = boundOf(backend, part.record);
    const m: KnownCaster = {
      of: this as unknown as CasterDraws<AlikeCasters>,
      object: o as THREE.Mesh, cast, copies: cast?.copies ?? null, k, part, wears, among: null, bound, groups: [], set: drawnWith(backend, part.record),
      column: cast === null ? -1 : part.record.getVertexBuffers().indexOf(k.columns!), counts: cast !== null && countsCopies(part), start: Number.NaN, count: 0, length: 0, first: 0, wanted: this.frame, n: 1, from: 0,
    };
    if (this.measure(m) && this.join(m)) {
      this.members.set(o, m);
      this.cacheMember(o, m);
    }
  }

  /** Why the draw `k` of the caster `o` is not known here (null: it may be). */
  private refusal(k: Kept, o: THREE.Mesh, cast: CastersOfPass | null): string | null {
    const mesh = cast?.mesh ?? o;
    if ((cast !== null && cast.copies === undefined) || k.object !== mesh || k.caster === null || k.caster !== o.material) return 'another draw';
    const part = k.parts[0]!;
    const { inputs, record } = part;
    if (k.parts.length !== 1 || k.over === null || k.skinned || (k.columns === null) !== (cast === null) || indirectOf(k.geometry) !== null) return 'parts';
    if (k.scene !== this.scene || k.clipping !== (this.context?.clippingContext ?? null)) return 'pass';
    const plain = THREE.Object3D.prototype;
    if (k.before !== NO_BEFORE_RENDER || k.after !== NO_AFTER_RENDER || mesh.onBeforeShadow !== plain.onBeforeShadow || mesh.onAfterShadow !== plain.onAfterShadow || !mesh.castShadow) return 'its own code';
    if (inputs === null || inputs.bones) return 'values of its own';
    const instanced = record.getVertexBuffers().filter((b) => (b as { isInstancedInterleavedBuffer?: boolean }).isInstancedInterleavedBuffer === true || (b as { isInstancedBufferAttribute?: boolean }).isInstancedBufferAttribute === true);
    if (instanced.length !== (cast === null ? 0 : 1) || (cast !== null && instanced[0] !== k.columns)) return 'columns';
    if (cast !== null && !this.beginsAtNone && countsCopies(part)) return 'counts its copies';
    return null;
  }

  /** The map was drawn. */
  end(): void {
    // (The draw the map was drawn within is another's.)
    this.kept.last = null;
    this.camera = this.casters = this.meets = this.under = this.holds = null;
    if (this.context === null) return;
    if (this.lacked > 0) this.grow();
    this.settle();
  }

  /** There was no room for all copies: from now on there is. */
  private grow(): void {
    let room = this.copies.length;
    while (room < (this.next + this.lacked) * INSTANCE_MATRIX_FLOATS) room *= 2;
    this.copies = new Float32Array(room);
    // (The drawing at hand may still be on its way to the card.)
    this.outgrown = this.copiesBuffer;
    this.copiesBuffer = this.roomFor(this.copies);
    this.grew();
  }

  /** `m` goes to three from now on. */
  protected leave(m: KnownCaster): void {
    this.members.delete(m.object);
    this.uncacheMember(m.object, m);
    const pack = m.among as P | null;
    if (pack === null) return;
    this.counts.left += 1;
    m.among = null;
    this.gone(m, pack);
  }

  /** Every caster of `pack` goes to three again. */
  protected dissolve(pack: P): void {
    if (pack.dissolved) return;
    this.counts.dissolved += 1;
    pack.dissolved = true;
    for (const m of this.all(pack)) {
      m.among = null;
      this.members.delete(m.object);
      this.uncacheMember(m.object, m);
    }
    this.packs.delete(pack);
  }

  /** What was counted since the last read. */
  takeCounts(): CasterCounts {
    const c = { ...this.counts };
    Object.assign(this.counts, newCounts());
    return c;
  }

  dispose(): void {
    for (const p of [...this.packs]) this.dissolve(p);
    this.copiesBuffer.destroy();
    this.outgrown?.destroy();
  }

  /** A new drawing begins: what became of the card's own objects since the last one is seen to. */
  protected abstract renew(): void;
  /** Whether the draw `k` of `o` was as it was for long enough. */
  protected abstract isSettled(k: Kept, o: THREE.Object3D): boolean;
  /** `m` is known from now on, among those like it (false: there is no place for it). */
  protected abstract join(m: KnownCaster): boolean;
  /** Whether what `pack` is drawn with is still there, all of it sent. */
  protected abstract stands(pack: P): boolean;
  /** Draw what is wanted of `packs` in the render of `context` that is under way: those that are still among them. */
  protected abstract play(packs: readonly P[], context: RenderContext): void;
  /** The drawing is done: those that joined, and those the map takes nothing of any more, are seen to. */
  protected abstract settle(): void;
  /** Another buffer holds the copies. */
  protected abstract grew(): void;
  /** `m` was among `pack`. */
  protected abstract gone(m: KnownCaster, pack: P): void;
  /** All that are among `pack`. */
  protected abstract all(pack: P): readonly KnownCaster[];
}
