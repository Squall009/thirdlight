/**
 * A stand-in for the page's WebGPU whose device is made in a worker (`?drawThread=on`, off by default).
 *
 * Whoever draws on the page (three and the engine's own passes) gets objects with WebGPU's methods. Each call is written
 * down as a few numbers; at the end of the page's task the list goes to a worker, which makes the same calls on the real
 * device and shows the picture on the page's canvas (an OffscreenCanvas of it). So the browser's own part of every call
 * is paid on the worker, while the page works on. Nothing is shared: the lists are handed over as messages, and it works
 * without shared memory.
 *
 * What the device answers (a mapped buffer, an error, a pipeline that is ready) comes back as a message, later than the
 * device itself would say it by the worker's turn.
 */


/** The page URL flag: `?drawThread=on`. */
export const DRAW_THREAD_URL_PARAM = 'drawThread';

export function drawThreadFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(DRAW_THREAD_URL_PARAM) === 'on';
}

/** The calls, as the first number of each (its low 8 bits; a slot or a count above them). */
const enum Op {
  /** The pass the next calls are for: id. */
  Use = 1,
  Pipeline,
  /** (group index above) group, count of offsets, the offsets. */
  BindGroup,
  /** (slot above) buffer, offset, size. */
  Vertex,
  /** buffer, format, offset, size. */
  Index,
  Draw,
  DrawIndexed,
  DrawIndirect,
  DrawIndexedIndirect,
  Dispatch,
  DispatchIndirect,
  /** x, y, w, h, near, far as floats. */
  Viewport,
  Scissor,
  Stencil,
  /** End of a pass: nothing. */
  End,
  /** buffer, offset, bytes, then the bytes. */
  Write,
  /** queue, count, the command buffers. */
  Submit,
  /** id: nothing on the page holds the object any more. */
  Free,
  /** id: `destroy()`. */
  Destroy,
  /** context, id of the texture. */
  Current,
  /** context, width, height. */
  Resize,
  /** encoder, source, its offset, target, its offset, size. */
  CopyBuffer,
  /** A call by name; its object is the next of the message's list. */
  Call,
}

/** "The rest of it", where a size was left out. */
const REST = 0xffffffff;
/** One list's bytes; a longer write goes as an object of its own. */
const CHUNK_BYTES = 1 << 20;

/** What a `Call` carries: the object it is on, the method, its arguments, where the result goes, who waits for it. */
interface CallRecord {
  on: number;
  m: string;
  a: unknown[];
  /** The result's id (0: none). */
  to: number;
  /** The number the answer goes back under (0: nobody waits). */
  ask: number;
}

/**
 * The worker's whole program. It is sent as text, so it reads nothing from outside itself (the numbers of `Op` are written
 * in by the compiler).
 */
