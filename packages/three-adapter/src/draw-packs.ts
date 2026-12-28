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
 * written into them is sent as before.
 *
 * A draw that changed in any way leaves its pack: from that frame on it goes the way it went before there were packs,
 * and may join again once it has settled. A pack whose shared state changed is dissolved. The card refuses a whole frame
 * that names a destroyed buffer or texture: a pack that names one is recorded again without the draws that read it.
 *
 * Few draws are recorded a frame ({@link RECORDED_A_FRAME}); those that wait are drawn as before.
 *
 * Not packed: see-through draws (their order changes with the eye), draws from an indirect buffer of the card's own
 * (tested by the card, `occlusion-whole.ts`), those whose order counts (they ask or write no depth), those of two parts,
 * with a stencil reference or a blend colour (a bundle cannot set them), and those clipped otherwise than the pass.
 */
import * as THREE from 'three';

import { seenFrustum } from './aimed-camera';
import { NO_AFTER_RENDER, NO_BEFORE_RENDER } from './draw-hooks';
import { heldSightOf } from './held-sight';
import { indirectOf, keptDrawsOf, rulesStamp, type DrawRecord, type Kept, type KeptDraws, type LightsNode, type Part, type RenderContext, type RendererParts, type Storage } from './kept-draws';
import { renderCallOf } from './material-variant';
import { ownBindsChanged, ownInputsChanged } from './node-inputs';
import { collectsDraws } from './node-builds';
import { decalVariant, projectedDecalsOf, receivesDecals, type ProjectedDecals } from './projected-decals';
import { pageSearch } from './renderer-factory';
import { geometryStamp, materialStamp, pollMark } from './static-draws';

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
/** The frames after which a draw nobody saw gives its place up. */
const FORGET_FRAMES = 1800;

/** What an indexed indirect draw reads: index count, copies, first index, base vertex, first copy (one without an index reads four: its first vertex third). */
const ARGS = 5;
const ARGS_BYTES = ARGS * 4;
/** The packs whose numbers share one buffer. */
const PACKS_A_PAGE = 64;

type GpuBuffer = { destroy(): void };
type GpuObject = object;

interface PassEncoder {
  setPipeline(p: GpuObject): void;
  setBindGroup(i: number, g: GpuObject): void;
  setIndexBuffer(b: GpuObject, format: string): void;
  setVertexBuffer(i: number, b: GpuObject): void;
  drawIndexedIndirect(b: GpuObject, offset: number): void;
  drawIndirect(b: GpuObject, offset: number): void;
}
interface BundleEncoder extends PassEncoder {
  finish(): GpuObject;
}

/** three's WebGPU backend, as far as a recording goes. */
interface Backend {
  readonly device: { createBuffer(d: { label: string; size: number; usage: number }): GpuBuffer; readonly queue: { writeBuffer(b: GpuBuffer, at: number, data: ArrayBufferView, from: number, length: number): void } };
  readonly pipelineUtils: { createBundleEncoder(context: object, label: string): BundleEncoder };
  get(o: object): Record<string, unknown>;
}

/** What three knows of a render that is under way. */
interface RenderData {
  currentPass?: { executeBundles(b: readonly GpuObject[]): void };
  currentSets?: object;
}

type DrawOne = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown, lightsNode: unknown, clipping: unknown, passId: unknown) => void;

/** three's record of a bind group, and the group it held when it was recorded. */
interface BoundGroup {
  readonly data: { group?: GpuObject };
  readonly group: GpuObject;
}

interface Member {
  readonly k: Kept;
  readonly part: Part;
  readonly object: THREE.Mesh;
  /** What it wears for the scene (a decal's variant of it may be what is drawn). */
  readonly worn: THREE.Material;
  pack: Pack | null;
  slot: number;
  groups: readonly BoundGroup[];
  /** The buffers and textures its recorded draw reads. */
  names: readonly Named[];
  /** The frame it is to be drawn in (another: it is not in the picture). */
  wanted: number;
  /** The decals' revision its answer (`k.material`) is of. */
  decalsAt: number;
  /** Its numbers as they are written. */
  start: number;
  count: number;
  shown: boolean;
}

