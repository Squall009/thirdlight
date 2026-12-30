/**
 * What a mesh's vertices are made of, in one buffer on the graphics card.
 *
 * three gives every attribute of a geometry a buffer of its own, and names each of them to the card before a draw that
 * reads others than the draw before: position, normal, tangent, texture places, colour, skin. In a town that is the
 * most frequent of all commands, some 1,600 a picture for 820 draws, each worked through by the page and again by the
 * browser's graphics process. Here a geometry's attributes lie side by side, vertex after vertex, in one buffer, a
 * **pack**, and a draw names that one, whatever its program reads of it.
 *
 * Only the card has it so. The page's attributes stay what they are, for whoever merges, picks or measures by them;
 * what is written into one goes into the pack before the next draw, the vertices written and no others: the models of a
 * town come into one large pool one after another, and all of it anew for each would be a long picture every time. A program sees no difference: its pipeline is told where in the pack each of its attributes lies. Geometries
 * with the same attributes and other triangles (levels of one model) share the pack, which goes with the last of them.
 *
 * Not packed: what is there once a copy, what compute passes read or write, what is written every frame, and what a
 * geometry shares with another whose other attributes are not the same.
 */
import * as THREE from 'three';

/** The page flag that packs vertices (`?vertexPacks=on`; `split`: all but the position, which depth passes read alone. Off until it is measured). */
export const VERTEX_PACKS_URL_PARAM = 'vertexPacks';

/** `globalThis[PACK_COUNTS_KEY]`, there with {@link VERTEX_PACKS_URL_PARAM}: the {@link PackCounts} of the renderer made last. */
export const PACK_COUNTS_KEY = '__tlPacks';

export interface PackCounts {
  /** Packs held, and their bytes. */
  packs: number;
  bytes: number;
  /** Vertices sent again since the start. */
  written: number;
  /** The page's ms putting packs together since the start, and the longest one of them: a large one shows as a long picture. */
  ms: number;
  longestMs: number;
}

type Typed = Float32Array | Uint32Array | Int32Array | Uint16Array | Int16Array | Uint8Array | Int8Array;
interface TypedClass {
  readonly BYTES_PER_ELEMENT: number;
  new (buffer: ArrayBuffer): Typed;
}
type Source = THREE.BufferAttribute & { array: Typed };

/** One attribute's place in a pack, as three asks an interleaved attribute for it: in bytes. */
export interface PackView {
  readonly isInterleavedBufferAttribute: true;
  readonly data: VertexPack;
  readonly offset: number;
  readonly itemSize: number;
  readonly normalized: boolean;
  readonly name: string;
  readonly count: number;
  /** Which kind of numbers they are; the bytes are counted one by one. */
  readonly array: { readonly BYTES_PER_ELEMENT: 1; readonly constructor: TypedClass };
}

interface Column {
  readonly source: Source;
  readonly view: PackView;
  readonly type: TypedClass;
  /** Of the source, when the pack last took it over. */
  version: number;
  /** What three sent of the source's own buffer (another geometry draws from that), and thereby forgot, since then. */
  readonly sent: Span[];
  /** Of the source, up to which `sent` tells of it. */
  sentVersion: number;
  /** Something was written that nobody told the place of. */
  all: boolean;
}

/** Vertices from `from` to before `to`. */
interface Span {
  readonly from: number;
  to: number;
}

/** Vertices between two written parts that are sent with them: a write to the queue costs more than these bytes. */
const GAP = 256;
/** Written parts of an attribute kept for whichever of its two buffers is not drawn from; with more, all of that is sent. */
const MOST_PARTS = 256;

const spansOf = ({ updateRanges, itemSize }: Source): Span[] => updateRanges.map((r) => ({ from: Math.floor(r.start / itemSize), to: Math.ceil((r.start + r.count) / itemSize) }));

/** The attributes of one geometry, or of several that share them all. */
export class VertexPack {
  readonly isInterleavedBuffer = true;
  readonly usage = THREE.StaticDrawUsage;
  readonly name = 'tl-vertex-pack';
  readonly count: number;
  /** Bytes a vertex. */
  readonly stride: number;
  readonly columns: readonly Column[];
  /** The geometries drawn from it. */
  readonly users = new Set<THREE.BufferGeometry>();
  private built: Uint8Array | null = null;