function drawThreadMain(): void {
  const scope = globalThis as any;
  const objs: any[] = [null];
  const ref = (v: any): any => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i += 1) v[i] = ref(v[i]);
      return v;
    }
    if (v.$ !== undefined) return objs[v.$];
    if (Object.getPrototypeOf(v) !== Object.prototype) return v;
    for (const k of Object.keys(v)) {
      const x = v[k];
      if (x !== null && typeof x === 'object') v[k] = ref(x);
    }
    return v;
  };
  const errorOf = (e: any): unknown => (e === null || e === undefined ? null : { name: e.constructor?.name ?? 'Error', message: String(e.message ?? e), reason: e.reason });
  const answer = (ask: number, v: unknown, give: Transferable[] = []): void => scope.postMessage({ ask, v }, give);
  const refuse = (ask: number, e: unknown): void => scope.postMessage({ ask, e: errorOf(e) });
  const facts = (x: any): unknown => {
    const limits: Record<string, number> = {};
    for (const k in x.limits) if (typeof x.limits[k] === 'number') limits[k] = x.limits[k];
    const i = x.info ?? x.adapterInfo;
    const info = i === undefined ? undefined : { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description, subgroupMinSize: i.subgroupMinSize, subgroupMaxSize: i.subgroupMaxSize, isFallbackAdapter: i.isFallbackAdapter };
    return { features: [...x.features], limits, info };
  };
  /** The calls that are not one plain call on an object. */
  const special: Record<string, (c: any) => void> = {
    requestAdapter: (c) => {
      scope.navigator.gpu.requestAdapter(c.a[0]).then(
        (a: any) => {
          objs[c.to] = a;
          answer(c.ask, a === null ? null : facts(a));
        },
        (e: unknown) => refuse(c.ask, e),
      );
    },
    requestDevice: (c) => {
      objs[c.on].requestDevice(c.a[0]).then(
        (d: any) => {
          objs[c.to] = d;
          objs[c.a[1]] = d.queue;
          const id = c.to;
          d.addEventListener('uncapturederror', (ev: any) => scope.postMessage({ device: id, error: errorOf(ev.error) }));
          void d.lost.then((i: any) => scope.postMessage({ device: id, lost: { reason: i.reason, message: i.message } }));
          answer(c.ask, facts(d));
        },
        (e: unknown) => refuse(c.ask, e),
      );
    },
    canvas: (c) => {
      objs[c.to] = c.a[0].getContext('webgpu');
    },
    // Read whole at once and let go of: the page has the copy, and unmaps it when it likes.
    read: (c) => {
      const b = objs[c.on];
      b.mapAsync(1, c.a[0], c.a[1]).then(
        () => {
          const out = b.getMappedRange(c.a[0], c.a[1]).slice(0);
          b.unmap();
          answer(c.ask, out, [out]);
        },
        (e: unknown) => refuse(c.ask, e),
      );
    },
    fill: (c) => {
      const b = objs[c.on];
      for (const [at, bytes] of c.a[0]) new Uint8Array(b.getMappedRange(at, bytes.byteLength)).set(new Uint8Array(bytes));
      b.unmap();
    },
    write: (c) => {
      objs[c.on].writeBuffer(objs[c.a[0]], c.a[1], c.a[2]);
    },
    compilationInfo: (c) => {
      objs[c.on].getCompilationInfo().then(
        (i: any) => answer(c.ask, { messages: i.messages.map((m: any) => ({ message: m.message, type: m.type, lineNum: m.lineNum, linePos: m.linePos, offset: m.offset, length: m.length })) }),
        (e: unknown) => refuse(c.ask, e),
      );
    },
  };
  const call = (c: any): void => {
    const s = special[c.m];
    if (s !== undefined) return s(c);
    const out = objs[c.on][c.m](...ref(c.a));
    if (c.ask !== 0) {
      out.then(
        (v: any) => {
          if (c.to !== 0) {
            objs[c.to] = v;
            answer(c.ask, null);
          } else answer(c.ask, errorOf(v));
        },
        (e: unknown) => refuse(c.ask, e),
      );
    } else if (c.to !== 0) objs[c.to] = out;
  };
  const stats = { batches: 0, words: 0, ms: 0, waitMs: 0 };
  let pass: any = null;
  let passId = 0;
  const replay = (buf: ArrayBuffer, n: number, list: any[]): void => {
    const w = new Uint32Array(buf);
    const f = new Float32Array(buf);
    let next = 0;
    let i = 0;
    while (i < n) {
      const op = w[i]!;
      switch (op & 255) {
        case Op.Use:
          passId = w[i + 1]!;
          pass = objs[passId];
          i += 2;
          break;
        case Op.Pipeline:
          pass.setPipeline(objs[w[i + 1]!]);
          i += 2;
          break;
        case Op.BindGroup: {
          const count = w[i + 2]!;
          if (count === 0) pass.setBindGroup(op >>> 8, objs[w[i + 1]!]);
          else pass.setBindGroup(op >>> 8, objs[w[i + 1]!], w, i + 3, count);
          i += 3 + count;
          break;
        }
        case Op.Vertex: {
          const size = w[i + 3]!;
          if (size === 0xffffffff) pass.setVertexBuffer(op >>> 8, objs[w[i + 1]!], w[i + 2]);
          else pass.setVertexBuffer(op >>> 8, objs[w[i + 1]!], w[i + 2], size);
          i += 4;
          break;
        }
        case Op.Index: {
          const size = w[i + 3]!;
          const format = op >>> 8 === 1 ? 'uint32' : 'uint16';
          if (size === 0xffffffff) pass.setIndexBuffer(objs[w[i + 1]!], format, w[i + 2]);
          else pass.setIndexBuffer(objs[w[i + 1]!], format, w[i + 2], size);
          i += 4;
          break;
        }
        case Op.Draw:
          pass.draw(w[i + 1], w[i + 2], w[i + 3], w[i + 4]);
          i += 5;
          break;
        case Op.DrawIndexed:
          pass.drawIndexed(w[i + 1], w[i + 2], w[i + 3], w[i + 4]! | 0, w[i + 5]);
          i += 6;
          break;
        case Op.DrawIndirect:
          pass.drawIndirect(objs[w[i + 1]!], w[i + 2]);
          i += 3;
          break;
        case Op.DrawIndexedIndirect:
          pass.drawIndexedIndirect(objs[w[i + 1]!], w[i + 2]);
          i += 3;
          break;
        case Op.Dispatch:
          pass.dispatchWorkgroups(w[i + 1], w[i + 2], w[i + 3]);
          i += 4;
          break;
        case Op.DispatchIndirect:
          pass.dispatchWorkgroupsIndirect(objs[w[i + 1]!], w[i + 2]);
          i += 3;
          break;
        case Op.Viewport:
          pass.setViewport(f[i + 1], f[i + 2], f[i + 3], f[i + 4], f[i + 5], f[i + 6]);
          i += 7;
          break;
        case Op.Scissor:
          pass.setScissorRect(w[i + 1], w[i + 2], w[i + 3], w[i + 4]);
          i += 5;
          break;
        case Op.Stencil:
          pass.setStencilReference(w[i + 1]);
          i += 2;
          break;
        case Op.End:
          pass.end();
          objs[passId] = null;
          i += 1;
          break;
        case Op.Write: {
          const bytes = w[i + 4]!;
          objs[w[i + 1]!].writeBuffer(objs[w[i + 2]!], w[i + 3], buf, (i + 5) * 4, bytes);
          i += 5 + (bytes >>> 2);
          break;
        }
        case Op.Submit: {
          const count = op >>> 8;
          const of: any[] = [];
          for (let k = 0; k < count; k += 1) {
            const id = w[i + 2 + k]!;
            of.push(objs[id]);
            objs[id] = null;
          }
          objs[w[i + 1]!].submit(of);
          i += 2 + count;
          break;
        }
        case Op.Free:
          objs[w[i + 1]!] = null;
          i += 2;
          break;
        case Op.Destroy:
          objs[w[i + 1]!]?.destroy();
          i += 2;
          break;
        case Op.Current:
          objs[w[i + 2]!] = objs[w[i + 1]!].getCurrentTexture();
          i += 3;
          break;
        case Op.Resize: {
          const canvas = objs[w[i + 1]!].canvas;
          canvas.width = w[i + 2];
          canvas.height = w[i + 3];
          i += 4;
          break;
        }
        case Op.CopyBuffer:
          objs[w[i + 1]!].copyBufferToBuffer(objs[w[i + 2]!], w[i + 3], objs[w[i + 4]!], w[i + 5], w[i + 6]);
          i += 7;
          break;
        case Op.Call:
          call(list[next++]);
          i += 1;
          break;
        default:
          throw new Error(`draw thread: unknown call ${op & 255} at ${i}`);
      }
    }
  };
  /** Lists that take the canvas's texture wait for the rest of their frame: it is only good until this task ends. */
  const waiting: any[] = [];
  scope.onmessage = (ev: { data: any }): void => {
    const m = ev.data;
    if (m.stats === true) {
      scope.postMessage({ stats: { ...stats, objects: objs.length } });
      return;
    }
    if (m.hold === true) {
      waiting.push(m);
      return;
    }
    waiting.push(m);
    const t0 = scope.performance.now();
    stats.waitMs += scope.performance.timeOrigin + t0 - m.at;
    for (const x of waiting) {
      try {
        replay(x.buf, x.n, x.list);
      } catch (e) {
        scope.postMessage({ broken: String((e as Error)?.stack ?? e) });
      }
      stats.words += x.n;
    }
    const done = waiting.map((x) => x.buf);
    waiting.length = 0;
    stats.batches += 1;
    stats.ms += scope.performance.now() - t0;
    scope.postMessage({ back: done }, done);
  };
}