/** Draws that share all but what is their own. */
interface Pack {
  /** Of one of its draws: what they share is asked through it. */
  part: Part;
  k: Kept;
  readonly worn: THREE.Material;
  /** Its draws' render order: what hides most is drawn first. */
  readonly order: number;
  readonly storage: Storage[];
  readonly members: (Member | null)[];
  /** Those that come with the next recording. */
  readonly waiting: Member[];
  waitsSince: number;
  bundle: GpuObject | null;
  /** The places the bundle draws. */
  recorded: number;
  gone: number;
  page: Page;
  /** Its first place in the page. */
  at: number;
  wanted: number;
  readonly want: Member[];
  dissolved: boolean;
  /** The buffers and textures its bundle names, and those of them that were destroyed. */
  readonly names: Set<Named>;
  readonly ended: Set<Named>;
}

/** Something of the card's that recordings name, watched for its end. */
interface Named {
  destroy(): void;
}

/** A buffer of draws' numbers. */
interface Page {
  readonly buffer: GpuBuffer;
  readonly numbers: Uint32Array;
  readonly free: number[];
  from: number;
  to: number;
}

const users = new WeakMap<Named, Set<Pack>>();

/** Have `pack` told when `thing` is destroyed. */
function watchEnd(thing: Named, pack: Pack): void {
  if (pack.names.has(thing)) return;
  pack.names.add(thing);
  let of = users.get(thing);
  if (of === undefined) {
    users.set(thing, (of = new Set()));
    const { destroy } = thing;
    thing.destroy = function destroyNamed(this: Named): void {
      for (const p of users.get(this) ?? []) p.ended.add(this);
      return destroy.call(this);
    };
  }
  of.add(pack);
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

/** Whether `m` is where it was recorded. */
function placed(m: Member): boolean {
  const w = m.object.matrixWorld.elements;
  const { world } = m.k;
  for (let i = 0; i < 16; i += 1) if (world[i] !== w[i]) return false;
  return true;
}

/** The packs of one pass of one render target. */
class PassPacks {
  readonly members = new Map<THREE.Object3D, Member>();
  readonly packs = new Set<Pack>();
  private readonly byLook = new WeakMap<object, Pack[]>();
  private readonly pages: Page[] = [];
  /** Objects that were in a pack and did not move since. */
  private readonly known = new WeakSet<THREE.Object3D>();
  private lightsNode: LightsNode = null;
  private scene: THREE.Scene | null = null;
  private target: object | null = null;
  private width = 0;
  private height = 0;

  constructor(
    readonly context: RenderContext,
    private readonly r: RendererParts,
    private readonly kept: KeptDraws,
    private readonly counts: PackCounts,
  ) {}

  private get backend(): Backend {
    return this.r.backend as unknown as Backend;
  }

  /** Whether `o`, which the pass would draw, is as it was recorded: it is not to be listed. */
  take(o: THREE.Object3D, frame: number, decals: ProjectedDecals | null): boolean {
    const m = this.members.get(o);
    if (m === undefined || m.pack === null) return false;
    const { k, pack } = m;
    if (pack.dissolved || !this.same(m, pack, decals)) {
      // (What moves now and then settles each time anew.)
      if (!placed(m)) this.known.delete(o);
      this.leave(m);
      return false;
    }
    m.wanted = frame;
    if (pack.wanted !== frame) {
      pack.wanted = frame;
      pack.want.length = 0;
    }
    pack.want.push(m);
    return k.object === o;
  }

  /** What is its own of a draw. */
  private same(m: Member, pack: Pack, decals: ProjectedDecals | null): boolean {
    const { k, object } = m;
    if (k.stale || m.part.life.gone || object.material !== m.worn || object.geometry !== k.geometry || object.receiveShadow !== k.receives || object.renderOrder !== pack.order || object.onBeforeRender !== k.before || object.onAfterRender !== k.after) return false;
    if (!placed(m)) return false;
    const { groups } = m;
    for (let i = 0; i < groups.length; i += 1) if (groups[i]!.data.group !== groups[i]!.group) return false;
    if (decals === null) return k.material === m.worn;
    if (m.decalsAt !== decals.revision) {
      if ((receivesDecals(m.worn) && decals.hits(object)) !== (k.material !== m.worn)) return false;
      m.decalsAt = decals.revision;
    }
    return true;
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
    this.write(pack, m, false);
    if (pack.gone === pack.recorded && pack.waiting.length === 0) this.dissolve(pack);
  }

  /** Every draw of `pack` goes its own way again. */
  private dissolve(pack: Pack): void {
    this.counts.dissolved += 1;
    pack.dissolved = true;
    pack.bundle = null;
    for (const m of [...pack.members, ...pack.waiting]) {
      if (m === null) continue;
      m.pack = null;
      this.members.delete(m.object);
    }
    this.unname(pack);
    pack.members.length = pack.waiting.length = 0;
    pack.page.free.push(pack.at);
    this.packs.delete(pack);
    const alike = this.byLook.get(pack.k.look)!;
    alike.splice(alike.indexOf(pack), 1);
  }

  private unname(pack: Pack): void {
    for (const n of pack.names) users.get(n)?.delete(pack);
    pack.names.clear();
    pack.ended.clear();
  }

  /** Something `pack` names was destroyed: it is recorded again without the draws that read it, or dissolved. */
  private repair(pack: Pack): void {
    for (const m of [...pack.members]) if (m !== null && m.names.some((n) => pack.ended.has(n))) this.leave(m);
    if (!pack.dissolved) this.encode(pack);
  }

  dispose(): void {
    for (const p of [...this.packs]) this.dissolve(p);
    for (const p of this.pages) p.buffer.destroy();
    this.pages.length = 0;
  }

  /** The numbers of `m` in the page: its part of the geometry (`shown`), or no copies. */
  private write(pack: Pack, m: Member, shown: boolean, copies = 1): void {
    const { page } = pack;
    const at = (pack.at + m.slot) * ARGS;
    page.numbers[at] = m.count;
    page.numbers[at + 1] = shown ? copies : 0;
    page.numbers[at + 2] = m.start;
    m.shown = shown;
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
    const here = scene === this.scene && lightsNode === this.lightsNode && target === this.target && this.context.width === this.width && this.context.height === this.height;
    if (!here) {
      Object.assign(this, { scene, lightsNode, target, width: this.context.width, height: this.context.height });
    }
    const late: Member[] = [];
    const drawnPacks: Pack[] = [];
    const decals = projectedDecalsOf(scene);
    const mark = pollMark(r, renderId);
    let drawn = 0;
    let indices = 0;
    for (const pack of [...this.packs]) {
      if (pack.wanted !== frame) continue;
      if (pack.ended.size > 0 && here) {
        const taken = [...pack.want];
        this.repair(pack);
        late.push(...taken.filter((m) => m.pack !== pack));
        pack.want.splice(0, pack.want.length, ...taken.filter((m) => m.pack === pack));
        if (pack.dissolved) continue;
      }
      if (!here || pack.dissolved || pack.bundle === null || (clipping !== null && clipping.cacheKey !== pack.k.clippingKey) || !this.holds(pack, camera, renderId, mark, decals)) {
        late.push(...pack.want);
        this.dissolve(pack);
        continue;
      }
      let any = false;
      const { want } = pack;
      for (let i = 0; i < want.length; i += 1) {
        const m = want[i]!;
        if (!this.ready(m, scene, camera, renderId, mark)) {
          late.push(m);
          this.leave(m);
          continue;
        }
        if (!m.shown) continue;
        any = true;
        drawn += 1;
        indices += m.count;
      }
      if (pack.dissolved || pack.ended.size > 0) {
        // (Its last draw left it, or what one of them sent ended something it names.)
        late.push(...want.filter((m) => m.pack === pack));
        if (this.packs.has(pack)) this.dissolve(pack);
        continue;
      }
      if (!any) continue;
      for (let i = 0; i < pack.recorded; i += 1) {
        const m = pack.members[i];
        if (m !== null && m !== undefined && m.shown && m.wanted !== frame) this.write(pack, m, false);
      }
      for (let i = 0; i < pack.storage.length; i += 1) this.kept.sendStored(pack.storage[i]!, pack.part.record._geometries.attributes, renderId);
      drawnPacks.push(pack);
    }
    this.send();
    const data = backend.get(this.context) as RenderData;
    // (One sent on the way may have ended what another names.)
    const bundles = drawnPacks.sort((a, b) => a.order - b.order).flatMap((p) => (p.bundle === null || p.dissolved || p.ended.size > 0 ? (late.push(...p.want.filter((m) => m.pack === p)), this.dissolve(p), []) : [p.bundle]));
    if (bundles.length > 0) {
      data.currentPass!.executeBundles(bundles);
      // (A bundle leaves the pass with nothing set.)
      data.currentSets = { attributes: {}, bindingGroups: [], pipeline: null, index: null };
      const info = r.info as { render: { drawCalls: number; triangles: number } };
      info.render.drawCalls += drawn;
      info.render.triangles += indices / 3;
      this.counts.drawn += drawn;
      this.counts.packs += bundles.length;
    }
    for (const m of late) one(m.object, scene, camera, m.object.geometry, m.object.material as THREE.Material, null, lightsNode, clipping, m.k.passId ?? undefined);
  }

  /** What the draws of `pack` share is as it was, and sent for this render. */
  private holds(pack: Pack, camera: THREE.Camera, renderId: number, mark: number, decals: ProjectedDecals | null): boolean {
    const { r, kept } = this;
    if (pack.part.life.gone) {
      const other = pack.members.find((m) => m !== null && !m.part.life.gone && !m.k.stale);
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
      nodes.updateBefore(record as never);
      nodes.updateForRender(record as never);
    }
    // (The variant is given its material's values.)
    if (k.material !== pack.worn && (decals === null || decalVariant(pack.worn, decals, renderCallOf(r)) !== k.material)) return false;
    if (materialStamp(k.look, r, renderId) !== k.lookStamp) return false;
    if (kept.aroundStamp(k.around, r, k.scene, k.lightsNode, renderId) !== k.aroundStamp) return false;
    if (part.rules !== null && rulesStamp(part.rules, renderId) !== part.rulesStamp) return false;
    const { common } = part;
    if (common !== null && common.stamp(record, common.due(renderId, mark) ? kept.aim(nodes, record, k.material) : null, renderId, mark) !== part.commonStamp) return false;
    // What it did may have ended something the bundle names.
    if (pack.dissolved || pack.ended.size > 0) return false;
    if (first) {
      r._bindings!.updateSharedForRender(record);
      part.monitor.renderId = renderId;
    }
    return true;
  }

  /** What is `m`'s own is chosen, looked at and written for this render. */
  private ready(m: Member, scene: THREE.Scene, camera: THREE.Camera, renderId: number, mark: number): boolean {
    const { k, part, object } = m;
    const { r, kept } = this;
    const { geometry } = k;
    const hooked = k.before !== NO_BEFORE_RENDER;
    if (hooked) object.onBeforeRender(r as never, scene, camera, geometry, m.worn, null as never);
    geometryStamp(k.buffers, r, renderId);
    if (k.buffers.buffers !== k.buffersStamp || indirectOf(geometry) !== null) return false;
    const { inputs } = part;
    const written = k.writes !== k.buffers.writes || (k.columns !== null && k.columnsVersion !== k.columns.version);
    if (written) kept.send(k);
    if (inputs !== null && inputs.own.length > 0 && (part.common !== null || written)) {
      const frame = kept.aim(r._nodes!, part.record, k.material);
      frame.object = object;
      if (ownInputsChanged(inputs, part.values, frame) || ownBindsChanged(part.binds)) return false;
    }
    for (let i = 0; i < part.own.length; i += 1) if (!part.own[i]!()) return false;
    const { drawRange } = geometry;
    if (hooked || k.columns !== null || !m.shown || k.start !== drawRange.start || k.count !== drawRange.count) {
      k.start = drawRange.start;
      k.count = drawRange.count;
      part.record.drawRange = drawRange;
      const p = part.record.getDrawParameters();
      const copies = p === null ? 0 : p.instanceCount;
      const count = p?.vertexCount ?? 0;
      const start = p?.firstVertex ?? 0;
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
    for (const p of this.pages) {
      if (p.to <= p.from) continue;
      queue.writeBuffer(p.buffer, p.from * 4, p.numbers, p.from, p.to - p.from);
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
    const m: Member = { k, part, object, worn, pack: null, slot: -1, groups: [], names: [], wanted: -1, decalsAt: decals?.revision ?? 0, start: drawRange.start, count: drawRange.count, shown: false };
    this.members.set(object, m);
    this.known.add(object);
    const pack = this.packFor(m);
    if (pack.waiting.length === 0) pack.waitsSince = frame;
    pack.waiting.push(m);
  }

  /** Why the draw `k` is in no pack (null: it may be). */
  private refusal(k: Kept, object: THREE.Mesh, worn: THREE.Material, decals: ProjectedDecals | null): string | null {
    const { material } = k;
    if (k.object !== object || object.material !== worn) return 'another draw';
    if (k.parts.length !== 1 || k.over !== null || k.caster !== null) return 'parts';
    if (k.clipping !== (this.context.clippingContext ?? null)) return 'clipping';
    if (indirectOf(k.geometry) !== null) return 'indirect';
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
      if (p.members.length - p.gone + p.waiting.length < PACK_DRAWS && p.worn === m.worn && p.order === m.object.renderOrder && p.k.clippingKey === k.clippingKey && p.k.lookStamp === k.lookStamp && p.k.side === k.side && p.k.around === k.around && p.k.aroundStamp === k.aroundStamp && a.monitor === part.monitor && a.rules === part.rules && a.rulesStamp === part.rulesStamp && a.common === part.common && a.commonStamp === part.commonStamp) return p;
    }
    let page = this.pages.find((p) => p.free.length > 0);
    if (page === undefined) {
      const bytes = PACKS_A_PAGE * PACK_DRAWS * ARGS_BYTES;
      // (GPUBufferUsage.COPY_DST | INDIRECT)
      page = { buffer: this.backend.device.createBuffer({ label: 'draw packs', size: bytes, usage: 0x8 | 0x100 }), numbers: new Uint32Array(bytes / 4), free: Array.from({ length: PACKS_A_PAGE }, (_, i) => i * PACK_DRAWS), from: Number.POSITIVE_INFINITY, to: 0 };
      this.pages.push(page);
    }
    const pack: Pack = { part, k, worn: m.worn, order: m.object.renderOrder, storage: [], members: [], waiting: [], waitsSince: 0, bundle: null, recorded: 0, gone: 0, page, at: page.free.pop()!, wanted: -1, want: [], dissolved: false, names: new Set(), ended: new Set() };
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
  }

  /** Record `pack` with those that wait for it. */
  private encode(pack: Pack): void {
    const { backend } = this;
    const now = [...pack.members.filter((m) => m !== null), ...pack.waiting].filter((m) => !m.k.stale && !m.part.life.gone);
    for (const m of [...pack.members, ...pack.waiting]) {
      if (m === null) continue;
      m.pack = null;
      this.members.delete(m.object);
    }
    pack.members.length = pack.waiting.length = 0;
    this.unname(pack);
    pack.gone = pack.recorded = 0;
    if (now.length === 0) {
      this.dissolve(pack);
      return;
    }
    const e = backend.pipelineUtils.createBundleEncoder(this.context, 'draw pack');
    const sets: { pipeline: GpuObject | null; index: GpuObject | null; groups: GpuObject[]; vertices: GpuObject[] } = { pipeline: null, index: null, groups: [], vertices: [] };
    const stored = new Set<Storage>();
    // Those of one geometry after another: fewer buffers are set.
    now.sort((a, b) => a.k.geometry.id - b.k.geometry.id);
    for (const m of now) {
      m.slot = pack.members.length;
      m.pack = pack;
      m.names = [];
      m.groups = this.encodeDraw(e, sets, m, pack);
      m.shown = false;
      pack.members.push(m);
      this.members.set(m.object, m);
      this.write(pack, m, false);
      for (const s of m.part.storage) stored.add(s);
    }
    (pack.storage as Storage[]).splice(0, pack.storage.length, ...stored);
    pack.bundle = e.finish();
    pack.recorded = pack.members.length;
    this.counts.recordings += 1;
    this.counts.recorded += pack.recorded;
  }

  /** One draw, as three's backend makes it (`WebGPUBackend._draw`), from the numbers of its place. */
  private encodeDraw(e: PassEncoder, sets: { pipeline: GpuObject | null; index: GpuObject | null; groups: GpuObject[]; vertices: GpuObject[] }, m: Member, pack: Pack): BoundGroup[] {
    const { backend } = this;
    const { record } = m.part;
    const names = (thing: Named): void => {
      (m.names as Named[]).push(thing);
      watchEnd(thing, pack);
    };
    const pipeline = backend.get(record.pipeline)['pipeline'] as GpuObject;
    if (sets.pipeline !== pipeline) e.setPipeline((sets.pipeline = pipeline));
    const groups = record.getBindings().map((bindGroup, i): BoundGroup => {
      const data = backend.get(bindGroup) as { group: GpuObject };
      const { group } = data;
      if (sets.groups[i] !== group) e.setBindGroup(i, (sets.groups[i] = group));
      for (const b of bindGroup.bindings) this.nameBinding(b, names);
      return { data, group };
    });
    const index = record.getIndex() as { array: ArrayLike<number> } | null;
    if (index !== null) {
      const buffer = backend.get(index)['buffer'] as GpuObject & Named;
      if (sets.index !== buffer) e.setIndexBuffer((sets.index = buffer), index.array instanceof Uint16Array ? 'uint16' : 'uint32');
      names(buffer);
    }
    record.getVertexBuffers().forEach((v, i) => {
      const buffer = backend.get(v)['buffer'] as GpuObject & Named;
      if (sets.vertices[i] !== buffer) e.setVertexBuffer(i, (sets.vertices[i] = buffer));
      names(buffer);
    });
    const at = (pack.at + m.slot) * ARGS_BYTES;
    if (index !== null) e.drawIndexedIndirect(pack.page.buffer, at);
    else e.drawIndirect(pack.page.buffer, at);
    return groups;
  }

  /** Watch what a binding binds for its end: a uniform or storage buffer, or a texture. */
  private nameBinding(b: object, names: (thing: Named) => void): void {
    const { backend } = this;
    const { texture, attribute } = b as { texture?: object | null; attribute?: object };
    const things = [backend.get(b)['buffer'], attribute === undefined ? undefined : backend.get(attribute)['buffer'], texture === undefined || texture === null ? undefined : backend.get(texture)['texture']];
    for (const t of things) if (typeof (t as Named | undefined)?.destroy === 'function') names(t as Named);
  }

  /** Draws nobody saw for long give their places up. */
  sweep(frame: number): void {
    for (const m of [...this.members.values()]) if (m.pack !== null && m.wanted >= 0 && frame - m.wanted > FORGET_FRAMES) this.leave(m);
  }
}

/** A renderer's packs of the view's first pass. */
export class DrawPacks {
  readonly counts = newCounts();
  private readonly of = new Map<RenderContext, PassPacks>();
  private now: PassPacks | null = null;
  private frame = 0;
  private taken = 0;
  private readonly view = new THREE.Frustum();
  /** Whether a recorded draw was listed in this frame. */
  private one = false;
  private due = false;
  private camera: THREE.Camera | null = null;
  private decals: ProjectedDecals | null = null;
  private readonly kept: KeptDraws | null;

  private constructor(private readonly r: RendererParts) {
    this.kept = keptDrawsOf(r);
  }

  /** The packs for `renderer` (null: it keeps no draws, or none are wanted). */
  static for(renderer: object): DrawPacks | null {
    const r = renderer as RendererParts;
    if (r.backend?.isWebGPUBackend !== true || keptDrawsOf(r) === null || new URLSearchParams(pageSearch()).get(DRAW_PACKS_URL_PARAM) === 'off') return null;
    return new DrawPacks(r);
  }

  /** A pass of `scene` is about to be listed. */
  begin(scene: THREE.Object3D, camera: THREE.Camera): void {
    this.frame += 1;
    this.taken = 0;
    this.one = false;
    this.camera = camera;
    this.due = !collectsDraws(this.r) && (camera as THREE.ArrayCamera).isArrayCamera !== true;
    this.decals = projectedDecalsOf(scene);
    if (this.due) seenFrustum(camera, this.view);
  }

  /** Whether `o` is in a recording of the target drawn last. */
  holds(o: THREE.Object3D): boolean {
    return this.due && this.now !== null && this.now.members.has(o);
  }

  /** Whether the pass's draw of `o` comes out of a recording: it is not to be listed. (One in view is listed in any case: the recordings are drawn at a draw of the pass.) */
  take(o: THREE.Object3D): boolean {
    if (!this.due || this.now === null) return false;
    if (!this.one && this.now.members.has(o) && o.layers.test(this.camera!.layers) && (!o.frustumCulled || this.view.intersectsObject(o))) {
      this.one = true;
      return false;
    }
    if (!this.now.take(o, this.frame, this.decals)) return false;
    this.taken += 1;
    return true;
  }

  /** Before each draw of the pass (`material`): before the first that is not the sky, the recordings are drawn. */
  first(scene: THREE.Scene, camera: THREE.Camera, material: THREE.Material, lightsNode: LightsNode, one: DrawOne): void {
    // (The background covers all that was drawn before it: it asks no depth.)
    if (!this.due || !material.depthTest) return;
    this.due = false;
    const context = this.r._currentRenderContext ?? null;
    if (context === null) return;
    const was = this.now;
    if (was !== null && was.context !== context) {
      // Another target than the last frame's: its draws are drawn as before.
      const objects = [...was.members.values()].filter((m) => m.wanted === this.frame);
      for (const m of objects) one(m.object, scene, camera, m.object.geometry, m.object.material as THREE.Material, null, lightsNode, context.clippingContext ?? null, m.k.passId ?? undefined);
      this.taken = 0;
    }
    if (was?.context !== context) {
      let now = this.of.get(context);
      if (now === undefined) {
        // (A target of another size is another context: the one before is not drawn again.)
        for (const p of this.of.values()) p.dispose();
        this.of.clear();
        this.of.set(context, (now = new PassPacks(context, this.r, this.kept!, this.counts)));
      }
      this.now = now;
    }
    if (this.taken > 0) this.now!.draw(this.frame, scene, camera, lightsNode, one);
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