  constructor(sources: readonly Source[], private readonly took: (ms: number) => void = () => undefined, private readonly own: (source: object) => boolean = () => false) {
    this.count = sources[0]!.count;
    let at = 0;
    this.columns = sources.map((source) => {
      const type = source.array.constructor as unknown as TypedClass;
      const { itemSize, normalized, name, count } = source;
      const view: PackView = { isInterleavedBufferAttribute: true, data: this, offset: at, itemSize, normalized, name, count, array: { BYTES_PER_ELEMENT: 1, constructor: type } };
      // (Every attribute begins at a multiple of four bytes, as three pads one that lies by itself.)
      at += Math.ceil((itemSize * type.BYTES_PER_ELEMENT) / 4) * 4;
      return { source, view, type, version: source.version, sent: [], sentVersion: source.version, all: false };
    });
    this.stride = at;
  }

  /** Another number for each time one of its attributes was written. */
  get version(): number {
    let v = 0;
    for (let i = 0; i < this.columns.length; i += 1) v += this.columns[i]!.source.version;
    return v;
  }

  /** All of it, put together when three makes the buffer: the page does not keep a second copy. */
  get array(): Uint8Array {
    if (this.built === null) {
      const t0 = performance.now();
      this.built = this.bytes(0, this.count);
      this.took(performance.now() - t0);
      this.takenOver();
      queueMicrotask(() => (this.built = null));
    }
    return this.built;
  }

  /** (three puts back what it read.) */
  set array(_: Uint8Array) {
    // Nothing is kept.
  }

  viewOf(attribute: unknown): PackView | null {
    for (const c of this.columns) if (c.source === attribute) return c.view;
    return null;
  }

  /** Three is about to send `source` to its own buffer: what was written in it is not told afterwards. */
  sending(source: object): void {
    for (const c of this.columns) {
      if (c.source !== source || c.source.version === c.sentVersion) continue;
      if (c.source.updateRanges.length === 0 || c.sent.length > MOST_PARTS) c.all = true;
      else c.sent.push(...spansOf(c.source));
      if (c.all) c.sent.length = 0;
      c.sentVersion = c.source.version;
      return;
    }
  }

  /** The parts written since the last time, in their order. */
  written(): Span[] {
    const parts: Span[] = [];
    for (const { source, version, sent, sentVersion, all } of this.columns) {
      if (source.version === version) continue;
      const left = source.version !== sentVersion;
      if (all || (left && source.updateRanges.length === 0)) return [{ from: 0, to: this.count }];
      parts.push(...sent);
      if (left) parts.push(...spansOf(source));
    }
    parts.sort((a, b) => a.from - b.from);
    const out: Span[] = [];
    for (const { from, to } of parts) {
      const last = out[out.length - 1];
      if (last !== undefined && from <= last.to + GAP) last.to = Math.max(last.to, Math.min(to, this.count));
      else if (from < to) out.push({ from, to: Math.min(to, this.count) });
    }
    return out;
  }

  /** What was written is in the pack. An attribute with a buffer of its own too is still to be sent to that. */
  takenOver(): void {
    for (const c of this.columns) {
      c.version = c.sentVersion = c.source.version;
      c.sent.length = 0;
      c.all = false;
      if (!this.own(c.source) || c.source.updateRanges.length > MOST_PARTS) c.source.clearUpdateRanges();
    }
  }

  /** The vertices from `from` to before `to`, side by side. */
  bytes(from: number, to: number): Uint8Array {
    const buffer = new ArrayBuffer((to - from) * this.stride);
    const all = new Uint32Array(buffer);
    for (const { source, view, type } of this.columns) {
      const each = source.itemSize * type.BYTES_PER_ELEMENT;
      if (each % 4 === 0 && source.array.byteOffset % 4 === 0) {
        const words = new Uint32Array(source.array.buffer, source.array.byteOffset, (this.count * each) / 4);
        inWords(all, view.offset / 4, this.stride / 4, words, each / 4, from, to);
        continue;
      }
      const out = new type(buffer);
      const { array, itemSize } = source;
      const step = this.stride / type.BYTES_PER_ELEMENT;
      let at = view.offset / type.BYTES_PER_ELEMENT;
      for (let v = from * itemSize; v < to * itemSize; v += itemSize, at += step) for (let k = 0; k < itemSize; k += 1) out[at + k] = array[v + k]!;
    }
    return new Uint8Array(buffer);
  }
}