// ---- the page's side -----------------------------------------------------------------

let worker: Worker | null = null;
const spare: ArrayBuffer[] = [];
let buf = new ArrayBuffer(CHUNK_BYTES);
let W = new Uint32Array(buf);
let F = new Float32Array(buf);
let at = 0;
let list: CallRecord[] = [];
let give: Transferable[] = [];
/** A list that ends with this task is on its way. */
let ending = false;
/** This task's lists hold the canvas's texture. */
let holding = false;
/** The pass the worker is told to use (0: none). */
let used = 0;
let inFlight = 0;

const freeIds: number[] = [];
let lastId = 0;
const newId = (): number => freeIds.pop() ?? (lastId += 1);
/** What nothing on the page holds any more is let go of in the worker too. */
const gone = new FinalizationRegistry<number>((id) => {
  put2(Op.Free, id);
  freeIds.push(id);
});

const asks = new Map<number, { ok: (v: any) => void; no: (e: unknown) => void }>();
let lastAsk = 0;
const devices = new Map<number, RemoteDevice>();

function send(hold: boolean): void {
  if (at === 0) return;
  const message = { buf, n: at, list, hold, at: performance.timeOrigin + performance.now() };
  give.push(buf);
  worker!.postMessage(message, give);
  inFlight += 1;
  buf = spare.pop() ?? new ArrayBuffer(CHUNK_BYTES);
  W = new Uint32Array(buf);
  F = new Float32Array(buf);
  at = 0;
  list = [];
  give = [];
}

const endOfTask = (): void => {
  ending = false;
  // The worker plays what it holds back once a list comes without `hold`: an empty call makes one where the last just went.
  if (at === 0 && holding) put2(Op.Free, 0);
  send(false);
  holding = false;
};

/** Room for `n` numbers more; the place of the first. */
function room(n: number): number {
  if (!ending) {
    ending = true;
    queueMicrotask(endOfTask);
  }
  if (at + n > CHUNK_BYTES / 4) send(holding);
  const i = at;
  at += n;
  return i;
}

function put2(op: number, a: number): void {
  const i = room(2);
  W[i] = op;
  W[i + 1] = a;
}

