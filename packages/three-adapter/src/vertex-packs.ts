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
 * what is written into one goes into the pack before the next draw, for the vertices between the first and the last one
 * written. A program sees no difference: its pipeline is told where in the pack each of its attributes lies. Geometries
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
}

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

  constructor(sources: readonly Source[], private readonly counts?: PackCounts) {
    this.count = sources[0]!.count;
    let at = 0;
    this.columns = sources.map((source) => {
      const type = source.array.constructor as unknown as TypedClass;
      const { itemSize, normalized, name, count } = source;
      const view: PackView = { isInterleavedBufferAttribute: true, data: this, offset: at, itemSize, normalized, name, count, array: { BYTES_PER_ELEMENT: 1, constructor: type } };
      // (Every attribute begins at a multiple of four bytes, as three pads one that lies by itself.)
      at += Math.ceil((itemSize * type.BYTES_PER_ELEMENT) / 4) * 4;
      return { source, view, type, version: source.version };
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
      const ms = performance.now() - t0;
      if (this.counts !== undefined) {
        this.counts.ms += ms;
        this.counts.longestMs = Math.max(this.counts.longestMs, ms);
      }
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

  /** The vertices that `upload` has to send again: from the first one written since the last time to the last one. */
  written(): { readonly from: number; readonly to: number } | null {
    let from = Infinity;
    let to = 0;
    for (const { source, version } of this.columns) {
      if (source.version === version) continue;
      const { updateRanges, itemSize } = source;
      if (updateRanges.length === 0) return { from: 0, to: this.count };
      for (const r of updateRanges) {
        from = Math.min(from, Math.floor(r.start / itemSize));
        to = Math.max(to, Math.ceil((r.start + r.count) / itemSize));
      }
    }
    return from < to ? { from, to: Math.min(to, this.count) } : null;
  }

  /** What was written is in the pack. */
  takenOver(): void {
    for (const c of this.columns) {
      c.version = c.source.version;
      c.source.clearUpdateRanges();
    }
  }

  /** The vertices from `from` to before `to`, side by side. */
  bytes(from: number, to: number): Uint8Array {
    const buffer = new ArrayBuffer((to - from) * this.stride);
    for (const { source, view, type } of this.columns) {
      const out = new type(buffer);
      const { array, itemSize } = source;
      const step = this.stride / type.BYTES_PER_ELEMENT;
      let at = view.offset / type.BYTES_PER_ELEMENT;
      for (let v = from * itemSize; v < to * itemSize; v += itemSize, at += step) for (let k = 0; k < itemSize; k += 1) out[at + k] = array[v + k]!;
    }
    return new Uint8Array(buffer);
  }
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
    const pack = new VertexPack(sources, this.counts);
    for (const s of sources) this.packs.set(s, pack);
    this.join(pack, geometry);
    return pack;
  }

  /** `geometry` is drawn with `attributes` by themselves. */
  drawnAlone(attributes: readonly unknown[]): void {
    for (const a of attributes) if (typeof a === 'object' && a !== null && !this.packs.has(a)) this.alone.add(a);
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
    if (record === null || record.version === undefined) return update(a, type);
    const pack = a as VertexPack;
    const { version } = pack;
    if (record.version === version) return;
    const w = pack.written();
    if (w !== null) {
      queue.writeBuffer(backend.get(pack).buffer!, w.from * pack.stride, pack.bytes(w.from, w.to));
      packs.counts.written += w.to - w.from;
    }
    pack.takenOver();
    record.version = version;
  };
  return packs;
}