/** An attribute's words into a pack's, whatever they mean: one loop for all kinds of numbers. */
function inWords(out: Uint32Array, first: number, stride: number, words: Uint32Array, each: number, from: number, to: number): void {
  let at = first;
  let w = from * each;
  if (each === 1) for (let v = from; v < to; v += 1, at += stride) out[at] = words[v]!;
  else if (each === 2)
    for (let v = from; v < to; v += 1, at += stride, w += 2) {
      out[at] = words[w]!;
      out[at + 1] = words[w + 1]!;
    }
  else if (each === 3)
    for (let v = from; v < to; v += 1, at += stride, w += 3) {
      out[at] = words[w]!;
      out[at + 1] = words[w + 1]!;
      out[at + 2] = words[w + 2]!;
    }
  else for (let v = from; v < to; v += 1, at += stride, w += each) for (let k = 0; k < each; k += 1) out[at + k] = words[w + k]!;
}

/** Whether `a` can lie in a pack of `count` vertices. */
function packable(a: unknown, count: number): a is Source {
  const x = a as Source & { isInstancedBufferAttribute?: boolean; isStorageBufferAttribute?: boolean; isFloat16BufferAttribute?: boolean };
  if (x.isBufferAttribute !== true || x.isInstancedBufferAttribute === true || x.isStorageBufferAttribute === true || x.isFloat16BufferAttribute === true) return false;
  // (The one number of a kind WebGPU has no single of is widened by three.)
  return x.usage === THREE.StaticDrawUsage && x.count === count && x.itemSize <= 4 && (x.itemSize > 1 || x.array.BYTES_PER_ELEMENT === 4);
}

/** Three's record of a draw, as far as it is asked for its vertices. */
interface RenderObject {
  readonly geometry: THREE.BufferGeometry;
  readonly renderer: object;
  attributes: unknown[] | null;
  vertexBuffers: object[] | null;
  getAttributes(): unknown[];
}
interface Attributes {
  has(a: object): boolean;
  get(a: object): { version?: number };
  update(a: object, type: number): void;
  delete(a: object): unknown;
}
interface Renderer {
  readonly backend?: { readonly isWebGPUBackend?: boolean; readonly device?: { readonly queue: { writeBuffer(b: object, at: number, data: Uint8Array): void } }; get(a: object): { buffer?: object } } | null;
  readonly _objects?: { createRenderObject(...a: unknown[]): RenderObject } | null;
  readonly _attributes?: Attributes | null;
}

/** The packs of one renderer. */
export class VertexPacks {
  /** By each attribute in it: an attribute is in one pack at most. */
  private readonly packs = new WeakMap<object, VertexPack>();
  /** Attributes something was drawn with by themselves: their buffers are there already. */
  private readonly alone = new WeakSet<object>();
  /** Those some geometry is drawn from. */
  private readonly held = new Set<VertexPack>();
  readonly counts: PackCounts = { packs: 0, bytes: 0, written: 0, ms: 0, longestMs: 0 };

  private readonly release: (a: object) => unknown;

  constructor(private readonly attributes: Attributes, private readonly split: boolean) {
    const release = (this.release = attributes.delete.bind(attributes));
    // (Three lets go of what a draw read beside its geometry's attributes when the draw's object or its geometry goes:
    // the pack may still be drawn by others.)
    attributes.delete = (a) => {
      if (!(a instanceof VertexPack)) return release(a);
      this.letGo(a);
      return null;
    };
  }

  /** The pack `geometry` is drawn from (null: from its own attributes). */
  packOf(geometry: THREE.BufferGeometry): VertexPack | null {
    const position = geometry.getAttribute('position') as unknown;
    const count = (position as THREE.BufferAttribute | undefined)?.count ?? 0;
    if (count === 0) return null;
    const sources = Object.values(geometry.attributes).filter((a): a is Source => (!this.split || (a as unknown) !== position) && packable(a, count));
    const there = sources.map((s) => this.packs.get(s)).find((p) => p !== undefined);
    if (there !== undefined) {
      if (there.columns.length !== sources.length || !there.columns.every((c) => sources.includes(c.source))) return null;
      this.join(there, geometry);
      return there;
    }
    if (sources.length < 2 || sources.some((s) => this.alone.has(s))) return null;
    const pack = new VertexPack(sources, (ms) => this.took(ms), (a) => this.attributes.has(a));
    for (const s of sources) this.packs.set(s, pack);
    this.join(pack, geometry);
    return pack;
  }