const plain = (v: any): unknown => {
  if (v === null || typeof v !== 'object') return typeof v === 'function' ? undefined : v;
  if (v instanceof RemoteObject) return { $: v.id };
  if (Array.isArray(v)) return v.map(plain);
  if (ArrayBuffer.isView(v)) return (v as Uint8Array).slice();
  if (v instanceof Set) return [...(v as Set<unknown>)].map(plain);
  if (v instanceof ArrayBuffer || v instanceof ImageBitmap || v instanceof ImageData || v instanceof OffscreenCanvas) return v;
  const out: Record<string, unknown> = {};
  for (const k in v) {
    const x = plain(v[k]);
    if (x !== undefined) out[k] = x;
  }
  return out;
};

function call(on: number, m: string, a: unknown[], to = 0, ask = 0, moved: Transferable[] = []): void {
  const i = room(1);
  W[i] = Op.Call;
  list.push({ on, m, a, to, ask });
  for (const t of moved) give.push(t);
}

function asking<T>(on: number, m: string, a: unknown[], to = 0): Promise<T> {
  const ask = (lastAsk += 1);
  const p = new Promise<T>((ok, no) => asks.set(ask, { ok, no }));
  call(on, m, a, to, ask);
  return p;
}

class RemoteObject {
  readonly id = newId();
  label = '';
  /** An object that stays as long as something on the page holds it. */
  protected keep(): this {
    gone.register(this, this.id);
    return this;
  }
}

class RemoteNamed extends RemoteObject {
  constructor(on: number, m: string, d: any, a: unknown[] = [plain(d)]) {
    super();
    if (typeof d?.label === 'string') this.label = d.label;
    call(on, m, a, this.id);
    this.keep();
  }
}

const MAP_READ_USAGE = 0x0001;

class RemoteBuffer extends RemoteNamed {
  readonly size: number;
  readonly usage: number;
  mapState: 'unmapped' | 'pending' | 'mapped';
  /** What is mapped now: read ranges as they came, or the ranges being filled. */
  private ranges: { at: number; bytes: ArrayBuffer }[] = [];
  private filling: boolean;
  constructor(on: number, d: any) {
    super(on, 'createBuffer', d);
    this.size = d.size;
    this.usage = d.usage;
    this.filling = d.mappedAtCreation === true;
    this.mapState = this.filling ? 'mapped' : 'unmapped';
  }
  mapAsync(_mode: number, offset = 0, size = this.size - offset): Promise<void> {
    if ((this.usage & MAP_READ_USAGE) === 0) return Promise.reject(new Error('draw thread: only buffers that are read are mapped'));
    this.mapState = 'pending';
    return asking<ArrayBuffer>(this.id, 'read', [offset, size]).then(
      (bytes) => {
        this.ranges = [{ at: offset, bytes }];
        this.mapState = 'mapped';
      },
      (e: unknown) => {
        this.mapState = 'unmapped';
        throw e;
      },
    );
  }
  getMappedRange(offset = 0, size = this.size - offset): ArrayBuffer {
    if (this.filling) {
      const bytes = new ArrayBuffer(size);
      this.ranges.push({ at: offset, bytes });
      return bytes;
    }
    const r = this.ranges[0]!;
    return r.at === offset && r.bytes.byteLength === size ? r.bytes : r.bytes.slice(offset - r.at, offset - r.at + size);
  }
  unmap(): void {
    if (this.filling) {
      this.filling = false;
      const all = this.ranges.map((r) => [r.at, r.bytes] as const);
      call(this.id, 'fill', [all], 0, 0, all.map((r) => r[1]));
    }
    this.ranges = [];
    this.mapState = 'unmapped';
  }
  destroy(): void {
    put2(Op.Destroy, this.id);
  }
}

const sizeOf = (s: any): { width: number; height: number; depthOrArrayLayers: number } =>
  Symbol.iterator in Object(s) ? ((a: number[]) => ({ width: a[0]!, height: a[1] ?? 1, depthOrArrayLayers: a[2] ?? 1 }))([...s]) : { width: s.width, height: s.height ?? 1, depthOrArrayLayers: s.depthOrArrayLayers ?? 1 };

class RemoteTexture extends RemoteObject {
  readonly width: number;
  readonly height: number;
  readonly depthOrArrayLayers: number;
  readonly mipLevelCount: number;
  readonly sampleCount: number;
  readonly dimension: string;
  readonly format: string;
  readonly usage: number;
  constructor(d: any) {
    super();
    ({ width: this.width, height: this.height, depthOrArrayLayers: this.depthOrArrayLayers } = sizeOf(d.size));
    this.mipLevelCount = d.mipLevelCount ?? 1;
    this.sampleCount = d.sampleCount ?? 1;
    this.dimension = d.dimension ?? '2d';
    this.format = d.format;
    this.usage = d.usage;
    if (typeof d.label === 'string') this.label = d.label;
    this.keep();
  }
  createView(d?: any): RemoteNamed {
    return new RemoteNamed(this.id, 'createView', d, d === undefined ? [] : [plain(d)]);
  }
  destroy(): void {
    put2(Op.Destroy, this.id);
  }
}

