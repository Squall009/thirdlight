/**
 * A shadow map's draws that stay as they are, recorded once and handed to the graphics card as one.
 *
 * The sun's map of what moves is drawn anew in every frame. A town has some two hundred draws in it, most of them a
 * batch of which one or two members move. From frame to frame other numbers of them are drawn and they stand elsewhere, but
 * how they are drawn stays: nearly all of what casts plainly shares one program (`shadow-source.ts`). Handing each to
 * three, and the few copies of each to the card in a buffer of its own, took several times as long as finding out
 * which copies those are.
 *
 * So a batch that was drawn there as it was for a while is recorded, as the view's draws are (`draw-packs.ts`). The
 * copies the map takes (`pass-casters.ts`) are written one behind the other into one buffer that all recorded batches
 * read, each from its own first copy on, and how many that are and from where into another: two buffers are sent, and
 * a few recordings executed. A batch of which the map takes nothing is given no copies, and nothing is recorded anew.
 *
 * What the draws of a recording share (their program, the map's camera, the material that stands in for theirs) is
 * looked at once a drawing for all of them; of each draw what it wears, its geometry and whether three still draws it by
 * the record it was recorded from. One that is not what it was is drawn as before, and may join again once it
 * has settled. A recording that names a destroyed buffer is made again without the draws that read it.
 *
 * Recorded are batches whose shadow program reads nothing but their vertices, their copies' columns and the map's
 * camera: no texture (a cut-out's alpha), no storage buffer, no value of the object's own. It takes a card that draws from a
 * first copy on in an indirect draw.
 */
import * as THREE from 'three';

import { INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import type { MapCasters } from './cached-shadow-casters';
import { NO_AFTER_RENDER, NO_BEFORE_RENDER } from './draw-hooks';
import { sendSharedUniforms } from './draw-uniforms';
import { indirectOf, keptDrawsOf, rulesStamp, type Kept, type KeptDraws, type Part, type RenderContext, type RendererParts } from './kept-draws';
import { materialStamp } from './material-looks';
import { collectsDraws } from './node-builds';
import { drawsFirstInstance } from './occlusion-instances-rule';
import { passCastersOf, planesOf, type CastersOfPass, type PickedCopies } from './pass-casters';
import type { CastOtherwise } from './pass-draw-list';
import { ARGS, ARGS_BYTES, boundOf, drawnWith, executeRecorded, groupsHold, namesOf, nothingSet, recordDraw, unname, watchEnd, type BoundGroup, type DrawnWith, type GpuBuffer, type GpuObject, type Named, type Recording, type RecordingBackend } from './recorded-draw';
import { pageSearch } from './renderer-factory';
import { isStaticCaster, type CasterRegionTest } from './shadow-casters';
import { shadowSourceOf } from './shadow-source';
import { geometryStamp } from './static-draws';

/** The page flag that has every caster handed to the card on its own (`?casterPacks=off`: a diagnostic comparison). */
export const CASTER_PACKS_URL_PARAM = 'casterPacks';

/** How often a draw is handed on as it was before it joins a pack; one that was in a pack before. */
const SETTLED_DRAWS = 10;
const SETTLED_AGAIN = 2;
/** The most draws of a pack, and the packs there is room for. */
const PACK_DRAWS = 64;
const MOST_PACKS = 64;
/** How long (drawings) a pack waits for more draws before it is recorded with them, unless this many came. */
const GATHER_FRAMES = 12;
const GATHER_DRAWS = 32;
/** The copies there is room for at first. */
const FIRST_ROOM = 512;
/** The drawings after which a draw the map took nothing of gives its place up, and how often that is looked at. */
const FORGET_FRAMES = 240;
const SWEEP_FRAMES = 60;

/** What casters wear, asked once a drawing for all who wear it: whether the source it was drawn by is still its own. */
interface Worn {
  readonly material: THREE.Material;
  readonly source: THREE.Material;
  frame: number;
  holds: boolean;
}

interface Member {
  /** What three is handed for it, and what of it the maps draw. */
  readonly object: THREE.Mesh;
  readonly cast: CastersOfPass;
  readonly copies: PickedCopies;
  readonly k: Kept;
  readonly part: Part;
  readonly wears: Worn;
  pack: Pack | null;
  slot: number;
  /** Its bind groups when it joined, and those of them that are not all its pack's. */
  readonly bound: readonly BoundGroup[];
  groups: readonly BoundGroup[];
  readonly set: DrawnWith;
  /** Which of its vertex buffers holds its copies: recorded, the one all share. */
  readonly column: number;
  names: readonly Named[];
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

/** Draws that share all but what is their own. */
interface Pack extends Recording {
  /** Of one of its draws: what they share is asked through it. */
  part: Part;
  k: Kept;
  shared: readonly BoundGroup[];
  readonly members: (Member | null)[];
  readonly waiting: Member[];
  waitsSince: number;
  bundle: GpuObject | null;
  gone: number;
  /** Its first place among the numbers. */
  readonly at: number;
  wanted: number;
  readonly want: Member[];
  dissolved: boolean;
}

/** What was drawn out of recordings, and what was recorded, since the last read (diagnostics, tests). */
export interface CasterPackCounts {
  drawn: number;
  recordings: number;
  recorded: number;
  left: number;
  dissolved: number;
}

const newCounts = (): CasterPackCounts => ({ drawn: 0, recordings: 0, recorded: 0, left: 0, dissolved: 0 });

/** Whether the draw `k` shares with those of `p` all that the draws of a pack do. */
function alike(p: Pack, k: Kept, part: Part): boolean {
  const { k: other, part: a } = p;
  return other.look === k.look && other.clippingKey === k.clippingKey && other.lookStamp === k.lookStamp && other.side === k.side && other.around === k.around && other.aroundStamp === k.aroundStamp && a.monitor === part.monitor && a.rules === part.rules && a.rulesStamp === part.rulesStamp;
}

/** How many draws `p` has or is to have. */
const drawsOf = (p: Pack): number => p.members.length - p.gone + p.waiting.length;

/** Whether `m` is still drawn by the record it was recorded from. */
const isAsRecorded = ({ k, part }: Member): boolean => !k.stale && k.parts[0] === part && !part.life.gone;

/** The recordings of one shadow map. */
export class CasterPacks implements CastOtherwise {
  readonly counts = newCounts();
  private readonly members = new Map<THREE.Object3D, Member>();
  private readonly packs = new Set<Pack>();
  private readonly worn = new WeakMap<THREE.Material, Worn>();
  /** Objects that were in a pack. */
  private readonly known = new WeakSet<THREE.Object3D>();
  /** Each draw's numbers, and the places among them no pack has. */
  private readonly numbers = new Uint32Array(MOST_PACKS * PACK_DRAWS * ARGS);
  private readonly numbersBuffer: GpuBuffer;
  private readonly free = Array.from({ length: MOST_PACKS }, (_, i) => i * PACK_DRAWS);
  /** The copies of the drawing at hand (`next` of them), and how many there was no room for. */
  private copies = new Float32Array(FIRST_ROOM * INSTANCE_MATRIX_FLOATS);
  private copiesBuffer: GpuBuffer;
  private outgrown: GpuBuffer | null = null;
  private next = 0;
  private lacked = 0;
  private frame = 0;
  private takes = false;
  /** The drawing at hand. */
  private camera: THREE.Camera | null = null;
  private casters: MapCasters | null = null;
  private meets: CasterRegionTest | null = null;
  private under: THREE.Object3D | null = null;
  private readonly planes = new Float64Array(6 * 4);
  /** What the recordings are for. */
  private context: RenderContext | null = null;
  private scene: THREE.Scene | null = null;
  private width = 0;
  private height = 0;

  private constructor(
    private readonly r: RendererParts,
    private readonly kept: KeptDraws,
  ) {
    // (GPUBufferUsage.COPY_DST | INDIRECT)
    this.numbersBuffer = this.backend.device.createBuffer({ label: 'caster packs', size: this.numbers.byteLength, usage: 0x8 | 0x100 });
    this.copiesBuffer = this.roomFor(this.copies);
  }

  /** The recordings of a map `renderer` draws (null: it keeps no draws, cannot draw from a first copy on, or none are wanted). */
  static for(renderer: object): CasterPacks | null {
    const r = renderer as RendererParts;
    const kept = keptDrawsOf(r);
    if (r.backend?.isWebGPUBackend !== true || kept === null || !drawsFirstInstance(r) || new URLSearchParams(pageSearch()).get(CASTER_PACKS_URL_PARAM) === 'off') return null;
    return new CasterPacks(r, kept);
  }

  private get backend(): RecordingBackend {
    return this.r.backend as unknown as RecordingBackend;
  }

  private roomFor(copies: Float32Array): GpuBuffer {
    // (GPUBufferUsage.COPY_DST | VERTEX)
    return this.backend.device.createBuffer({ label: 'casters', size: copies.byteLength, usage: 0x8 | 0x20 });
  }

  /**
   * The map is about to be drawn by `camera` (its matrices are up to date), of each caster what `casters` takes of it and
   * `meets` accepts, over `under`. False: this drawing has nothing to do with the recordings.
   */
  begin(camera: THREE.Camera, casters: MapCasters, meets: CasterRegionTest | null, under: THREE.Object3D): boolean {
    if (collectsDraws(this.r)) return false;
    this.outgrown?.destroy();
    this.outgrown = null;
    this.frame += 1;
    this.next = this.lacked = 0;
    this.takes = false;
    Object.assign(this, { camera, casters, meets, under });
    this.planes.set(planesOf(camera));
    for (const p of [...this.packs]) {
      if (p.ended.size > 0) this.repair(p);
      else if (p.renewed && p.bundle !== null) this.encode(p);
    }
    return true;
  }

  /** Whether `o`, a caster of the map, comes out of a recording, or the map takes nothing of it. */
  take(o: THREE.Object3D): boolean {
    const m = this.members.get(o);
    if (m === undefined || m.pack === null) return false;
    if (passCastersOf(o) !== m.cast || m.object.material !== m.wears.material || !this.wornStill(m.wears) || !isAsRecorded(m) || !groupsHold(m.groups)) {
      this.leave(m);
      return false;
    }
    if (!o.layers.test(this.camera!.layers)) return false;
    const casters = this.casters!;
    this.takes = true;
    if (casters.allows !== null && !casters.allows(o)) return true;
    const takes = casters.of(o, isStaticCaster(o), m.cast);
    const n = takes === 'nothing' ? 0 : m.copies.choose(this.planes, this.meets, takes);
    if (n === 0) return true;
    if ((this.next + n) * INSTANCE_MATRIX_FLOATS > this.copies.length) {
      this.lacked += n;
      return false;
    }
    m.copies.copyTo(this.copies, this.next);
    m.from = this.next;
    m.n = n;
    m.wanted = this.frame;
    this.next += n;
    const { pack } = m;
    if (pack.wanted !== this.frame) {
      pack.wanted = this.frame;
      pack.want.length = 0;
    }
    pack.want.push(m);
    return true;
  }

  /** What the recordings go over is a draw of the pass: they are drawn after it. */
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

  /**
   * In the render, before its first caster: what the taken draws share is looked at and sent, their copies and numbers are
   * written and the recordings executed. What turned out not to be as it was is drawn by `one`. Returns how many draws
   * came out of recordings.
   */
  draw(scene: THREE.Scene, camera: THREE.Camera, one: (o: THREE.Object3D) => void): number {
    const context = this.r._currentRenderContext ?? null;
    const late: Member[] = [];
    if (context !== this.context || scene !== this.scene || context?.width !== this.width || context.height !== this.height) {
      for (const p of [...this.packs]) {
        if (p.wanted === this.frame) late.push(...p.want);
        this.dissolve(p);
      }
      Object.assign(this, { context, scene, width: context?.width ?? 0, height: context?.height ?? 0 });
    }
    const drawn = context === null ? 0 : this.execute(context, camera, late);
    for (const m of late) one(m.object);
    return drawn;
  }

  private execute(context: RenderContext, camera: THREE.Camera, late: Member[]): number {
    const { r, frame } = this;
    const { renderId } = r._nodes!.nodeFrame;
    const packs: Pack[] = [];
    for (const pack of [...this.packs]) {
      if (pack.wanted !== frame) continue;
      if ((context.clippingContext ?? null)?.cacheKey === pack.k.clippingKey && this.holds(pack, camera, renderId)) {
        for (const m of pack.want) {
          if (this.ready(m, renderId)) continue;
          late.push(m);
          this.leave(m);
        }
        packs.push(pack);
      } else {
        late.push(...pack.want);
        this.dissolve(pack);
      }
    }
    const bundles: GpuObject[] = [];
    let drawn = 0;
    let triangles = 0;
    let from = Number.POSITIVE_INFINITY;
    let to = 0;
    for (const pack of packs) {
      // (What was sent for one may have ended what another names.)
      if (pack.ended.size > 0 || pack.dissolved || pack.bundle === null) {
        late.push(...pack.want.filter((m) => m.pack === pack));
        this.dissolve(pack);
        continue;
      }
      const { members } = pack;
      for (let i = 0; i < members.length; i += 1) {
        const m = members[i]!;
        const n = m !== null && m.wanted === frame ? m.n : 0;
        const at = (pack.at + i) * ARGS;
        if (n > 0) {
          drawn += 1;
          triangles += (m.length / 3) * n;
        } else if (this.numbers[at + 1] === 0) continue;
        if (!this.write(at, m, n)) continue;
        if (at < from) from = at;
        to = Math.max(to, at + ARGS);
      }
      bundles.push(pack.bundle);
    }
    if (bundles.length === 0) return 0;
    const { queue } = this.backend.device;
    if (to > from) queue.writeBuffer(this.numbersBuffer, from * 4, this.numbers, from, to - from);
    queue.writeBuffer(this.copiesBuffer, 0, this.copies, 0, this.next * INSTANCE_MATRIX_FLOATS);
    executeRecorded(this.backend, context, bundles);
    const { render } = r.info as { render: { drawCalls: number; triangles: number } };
    render.drawCalls += drawn;
    render.triangles += triangles;
    this.counts.drawn += drawn;
    return drawn;
  }

  /** The numbers at `at`: `n` copies of `m`. Returns whether they were others. */
  private write(at: number, m: Member | null, n: number): boolean {
    const { numbers } = this;
    if (m === null || n === 0) {
      numbers[at + 1] = 0;
      return true;
    }
    const { length, first, from, set } = m;
    // (A draw without an index has no base vertex before its first copy.)
    const copy = at + (set.index === null ? 3 : 4);
    if (numbers[at] === length && numbers[at + 1] === n && numbers[at + 2] === first && numbers[copy] === from) return false;
    numbers[at] = length;
    numbers[at + 1] = n;
    numbers[at + 2] = first;
    numbers[at + 3] = 0;
    numbers[copy] = from;
    return true;
  }

  /** What the draws of `pack` share is as it was, and sent for this render. */
  private holds(pack: Pack, camera: THREE.Camera, renderId: number): boolean {
    const { r, kept } = this;
    if (pack.k.stale || pack.k.parts[0] !== pack.part || pack.part.life.gone) {
      const other = pack.members.find((m) => m !== null && isAsRecorded(m));
      if (other === undefined || other === null) return false;
      pack.part = other.part;
      pack.k = other.k;
    }
    const { k, part } = pack;
    const { record } = part;
    const nodes = r._nodes!;
    if (k.material.side !== k.side) return false;
    record.camera = camera;
    const first = part.monitor.renderId !== renderId;
    if (first) {
      nodes.updateBefore(record);
      kept.updateShared(nodes, part);
    }
    if (materialStamp(k.look, r, renderId) !== k.lookStamp) return false;
    if (kept.aroundStamp(k.around, r, k.scene, null, renderId) !== k.aroundStamp) return false;
    if (part.rules !== null && rulesStamp(part.rules, renderId) !== part.rulesStamp) return false;
    if (!groupsHold(pack.shared)) return false;
    if (first) {
      sendSharedUniforms(part.uniforms, r);
      part.monitor.renderId = renderId;
    }
    return true;
  }

  /** Whether nothing its program's rules ask of `m` changed, and its geometry has the buffers it was recorded with: what was written into them is sent, and its numbers are of the range it draws now. */
  private ready(m: Member, renderId: number): boolean {
    const { k } = m;
    const { own } = m.part;
    for (let i = 0; i < own.length; i += 1) if (!own[i]!()) return false;
    geometryStamp(k.buffers, this.r, renderId);
    if (k.buffers.buffers !== k.buffersStamp) return false;
    if (k.writes !== k.buffers.writes) this.kept.send(k);
    const { drawRange } = k.geometry;
    return (m.start === drawRange.start && m.count === drawRange.count) || this.measure(m);
  }

  /** The numbers of the range `m` draws of its geometry (false: nothing). */
  private measure(m: Member): boolean {
    const { drawRange } = m.k.geometry;
    m.start = drawRange.start;
    m.count = drawRange.count;
    const { record } = m.part;
    record.drawRange = drawRange;
    (m.k.geometry as THREE.InstancedBufferGeometry).instanceCount = Math.max(1, m.n);
    const p = record.getDrawParameters();
    m.length = p?.vertexCount ?? 0;
    m.first = p?.firstVertex ?? 0;
    return m.length > 0;
  }

  /** Before a caster of the map goes to three, and after: one drawn as it was may join a pack. */
  drawing(): void {
    this.kept.last = null;
  }

  drew(o: THREE.Object3D): void {
    const k = this.kept.last;
    if (k === null || k.unpacked !== null || this.members.has(o) || k.redrawn < (this.known.has(o) ? SETTLED_AGAIN : SETTLED_DRAWS)) return;
    const cast = passCastersOf(o);
    const why = this.refusal(k, o as THREE.Mesh, cast);
    if (why !== null) {
      k.unpacked = why;
      return;
    }
    const part = k.parts[0]!;
    const { backend } = this;
    const set = drawnWith(backend, part.record);
    const column = part.record.getVertexBuffers().indexOf(k.columns!);
    // (What it names of the card's but its own copies' buffer: that one it draws no more.)
    const names = namesOf(backend, part.record, { ...set, vertices: set.vertices.filter((_, i) => i !== column) });
    if (names === null) return;
    const material = k.caster!;
    let wears = this.worn.get(material);
    if (wears === undefined || wears.source !== k.material) this.worn.set(material, (wears = { material, source: k.material, frame: -1, holds: false }));
    const m: Member = { object: o as THREE.Mesh, cast: cast!, copies: cast!.copies!, k, part, wears, pack: null, slot: -1, bound: boundOf(backend, part.record), groups: [], set, column, names, start: Number.NaN, count: 0, length: 0, first: 0, wanted: this.frame, n: 0, from: 0 };
    if (!this.measure(m)) return;
    const pack = this.packFor(m);
    if (pack === null) return;
    this.members.set(o, m);
    this.known.add(o);
    if (pack.waiting.length === 0) pack.waitsSince = this.frame;
    pack.waiting.push(m);
    for (const n of m.names) watchEnd(n, pack);
  }

  /** Why the draw `k` of the caster `o` is in no pack (null: it may be). */
  private refusal(k: Kept, o: THREE.Mesh, cast: CastersOfPass | null): string | null {
    if (cast === null || cast.copies === undefined || k.object !== cast.mesh || k.caster === null || k.caster !== o.material) return 'another draw';
    const part = k.parts[0]!;
    const { inputs, record } = part;
    if (k.parts.length !== 1 || k.over === null || k.skinned || k.columns === null || indirectOf(k.geometry) !== null) return 'parts';
    if (k.scene !== this.scene || k.clipping !== (this.context?.clippingContext ?? null)) return 'pass';
    const { mesh } = cast;
    const plain = THREE.Object3D.prototype;
    if (k.before !== NO_BEFORE_RENDER || k.after !== NO_AFTER_RENDER || mesh.onBeforeShadow !== plain.onBeforeShadow || mesh.onAfterShadow !== plain.onAfterShadow || !mesh.castShadow) return 'its own code';
    if (inputs === null || inputs.own.length > 0 || inputs.ownFloats > 0 || inputs.bones || part.common !== null || part.storage.length > 0) return 'values of its own';
    if (record.getBindings().some((g) => g.bindings.some((b) => (b as { texture?: unknown }).texture !== undefined))) return 'textures';
    const instanced = record.getVertexBuffers().filter((b) => (b as { isInstancedInterleavedBuffer?: boolean; isInstancedBufferAttribute?: boolean }).isInstancedInterleavedBuffer === true || (b as { isInstancedBufferAttribute?: boolean }).isInstancedBufferAttribute === true);
    if (instanced.length !== 1 || instanced[0] !== k.columns) return 'columns';
    return null;
  }

  /** The pack `m` belongs to, with room for it (null: there is room for no more packs). */
  private packFor({ k, part }: Member): Pack | null {
    for (const p of this.packs) if (drawsOf(p) < PACK_DRAWS && alike(p, k, part)) return p;
    const at = this.free.pop();
    if (at === undefined) return null;
    const pack: Pack = { part, k, shared: [], members: [], waiting: [], waitsSince: 0, bundle: null, gone: 0, at, wanted: -1, want: [], dissolved: false, names: new Set(), ended: new Set(), renewed: false };
    this.packs.add(pack);
    return pack;
  }

  /** The map was drawn: what waits long enough is recorded. */
  end(): void {
    // (The draw the map was drawn within is another's.)
    this.kept.last = null;
    this.camera = this.casters = this.meets = this.under = null;
    if (this.context === null) return;
    if (this.lacked > 0) this.grow();
    for (const pack of [...this.packs]) {
      const waits = pack.waiting.length;
      if (waits >= GATHER_DRAWS || (waits > 0 && this.frame - pack.waitsSince >= GATHER_FRAMES)) this.encode(pack);
    }
    if (this.frame % SWEEP_FRAMES === 0) this.sweep();
  }

  /** There was no room for all copies: from now on there is, and every recording reads them from there. */
  private grow(): void {
    let room = this.copies.length;
    while (room < (this.next + this.lacked) * INSTANCE_MATRIX_FLOATS) room *= 2;
    this.copies = new Float32Array(room);
    // (The drawing at hand may still be on its way to the card.)
    this.outgrown = this.copiesBuffer;
    this.copiesBuffer = this.roomFor(this.copies);
    for (const pack of [...this.packs]) if (pack.bundle !== null) this.encode(pack);
  }

  /** Record `pack` with those that wait for it. */
  private encode(pack: Pack): void {
    pack.renewed = false;
    const all = [...pack.members, ...pack.waiting].filter((m) => m !== null);
    const now = all.filter((m) => isAsRecorded(m) && groupsHold(m.bound));
    for (const m of all) {
      m.pack = null;
      this.members.delete(m.object);
    }
    pack.members.length = pack.waiting.length = 0;
    pack.gone = 0;
    unname(pack);
    if (now.length === 0) {
      this.dissolve(pack);
      return;
    }
    const e = this.backend.pipelineUtils.createBundleEncoder(this.context!, 'caster pack');
    const sets = nothingSet();
    for (const m of now) {
      m.slot = pack.members.length;
      m.pack = pack;
      for (const n of m.names) watchEnd(n, pack);
      const vertices = [...m.set.vertices];
      vertices[m.column] = this.copiesBuffer;
      recordDraw(e, sets, { ...m.set, vertices }, m.bound, this.numbersBuffer, [(pack.at + m.slot) * ARGS_BYTES]);
      pack.members.push(m);
      this.members.set(m.object, m);
    }
    const shared = now[0]!.bound.filter(({ data, group }, i) => now.every((m) => m.bound[i]?.data === data && m.bound[i]!.group === group));
    for (const m of now) m.groups = m.bound.filter(({ data }) => !shared.some((g) => g.data === data));
    pack.shared = shared;
    pack.bundle = e.finish();
    this.counts.recordings += 1;
    this.counts.recorded += now.length;
  }

  /** `m` is drawn as before from now on. */
  private leave(m: Member): void {
    this.members.delete(m.object);
    const { pack } = m;
    if (pack === null) return;
    this.counts.left += 1;
    m.pack = null;
    pack.members[m.slot] = null;
    pack.gone += 1;
    if (pack.gone === pack.members.length && pack.waiting.length === 0) this.dissolve(pack);
  }

  /** Every draw of `pack` goes its own way again. */
  private dissolve(pack: Pack): void {
    if (pack.dissolved) return;
    this.counts.dissolved += 1;
    pack.dissolved = true;
    pack.bundle = null;
    for (const m of [...pack.members, ...pack.waiting]) {
      if (m === null) continue;
      m.pack = null;
      this.members.delete(m.object);
    }
    unname(pack);
    pack.members.length = pack.waiting.length = 0;
    this.free.push(pack.at);
    this.packs.delete(pack);
  }

  /** Something `pack` names was destroyed: it is recorded again without the draws that read it, or dissolved. */
  private repair(pack: Pack): void {
    const ended = (m: Member): boolean => m.names.some((n) => pack.ended.has(n));
    for (const m of pack.waiting.filter(ended)) {
      this.members.delete(m.object);
      pack.waiting.splice(pack.waiting.indexOf(m), 1);
    }
    for (const m of [...pack.members]) if (m !== null && ended(m)) this.leave(m);
    if (!pack.dissolved) this.encode(pack);
  }

  /**
   * Draws the map took nothing of for a while give their places up, and those of batches that are gone. As a level comes
   * in, all of it is drawn here until it is known to stand, and a recording executes every draw in it, if only to find that it
   * has no copies: what is left of thin packs is recorded together.
   */
  private sweep(): void {
    for (const m of [...this.members.values()]) if (m.pack !== null && (this.frame - m.wanted > FORGET_FRAMES || passCastersOf(m.object) !== m.cast)) this.leave(m);
    const thin: Pack[] = [];
    for (const pack of [...this.packs]) {
      if (pack.gone * 2 <= pack.members.length) continue;
      const into = thin.find((p) => alike(p, pack.k, pack.part) && drawsOf(p) + drawsOf(pack) <= PACK_DRAWS);
      if (into === undefined) {
        thin.push(pack);
        continue;
      }
      into.waiting.push(...pack.members.filter((m) => m !== null), ...pack.waiting);
      pack.members.length = pack.waiting.length = 0;
      this.dissolve(pack);
    }
    for (const pack of thin) this.encode(pack);
  }

  /** What was counted since the last read. */
  takeCounts(): CasterPackCounts {
    const c = { ...this.counts };
    Object.assign(this.counts, newCounts());
    return c;
  }

  dispose(): void {
    for (const p of [...this.packs]) this.dissolve(p);
    this.numbersBuffer.destroy();
    this.copiesBuffer.destroy();
    this.outgrown?.destroy();
  }
}