  /** `geometry` is drawn with `attributes` by themselves. */
  drawnAlone(attributes: readonly unknown[]): void {
    for (const a of attributes) if (typeof a === 'object' && a !== null && !this.packs.has(a)) this.alone.add(a);
  }

  /** Three is about to update `a`: a pack it is in as well hears of it. */
  updating(a: object): void {
    this.packs.get(a)?.sending(a);
  }

  /** The page put data together for `ms`. */
  took(ms: number): void {
    this.counts.ms += ms;
    this.counts.longestMs = Math.max(this.counts.longestMs, ms);
  }

  private join(pack: VertexPack, geometry: THREE.BufferGeometry): void {
    if (pack.users.has(geometry)) return;
    if (!this.held.has(pack)) {
      this.held.add(pack);
      this.counts.packs += 1;
      this.counts.bytes += pack.stride * pack.count;
    }
    pack.users.add(geometry);
    const gone = (): void => {
      geometry.removeEventListener('dispose', gone);
      pack.users.delete(geometry);
      this.letGo(pack);
    };
    geometry.addEventListener('dispose', gone);
  }

  /** Free it once nothing draws from it (after this task: what was recorded in it is handed over by then). */
  private letGo(pack: VertexPack): void {
    if (pack.users.size > 0) return;
    queueMicrotask(() => {
      if (pack.users.size > 0 || !this.held.delete(pack)) return;
      if (this.attributes.has(pack)) this.release(pack);
      this.counts.packs -= 1;
      this.counts.bytes -= pack.stride * pack.count;
    });
  }
}

const packing = new WeakMap<object, VertexPacks>();
const prepared = new WeakSet<object>();

/** Three's records of draws ask for the packs of their renderer. */
function prepare(record: RenderObject): void {
  const of = Object.getPrototypeOf(record) as RenderObject;
  if (prepared.has(of)) return;
  prepared.add(of);
  const own = of.getAttributes;
  of.getAttributes = function (this: RenderObject): unknown[] {
    if (this.attributes !== null) return this.attributes;
    const all = own.call(this);
    const packs = packing.get(this.renderer);
    if (packs === undefined) return all;
    const pack = packs.packOf(this.geometry);
    const list = pack === null ? all : all.map((a) => pack.viewOf(a) ?? a);
    packs.drawnAlone(list.filter((a) => (a as Partial<PackView>).data !== pack || pack === null));
    if (pack === null) return all;
    this.attributes = list;
    this.vertexBuffers = [...new Set(list.map((a) => ((a as PackView).isInterleavedBufferAttribute === true ? (a as PackView).data : a) as object))];
    return list;
  };
}

/** Have `renderer` (ready, on WebGPU) pack the vertices of what it draws, as the page says (null: it does not). */
export function installVertexPacks(renderer: object, search: string): VertexPacks | null {
  const flag = new URLSearchParams(search).get(VERTEX_PACKS_URL_PARAM);
  const { backend, _objects: objects, _attributes: attributes } = renderer as Renderer;
  if ((flag !== 'on' && flag !== 'split') || backend?.isWebGPUBackend !== true || backend.device === undefined || objects == null || attributes == null) return null;
  const packs = new VertexPacks(attributes, flag === 'split');
  packing.set(renderer, packs);
  Object.assign(globalThis, { [PACK_COUNTS_KEY]: packs.counts });
  const make = objects.createRenderObject;
  objects.createRenderObject = function (this: unknown, ...a: unknown[]): RenderObject {
    const record = make.apply(this, a);
    prepare(record);
    return record;
  };
  const update = attributes.update.bind(attributes);
  const { queue } = backend.device;
  attributes.update = (a, type) => {
    const record = a instanceof VertexPack ? attributes.get(a) : null;
    if (record === null || record.version === undefined) {
      packs.updating(a);
      return update(a, type);
    }
    const pack = a as VertexPack;
    const { version } = pack;
    if (record.version === version) return;
    const t0 = performance.now();
    for (const w of pack.written()) {
      queue.writeBuffer(backend.get(pack).buffer!, w.from * pack.stride, pack.bytes(w.from, w.to));
      packs.counts.written += w.to - w.from;
    }
    pack.takenOver();
    packs.took(performance.now() - t0);
    record.version = version;
  };
  return packs;
}