class RemotePipeline extends RemoteObject {
  constructor(d: any) {
    super();
    if (typeof d?.label === 'string') this.label = d.label;
    this.keep();
  }
  getBindGroupLayout(i: number): RemoteNamed {
    return new RemoteNamed(this.id, 'getBindGroupLayout', null, [i]);
  }
}

class RemoteModule extends RemoteNamed {
  getCompilationInfo(): Promise<unknown> {
    return asking(this.id, 'compilationInfo', []);
  }
}

class RemoteQuerySet extends RemoteNamed {
  readonly type: string;
  readonly count: number;
  constructor(on: number, d: any) {
    super(on, 'createQuerySet', d);
    this.type = d.type;
    this.count = d.count;
  }
  destroy(): void {
    put2(Op.Destroy, this.id);
  }
}

/** The passes and the bundle encoder: what is called thousands of times a frame. */
class RemotePass extends RemoteObject {
  private use(): void {
    if (used === this.id) return;
    used = this.id;
    put2(Op.Use, this.id);
  }
  setPipeline(p: RemoteObject): void {
    this.use();
    put2(Op.Pipeline, p.id);
  }
  setBindGroup(index: number, group: RemoteObject | null, offsets?: ArrayLike<number>, start = 0, count = offsets?.length ?? 0): void {
    this.use();
    const i = room(3 + count);
    W[i] = Op.BindGroup | (index << 8);
    W[i + 1] = group === null || group === undefined ? 0 : group.id;
    W[i + 2] = count;
    for (let k = 0; k < count; k += 1) W[i + 3 + k] = offsets![start + k]!;
  }
  setVertexBuffer(slot: number, b: RemoteObject | null, offset = 0, size = REST): void {
    this.use();
    const i = room(4);
    W[i] = Op.Vertex | (slot << 8);
    W[i + 1] = b === null || b === undefined ? 0 : b.id;
    W[i + 2] = offset;
    W[i + 3] = size;
  }
  setIndexBuffer(b: RemoteObject, format: string, offset = 0, size = REST): void {
    this.use();
    const i = room(4);
    W[i] = Op.Index | (format === 'uint32' ? 256 : 0);
    W[i + 1] = b.id;
    W[i + 2] = offset;
    W[i + 3] = size;
  }
  draw(vertices: number, instances = 1, firstVertex = 0, firstInstance = 0): void {
    this.use();
    const i = room(5);
    W[i] = Op.Draw;
    W[i + 1] = vertices;
    W[i + 2] = instances;
    W[i + 3] = firstVertex;
    W[i + 4] = firstInstance;
  }
  drawIndexed(indices: number, instances = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0): void {
    this.use();
    const i = room(6);
    W[i] = Op.DrawIndexed;
    W[i + 1] = indices;
    W[i + 2] = instances;
    W[i + 3] = firstIndex;
    W[i + 4] = baseVertex;
    W[i + 5] = firstInstance;
  }
  private indirect(op: number, b: RemoteObject, offset: number): void {
    this.use();
    const i = room(3);
    W[i] = op;
    W[i + 1] = b.id;
    W[i + 2] = offset;
  }
  drawIndirect(b: RemoteObject, offset: number): void {
    this.indirect(Op.DrawIndirect, b, offset);
  }
  drawIndexedIndirect(b: RemoteObject, offset: number): void {
    this.indirect(Op.DrawIndexedIndirect, b, offset);
  }
  dispatchWorkgroups(x: number, y = 1, z = 1): void {
    this.use();
    const i = room(4);
    W[i] = Op.Dispatch;
    W[i + 1] = x;
    W[i + 2] = y;
    W[i + 3] = z;
  }
  dispatchWorkgroupsIndirect(b: RemoteObject, offset: number): void {
    this.indirect(Op.DispatchIndirect, b, offset);
  }
  setViewport(x: number, y: number, w: number, h: number, near: number, far: number): void {
    this.use();
    const i = room(7);
    W[i] = Op.Viewport;
    F[i + 1] = x;
    F[i + 2] = y;
    F[i + 3] = w;
    F[i + 4] = h;
    F[i + 5] = near;
    F[i + 6] = far;
  }
  setScissorRect(x: number, y: number, w: number, h: number): void {
    this.use();
    const i = room(5);
    W[i] = Op.Scissor;
    W[i + 1] = x;
    W[i + 2] = y;
    W[i + 3] = w;
    W[i + 4] = h;
  }
  setStencilReference(v: number): void {
    this.use();
    put2(Op.Stencil, v);
  }
  setBlendConstant(c: unknown): void {
    call(this.id, 'setBlendConstant', [plain(c)]);
  }
  beginOcclusionQuery(i: number): void {
    call(this.id, 'beginOcclusionQuery', [i]);
  }
  endOcclusionQuery(): void {
    call(this.id, 'endOcclusionQuery', []);
  }
  executeBundles(b: Iterable<unknown>): void {
    call(this.id, 'executeBundles', [plain([...b])]);
  }
  end(): void {
    this.use();
    W[room(1)] = Op.End;
    used = 0;
    freeIds.push(this.id);
  }
  pushDebugGroup(): void {}
  popDebugGroup(): void {}
  insertDebugMarker(): void {}
}

class RemoteBundleEncoder extends RemotePass {
  constructor(on: number, d: unknown) {
    super();
    call(on, 'createRenderBundleEncoder', [plain(d)], this.id);
  }
  finish(d?: any): RemoteNamed {
    const bundle = new RemoteNamed(this.id, 'finish', d, d === undefined ? [] : [plain(d)]);
    if (used === this.id) used = 0;
    freeIds.push(this.id);
    return bundle;
  }
}

class RemoteEncoder extends RemoteObject {
  constructor(on: number) {
    super();
    call(on, 'createCommandEncoder', [], this.id);
  }
  private begun(m: string, d: unknown): RemotePass {
    const p = new RemotePass();
    call(this.id, m, d === undefined ? [] : [plain(d)], p.id);
    // The number may have been another pass's: the worker takes the new one.
    if (used === p.id) used = 0;
    return p;
  }
  beginRenderPass(d: unknown): RemotePass {
    return this.begun('beginRenderPass', d);
  }
  beginComputePass(d?: unknown): RemotePass {
    return this.begun('beginComputePass', d);
  }
  copyBufferToBuffer(a: RemoteBuffer, b: number | RemoteBuffer, c?: any, d?: number, e?: number): void {
    const short = typeof b !== 'number';
    const to: RemoteBuffer = short ? b : c;
    const i = room(7);
    W[i] = Op.CopyBuffer;
    W[i + 1] = this.id;
    W[i + 2] = a.id;
    W[i + 3] = short ? 0 : b;
    W[i + 4] = to.id;
    W[i + 5] = short ? 0 : d!;
    W[i + 6] = (short ? (c as number | undefined) : e) ?? a.size - (short ? 0 : b);
  }
  private other(m: string, a: IArguments | unknown[]): void {
    call(this.id, m, [...a].map(plain));
  }
  copyBufferToTexture(...a: unknown[]): void {
    this.other('copyBufferToTexture', a);
  }
  copyTextureToBuffer(...a: unknown[]): void {
    this.other('copyTextureToBuffer', a);
  }
  copyTextureToTexture(...a: unknown[]): void {
    this.other('copyTextureToTexture', a);
  }
  clearBuffer(...a: unknown[]): void {
    this.other('clearBuffer', a);
  }
  resolveQuerySet(...a: unknown[]): void {
    this.other('resolveQuerySet', a);
  }
  finish(): RemoteObject {
    const c = new RemoteObject();
    call(this.id, 'finish', [], c.id);
    freeIds.push(this.id);
    return c;
  }
  pushDebugGroup(): void {}
  popDebugGroup(): void {}
  insertDebugMarker(): void {}
}

/** A picture's pixels in a shape a message takes. */
function pixelsOf(source: any): unknown {
  if (source instanceof ImageBitmap || source instanceof ImageData) return source;
  const c = new OffscreenCanvas(source.naturalWidth ?? source.videoWidth ?? source.width, source.naturalHeight ?? source.videoHeight ?? source.height);
  c.getContext('2d')!.drawImage(source, 0, 0);
  return c.transferToImageBitmap();
}

class RemoteQueue extends RemoteObject {
  submit(commands: Iterable<RemoteObject>): void {
    const ids: number[] = [];
    for (const c of commands) ids.push(c.id);
    const i = room(2 + ids.length);
    W[i] = Op.Submit | (ids.length << 8);
    W[i + 1] = this.id;
    ids.forEach((id, k) => {
      W[i + 2 + k] = id;
      freeIds.push(id);
    });
  }
  writeBuffer(b: RemoteBuffer, offset: number, data: ArrayBuffer | ArrayBufferView, from = 0, count?: number): void {
    const view = ArrayBuffer.isView(data);
    const unit = view ? ((data as Uint8Array).BYTES_PER_ELEMENT ?? 1) : 1;
    const bytes = count === undefined ? data.byteLength - from * unit : count * unit;
    const src = new Uint8Array(view ? data.buffer : data, (view ? data.byteOffset : 0) + from * unit, bytes);
    if (bytes === 0) return;
    if (bytes > CHUNK_BYTES / 4) {
      const copy = src.slice();
      call(this.id, 'write', [b.id, offset, copy], 0, 0, [copy.buffer]);
      return;
    }
    const i = room(5 + (bytes >>> 2));
    W[i] = Op.Write;
    W[i + 1] = this.id;
    W[i + 2] = b.id;
    W[i + 3] = offset;
    W[i + 4] = bytes;
    if ((src.byteOffset & 3) === 0) W.set(new Uint32Array(src.buffer, src.byteOffset, bytes >>> 2), i + 5);
    else new Uint8Array(buf, (i + 5) * 4, bytes).set(src);
  }
  writeTexture(to: unknown, data: any, layout: unknown, size: unknown): void {
    const copy = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : new Uint8Array(data).slice();
    call(this.id, 'writeTexture', [plain(to), copy, plain(layout), plain(size)], 0, 0, [copy.buffer]);
  }
  copyExternalImageToTexture(from: any, to: unknown, size: unknown): void {
    call(this.id, 'copyExternalImageToTexture', [{ source: pixelsOf(from.source), origin: plain(from.origin), flipY: from.flipY }, plain(to), plain(size)]);
    // The picture may be closed right after: it goes now.
    send(holding);
  }
  onSubmittedWorkDone(): Promise<unknown> {
    return asking(this.id, 'onSubmittedWorkDone', []);
  }
}

class RemoteDevice extends RemoteObject {
  readonly queue: RemoteQueue;
  readonly features: Set<string>;
  readonly limits: Record<string, number>;
  readonly adapterInfo: unknown;
  readonly lost: Promise<unknown>;
  onuncapturederror: ((e: unknown) => void) | null = null;
  lose!: (i: unknown) => void;
  private readonly listeners = new Set<(e: unknown) => void>();
  constructor(queue: RemoteQueue, private readonly ready: { features?: string[]; limits?: Record<string, number>; info?: unknown } = {}) {
    super();
    this.queue = queue;
    this.features = new Set(ready.features);
    this.limits = ready.limits ?? {};
    this.adapterInfo = ready.info;
    this.lost = new Promise((ok) => (this.lose = ok));
  }
  addEventListener(type: string, l: (e: unknown) => void): void {
    if (type === 'uncapturederror') this.listeners.add(l);
  }
  removeEventListener(_type: string, l: (e: unknown) => void): void {
    this.listeners.delete(l);
  }
  failed(error: unknown): void {
    const e = { type: 'uncapturederror', error, preventDefault: () => undefined };
    this.onuncapturederror?.(e);
    for (const l of this.listeners) l(e);
  }
  createBuffer(d: unknown): RemoteBuffer {
    return new RemoteBuffer(this.id, d);
  }
  createTexture(d: any): RemoteTexture {
    const t = new RemoteTexture(d);
    call(this.id, 'createTexture', [plain(d)], t.id);
    return t;
  }
  createSampler(d: unknown = {}): RemoteNamed {
    return new RemoteNamed(this.id, 'createSampler', d);
  }
  createBindGroupLayout(d: unknown): RemoteNamed {
    return new RemoteNamed(this.id, 'createBindGroupLayout', d);
  }
  createPipelineLayout(d: unknown): RemoteNamed {
    return new RemoteNamed(this.id, 'createPipelineLayout', d);
  }
  createBindGroup(d: unknown): RemoteNamed {
    return new RemoteNamed(this.id, 'createBindGroup', d);
  }
  createShaderModule(d: unknown): RemoteModule {
    return new RemoteModule(this.id, 'createShaderModule', d);
  }
  private made(m: string, d: unknown): RemotePipeline {
    const p = new RemotePipeline(d);
    call(this.id, m, [plain(d)], p.id);
    return p;
  }
  createRenderPipeline(d: unknown): RemotePipeline {
    return this.made('createRenderPipeline', d);
  }
  createComputePipeline(d: unknown): RemotePipeline {
    return this.made('createComputePipeline', d);
  }
  createRenderPipelineAsync(d: unknown): Promise<RemotePipeline> {
    const p = new RemotePipeline(d);
    return asking(this.id, 'createRenderPipelineAsync', [plain(d)], p.id).then(() => p);
  }
  createComputePipelineAsync(d: unknown): Promise<RemotePipeline> {
    const p = new RemotePipeline(d);
    return asking(this.id, 'createComputePipelineAsync', [plain(d)], p.id).then(() => p);
  }
  createCommandEncoder(): RemoteEncoder {
    return new RemoteEncoder(this.id);
  }
  createRenderBundleEncoder(d: unknown): RemoteBundleEncoder {
    return new RemoteBundleEncoder(this.id, d);
  }
  createQuerySet(d: unknown): RemoteQuerySet {
    return new RemoteQuerySet(this.id, d);
  }
  pushErrorScope(filter: string): void {
    call(this.id, 'pushErrorScope', [filter]);
  }
  popErrorScope(): Promise<unknown> {
    return asking<any>(this.id, 'popErrorScope', []).then((e) => (e === null ? null : gpuError(e)));
  }
  destroy(): void {
    put2(Op.Destroy, this.id);
  }
}

function gpuError(e: { name: string; message: string }): unknown {
  const Kind = e.name.startsWith('GPU') ? (globalThis as any)[e.name] : undefined;
  return typeof Kind === 'function' ? new Kind(e.message) : new Error(e.message);
}

/** The page canvas's stand-in for its WebGPU context. */
class RemoteContext extends RemoteObject {
  private config: any = null;
  private now: RemoteTexture | null = null;
  private width: number;
  private height: number;
  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    super();
    this.width = canvas.width;
    this.height = canvas.height;
    const off = canvas instanceof OffscreenCanvas ? canvas : canvas.transferControlToOffscreen();
    call(0, 'canvas', [off], this.id, 0, [off]);
    // The element refuses a new size once it is handed over: the size is kept here and sent on.
    for (const side of ['width', 'height'] as const) {
      Object.defineProperty(canvas, side, {
        configurable: true,
        get: () => this[side],
        set: (v: number) => {
          this[side] = v;
          this.now = null;
          const i = room(4);
          W[i] = Op.Resize;
          W[i + 1] = this.id;
          W[i + 2] = this.width;
          W[i + 3] = this.height;
        },
      });
    }
  }
  configure(d: any): void {
    this.config = d;
    call(this.id, 'configure', [plain(d)]);
  }
  unconfigure(): void {
    this.config = null;
    call(this.id, 'unconfigure', []);
  }
  getConfiguration(): unknown {
    return this.config;
  }
  getCurrentTexture(): RemoteTexture {
    if (this.now !== null) return this.now;
    holding = true;
    const t = (this.now = new RemoteTexture({ size: [this.width, this.height], format: this.config.format, usage: this.config.usage ?? 16 }));
    const i = room(3);
    W[i] = Op.Current;
    W[i + 1] = this.id;
    W[i + 2] = t.id;
    queueMicrotask(() => (this.now = null));
    return t;
  }
}

function heard(m: any): void {
  if (m.back !== undefined) {
    inFlight -= m.back.length;
    for (const b of m.back as ArrayBuffer[]) if (spare.length < 8) spare.push(b);
  } else if (m.ask !== undefined) {
    const a = asks.get(m.ask);
    asks.delete(m.ask);
    if (m.e !== undefined) a?.no(Object.assign(new Error(m.e.message), { name: m.e.name, reason: m.e.reason }));
    else a?.ok(m.v);
  } else if (m.error !== undefined) devices.get(m.device)?.failed(gpuError(m.error));
  else if (m.lost !== undefined) devices.get(m.device)?.lose(m.lost);
  else if (m.stats !== undefined) statsAsked?.(m.stats);
  else if (m.broken !== undefined) console.error(`[thirdlight] draw thread: ${m.broken}`);
}

let statsAsked: ((s: unknown) => void) | null = null;

/**
 * Puts the stand-in where the page looks for WebGPU, when its URL asks for it. Before anything asks for an adapter.
 * Returns whether it is in place (the browser may have no WebGPU at all).
 */
export function installDrawThread(search: string): boolean {
  const real = (globalThis.navigator as any)?.gpu;
  if (worker !== null || !drawThreadFromUrl(search) || real === undefined || typeof Worker === 'undefined') return worker !== null;
  const url = URL.createObjectURL(new Blob([`(${drawThreadMain.toString()})();`], { type: 'text/javascript' }));
  worker = new Worker(url, { name: 'draw' });
  worker.onmessage = (ev) => heard(ev.data);
  worker.onerror = (ev) => console.error(`[thirdlight] draw thread: ${ev.message}`);
  const gpu = {
    wgslLanguageFeatures: real.wgslLanguageFeatures,
    getPreferredCanvasFormat: () => real.getPreferredCanvasFormat(),
    requestAdapter: async (options?: unknown) => {
      const a = new RemoteObject();
      const f = await asking<any>(0, 'requestAdapter', [plain(options)], a.id);
      if (f === null) return null;
      return {
        features: new Set<string>(f.features),
        limits: f.limits,
        info: f.info,
        isFallbackAdapter: f.info?.isFallbackAdapter === true,
        requestDevice: async (d?: unknown) => {
          const queue = new RemoteQueue();
          const made = new RemoteObject();
          const facts = await asking<any>(a.id, 'requestDevice', [plain(d), queue.id], made.id);
          const device = new RemoteDevice(queue, facts);
          (device as { id: number }).id = made.id;
          devices.set(made.id, device);
          return device;
        },
      };
    },
  };
  Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => gpu });
  // three asks an encoder which of the two it is.
  (globalThis as any).GPURenderBundleEncoder = RemoteBundleEncoder;
  const contexts = new WeakMap<object, RemoteContext>();
  for (const P of [HTMLCanvasElement.prototype, OffscreenCanvas.prototype] as any[]) {
    const get = P.getContext;
    P.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      if (kind !== 'webgpu') return get.call(this, kind, ...rest);
      let c = contexts.get(this);
      if (c === undefined) contexts.set(this, (c = new RemoteContext(this)));
      return c;
    };
  }
  (globalThis as any).__tlDrawThread = () =>
    new Promise((ok) => {
      statsAsked = (s) => ok({ ...(s as object), inFlight, asks: asks.size });
      worker!.postMessage({ stats: true });
    });
  return true;
}
